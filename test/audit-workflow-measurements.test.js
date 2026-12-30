import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { presentWorkflowMeasurements } from '../src/audit-workflow-measurements.js';
import { compareUsageScopes } from '../src/audit-usage-presentation.js';
import { compareAuditRuns } from '../src/audit-report.js';
import { presentComparison } from '../src/audit-presentation.js';
import { exportAuditReport, readAuditReport } from '../src/audit-store.js';
import { nativeUsageAccounting } from '../src/audit-usage.js';

function fixture() {
  const values = { inputTokens: 100, cachedInputTokens: 70, outputTokens: 20,
    reasoningOutputTokens: 5, cacheWriteInputTokens: 0, totalTokens: 120 };
  const agents = [{ id: 'root', parentId: null, role: 'root', depth: 0 },
    { id: 'child', parentId: 'root', role: 'child', depth: 1 }];
  return { agents, source: { threadId: 'root', kind: 'native-app-server-v2',
    version: '0.163.0-alpha.10.2', historyMode: 'paginated', freshThread: true },
    coverage: { agents: 'complete', timeline: 'complete', usage: 'complete' },
    usage: { accounting: nativeUsageAccounting('0.163.0-alpha.10.2'),
      root: { total: values }, child: { total: values }, observations: agents.map(a => ({
        agentId: a.id, turnId: a.id, total: values, last: values, disposition: 'accepted',
        source: 'thread/tokenUsage/updated', mode: 'snapshot' })) },
    turns: agents.map(a => ({ agentId: a.id, turnId: a.id, status: 'completed' })),
    sessionReplay: { sessions: agents.map((a, i) => ({ id: a.id, parentId: a.parentId,
      events: [{ timestamp: `2026-10-29T00:00:0${i}Z` }, { timestamp: `2026-10-29T00:01:0${i}Z` }] })) },
    metrics: { taskMs: 70_000 } };
}

test('workflow elapsed span covers overlapping sessions without adding their durations', () => {
  const result = presentWorkflowMeasurements(fixture());
  assert.equal(result.durationMs, 61_000);
  assert.equal(result.runnerDurationMs, 70_000);
  assert.match(result.timingNote, /Concurrent agent spans are not added/);
  assert.equal(result.usageStatus, 'validated');
  assert.deepEqual(result.counters, { input: 200, cachedInput: 140, output: 40, reasoning: 10, total: 240 });
});

test('unsupported versions and forged stored totals cannot promote a workflow sum', () => {
  const run = fixture(); run.source.version = 'unsupported'; run.usage.accounting = null;
  run.usage.workflow = { status: 'complete', values: { totalTokens: 240 } };
  const result = presentWorkflowMeasurements(run);
  assert.equal(result.usageStatus, 'unvalidated');
  assert.equal(result.counters.total, null);
  assert.match(result.usageNote, /for Codex unsupported/);
  assert.match(result.usageNote, /ownership and starting baselines/);
});

test('unvalidated accounting names the recorded client and does not infer a missing one from the version', () => {
  for (const [source, clientIdentity, note] of [
    [{ kind: 'claude-agent-sdk', version: '2.1.326' }, { client: 'claude-code' }, 'for Claude Code 2.1.326'],
    [{ kind: 'copilot-sdk-stdio', version: '1.0.107' }, undefined, 'for GitHub Copilot 1.0.107'],
    [{ kind: 'unknown', version: '2.1.326' }, undefined, 'accounting has not been validated'],
  ]) {
    const result = presentWorkflowMeasurements({ source, clientIdentity });
    assert.equal(result.usageStatus, 'unvalidated');
    assert.equal(result.counters.total, null);
    assert.ok(result.usageNote.includes(note), result.usageNote);
  }
});

test('missing usage, contradictory summaries and incomplete children stay unavailable', () => {
  for (const change of [run => { run.usage.observations.pop(); },
    run => { run.usage.child = { total: { ...run.usage.child.total, totalTokens: 999 } }; },
    run => { run.coverage.agents = 'partial'; }]) {
    const run = fixture(); change(run);
    const result = presentWorkflowMeasurements(run);
    assert.equal(result.usageStatus, 'unavailable');
    assert.equal(result.counters.total, null);
  }
});

test('orphan, duplicate and missing timestamp evidence cannot imply a complete duration', () => {
  const run = fixture(); run.agents[1].parentId = 'missing';
  assert.equal(presentWorkflowMeasurements(run).durationMs, null);
  const duplicate = fixture(); duplicate.sessionReplay.sessions.push(duplicate.sessionReplay.sessions[0]);
  assert.equal(presentWorkflowMeasurements(duplicate).durationMs, null);
  const partial = fixture(); partial.sessionReplay.sessions.pop();
  assert.equal(presentWorkflowMeasurements(partial).durationMs, 60_000);
  assert.match(presentWorkflowMeasurements(partial).timingNote, /full workflow duration is unknown/);
});

test('zero usage remains recorded zero and replay discovery limitations remain visible', () => {
  const run = fixture();
  for (const row of run.usage.observations) {
    row.total = Object.fromEntries(Object.keys(row.total).map(key => [key, 0]));
    row.last = row.total;
  }
  run.usage.root.total = run.usage.child.total = run.usage.observations[0].total;
  run.sessionReplay.sessions[0].limits = [{ kind: 'child-discovery-partial' }];
  const result = presentWorkflowMeasurements(run);
  assert.equal(result.counters.total, 0);
  assert.equal(result.usageStatus, 'partial');
  assert.match(result.usageNote, /not a validated whole-workflow total/);
  assert.match(result.coverageNote, /replay alone does not prove/);
});

test('missing replay or incomplete discovery cannot promote captured counters to a whole workflow', () => {
  for (const change of [run => { delete run.sessionReplay; },
    run => { run.sessionReplay.sessions = []; },
    run => { run.sessionReplay.sessions.pop(); },
    run => { run.sessionReplay.sessions[1] = run.sessionReplay.sessions[0]; },
    ...['child-discovery-unavailable', 'child-count-limit', 'child-depth-limit'].map(kind =>
      run => { run.sessionReplay.sessions[0].limits = [{ kind }]; })]) {
    const run = fixture(); change(run);
    const result = presentWorkflowMeasurements(run);
    assert.equal(result.usageStatus, 'partial');
    assert.equal(result.counters.total, 240);
    assert.match(result.usageNote, /not a validated whole-workflow total/);
  }
});

function measuredPair() {
  const left = { ...fixture(), id: 'left', status: 'ready', comparisonConditions: { schemaVersion: 1, taskFingerprint: 'a'.repeat(64) } };
  const right = { ...fixture(), id: 'right', status: 'ready', comparisonConditions: { schemaVersion: 1, taskFingerprint: 'a'.repeat(64) } };
  right.usage.root.total.inputTokens = 80;
  right.usage.root.total.totalTokens = 100;
  delete right.usage.root.total.cacheWriteInputTokens;
  const ids = { root: '11111111-1111-4111-8111-111111111111', child: '22222222-2222-4222-8222-222222222222' };
  for (const run of [left, right]) {
    run.comparisonConditions.baseline = { commit: '1'.repeat(40), tree: '2'.repeat(40) };
    run.source.threadId = ids.root;
    for (const [agentId, id] of Object.entries(ids)) {
      run.usage[id] = run.usage[agentId];
      delete run.usage[agentId];
    }
    for (const row of [...run.turns, ...run.usage.observations]) row.agentId = ids[row.agentId];
    for (const agent of run.agents) {
      agent.id = ids[agent.id];
      agent.parentId = ids[agent.parentId] ?? null;
    }
    run.sessionReplay = { ...run.sessionReplay, schemaVersion: 1, kind: 'session-replay',
      sessions: run.sessionReplay.sessions.map((session, depth) => ({
        id: ids[session.id], parentId: ids[session.parentId] ?? null, depth, status: 'ready',
        events: [], limits: [], source: { fingerprint: 'c'.repeat(64) },
      })) };
  }
  return [left, right];
}

test('preserves verified workflow input differences through export even when another counter is absent', async t => {
  const [left, right] = measuredPair();
  const comparison = compareAuditRuns(left, right);
  const usage = presentComparison(comparison).usageComparison;
  assert.equal(usage.status, 'comparable', usage.reason);
  assert.equal(usage.a.counters.input, 200);
  assert.equal(usage.b.counters.input, 160);
  assert.equal(usage.b.counters.cacheWrite, null);
  assert.equal(usage.inputDelta, -40);
  assert.equal(usage.inputPercentDelta, -20);
  const directory = await mkdtemp(join(tmpdir(), 'xfx-usage-comparison-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const output = join(directory, 'comparison.audit.json');
  await exportAuditReport(comparison, { output });
  right.usage.observations.push({ agentId: 'unowned', turnId: 'later' });
  assert.deepEqual(presentComparison(await readAuditReport(output)).usageComparison, usage);
});

test('withholds workflow percentages when coverage, versions, task or output modes cannot be verified', () => {
  for (const change of [
    run => { run.sessionReplay.sessions.pop(); },
    run => { run.usage.observationsOmitted = 1; },
    run => { run.usage.accounting = nativeUsageAccounting(run.source.version = '0.164.0'); },
    run => { run.comparisonConditions.taskFingerprint = 'b'.repeat(64); },
    run => { run.comparisonConditions.baseline.tree = '3'.repeat(40); },
    run => { delete run.comparisonConditions.baseline; },
    run => { run.comparisonConditions.requestedTemporary = { outputMode: 'compact' }; },
  ]) {
    const [left, right] = measuredPair();
    change(right);
    const usage = compareUsageScopes(left, right);
    assert.notEqual(usage.status, 'comparable');
    assert.equal(usage.inputDelta, null);
    assert.equal(usage.inputPercentDelta, null);
    assert.equal(usage.a.counters.input, 200);
  }
});

test('mixed provider scopes preserve measured values without a workflow comparison', () => {
  const [codex] = measuredPair();
  const claude = { source: { kind: 'claude-agent-sdk' }, usage: { observations: [{ source: 'claude-sdk-result',
    scope: 'single-submission', values: { input_tokens: 15, cache_read_input_tokens: 2, output_tokens: 5 } }] } };
  const usage = compareUsageScopes(codex, claude);
  assert.equal(usage.status, 'incompatible');
  assert.equal(usage.a.counters.input, 200);
  assert.equal(usage.b.counters.uncachedInput, 15);
  assert.equal(usage.b.counters.input, null);
  assert.equal(usage.inputPercentDelta, null);
});
