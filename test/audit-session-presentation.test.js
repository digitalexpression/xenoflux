import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { presentSession, presentSessionHarness } from '../src/audit-session-presentation.js';
import { exportAuditReport, readAuditReport } from '../src/audit-store.js';

test('session origin distinguishes historical readers, retained captures and unknown evidence', () => {
  const origins = [
    ['native-rollout', 'codex', 'Historical import'],
    ['claude-code-sdk-file-import', 'claude-code', 'Historical import'],
    ['copilot-sdk-session-import', 'copilot', 'Historical import'],
    ['native-app-server-v2', 'codex', 'Retained xfx capture'],
    ['claude-agent-sdk', 'claude-code', 'Retained xfx capture'],
    ['copilot-sdk-stdio', 'copilot', 'Retained xfx capture'],
    ['unrecognized-reader', 'codex', 'Capture origin unknown'],
  ];
  for (const [kind, client, mode] of origins) {
    const view = presentSession({ source: { kind }, clientIdentity: { client },
      nativeReference: { client, sessionId: 'one-native-session' } });
    assert.equal(view.mode, mode, kind);
    assert.equal(view.client, client, kind);
    assert.equal(view.sessionId, 'one-native-session', kind);
    assert.deepEqual(view.agents, [], 'origin alone cannot invent execution actors');
    assert.equal(view.replay, null, 'origin alone cannot invent a second session or history');
    assert.equal(view.execution.state, 'unknown', 'a successful import is not historical task completion');
    assert.equal(view.limits.some(limit => /not an xfx-owned execution capture/.test(limit)), mode === 'Historical import');
  }
  assert.equal(presentSession({}).mode, 'Capture origin unknown');
});

test('frozen evidence retains distinct Claude usage scopes, startup inventory and context boundaries', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'xfx-provider-claude-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const owned = { agentId: 'native-session', turnId: 'main-turn' };
  const ledger = { source: 'claude-sdk-model-usage', scope: 'query-pipeline', ...owned, sourceLine: 14, nativeEventId: 'result',
    models: [
      { model: 'main-model', values: { inputTokens: 100, cacheReadInputTokens: 20, cacheCreationInputTokens: 10, outputTokens: 10 } },
      { model: 'claude-opus-5-6[1m]', values: { inputTokens: 90, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, outputTokens: 5 } },
    ] };
  const run = { schemaVersion: 1, kind: 'audit-run', id: 'claude-run', source: { kind: 'claude-agent-sdk', threadId: 'native-session' },
    turns: [owned], usage: { observations: [
      { source: 'claude-sdk-result', scope: 'single-submission', ...owned, sourceLine: 14, nativeEventId: 'result',
        values: { input_tokens: 100, cache_read_input_tokens: 20, cache_creation_input_tokens: 10, output_tokens: 10 } },
      ledger,
    ] }, claudeStartupInventory: { source: 'claude-system-init', agentId: owned.agentId, turnId: null, sourceLine: 1,
      tools: ['Bash'], skills: [], agents: null, mcpServers: [{ name: 'claude.ai Gmail', status: 'connected', source: 'project' }],
      plugins: [{ name: 'example@local', version: '1.0' }], pluginErrors: null },
    events: [{ kind: 'claude-compaction', source: 'claude-agent-sdk', ...owned, sourceLine: 6, trigger: 'auto', preTokens: 245, postTokens: null }] };
  const output = join(dir, 'report.md');
  const { evidencePath } = await exportAuditReport(run, { output, format: 'markdown' });
  const reopened = await readAuditReport(evidencePath);
  const groups = presentSessionHarness(reopened).providerEvidence;
  assert.deepEqual(groups, presentSessionHarness(run).providerEvidence);
  const scoped = groups.find(group => group.title === 'Claude usage scopes').rows;
  assert.equal(scoped.find(row => row.label === 'Main loop').value, '130 input · 10 output');
  assert.equal(scoped.find(row => row.label === 'Query pipeline').value, '220 input · 15 output');
  const startup = groups.find(group => group.title === 'Claude startup inventory').rows;
  assert.equal(startup.find(row => row.label === 'Skills').value, 'None reported');
  assert.equal(startup.find(row => row.label === 'Agents').value, 'Not recorded');
  assert.equal(startup.find(row => row.label === 'MCP servers').value, 'claude.ai Gmail · connected · project');
  assert.equal(groups.find(group => group.area === 'context').rows[0].value, '245 before · Not recorded after');
  assert.match(await readFile(output, 'utf8'), /Query pipeline · 220 input · 15 output/);
  assert.equal(presentSessionHarness({ ...run, source: { ...run.source, threadId: 'foreign' } }).providerEvidence, undefined);
  ledger.models[1].values.cacheCreationInputTokens = null;
  assert.equal(presentSessionHarness(run).providerEvidence.find(group => group.title === 'Claude usage scopes').rows[1].value,
    'Not recorded input · 15 output');
});

test('reopened Copilot requests retain root and attributed child events without a task total', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'xfx-provider-copilot-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const usage = (id, agentId, attribution, inputTokens, turnId = 'turn-1') =>
    ({ source: 'assistant.usage', scope: 'request', attribution, nativeEventId: id, agentId, turnId, inputTokens,
      cacheReadTokens: 12, outputTokens: 2 });
  const run = { schemaVersion: 1, kind: 'audit-run', id: 'copilot-run', source: { kind: 'copilot-sdk-stdio', threadId: 'root' },
    turns: [{ agentId: 'root', turnId: 'turn-1' }], usage: {
      childAgents: [{ agentId: 'child', parentAgentId: 'root', toolCallId: 'task-call', nativeEventId: 'start-child', rootTurnId: 'turn-1' }],
      unattributedChildUsage: 1,
      observations: [usage('request-1', 'root', 'root', 100), usage('request-2', 'child', 'child', 80, null),
        usage('request-3', 'root', 'root', 150), usage('foreign-request', 'foreign', 'child', 900)],
    } };
  const usageId = 'opaque+/'.repeat(68);
  run.usage.observations[0].accounting = { sourceSessionId: 'root', sequence: 1, usageId };
  const { evidencePath } = await exportAuditReport(run, { output: join(dir, 'report.json') });
  const reopened = await readAuditReport(evidencePath);
  const [detail] = presentSessionHarness(reopened).providerEvidence;
  assert.equal(reopened.usage.observations[0].accounting.usageId, usageId);
  assert.match(detail.rows[0].detail, /Usage ID fingerprint [a-f0-9]{16}/);
  assert.doesNotMatch(detail.rows[0].detail, /opaque/);
  assert.deepEqual(detail.rows.map(row => [row.label, row.value]), [
    ['Main-session request', '100 input · 2 output'],
    ['Child request', '80 input · 2 output'],
    ['Main-session request', '150 input · 2 output'],
  ]);
  assert.match(detail.note, /Whole-task usage remains unavailable/);
  assert.match(detail.note, /Child observations withheld.*1/);
  assert.match(detail.rows[0].detail, /Cache read 12/);
});

test('Codex final model evidence is separate from reroutes and bound to the root turn', () => {
  const run = { source: { kind: 'native-app-server-v2', threadId: 'root' }, turns: [{ agentId: 'root', turnId: 't1' }],
    settingsEvidence: { observed: { model: 'org/final', modelStatus: 'observed', modelSource: 'model/rerouted', modelSourceLine: 9,
      threadId: 'root', turnId: 't1', reroutes: [
        { threadId: 'root', turnId: 't1', sourceLine: 9, fromModel: 'initial', toModel: 'org/final' },
        { threadId: 'other', turnId: 't1', sourceLine: 10, fromModel: 'initial', toModel: 'foreign' },
      ] } } };
  const groups = () => presentSessionHarness(run).providerEvidence[0].rows;
  assert.deepEqual(groups().map(row => row.value), ['org/final', 'initial → org/final']);
  run.settingsEvidence.observed.modelStatus = 'ambiguous';
  assert.equal(groups()[0].value, 'Conflicting observations');
  run.settingsEvidence = { confirmed: { source: 'thread/start', model: 'initial' }, observed: null };
  assert.equal(groups()[0].value, 'Not recorded');
});

test('import read context identifies the reader without establishing the historical execution surface', () => {
  for (const [client, kind] of [['codex', 'native-rollout'], ['claude-code', 'claude-code-sdk-file-import'],
    ['copilot', 'copilot-sdk-session-import']]) {
    const view = presentSession({ source: { kind, readContext: { profileId: 'reader', profileName: 'Reader profile',
      rootMode: 'explicit', surface: 'desktop', executionLocation: 'local' } },
    profile: { profileName: 'Recorded profile' }, clientIdentity: { client, surface: null } });
    assert.equal(view.mode, 'Historical import');
    assert.equal(view.surface, null, client);
    assert.equal(view.readContext, 'Reader profile · explicit · desktop · local');
    assert.equal(view.setupHref, `/profiles/Reader%20profile/setup?client=${client}`);
    assert.match(view.limits.join('\n'), /historical harness.*not reconstructed/);
  }
});

test('settings retain separate requested, sent, confirmed and observed values', () => {
  const view = presentSession({ profile: { execution: { model: 'profile-default', reasoningEffort: 'profile-effort' } },
    settingsEvidence: {
      requested: { model: 'requested-model', reasoningEffort: 'low', permissionMode: { value: 'requested-policy' } },
      sent: { model: { value: 'sent-model' }, reasoningEffort: 'medium', permissionMode: 'sent-policy' },
      confirmed: { model: 'confirmed-model', reasoningEffort: { value: 'high' }, permissionMode: 'confirmed-policy' },
      observed: { model: 'observed-model', reasoningEffort: 'max', permissionMode: { value: 'observed-policy' } },
    } });
  assert.deepEqual(view.settings, [
    { name: 'Model', requested: 'requested-model', sent: 'sent-model', confirmed: 'confirmed-model', observed: 'observed-model' },
    { name: 'Reasoning effort', requested: 'low', sent: 'medium', confirmed: 'high', observed: 'max' },
    { name: 'Permission mode', requested: 'requested-policy', sent: 'sent-policy', confirmed: 'confirmed-policy', observed: 'observed-policy' },
  ]);
});

test('requested defaults and confirmed settings never fill missing evidence stages', () => {
  const view = presentSession({ profile: { execution: { model: 'requested-model', reasoningEffort: 'low', permissionMode: 'requested-policy' } },
    settingsEvidence: { confirmed: { model: 'confirmed-model' } } });
  assert.deepEqual(view.settings, [
    { name: 'Model', requested: 'requested-model', sent: null, confirmed: 'confirmed-model', observed: null },
    { name: 'Reasoning effort', requested: 'low', sent: null, confirmed: null, observed: null },
    { name: 'Permission mode', requested: 'requested-policy', sent: null, confirmed: null, observed: null },
  ]);
  assert.ok(presentSession({}).settings.every(row => Object.values(row).slice(1).every(value => value === null)));
});

test('retained native configuration supplies requested effort without implying sent or observed effort', () => {
  const view = presentSession({ nativeControls: { configured: { model: 'requested-model', modelReasoningEffort: 'high' } } });
  assert.deepEqual(view.settings.find(row => row.name === 'Reasoning effort'), {
    name: 'Reasoning effort', requested: 'high', sent: null, confirmed: null, observed: null,
  });
});

test('turn observations retain source order and attribution rather than sorting by clocks', () => {
  const run = { turns: [
    { agentId: 'root', turnId: 'later-clock', model: 'first-model', reasoningEffort: 'low',
      recordedAt: '2026-11-13T12:01:00Z', sourceLine: 8 },
    { agentId: 'child', turnId: 'earlier-clock', model: 'second-model', reasoningEffort: 'high',
      recordedAt: '2026-11-13T12:00:00Z', sourceLine: 12 },
    { turnId: 'unknown-clock', sourceLine: 20 },
  ] };
  const before = structuredClone(run);
  assert.deepEqual(presentSession(run).turns, [
    { agentId: 'root', turnId: 'later-clock', model: 'first-model', effort: 'low', recordedAt: '2026-11-13T12:01:00Z', sourceLine: 8, source: 'Retained turn record' },
    { agentId: 'child', turnId: 'earlier-clock', model: 'second-model', effort: 'high', recordedAt: '2026-11-13T12:00:00Z', sourceLine: 12, source: 'Retained turn record' },
    { agentId: null, turnId: 'unknown-clock', model: null, effort: null, recordedAt: null, sourceLine: 20, source: 'Retained turn record' },
  ]);
  assert.deepEqual(run, before, 'presentation preserves retained source evidence');
});

test('native turn settings remain attributed observations without replacing root settings or merging repeated records', () => {
  const run = { source: { kind: 'native-app-server-v2', threadId: 'root' },
    turns: [{ agentId: 'root', turnId: 'turn-1', model: 'retained-model', reasoningEffort: 'low', sourceLine: 12 }],
    settingsEvidence: {
      requested: { model: 'requested-model' }, confirmed: { model: 'confirmed-model' },
      observed: { source: 'native-turn-event', turns: [
        { threadId: 'child', turnId: 'child-turn', model: 'child-model', reasoningEffort: 'high', sourceLine: 30 },
        { threadId: 'root', turnId: 'turn-1', model: 'observed-root-model', reasoningEffort: 'medium', sourceLine: 10 },
        { threadId: 'root', turnId: 'turn-1', model: 'observed-root-model', reasoningEffort: 'medium', sourceLine: 40 },
      ] },
    } };
  const before = structuredClone(run);
  const view = presentSession(run);
  assert.deepEqual(view.turns, [
    { agentId: 'root', turnId: 'turn-1', model: 'retained-model', effort: 'low', recordedAt: null, sourceLine: 12, source: 'Retained turn record' },
    { agentId: 'child', turnId: 'child-turn', model: 'child-model', effort: 'high', recordedAt: null, sourceLine: 30, source: 'native-turn-event' },
    { agentId: 'root', turnId: 'turn-1', model: 'observed-root-model', effort: 'medium', recordedAt: null, sourceLine: 10, source: 'native-turn-event' },
    { agentId: 'root', turnId: 'turn-1', model: 'observed-root-model', effort: 'medium', recordedAt: null, sourceLine: 40, source: 'native-turn-event' },
  ]);
  assert.deepEqual(view.settings.find(row => row.name === 'Model'), {
    name: 'Model', requested: 'requested-model', sent: null, confirmed: 'confirmed-model', observed: null,
  }, 'turn events do not establish one session-wide observed model');
  assert.deepEqual(run, before, 'projection keeps native observations unchanged');
});

test('absent token evidence stays unknown for each actor and the workflow', () => {
  const view = presentSession({ source: { kind: 'native-rollout' },
    agents: [{ id: 'root', parentId: null }, { id: 'child', parentId: 'root' }] });
  assert.equal(view.coverage.find(row => row.name === 'Token usage').state, 'unknown');
  const unknownCounters = { input: null, cachedInput: null, output: null, reasoning: null, total: null };
  assert.deepEqual(view.workflow.counters, unknownCounters);
  assert.notEqual(view.workflow.usageStatus, 'validated');
  assert.equal(view.workflow.runnerDurationMs, null);
  for (const actor of view.agents) {
    assert.deepEqual(actor.counters, unknownCounters);
    assert.match(actor.usageNote, /not recorded/);
    assert.equal(actor.durationMs, null);
  }
  assert.match(view.limits.join('\n'), /Missing usage is unknown, not zero/);
});

test('text-only imports disclose unavailable actor ownership and usage', () => {
  const view = presentSession({ source: { kind: 'claude-code-sdk-file-import' }, clientIdentity: { client: 'claude-code' } });
  assert.match(view.workflow.coverageNote, /conversation text.*ownership and usage were not captured/);
  assert.deepEqual(view.agents, []);
  assert.equal(view.workflow.counters.total, null);
});

test('owned coverage separates the captured skill catalog from limited invocation evidence', () => {
  const run = { source: { kind: 'native-app-server-v2' },
    coverage: { skills: 'partial', skillInventory: 'complete', skillUsage: 'partial', skillInvocationTelemetry: 'empty' } };
  const before = structuredClone(run);
  const { coverage } = presentSession(run);
  assert.equal(coverage.some(row => row.name === 'Skills'), false);
  assert.equal(coverage.find(row => row.name === 'Skill catalog').state, 'complete');
  assert.match(coverage.find(row => row.name === 'Skill catalog').note, /does not prove.*invocation/);
  assert.equal(coverage.find(row => row.name === 'Skill use').state, 'empty');
  assert.match(coverage.find(row => row.name === 'Skill use').note, /No invocation telemetry.*unknown/);
  assert.deepEqual(run, before);
});

test('skill use reports the retained telemetry scope separately from required capture', () => {
  for (const state of ['observed', 'empty', 'partial', 'unsupported']) {
    const { coverage } = presentSession({ coverage: { skillInventory: 'complete', skillUsage: 'partial',
      skillInvocationTelemetry: state, captureRequirements: 'complete' } });
    assert.equal(coverage.find(row => row.name === 'Skill use').state, state);
    assert.match(coverage.find(row => row.name === 'Skill use').note, /unknown|not establish every/);
    assert.equal(coverage.find(row => row.name === 'Required capture').state, 'complete');
    assert.match(coverage.find(row => row.name === 'Required capture').note, /declared.*checks/);
  }
  assert.equal(presentSession({ coverage: { skillUsage: 'partial' } }).coverage.find(row => row.name === 'Skill use').state, 'partial');
  assert.equal(presentSession({}).coverage.some(row => row.name === 'Required capture'), false);
});

test('skill references retain their own evidence without inventing transcript lines', () => {
  const sourceTime = { schemaVersion: 1,
    nativeEvent: { source: 'event.timestamp', clock: 'producer-reported', unixNano: '1794597132233000000' },
    otlpEvent: { source: 'timeUnixNano', clock: 'otlp-event', unixNano: null },
    otlpObserved: { source: 'observedTimeUnixNano', clock: 'otlp-observed', unixNano: '1794597132233858000' },
    clockRelationship: 'unknown' };
  const run = { skills: [{ name: 'review', observations: [
    { kind: 'native-selection-accepted', agentId: 'root', turnId: 'turn-1', evidence: 'structured turn/start skill input' },
    { kind: 'definition-read-observed', agentId: 'root', turnId: 'turn-1', sourceLine: 59, itemId: 'read-1', evidence: { source: 'app-server-command' } },
    { kind: 'native-invocation-observed', agentId: 'root', turnId: 'turn-1', metadata: {
      source: 'native-otel-skill-invocation', observationId: 'receipt:1', invocationType: 'explicit', sourceTime, timestampNs: null } },
    { kind: 'native-invocation-observed', agentId: 'root', turnId: 'turn-1', metadata: {
      source: 'native-otel-skill-invocation', observationId: 'receipt:2', invocationType: 'implicit', timestampNs: '1794597136983000000' } },
    { kind: 'mentioned', agentId: 'root', turnId: 'turn-1' },
  ] }, { name: 'catalog entry', observations: [] }] };
  const before = structuredClone(run);
  const { skills } = presentSession(run);
  assert.deepEqual(skills[0].observations.map(row => row.sourceRef), [
    { kind: 'structured-selection', source: 'structured turn/start skill input' },
    { kind: 'file-line', line: 59, itemId: 'read-1', source: 'app-server-command' },
    { kind: 'native-telemetry', source: 'native-otel-skill-invocation', observationId: 'receipt:1', invocationType: 'explicit', sourceTime, timestampNs: null,
      timestamps: [{ clock: 'producer-reported', source: 'event.timestamp', iso: '2026-11-13T19:12:12.233000000Z' },
        { clock: 'otlp-observed', source: 'observedTimeUnixNano', iso: '2026-11-13T19:12:12.233858000Z' }] },
    { kind: 'native-telemetry', source: 'native-otel-skill-invocation', observationId: 'receipt:2', invocationType: 'implicit', sourceTime: null, timestampNs: '1794597136983000000',
      timestamps: [{ clock: 'unattributed', source: 'timestampNs', iso: '2026-11-13T19:12:16.983000000Z' }] },
    { kind: 'unavailable' },
  ]);
  assert.deepEqual(skills[0].observations.map(row => row.sourceLine), [null, 59, null, null, null]);
  assert.deepEqual(skills[1].observations, []);
  assert.deepEqual(run, before, 'presentation does not alter original observations or source clock metadata');
});

test('only an owned canonical empty check recipe establishes that verification was not selected', () => {
  const conditions = { schemaVersion: 1, checkRecipes: [] };
  const run = { source: { kind: 'native-app-server-v2' }, comparisonConditions: conditions,
    coverage: { outcome: 'unavailable' } };
  const verification = presentSession(run).coverage.find(row => row.name === 'Task verification');
  assert.equal(verification.state, 'No checks selected');
  assert.match(verification.note, /completion.*separate/);
  for (const other of [
    { ...run, comparisonConditions: undefined, checks: [] },
    { ...run, comparisonConditions: { schemaVersion: 1, checkRecipes: [{ name: 'test' }] } },
    { ...run, source: { kind: 'native-rollout' } },
  ]) {
    const { coverage } = presentSession(other);
    assert.equal(coverage.some(row => row.name === 'Task verification'), false);
    assert.equal(coverage.find(row => row.name === 'Outcome').state, 'unavailable');
  }
});

test('historical and empty event coverage explains its limits without inventing absence', () => {
  const { coverage } = presentSession({ source: { kind: 'native-rollout' },
    coverage: { skills: 'partial', tools: 'none-recorded', mcp: 'none-recorded', hooks: 'none-recorded' } });
  assert.equal(coverage.find(row => row.name === 'Skills').state, 'partial');
  assert.match(coverage.find(row => row.name === 'Skills').note, /history reader/);
  for (const name of ['Tools', 'MCP', 'Hooks']) {
    const row = coverage.find(row => row.name === name);
    assert.equal(row.state, 'none-recorded');
    assert.match(row.note, /not recorded.*does not prove/);
  }
  assert.equal(presentSession({}).coverage.find(row => row.name === 'Tools').state, 'unknown');
});

test('inspection limits context samples to accepted paired observations and counts each check once', () => {
  const snapshot = { agentId: 'owner', turnId: 'first', recordedAt: '2026-01-02T03:04:05.000Z', sourceLine: 11,
    disposition: 'accepted', modelContextWindow: 2048, last: { inputTokens: 111 }, total: { inputTokens: 900 } };
  const check = { name: 'lint', status: 'passed' };
  const view = presentSession({ checks: [check], outcome: { status: 'passed', checks: [check] }, usage: { observations: [
    snapshot, { ...snapshot, disposition: 'duplicate' }, { ...snapshot, disposition: 'invalid' },
    { ...snapshot, modelContextWindow: null }, { ...snapshot, last: null }, { ...snapshot, last: { inputTokens: -1 } },
  ] } });
  assert.equal(view.checkCount, 1);
  assert.equal(view.outcomeStatus, 'passed');
  assert.deepEqual(view.contextSamples, [{ agentId: 'owner', turnId: 'first', recordedAt: snapshot.recordedAt,
    sourceLine: 11, inputTokens: 111, contextWindow: 2048 }]);
  assert.equal(presentSession({ outcome: { checks: [] } }).checkCount, undefined);
  assert.deepEqual(presentSession({}).contextSamples, []);
});
