import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, lstat, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Store, create } from '../src/profiles.js';
import { registerHome } from '../src/homes.js';
import { prepareNativeHome } from '../test-support/native-home-fixture.js';
import { createEngineProvider } from '../src/ui-engine.js';
import { createResourceScan } from '../src/ui-clients.js';
import { acquire } from '../src/metadata.js';

const id = number => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const record = (type, payload, timestamp = '2026-10-15T08:00:00.000Z') => ({ timestamp, type, payload });

test('Profiles shares a resource scan and attributes each file holder only to the matching card', async () => {
  const first = '/profiles/first', second = '/profiles/second';
  let scanned = 0;
  const scan = createResourceScan([first, second], { async runExecFile() {
    scanned++;
    const uid = process.getuid();
    return { stdout: `p17\ncCodex\nu${uid}\nn${first}/config.toml\nn${second}/state_5.sqlite\np19\ncCLI\nu${uid}\nn${second}/config.toml\n`, stderr: '' };
  } });
  const [a, b] = await Promise.all([scan([`${first}/config.toml`]), scan([`${second}/config.toml`, `${second}/state_5.sqlite`])]);
  assert.equal(scanned, 1);
  assert.deepEqual(a.pids, [17]);
  assert.deepEqual(a.clients[0].paths, [`${first}/config.toml`]);
  assert.deepEqual(b.pids, [17, 19]);
  assert.deepEqual(b.clients[0].paths, [`${second}/state_5.sqlite`]);
});

async function seedSession(home, taskId, { title, model, originator = 'codex_cli', turn, source = 'cli' }) {
  const rollout = join(home, 'sessions', '2026', '10', '15', `rollout-${taskId}.jsonl`);
  await mkdir(dirname(rollout), { recursive: true, mode: 0o700 });
  await writeFile(rollout, [
    record('session_meta', { id: taskId, cli_version: '0.153.4', originator }),
    record('turn_context', { turn_id: turn, cwd: '/workspace/project', model, effort: 'medium' }),
    record('event_msg', { type: 'task_complete', turn_id: turn, success: true }),
  ].map(row => JSON.stringify(row)).join('\n') + '\n', { mode: 0o600 });
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(home, 'state_5.sqlite'));
  db.exec('CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, cwd TEXT NOT NULL, title TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, archived INTEGER NOT NULL DEFAULT 0, source TEXT, rollout_path TEXT);');
  db.prepare('INSERT INTO threads (id,cwd,title,created_at,updated_at,archived,source,rollout_path) VALUES (?,?,?,?,?,?,?,?)')
    .run(taskId, '/workspace/project', title, 1, 2, 0, source, rollout);
  db.close();
  return rollout;
}

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'xfx-ui-engine-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const executable = join(root, 'fake-codex');
  await writeFile(executable, '#!/bin/sh\nexit 99\n', { mode: 0o700 });
  const [a, b] = await Promise.all(['a', 'b'].map(name => prepareNativeHome({ directory: join(root, `native-${name}`), executable, codexVersion: '0.153.4' })));
  const store = new Store(join(root, 'store'));
  await store.update(data => { create(data, 'baseline'); create(data, 'strict-review'); });
  await registerHome(store, 'baseline', a.root, { executable, version: '0.153.4' });
  await registerHome(store, 'strict-review', b.root, { executable, version: '0.153.4' });
  const task = id(501);
  const rollouts = [
    await seedSession(a.home, task, { title: 'PRIVATE TASK TITLE', model: 'model-a', turn: id(502) }),
    await seedSession(b.home, task, { title: 'PRIVATE TASK TITLE', model: 'model-b', turn: id(503), originator: 'Codex Desktop', source: 'vscode' }),
  ];
  const reportsRoot = join(root, 'reports');
  const provider = createEngineProvider({ store, reportsRoot, defaultUserHome: join(root, 'no-default-home'),
    observeClients: async () => ({ cli: { state: 'not-running', text: 'not running' }, desktop: { state: 'not-running', text: 'not running' } }) });
  return { root, store, provider, task, rollouts, reportsRoot, homes: [a.home, b.home] };
}

test('lists real profiles and sessions without reading content or starting clients', async t => {
  const f = await fixture(t);
  const profiles = await f.provider.profiles();
  assert.deepEqual(profiles.profiles.map(p => p.name), ['baseline', 'strict-review']);
  assert.ok(profiles.profiles.every(p => p.state === 'ready' && p.moreMenu.some(item => item.id === 'remove')));
  assert.deepEqual(profiles.profiles[0].clientActions.map(action => action.id), ['open-terminal', 'signin', 'open-desktop'], 'opening a new profile is separate from explicit sign-in');
  const sessions = await f.provider.sessions({});
  assert.equal(sessions.sessions.length, 2);
  const clients = Object.fromEntries(sessions.sessions.map(row => [row.profile, row.client]));
  assert.deepEqual(clients, { baseline: 'cli', 'strict-review': 'desktop' });
  assert.equal((await f.provider.sessions({ client: 'desktop' })).sessions.length, 1);
  assert.equal((await f.provider.sessions({ profile: 'baseline' })).sessions[0].profile, 'baseline');
  const features = (await f.provider.info()).features;
  assert.deepEqual([features.runs, features.copy, features.clientControls], [true, true, true]);
});

test('Profiles refresh and edits recover only verified stopped reservations', async t => {
  const f = await fixture(t);
  const [stopped, live] = (await f.store.read()).profiles;
  for (const [profile, pid, number] of [[stopped, 2_000_000_000, 590], [live, process.pid, 591]]) {
    const { native } = profile, runId = id(number);
    const runRoot = join(native.root, 'launches', runId);
    await mkdir(runRoot, { recursive: true, mode: 0o700 });
    await writeFile(join(runRoot, 'report.json'), JSON.stringify({ schemaVersion: 1, kind: 'interactive-cli', runId, profileId: profile.id,
      environmentId: native.environmentId, home: join(native.root, 'codex-home'), status: 'running' }), { mode: 0o600 });
    await acquire(join(native.root, '.run-lock'), { kind: 'interactive-cli', host: hostname(), pid, runId });
  }
  const checks = [];
  const provider = createEngineProvider({ store: f.store, defaultUserHome: join(f.root, 'no-default-home'),
    lockOptions: { lockPath: join(f.root, 'profile-operation') },
    observeClients: async () => ({ cli: { state: 'not-running' }, desktop: { state: 'not-running' } }),
    recoveryContext: { runtime: { assertExternal: async () => {}, assertIdle: async ({ resourcePaths }) => { checks.push(resourcePaths[0]); } } },
  });
  t.after(() => provider.close());
  const lock = join(stopped.native.root, '.run-lock');
  const deadOwner = JSON.parse(await readFile(join(lock, 'owner.json')));
  await provider.profiles();
  await lstat(lock);
  await provider.refreshProfiles();
  assert.deepEqual(checks, [stopped.native.root]);
  await assert.rejects(lstat(lock), { code: 'ENOENT' });
  await lstat(join(live.native.root, '.run-lock'));
  await provider.bindProfile({ name: stopped.name, repository: f.root });
  assert.deepEqual((await provider.profiles()).profiles.find(p => p.name === stopped.name).repositories, [f.root]);
  const bound = (await f.store.read()).profiles.find(profile => profile.id === stopped.id);
  await provider.bindProfile({ name: stopped.name, repository: f.root, ensure: true });
  assert.deepEqual((await f.store.read()).profiles.find(profile => profile.id === stopped.id), bound);
  await assert.rejects(provider.bindProfile({ name: stopped.name, repository: f.root }), { code: 'bind-failed' });
  await acquire(lock, deadOwner);
  await provider.unbindProfile({ name: stopped.name, repository: f.root });
  await assert.rejects(lstat(lock), { code: 'ENOENT' });
  assert.deepEqual((await provider.profiles()).profiles.find(p => p.name === stopped.name).repositories, []);
});

test('quiet Profiles refreshes back off failed Desktop recovery and explicit refresh still retries', async t => {
  const f = await fixture(t);
  const [profile] = (await f.store.read()).profiles;
  await acquire(join(profile.native.root, '.run-lock'), { kind: 'desktop-instance' });
  const attempts = [];
  const firstAttempt = Promise.withResolvers();
  const profileWatchIntervalMs = 100;
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 0 });
  const provider = createEngineProvider({
    store: f.store, defaultUserHome: join(f.root, 'no-default-home'), profileWatchIntervalMs,
    observeClients: async () => ({ cli: { state: 'not-running' }, desktop: { state: 'not-running' } }),
    desktopSurface: {
      async list() { return { instances: [] }; },
      async recover(_name, { onlyIfStopped }) {
        attempts.push(onlyIfStopped);
        firstAttempt.resolve();
        throw new Error('Fixture recovery failure');
      },
    },
  });
  t.after(() => provider.close());
  const stop = provider.watchProfileStops();
  t.mock.timers.tick(profileWatchIntervalMs);
  await firstAttempt.promise;
  await stop();
  assert.equal((await provider.refreshProfiles({ background: true })).profiles.length, 2);
  assert.deepEqual(attempts, [true]);

  t.mock.timers.tick(profileWatchIntervalMs * 2);
  await provider.refreshProfiles({ background: true });
  await provider.refreshProfiles({ background: true });
  assert.deepEqual(attempts, [true, true]);
  await provider.refreshProfiles();
  assert.deepEqual(attempts, [true, true, false]);
});

test('session and report client classification share originator and native index evidence', async t => {
  const f = await fixture(t);
  const futureTask = id(504);
  const futureRollout = await seedSession(join((await f.store.read()).profiles[0].native.root, 'codex-home'), futureTask,
    { title: 'Future client', model: 'model-c', turn: id(505), originator: 'Future Editor', source: 'vscode' });
  const { DatabaseSync } = await import('node:sqlite');
  const data = await f.store.read();
  const homeA = join(data.profiles.find(profile => profile.name === 'baseline').native.root, 'codex-home');
  const homeB = join(data.profiles.find(profile => profile.name === 'strict-review').native.root, 'codex-home');
  const updateSource = (home, thread, source) => {
    const db = new DatabaseSync(join(home, 'state_5.sqlite'));
    db.prepare('UPDATE threads SET source=? WHERE id=?').run(source, thread);
    db.close();
  };
  // Missing originator is resolved by cli; a desktop originator conflicts with cli;
  // an unrecognized originator plus vscode remains unknown.
  const baselineRollout = f.rollouts[0];
  const baselineLines = (await readFile(baselineRollout, 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line));
  delete baselineLines[0].payload.originator;
  await writeFile(baselineRollout, baselineLines.map(row => JSON.stringify(row)).join('\n') + '\n');
  updateSource(homeA, f.task, 'cli');
  updateSource(homeB, f.task, 'cli');

  const sessions = (await f.provider.sessions({})).sessions;
  const row = profile => sessions.find(item => item.profile === profile);
  assert.equal(row('baseline').client, 'cli');
  assert.equal(row('strict-review').client, 'unknown');
  assert.equal(sessions.find(item => item.key.endsWith(futureTask)).client, 'unknown');

  const pair = async (left, right) => f.provider.report({ ref: (await f.provider.compareSessions({ left, right })).ref });
  const contradiction = await pair(row('baseline').key, row('strict-review').key);
  assert.deepEqual([contradiction.a.client, contradiction.b.client], ['Codex CLI', 'Client not known']);
  const vscode = await pair(row('baseline').key, sessions.find(item => item.key.endsWith(futureTask)).key);
  assert.deepEqual([vscode.a.client, vscode.b.client], ['Codex CLI', 'Client not known']);
  await rm(futureRollout);
});

test('compares two sessions into the shared report model and keeps titles out of the link', async t => {
  const f = await fixture(t);
  const [baseline, strict] = ['baseline', 'strict-review'].map(name => (async () => (await f.provider.sessions({ profile: name })).sessions[0].key)());
  const left = await baseline, right = await strict;
  const association = await f.provider.association({ left, right });
  assert.equal(association.basis, 'unknown');
  assert.ok(association.suggestedVariables.includes('Model'));
  const { ref } = await f.provider.compareSessions({ left, right, title: 'PRIVATE TASK TITLE', variables: ['Model'] });
  assert.doesNotMatch(Buffer.from(ref.slice(2), 'base64url').toString(), /PRIVATE/);
  const report = await f.provider.report({ ref });
  assert.equal(report.title, 'PRIVATE TASK TITLE');
  assert.equal(report.a.profile, 'baseline');
  assert.equal(report.b.client, 'Codex Desktop');
  const model = report.conditions.rows.find(row => row.name === 'Model');
  assert.deepEqual([model.a, model.b, model.intent], ['model-a', 'model-b', 'intended']);
  assert.ok(report.limits.some(limit => /consistency is unmeasured/.test(limit)));
  assert.equal(report.verification.reviews.text, 'Not reviewed');
  assert.match(report.cliCommand, /^xfx audit diff --left-profile "baseline"/);
  assert.equal(report.counts.different + report.counts.same + report.counts.cannotCompare, report.findings.length + report.moreFindings.items.length);
  const evidence = await f.provider.evidence({ ref });
  assert.equal(typeof evidence.refsNote, 'string');
  const reviews = await f.provider.reviews({ ref });
  assert.equal(reviews.topics[0].notReviewed, true);

  const declared = await f.provider.compareSessions({ left, right, sameTask: 'Fix the date test' });
  assert.match(declared.ref, /^p\.[0-9a-f-]{36}$/);
  assert.doesNotMatch(declared.ref, /Fix the date test/);
  assert.equal(Buffer.from(declared.ref.slice(2), 'base64url').toString().includes('Fix the date test'), false);
  const declaredReport = await f.provider.report({ ref: declared.ref });
  assert.equal(declaredReport.association.basis, 'user-declared');
  assert.match(declaredReport.association.text, /your statement, not proof/);
  const reopened = await f.provider.report({ ref: declared.ref });
  assert.equal(reopened.association.basis, 'user-declared');
  await assert.rejects(f.provider.compareSessions({ left, right: left }), /two different sessions/);
  await assert.rejects(f.provider.compareSessions({ left: 'nope', right }), /Choose sessions/);
});

test('exports a Markdown and JSON pair, never overwrites, and reopens after the sources are gone', async t => {
  const f = await fixture(t);
  const rows = (await f.provider.sessions({})).sessions;
  const keys = ['baseline', 'strict-review'].map(name => rows.find(row => row.profile === name).key);
  const { ref } = await f.provider.compareSessions({ left: keys[0], right: keys[1], title: 'Date test' });
  const plan = await f.provider.exportPlan({ ref });
  assert.deepEqual(plan.contentFiles, []);
  const first = await f.provider.exportReport({ ref });
  const second = await f.provider.exportReport({ ref });
  assert.notEqual(first.folder, second.folder);
  assert.match(second.folder, /\(2\)\/$/);
  const folders = await readdir(f.reportsRoot);
  assert.equal(folders.length, 2);
  const files = await readdir(join(f.reportsRoot, folders[0]));
  assert.deepEqual(files.sort(), ['date-test.md', 'date-test.md.audit.json']);
  const markdown = await readFile(join(f.reportsRoot, folders[0], 'date-test.md'), 'utf8');
  assert.match(markdown, /^> Keep this file next to date-test\.md\.audit\.json\./);
  for (const heading of ['Comparison conditions', 'What we could not see', 'Session replay', 'Verification', 'Time and tokens', 'Outcome and code changes'])
    assert.match(markdown, new RegExp(`## ${heading}\\n`));
  const json = await readFile(join(f.reportsRoot, folders[0], 'date-test.md.audit.json'), 'utf8');
  assert.doesNotMatch(json + markdown, /PRIVATE TASK TITLE/);

  // Remove the original histories; the saved pair still reopens.
  for (const rollout of f.rollouts) await rm(rollout);
  const recent = await f.provider.savedReports();
  assert.equal(recent.recent.length, 2);
  assert.deepEqual(recent.recent[0].sides.map(side => [side.side, side.profile]), [['A', 'baseline'], ['B', 'strict-review']]);
  assert.ok(recent.recent[0].sides.every(side => side.state === 'completed' && side.detail === 'Model task completed'));
  assert.equal(recent.recent[0].sides[0].checks, 'Checks not recorded');
  assert.deepEqual((await f.provider.openRecentReport({ id: recent.recent[0].id })).sides, recent.recent[0].sides);
  const reopened = await f.provider.openRecentReport({ id: recent.recent[0].id });
  const saved = await f.provider.report({ ref: reopened.ref });
  assert.ok(saved.saved);
  assert.match(saved.cliCommand, /^xfx audit show /);
  const uploaded = await f.provider.openReport({ fileName: 'date-test.md.audit.json', text: json });
  assert.equal(uploaded.title, 'date-test');
  assert.equal((await f.provider.report({ ref: uploaded.ref })).a.profile, 'baseline');

  const savedFile = join(f.store.directory, 'ui-saved-reports.json');
  const entries = JSON.parse(await readFile(savedFile, 'utf8'));
  entries[0].jsonPath = join(f.reportsRoot, 'moved', 'missing.audit.json');
  await writeFile(savedFile, JSON.stringify(entries));
  assert.equal((await f.provider.savedReports()).recent[0].sides, null, 'a missing frozen file does not imply side identities or outcomes');

  await assert.rejects(f.provider.openReport({ fileName: 'date-test.md', text: '' }), error => error.code === 'json-missing');
  await assert.rejects(f.provider.openReport({ fileName: 'x.json', text: '{"kind":"nothing"}' }), error => error.code === 'unreadable');
  await assert.rejects(f.provider.report({ ref: 'f.unknown' }), error => error.status === 404);
});

test('private declarations survive export and reopen while expired launch links fail clearly', async t => {
  const f = await fixture(t);
  const rows = (await f.provider.sessions({})).sessions;
  const declaration = 'PRIVATE DECLARED TASK';
  const { ref } = await f.provider.compareSessions({ left: rows[0].key, right: rows[1].key, sameTask: declaration });
  assert.match(ref, /^p\.[0-9a-f-]{36}$/);
  assert.doesNotMatch(Buffer.from(ref.slice(2), 'base64url').toString(), /PRIVATE/);
  const exported = await f.provider.exportReport({ ref });
  const jsonFile = exported.files.find(file => file.endsWith('.audit.json'));
  const json = await readFile(join(exported.folder, jsonFile), 'utf8');
  assert.match(json, /PRIVATE DECLARED TASK/);
  const restarted = createEngineProvider({ store: f.store, reportsRoot: f.reportsRoot, defaultUserHome: join(f.root, 'no-default-home') });
  await assert.rejects(restarted.report({ ref }), error => error.status === 410 && error.code === 'expired-ref');
  for (const rollout of f.rollouts) await rm(rollout);
  const opened = await restarted.openReport({ fileName: jsonFile, text: json });
  const report = await restarted.report({ ref: opened.ref });
  assert.equal(report.association.basis, 'user-declared');
  assert.match(report.association.text, /your statement, not proof/);
});

test('native replay bodies are local until selected, and frozen replay reopens without histories', async t => {
  const f = await fixture(t);
  for (const rollout of f.rollouts) {
    const records = (await readFile(rollout, 'utf8')).trim().split('\n').map(JSON.parse);
    records.splice(2, 0,
      record('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'PRIVATE REPLAY PROMPT' }] }),
      record('response_item', { type: 'function_call', name: 'exec_command', call_id: 'replay-call', arguments: 'node --check app.js' }),
      record('response_item', { type: 'function_call_output', call_id: 'replay-call', output: 'PRIVATE REPLAY RESULT' }));
    await writeFile(rollout, records.map(row => JSON.stringify(row)).join('\n') + '\n');
  }
  const rows = (await f.provider.sessions({})).sessions;
  const keys = ['baseline', 'strict-review'].map(name => rows.find(row => row.profile === name).key);
  const { ref } = await f.provider.compareSessions({ left: keys[0], right: keys[1] });
  const view = await f.provider.report({ ref });
  const events = view.replay.a.sessions[0].events;
  assert.ok(events.some(event => event.body === 'PRIVATE REPLAY PROMPT'));
  assert.ok(events.some(event => event.body === 'PRIVATE REPLAY RESULT' && event.relatedEventId));
  assert.equal((await f.provider.exportPlan({ ref })).replayAvailable, true);
  const excluded = await f.provider.exportReport({ ref });
  const included = await f.provider.exportReport({ ref, includeReplayContent: true });
  const excludedText = await readFile(join(excluded.folder, excluded.files[1]), 'utf8');
  const includedText = await readFile(join(included.folder, included.files[1]), 'utf8');
  assert.doesNotMatch(excludedText, /PRIVATE REPLAY (PROMPT|RESULT)/);
  assert.match(includedText, /PRIVATE REPLAY PROMPT/);
  assert.match(includedText, /PRIVATE REPLAY RESULT/);
  for (const rollout of f.rollouts) await rm(rollout);
  const fresh = createEngineProvider({ store: f.store, reportsRoot: f.reportsRoot, defaultUserHome: join(f.root, 'no-default-home') });
  const reopened = await fresh.openReport({ fileName: included.files[1], text: includedText });
  const saved = await fresh.report({ ref: reopened.ref });
  assert.deepEqual(saved.replay.a.sessions[0].events.map(event => event.id), events.map(event => event.id));
  assert.ok(saved.replay.a.sessions[0].events.some(event => event.body === 'PRIVATE REPLAY RESULT' && event.relatedEventId));
  const metadataOnly = await fresh.openReport({ fileName: excluded.files[1], text: excludedText });
  const omitted = await fresh.report({ ref: metadataOnly.ref });
  assert.ok(omitted.replay.a.sessions[0].events.every(event => event.body == null));
});

test('concurrent exports reserve separate folders and retain every Recent entry', async t => {
  const f = await fixture(t);
  const rows = (await f.provider.sessions({})).sessions;
  const keys = ['baseline', 'strict-review'].map(name => rows.find(row => row.profile === name).key);
  const { ref } = await f.provider.compareSessions({ left: keys[0], right: keys[1], title: 'Concurrent exports' });
  const other = createEngineProvider({ store: new Store(f.store.directory), reportsRoot: f.reportsRoot, defaultUserHome: join(f.root, 'no-default-home') });
  const otherRef = (await other.compareSessions({ left: keys[0], right: keys[1], title: 'Concurrent exports' })).ref;
  const results = await Promise.all(Array.from({ length: 10 }, (_, index) => index % 2
    ? other.exportReport({ ref: otherRef }) : f.provider.exportReport({ ref })));
  assert.equal(new Set(results.map(result => result.folder)).size, 10);
  assert.ok(results.every(result => result.warning === undefined));
  assert.equal((await readdir(f.reportsRoot)).length, 10);
  const { recent } = await f.provider.savedReports();
  assert.equal(recent.length, 10);
  for (const entry of recent) assert.equal((await f.provider.openRecentReport({ id: entry.id })).title, 'Concurrent exports');
});

test('an exported pair remains available when the Recent index cannot be updated', async t => {
  const f = await fixture(t);
  const rows = (await f.provider.sessions({})).sessions;
  const keys = ['baseline', 'strict-review'].map(name => rows.find(row => row.profile === name).key);
  const { ref } = await f.provider.compareSessions({ left: keys[0], right: keys[1] });
  const index = join(f.store.directory, 'ui-saved-reports.json');
  await writeFile(index, 'broken index');
  const result = await f.provider.exportReport({ ref });
  assert.match(result.warning, /Both files were saved/);
  assert.equal(await readFile(index, 'utf8'), 'broken index');
  const folders = await readdir(f.reportsRoot);
  const json = await readFile(join(f.reportsRoot, folders[0], result.files.find(name => name.endsWith('.json'))), 'utf8');
  assert.ok((await f.provider.openReport({ fileName: 'saved.audit.json', text: json })).ref);
});

test('session client filtering finds matches older than the unfiltered limit and searches project paths', async t => {
  const f = await fixture(t);
  const native = (await f.store.read()).profiles.find(profile => profile.name === 'baseline').native;
  const home = join(native.root, 'codex-home');
  const oldId = id(600);
  await seedSession(home, oldId, { title: 'Old desktop task', model: 'model', turn: id(601), originator: 'Codex Desktop', source: 'vscode' });
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(home, 'state_5.sqlite'));
  const insert = db.prepare('INSERT INTO threads (id,cwd,title,created_at,updated_at,archived,source) VALUES(?,?,?,?,?,0,?)');
  for (let i = 0; i < 120; i++) insert.run(id(700 + i), '/workspace/new-project', `New CLI task ${i}`, i + 10, i + 10, 'cli');
  db.close();
  assert.equal((await f.provider.sessions({ profile: 'baseline' })).sessions.length, 100);
  const desktop = await f.provider.sessions({ profile: 'baseline', client: 'desktop' });
  assert.deepEqual(desktop.sessions.map(row => row.title), ['Old desktop task']);
  assert.equal(desktop.truncated, false);
  const byProject = await f.provider.sessions({ profile: 'baseline', query: 'new-project' });
  assert.equal(byProject.sessions.length, 100);
  assert.equal(byProject.truncated, true);
});

test('single session inspection freezes one run and reopens its export without native sources', async t => {
  const f = await fixture(t);
  const row = (await f.provider.sessions({ profile: 'baseline' })).sessions[0];
  const opened = await f.provider.inspectSession({ key: row.key });
  assert.match(opened.href, /^\/sessions\/f\./);
  const inspection = await f.provider.sessionInspection({ ref: opened.ref });
  assert.equal(inspection.profile, 'baseline');
  assert.equal(inspection.mode, 'Historical import');
  assert.equal(inspection.turns[0].model, 'model-a');
  assert.equal(inspection.workflow.counters.total, null);
  assert.equal(inspection.settings[0].confirmed, null);
  const exported = await f.provider.exportReport({ ref: opened.ref });
  const evidencePath = join(exported.folder.replace(/\/$/, ''), exported.files[1]);
  const frozen = JSON.parse(await readFile(evidencePath, 'utf8'));
  assert.equal(frozen.kind, 'audit-run');
  assert.equal(frozen.left, undefined);
  await Promise.all(f.rollouts.map(path => rm(path)));
  assert.deepEqual(await f.provider.sessionInspection({ ref: opened.ref }), inspection);
  const reopened = await f.provider.openReport({ fileName: exported.files[1], text: await readFile(evidencePath, 'utf8') });
  const retained = await f.provider.sessionInspection({ ref: reopened.ref });
  assert.equal(retained.turns[0].model, 'model-a');
  assert.ok(retained.replay.sessions.every(session => session.events.every(event => !event.body)));
  await assert.rejects(f.provider.inspectSession({ key: row.key, unexpected: true }), /Choose one session/);
});

test('single sessions refuse paired report and review routes before saving output', async t => {
  const f = await fixture(t);
  const row = (await f.provider.sessions({ profile: 'baseline' })).sessions[0];
  const opened = await f.provider.inspectSession({ key: row.key });
  const before = await f.provider.savedReports();
  await assert.rejects(f.provider.report({ ref: opened.ref }), /single session.*session inspection/i);
  await assert.rejects(f.provider.exportReport({ ref: opened.ref, prepareReview: true }), /two-session comparison/i);
  await assert.rejects(readdir(f.reportsRoot), { code: 'ENOENT' });
  assert.deepEqual(await f.provider.savedReports(), before);
});

test('one comparison side opens with the retained evidence without creating a fake pair', async t => {
  const f = await fixture(t);
  const comparison = await f.provider.compareSessions({ left: `baseline:${f.task}`, right: `strict-review:${f.task}` });
  const single = await f.provider.inspectSession({ report: comparison.ref, side: 'b' });
  const view = await f.provider.sessionInspection({ ref: single.ref });
  assert.equal(view.profile, 'strict-review');
  assert.equal(view.turns[0].model, 'model-b');
  await assert.rejects(f.provider.inspectSession({ report: comparison.ref, side: 'c' }), /Choose one session/);
});

test('single inspection uses the existing profile-bound selection and refuses changed sources', async t => {
  const f = await fixture(t);
  const listing = await f.provider.codexSessions({ profile: 'baseline' });
  const selection = { client: 'codex', token: listing.sessions[0].token };
  const result = await f.provider.inspectSession(selection);
  const inspected = await f.provider.sessionInspection({ ref: result.ref });
  assert.equal(inspected.profile, 'baseline');
  assert.match(inspected.readContext, /baseline/);
  await writeFile(f.rollouts[0], '{}\n');
  await assert.rejects(f.provider.inspectSession(selection), { code: 'session-inspection-unavailable' });
  assert.deepEqual(await f.provider.sessionInspection({ ref: result.ref }), inspected);
});

test('historical compaction summary reaches the single-session source inspector', async t => {
  const f = await fixture(t);
  const rows = await readFile(f.rollouts[0], 'utf8');
  await writeFile(f.rollouts[0], rows + JSON.stringify(record('compacted', { message: 'Retain the task and pending verification.' })) + '\n');
  const result = await f.provider.inspectSession({ key: `baseline:${f.task}` });
  const view = await f.provider.sessionInspection({ ref: result.ref });
  assert.equal(view.compactions.length, 1);
  const event = view.replay.sessions[0].events.find(event => event.kind === 'compaction');
  assert.equal(event.body, 'Retain the task and pending verification.');
  assert.equal(event.sourceLine, 4);
});

test('inspected sessions compare retained sides without rereading lost history, and reopen the same qualified controls', async t => {
  const f = await fixture(t);
  const a = await f.provider.inspectSession({ key: `baseline:${f.task}` });
  const duplicate = await f.provider.inspectSession({ key: `baseline:${f.task}` });
  const b = await f.provider.inspectSession({ key: `strict-review:${f.task}` });
  await assert.rejects(f.provider.compareInspections({ left: a.ref, right: a.ref }), { code: 'duplicate-session-selection' });
  await assert.rejects(f.provider.compareInspections({ left: a.ref, right: duplicate.ref }), { code: 'duplicate-session-selection' });
  await assert.rejects(f.provider.compareInspections({ left: a.ref, right: 'missing' }), { code: 'session-inspection-missing' });
  await Promise.all(f.rollouts.map(path => rm(path)));
  const pair = await f.provider.compareInspections({ left: a.ref, right: b.ref });
  const view = await f.provider.report({ ref: pair.ref });
  assert.equal(view.retained, true);
  assert.equal(view.saved, null);
  assert.equal(view.cliCommand, '');
  assert.equal(view.sessionHarness.a.turns[0].model, 'model-a');
  assert.equal(view.sessionHarness.b.turns[0].model, 'model-b');
  assert.equal(Object.hasOwn(view.sessionHarness.a, 'replay'), false);
  assert.equal(view.sessionControls.recorded.label, 'Harness controls differ');
  assert.equal(view.sessionControls.rows.find(row => row.id === 'surface').status, 'different');
  assert.equal(view.sessionControls.rows.find(row => row.id === 'historical-harness').status, 'unknown');
  const exported = await f.provider.exportReport({ ref: pair.ref });
  const text = await readFile(join(exported.folder, exported.files[1]), 'utf8');
  const reopened = await f.provider.openReport({ fileName: exported.files[1], text });
  const frozen = await f.provider.report({ ref: reopened.ref });
  assert.equal(frozen.retained, false);
  assert.ok(frozen.saved);
  assert.deepEqual(frozen.sessionControls, view.sessionControls);
  assert.deepEqual(frozen.sessionHarness, view.sessionHarness);
  const markdown = await readFile(join(exported.folder, exported.files[0]), 'utf8');
  assert.match(markdown, /Recorded comparison: Harness controls differ/);
  assert.match(markdown, /Full historical harness/);
});

test('profile cards report their folder and reveal rejects profiles the store does not know', async t => {
  const { provider, root } = await fixture(t);
  const { profiles } = await provider.profiles();
  const baseline = profiles.find(card => card.name === 'baseline');
  assert.equal(baseline.folder, join(root, 'native-a'));
  await assert.rejects(provider.revealProfileFolder({ name: 'unknown-profile', client: 'codex' }), { status: 404 });
  await assert.rejects(provider.revealProfileFolder({ name: 'baseline', client: 'claude-code' }), { status: 404 });
  await assert.rejects(provider.revealProfileFolder({ name: 'baseline', client: 'not-a-client' }), { status: 400 });
  await provider.close();
});

test('Orbit groups bounded full indexed prompts privately and previews one Codex session with replay evidence', async t => {
  const f = await fixture(t);
  const { DatabaseSync } = await import('node:sqlite');
  const opening = 'Private opening prompt ' + 'x'.repeat(1000);
  for (const home of f.homes) {
    const db = new DatabaseSync(join(home, 'state_5.sqlite'));
    db.exec('ALTER TABLE threads ADD COLUMN first_user_message TEXT; ALTER TABLE threads ADD COLUMN model TEXT; ALTER TABLE threads ADD COLUMN tokens_used INTEGER');
    db.prepare('UPDATE threads SET first_user_message = ?, model = ?, tokens_used = ?').run(opening, 'indexed-model', 321);
    db.close();
  }
  const [a, b] = await Promise.all(['baseline', 'strict-review'].map(async profile => (await f.provider.sessions({ profile })).sessions[0]));
  assert.equal(a.timestamp, 2000);
  assert.equal(a.model, 'indexed-model');
  assert.equal(a.tokens, 321);
  assert.equal(a.vendor, 'codex');
  assert.match(a.promptGroup, /^[\w-]{43}$/);
  assert.equal(a.promptGroup, b.promptGroup);
  assert.doesNotMatch(JSON.stringify(a), /Private opening prompt|rollout-|state_5|model-a/);
  const db = new DatabaseSync(join(f.homes[1], 'state_5.sqlite'));
  const update = db.prepare('UPDATE threads SET first_user_message = ?');
  update.run(opening + '!');
  assert.notEqual((await f.provider.sessions({ profile: 'strict-review' })).sessions[0].promptGroup, a.promptGroup);
  update.run('x'.repeat(16385));
  assert.equal((await f.provider.sessions({ profile: 'strict-review' })).sessions[0].promptGroup, undefined);
  db.close();

  const records = (await readFile(f.rollouts[0], 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  records.splice(2, 0,
    record('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Read sk-abcdefghij12345678' }] }),
    record('response_item', { type: 'message', role: 'assistant', phase: 'analysis', content: [{ type: 'output_text', text: 'hidden reasoning' }] }),
    record('response_item', { type: 'function_call', name: 'exec_command', call_id: 'a', arguments: 'private tool arguments' }),
    record('response_item', { type: 'function_call_output', call_id: 'a', output: 'private tool output' }),
    record('event_msg', { type: 'context_compacted' }),
    record('event_msg', { type: 'error', error: { message: 'private error message' } }),
    record('event_msg', { type: 'token_count', thread_id: f.task, info: { model_context_window: 4096,
      last_token_usage: { input_tokens: 100 }, total_token_usage: { input_tokens: 270, output_tokens: 100, total_tokens: 370 } } }),
    record('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Here is the answer.' }] }, '2026-10-15T08:00:05.000Z'));
  await writeFile(f.rollouts[0], records.map(row => JSON.stringify(row)).join('\n') + '\n');
  const preview = await f.provider.sessionPreview({ key: a.key });
  assert.equal(preview.model, 'model-a');
  assert.equal(preview.turnCount, 1);
  assert.equal(preview.promptGroup, a.promptGroup);
  assert.equal(preview.prompt, 'Read [REDACTED]');
  assert.equal(preview.reply, 'Here is the answer.');
  assert.equal(preview.durationMs, 5000);
  assert.equal(preview.toolCount, 1);
  assert.equal(preview.errorCount, 1);
  assert.equal(preview.compactionCount, 1);
  assert.equal(preview.checkCount, undefined);
  assert.deepEqual([preview.tokens, preview.inputTokens, preview.outputTokens], [370, 270, 100]);
  const inspected = await f.provider.sessionInspection(await f.provider.inspectSession({ key: a.key }));
  assert.equal(inspected.contextSamples.length, 1);
  assert.equal(inspected.contextSamples[0].inputTokens, 100);
  assert.equal(inspected.contextSamples[0].contextWindow, 4096);
  assert.ok(preview.eventKinds.includes('tool-call') && preview.eventCount >= preview.eventKinds.length);
  assert.doesNotMatch(JSON.stringify(preview), /sk-abcdefghij|hidden reasoning|private (tool|error)|rollout-/);
  await assert.rejects(f.provider.sessionPreview({ key: f.rollouts[0] }), { code: 'invalid-selection' });
});

test('Orbit reads do not occupy native job admission and two sessions can come from the same Codex profile', async t => {
  const f = await fixture(t);
  await seedSession(f.homes[0], id(601), { title: 'Second task', model: 'model-b', turn: id(603) });
  const provider = createEngineProvider({ store: f.store, maxActiveJobs: 1, defaultUserHome: join(f.root, 'no-default-home') });
  t.after(() => provider.close());
  const { sessions } = await provider.sessions({ profile: 'baseline' });
  assert.equal(sessions.length, 2);
  const [left, right] = sessions.map(row => row.key);
  const [a, b, same, inspection] = await Promise.all([provider.sessionPreview({ key: left }), provider.sessionPreview({ key: right }),
    provider.sessionPreview({ key: left }), provider.inspectSession({ key: left })]);
  assert.deepEqual(a, same);
  assert.notEqual(a.key, b.key);
  assert.ok(inspection.ref);
  const result = await provider.report(await provider.compareSessions({ left, right }));
  assert.notEqual(result.a.session, result.b.session);
});
