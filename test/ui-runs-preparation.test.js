import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createUiRunsFixture } from '../test-support/ui-runs-fixture.js';
import { readAuditRecord } from '../src/audit-experiment-store.js';

async function fixture(t, options) {
  const app = await createUiRunsFixture(options);
  t.after(() => app.close());
  return app;
}
const request = app => ({ task: 'Fix the timer.', files: '', a: 'baseline', b: 'strict-review',
  repository: app.repository, commit: 'HEAD', checks: [] });
const advanced = { timeMinutes: 15, outputMiB: 8, program: '', setup: [] };

test('both agents and the private record receive exactly the previewed task and criteria', async t => {
  const tasks = [];
  const app = await fixture(t, { beforeCapture: input => { tasks.push(input.task); return true; } });
  const input = { ...request(app), criteria: ' Restores after sleep.\nNo test edits.\n',
    checks: [{ name: 'suite', command: 'true' }], advanced: { ...advanced, autonomous: true, checkTimeoutMinutes: 10 } };
  const expected = 'Fix the timer.\n\nAcceptance criteria:\nRestores after sleep.\nNo test edits.';
  const preview = await app.provider.runPreview(input);
  assert.equal(preview.ready, true);
  assert.equal(preview.task, expected);

  const { id } = await app.provider.startRun({ previewToken: preview.previewToken });
  while ((await app.provider.run({ id })).state === 'running') await delay(20);
  const { record } = await readAuditRecord(app.store, id);
  assert.deepEqual(tasks, [expected, expected]);
  assert.equal(record.task, expected);
  assert.equal(record.spec.autonomous, true);
  assert.equal(record.spec.checks[0].timeoutMs, 600000);
});

test('empty criteria leave the task untouched and edited criteria need their own preview', async t => {
  const app = await fixture(t);
  const task = '  Keep my spacing.  \n';
  const plain = await app.provider.runPreview({ ...request(app), task, criteria: ' \n' });
  assert.equal(plain.task, task);
  const edited = await app.provider.runPreview({ ...request(app), task, criteria: 'One rule.' });
  assert.notEqual(edited.task, plain.task);
  assert.notEqual(edited.previewToken, plain.previewToken);
  for (const change of [{ criteria: ['One rule.'] }, { task: ' ', criteria: 'One rule.' }, { criteria: 'x'.repeat(65536) }])
    await assert.rejects(app.provider.runPreview({ ...request(app), ...change }), { code: 'invalid-run' });
});

test('setup and check time limits are bounded, disclosed and default to one minute', async t => {
  const app = await fixture(t);
  const input = { ...request(app), checks: [{ name: 'suite', command: 'npm test' }] };
  const setup = [{ name: 'install', command: 'npm ci' }];
  const defaults = await app.provider.runPreview({ ...input, advanced: { ...advanced, setup } });
  assert.deepEqual(defaults.checks, ['suite: npm test (up to 1 min)']);
  assert.match(defaults.limits.join('\n'), /install: npm ci \(up to 1 min;/);

  const longer = await app.provider.runPreview({ ...input, advanced: { ...advanced, setup, setupTimeoutMinutes: 5, checkTimeoutMinutes: 60 } });
  assert.deepEqual(longer.checks, ['suite: npm test (up to 60 min)']);
  assert.match(longer.limits.join('\n'), /install: npm ci \(up to 5 min;/);
  assert.match(longer.limits.join('\n'), /own limit or when its side’s time runs out/);

  for (const value of [0, 61, 1.5, '5', null]) for (const key of ['setupTimeoutMinutes', 'checkTimeoutMinutes'])
    await assert.rejects(app.provider.runPreview({ ...input, advanced: { ...advanced, [key]: value } }), { code: 'invalid-run' });
});

test('a longer check runs for its approved limit but never past the time left for its side', async t => {
  for (const [timeMinutes, low, high] of [[15, 120000, 120000], [1, 1, 60000]]) {
    const app = await fixture(t);
    const preview = await app.provider.runPreview({ ...request(app), checks: [{ name: 'suite', command: 'true' }],
      advanced: { ...advanced, timeMinutes, checkTimeoutMinutes: 2 } });
    const { id } = await app.provider.startRun({ previewToken: preview.previewToken });
    while ((await app.provider.run({ id })).state === 'running') await delay(20);
    assert.equal(app.calls.checkTimeouts.length, 2);
    assert.ok(app.calls.checkTimeouts.every(value => value >= low && value <= high), String(app.calls.checkTimeouts));
  }
});

test('the preview keeps an omitted approval choice and rejects conflicting ones', async t => {
  const app = await fixture(t);
  const omitted = await app.provider.runPreview(request(app));
  assert.match(omitted.limits.join('\n'), /profile’s approval policy/);
  const autonomous = await app.provider.runPreview({ ...request(app), advanced: { ...advanced, autonomous: true } });
  assert.match(autonomous.limits.join('\n'), /never retries or widens permissions/);
  await assert.rejects(app.provider.runPreview({ ...request(app), advanced: { ...advanced, autonomous: true, approvalsReviewer: 'user' } }),
    { code: 'invalid-run' });
});

test('temporary guidance is previewed per side, sent once and kept separate from the shared task', async t => {
  const tasks = {};
  const app = await fixture(t, { async beforeCapture(input) {
    tasks[input.profile.profileName] = input.task;
    if (input.profile.profileName === 'baseline') await input.onTurn({ threadId: 'thread', turnId: 'turn' });
    return true;
  } });
  for (const temporary of [{ c: {} }, { a: { environment: 'unsupported' } }])
    await assert.rejects(app.provider.runPreview({ ...request(app), temporary }), { code: 'invalid-run' });
  const preview = await app.provider.runPreview({ ...request(app), criteria: 'Keep the API.',
    temporary: { a: { instructions: 'Prefer small functions.', workflow: 'solo' }, b: { workflow: 'delegated' } } });
  assert.equal(preview.ready, true);
  assert.deepEqual(tasks, {});
  assert.match(preview.guidance.a, /Prefer small functions/);
  assert.doesNotMatch(preview.guidance.b, /Prefer small functions/);
  const { id } = await app.provider.startRun({ previewToken: preview.previewToken });
  while ((await app.provider.run({ id })).state === 'running') await delay(20);
  assert.deepEqual(tasks, { baseline: preview.task + preview.guidance.a, 'strict-review': preview.task + preview.guidance.b });
  const { record } = await readAuditRecord(app.store, id);
  assert.equal(record.task, preview.task);
  const report = await app.provider.report({ ref: `e.${id}` });
  const rows = report.sessionControls.rows;
  assert.equal(rows.find(row => row.id === 'temporary-workflow').status, 'different');
  assert.ok(rows.some(row => row.id === 'temporary-delegation'));
  const delivery = rows.find(row => row.id === 'temporary-delivery');
  assert.deepEqual([delivery.a, delivery.b], ['Task turn acknowledged', 'Unknown']);
  assert.doesNotMatch(JSON.stringify(rows), /Prefer small functions/);
  assert.equal(report.usageComparison.inputPercentDelta, null);
});
