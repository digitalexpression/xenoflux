import test from 'node:test';
import assert from 'node:assert/strict';
import { lstat, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { compareAuditRuns } from '../src/audit-report.js';
import { Store } from '../src/profiles.js';
import { createDemoProvider } from '../src/ui-demo.js';
import { createEngineProvider } from '../src/ui-engine.js';
import { startUiServer } from '../src/ui-server.js';
import { createUiRunsFixture } from '../test-support/ui-runs-fixture.js';

const EMPTY = { code: 'undecided', setup: 'undecided', rationale: '', revision: 0 };
const A_CODE_B_SETUP = { code: 'a', setup: 'b', rationale: 'Prefer the smaller implementation\nand the other setup.' };

function fixtureRun(id) {
  return { schemaVersion: 1, kind: 'audit-run', id, profile: { profileName: id },
    agents: [], events: [], turns: [], skills: [], metrics: {}, coverage: {} };
}

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'xfx-ui-decisions-')));
  const store = new Store(join(root, 'store'));
  const providers = [];
  t.after(async () => {
    await Promise.all(providers.map(provider => provider.close()));
    await rm(root, { recursive: true, force: true });
  });
  const makeProvider = () => {
    const provider = createEngineProvider({ store, defaultUserHome: join(root, 'unused-home'), reportsRoot: join(root, 'reports') });
    providers.push(provider);
    return provider;
  };
  const a = fixtureRun('fixture-a'), b = fixtureRun('fixture-b');
  const value = compareAuditRuns(a, b);
  const open = (provider, source = value) => provider.openReport({ fileName: 'fixture.audit.json', text: JSON.stringify(source) });
  const provider = makeProvider();
  return { root, store, makeProvider, provider, a, b, value, open, ...(await open(provider)) };
}

test('independent decisions survive restart and an ordinary export without changing frozen evidence', async t => {
  const { store, makeProvider, provider, open, a, b, ref } = await fixture(t);
  const detail = await provider.evidence({ ref });
  assert.deepEqual(await provider.decision({ ref }), EMPTY);
  assert.deepEqual(await provider.saveDecision({ ref, ...A_CODE_B_SETUP, revision: 0 }), { ...A_CODE_B_SETUP, revision: 1 });
  assert.deepEqual(await provider.evidence({ ref }), detail);

  const exported = await provider.exportReport({ ref });
  const content = await readFile(join(exported.folder, exported.files[1]), 'utf8');
  assert.doesNotMatch(content, /Prefer the smaller implementation/);
  const restarted = makeProvider();
  const { ref: reopened } = await restarted.openRecentReport({ id: exported.recentId });
  assert.notEqual(reopened, ref);
  assert.deepEqual(await restarted.decision({ ref: reopened }), { ...A_CODE_B_SETUP, revision: 1 });
  const { ref: _reopened, title: _title, ...reopenedEvidence } = await restarted.evidence({ ref: reopened });
  const { ref: _original, title: _originalTitle, ...originalEvidence } = detail;
  assert.deepEqual(reopenedEvidence, originalEvidence);
  const { ref: reversed } = await open(restarted, compareAuditRuns(b, a));
  assert.deepEqual(await restarted.decision({ ref: reversed }), EMPTY);
  const { ref: declared } = await open(restarted, compareAuditRuns(a, b, { taskAssociation: { status: 'user-declared', taskId: 'New declaration' } }));
  assert.deepEqual(await restarted.decision({ ref: declared }), EMPTY);

  const directory = join(store.directory, 'ui-decisions');
  assert.equal((await lstat(directory)).mode & 0o777, 0o700);
  const files = await readdir(directory);
  assert.equal(files.length, 1);
  assert.match(files[0], /^[a-f0-9]{64}\.json$/);
  assert.equal((await lstat(join(directory, files[0]))).mode & 0o777, 0o600);
});

test('one writer wins against a stale revision and bad choices cannot overwrite it', async t => {
  const { provider, makeProvider, open, ref } = await fixture(t);
  const second = makeProvider();
  const { ref: ref2 } = await open(second);
  const sameRevision = await Promise.allSettled([
    provider.saveDecision({ ref, ...A_CODE_B_SETUP, revision: 0 }),
    second.saveDecision({ ref: ref2, code: 'neither', setup: 'unclear', revision: 0 }),
  ]);
  const saved = sameRevision.find(result => result.status === 'fulfilled')?.value;
  assert.equal(saved?.revision, 1);
  assert.equal(sameRevision.find(result => result.status === 'rejected')?.reason.code, 'decision-stale');
  assert.deepEqual(await second.decision({ ref: ref2 }), saved);
  for (const invalid of [{ code: 'best' }, { rationale: 'x'.repeat(2001) }, { revision: '1' }]) {
    await assert.rejects(provider.saveDecision({ ref, ...A_CODE_B_SETUP, revision: 1, ...invalid }),
      { status: 400, code: 'invalid-decision' });
  }
  assert.deepEqual(await second.decision({ ref: ref2 }), saved);
  assert.deepEqual(await second.saveDecision({ ref: ref2, code: 'undecided', setup: 'unclear', revision: 1 }),
    { code: 'undecided', setup: 'unclear', rationale: '', revision: 2 });
  assert.equal((await provider.decision({ ref })).revision, 2);
});

test('a symlink cannot redirect a local decision', async t => {
  const { root, store, provider, ref } = await fixture(t);
  await provider.saveDecision({ ref, ...A_CODE_B_SETUP, revision: 0 });
  const directory = join(store.directory, 'ui-decisions');
  const path = join(directory, (await readdir(directory))[0]);
  const target = join(root, 'outside');
  await writeFile(target, 'outside', { mode: 0o600 });
  await rm(path);
  await symlink(target, path);
  await assert.rejects(provider.decision({ ref }), { status: 500, code: 'decision-read-failed' });
  await assert.rejects(provider.saveDecision({ ref, ...A_CODE_B_SETUP, revision: 1 }), { status: 500, code: 'decision-read-failed' });
  assert.equal(await readFile(target, 'utf8'), 'outside');
  assert.equal((await lstat(path)).isSymbolicLink(), true);
});

test('a completed comparison keeps its decision when exports include or omit recorded content', async t => {
  const app = await createUiRunsFixture({ staticRoot: null, mode: { capture: 'partial', check: 'output' } });
  t.after(() => app.close());
  const preview = await app.provider.runPreview({ task: 'Fixture task', files: '', a: 'baseline', b: 'strict-review',
    repository: app.repository, commit: 'HEAD', checks: [{ name: 'smoke', command: 'true' }] });
  assert.equal(preview.ready, true);
  const started = await app.provider.startRun({ previewToken: preview.previewToken });
  let state;
  for (const deadline = Date.now() + 15000; Date.now() < deadline; await delay(25)) {
    state = await app.provider.run(started);
    if (state.state !== 'running') break;
  }
  assert.equal(state?.state, 'finished-partial');
  const ref = `e.${started.id}`;
  const decision = { ...A_CODE_B_SETUP, revision: 1 };
  assert.deepEqual(await app.provider.saveDecision({ ref, ...A_CODE_B_SETUP, revision: 0 }), decision);
  const without = await app.provider.exportReport({ ref });
  const withContent = await app.provider.exportReport({ ref, includeReplayContent: true });
  const readEvidence = result => readFile(join(result.folder, result.files[1]), 'utf8');
  assert.doesNotMatch(await readEvidence(without), /CHECK_STDOUT retained fixture output|Updated disposable U3 project/);
  assert.match(await readEvidence(withContent), /CHECK_STDOUT retained fixture output/);
  assert.match(await readEvidence(withContent), /Updated disposable U3 project/);

  await app.restartServer();
  assert.deepEqual(await app.provider.decision({ ref }), decision);
  for (const { recentId } of [without, withContent]) {
    const reopened = await app.provider.openRecentReport({ id: recentId });
    assert.deepEqual(await app.provider.decision({ ref: reopened.ref }), decision);
  }

  const interrupted = await app.seedStoppedRun();
  const otherInterrupted = await app.seedStoppedRun();
  assert.deepEqual(await app.provider.saveDecision({ ref: `e.${interrupted.id}`, code: 'unclear', setup: 'undecided', revision: 0 }),
    { code: 'unclear', setup: 'undecided', rationale: '', revision: 1 });
  assert.deepEqual(await app.provider.decision({ ref: `e.${otherInterrupted.id}` }), EMPTY);
});

async function connect(t, provider) {
  const launchToken = 'fixture-token';
  const server = await startUiServer({ provider, launchToken });
  t.after(() => server.close());
  const headers = { 'x-xenoflux-request': '1', 'content-type': 'application/json', origin: server.origin };
  const login = await fetch(`${server.origin}/api/session`, { method: 'POST', headers, body: JSON.stringify({ token: launchToken }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';', 1)[0];
  return (path, body) => fetch(`${server.origin}${path}`, { headers: { ...headers, cookie },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
}

test('the decision API exposes saved state to the engine and is unavailable in demo', async t => {
  const { provider, ref } = await fixture(t);
  const request = await connect(t, provider);
  const path = `/api/decision?ref=${encodeURIComponent(ref)}`;
  const updated = await request('/api/decision', { ref, ...A_CODE_B_SETUP, revision: 0 });
  assert.equal(updated.status, 200);
  assert.deepEqual(await updated.json(), { ...A_CODE_B_SETUP, revision: 1 });
  const read = await request(path);
  assert.equal(read.status, 200);
  assert.deepEqual(await read.json(), { ...A_CODE_B_SETUP, revision: 1 });
  const stale = await request('/api/decision', { ref, ...EMPTY });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).error.code, 'decision-stale');

  const demo = await connect(t, createDemoProvider());
  const disabled = await demo(path);
  assert.equal(disabled.status, 404);
  assert.equal((await disabled.json()).error.code, 'not-available');
});
