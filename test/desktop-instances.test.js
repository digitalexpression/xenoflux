import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { Store, create } from '../src/profiles.js';
import { registerHome } from '../src/homes.js';
import { prepareNativeHome } from '../test-support/native-home-fixture.js';
import { launchHome } from '../src/launcher.js';
import { removeProfile, unbindNativeHome } from '../src/profile-removal.js';
import { createDesktopRuntime } from '../src/desktop-runtime.js';
import { createDesktopInstanceRuntime } from '../src/desktop-instance-runtime.js';
import { createCodexDesktopSurface } from '../src/desktop-surface.js';
import { assertNoConcurrentDesktops } from '../src/desktop-instance-guard.js';
import { acquireNativeParticipant, acquireProfileParticipant, readProfileOwners, releaseProfileParticipant } from '../src/profile-reservations.js';
import { nativeRootIdentity } from '../src/native-participants.js';
import { recoverProfileRun } from '../src/profile-recovery.js';
import { installationCommand, restoreHomeLogs } from '../src/installation-command.js';
import { desktopInstancePlan, openDesktopInstance, prepareDesktopInstance, focusDesktopInstance, closeDesktopInstance,
  recoverDesktopInstance, listDesktopInstances, reconcileDesktopInstance, withProfileOperation } from '../src/desktop-instances.js';

const app = { appPath: '/fixture/Codex.app', bundleId: 'com.openai.codex', executable: '/fixture/Codex.app/Contents/MacOS/Codex' };
const startedAt = 'Fri Oct 09 12:00:00 2026';
const preBootUpdate = '2026-10-09T12:01:00Z';
const bootTime = Date.parse('2026-10-10T12:00:00Z');
const volumeUuid = '00000000-0000-4000-8000-000000000001';
const row = (pid, executable = app.executable, ppid = 1) => ({ pid, ppid, uid: process.getuid(), startedAt, executable });
const cli = new URL('../bin/xfx.js', import.meta.url).pathname;
const loader = new URL('../test-support/desktop-instance-cli-loader.mjs', import.meta.url).pathname;

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'xfx-instances-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new Store(join(root, 'store'));
  const executable = join(root, 'codex');
  await writeFile(executable, '#!/bin/sh\nexit 99\n', { mode: 0o700 });
  const names = ['A', 'B', 'C', 'D'], homes = {};
  await store.update(data => names.forEach(name => create(data, name)));
  for (const name of names) {
    homes[name] = await prepareNativeHome({ directory: join(root, name), executable, codexVersion: '0.153.4' });
    await registerHome(store, name, homes[name].root, { executable, version: '0.153.4' });
  }
  const defaultUserHome = join(root, 'user');
  const aliases = [join(defaultUserHome, '.codex'), join(defaultUserHome, 'Library', 'Application Support', 'Codex')];
  for (const path of aliases) { await mkdir(path, { recursive: true, mode: 0o700 }); await writeFile(join(path, 'preserved.txt'), 'existing-session', { mode: 0o600 }); }
  const original = row(10), calls = [], rows = [original]; let nextPid = 20;
  const runtime = {
    inspectApp: async () => app,
    readVolumeUuids: async () => [volumeUuid, volumeUuid],
    snapshot: async () => structuredClone(rows),
    assertResourcesIdle: async (paths, { allowedProcesses = [] } = {}) => { calls.push({ operation: 'idle', paths, allowedProcesses }); },
    open: async (plan, { application, bootstrap, onBootstrapReady }) => {
      if (bootstrap) {
        const main = rows.find(entry => entry.pid === bootstrap.pid);
        if (!main) throw new Error('bootstrap disappeared');
        await onBootstrapReady({ kind: 'xfx-profile-bootstrap', pid: bootstrap.pid });
        main.executable = application.executable;
        calls.push({ operation: 'open', plan, application, bootstrap });
        return { main, processes: [main] };
      }
      const main = row(nextPid++, application.executable), helper = row(nextPid++, '/fixture/codex-app-server', main.pid);
      rows.push(main, helper); calls.push({ operation: 'open', plan, application });
      return { main, processes: [main, helper] };
    },
    observe: async (main, { trackedProcesses = [] } = {}) => {
      const current = rows.find(entry => entry.pid === main.pid);
      if (current && current.startedAt !== main.startedAt) return { status: 'identity-changed', processes: [current] };
      if (!current) {
        const children = trackedProcesses.filter(entry => entry.pid !== main.pid && rows.some(candidate => candidate.pid === entry.pid));
        return children.length ? { status: 'running', orphaned: true, processes: children } : { status: 'stopped', processes: [] };
      }
      return { status: 'running', processes: rows.filter(entry => entry.pid === current.pid || entry.ppid === current.pid) };
    },
    focus: async main => { calls.push({ operation: 'focus', main }); },
    close: async main => {
      calls.push({ operation: 'close', main });
      for (let i = rows.length - 1; i >= 0; i--) if (rows[i].pid === main.pid || rows[i].ppid === main.pid) rows.splice(i, 1);
    },
  };
  const preparedLaunchers = new Map();
  const prepareLauncher = async (store, plan) => {
    calls.push({ operation: 'prepare', profileId: plan.profileId });
    const appPath = join(store.directory, 'desktop-instances', 'apps', plan.profileId, `Codex · ${plan.name}.app`);
    const executable = join(appPath, 'Contents', 'MacOS', 'Codex');
    const bootstrapExecutable = join(appPath, 'Contents', 'MacOS', 'XfxProfileLauncher');
    const helperSha256 = createHash('sha256').update('desktop-instance-test-helper').digest('hex');
    const helperExecutable = join(store.directory, 'desktop-instances', 'native', helperSha256, 'XfxProfileLauncher');
    for (const directory of [join(store.directory, 'desktop-instances'), join(store.directory, 'desktop-instances', 'apps'),
      join(store.directory, 'desktop-instances', 'apps', plan.profileId), join(appPath, 'Contents', 'MacOS'),
      join(store.directory, 'desktop-instances', 'native', helperSha256)]) await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(executable, '#!/bin/sh\nexit 99\n', { mode: 0o700 });
    await writeFile(bootstrapExecutable, '#!/bin/sh\nexit 99\n', { mode: 0o700 });
    await writeFile(helperExecutable, 'desktop-instance-test-helper', { mode: 0o700 });
    const prepared = { application: { appPath, bundleId: `com.xenoflux.profile.${plan.profileId.toLowerCase()}`, executable },
      bootstrapExecutable, helperExecutable, helperSha256 };
    preparedLaunchers.set(plan.profileId, prepared);
    return prepared;
  };
  const loadLauncher = async (_store, plan) => {
    const prepared = preparedLaunchers.get(plan.profileId);
    if (!prepared) {
      const error = new Error('Profile app is not prepared; run xfx desktop prepare PROFILE.');
      error.code = 'PROFILE_APP_PREPARE_REQUIRED';
      throw error;
    }
    return prepared;
  };
  const ramLogs = { prepareHome: async args => { calls.push({ operation: 'logs', ...args }); } };
  const options = { runtime, prepareLauncher, loadLauncher, validateApp: async () => {}, ramLogs, defaultUserHome,
    lockPath: join(root, 'desktop.lock'), launcherEnvironment: {} };
  for (const name of names) {
    const plan = await desktopInstancePlan(store, name, { runtime });
    await prepareLauncher(store, plan);
  }
  return { root, store, homes, original, rows, calls, runtime, options, aliases, ramLogs, surface: createCodexDesktopSurface(store, options) };
}
const statePath = (f, id) => join(f.store.directory, 'desktop-instances', `${id}.json`);
const lockPath = (f, name) => join(f.homes[name].root, '.run-lock');
const changedDevices = identity => identity.map(([dev, ino]) => [dev + 1, ino]);

async function priorBoot(f, opened, { legacy = false } = {}) {
  const path = statePath(f, opened.profileId), state = JSON.parse(await readFile(path));
  if (legacy) {
    delete state.plan.durableRootIdentity;
    state.plan.rootIdentity = changedDevices(state.plan.rootIdentity);
  }
  state.updatedAt = preBootUpdate;
  await writeFile(path, JSON.stringify(state));
  f.rows.splice(1);
  f.runtime.readBootTime = async () => bootTime;
  return { path, state };
}

test('prepare and reopen allow a passive browser host but preserve the reservation for its database handle', async t => {
  const f = await fixture(t), home = f.homes.A.home;
  const cache = join(home, 'plugins', 'cache', 'chrome'), executable = join(cache, 'host');
  await mkdir(cache, { recursive: true }); await writeFile(executable, 'fixture');
  const browser = row(900, executable); let databaseOpen = false;
  const guard = createDesktopInstanceRuntime({ processSnapshot: async () => [browser],
    execFile: async (_file, args) => ({ stdout: args.includes('--') ? '' :
      `p900\ncChrome\nu${process.getuid()}\nfcwd\nn${cache}\nftxt\nn${executable}\n`
      + (databaseOpen ? `f12\nn${join(home, 'state_5.sqlite')}\n` : ''), stderr: '' }) });
  f.runtime.assertResourcesIdle = guard.assertResourcesIdle;
  await prepareDesktopInstance(f.store, 'A', f.options);
  assert.equal((await f.surface.open('A')).status, 'opened');
  f.rows.splice(1); databaseOpen = true;
  const opens = f.calls.filter(call => call.operation === 'open').length;
  await assert.rejects(f.surface.open('A'), { code: 'RESOURCE_BUSY' });
  await access(lockPath(f, 'A'));
  assert.equal(f.calls.filter(call => call.operation === 'open').length, opens);
  databaseOpen = false;
  assert.equal((await f.surface.open('A')).status, 'opened');
});

test('two fixed-home desktops coexist with the original and two simultaneously running CLI profiles', async t => {
  const f = await fixture(t), originalStore = await readFile(f.store.file);
  const a = await f.surface.open('A'), b = await f.surface.open('B');
  let releaseCli; const hold = new Promise(resolve => { releaseCli = resolve; });
  let bothStarted; const ready = new Promise(resolve => { bothStarted = resolve; }); let count = 0;
  const launches = ['C', 'D'].map(name => launchHome(f.store, name, { terminalEnvironment: { PATH: f.root + ':/usr/bin:/bin' }, ramLogs: f.ramLogs, probe: async () => '0.153.4', run: async args => {
    assert.equal(args.env.CODEX_HOME, f.homes[name].home);
    assert.equal(args.env.CODEX_SQLITE_HOME, f.homes[name].home);
    await args.onSpawn(name === 'C' ? 100 : 101);
    if (++count === 2) bothStarted();
    await hold;
    return { exitCode: 0, signal: null, shutdown: { groupTerminated: true, escapedDescendantsUnverified: true } };
  } }));
  try {
    await ready;
    for (const name of ['A', 'B', 'C', 'D']) await access(lockPath(f, name));
    assert.deepEqual(f.rows.find(row => row.pid === f.original.pid), f.original);
    const listed = await f.surface.list({ observe: true });
    assert.deepEqual(listed.instances.map(instance => instance.observed.status), ['running', 'running']);
    assert.notEqual(a.home, b.home); assert.notEqual(a.desktopData, b.desktopData);
    for (const path of f.aliases) assert.equal(await readFile(join(path, 'preserved.txt'), 'utf8'), 'existing-session');
    assert.deepEqual(await readFile(f.store.file), originalStore);
    assert.equal(f.calls.filter(call => call.operation === 'close').length, 0);
  } finally { releaseCli(); await Promise.all(launches); }
});

test('reopening focuses one owned instance; unsigned profile overlap and registry removal remain locked', async t => {
  const f = await fixture(t), a = await f.surface.open('A');
  const again = await f.surface.open('A');
  assert.equal(again.status, 'focused'); assert.equal(again.main.pid, a.main.pid);
  assert.equal(f.calls.filter(call => call.operation === 'open').length, 1);
  await f.surface.focus('A');
  await assert.rejects(launchHome(f.store, 'A', { terminalEnvironment: { PATH: f.root + ':/usr/bin:/bin' },
    instanceRuntime: f.runtime, lockOptions: { lockPath: f.options.lockPath },
    ramLogs: f.ramLogs, run: async () => { throw new Error('must not launch'); } }), /Save your Codex sign-in/);
  await assert.rejects(removeProfile(f.store, 'A', f.options), /unfinished desktop instance/);
  await assert.rejects(unbindNativeHome(f.store, 'A', f.options), /unfinished desktop instance/);
});

function namedPair(f, name = 'A') {
  const cliProcess = row(99901, join(f.root, 'codex'), process.pid);
  const home = f.homes[name];
  const ready = Promise.withResolvers(), done = Promise.withResolvers();
  const logCalls = [];
  f.options.ramLogs.prepareHome = async () => { logCalls.push('prepare'); };
  f.options.ramLogs.joinHome = async () => { logCalls.push('join'); };
  f.runtime.assertResourcesIdle = async (paths, { allowedProcesses = [] } = {}) => {
    const profileApp = f.calls.findLast(call => call.operation === 'open' && call.plan.home === home.home);
    const processes = f.rows.filter(row => row.pid === cliProcess.pid && paths.includes(home.home)
      || profileApp && row.executable === profileApp.application.executable && paths.includes(home.desktopData));
    for (const holder of processes) if (!allowedProcesses.some(row => row.pid === holder.pid
      && row.startedAt === holder.startedAt && row.uid === holder.uid && row.executable === holder.executable))
      throw new Error('Unexpected resource holder.');
    return { idle: true, processes };
  };
  const cliOptions = { terminalEnvironment: { PATH: f.root + ':/usr/bin:/bin' },
    instanceRuntime: f.runtime, lockOptions: { lockPath: f.options.lockPath }, ramLogs: f.options.ramLogs,
    probe: async () => '0.166.0', probeEmbedded: async () => true };
  return { logCalls, cliProcess, cliOptions, ready: ready.promise, exit: done.resolve,
    start: () => launchHome(f.store, name, { ...cliOptions, run: async args => {
      assert.equal(args.env.CODEX_HOME, home.home);
      assert.equal(args.env.CODEX_SQLITE_HOME, home.home);
      assert.ok(args.args.includes('--no-daemon'));
      f.rows.push(cliProcess);
      await args.onSpawn(cliProcess.pid);
      ready.resolve();
      await done.promise;
      f.rows.splice(f.rows.indexOf(cliProcess), 1);
      return { exitCode: 0, shutdown: { groupTerminated: true } };
    } }).finally(() => ready.resolve()) };
}

for (const rebooted of [false, true]) test(rebooted
  ? 'recovers a shared account check after a reboot that reused the Desktop PID'
  : 'recovering a shared account check preserves the exact running Desktop and requires idle scratch', async t => {
  const f = await fixture(t);
  const opened = await f.surface.open('A');
  const journal = statePath(f, opened.profileId);
  if (rebooted) {
    await priorBoot(f, opened);
    f.rows.push({ ...row(opened.main.pid, '/fixture/unrelated'), startedAt: 'Sun Oct 11 12:00:00 2026 UTC' });
  }
  const desktopState = await readFile(journal, 'utf8');
  const { owner: desktop, plan } = JSON.parse(desktopState);
  const { root, home } = f.homes.A;
  const ownerPath = join(root, '.run-lock', 'owner.json');
  const desktopLock = JSON.parse(await readFile(ownerPath, 'utf8'));
  const cwd = await mkdtemp(join(f.root, 'xfx-codex-account-'));
  const account = { kind: 'native-account-status', runId: randomUUID(), pid: 43210,
    profileId: opened.profileId, storePath: f.store.directory, host: hostname(),
    binding: { home, root, cwd, environmentId: plan.environmentId, executable: join(f.root, 'codex'),
      roots: await nativeRootIdentity(root, home) } };
  await withProfileOperation(f.store, opened.profileId, f.options, () => acquireNativeParticipant(root, account, desktop));
  const both = [desktop, account];
  if (!rebooted) await assert.rejects(closeDesktopInstance(f.store, 'A', f.options), /Codex account check/);
  assert.equal(f.calls.some(call => call.operation === 'close'), false);

  let busy = true;
  const idle = f.runtime.assertResourcesIdle;
  f.runtime.assertResourcesIdle = async (paths, options) => {
    if (paths.includes(cwd)) {
      assert.deepEqual(paths, [cwd]);
      assert.equal(options?.allowedProcesses, undefined);
      if (busy) throw new Error('Probe is still using its scratch directory');
    } else {
      assert.ok(paths.includes(home));
      if (rebooted) assert.deepEqual(options.allowedProcesses, []);
      else assert.ok(options.allowedProcesses.some(row => row.pid === opened.main.pid));
    }
    return idle(paths, options);
  };
  const recover = () => recoverProfileRun(f.store, 'A', { apply: true, lockPath: f.options.lockPath,
    runtime: { async assertExternal() {} }, instanceRuntime: f.runtime, isAlive: () => false });
  await assert.rejects(recover(), /still using its scratch directory/);
  assert.deepEqual(await readProfileOwners(root), both);
  busy = false;
  assert.equal((await recover()).status, 'recovered');
  assert.deepEqual(JSON.parse(await readFile(ownerPath, 'utf8')), desktopLock);
  assert.equal(await readFile(journal, 'utf8'), desktopState);
  if (rebooted) {
    f.runtime.assertResourcesIdle = idle;
    assert.equal((await f.surface.recover('A')).status, 'recovered');
    await assert.rejects(access(ownerPath), { code: 'ENOENT' });
    assert.ok(f.rows.some(row => row.pid === opened.main.pid && row.executable === '/fixture/unrelated'));
  }
});

for (const first of ['CLI', 'Desktop']) for (const closeFirst of ['CLI', 'Desktop']) {
  test(`${first} first shares the same named home and closing ${closeFirst} preserves its running peer`, async t => {
    const f = await fixture(t);
    const sibling = await f.surface.open('B');
    await writeFile(join(f.homes.A.home, 'auth.json'), 'native sign-in fixture', { mode: 0o600 });
    const pair = namedPair(f);
    let cliRun;
    try {
      if (first === 'Desktop') await f.surface.open('A');
      cliRun = pair.start();
      await pair.ready;
      if (first === 'CLI') await f.surface.open('A');
      assert.deepEqual(pair.logCalls, ['prepare', 'join']);
      const owners = () => readProfileOwners(f.homes.A.root);
      assert.deepEqual(new Set((await owners()).map(owner => owner.kind)), new Set(['interactive-cli', 'desktop-instance']));
      await assert.rejects(launchHome(f.store, 'A', pair.cliOptions), /in use/);
      if (closeFirst === 'CLI') {
        pair.exit();
        assert.equal((await cliRun).status, 'exited');
        assert.deepEqual((await owners()).map(owner => owner.kind), ['desktop-instance']);
        assert.equal((await f.surface.focus('A')).status, 'focused');
      } else {
        assert.equal((await closeDesktopInstance(f.store, 'A', f.options)).status, 'closed');
        assert.deepEqual((await owners()).map(owner => owner.kind), ['interactive-cli']);
        assert.ok(f.rows.includes(pair.cliProcess));
        await assert.rejects(removeProfile(f.store, 'A', f.options), /in use|locked/);
      }
      assert.ok(f.rows.some(row => row.pid === sibling.main.pid));
      assert.ok(f.rows.some(row => row.pid === f.original.pid));
      assert.equal(await readFile(join(f.homes.A.home, 'auth.json'), 'utf8'), 'native sign-in fixture');
      assert.notEqual(sibling.home, f.homes.A.home);
    } finally {
      pair.exit();
      if (cliRun) assert.equal((await cliRun).status, 'exited');
      await closeDesktopInstance(f.store, 'A', f.options);
    }
    await assert.rejects(access(lockPath(f, 'A')), { code: 'ENOENT' });
  });
}

test('a failed read-only route join leaves the already running CLI owner untouched', async t => {
  const f = await fixture(t);
  await writeFile(join(f.homes.A.home, 'auth.json'), 'native sign-in fixture', { mode: 0o600 });
  const pair = namedPair(f), cliRun = pair.start();
  try {
    await pair.ready;
    const before = await readProfileOwners(f.homes.A.root);
    f.options.ramLogs.joinHome = async () => { throw new Error('Unresolved active log route'); };
    await assert.rejects(f.surface.open('A'), /Unresolved active log route/);
    assert.deepEqual(await readProfileOwners(f.homes.A.root), before);
    assert.equal(f.calls.some(call => call.operation === 'open'), false);
  } finally { pair.exit(); await cliRun; }
});

test('an installation without the independent runtime leaves an already running Desktop untouched', async t => {
  const f = await fixture(t);
  await writeFile(join(f.homes.A.home, 'auth.json'), 'native sign-in fixture', { mode: 0o600 });
  const pair = namedPair(f);
  await f.surface.open('A');
  const before = await readProfileOwners(f.homes.A.root);
  const result = await launchHome(f.store, 'A', { ...pair.cliOptions,
    probeEmbedded: async () => false, run: async () => assert.fail('The unsupported CLI must not launch.') });
  assert.equal(result.error, 'CLI_DESKTOP_UNSUPPORTED');
  assert.deepEqual(await readProfileOwners(f.homes.A.root), before);
  assert.deepEqual(pair.logCalls, ['prepare']);
  await closeDesktopInstance(f.store, 'A', f.options);
});

test('explicit desktop preparation refreshes a closed profile and refuses a running target without touching it', async t => {
  const f = await fixture(t);
  const profile = (await f.store.read()).profiles.find(item => item.name === 'A');
  f.calls.length = 0;
  const prepared = await prepareDesktopInstance(f.store, 'A', f.options);
  assert.equal(prepared.status, 'prepared');
  assert.equal(prepared.main, null);
  assert.equal(f.calls.filter(call => call.operation === 'prepare').length, 1);
  assert.equal(f.calls.filter(call => call.operation === 'open' || call.operation === 'focus').length, 0);
  assert.equal((await listDesktopInstances(f.store, { runtime: f.runtime })).instances.length, 0);

  const opened = await openDesktopInstance(f.store, 'A', f.options);
  const journalBefore = await readFile(statePath(f, profile.id));
  const rowsBefore = structuredClone(f.rows);
  f.calls.length = 0;
  await assert.rejects(prepareDesktopInstance(f.store, 'A', f.options), /running|open|close/i);
  assert.equal(f.calls.filter(call => call.operation === 'prepare' || call.operation === 'open' || call.operation === 'focus' || call.operation === 'close').length, 0);
  assert.deepEqual(await readFile(statePath(f, profile.id)), journalBefore);
  assert.deepEqual(f.rows, rowsBefore);
  assert.ok(f.rows.some(item => item.pid === opened.main.pid));
});

for (const code of ['PROFILE_APP_PREPARE_REQUIRED', 'PROFILE_APP_REFRESH_REQUIRED'])
test(`desktop open handles ${code} once, then reuses and focuses the running app`, async t => {
  const f = await fixture(t);
  f.calls.length = 0;
  const load = f.options.loadLauncher;
  let stale = true;
  f.options.loadLauncher = async (...args) => {
    if (stale) { stale = false; throw Object.assign(new Error(code), { code }); }
    return load(...args);
  };
  const first = await f.surface.open('A', f.options);
  assert.equal(first.status, 'opened');
  assert.equal(f.calls.filter(call => call.operation === 'prepare').length, 1);
  // A vendor update while this profile is live must not replace its bundle.
  f.options.loadLauncher = async () => { throw new Error('running open must not load or refresh the cache'); };
  f.options.prepareLauncher = async () => { throw new Error('running open must not prepare'); };
  const again = await f.surface.open('A', f.options);
  assert.equal(again.status, 'focused');
  assert.deepEqual(again.main, first.main);
  assert.equal(f.calls.filter(call => call.operation === 'open').length, 1);
  assert.equal(f.calls.filter(call => call.operation === 'close').length, 0);
});

test('automatic preparation preserves invalid caches and executing raw apps or Finder bootstraps', async t => {
  const f = await fixture(t), profile = (await f.store.read()).profiles.find(item => item.name === 'A');
  f.calls.length = 0;
  f.options.loadLauncher = async () => { throw new Error('cache integrity failed'); };
  await assert.rejects(openDesktopInstance(f.store, 'A', f.options), /cache integrity failed/);
  f.options.loadLauncher = async () => {
    throw Object.assign(new Error('stale cache'), { code: 'PROFILE_APP_REFRESH_REQUIRED' });
  };
  const plan = await desktopInstancePlan(f.store, 'A', f.options);
  const prepared = await f.options.prepareLauncher(f.store, plan);
  f.calls.length = 0;
  f.rows.push(row(500, prepared.bootstrapExecutable));
  await assert.rejects(openDesktopInstance(f.store, 'A', f.options), /still executing/);
  f.rows.pop();
  await assert.rejects(openDesktopInstance(f.store, 'A', { ...f.options,
    launcherEnvironment: { XFX_DESKTOP_LAUNCHER_PID: '500', XFX_DESKTOP_LAUNCHER_EXECUTABLE: prepared.bootstrapExecutable } }), /from a terminal/);
  assert.equal(f.calls.filter(call => call.operation === 'prepare' || call.operation === 'open').length, 0);
  assert.equal(JSON.parse(await readFile(statePath(f, profile.id))).phase, 'closed');
});

test('open reconciles stopped opening and running journals without manual recovery', async t => {
  const f = await fixture(t);
  for (const phase of ['opening', 'running']) {
    const first = await f.surface.open('A', f.options);
    f.rows.splice(1);
    const path = statePath(f, first.profileId), state = JSON.parse(await readFile(path));
    state.phase = phase;
    if (phase === 'opening') {
      state.main = null; state.processes = [];
      delete state.plan.rootIdentity;
      delete state.plan.durableRootIdentity;
    }
    await writeFile(path, JSON.stringify(state), { mode: 0o600 });
    // A stopped, validated journal may also survive a crash after lock release.
    await rm(lockPath(f, 'A'), { recursive: true });
    const again = await f.surface.open('A', f.options);
    assert.equal(again.status, 'opened');
    assert.notEqual(again.main.pid, first.main.pid);
  }
  assert.equal(f.calls.filter(call => call.operation === 'prepare').length, 4, 'initial fixture caches only');
  assert.equal(f.calls.filter(call => call.operation === 'close').length, 0);
  assert.deepEqual(f.rows.find(row => row.pid === f.original.pid), f.original);
});

test('open recovers a stopped pre-boot Desktop journal after its device numbers change', async t => {
  const f = await fixture(t);
  const first = await f.surface.open('A');
  const registry = await readFile(f.store.file);
  const { path, state } = await priorBoot(f, first, { legacy: true });
  const updated = { ...app, version: 'updated', build: '2', asarSha256: 'b'.repeat(64) };
  f.runtime.inspectApp = async () => updated;

  const reopened = await f.surface.open('A');

  const current = JSON.parse(await readFile(path));
  assert.equal(reopened.status, 'opened');
  assert.equal(reopened.home, first.home);
  assert.notEqual(current.runId, state.runId);
  assert.deepEqual(current.plan.app, updated);
  assert.deepEqual(await readProfileOwners(f.homes.A.root), [current.owner]);
  assert.deepEqual(await readFile(f.store.file), registry);
  assert.equal(f.calls.filter(call => ['focus', 'close'].includes(call.operation)).length, 0);
});

test('durable roots match across device changes and reject unknown volumes or replaced directories', async t => {
  const f = await fixture(t), opened = await f.surface.open('A');
  const path = statePath(f, opened.profileId), state = JSON.parse(await readFile(path));
  const roots = state.plan.durableRootIdentity;
  state.plan.rootIdentity = changedDevices(state.plan.rootIdentity);
  state.plan.durableRootIdentity = roots.map(({ volumeUuid, inode }) => ({ inode, futureMetadata: true, volumeUuid }));
  await writeFile(path, JSON.stringify(state));
  assert.equal((await f.surface.open('A')).status, 'focused');

  f.runtime.readVolumeUuids = async () => [volumeUuid, '00000000-0000-4000-8000-000000000002'];
  f.rows.splice(1);
  await assert.rejects(f.surface.open('A'), /profile binding changed/);
  await assert.rejects(f.surface.recover('A'), /profile binding changed/);

  state.plan.durableRootIdentity = null;
  await writeFile(path, JSON.stringify(state));
  await assert.rejects(f.surface.open('A'), /invalid desktop instance record/i);

  state.plan.durableRootIdentity = roots;
  await writeFile(path, JSON.stringify(state));
  f.runtime.readVolumeUuids = async () => [volumeUuid, volumeUuid];
  const home = f.homes.A.home;
  await rename(home, `${home}-old`);
  await mkdir(home, { mode: 0o700 });
  await writeFile(join(home, 'config.toml'), await readFile(join(`${home}-old`, 'config.toml')), { mode: 0o600 });
  await assert.rejects(f.surface.recover('A'), /profile binding changed/);
  await rm(home, { recursive: true });
  await symlink(`${home}-old`, home);
  await assert.rejects(f.surface.recover('A'), /invalid|private directory/i);
  assert.deepEqual(await readProfileOwners(f.homes.A.root), [state.owner]);
  assert.deepEqual(f.calls.filter(call => ['open', 'focus', 'close'].includes(call.operation)).map(call => call.operation), ['open', 'focus']);
});

test('prior-boot listing retires a signed shortcut with an obsolete helper and a recycled PID', async t => {
  const f = await fixture(t), loadLauncher = f.options.loadLauncher;
  f.options.loadLauncher = async (...args) => {
    const launcher = await loadLauncher(...args);
    return { ...launcher, signedShortcut: true, application: { ...launcher.application, executable: launcher.bootstrapExecutable } };
  };
  f.runtime.open = async () => {
    const main = row(90);
    f.rows.push(main);
    return { main, processes: [main] };
  };
  const opened = await f.surface.open('A', f.options);
  const path = statePath(f, opened.profileId), state = JSON.parse(await readFile(path));
  state.updatedAt = preBootUpdate;
  await writeFile(path, JSON.stringify(state));
  const reused = { ...row(opened.main.pid, '/fixture/unrelated'), startedAt: 'Sun Oct 11 12:00:00 2026 UTC' };
  f.rows.splice(1, 1, reused);
  f.runtime.readBootTime = async () => Date.parse('2026-10-01T12:00:00Z');
  await assert.rejects(f.surface.recover('A'), /ownership is uncertain/);
  await access(lockPath(f, 'A'));

  f.runtime.readBootTime = async () => bootTime;
  await rm(state.launcherPaths.helperExecutable);
  assert.equal((await f.surface.list()).instances[0].status, 'running');
  await access(lockPath(f, 'A'));
  assert.deepEqual((await f.surface.list({ observe: true })).instances, []);
  assert.equal(JSON.parse(await readFile(path)).phase, 'closed');
  await assert.rejects(access(lockPath(f, 'A')), { code: 'ENOENT' });
  assert.deepEqual(f.rows, [f.original, reused]);
  assert.equal(f.calls.filter(call => ['focus', 'close'].includes(call.operation)).length, 0);
});

test('legacy device drift refuses unproven boot, changed inodes and active or unverified ownership', async t => {
  const f = await fixture(t), opened = await f.surface.open('A');
  const path = statePath(f, opened.profileId), state = JSON.parse(await readFile(path));
  delete state.plan.durableRootIdentity;
  state.plan.rootIdentity = changedDevices(state.plan.rootIdentity);
  state.updatedAt = preBootUpdate;
  await writeFile(path, JSON.stringify(state));
  const originalJournal = await readFile(path);
  const ownedRows = f.rows.slice(1);
  const oldOwnerPath = join(lockPath(f, 'A'), 'owner.json');

  f.runtime.readBootTime = async () => bootTime;
  await assert.rejects(f.surface.recover('A'), /ownership is uncertain/);
  f.rows.splice(1, 1);
  assert.equal(f.rows[1], ownedRows[1]);
  await assert.rejects(f.surface.recover('A'), /ownership is uncertain/);
  f.rows.splice(1);
  f.runtime.readBootTime = async () => null;
  await assert.rejects(f.surface.recover('A'), /profile binding changed/);
  f.runtime.readBootTime = async () => bootTime;

  const changed = structuredClone(state);
  changed.plan.rootIdentity[1][1]++;
  await writeFile(path, JSON.stringify(changed));
  await assert.rejects(f.surface.recover('A'), /profile binding changed/);
  await writeFile(path, originalJournal);

  await writeFile(oldOwnerPath, JSON.stringify({ ...state.owner, runId: randomUUID() }));
  await assert.rejects(f.surface.recover('A'), /reservation belongs to another operation/);
  await writeFile(oldOwnerPath, JSON.stringify(state.owner));

  const idle = f.runtime.assertResourcesIdle;
  f.runtime.assertResourcesIdle = async () => { throw new Error('database holder remains'); };
  await assert.rejects(f.surface.recover('A'), /database holder remains/);
  f.runtime.assertResourcesIdle = async () => {
    await writeFile(oldOwnerPath, JSON.stringify({ ...state.owner, runId: randomUUID() }));
  };
  await assert.rejects(f.surface.recover('A'), /reservation changed/);
  assert.deepEqual(await readFile(path), originalJournal);
  assert.equal(f.calls.filter(call => ['focus', 'close'].includes(call.operation)).length, 0);

  f.runtime.assertResourcesIdle = idle;
  await writeFile(oldOwnerPath, JSON.stringify(state.owner));
  await releaseProfileParticipant(f.homes.A.root, state.owner);
  assert.equal((await f.surface.recover('A')).status, 'recovered');
  assert.equal(JSON.parse(await readFile(path)).phase, 'closed');
  await assert.rejects(access(lockPath(f, 'A')), { code: 'ENOENT' });
  assert.equal((await f.surface.recover('A')).status, 'recovered');
});

test('retirement preserves the old claim when a managed app appears during the holder scan', async t => {
  const f = await fixture(t), opened = await f.surface.open('A');
  const { path, state } = await priorBoot(f, opened, { legacy: true });
  const originalJournal = await readFile(path);
  const control = join(`${f.options.lockPath}.instances`, `${state.runId}.json`);
  const receipt = join(f.store.directory, 'desktop-instances', `${state.profileId}.${state.runId}.launch`);
  f.runtime.assertResourcesIdle = async () => {
    f.rows.push({ ...row(99, state.main.executable), startedAt: 'Sun Oct 11 12:00:00 2026 UTC' });
  };

  await assert.rejects(f.surface.recover('A'), /process ownership is uncertain/);

  assert.deepEqual(await readFile(path), originalJournal);
  assert.deepEqual(await readProfileOwners(f.homes.A.root), [state.owner]);
  await access(control);
  await access(receipt);
  assert.deepEqual(f.calls.filter(call => ['open', 'focus', 'close'].includes(call.operation)).map(call => call.operation), ['open']);
});

test('legacy device drift requires real calendar timestamps for the journal and tracked processes', async t => {
  const f = await fixture(t), opened = await f.surface.open('A');
  const { path, state } = await priorBoot(f, opened, { legacy: true });
  const check = async invalid => {
    await writeFile(path, JSON.stringify(invalid));
    await assert.rejects(f.surface.recover('A'), /profile binding changed/);
    assert.deepEqual(JSON.parse(await readFile(path)), invalid);
    assert.deepEqual(await readProfileOwners(f.homes.A.root), [state.owner]);
  };
  for (const updatedAt of ['1', '2026-02-30T12:01:00Z', '2026-10-09T24:00:00Z']) await check({ ...state, updatedAt });
  for (const startedAt of ['1', 'Mon Feb 30 12:00:00 2026 UTC']) {
    const invalid = structuredClone(state);
    invalid.processes.at(-1).startedAt = startedAt;
    await check(invalid);
  }
  const valid = structuredClone(state);
  valid.updatedAt = '2026-10-09T15:01:00.123+03:00';
  valid.processes.at(-1).startedAt = '2026-10-09T12:00:00.12Z';
  await writeFile(path, JSON.stringify(valid));
  assert.equal((await f.surface.recover('A')).status, 'recovered');
});

test('prior-boot reopen exempts only the verified Finder bootstrap for this open', async t => {
  const f = await fixture(t), loadLauncher = f.options.loadLauncher;
  f.options.loadLauncher = async (...args) => {
    const launcher = await loadLauncher(...args);
    return { ...launcher, signedShortcut: true, application: { ...launcher.application, executable: launcher.bootstrapExecutable } };
  };
  let nextPid = 30000;
  f.runtime.open = async () => {
    const main = row(nextPid++);
    f.rows.push(main);
    return { main, processes: [main] };
  };
  const opened = await f.surface.open('A', f.options);
  const { path, state } = await priorBoot(f, opened);
  const bootstrap = { ...row(process.ppid, state.launcherPaths.bootstrapExecutable), startedAt: 'Sun Oct 11 12:00:00 2026 UTC' };
  const other = { ...bootstrap, pid: nextPid + 1 };
  const handshakes = [];
  const options = { ...f.options, launcherEnvironment: { XFX_DESKTOP_LAUNCHER_PID: String(bootstrap.pid),
    XFX_DESKTOP_LAUNCHER_EXECUTABLE: bootstrap.executable }, onBootstrapReady: async message => handshakes.push(message) };
  f.rows.push(bootstrap, other);
  await assert.rejects(f.surface.open('A', options), /process ownership is uncertain/);
  f.rows.pop();
  await assert.rejects(f.surface.recover('A'), /process ownership is uncertain/);
  assert.deepEqual(JSON.parse(await readFile(path)), state);
  assert.deepEqual(await readProfileOwners(f.homes.A.root), [state.owner]);
  assert.deepEqual(handshakes, []);

  const reopened = await f.surface.open('A', options);

  assert.equal(reopened.status, 'opened');
  assert.notEqual(reopened.main.pid, bootstrap.pid);
  assert.deepEqual(handshakes, [{ kind: 'xfx-profile-bootstrap', status: 'opened', profileId: opened.profileId, pid: bootstrap.pid }]);
});

test('a vendor change before dispatch releases the attempt and a fresh open preserves stock Codex', async t => {
  const f = await fixture(t);
  const previous = { ...app, version: 'old', build: '1', asarSha256: 'a'.repeat(64) };
  const updated = { ...app, version: 'new', build: '2', asarSha256: 'b'.repeat(64) };
  const loadLauncher = f.options.loadLauncher;
  f.options.loadLauncher = async (...args) => {
    const launcher = await loadLauncher(...args);
    return { ...launcher, signedShortcut: true, application: { ...launcher.application, executable: launcher.bootstrapExecutable } };
  };
  let current = previous, dispatched = 0;
  f.runtime.inspectApp = async () => current;
  const runtime = createDesktopInstanceRuntime({ inspectApp: async () => current, processSnapshot: f.runtime.snapshot,
    execFile: async (_file, args) => {
      dispatched++;
      assert.deepEqual(args.slice(0, 2), ['--open-signed-app', updated.appPath]);
      const main = { ...row(501), startedAt: '2026-10-09T12:00:00Z' };
      f.rows.push(main);
      return { stdout: JSON.stringify({ pid: main.pid, executable: main.executable, startSeconds: Date.parse(main.startedAt) / 1000 }) };
    } });
  f.runtime.open = (...args) => {
    current = updated;
    return runtime.open(...args);
  };
  const id = (await f.store.read()).profiles.find(profile => profile.name === 'A').id;
  await assert.rejects(f.surface.open('A', f.options), error => error.cause?.code === 'APP_IDENTITY_CHANGED' && !error.reservationPreserved);
  const rejected = JSON.parse(await readFile(statePath(f, id)));
  assert.equal(rejected.phase, 'closed');
  assert.equal(dispatched, 0);
  await assert.rejects(access(lockPath(f, 'A')), { code: 'ENOENT' });
  await assertNoConcurrentDesktops(f.options);

  const stock = row(500);
  f.rows.push(stock);
  assert.equal((await f.surface.open('A', f.options)).main.pid, 501);
  assert.deepEqual(f.rows.slice(0, 2), [f.original, stock]);
  assert.deepEqual(JSON.parse(await readFile(statePath(f, id))).plan.app, updated);
  assert.equal(dispatched, 1);
});

test('an updated vendor is selected after safely recovering an old unverified signed launch', async t => {
  const f = await fixture(t);
  const previous = { ...app, version: 'old', build: '1', asarSha256: 'a'.repeat(64) };
  const updated = { ...app, version: 'new', build: '2', asarSha256: 'b'.repeat(64) };
  f.runtime.inspectApp = async () => previous;
  const prepare = f.options.prepareLauncher;
  f.options.prepareLauncher = async (...args) => {
    const shortcut = await prepare(...args);
    shortcut.signedShortcut = true;
    shortcut.application.executable = shortcut.bootstrapExecutable;
    return shortcut;
  };
  await prepareDesktopInstance(f.store, 'A', f.options);
  const registry = await readFile(f.store.file);
  f.runtime.open = async () => { throw Object.assign(new Error('fixture launch verification failed'), { code: 'APP_IDENTITY_CHANGED' }); };
  await assert.rejects(openDesktopInstance(f.store, 'A', f.options), /reservation preserved/);
  const id = (await f.store.read()).profiles.find(profile => profile.name === 'A').id;
  const failed = JSON.parse(await readFile(statePath(f, id)));
  assert.equal(failed.phase, 'opening'); assert.equal(failed.main, null);

  f.runtime.inspectApp = async () => updated;
  f.rows.splice(0, f.rows.length, { ...row(70), startedAt: 'Sun Nov 15 12:00:00 2026 UTC' });
  for (const action of [openDesktopInstance, recoverDesktopInstance]) {
    await assert.rejects(action(f.store, 'A', f.options), error => /PID 70/.test(error.message)
      && /Close these Codex instances normally/.test(error.message) && /current vendor installation/.test(error.message));
    await access(lockPath(f, 'A'));
    assert.equal(JSON.parse(await readFile(statePath(f, id))).runId, failed.runId);
  }
  f.rows.length = 0;
  const idle = f.runtime.assertResourcesIdle;
  f.runtime.assertResourcesIdle = async () => { throw new Error('resource scan incomplete'); };
  await assert.rejects(recoverDesktopInstance(f.store, 'A', f.options), /resource scan incomplete/);
  await access(lockPath(f, 'A'));
  f.runtime.assertResourcesIdle = idle;
  assert.equal((await recoverDesktopInstance(f.store, 'A', f.options)).status, 'recovered');
  f.runtime.open = async plan => {
    assert.deepEqual(plan.app, updated);
    assert.equal(plan.home, failed.plan.home);
    const main = row(80, plan.app.executable);
    f.rows.push(main);
    return { main, processes: [main] };
  };
  assert.equal((await openDesktopInstance(f.store, 'A', f.options)).status, 'opened');
  assert.deepEqual(JSON.parse(await readFile(statePath(f, id))).plan.app, updated);
  assert.deepEqual(await readFile(f.store.file), registry);
  assert.equal(f.calls.filter(call => call.operation === 'close' || call.operation === 'focus').length, 0);
});

test('normal Desktop quit reconciliation releases only its stopped instance reservation and control', async t => {
  const f = await fixture(t), a = await openDesktopInstance(f.store, 'A', f.options), b = await openDesktopInstance(f.store, 'B', f.options);
  const aProcesses = JSON.parse(await readFile(statePath(f, a.profileId))).processes;
  const bRunId = JSON.parse(await readFile(statePath(f, b.profileId))).runId;
  f.rows.splice(0, f.rows.length, ...f.rows.filter(item => !aProcesses.some(process => process.pid === item.pid)));

  await reconcileDesktopInstance(f.store, a.profileId, f.options);

  assert.equal(JSON.parse(await readFile(statePath(f, a.profileId))).phase, 'closed');
  await assert.rejects(access(lockPath(f, 'A')), { code: 'ENOENT' });
  await assert.rejects(access(join(`${f.options.lockPath}.instances`, `${JSON.parse(await readFile(statePath(f, a.profileId))).runId}.json`)), { code: 'ENOENT' });
  await access(lockPath(f, 'B'));
  await access(join(`${f.options.lockPath}.instances`, `${bRunId}.json`));
  assert.ok(f.rows.some(item => item.pid === b.main.pid));
  assert.equal(f.calls.filter(call => call.operation === 'close').length, 0);
});

test('normal Desktop quit reconciliation preserves a shared review reservation and allows its live process', async t => {
  const f = await fixture(t), a = await openDesktopInstance(f.store, 'A', f.options), b = await openDesktopInstance(f.store, 'B', f.options);
  const aRunId = JSON.parse(await readFile(statePath(f, a.profileId))).runId;
  const desktopOwner = JSON.parse(await readFile(join(lockPath(f, 'A'), 'owner.json')));
  const bRunId = JSON.parse(await readFile(statePath(f, b.profileId))).runId;
  const runId = randomUUID(), reviewOwner = { kind: 'review-task', runId, home: f.homes.A.home, storePath: f.store.directory,
    profileId: a.profileId, host: hostname(), pid: process.pid };
  const reviewProcess = row(700, '/fixture/review-native-process');
  f.rows.push(reviewProcess);
  await acquireProfileParticipant(f.homes.A.root, reviewOwner, desktopOwner);
  const taskRoot = join(f.store.directory, 'review-tasks', runId);
  await mkdir(taskRoot, { recursive: true, mode: 0o700 });
  await writeFile(join(taskRoot, 'task.json'), JSON.stringify({ kind: 'xfx-review-task', id: runId,
    reservation: { owner: reviewOwner }, profile: { reservationRoot: f.homes.A.root },
    process: { nativeIdentity: reviewProcess } }), { mode: 0o600 });
  const aProcesses = JSON.parse(await readFile(statePath(f, a.profileId))).processes;
  f.rows.splice(0, f.rows.length, ...f.rows.filter(item => !aProcesses.some(process => process.pid === item.pid)));
  f.calls.length = 0;

  await reconcileDesktopInstance(f.store, a.profileId, f.options);

  assert.deepEqual(JSON.parse(await readFile(join(lockPath(f, 'A'), 'owner.json'))), reviewOwner);
  await assert.rejects(access(join(`${f.options.lockPath}.instances`, `${aRunId}.json`)), { code: 'ENOENT' });
  await access(lockPath(f, 'B'));
  await access(join(`${f.options.lockPath}.instances`, `${bRunId}.json`));
  const idle = f.calls.findLast(call => call.operation === 'idle');
  assert.deepEqual(idle.allowedProcesses, [reviewProcess]);
  assert.ok(f.rows.some(item => item.pid === reviewProcess.pid));
  assert.ok(f.rows.some(item => item.pid === b.main.pid));
});

for (const legacy of [false, true]) test(`quit reconciliation resumes after Desktop released its shared claim (${legacy ? 'prior boot with device drift' : 'same boot'})`, async t => {
  const f = await fixture(t), a = await openDesktopInstance(f.store, 'A', f.options);
  const path = statePath(f, a.profileId);
  const state = legacy ? (await priorBoot(f, a, { legacy: true })).state : JSON.parse(await readFile(path));
  f.rows.splice(1);
  const desktopOwner = state.owner;
  const runId = randomUUID(), reviewOwner = { kind: 'review-task', runId, home: f.homes.A.home, storePath: f.store.directory,
    profileId: a.profileId, host: hostname(), pid: process.pid };
  await acquireProfileParticipant(f.homes.A.root, reviewOwner, desktopOwner);
  const taskRoot = join(f.store.directory, 'review-tasks', runId);
  await mkdir(taskRoot, { recursive: true, mode: 0o700 });
  const taskPath = join(taskRoot, 'task.json');
  const task = { kind: 'xfx-review-task', id: runId, reservation: { owner: reviewOwner },
    profile: { reservationRoot: f.homes.A.root }, process: null };
  await writeFile(taskPath, JSON.stringify(task), { mode: 0o600 });
  await releaseProfileParticipant(f.homes.A.root, desktopOwner);
  await writeFile(taskPath, JSON.stringify({ ...task, profile: { reservationRoot: f.homes.B.root } }));
  await assert.rejects(reconcileDesktopInstance(f.store, a.profileId, f.options), /Review participant record changed/);
  assert.deepEqual(JSON.parse(await readFile(path)), state);
  assert.deepEqual(await readProfileOwners(f.homes.A.root), [reviewOwner]);
  await writeFile(taskPath, JSON.stringify(task));

  await reconcileDesktopInstance(f.store, a.profileId, f.options);

  assert.equal(JSON.parse(await readFile(path)).phase, 'closed');
  assert.deepEqual(JSON.parse(await readFile(join(lockPath(f, 'A'), 'owner.json'))), reviewOwner);
  await assert.rejects(access(join(`${f.options.lockPath}.instances`, `${state.runId}.json`)), { code: 'ENOENT' });
});

test('a child first observed during quit keeps the reservation after an interrupted close', async t => {
  const f = await fixture(t), opened = await openDesktopInstance(f.store, 'A', f.options);
  const child = row(91, '/usr/bin/tar', opened.main.pid);
  const stop = f.runtime.close;
  f.runtime.close = async (main, { onTrackedProcesses }) => {
    await onTrackedProcesses([...f.rows.filter(entry => entry.pid === main.pid || entry.ppid === main.pid), child]);
    await stop(main);
    f.rows.push({ ...child, ppid: 1 });
    throw Object.assign(new Error('Close timed out'), { code: 'DESKTOP_CLOSE_TIMEOUT' });
  };

  await assert.rejects(closeDesktopInstance(f.store, 'A', f.options), { code: 'DESKTOP_CLOSE_TIMEOUT' });
  await assert.rejects(recoverDesktopInstance(f.store, 'A', f.options), /still runs/);
  await access(lockPath(f, 'A'));
  assert.ok(JSON.parse(await readFile(statePath(f, opened.profileId))).processes.some(entry => entry.pid === child.pid));

  f.rows.splice(f.rows.findIndex(entry => entry.pid === child.pid), 1);
  await recoverDesktopInstance(f.store, 'A', f.options);
  await assert.rejects(access(lockPath(f, 'A')), { code: 'ENOENT' });
});

test('normal Desktop quit reconciliation refuses a reused helper identity and preserves ownership', async t => {
  const f = await fixture(t), a = await openDesktopInstance(f.store, 'A', f.options);
  const state = JSON.parse(await readFile(statePath(f, a.profileId)));
  const helper = state.processes.find(item => item.pid !== state.main.pid);
  f.rows.splice(0, f.rows.length, ...f.rows.filter(item => item.pid !== state.main.pid));
  f.rows.find(item => item.pid === helper.pid).startedAt = 'Sat Oct 10 12:00:00 2026';
  f.calls.length = 0;

  await assert.rejects(reconcileDesktopInstance(f.store, a.profileId, f.options), /ownership is uncertain|still runs/i);

  assert.deepEqual(JSON.parse(await readFile(join(lockPath(f, 'A'), 'owner.json'))), state.owner);
  await access(join(`${f.options.lockPath}.instances`, `${state.runId}.json`));
  assert.equal(f.calls.filter(call => call.operation === 'idle').length, 0);
  assert.equal(JSON.parse(await readFile(statePath(f, a.profileId))).phase, 'running');
});

test('open releases only a dead operation guard belonging to this store and profile', async t => {
  const f = await fixture(t), profile = (await f.store.read()).profiles.find(item => item.name === 'A');
  const guard = `${f.options.lockPath}.operation`;
  const owner = { kind: 'desktop-instance-operation', host: hostname(), pid: 900,
    runId: randomUUID(), storePath: f.store.directory, profileId: profile.id, journalPath: statePath(f, profile.id) };
  const writeOwner = async value => {
    await mkdir(guard, { mode: 0o700 });
    await writeFile(join(guard, 'owner.json'), JSON.stringify(value), { mode: 0o600 });
  };
  await writeOwner(owner);
  await assert.rejects(openDesktopInstance(f.store, 'A', { ...f.options, isAlive: () => true }), /Another desktop operation/);
  assert.deepEqual(JSON.parse(await readFile(join(guard, 'owner.json'))), owner);
  await rm(guard, { recursive: true });
  const foreign = { ...owner, profileId: randomUUID() };
  await writeOwner(foreign);
  await assert.rejects(openDesktopInstance(f.store, 'A', { ...f.options, isAlive: () => false }), /Another desktop operation/);
  assert.deepEqual(JSON.parse(await readFile(join(guard, 'owner.json'))), foreign);
  await rm(guard, { recursive: true });
  await writeOwner(owner);
  assert.equal((await openDesktopInstance(f.store, 'A', { ...f.options, isAlive: () => false })).status, 'opened');
  await assert.rejects(access(guard), { code: 'ENOENT' });
});

test('profile operation wait serializes unrelated profile operations under the shared guard', async t => {
  const f = await fixture(t);
  let releaseFirst, firstEntered;
  const firstGate = new Promise(resolve => { releaseFirst = resolve; });
  const firstReady = new Promise(resolve => { firstEntered = resolve; });
  const order = [];
  const first = withProfileOperation(f.store, (await f.store.read()).profiles.find(profile => profile.name === 'A').id,
    f.options, async () => { order.push('A:start'); firstEntered(); await firstGate; order.push('A:end'); });
  await firstReady;
  let secondEntered = false;
  const secondProfileId = (await f.store.read()).profiles.find(profile => profile.name === 'B').id;
  const second = withProfileOperation(f.store, secondProfileId, { ...f.options, waitMs: 1000 }, async () => {
    secondEntered = true; order.push('B:start');
  });
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(secondEntered, false);
  releaseFirst();
  await Promise.all([first, second]);
  assert.deepEqual(order, ['A:start', 'A:end', 'B:start']);
});

test('desktop preparation respects CLI reservations and unfinished journals without replacing either', async t => {
  const f = await fixture(t);
  const profile = (await f.store.read()).profiles.find(item => item.name === 'A');
  const journal = statePath(f, profile.id);
  const reservation = lockPath(f, 'A');
  const foreignOwner = { kind: 'cli-profile', runId: 'held-by-cli' };
  await mkdir(reservation, { mode: 0o700 });
  await writeFile(join(reservation, 'owner.json'), JSON.stringify(foreignOwner), { mode: 0o600 });
  f.calls.length = 0;
  await assert.rejects(prepareDesktopInstance(f.store, 'A', f.options), /in use|unfinished/i);
  assert.deepEqual(JSON.parse(await readFile(join(reservation, 'owner.json'))), foreignOwner);
  assert.equal(f.calls.filter(call => call.operation === 'prepare').length, 0);
  await rm(reservation, { recursive: true });

  const opened = await openDesktopInstance(f.store, 'A', f.options);
  const journalBefore = await readFile(journal);
  await rm(reservation, { recursive: true });
  f.calls.length = 0;
  await assert.rejects(prepareDesktopInstance(f.store, 'A', f.options), /running or unfinished/i);
  assert.deepEqual(await readFile(journal), journalBefore);
  assert.equal(f.calls.filter(call => call.operation === 'prepare').length, 0);
  assert.ok(f.rows.some(item => item.pid === opened.main.pid));
});

test('profile deletion and unbinding preserve an interrupted instance even without its run lock', async t => {
  const f = await fixture(t), opened = await openDesktopInstance(f.store, 'A', f.options);
  await rm(lockPath(f, 'A'), { recursive: true });
  const registry = await readFile(f.store.file), journal = await readFile(statePath(f, opened.profileId));
  await assert.rejects(removeProfile(f.store, 'A', f.options), /unfinished desktop instance/);
  await assert.rejects(unbindNativeHome(f.store, 'A', f.options), /unfinished desktop instance/);
  assert.deepEqual(await readFile(f.store.file), registry);
  assert.deepEqual(await readFile(statePath(f, opened.profileId)), journal);
  await f.runtime.close(opened.main);
  await recoverDesktopInstance(f.store, 'A', f.options);
  // Simulate interruption after saving closed state but before marker cleanup.
  const closed = JSON.parse(await readFile(statePath(f, opened.profileId)));
  await writeFile(join(f.options.lockPath + '.instances', closed.runId + '.json'), JSON.stringify(closed.owner), { mode: 0o600 });
  await removeProfile(f.store, 'A', f.options);
  await assertNoConcurrentDesktops({ lockPath: f.options.lockPath });
  assert.deepEqual((await listDesktopInstances(f.store)).instances, []);
});

test('a stopped prototype closing record recovers only its own reservation before a fresh app opens', async t => {
  const f = await fixture(t), opened = await openDesktopInstance(f.store, 'A', f.options);
  const journalPath = statePath(f, opened.profileId), state = JSON.parse(await readFile(journalPath));
  const legacyApp = join(f.store.directory, 'desktop-instances', 'apps', `${opened.profileId}.app`);
  const legacyMain = { ...opened.main, executable: state.plan.app.executable };
  const legacyLauncher = join(legacyApp, 'Contents', 'MacOS', 'XfxProfileLauncher');
  const legacyLauncherProcess = row(30, legacyLauncher);
  state.phase = 'running';
  state.launcherPaths = { launcherApp: legacyApp, launcherExecutable: legacyLauncher,
    helperExecutable: state.launcherPaths.helperExecutable, helperSha256: state.launcherPaths.helperSha256 };
  state.launcher = legacyLauncherProcess;
  state.main = legacyMain;
  state.processes = state.processes.map(process => process.pid === legacyMain.pid
    ? legacyMain : process);
  await writeFile(journalPath, JSON.stringify(state), { mode: 0o600 });
  const receiptPath = join(f.store.directory, 'desktop-instances', `${state.profileId}.${state.runId}.launch`);
  await writeFile(receiptPath, JSON.stringify({ schemaVersion: 1, kind: 'desktop-instance-launch',
    runId: state.runId, profileId: state.profileId, home: state.plan.home, desktopData: state.plan.desktopData,
    userHome: state.plan.userHome, temporary: state.plan.temporary,
    app: { appPath: state.plan.app.appPath, bundleId: state.plan.app.bundleId, executable: state.plan.app.executable },
    main: legacyMain }), { mode: 0o600 });
  const opensBefore = f.calls.filter(call => call.operation === 'open').length;

  await assert.rejects(openDesktopInstance(f.store, 'A', f.options), /Close or recover the previous desktop test/);
  assert.equal(f.calls.filter(call => call.operation === 'open').length, opensBefore);
  await access(lockPath(f, 'A'));

  state.phase = 'closing';
  state.launcher = null;
  await writeFile(journalPath, JSON.stringify(state), { mode: 0o600 });
  await f.runtime.close(legacyMain);
  const recovered = await recoverDesktopInstance(f.store, 'A', f.options);
  assert.equal(recovered.status, 'recovered');
  await assert.rejects(access(lockPath(f, 'A')), { code: 'ENOENT' });
  await assert.rejects(access(receiptPath), { code: 'ENOENT' });
  await assertNoConcurrentDesktops({ lockPath: f.options.lockPath });

  const fresh = await openDesktopInstance(f.store, 'A', f.options);
  assert.equal(fresh.status, 'opened');
  assert.equal(fresh.application.appPath, join(f.store.directory, 'desktop-instances', 'apps', fresh.profileId,
    `Codex · ${fresh.name}.app`));
  assert.equal(f.calls.filter(call => call.operation === 'open').length, opensBefore + 1);
});

test('an unreadable desktop journal prevents deleting or unbinding its profile', async t => {
  const f = await fixture(t), opened = await openDesktopInstance(f.store, 'A', f.options);
  await rm(lockPath(f, 'A'), { recursive: true });
  await writeFile(statePath(f, opened.profileId), '{interrupted', { mode: 0o600 });
  const registry = await readFile(f.store.file);
  await assert.rejects(removeProfile(f.store, 'A', f.options));
  await assert.rejects(unbindNativeHome(f.store, 'A', f.options));
  assert.deepEqual(await readFile(f.store.file), registry);
});

test('closing and recovering one desktop preserves its sibling and the long-running original', async t => {
  const f = await fixture(t), a = await openDesktopInstance(f.store, 'A', f.options), b = await openDesktopInstance(f.store, 'B', f.options);
  await closeDesktopInstance(f.store, 'A', f.options);
  await assert.rejects(access(lockPath(f, 'A')), { code: 'ENOENT' });
  await access(lockPath(f, 'B'));
  assert.ok(f.rows.some(row => row.pid === b.main.pid)); assert.ok(f.rows.some(row => row.pid === f.original.pid));
  assert.deepEqual(f.calls.filter(call => call.operation === 'close').map(call => call.main.pid), [a.main.pid]);
  await assert.rejects(recoverDesktopInstance(f.store, 'B', f.options), /still runs/);
  await f.runtime.close(b.main);
  await recoverDesktopInstance(f.store, 'B', f.options);
  await assert.rejects(access(lockPath(f, 'B')), { code: 'ENOENT' });
});

test('maintenance quit and client preparation cannot target the sole remaining concurrent desktop', async t => {
  const f = await fixture(t);
  await openDesktopInstance(f.store, 'A', f.options);
  f.rows.splice(f.rows.findIndex(row => row.pid === f.original.pid), 1);
  let nativeCalls = 0;
  const maintenance = createDesktopRuntime({ concurrentLockPath: f.options.lockPath,
    processSnapshot: async () => structuredClone(f.rows),
    execFile: async () => { nativeCalls++; throw new Error('native control forbidden'); } });
  await assert.rejects(maintenance.stop(), /Concurrent desktop instances are reserved/);
  await assert.rejects(maintenance.prepareClients({ includeDesktop: true }), /Concurrent desktop instances are reserved/);
  assert.equal(nativeCalls, 0);
  await closeDesktopInstance(f.store, 'A', f.options);
  await assertNoConcurrentDesktops({ lockPath: f.options.lockPath });
});

for (const operation of ['installation', 'log cleanup']) test(`${operation} excludes a concurrent launch throughout client preparation`, async t => {
  const f = await fixture(t);
  let prepared = false;
  const runtime = { assertExternal: async () => {}, assertIdle: async () => {},
    prepareClients: async () => {
      await assert.rejects(openDesktopInstance(f.store, 'A', f.options), /Another desktop operation/);
      assert.equal(f.calls.filter(call => call.operation === 'open').length, 0);
      prepared = true;
    } };
  if (operation === 'installation') await installationCommand(f.store, 'install', {
    runtime, lockPath: f.options.lockPath, userHome: f.options.defaultUserHome, nodeCheck: async () => {},
    installation: () => ({ install: async () => ({ installed: true }) }),
  });
  else await restoreHomeLogs(f.homes.A.home, 'fixture', {
    runtime, lockPath: f.options.lockPath, logs: { restoreHome: async () => ({ restored: true }) },
  });
  assert.equal(prepared, true);
  assert.equal((await openDesktopInstance(f.store, 'A', f.options)).status, 'opened');
});

test('a launch receipt collision preserves ownership and a retry uses a fresh receipt', async t => {
  const f = await fixture(t), open = f.runtime.open;
  let collisionPath, launchedMain;
  f.runtime.open = async (...args) => {
    const id = (await f.store.read()).profiles.find(profile => profile.name === 'A').id;
    const state = JSON.parse(await readFile(statePath(f, id)));
    collisionPath = join(f.store.directory, 'desktop-instances', `${state.profileId}.${state.runId}.launch`);
    await writeFile(collisionPath, '{"fixture":"preexisting receipt"}\\n', { flag: 'wx', mode: 0o600 });
    const opened = await open(...args);
    launchedMain = opened.main;
    return opened;
  };
  await assert.rejects(openDesktopInstance(f.store, 'A', f.options), /reservation preserved/);
  await access(lockPath(f, 'A'));
  const id = (await f.store.read()).profiles.find(profile => profile.name === 'A').id;
  const interrupted = JSON.parse(await readFile(statePath(f, id)));
  assert.equal(interrupted.phase, 'opening'); assert.equal(interrupted.main, null);
  await assert.rejects(recoverDesktopInstance(f.store, 'A', f.options), /ownership is uncertain/);
  await access(lockPath(f, 'A'));
  assert.equal(await readFile(collisionPath, 'utf8'), '{"fixture":"preexisting receipt"}\\n');
  await f.runtime.close(launchedMain);
  f.runtime.open = open;
  await recoverDesktopInstance(f.store, 'A', f.options);
  assert.equal(await readFile(collisionPath, 'utf8'), '{"fixture":"preexisting receipt"}\\n');
  const retry = await openDesktopInstance(f.store, 'A', f.options);
  assert.notEqual(retry.main.pid, launchedMain.pid); assert.equal(retry.status, 'opened');
  assert.equal(f.calls.filter(call => call.operation === 'open').length, 2);
  assert.equal(await readFile(collisionPath, 'utf8'), '{"fixture":"preexisting receipt"}\\n');
});

test('ambiguous launch and orphan writers preserve the reservation until stopped and idle', async t => {
  const f = await fixture(t);
  f.runtime.open = async (plan, { application }) => {
    f.rows.push(row(200, application.executable), row(201, '/fixture/codex-app-server', 200));
    throw new Error('ambiguous');
  };
  await assert.rejects(openDesktopInstance(f.store, 'A', f.options), /reservation preserved/);
  await assert.rejects(recoverDesktopInstance(f.store, 'A', f.options), /ownership is uncertain/);
  f.rows.splice(1);
  f.runtime.assertResourcesIdle = async () => { throw new Error('unmanaged writer'); };
  await assert.rejects(recoverDesktopInstance(f.store, 'A', f.options), /unmanaged writer/);
  await access(lockPath(f, 'A'));
  f.runtime.assertResourcesIdle = async () => ({ idle: true });
  await recoverDesktopInstance(f.store, 'A', f.options);
  await assert.rejects(access(lockPath(f, 'A')), { code: 'ENOENT' });
});

test('recovery refuses orphaned recorded helpers and corrupted helper bindings without invoking control', async t => {
  const f = await fixture(t), a = await openDesktopInstance(f.store, 'A', f.options);
  f.rows.splice(f.rows.findIndex(row => row.pid === a.main.pid), 1);
  await assert.rejects(recoverDesktopInstance(f.store, 'A', f.options), /still runs/);
  await access(lockPath(f, 'A'));
  const state = JSON.parse(await readFile(statePath(f, a.profileId)));
  state.launcherPaths.helperExecutable = '/unrelated/executable';
  await writeFile(statePath(f, a.profileId), JSON.stringify(state), { mode: 0o600 });
  await assert.rejects(closeDesktopInstance(f.store, 'A', f.options), /Invalid profile launcher binding/);
  assert.equal(f.calls.filter(call => call.operation === 'close').length, 0);
});

test('changed journal identity or routing cannot authorize control of another desktop', async t => {
  const f = await fixture(t), a = await f.surface.open('A');
  const path = statePath(f, a.profileId), saved = JSON.parse(await readFile(path));
  const saveChanged = async change => {
    const state = structuredClone(saved); change(state);
    await writeFile(path, JSON.stringify(state), { mode: 0o600 });
  };
  await saveChanged(state => { state.main = f.original; });
  await assert.rejects(closeDesktopInstance(f.store, 'A', f.options), /Invalid desktop instance record|preexisting process/);
  const unrelated = row(500); f.rows.push(unrelated);
  await saveChanged(state => { state.main = unrelated; state.processes = [unrelated]; });
  await assert.rejects(closeDesktopInstance(f.store, 'A', f.options), /Invalid desktop instance record|receipt is missing or changed/);
  await assert.rejects(f.surface.focus('A'), /Invalid desktop instance record|receipt is missing or changed/);
  await saveChanged(state => { state.plan.userHome = f.options.defaultUserHome; });
  await assert.rejects(f.surface.open('A'), /Invalid desktop instance record/);
  await saveChanged(state => { state.plan.app.bundleId = 'unrelated.app'; });
  await assert.rejects(closeDesktopInstance(f.store, 'A', f.options), /Invalid desktop instance record/);
  assert.equal(f.calls.filter(call => ['close', 'focus'].includes(call.operation)).length, 0);
  assert.ok(f.rows.some(row => row.pid === f.original.pid));
  await access(lockPath(f, 'A'));
});

test('resource/preparation failure before launch releases only its own reservation', async t => {
  const f = await fixture(t);
  f.runtime.assertResourcesIdle = async () => { throw new Error('busy'); };
  await assert.rejects(openDesktopInstance(f.store, 'A', f.options), /busy/);
  await assert.rejects(access(lockPath(f, 'A')), { code: 'ENOENT' });
  assert.equal(f.calls.filter(call => call.operation === 'open').length, 0);
  const foreign = { kind: 'foreign' }; await mkdir(lockPath(f, 'A'), { mode: 0o700 });
  await writeFile(join(lockPath(f, 'A'), 'owner.json'), JSON.stringify(foreign), { mode: 0o600 });
  await assert.rejects(openDesktopInstance(f.store, 'A', f.options), /in use/);
  assert.deepEqual(JSON.parse(await readFile(join(lockPath(f, 'A'), 'owner.json'))), foreign);
});

test('planning and public CLI dry-run/list are read-only; new controls reject blanket shutdown flags', async t => {
  const f = await fixture(t);
  const before = await readdir(join(f.store.directory, 'desktop-instances'));
  const plan = await desktopInstancePlan(f.store, 'A', f.options);
  assert.equal(plan.home, f.homes.A.home); assert.equal(plan.userHome, join(f.homes.A.root, 'user-home'));
  assert.deepEqual(await readdir(join(f.store.directory, 'desktop-instances')), before);
  const run = args => promisify(execFile)(process.execPath, ['--loader', loader, cli, '--store', f.store.directory, '--json', ...args]);
  const dryRun = JSON.parse((await run(['desktop', 'open', 'A', '--dry-run'])).stdout);
  assert.equal(dryRun.profileId, plan.profileId); assert.equal(dryRun.liveHomeChanged, false);
  assert.deepEqual(JSON.parse((await run(['desktop', 'list', '--observe'])).stdout).instances, []);
  for (const args of [['desktop', 'close', 'A', '--close-clients'], ['desktop', 'recover', 'A', '--close-clients']])
    await assert.rejects(run(args), /not supported/);
  assert.deepEqual(await readdir(join(f.store.directory, 'desktop-instances')), before);
});
