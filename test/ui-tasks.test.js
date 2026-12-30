import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, chmod, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createUiRunsFixture } from '../test-support/ui-runs-fixture.js';
import { validateAuditSpec } from '../src/audit-spec.js';
import { requestFromSpec, requestSpec } from '../src/ui-runs.js';

async function fixture(t, mode) {
  const app = await createUiRunsFixture({ mode });
  t.after(() => app.close());
  return app;
}
const git = (app, ...args) => execFileSync('git', ['-C', app.repository, ...args], { encoding: 'utf8' }).trim();
const commitFile = async (app, name, text) => {
  await writeFile(join(app.repository, name), text);
  git(app, 'add', name); git(app, 'commit', '-qm', name);
  return git(app, 'rev-parse', 'HEAD');
};
const request = (app, extra = {}) => ({ task: 'Fix the date parser.\nKeep the API.', criteria: 'Dates parse in UTC.', files: 'README.md\nsrc/**/*.js', fileRulesFormat: 'lines',
  a: 'baseline', b: 'strict-review', repository: app.repository, commit: 'HEAD', checks: [{ name: 'smoke', command: 'true' }],
  execution: { a: {}, b: { permissionMode: 'read-only' } },
  advanced: { timeMinutes: 9, outputMiB: 4, program: '', setup: [{ name: 'prepare', command: 'printf ready' }], setupTimeoutMinutes: 2, checkTimeoutMinutes: 3,
    networkAccess: false, autonomous: false, approvalsReviewer: 'auto_review' }, ...extra });
async function finish(app, input) {
  const { previewToken } = await app.provider.runPreview(input);
  const { id } = await app.provider.startRun({ previewToken });
  for (let i = 0; i < 400; i++) {
    const view = await app.provider.run({ id });
    if (view.state !== 'running') return view;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error('run did not finish');
}
async function hashes(directory) {
  const names = (await readdir(directory, { recursive: true })).sort(), rows = [];
  for (const name of names) if ((await stat(join(directory, name))).isFile())
    rows.push([name, createHash('sha256').update(await readFile(join(directory, name))).digest('hex')]);
  return rows;
}
const kinds = rows => rows.map(row => row.side ? `${row.kind}:${row.side}` : row.kind);

test('a retry restores the pinned inputs, reports drift and leaves the first comparison untouched', async t => {
  const app = await fixture(t);
  const original = git(app, 'rev-parse', 'HEAD');
  const first = await finish(app, request(app));
  assert.equal(first.retryHref, `/runs/new?from=e.${first.id}`);
  const unchanged = await app.provider.taskDraft({ from: `e.${first.id}` });
  assert.deepEqual([unchanged.changes, unchanged.missing], [[], []]);

  const head = await commitFile(app, 'later.txt', 'later\n');
  await appendFile(join(app.homes.strict.home, 'config.toml'), '\nmodel_reasoning_effort = "high"\n');
  const captures = app.calls.captures.length, checks = app.calls.checks.length;
  const audits = join(app.store.directory, 'audits'), before = await hashes(audits);

  const draft = await app.provider.taskDraft({ from: `e.${first.id}` });
  const { origin, ...restored } = draft.request;
  assert.deepEqual(restored, { ...request(app), commit: original });
  assert.deepEqual(origin, { run: first.id });
  assert.deepEqual(kinds(draft.changes), ['head', 'profile:b']);
  assert.match(draft.changes[0].text, new RegExp(`${head.slice(0, 8)}.*${original.slice(0, 8)}`));
  assert.deepEqual([app.calls.captures.length, app.calls.checks.length], [captures, checks]);

  const receipts = join(app.store.directory, 'ui-runs'), receiptCount = (await readdir(receipts)).length;
  const preview = await app.provider.runPreview(draft.request);
  assert.equal(preview.ready, true);
  assert.ok(preview.where.includes(`Pinned commit: ${original}`));
  assert.equal((await readdir(receipts)).length, receiptCount, 'preview creates no comparison');
  assert.deepEqual(await hashes(audits), before);

  const second = await finish(app, draft.request);
  assert.notEqual(second.id, first.id);
  assert.equal(second.startedFromHref, `/runs/${first.id}`);
  const after = new Map(await hashes(audits));
  for (const [name, digest] of before) assert.equal(after.get(name), digest, name);
});

test('starting with newly added project trust is not reported as later profile drift', async t => {
  const app = await fixture(t, { untrustedProject: true });
  const saved = await app.provider.saveTask({ request: request(app) });
  const first = await finish(app, (await app.provider.taskDraft({ task: saved.id })).request);
  assert.deepEqual((await app.provider.taskDraft({ from: `e.${first.id}` })).changes, []);
  assert.deepEqual((await app.provider.taskDraft({ task: saved.id })).changes, []);
  assert.deepEqual((await app.provider.savedTasks()).tasks, [saved]);
});

test('credential refresh does not signal setup drift, and a damaged link cannot block a restored draft', async t => {
  const app = await fixture(t);
  const input = request(app, { criteria: 'Keep this example.\n\nAcceptance criteria:\nUse UTC.' });
  const auth = join(app.homes.strict.home, 'auth.json');
  await writeFile(auth, '{}', { mode: 0o600 });
  const saved = await app.provider.saveTask({ request: input });
  await writeFile(auth, await readFile(auth));
  const draft = await app.provider.taskDraft({ task: saved.id });
  assert.deepEqual(draft.changes, []);
  assert.equal(draft.request.criteria, input.criteria);
  const file = join(app.store.directory, 'ui-tasks', `${saved.id}.json`);
  await writeFile(file, '{');
  await assert.rejects(app.provider.runPreview({ ...draft.request, origin: { task: { id: '../bad', revision: 1 } } }), { code: 'invalid-task' });
  const first = await finish(app, draft.request);
  const receipt = JSON.parse(await readFile(join(app.store.directory, 'ui-runs', `${first.id}.json`), 'utf8'));
  assert.equal(receipt.origin, undefined);
  assert.equal((await app.provider.taskDraft({ from: `e.${first.id}` })).request.criteria, input.criteria);
  assert.equal(await readFile(file, 'utf8'), '{');
});

test('a task is saved before any run, pins its commit and survives restart without executing anything', async t => {
  const app = await fixture(t);
  const original = git(app, 'rev-parse', 'HEAD');
  const saved = await app.provider.saveTask({ request: request(app, { a: '', b: '' }) });
  assert.deepEqual([saved.revision, saved.commit, saved.title], [1, original, 'Fix the date parser.']);
  await commitFile(app, 'later.txt', 'later\n');
  await app.restartServer();
  assert.deepEqual(await app.provider.savedTasks(), { tasks: [saved], unreadable: 0 });
  const draft = await app.provider.taskDraft({ task: saved.id });
  assert.deepEqual([draft.request.a, draft.request.b, draft.request.commit], ['', '', original]);
  assert.deepEqual(draft.request.checks, [{ name: 'smoke', command: 'true' }]);
  assert.deepEqual(kinds(draft.changes), ['head']);
  assert.deepEqual([app.calls.captures, app.calls.checks], [[], []]);
  await assert.rejects(readdir(join(app.store.directory, 'audits')), { code: 'ENOENT' });
  assert.equal((await stat(join(app.store.directory, 'ui-tasks', `${saved.id}.json`))).mode & 0o777, 0o600);
});

test('editing a saved task keeps earlier attempts and rejects a stale revision', async t => {
  const app = await fixture(t);
  const saved = await app.provider.saveTask({ request: request(app) });
  const first = await finish(app, (await app.provider.taskDraft({ task: saved.id })).request);
  const edited = await app.provider.saveTask({ id: saved.id, revision: 1, request: request(app, { task: 'A different task.' }) });
  assert.equal(edited.revision, 2);
  await assert.rejects(app.provider.saveTask({ id: saved.id, revision: 1, request: request(app) }), { code: 'task-stale' });
  assert.equal((await app.provider.taskDraft({ from: `e.${first.id}` })).request.task, request(app).task);
  const receipt = JSON.parse(await readFile(join(app.store.directory, 'ui-runs', `${first.id}.json`), 'utf8'));
  assert.deepEqual(receipt.origin, { task: { id: saved.id, revision: 1 } });
});

test('missing profiles, commits and links are explained without a substitute', async t => {
  const app = await fixture(t);
  const saved = await app.provider.saveTask({ request: request(app) });
  await app.store.update(data => {
    data.profiles = data.profiles.filter(profile => profile.name !== 'strict-review');
    data.profiles[0].name = 'renamed';
  });
  const file = join(app.store.directory, 'ui-tasks', `${saved.id}.json`);
  const record = JSON.parse(await readFile(file, 'utf8'));
  record.request.commit = 'f'.repeat(40);
  await writeFile(file, JSON.stringify(record));
  const draft = await app.provider.taskDraft({ task: saved.id });
  assert.deepEqual(kinds(draft.missing), ['profile:b', 'commit']);
  assert.deepEqual([draft.request.a, draft.request.b, draft.request.execution.b], ['renamed', '', {}]);
  assert.ok(kinds(draft.changes).includes('profile-renamed:a'));
  await assert.rejects(app.provider.taskDraft({ from: 'e.00000000-0000-4000-8000-000000000009' }), { code: 'run-missing' });
  await assert.rejects(app.provider.taskDraft({ task: '../profiles' }), { code: 'invalid-task' });
  await assert.rejects(app.provider.saveTask({ request: request(app, { commit: 'missing-branch' }) }), { code: 'task-source-unavailable' });
  await assert.rejects(app.provider.saveTask({ request: request(app, { task: ' ' }) }), { code: 'invalid-task' });
  await chmod(file, 0o644);
  assert.deepEqual(await app.provider.savedTasks(), { tasks: [], unreadable: 1 });
});

test('a reopened report finds its local attempt by run ID', async t => {
  const app = await fixture(t);
  const first = await finish(app, request(app));
  const exported = await app.provider.exportReport({ ref: `e.${first.id}` });
  const text = await readFile(join(exported.folder, exported.files.find(file => file.endsWith('.audit.json'))), 'utf8');
  assert.ok(!text.includes(request(app).criteria));
  const reopened = await app.provider.openReport({ fileName: 'retry.audit.json', text });
  const draft = await app.provider.taskDraft({ from: reopened.ref });
  assert.equal(draft.source.kind, 'run');
  assert.equal(draft.request.origin.run, first.id);
  assert.equal(draft.request.criteria, request(app).criteria);
  assert.equal(draft.request.task, request(app).task);
  const { readAuditRecord } = await import('../src/audit-experiment-store.js');
  const ids = (await readAuditRecord(app.store, first.id)).state.runs.map(run => run.id);
  const { createUiRuns } = await import('../src/ui-runs.js');
  const runs = createUiRuns({ store: app.store, defaultUserHome: app.root });
  assert.equal(await runs.runForSides(ids), first.id);
  assert.equal(await runs.runForSides([ids[0], ids[0]]), null);
  assert.equal(await runs.runForSides([ids[1], ids[0]]), null);
  assert.equal(await runs.runForSides([ids[0], 'imported-session']), null);
});

test('check suggestions come from the pinned commit and are never executed', async t => {
  const app = await fixture(t);
  const original = git(app, 'rev-parse', 'HEAD');
  await writeFile(join(app.repository, 'package-lock.json'), '{}'); git(app, 'add', 'package-lock.json');
  const commit = await commitFile(app, 'package.json', JSON.stringify({ scripts: { test: 'touch EXECUTED', lint: 'eslint .', deploy: 'danger' }, devDependencies: { eslint: '1' } }));
  await writeFile(join(app.repository, 'package.json'), '{"scripts":{"check":"dirty"}}');
  assert.deepEqual(await app.provider.suggestTaskChecks({ repository: app.repository, commit }), { commit,
    checks: [{ name: 'test', command: 'npm run test', source: 'package.json' }, { name: 'lint', command: 'npm run lint', source: 'package.json' }],
    setup: [{ name: 'install', command: 'npm ci', source: 'package.json' }] });
  assert.deepEqual((await app.provider.suggestTaskChecks({ repository: app.repository, commit: original })).checks, []);
  await assert.rejects(app.provider.suggestTaskChecks({ repository: app.root, commit: 'HEAD' }), { code: 'task-source-unavailable' });
  assert.ok(!(await readdir(app.repository)).includes('EXECUTED'));
});

test('rebuilt inputs keep temporary side settings, legacy rules and the exact agent text', () => {
  const base = { task: 'T', files: 'a.js, b.js', a: 'one', b: 'two', repository: '/repo', commit: 'abc', checks: [],
    temporary: { a: { instructions: 'Be brief.' }, b: { workflow: 'solo', outputMode: 'compact' } } };
  const { spec } = requestSpec(base), rebuilt = requestFromSpec(spec);
  assert.deepEqual(rebuilt.temporary, base.temporary);
  assert.equal(rebuilt.fileRulesFormat, undefined);
  assert.equal(rebuilt.files, 'a.js\nb.js');
  for (const task of ['T\n\nAcceptance criteria:\nDone', 'T\n\nAcceptance criteria:\n', '\n\nAcceptance criteria:\nDone', 'A\n\nAcceptance criteria:\nB\n\nAcceptance criteria:\nC', 'T \n\nAcceptance criteria:\nDone']) {
    const next = requestFromSpec(validateAuditSpec({ ...spec, task }));
    assert.equal(requestSpec(next).spec.task, task);
  }
});
