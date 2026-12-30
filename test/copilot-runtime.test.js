import assert from 'node:assert/strict';
import { copyFile, chmod, mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fixtureCopilotRuntime } from '../test-support/copilot-fixture-runtime.js';
import { createClientRuntime } from '../src/client-runtime.js';
import { decodeCopilotCatalog, selectCopilotSettings } from '../src/copilot-catalog.js';
import { copilotDecision, copilotPermission, createCopilotDecoder } from '../src/copilot-events.js';
import { assertCopilotEnvironment, copilotAccountRoute, resolveCopilotProfile } from '../src/copilot-profile.js';
import { assertCopilotSessionSelection, createCopilotRuntime } from '../src/copilot-runtime.js';
import { importCopilotTranscript } from '../src/copilot-transcript.js';
import { createUiReviewTasks } from '../src/ui-review-tasks.js';

const sdk = '1.0.29';
const fixture = name => new URL(`./fixtures/copilot/${name}`, import.meta.url);
async function setup(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'xfx-copilot-runtime-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const executable = join(root, 'fixture.js');
  await copyFile(fixture('cli.cjs'), executable);
  await chmod(executable, 0o700);
  await symlink(executable, join(root, 'copilot'));
  await copyFile(fixture('events.json'), join(root, 'events.json'));
  const workspace = join(root, 'workspace');
  await mkdir(workspace);
  const profileFor = async (label, settings = {}) => {
    const reservation = join(root, label), home = join(reservation, 'config');
    await mkdir(home, { recursive: true, mode: 0o700 });
    await writeFile(join(home, 'fixture.json'), JSON.stringify({ label, ...settings }), { mode: 0o600 });
    const profile = await resolveCopilotProfile({
      stored: { id: label, name: label, client: 'copilot', native: { root: reservation, configRoot: home, rootMode: 'explicit', executable } },
      workspace, terminalEnvironment: { ...process.env, PATH: root + ':' + process.env.PATH },
    });
    profile.accountQualification = { scope: 'per-root', authType: 'user', sdk,
      rootMode: 'explicit', executableIdentity: profile.executableIdentity, runtimeVersion: '1.0.107',
      route: copilotAccountRoute(profile.environmentBinding), expiresAt: Date.now() + 300000 };
    return profile;
  };
  const evidence = async label => {
    const path = join(root, label);
    await mkdir(path, { mode: 0o700 });
    return { stdoutPath: join(path, 'native.stdout'), stderrPath: join(path, 'native.stderr'),
      log: async () => (await readFile(join(path, 'fixture-rpc.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse) };
  };
  return { root, workspace, profileFor, evidence };
}

test('Copilot account status is bounded metadata even before an explicit profile is qualified', async t => {
  const { root, workspace, profileFor, evidence } = await setup(t);
  const profile = await profileFor('SignedOut', { signedOut: true });
  delete profile.accountQualification;
  const paths = await evidence('status');
  assert.deepEqual(await fixtureCopilotRuntime(root).accountStatus({ ...paths, profile, workspace }),
    { state: 'signed-out', version: '1.0.107' });
  const rows = await paths.log();
  assert.ok(rows.some(row => row.method === 'auth.getStatus'));
  assert.ok(rows.every(row => ['connect', 'ping', 'status.get', 'auth.getStatus', 'runtime.shutdown'].includes(row.method)),
    JSON.stringify(rows.map(row => row.method)));
  assert.ok(rows.every(row => row.root === profile.home && row.cwd === workspace && row.ghRoot === join(profile.home, 'gh')));
});

test('managed Copilot refuses a GitHub CLI host file redirected outside the profile', async t => {
  const { root, workspace, profileFor, evidence } = await setup(t);
  const profile = await profileFor('Redirected');
  const ghRoot = join(profile.home, 'gh'), stockHosts = join(root, 'stock-hosts.yml');
  await mkdir(ghRoot, { mode: 0o700 });
  await writeFile(stockHosts, '{}\n', { mode: 0o600 });
  await symlink(stockHosts, join(ghRoot, 'hosts.yml'));
  const paths = await evidence('redirected-status');
  await assert.rejects(fixtureCopilotRuntime(root).accountStatus({ ...paths, profile, workspace }), /Unsafe Copilot GitHub CLI configuration/);
  await assert.rejects(paths.log(), { code: 'ENOENT' });
});

test('Copilot catalog keeps advertised explicit and Auto choices separate', () => {
  const catalog = decodeCopilotCatalog({ models: [
    { id: 'opaque/model', name: 'Fixture', supportedReasoningEfforts: ['low', 'max'], defaultReasoningEffort: 'low' },
    { id: 'disabled', name: 'Unavailable', policy: { state: 'disabled' } },
  ], auto: { defaultTier: 'balance', tiers: [{ id: 'balance', type: 'auto', status: { enabled: true } }] },
  imageModels: [{ id: 'image' }] });
  assert.deepEqual(selectCopilotSettings(catalog, { model: 'opaque/model', reasoningEffort: 'max' }),
    { model: 'opaque/model', reasoningEffort: 'max', permissionMode: undefined });
  for (const request of [{ model: 'image' }, { model: 'disabled' }, { model: 'opaque/model', reasoningEffort: 'xhigh' },
    { model: 'auto', reasoningEffort: 'low' }, { permissionMode: 'allow-all' }]) {
    assert.throws(() => selectCopilotSettings(catalog, request));
  }
  assert.deepEqual(selectCopilotSettings(catalog, { model: 'auto' }), { model: 'auto', route: 'balance', permissionMode: undefined });
});

test('pinned SDK refresh and bound listing/import issue only metadata RPCs on each owned root', async t => {
  const { workspace, profileFor, evidence, root } = await setup(t);
  const left = await profileFor('Left'), right = await profileFor('Right');
  const runtime = fixtureCopilotRuntime(root);
  const refresh = await evidence('refresh');
  const catalog = await runtime.discover({ ...refresh, profile: left, workspace });
  assert.equal(catalog.status, 'ready');
  assert.deepEqual(catalog.models, []);
  assert.equal(catalog.auto.tiers.find(tier => tier.id === 'fast').visible, false);
  assert.deepEqual((await refresh.log()).map(row => row.method),
    ['connect', 'status.get', 'auth.getStatus', 'models.list', 'auth.getStatus', 'runtime.shutdown']);
  assert.ok((await refresh.log()).every(row => row.root === left.home && row.cwd === workspace));
  const leftRead = await evidence('left-list'), rightRead = await evidence('right-list');
  const [leftSessions, rightSessions] = await Promise.all([
    runtime.listSessions({ ...leftRead, profile: left, workspace }),
    runtime.listSessions({ ...rightRead, profile: right, workspace }),
  ]);
  const [a] = leftSessions, [b] = rightSessions;
  assert.equal(a.sessionId, b.sessionId);
  assert.equal(a.title, 'Left');
  assert.equal(b.title, 'Right');
  assert.throws(() => assertCopilotSessionSelection(a.selection, right), /binding does not match/);
  const aRun = await importCopilotTranscript(a, { readJournal: runtime.readJournal, profile: left, directory: join(root, 'read-left') });
  const bRun = await importCopilotTranscript(b, { readJournal: runtime.readJournal, profile: right, directory: join(root, 'read-right') });
  assert.equal(aRun.sessionReplay.sessions[0].events.at(-1).body, 'Left');
  assert.equal(bRun.sessionReplay.sessions[0].events.at(-1).body, 'Right');
  assert.equal(aRun.source.readContext.profileId, left.profileId);
  assert.equal(Object.hasOwn(aRun, 'environmentBinding'), false);
  await assert.rejects(importCopilotTranscript(a, { readJournal: runtime.readJournal, profile: right, directory: join(root, 'refused-read') }));
  await writeFile(join(left.home, 'fixture.json'), JSON.stringify({ label: 'Left', login: 'another-fixture-login' }), { mode: 0o600 });
  await assert.rejects(importCopilotTranscript(a, { readJournal: runtime.readJournal, profile: left, directory: join(root, 'changed-account-read') }));
});

test('ambient override and unverified managed route refuse effects', async t => {
  const { root, workspace, profileFor, evidence } = await setup(t);
  const profile = await profileFor('Bound');
  for (const key of ['GH_TOKEN', 'COPILOT_PROVIDER_NEW', 'COPILOT_HOME', 'GH_CONFIG_DIR', 'COPILOT_CACHE_HOME'])
    assert.throws(() => assertCopilotEnvironment({ ...profile.env, [key]: '' }), /ambient Copilot/);
  const paths = await evidence('invalid');
  await assert.rejects(fixtureCopilotRuntime(root).discover({ ...paths, profile: { ...profile, accountQualification: null }, workspace }), /verified account scope/);
  await assert.rejects(paths.log(), { code: 'ENOENT' });
});

async function runCapture(t, settings = {}, overrides = {}) {
  const { root, workspace, profileFor, evidence } = await setup(t);
  const profile = await profileFor('Bound', settings);
  const paths = await evidence('capture');
  const controller = new AbortController();
  const requests = [], turns = [], checkpoints = [], taskEnds = [];
  let resolveQueued;
  const queued = new Promise(resolve => { resolveQueued = resolve; });
  const runtime = createClientRuntime({ runtimes: { copilot: settings.escapedDescendant
    ? createCopilotRuntime({ acquireAccount: async () => ({ run: action => action(), release: async () => {} }) }) : fixtureCopilotRuntime(root) } });
  const result = runtime.capture({ jobId: 'fixture-job', executionMode: 'profile', profile, workspace,
    execution: { model: 'auto', permissionMode: 'manual' }, task: 'Exact fixture task.',
    processOptions: { ...paths, env: profile.env, timeoutMs: 4000, signal: controller.signal },
    onSession: async (run, evidence) => { checkpoints.push([run.nativeReference?.sessionId, evidence.checkpoint, evidence.shutdown && { ...evidence.shutdown }]); },
    onTurn: async turn => { turns.push(turn); },
    onTaskEnd: async evidence => { taskEnds.push(evidence); },
    onNativeRequest: (request, { signal }) => new Promise((resolve, reject) => {
      requests.push({ request, resolve });
      signal.addEventListener('abort', () => reject(Error('Stopped fixture')), { once: true });
      if (requests.length === 2) resolveQueued();
    }),
    ...overrides,
  });
  const waiting = Promise.race([queued, result.then(value => assert.fail(value.run.reason))]);
  waiting.catch(() => {});
  return { controller, requests, turns, checkpoints, taskEnds, result, queued: waiting, paths };
}

test('qualified capture queues path and command approvals and distinguishes shell yield from typed exit', async t => {
  const { requests, turns, checkpoints, taskEnds, queued, result, paths } = await runCapture(t, { missingIdleTimestamp: true });
  await queued;
  assert.deepEqual(requests.map(row => row.request.params.category), ['path', 'commands']);
  assert.equal(requests[0].request.params.itemId, requests[1].request.params.itemId);
  assert.notEqual(requests[0].request.id, requests[1].request.id);
  assert.equal(requests[0].request.params.action.commandSegments[0].staticTokens, null);
  requests[0].resolve({ kind: 'approve-once' });
  requests[1].resolve({ kind: 'reject' });
  const capture = await result;
  assert.equal(capture.process.shutdown.groupTerminated, true);
  assert.deepEqual(capture.capture.shutdown, capture.process.shutdown);
  assert.deepEqual(checkpoints.at(-1).slice(1), ['final', capture.process.shutdown]);
  assert.equal(capture.response.text, 'Synthetic final answer.');
  assert.equal(capture.response.status, 'complete');
  assert.equal(capture.run.nativeReference.turnId, turns.at(-1).turnId);
  assert.equal(capture.run.settingsEvidence.sent.model, 'auto');
  assert.equal(capture.run.settingsEvidence.confirmed.route, 'balance');
  assert.equal(capture.run.settingsEvidence.observed.model, 'fixture-routed-model');
  assert.equal(capture.run.sessionReplay.sessions[0].events.filter(row => row.role === 'assistant').at(-1).body, 'Synthetic final answer.');
  assert.equal(capture.run.toolInvocations.find(tool => tool.toolName === 'bash').exitCode, 0);
  assert.deepEqual(capture.run.events.filter(row => row.shell).map(row => [row.toolName, row.shell.state, row.shell.exitCode]),
    [['bash', 'yielded', null], ['read_bash', 'exited', 0]]);
  assert.equal(checkpoints[0][1], 'native-session-started');
  const replay = capture.run.sessionReplay.sessions[0].events;
  assert.equal(replay.at(-1).kind, 'session');
  assert.equal(replay.at(-1).status, 'completed');
  assert.equal(replay.at(-1).timestampSource, 'observed');
  assert.equal(replay[0].timestampSource, 'native');
  assert.equal(replay[0].turnId, 'turn-1');
  assert.equal(replay.findLast(event => event.role === 'assistant').turnId, turns.at(-1).turnId);
  const call = replay.find(event => event.kind === 'tool-call');
  const toolResult = replay.find(event => event.kind === 'tool-result' && event.callId === call.callId);
  assert.equal(call.relatedEventId, toolResult.id);
  assert.equal(toolResult.relatedEventId, call.id);
  assert.equal(capture.run.coverage.timeline, 'observed');
  assert.equal(capture.run.coverage.tools, 'observed');
  assert.equal(taskEnds.length, 1);
  assert.equal(taskEnds[0].complete, true);
  assert.equal(taskEnds[0].nativeEndedAt, null);
  assert.equal(taskEnds[0].at, replay.at(-1).timestamp);
  assert.equal(taskEnds[0].processGroupStopped, true);
  assert.equal(taskEnds[0].childAgentsComplete, false);
  const wire = await paths.log();
  assert.equal(wire.filter(row => row.method === 'session.send').length, 1);
  assert.equal(wire.find(row => row.method === 'session.send').params.prompt, 'Exact fixture task.');
  assert.deepEqual(wire.filter(row => row.method === 'session.permissions.handlePendingPermissionRequest').map(row => row.params.result.kind),
    ['approve-once', 'reject']);
  assert.ok(wire.every(row => row.params?.trustWorkingDirectory === undefined));
});

test('Copilot keeps per-request usage and only associates usage from linked subagents', async t => {
  const { result, paths } = await runCapture(t, { accountingEvidence: true });
  const { run, response, process } = await result;
  assert.equal(response.status, 'complete');
  assert.equal(process.shutdown.groupTerminated, true);
  const root = run.nativeReference.sessionId;
  const { observations, childAgents, unattributedChildUsage, unattributedRootUsage, startupUsageOmitted } = run.usage;
  assert.deepEqual(observations.map(row => [row.nativeEventId, row.inputTokens, row.agentId, row.turnId, row.attribution, row.phase]), [
    ['startup-usage', 15, root, null, 'root', 'startup'],
    ['root-usage-one', 100, root, 'fixture-turn', 'root', 'task'],
    ['child-usage', 80, 'fixture-child', null, 'child', 'task'],
    ['root-usage-two', 150, root, 'fixture-turn', 'root', 'task'],
  ]);
  assert.deepEqual(childAgents, [{ parentAgentId: root, agentId: 'fixture-child', toolCallId: 'fixture-task',
    rootTurnId: 'fixture-turn', nativeEventId: 'child-start' }]);
  assert.deepEqual(observations.map(row => row.accounting.sourceSessionId), [root, root, root, root]);
  assert.deepEqual(observations.map(row => row.accounting.sequence), [1, 2, 3, 5]);
  assert.deepEqual(observations.map(row => row.accounting.usageId), [
    'startup-usage-usage', 'root-usage-one-usage', 'child-usage-usage', 'root-usage-two-usage',
  ]);
  assert.ok(observations.every(row => row.scope === 'request' && row.observedAt !== null));
  assert.ok(observations.every(row => row.cacheReadTokens === 5 && row.cacheWriteTokens === 2
    && row.reasoningTokens === 3 && row.durationMs === 12.5));
  assert.equal(observations[2].interactionType, 'conversation-subagent');
  assert.equal(observations[2].model, 'fixture-child-model');
  assert.equal(run.source.model, 'fixture-routed-model');
  assert.equal(run.usage.total, null);
  assert.equal(run.coverage.usage, 'partial');
  assert.equal(unattributedChildUsage, 1);
  assert.equal(unattributedRootUsage, 0);
  assert.equal(startupUsageOmitted, 0);
  assert.equal((await paths.log()).filter(row => row.method === 'session.send').length, 1);
});

test('Copilot usage ignores replayed and unowned child observations and leaves unknown counters empty', () => {
  const sessionId = 'owned-session', turnId = 'root-turn', decoder = createCopilotDecoder({ sessionId, cwd: '/fixture' });
  const consume = (id, type, data, fields = {}) => decoder.consume({ id, type, sessionId, data, ...fields });
  consume('root-start', 'assistant.turn_start', { turnId });
  consume('task-start', 'tool.execution_start', { turnId, toolCallId: 'delegation', toolName: 'task' });
  consume('child-start', 'subagent.started', { toolCallId: 'delegation' }, { agentId: 'child' });
  consume('child-replay', 'assistant.usage', { inputTokens: 1000 }, { agentId: 'child', checkpoint: true });
  consume('child-foreign', 'assistant.usage', { inputTokens: 1000 }, { agentId: 'child', sessionId: 'foreign-session' });
  consume('child-unidentified', 'assistant.usage', { inputTokens: 1000, interactionType: 'conversation-subagent' });
  consume('child-conflict', 'assistant.usage', { inputTokens: 1000, agentId: 'different-child' }, { agentId: 'child' });
  consume('child-linked', 'assistant.usage', { inputTokens: 80, cacheReadTokens: -1, parentToolCallId: 'delegation',
    copilotUsage: { private: 'unused billing data' }, providerCallId: 'unused provider tracing identifier' });
  consume('root-end', 'assistant.turn_end', { turnId });
  consume('root-unassigned', 'assistant.usage', { inputTokens: 12 });
  consume('root-final', 'assistant.usage', { turnId, inputTokens: 100 });
  const { usage, unattributedChildUsage } = decoder.snapshot();
  assert.deepEqual(usage.map(row => [row.nativeEventId, row.inputTokens, row.agentId, row.turnId]), [
    ['child-linked', 80, 'child', null], ['root-unassigned', 12, sessionId, null], ['root-final', 100, sessionId, turnId],
  ]);
  assert.equal(usage[0].cacheReadTokens, null);
  assert.equal(usage[0].cacheWriteTokens, null);
  assert.equal(usage[0].reasoningTokens, null);
  assert.equal(JSON.stringify(usage).includes('unused'), false);
  assert.equal(unattributedChildUsage, 3);
});

test('cancel aborts the owned session before teardown and ignores stale decisions', async t => {
  const { controller, requests, queued, result, paths } = await runCapture(t);
  await queued;
  controller.abort();
  requests[0].resolve({ kind: 'approve-once' });
  const capture = await result;
  assert.equal(capture.process.status, 'cancelled');
  assert.equal(capture.process.shutdown.abortAcknowledged, true);
  assert.equal(capture.process.shutdown.nativeAbortedIdle, true);
  assert.equal(capture.process.shutdown.groupTerminated, true);
  assert.deepEqual(capture.capture.shutdown, capture.process.shutdown);
  const methods = (await paths.log()).map(row => row.method);
  assert.ok(methods.indexOf('session.abort') < methods.indexOf('session.detach'));
  assert.equal(methods.includes('session.permissions.handlePendingPermissionRequest'), false);
});

test('comparison allows outbound network and preserves the selected Copilot sandbox and exact session grant', async t => {
  const saved = { enabled: true, allowBypass: true, userPolicy: { filesystem: { deniedPaths: ['/fixture/denied'] },
    network: { allowOutbound: false, allowLocalNetwork: false, blockedHosts: ['blocked.invalid'] } } };
  const { requests, queued, result, paths } = await runCapture(t, { sandbox: saved, sessionApproval: true },
    { executionMode: 'audit', approvalsReviewer: 'user', networkAccess: true });
  await queued;
  assert.deepEqual(requests[0].request.params.availableDecisions, ['approve-once', 'reject']);
  assert.deepEqual(requests[1].request.params.availableDecisions, ['approve-once', 'approve-for-session', 'reject']);
  requests[0].resolve({ kind: 'reject' });
  requests[1].resolve({ kind: 'approve-for-session' });
  const capture = await result;
  assert.equal(capture.response.status, 'complete');
  assert.equal(capture.run.settingsEvidence.sent.networkAccess, true);
  const wire = await paths.log();
  assert.deepEqual(wire.find(row => row.method === 'session.create').params.sandboxConfig, { ...saved, allowBypass: false,
    userPolicy: { ...saved.userPolicy, network: { ...saved.userPolicy.network, allowOutbound: true } } });
  assert.deepEqual(wire.find(row => row.method === 'session.options.update').params.sandboxConfig,
    wire.find(row => row.method === 'session.create').params.sandboxConfig);
  const grant = wire.find(row => row.params?.result?.kind === 'approve-for-session').params;
  assert.equal(grant.requestId, requests[1].request.id);
  assert.equal(grant.decisionContext.source, 'human_response');
  assert.deepEqual(grant.result.approval, { kind: 'commands', commandIdentifiers: ['/bin/sleep'] });
  assert.doesNotMatch(await readFile(paths.stdoutPath, 'utf8'), /PRIVATE_FIXTURE_SETTING/);
});

test('Copilot automatic review preserves a sandbox opt-out and asks for residual decisions', async t => {
  const interact = [];
  const { result, paths } = await runCapture(t, { assistedAssessment: true, sandbox: { userPolicy: {} } }, {
    executionMode: 'audit', execution: {}, approvalsReviewer: 'auto_review', networkAccess: true,
    onNativeRequest: async request => { interact.push(request); return { kind: 'reject' }; },
  });
  assert.equal((await result).response.status, 'complete');
  assert.deepEqual(interact.map(row => row.params.category), ['path']);
  const wire = await paths.log();
  assert.equal(wire.find(row => row.method === 'session.create').params.sandboxConfig, undefined);
  assert.equal(wire.find(row => row.method === 'session.permissions.setMode').params.mode, 'assisted');
  const allowed = wire.find(row => row.params?.decisionContext?.source === 'assisted_approval').params;
  assert.equal(allowed.requestId, 'request-4');
  assert.deepEqual(allowed.result, { kind: 'approve-once' });
});

test('autonomous Copilot uses native assisted review and settles unmatched requests without the UI', async t => {
  const { result, paths } = await runCapture(t, { assistedAssessment: true }, {
    executionMode: 'audit', execution: {}, autonomous: true, networkAccess: false,
    onNativeRequest: async () => { assert.fail('Autonomous mode cannot send a request to a person.'); },
  });
  const capture = await result;
  assert.equal(capture.response.status, 'complete');
  assert.ok(capture.run.warnings.includes('autonomous-input-required'));
  assert.equal(capture.run.settingsEvidence.confirmed.permissionMode, 'assisted');
  const wire = await paths.log();
  assert.deepEqual(wire.find(row => row.method === 'session.create').params.sandboxConfig,
    { enabled: true, allowBypass: false, userPolicy: { network: { allowOutbound: false } } });
  const decisions = wire.filter(row => row.method === 'session.permissions.handlePendingPermissionRequest');
  assert.deepEqual(decisions.map(row => [row.params.result.kind, row.params.decisionContext.source]),
    [['user-not-available', 'unattended_fallback'], ['approve-once', 'assisted_approval']]);
});

for (const barrier of ['sandboxBlocked', 'sandboxUpdateRefused']) {
  test(`Copilot sandbox admission failure (${barrier}) prevents model submission`, async t => {
    const { result, paths } = await runCapture(t, { [barrier]: true }, { executionMode: 'audit', networkAccess: false });
    assert.match((await result).run.reason, /did not confirm an available native sandbox/);
    assert.equal((await paths.log()).some(row => row.method === 'session.send'), false);
  });
}

test('wrong native working directory prevents initial submission', async t => {
  const { result, paths, queued, checkpoints } = await runCapture(t, { wrongCwd: true });
  queued.catch(() => {});
  const capture = await result;
  assert.match(capture.run.reason, /exact working directory/);
  assert.equal(capture.process.shutdown.groupTerminated, true);
  assert.equal(capture.run.nativeReference?.sessionId ?? null, null);
  assert.deepEqual(checkpoints, []);
  assert.ok(!(await paths.log()).some(row => row.method === 'session.send'));
});

test('ordinary review uses the client registry and retains the exact Copilot final response', async t => {
  const { root, profileFor } = await setup(t);
  const profile = await profileFor('Review', { noTools: true });
  const store = { directory: join(root, 'store') };
  await mkdir(store.directory, { mode: 0o700 });
  const run = id => ({ id, source: { threadId: id }, turns: [], checks: [] });
  const service = createUiReviewTasks({ store,
    resolveComparison: async () => ({ title: 'Fixture report', value: { schemaVersion: 1, kind: 'audit-comparison',
      id: 'fixture-pair', status: 'partial', left: run('left'), right: run('right') } }),
    context: {
      resolveProfile: async () => profile, recheckProfile: async () => profile,
      reserve: async () => {}, release: async () => {},
      lockOptions: { lockPath: join(root, 'desktop.lock'), isAlive: () => false },
      clientRuntimes: { copilot: fixtureCopilotRuntime(root) },
    } });
  t.after(() => service.close());
  const preview = await service.previewReviewTask({ ref: 's.fixture', profile: 'Review', prompt: 'Review the evidence.' });
  const { id } = await service.startReviewTask({ ref: 's.fixture', previewToken: preview.previewToken });
  let result;
  for (let index = 0; index < 150; index++) {
    result = await service.reviewTask({ id });
    if (['completed', 'failed', 'cancelled', 'uncertain'].includes(result.status)) break;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.equal(result.status, 'completed', result.error);
  assert.equal(result.response.text, 'Synthetic final answer.');
  assert.equal(result.shutdown.groupTerminated, true);
  const saved = JSON.parse(await readFile(join(store.directory, 'review-tasks', id, 'task.json'), 'utf8'));
  assert.equal(saved.nativeReference.client, 'copilot');
  assert.equal(saved.nativeReference.sessionId, saved.threadId);
  assert.equal(saved.settingsEvidence.observed.model, 'fixture-routed-model');
});

test('an observed out-of-group descendant keeps shutdown uncertain after the CLI closes', async t => {
  const { queued, requests, result } = await runCapture(t, { escapedDescendant: true });
  await queued;
  // Let the macOS ancestry sampler observe the deliberately separate fixture group.
  await new Promise(resolve => setTimeout(resolve, 350));
  requests[0].resolve({ kind: 'approve-once' });
  requests[1].resolve({ kind: 'reject' });
  const capture = await result;
  assert.equal(capture.response.status, 'complete');
  assert.equal(capture.process.shutdown.childClosed, true);
  assert.equal(capture.process.shutdown.groupTerminated, false);
  assert.ok(capture.process.shutdown.trackedProcesses >= 2);
  assert.deepEqual(capture.capture.shutdown, capture.process.shutdown);
  assert.equal(capture.capture.shutdown.ancestryUncertain, true);
});

test('final capture retains false shutdown facts without inventing missing worker fields', async t => {
  const { root, workspace, profileFor, evidence } = await setup(t);
  const profile = await profileFor('Missing shutdown facts');
  const shutdown = { groupTerminated: false, sdkStopJoined: false, childClosed: false };
  const runtime = createCopilotRuntime({ acquireAccount: async () => ({ run: action => action(), release: async () => {} }),
    launch: () => ({ result: Promise.resolve({
      failure: 'Fixture stopped before session', shutdown, output: {},
    }) }) });
  const result = await runtime.capture({ executionMode: 'profile', profile, workspace,
    execution: { model: 'auto', permissionMode: 'manual' }, task: 'Fixture task.',
    processOptions: { ...await evidence('missing-facts'), env: profile.env }, onSession: async () => {} });
  assert.deepEqual(result.capture.shutdown, result.process.shutdown);
  assert.equal(result.capture.checkpoint, 'final');
  assert.equal(result.capture.shutdown.sdkStopJoined, false);
  assert.equal(result.capture.shutdown.childClosed, false);
  for (const key of ['abortAcknowledged', 'trackedProcesses', 'ancestryCoverage', 'ancestryUncertain'])
    assert.equal(Object.hasOwn(result.capture.shutdown, key), false);
});

test('a worker constructor failure releases its shared account reader before any native process exists', async t => {
  const { root, workspace, profileFor, evidence } = await setup(t);
  const profile = await profileFor('No worker');
  let released = 0;
  const runtime = createCopilotRuntime({ acquireAccount: async () => ({ run: action => action(), release: async () => { released++; } }),
    launch: () => { throw new Error('Fixture constructor failure'); } });
  await assert.rejects(runtime.discover({ ...await evidence('constructor'), profile, workspace }), /Fixture constructor failure/);
  assert.equal(released, 1);
});

test('a different current auth route stops before Copilot discovery or submission', async t => {
  const { root, profileFor, workspace, evidence } = await setup(t);
  const profile = await profileFor('Changed', { authType: 'gh-cli' });
  const paths = await evidence('changed-discovery');
  await assert.rejects(fixtureCopilotRuntime(root).discover({ ...paths, profile, workspace }), /account scope is unverified/);
  assert.deepEqual((await paths.log()).map(row => row.method), ['connect', 'status.get', 'auth.getStatus', 'runtime.shutdown']);
});

test('permission validation refuses altered action ownership and any persistent decision', async () => {
  const rows = JSON.parse(await readFile(fixture('events.json'), 'utf8'));
  const event = rows.find(row => row.data.promptRequest?.kind === 'commands');
  const scope = [event.data.ownerSessionId, 'turn-fixture', '@WORKSPACE@'];
  assert.equal(copilotPermission(event, ...scope).params.category, 'commands');
  assert.throws(() => copilotDecision({ kind: 'approve-for-session' }, copilotPermission(event, ...scope, { allowSessionGrant: true })), /Approve once or Reject/);
  event.data.promptRequest.commandIdentifiers = ['/bin/echo'];
  assert.throws(() => copilotPermission(event, ...scope), /does not match/);
  assert.throws(() => copilotDecision({ kind: 'approve-for-session' }), /Approve once or Reject/);
  assert.throws(() => copilotDecision({ kind: 'approve-once', scope: 'location' }), /Approve once or Reject/);
});

test('a separately qualified native user route is carried through bound list and import', async t => {
  const { profileFor, workspace, evidence, root } = await setup(t);
  const profile = await profileFor('UserRoute', { authType: 'user' });
  const paths = await evidence('user-list');
  const runtime = fixtureCopilotRuntime(root);
  const [row] = await runtime.listSessions({ ...paths, profile, workspace });
  assert.equal(row.selection.authType, 'user');
  assert.equal(row.selection.accountScope, 'per-root');
  const imported = await importCopilotTranscript(row, { readJournal: runtime.readJournal, profile, directory: join(root, 'user-import') });
  assert.equal(imported.source.readContext.authType, 'user');
  assert.equal(imported.source.readContext.accountScope, 'per-root');
  assert.equal(JSON.stringify(imported).includes(row.selection.accountToken), false);
});
