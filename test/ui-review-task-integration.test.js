import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fsPromises from 'node:fs/promises';
import { chmod, rm, readFile, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { createUiRunsFixture } from '../test-support/ui-runs-fixture.js';
import { seedNativeHistory } from '../test-support/ui-review-browser-fixture.js';
import { record } from '../src/metadata.js';

const advertisedModels = ['gpt-6-luna', 'fixture-explicit-model', 'fixture-unavailable', 'fixture-model-a', 'fixture-model-b',
  'c1-a', 'c1-b', 'c2-a', 'c2-b', 'r1', 'r2', 'conflict'].map((model, index) => ({ id: model, model, isDefault: index === 0,
    supportedReasoningEfforts: ['low', 'medium', 'high'].map(reasoningEffort => ({ reasoningEffort })) }));
const catalogContext = { discover: async ({ profile, workspace }) => ({ status: 'ready', source: 'fixture-model/list',
  models: advertisedModels, scope: { environmentBinding: profile.environmentBinding, workspace },
  discoveredAt: new Date().toISOString(), process: { status: 'exited', shutdown: { groupTerminated: true } } }) };
const refreshCatalog = (app, workspace) => app.provider.refreshCatalog({ requestId: randomUUID(), profile: 'baseline', workspace });

const input = app => ({ task: 'Disposable paired review fixture', files: '', a: 'baseline', b: 'strict-review',
  repository: app.repository, commit: 'HEAD', checks: [] });
const timeout = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(read, predicate, message) {
  const end = Date.now() + 15000;
  let value;
  while (Date.now() < end) { value = await read(); if (predicate(value)) return value; await timeout(20); }
  assert.fail(typeof message === 'function' ? message(value) : message);
}

async function seedComparison(app) {
  const preview = await app.provider.runPreview(input(app));
  assert.equal(preview.ready, true);
  const started = await app.provider.startRun({ previewToken: preview.previewToken });
  const run = await until(() => app.provider.run({ id: started.id }), value => value.state !== 'running', 'fixture comparison did not finish');
  assert.equal(run.state, 'finished');
  return `e.${started.id}`;
}

function nativeRequest() {
  return { id: 7, method: 'item/commandExecution/requestApproval', params: {
    threadId: 'review-thread', turnId: 'review-turn', itemId: 'command-1', startedAtMs: 1,
    command: 'cat report.md', cwd: '/fixture/repository', availableDecisions: ['accept', 'decline'],
  } };
}
function captured(status, aborted = false) {
  return { process: { status: aborted ? 'cancelled' : 'exited', exitCode: aborted ? null : 0, elapsedMs: 4,
    shutdown: { groupTerminated: true, escapedDescendantsUnverified: true }, output: { bytes: 100, truncated: false } },
  run: { status: status === 'complete' ? 'ready' : 'partial', reason: status === 'complete' ? null : 'Fixture cancelled',
    source: { threadId: 'review-thread' }, agents: [{ id: 'review-thread', sessionId: 'review-session' }], turns: [], events: [], warnings: [] },
  capture: { status: status === 'complete' ? 'ready' : 'partial', checkpoint: 'final', errors: [], effectiveSettings: { model: 'fixture-model' } },
  response: { status, text: aborted ? 'partial fixture response' : '  A retained fixture response.  ',
    threadId: 'review-thread', turnId: 'review-turn', source: 'thread/read' } };
}

function reviewContext(mode = 'complete') {
  const calls = { captures: 0, process: null, waiting: null };
  const capture = async options => {
    calls.captures++;
    const processIdentity = { pid: 51001, started: 'fixture-review', command: 'fixture-capture', host: 'test' };
    await options.processOptions.onSpawn({ pid: processIdentity.pid, processIdentity });
    const session = { status: 'partial', source: { threadId: 'review-thread' }, agents: [], turns: [], events: [], warnings: [] };
    await options.onSession(session, { checkpoint: 'native-session-started', effectiveSettings: { model: 'fixture-model' } });
    await options.onTurn({ threadId: 'review-thread', turnId: 'review-turn' });
    if (mode === 'approval') {
      const request = nativeRequest();
      calls.waiting = options.onNativeRequest(request, { signal: options.processOptions.signal, item: null });
      await calls.waiting;
    } else if (mode === 'cancel') {
      await new Promise(resolve => {
        const stop = () => resolve();
        if (options.processOptions.signal.aborted) stop();
        else options.processOptions.signal.addEventListener('abort', stop, { once: true });
      });
    }
    const result = captured(mode === 'cancel' ? 'partial' : 'complete', mode === 'cancel');
    await options.onSession(result.run, result.capture);
    return result;
  };
  return { calls, context: { capture, accessOptions: {
    inspectResources: async () => ({ clients: [], pids: [], records: 0, partial: false }), processSnapshot: async () => [],
  } } };
}

function fakeCodexServer(earlyApproval = false, uniqueSessions = false, removedModel = null) {
  return `#!/usr/bin/env node
if (process.argv.includes('--version')) { process.stdout.write('codex 0.153.4\\n'); process.exit(0); }
const fs = require('node:fs');
const readline = require('node:readline');
const lines = readline.createInterface({ input: process.stdin });
const earlyApproval = ${JSON.stringify(earlyApproval)};
const suffix = ${JSON.stringify(uniqueSessions)} ? '-' + process.pid : '';
const threadId = 'ordinary-review-thread' + suffix, sessionId = 'ordinary-review-session' + suffix, turnId = 'ordinary-review-turn' + suffix;
const responseText = 'Reviewed the frozen report through the selected profile.';
const overrides = Object.fromEntries(process.argv.flatMap((arg, index) => {
  if (arg !== '-c') return [];
  const next = process.argv[index + 1], separator = next.indexOf('=');
  return [[next.slice(0, separator), JSON.parse(next.slice(separator + 1))]];
}));
let cwd = null, prompt = null;
const send = value => process.stdout.write(JSON.stringify(value) + '\\n');
lines.on('line', line => {
  const message = JSON.parse(line), { id, method, params = {} } = message;
  fs.appendFileSync(__filename + '.requests', method + '\\n');
  const result = value => send({ jsonrpc: '2.0', id, result: value });
  if (method === 'initialize') return result({ serverInfo: { name: 'fixture-codex', version: '0.153.4' } });
  if (method === 'initialized') return;
  if (method === 'model/list') return result({ data: ${JSON.stringify(advertisedModels)}.filter(model => model.model !== ${JSON.stringify(removedModel)}), nextCursor: null });
  if (method === 'skills/list') return result({ data: [{ cwd: params.cwds[0], skills: [], errors: [] }] });
  if (method === 'thread/start') {
    if (Object.hasOwn(params, 'cwd')) return send({ jsonrpc: '2.0', id,
      error: { code: -32602, message: 'Ordinary thread/start must inherit the process cwd' } });
    cwd = process.cwd();
    result({ cwd, model: overrides.model === 'fixture-unavailable' ? 'fixture-fallback' : overrides.model ?? 'gpt-6-luna', reasoningEffort: overrides.model_reasoning_effort ?? 'medium', thread: { id: threadId, sessionId, cwd } });
    send({ jsonrpc: '2.0', method: 'thread/started', params: { thread: { id: threadId, sessionId, cwd } } });
    return;
  }
  if (method === 'turn/start') {
    prompt = params.input[0].text;
    const marker = 'Frozen report: ';
    const reportPath = prompt.slice(prompt.indexOf(marker) + marker.length).split(String.fromCharCode(10))[0].trim();
    let reportText;
    try { reportText = fs.readFileSync(reportPath, 'utf8'); } catch { process.exit(31); }
    fs.writeFileSync(__filename + '.observed', JSON.stringify({ cwd: process.cwd(), reportPath, reportText, prompt, overrides }));
    if (earlyApproval) send({ jsonrpc: '2.0', id: 41, method: 'item/commandExecution/requestApproval', params: {
      threadId, turnId, itemId: 'early-command', startedAtMs: 1, command: 'cat report.md',
      cwd: process.cwd(), availableDecisions: ['accept', 'decline'],
    } });
    setTimeout(() => {
      result({ turn: { id: turnId, status: 'inProgress' } });
      send({ jsonrpc: '2.0', method: 'turn/started', params: { threadId, turn: { id: turnId, status: 'inProgress' } } });
      if (!earlyApproval) send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } });
    }, earlyApproval ? 400 : 0);
    return;
  }
  if (id === 41) {
    if (!earlyApproval || message.result?.decision !== 'decline') process.exit(32);
    send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } });
    return;
  }
  if (method === 'thread/read') return result({ thread: { id: threadId, sessionId, turns: [{ id: turnId, status: 'completed', itemsView: 'full',
    items: [{ id: 'report-read', type: 'commandExecution', command: 'cat report.md', status: 'completed',
      aggregatedOutput: 'report evidence '.repeat(22000), exitCode: 0 },
      { id: 'assistant-final', type: 'agentMessage', phase: 'final_answer', text: responseText }] }] } });
  if (method === 'turn/interrupt') return result({});
  send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Unsupported fixture method' } });
});
`;
}

async function fixture(t, mode = 'complete') {
  const harness = reviewContext(mode);
  const app = await createUiRunsFixture({ mode: {}, reviewContext: harness.context });
  t.after(() => app.close());
  return { ...app, reviewCalls: harness.calls };
}

async function previewTask(app, ref) {
  const options = await app.provider.reviews({ ref });
  assert.equal(options.reviewOptions.profiles.find(profile => profile.name === 'baseline').ready, true);
  const preview = await app.provider.previewReviewTask({ ref, profile: 'baseline', cwd: app.repository,
    prompt: 'Check the frozen comparison and cite it.', includeRecordedContent: false, timeoutMs: null });
  assert.equal(preview.ready, true);
  assert.equal(preview.timeoutMs, null);
  assert.equal(preview.inputs.length, 3);
  return preview;
}

async function staleTaskSnapshot(app, id, { unsafeReplacement = false } = {}) {
  const path = join(app.store.directory, 'review-tasks', id, 'task.json'), originalLstat = fsPromises.lstat;
  let injected = false, before, stale, current;
  fsPromises.lstat = async (...args) => {
    if (injected || args[0] !== path) return originalLstat(...args);
    before = await originalLstat(...args);
    injected = true;
    const value = JSON.parse(await readFile(path, 'utf8'));
    await record(path, value);
    if (unsafeReplacement) await chmod(path, 0o644);
    current = await originalLstat(path);
    stale = Object.assign(Object.create(Object.getPrototypeOf(before)), before, { nlink: 0 });
    return stale;
  };
  syncBuiltinESMExports();
  let returned;
  try { returned = await app.provider.reviewTask({ id }); }
  finally { fsPromises.lstat = originalLstat; syncBuiltinESMExports(); }
  if (unsafeReplacement) await chmod(path, 0o600);
  const fresh = await app.provider.reviewTask({ id });
  return { returned, fresh, injected,
    before: { dev: before.dev, ino: before.ino, mode: before.mode, nlink: before.nlink },
    stale: { dev: stale.dev, ino: stale.ino, mode: stale.mode, nlink: stale.nlink },
    current: { dev: current.dev, ino: current.ino, mode: current.mode, nlink: current.nlink } };
}

test('review response and frozen citations reopen after the originating comparison record disappears', async t => {
  const app = await fixture(t);
  const ref = await seedComparison(app);
  const preview = await previewTask(app, ref);
  const started = await app.provider.startReviewTask({ ref, previewToken: preview.previewToken });
  assert.equal(started.id, preview.previewToken);
  const task = await until(() => app.provider.reviewTask({ id: started.id }), value => value.status === 'completed', 'review task did not complete');
  assert.equal(task.status, 'completed');
  assert.equal(task.response.status, 'complete');
  assert.equal(task.response.text, '  A retained fixture response.  ');
  assert.equal(app.reviewCalls.captures, 1);

  await app.restartServer();
  await rm(join(app.store.directory, 'audits'), { recursive: true, force: true });
  assert.deepEqual(await app.provider.startReviewTask({ ref, previewToken: preview.previewToken }),
    { id: preview.previewToken }, 'same UUID reads durable attempt before needing volatile report or preview');
  assert.equal(app.reviewCalls.captures, 1, 'replayed Start never repeats model work');
  const frozen = await app.provider.report({ ref: `r.${started.id}` });
  assert.equal(frozen.title, task.title);
  assert.ok(frozen.a.profile && frozen.b.profile);
  assert.equal(frozen.verification.reviews.href, `/reports/r.${started.id}/reviews`);
  const reviews = await app.provider.reviews({ ref: `r.${started.id}` });
  assert.ok(reviews.reviewTasks.some(row => row.id === started.id && row.status === 'completed'));
  const reread = await app.provider.reviewTask({ id: started.id });
  assert.equal(reread.response.text, '  A retained fixture response.  ');
});

test('native approval waits on the review connection, records waiting state, and consumes one explicit answer', async t => {
  const app = await fixture(t, 'approval');
  const ref = await seedComparison(app), preview = await previewTask(app, ref);
  await app.provider.startReviewTask({ ref, previewToken: preview.previewToken });
  const waiting = await until(() => app.provider.reviewTask({ id: preview.previewToken }), task => task.status === 'waiting-for-user', 'approval was not made visible');
  assert.equal(waiting.pendingRequests.length, 1);
  assert.equal(waiting.pendingRequests[0].method, 'item/commandExecution/requestApproval');
  assert.equal(waiting.pendingRequests[0].params.command, 'cat report.md');
  await assert.rejects(app.provider.respondReviewTask({ id: waiting.id, requestId: waiting.pendingRequests[0].requestId, response: { decision: 'acceptForSession' } }), /not offered/);
  const result = await app.provider.respondReviewTask({ id: waiting.id, requestId: waiting.pendingRequests[0].requestId, response: { decision: 'decline' } });
  assert.equal(result.id, waiting.id);
  assert.deepEqual(result.pendingRequests, [], 'response clears the durable pending request before returning');
  const completed = await until(() => app.provider.reviewTask({ id: waiting.id }),
    task => task.status !== 'running' && task.status !== 'waiting-for-user', 'review did not finish after approval');
  assert.equal(completed.status, 'completed');
  await assert.rejects(app.provider.respondReviewTask({ id: waiting.id, requestId: waiting.pendingRequests[0].requestId, response: { decision: 'decline' } }), /no longer waiting/);
});

test('review task reads retry only safe atomic task-record replacements after a stale link-count snapshot', async t => {
  const app = await fixture(t, 'approval');
  const ref = await seedComparison(app), preview = await previewTask(app, ref);
  await app.provider.startReviewTask({ ref, previewToken: preview.previewToken });
  const waiting = await until(() => app.provider.reviewTask({ id: preview.previewToken }), task => task.status === 'waiting-for-user', 'approval was not made visible');
  const safe = await staleTaskSnapshot(app, waiting.id);
  const unsafe = await staleTaskSnapshot(app, waiting.id, { unsafeReplacement: true });
  assert.equal(safe.injected, true);
  assert.equal(safe.before.nlink, 1);
  assert.deepEqual([safe.stale.dev, safe.stale.ino, safe.stale.mode], [safe.before.dev, safe.before.ino, safe.before.mode]);
  assert.equal(safe.stale.nlink, 0);
  assert.notDeepEqual([safe.current.dev, safe.current.ino], [safe.before.dev, safe.before.ino]);
  assert.equal(safe.current.nlink, 1);
  assert.equal(safe.returned.status, 'waiting-for-user');
  assert.equal(safe.fresh.status, 'waiting-for-user');
  assert.equal(unsafe.injected, true);
  assert.equal(unsafe.current.mode & 0o077, 0o044);
  assert.equal(unsafe.returned.status, 'uncertain');
  assert.equal(unsafe.returned.error, 'durable-task-record-incomplete');
  assert.equal(unsafe.fresh.status, 'waiting-for-user');
  assert.equal(app.reviewCalls.captures, 1);
  await app.provider.respondReviewTask({ id: waiting.id, requestId: waiting.pendingRequests[0].requestId, response: { decision: 'decline' } });
  const completed = await until(() => app.provider.reviewTask({ id: waiting.id }), task => task.status === 'completed', 'review did not finish after approval');
  assert.equal(completed.status, 'completed');
});

test('review preview leaves no durable task or profile reservation', async t => {
  const app = await fixture(t);
  const ref = await seedComparison(app), options = await app.provider.reviews({ ref });
  const preview = await app.provider.previewReviewTask({ ref, profile: 'baseline', cwd: app.repository,
    prompt: 'A review prompt.', includeRecordedContent: false, timeoutMs: null });
  assert.equal(preview.ready, true);
  await assert.rejects(import('node:fs/promises').then(fs => fs.readdir(join(app.store.directory, 'review-tasks'))), { code: 'ENOENT' });
  assert.ok(options.reviewOptions.workspaces.some(row => row.path === app.repository && row.available));
});

test('ordinary review uses real capture against a disposable fake Codex executable', async t => {
  const app = await createUiRunsFixture({ mode: {}, catalogContext, reviewContext: { accessOptions: {
    inspectResources: async () => ({ clients: [], pids: [], records: 0, partial: false }), processSnapshot: async () => [],
  } } });
  t.after(() => app.close());
  await writeFile(app.executable, fakeCodexServer(), { mode: 0o700 });
  await chmod(app.executable, 0o700);
  const configPath = join(app.homes.baseline.home, 'config.toml');
  const configBefore = await readFile(configPath, 'utf8');
  const ref = await seedComparison(app);
  await refreshCatalog(app, app.repository);
  const preview = await app.provider.previewReviewTask({ ref, profile: 'baseline', cwd: app.repository,
    execution: { model: 'fixture-explicit-model', reasoningEffort: 'high' } });
  const started = await app.provider.startReviewTask({ ref, previewToken: preview.previewToken });
  const task = await until(() => app.provider.reviewTask({ id: started.id }), value => value.status === 'completed' || value.status === 'failed',
    'real capture did not reach a terminal state');
  assert.equal(task.status, 'completed', JSON.stringify(task));
  assert.equal(task.response.text, 'Reviewed the frozen report through the selected profile.');
  assert.equal(task.response.threadId, 'ordinary-review-thread');
  assert.equal(task.response.turnId, 'ordinary-review-turn');
  assert.deepEqual(task.shutdown, { status: 'confirmed', groupTerminated: true, processStatus: 'exited', exitCode: 0 });
  const observed = JSON.parse(await readFile(`${app.executable}.observed`, 'utf8'));
  assert.equal(observed.cwd, app.repository);
  assert.equal(observed.overrides.model, 'fixture-explicit-model');
  assert.equal(observed.overrides.model_reasoning_effort, 'high');
  assert.equal(task.nativeSettings.model, 'fixture-explicit-model');
  assert.equal(task.nativeSettings.reasoningEffort, 'high');
  assert.ok(observed.reportPath.endsWith('/report.md'));
  assert.ok(observed.reportText.trim().length > 0, 'fake Codex read the report file named in the actual task prompt');
  assert.ok(observed.prompt.includes(observed.reportPath));
  assert.equal(await readFile(configPath, 'utf8'), configBefore, 'ordinary review did not alter selected profile config');
  const unsupported = await app.provider.previewReviewTask({ ref, profile: 'baseline', cwd: app.repository,
    execution: { model: 'fixture-unavailable' } });
  const failed = await app.provider.startReviewTask({ ref, previewToken: unsupported.previewToken });
  const refused = await until(() => app.provider.reviewTask(failed), value => value.status === 'failed',
    'unsupported explicit model did not fail visibly');
  assert.match(refused.error, /did not confirm the requested model/);
  assert.equal(refused.nativeSettings.model, 'fixture-fallback');
  assert.deepEqual(JSON.parse(await readFile(`${app.executable}.observed`, 'utf8')), observed,
    'the mismatched native session never received a model turn');
});

test('two real app-server fixture processes retain early approvals and per-job settings on one home', async t => {
  const { mkdir } = await import('node:fs/promises');
  const app = await createUiRunsFixture({ catalogContext, reviewContext: { accessOptions: {
    inspectResources: async () => ({ clients: [], pids: [], records: 0, partial: false }), processSnapshot: async () => [],
  } } });
  t.after(() => app.close());
  await writeFile(app.executable, fakeCodexServer(true, true), { mode: 0o700 });
  const ref = await seedComparison(app), secondWorkspace = join(app.root, 'separate-workspace');
  await mkdir(secondWorkspace, { mode: 0o700 });
  await app.provider.bindProfile({ name: 'baseline', repository: secondWorkspace });
  await refreshCatalog(app, app.repository);
  await refreshCatalog(app, secondWorkspace);
  const selections = [
    { model: 'fixture-model-a', reasoningEffort: 'low', cwd: app.repository },
    { model: 'fixture-model-b', reasoningEffort: 'high', cwd: secondWorkspace },
  ];
  const ids = await Promise.all(selections.map(async ({ cwd, ...execution }) => {
    const preview = await app.provider.previewReviewTask({ ref, profile: 'baseline', cwd, execution });
    return (await app.provider.startReviewTask({ ref, previewToken: preview.previewToken })).id;
  }));
  const read = () => Promise.all(ids.map(id => app.provider.reviewTask({ id })));
  const waiting = await until(read, rows => rows.every(task => task.turnId && task.pendingRequests.length === 1),
    'early approvals and turn checkpoints were not both persisted');
  assert.ok(waiting.every(task => task.status === 'waiting-for-user'));
  const { observeAuditProcess } = await import('../src/audit-process.js');
  for (const id of ids) {
    const saved = JSON.parse(await readFile(join(app.store.directory, 'review-tasks', id, 'task.json'), 'utf8'));
    assert.notEqual(saved.process.processIdentity.command, '/bin/sh');
    assert.equal((await observeAuditProcess(saved.process.processIdentity)).status, 'running');
    assert.equal(saved.process.nativeIdentity.pid, saved.process.pid);
  }
  assert.notEqual(waiting[0].threadId, waiting[1].threadId);
  assert.notEqual(waiting[0].turnId, waiting[1].turnId);
  assert.notEqual(waiting[0].pendingRequests[0].requestId, waiting[1].pendingRequests[0].requestId);
  await Promise.all(waiting.map(task => app.provider.respondReviewTask({ id: task.id,
    requestId: task.pendingRequests[0].requestId, response: { decision: 'decline' } })));
  const done = await until(read, rows => rows.every(task => ['completed', 'failed'].includes(task.status)),
    'reviews did not finish after early approvals');
  for (const [index, task] of done.entries()) {
    assert.equal(task.status, 'completed', JSON.stringify(task));
    assert.equal(task.nativeSettings.model, selections[index].model);
    assert.equal(task.nativeSettings.reasoningEffort, selections[index].reasoningEffort);
  }
});

test('cancel preserves the partial response while an independent comparison runs', async t => {
  const app = await fixture(t, 'cancel');
  const ref = await seedComparison(app), comparisonPreview = await app.provider.runPreview(input(app));
  assert.equal(comparisonPreview.ready, true);
  const preview = await previewTask(app, ref);
  await app.provider.startReviewTask({ ref, previewToken: preview.previewToken });
  const running = await until(() => app.provider.reviewTask({ id: preview.previewToken }), task => task.status === 'running', 'review did not start');
  const comparison = await app.provider.startRun({ previewToken: comparisonPreview.previewToken });
  const cancelled = await app.provider.cancelReviewTask({ id: running.id });
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.response.status, 'partial');
  assert.equal(cancelled.response.text, 'partial fixture response');
  const finished = await until(() => app.provider.run({ id: comparison.id }), value => value.state !== 'running',
    'comparison did not finish independently');
  assert.equal(finished.state, 'finished');
});

test('two comparisons and two reviews overlap on one profile with separate settings, approvals and results', async t => {
  const { mkdir } = await import('node:fs/promises');
  const { readProfileOwners } = await import('../src/profile-reservations.js');
  const captures = new Map(), approvals = new Map();
  const app = await createUiRunsFixture({ catalogContext,
    beforeCapture: async options => {
      if (!options.execution?.model) return true;
      captures.set(options.execution.model, options);
      if (options.profile.sideId === 'a') {
        try {
          const decision = await options.onNativeRequest(nativeRequest(), { signal: options.processOptions.signal });
          approvals.set(options.execution.model, decision.decision);
        } catch { return false; }
      }
      return true;
    },
    reviewContext: { capture: async options => {
      const model = options.execution.model, threadId = `thread-${model}`, turnId = `turn-${model}`;
      captures.set(model, options);
      const result = captured('complete');
      result.run.source.threadId = threadId;
      result.capture.effectiveSettings = { model, reasoningEffort: options.execution.reasoningEffort };
      result.response = { ...result.response, threadId, turnId, text: options.task.split('\n')[0] };
      await options.onSession(result.run, result.capture);
      await options.onTurn({ threadId, turnId });
      const request = nativeRequest();
      Object.assign(request.params, { threadId, turnId, cwd: options.workspace });
      approvals.set(model, (await options.onNativeRequest(request, { signal: options.processOptions.signal })).decision);
      return result;
    } },
  });
  t.after(() => app.close());
  const ref = await seedComparison(app);
  const workspace = join(app.root, 'second-review-workspace');
  await mkdir(workspace, { mode: 0o700 });
  await app.provider.bindProfile({ name: 'baseline', repository: workspace });
  await refreshCatalog(app, app.repository);
  await refreshCatalog(app, workspace);
  const startComparison = async (name, effort) => {
    const preview = await app.provider.runPreview({ ...input(app), task: name, b: 'baseline',
      execution: { a: { model: `${name}-a`, reasoningEffort: effort }, b: { model: `${name}-b` } } });
    assert.equal(preview.ready, true, JSON.stringify(preview.blocked));
    return (await app.provider.startRun({ previewToken: preview.previewToken })).id;
  };
  const startReview = async (name, cwd, reasoningEffort) => {
    const { previewToken } = await app.provider.previewReviewTask({ ref, profile: 'baseline', cwd, prompt: `Review ${name}`,
      execution: { model: name, reasoningEffort }, includeRecordedContent: name === 'r2', timeoutMs: 60000 });
    return (await app.provider.startReviewTask({ ref, previewToken })).id;
  };
  const readRun = id => app.provider.run({ id });
  const readReview = id => app.provider.reviewTask({ id });
  const describe = row => JSON.stringify({
    status: row?.state ?? row?.status, phase: row?.phase, error: row?.error ?? row?.headline,
    requests: row?.pendingRequests?.length, sides: row?.columns?.map(({ side, state, failure }) => ({ side, state, failure })),
  });
  async function atApproval(name, id, read) {
    await until(() => read(id), row => {
      assert.ok(['starting', 'prepared', 'running', 'waiting-for-user'].includes(row.state ?? row.status),
        `${name} stopped before native approval: ${describe(row)}`);
      assert.ok(row.pendingRequests.length <= 1, `${name} presented duplicate approvals: ${describe(row)}`);
      return row.pendingRequests.length === 1;
    }, row => `${name} did not reach native approval: ${describe(row)}`);
    return id;
  }
  // Keep each job waiting while the next goes through real admission and reservation.
  const c1 = await atApproval('c1', await startComparison('c1', 'high'), readRun);
  const c2 = await atApproval('c2', await startComparison('c2', 'low'), readRun);
  const r1 = await atApproval('r1', await startReview('r1', app.repository, 'medium'), readReview);
  const r2 = await atApproval('r2', await startReview('r2', workspace, 'high'), readReview);
  const jobs = [c1, c2, r1, r2];
  const [one, two, first, second] = await Promise.all([readRun(c1), readRun(c2), readReview(r1), readReview(r2)]);
  assert.deepEqual([one.state, two.state, first.status, second.status], ['running', 'running', 'waiting-for-user', 'waiting-for-user']);
  assert.deepEqual([one, two, first, second].map(row => row.pendingRequests.length), [1, 1, 1, 1]);
  assert.deepEqual(new Set((await app.provider.info()).activeJobs.map(job => job.id)), new Set(jobs));
  assert.equal((await readProfileOwners(app.homes.baseline.root)).length, 6);
  assert.equal(new Set([one, two, first, second].map(row => row.pendingRequests[0].requestId)).size, 4);
  assert.deepEqual(new Set(captures.keys()), new Set(['c1-a', 'c1-b', 'c2-a', 'c2-b', 'r1', 'r2']));
  assert.equal(new Set([...captures.values()].map(options => options.workspace)).size, 6);
  assert.equal(new Set([...captures.values()].map(options => options.profile.home)).size, 1);
  await assert.rejects(app.provider.renameProfile({ name: 'baseline', newName: 'busy' }), /locked by a run/);
  await assert.rejects(startReview('conflict', workspace, 'low'), { code: 'review-workspace-busy' });
  await assert.rejects(app.provider.respondRun({ id: c1, requestId: two.pendingRequests[0].requestId, response: { decision: 'accept' } }), { code: 'stale-run-request' });
  await app.provider.cancelRun({ id: c2 });
  await assert.rejects(async () => captures.get('c2-a').onNativeRequest(nativeRequest(), {
    signal: new AbortController().signal,
  }), /Comparison leg stopped/);
  await assert.rejects(app.provider.respondRun({ id: c2, requestId: two.pendingRequests[0].requestId, response: { decision: 'accept' } }), { code: 'stale-run-request' });
  await Promise.all([
    app.provider.respondRun({ id: c1, requestId: one.pendingRequests[0].requestId, response: { decision: 'accept' } }),
    app.provider.respondReviewTask({ id: r1, requestId: first.pendingRequests[0].requestId, response: { decision: 'decline' } }),
    app.provider.respondReviewTask({ id: r2, requestId: second.pendingRequests[0].requestId, response: { decision: 'accept' } }),
  ]);
  const done = await until(
    () => Promise.all([app.provider.run({ id: c1 }), app.provider.reviewTask({ id: r1 }), app.provider.reviewTask({ id: r2 })]),
    rows => rows[0].state === 'finished' && rows.slice(1).every(row => row.status === 'completed'), 'remaining jobs did not complete');
  const view = await app.provider.report({ ref: `e.${c1}` });
  assert.notEqual(view.a.session, view.b.session);
  const responses = view.sessionControls.rows.find(row => row.id === 'submitted-answers');
  assert.deepEqual([responses.a, responses.b], ['1', '0']);
  assert.equal(view.replayRootContext.a.requestedModel, 'c1-a');
  assert.equal(view.replayRootContext.b.requestedModel, 'c1-b');
  assert.equal(done[1].response.text, 'Review r1');
  assert.equal(done[2].response.text, 'Review r2');
  assert.equal(done[1].nativeSettings.model, 'r1');
  assert.equal(done[2].nativeSettings.model, 'r2');
  await captures.get('r1').onTurn({ threadId: 'late-thread', turnId: 'late-turn' });
  assert.equal((await app.provider.reviewTask({ id: r1 })).threadId, 'thread-r1');
  assert.notEqual(done[1].promptSha256, done[2].promptSha256);
  assert.match(done[1].frozenPrompt, /^Review r1/);
  assert.match(done[2].frozenPrompt, /^Review r2/);
  assert.equal(done[1].sourceEvidenceFingerprint, done[2].sourceEvidenceFingerprint);
  assert.deepEqual(approvals, new Map([['c1-a', 'accept'], ['r1', 'decline'], ['r2', 'accept']]));
  await app.restartServer();
  assert.deepEqual(await app.provider.startRun({ previewToken: c1 }), { id: c1 });
  assert.deepEqual(await app.provider.startReviewTask({ ref, previewToken: r2 }), { id: r2 });
  assert.equal((await app.provider.reviewTask({ id: r1 })).response.text, 'Review r1');
  assert.equal((await app.provider.reviews({ ref })).reviewTasks.filter(row => row.status === 'completed').length, 2);
});

test('shutdown waits for an ordinary review even when comparison receipt cleanup fails', async t => {
  const harness = reviewContext('cancel'), mode = {};
  let releaseReview;
  const gate = new Promise(resolve => { releaseReview = resolve; });
  const originalCapture = harness.context.capture;
  harness.context.capture = async options => {
    const result = await originalCapture(options);
    await gate;
    return result;
  };
  const app = await createUiRunsFixture({ mode, reviewContext: harness.context });
  t.after(async () => { releaseReview(); await app.close(); });
  const ref = await seedComparison(app);
  const preview = await previewTask(app, ref);
  const review = await app.provider.startReviewTask({ ref, previewToken: preview.previewToken });
  await until(() => app.provider.reviewTask(review), task => task.status === 'running', 'Review did not start');
  mode.capture = 'delayed';
  const previousCaptures = app.calls.captures.length;
  const runPreview = await app.provider.runPreview(input(app));
  const comparison = await app.provider.startRun({ previewToken: runPreview.previewToken });
  await until(() => app.calls.captures.length, count => count === previousCaptures + 2, 'Both comparison sides did not start');
  await writeFile(join(app.store.directory, 'ui-runs', `${comparison.id}.json`), 'corrupt receipt');
  let settled = false;
  const closing = app.provider.close().finally(() => { settled = true; });
  void closing.catch(() => {});
  await until(async () => (await app.provider.info()).activeJobs.filter(job => job.kind === 'comparison').length,
    count => count === 0, 'Comparison did not stop');
  assert.equal(settled, false, 'provider shutdown must await the review after comparison cleanup fails');
  releaseReview();
  await assert.rejects(closing, /Owned comparisons stopped/);
  assert.equal((await app.provider.info()).activeJobs.length, 0);
  assert.equal((await app.provider.reviewTask(review)).status, 'cancelled');
});

test('an advertised choice removed from the initialized review connection fails before any native thread or turn', async t => {
  const app = await createUiRunsFixture({ catalogContext, reviewContext: { accessOptions: {
    inspectResources: async () => ({ clients: [], pids: [], records: 0, partial: false }), processSnapshot: async () => [],
  } } });
  t.after(() => app.close());
  await writeFile(app.executable, fakeCodexServer(false, false, 'fixture-explicit-model'), { mode: 0o700 });
  const ref = await seedComparison(app);
  await refreshCatalog(app, app.repository);
  const preview = await app.provider.previewReviewTask({ ref, profile: 'baseline', cwd: app.repository,
    execution: { model: 'fixture-explicit-model', reasoningEffort: 'high' } });
  assert.equal(preview.ready, true);
  const started = await app.provider.startReviewTask({ ref, previewToken: preview.previewToken });
  const task = await until(() => app.provider.reviewTask(started), value => value.status === 'failed', 'removed model did not fail');
  assert.match(task.error, /selected model is no longer available/);
  assert.equal(task.nativeSettings, null);
  const methods = (await readFile(`${app.executable}.requests`, 'utf8')).trim().split('\n');
  assert.ok(methods.includes('model/list'));
  assert.equal(methods.includes('thread/start'), false);
  assert.equal(methods.includes('turn/start'), false);
  await assert.rejects(readFile(`${app.executable}.observed`), { code: 'ENOENT' });
});

test('session pair choices and review survive fresh reads but invalidate on changed rollout bytes', async t => {
  const harness = reviewContext();
  const app = await createUiRunsFixture({ reviewContext: harness.context });
  t.after(() => app.close());
  const keys = [], id = randomUUID();
  for (const profile of ['baseline', 'strict-review']) {
    await seedNativeHistory(app, profile, id, profile);
    keys.push((await app.provider.sessions({ profile })).sessions[0].key);
  }
  const { ref } = await app.provider.compareSessions({ left: keys[0], right: keys[1] });
  assert.match(ref, /^s\./);
  const saved = await app.provider.saveDecision({ ref, code: 'a', setup: 'b', revision: 0 });
  await app.restartServer();
  assert.deepEqual(await app.provider.decision({ ref }), saved);
  const preview = () => app.provider.previewReviewTask({ ref, profile: 'baseline', cwd: app.repository });
  const start = ({ previewToken }) => app.provider.startReviewTask({ ref, previewToken });
  const first = await preview();
  assert.deepEqual(await app.provider.decision({ ref }), saved);
  const review = await start(first);
  await until(() => app.provider.reviewTask(review), row => row.status === 'completed', 'session review did not finish');
  const second = await preview();
  await seedNativeHistory(app, 'baseline', id, 'changed');
  await assert.rejects(start(second), { code: 'review-preview-stale' });
  assert.equal((await app.provider.decision({ ref })).revision, 0);
  assert.equal(harness.calls.captures, 1);
});

test('implementation review discloses only approved inputs, checks citations and reopens without a second submission', async t => {
  const harness = reviewContext();
  const captures = [];
  const answer = { verdict: 'candidate-2', reason: 'Addresses the requested fixture behavior.',
    citations: ['task', 'candidate-1.changes', 'candidate-2.changes', 'candidate-2.check-1'] };
  const harnessAnswer = { verdict: 'candidate-2', reason: 'The change passed the retained runner check.',
    nextChange: 'Try the baseline setup with the stronger instruction for verifying edits.',
    hypotheses: ['The instructions may have encouraged verification.'], inputSavings: null,
    citations: ['implementation', 'candidate-1.completion', 'candidate-2.completion', 'candidate-2.setup'] };
  const app = await createUiRunsFixture({
    mode: { check: 'output' },
    beforeCapture: async ({ workspace, profile }) => {
      await writeFile(join(workspace, 'README.md'), profile.profileName === 'baseline' ? 'LEFT_CHANGE_70\n' : 'RIGHT_CHANGE_90\n');
      return true;
    },
    reviewContext: { ...harness.context, capture: async options => {
      const file = options.task.match(/^Frozen report: (.+)$/m)[1];
      captures.push({ prompt: options.task, packet: await readFile(file, 'utf8') });
      const result = await harness.context.capture(options);
      result.response.text = JSON.stringify(file.endsWith('/harness.json') ? harnessAnswer : answer);
      return result;
    } },
  });
  t.after(() => app.close());
  const run = await app.provider.runPreview({ ...input(app), task: 'TASK_8391', criteria: 'CRITERION_5921',
    checks: [{ name: 'smoke', command: 'true # COMMAND_375' }] });
  const started = await app.provider.startRun({ previewToken: run.previewToken });
  await until(() => app.provider.run(started), value => value.state !== 'running', 'fixture comparison did not finish');
  const ref = 'e.' + started.id;
  const request = { ref, profile: 'baseline', cwd: app.repository, implementation: true };
  await assert.rejects(app.provider.previewReviewTask({ ...request, implementation: false, implementationReviewId: randomUUID() }),
    { code: 'harness-implementation-unavailable' });
  const excluded = await app.provider.previewReviewTask(request);
  assert.doesNotMatch(excluded.implementation.packet, /CHECK_STDOUT|CHECK_STDERR/);
  assert.deepEqual(excluded.implementation.overlap, ['A']);
  await assert.rejects(app.provider.previewReviewTask({ ...request, includeRecordedContent: true }), { code: 'invalid-review-content-choice' });
  assert.equal(captures.length, 0);
  const preview = await app.provider.previewReviewTask({ ...request, includeCheckOutput: true });
  const { packet, limitations } = preview.implementation;
  assert.deepEqual(limitations, []);
  for (const marker of ['TASK_8391', 'CRITERION_5921', 'Disposable U3 project', 'LEFT_CHANGE_70', 'RIGHT_CHANGE_90', 'CHECK_STDOUT', 'CHECK_STDERR'])
    assert.ok(packet.includes(marker), marker);
  assert.doesNotMatch(packet, /COMMAND_375|sk-proj-|strict-review|fixture-model|native-baseline|wallMs|inputTokens/);
  assert.doesNotMatch(preview.effectivePrompt, /audit.json|strict-review/);
  assert.deepEqual(preview.inputs.map(file => file.name), ['input/candidates.json', 'prompt.md']);
  const start = () => app.provider.startReviewTask({ ref, previewToken: preview.previewToken });
  const [submitted, duplicate] = await Promise.all([start(), start()]);
  assert.deepEqual(duplicate, submitted);
  const done = await until(() => app.provider.reviewTask(submitted), value => value.status === 'completed', 'review did not finish');
  assert.deepEqual(captures, [{ prompt: preview.effectivePrompt, packet }]);
  assert.deepEqual(done.implementation.recommendation, answer);
  assert.equal(done.implementation.packet, packet);
  await app.restartServer();
  assert.deepEqual(await start(), submitted);
  assert.equal(captures.length, 1);
  assert.deepEqual((await app.provider.reviewTask(submitted)).implementation, done.implementation);
  await app.provider.report({ ref: done.reportRef });
  const sourceReviews = await app.provider.reviews({ ref });
  assert.equal(sourceReviews.reviewTasks.find(row => row.id === done.id)?.canReviewHarness, true);
  const reviewHarness = () => app.provider.previewReviewTask({ ref, profile: 'baseline', cwd: app.repository,
    implementationReviewId: done.id, priorities: 'Human intervention first' });
  const stageTwo = await reviewHarness();
  const harnessPacket = JSON.parse(stageTwo.harness.packet);
  assert.deepEqual(harnessPacket.eligible, ['candidate-2']);
  assert.deepEqual(harnessPacket.evidence.implementation, answer);
  assert.equal(harnessPacket.priorities, 'Human intervention first');
  assert.equal(harnessPacket.evidence.usage.status, 'unavailable');
  assert.match(stageTwo.harness.packet, /strict-review/);
  assert.doesNotMatch(stageTwo.harness.packet, /LEFT_CHANGE_70|RIGHT_CHANGE_90|CHECK_STDOUT|CHECK_STDERR/);
  assert.deepEqual(stageTwo.inputs.map(file => file.name), ['input/harness.json', 'prompt.md']);
  assert.equal(captures.length, 1);
  const second = await app.provider.startReviewTask({ ref, previewToken: stageTwo.previewToken });
  const harnessResult = await until(() => app.provider.reviewTask(second), value => value.status === 'completed', 'harness review did not finish');
  assert.equal(harnessResult.implementationReviewId, done.id);
  assert.deepEqual(harnessResult.harness.recommendation, harnessAnswer);
  assert.deepEqual(captures[1], { prompt: stageTwo.effectivePrompt, packet: stageTwo.harness.packet });
  const staleHarness = await reviewHarness();
  const file = preview.inputs[0].path;
  await chmod(file, 0o600);
  await writeFile(file, '{}');
  const tampered = await app.provider.reviewTask(submitted);
  assert.equal(tampered.implementation.recommendation, null);
  assert.equal(tampered.implementation.packet, null);
  await assert.rejects(app.provider.startReviewTask({ ref, previewToken: staleHarness.previewToken }),
    { code: 'harness-implementation-unavailable' });
  assert.equal(captures.length, 2);
  assert.deepEqual((await app.provider.reviewTask(second)).harness, harnessResult.harness);
  assert.equal(tampered.response.text, JSON.stringify(answer));
  await assert.rejects(app.provider.report({ ref: done.reportRef }), { code: 'review-source-changed' });
});

test('review distinguishes unverified code, ignored changes, and checks skipped after failure from missing evidence', async t => {
  const { buildImplementationPacket, assessImplementationAnswer } = await import('../src/audit-implementation-review.js');
  const { buildAuditCheckEvidence } = await import('../src/audit-check-evidence.js');
  const { buildAuditComparisonConditions } = await import('../src/audit-conditions.js');
  const { createUiRuns } = await import('../src/ui-runs.js');
  const app = await createUiRunsFixture({ beforeCapture: async ({ workspace, profile }) => {
    await fsPromises.mkdir(join(workspace, '.git', 'info'), { recursive: true });
    await writeFile(join(workspace, '.git', 'info', 'exclude'), 'ignored.log\n');
    await writeFile(join(workspace, 'ignored.log'), 'PRIVATE_IGNORED_OUTPUT');
    if (profile.profileName !== 'baseline') await writeFile(join(workspace, 'README.md'), 'Updated\n');
    return true;
  } });
  t.after(() => app.close());
  const request = { ...input(app), files: 'README.md' };
  const preview = await app.provider.runPreview(request);
  const started = await app.provider.startRun({ previewToken: preview.previewToken });
  await until(() => app.provider.run(started), row => row.state !== 'running', 'comparison did not finish');
  const subject = await createUiRuns({ store: app.store }).comparison(started.id);
  const packet = () => buildImplementationPacket(subject, request.task, true);
  const answer = { verdict: 'candidate-2', reason: 'Addresses the task.',
    citations: ['task', 'candidate-1.changes', 'candidate-2.changes'] };
  const choice = () => assessImplementationAnswer(packet(), JSON.stringify(answer)).recommendation;
  const initial = packet();
  assert.deepEqual(initial.limitations, []);
  assert.equal(initial.caveats.filter(row => row.includes('unverified')).length, 2);
  assert.equal(initial.caveats.filter(row => row.includes('ignored files')).length, 2);
  assert.match(initial.evidence['candidate-1.changes'].diff, /No tracked changes/);
  assert.deepEqual(initial.evidence['candidate-2.allowedChanges'].files, ['README.md']);
  assert.doesNotMatch(JSON.stringify(initial), /PRIVATE_IGNORED_OUTPUT/);
  assert.deepEqual(choice(), answer);

  const checks = ['first', 'second'].map(name => ({ name, argv: ['true'] }));
  for (const run of [subject.left, subject.right]) {
    delete run.comparisonEvidence;
    run.comparisonConditions.checkRecipes = buildAuditComparisonConditions({ spec: { checks } }).checkRecipes;
    run.checks = run.outcome.checks = run === subject.left ? [{ name: 'first', status: 'failed', exitCode: 1 }]
      : checks.map(({ name }) => ({ name, status: 'passed', exitCode: 0 }));
    run.checkEvidence = buildAuditCheckEvidence({ checks, results: run.checks,
      workspaceFingerprint: run.workspace.taskEnd.fingerprint,
      outputs: [{ status: 'retained', stdout: 'partial', stderr: '', truncated: true }] });
  }
  assert.deepEqual(packet().limitations, []);
  assert.match(packet().caveats.join(' '), /after an earlier failure/);
  assert.match(packet().caveats.join(' '), /check 1 output is truncated/);
  assert.match(packet().caveats.join(' '), /check 2 output is unavailable/);
  assert.deepEqual(choice(), answer);
  const { buildHarnessPacket } = await import('../src/audit-harness-review.js');
  const eligible = verdict => buildHarnessPacket(subject, { ...answer, verdict }).eligible;
  assert.deepEqual(eligible('unclear'), []);
  assert.deepEqual(eligible('both'), ['candidate-2'], 'a favorable review cannot override failed checks');
  const bothPassed = { ...subject, left: subject.right };
  assert.deepEqual(buildHarnessPacket(bothPassed, { ...answer, verdict: 'both' }).eligible, ['candidate-1', 'candidate-2']);
  subject.right.checkEvidence.records.pop();
  assert.equal(choice(), null);
});

test('implementation answers need frozen citations and sufficient evidence for a choice', async () => {
  const { assessImplementationAnswer } = await import('../src/audit-implementation-review.js');
  const citations = ['task', 'candidate-1.changes', 'candidate-2.changes'];
  const packet = { evidence: Object.fromEntries(citations.map(key => [key, 'fixture'])), limitations: [] };
  const answer = { verdict: 'candidate-1', reason: 'Reason', citations };
  for (const value of ['prose', null, { ...answer, extra: true }, { ...answer, verdict: 'A' },
    { ...answer, citations: ['task'] }, { ...answer, citations: [...citations, 'nonexistent'] }])
    assert.equal(assessImplementationAnswer(packet, JSON.stringify(value)).recommendation, null);
  const both = { ...answer, verdict: 'both' };
  assert.deepEqual(assessImplementationAnswer(packet, JSON.stringify(both)).recommendation, both);
  packet.limitations.push('The task-end boundary is unverified.');
  assert.equal(assessImplementationAnswer(packet, JSON.stringify(both)).recommendation, null);
  assert.equal(assessImplementationAnswer(packet, JSON.stringify(answer)).recommendation, null);
  const uncertain = { verdict: 'unclear', reason: 'Missing trusted inputs.', citations: [] };
  assert.deepEqual(assessImplementationAnswer(packet, JSON.stringify(uncertain)).recommendation, uncertain);
});

test('harness verdicts cannot substitute savings for verified correctness', async () => {
  const { assessHarnessAnswer } = await import('../src/audit-harness-review.js');
  const citations = ['implementation', 'candidate-1.completion', 'candidate-2.completion', 'candidate-1.behavior', 'usage'];
  const packet = { eligible: ['candidate-2'], evidence: Object.fromEntries(citations.map(key => [key, 'fixture'])) };
  const proposal = { verdict: 'candidate-1', reason: 'One process step ran faster.', inputSavings: null,
    citations, hypotheses: ['A different tool may have helped.'], nextChange: 'Try the first setup’s instruction in the second setup.' };
  const assess = answer => assessHarnessAnswer(packet, JSON.stringify(answer)).recommendation;
  packet.evidence.usage = { status: 'comparable', inputDelta: 30 };
  assert.equal(assess({ ...proposal, inputSavings: 'candidate-1' }), null);
  const lowerButIncorrect = { ...proposal, verdict: 'candidate-2', inputSavings: 'candidate-1' };
  assert.deepEqual(assess(lowerButIncorrect), lowerButIncorrect);
  assert.equal(assess({ ...lowerButIncorrect, citations: citations.filter(key => key !== 'usage') }), null);
  const observation = { ...proposal, verdict: 'unclear' };
  packet.evidence.usage = { status: 'unavailable', inputDelta: null };
  assert.equal(assess({ ...observation, inputSavings: 'candidate-2', verdict: 'candidate-2' }), null);
  for (const reason of ['No savings claim is possible because token accounting is incomplete.',
    'Usage is unavailable, so lower token use cannot be established.', 'Setup A used 40% less input.']) {
    assert.equal(assess({ ...observation, reason }).inputSavings, null);
  }
  assert.equal(assess({ ...observation, citations: citations.filter(key => !key.endsWith('.behavior')) }), null);
  assert.deepEqual(assess(observation), observation);
  packet.evidence.usage = { status: 'comparable', inputDelta: -40 };
  const measured = { ...proposal, verdict: 'candidate-2', inputSavings: 'candidate-2' };
  assert.deepEqual(assess(measured), measured);
});
