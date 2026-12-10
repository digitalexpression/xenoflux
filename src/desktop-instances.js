// Concurrent desktops keep fixed native paths. This never switches the default
// aliases or controls a desktop through its shared bundle identifier.
import { createHash, randomUUID } from 'node:crypto';
import { lstat, readdir, readFile, realpath, unlink, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { resolveHome } from './homes.js';
import { find } from './profiles.js';
import { DESKTOP_APP, sameDesktopApp } from './desktop-runtime.js';
import { createDesktopInstanceRuntime, matchesProcessIdentity, processIdentity, targetStartSeconds } from './desktop-instance-runtime.js';
import { readDesktopRoots, sameDurableRootIdentity, validDurableRootIdentity } from './desktop-root-identity.js';
import { prepareProfileApp, loadPreparedProfileApp, validateProfileApp } from './profile-launcher.js';
import { reserveInstanceControl, releaseInstanceControl } from './desktop-instance-guard.js';
import { createLogStorage } from './log-storage.js';
import { acquire, exists, globalLock, privateDirectory, readJSON, record, release } from './metadata.js';
import { acquireNativeParticipant, assertNoLegacyAuditLease, isCodexAccountCheckParticipant, isCodexCliParticipant,
  readProfileOwners, releaseProfileParticipant } from './profile-reservations.js';
import { assertCodexHolder, assertSavedCodexSignIn, codexResourcePaths as resources, nativeProcessRow as rowValid,
  nativeRootIdentity, observeCodexCli } from './native-participants.js';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const absolute = path => typeof path === 'string' && path.startsWith('/') && resolve(path) === path && !/[\x00-\x1f\x7f]/.test(path);
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; } };
const paths = (store, id) => ({ root: join(store.directory, 'desktop-instances'), journal: join(store.directory, 'desktop-instances', `${id}.json`) });
const receiptPath = (store, state) => join(paths(store, state.profileId).root, `${state.profileId}.${state.runId}.launch`);
const applicationOf = state => state.launcherPaths?.signedShortcut ? state.plan.app : state.launcherPaths?.application ?? state.plan.app;
const prepareShortcut = (store, plan) => prepareProfileApp(store, plan, { signedShortcut: true });
const loadShortcut = (store, plan) => loadPreparedProfileApp(store, plan, { signedShortcut: true });
const bindingChanged = () => new Error('Desktop profile binding changed; preserving its record and reservation');
const validRootTuples = identity => Array.isArray(identity) && identity.length === 2 && identity.every(tuple =>
  Array.isArray(tuple) && tuple.length === 2 && Number.isSafeInteger(tuple[0]) && tuple[0] >= 0
  && Number.isInteger(tuple[1]) && tuple[1] > 0);

function validateState(state, store, id) {
  const p = state?.plan;
  if (!state || state.schemaVersion !== 1 || state.kind !== 'desktop-instance' || state.profileId !== id || !uuid.test(id)
    || !uuid.test(state.runId ?? '') || !['preparing', 'opening', 'running', 'closing', 'closed'].includes(state.phase)
    || state.owner?.kind !== 'desktop-instance' || state.owner.runId !== state.runId || state.owner.profileId !== id
    || state.owner.storePath !== store.directory || state.owner.journalPath !== paths(store, id).journal || state.owner.host !== hostname()
    || !Number.isSafeInteger(state.owner.pid) || state.owner.pid < 1 || p?.profileId !== id || !uuid.test(p.environmentId ?? '')
    || ![p.nativeRoot, p.home, p.desktopData, p.temporary, p.userHome].every(absolute)
    || (p.rootIdentity !== undefined && !validRootTuples(p.rootIdentity))
    || (p.durableRootIdentity !== undefined && (!p.rootIdentity || !validDurableRootIdentity(p.durableRootIdentity)))
    || p.home !== join(p.nativeRoot, 'codex-home') || p.desktopData !== join(p.nativeRoot, 'desktop-data') || p.temporary !== join(p.nativeRoot, 'tmp')
    || p.userHome !== join(p.nativeRoot, 'user-home') || !absolute(p.app?.appPath) || p.app?.bundleId !== DESKTOP_APP.bundleId
    || !absolute(p.app.executable) || relative(join(p.app.appPath, 'Contents', 'MacOS'), p.app.executable).includes('/')
    || !p.app.executable.startsWith(`${p.app.appPath}/Contents/MacOS/`)
    || (state.main !== null && (!rowValid(state.main) || state.main.executable !== applicationOf(state).executable))
    || !Array.isArray(state.processes) || !state.processes.every(rowValid) || !Array.isArray(state.baselineMains) || !state.baselineMains.every(rowValid)
    || (state.launcher !== null && !rowValid(state.launcher))) throw new Error('Invalid desktop instance record; preserving its reservation');
  if (state.main && state.baselineMains.some(row => processIdentity(row) === processIdentity(state.main)))
    throw new Error('Desktop instance refers to a preexisting process; preserving its reservation');
  if (state.launcherPaths) validateLauncherPaths(state.launcherPaths, store, id);
  if (state.phase === 'running' && (!state.main || !state.launcherPaths || (!state.launcherPaths.application && !state.launcher)))
    throw new Error('Desktop instance has incomplete running identity; preserve its record');
  return state;
}
function validateLauncherPaths(launcher, store, id) {
  const helperRelative = relative(join(paths(store, id).root, 'native'), launcher.helperExecutable ?? '');
  if (!/^[a-f0-9]{64}\/XfxProfileLauncher$/.test(helperRelative) || !/^[a-f0-9]{64}$/.test(launcher.helperSha256 ?? ''))
    throw new Error('Invalid profile launcher binding; preserving the desktop instance');
  const app = launcher.application;
  if (app) {
    if (!absolute(app.appPath) || dirname(app.appPath) !== join(paths(store, id).root, 'apps', id)
      || !basename(app.appPath).startsWith('Codex · ') || !basename(app.appPath).endsWith('.app')
      || app.bundleId !== `com.xenoflux.profile.${id.toLowerCase()}`
      || !absolute(app.executable) || dirname(app.executable) !== join(app.appPath, 'Contents', 'MacOS')
      || launcher.bootstrapExecutable !== join(app.appPath, 'Contents', 'MacOS', 'XfxProfileLauncher')
      || (launcher.signedShortcut !== undefined && (launcher.signedShortcut !== true || app.executable !== launcher.bootstrapExecutable)))
      throw new Error('Invalid profile app binding; preserving the desktop instance');
  } else {
    // Retain only enough authority to close/recover the interrupted native test.
    const previousApp = join(paths(store, id).root, 'apps', `${id}.app`);
    if (launcher.launcherApp !== previousApp || launcher.launcherExecutable !== join(previousApp, 'Contents', 'MacOS', 'XfxProfileLauncher'))
      throw new Error('Invalid profile launcher binding; preserving the desktop instance');
  }
}
async function pinnedHelper(state) {
  const path = state.launcherPaths.helperExecutable;
  await privateDirectory(join(path, '..'));
  const stat = await lstat(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.uid !== process.getuid() || (stat.mode & 0o077)
    || !(stat.mode & 0o100) || await realpath(path) !== path
    || createHash('sha256').update(await readFile(path)).digest('hex') !== state.launcherPaths.helperSha256)
    throw new Error('Profile launcher helper changed; preserving the desktop instance');
  return path;
}
async function pinnedApplication(store, state, validateApp) {
  const validated = await validateApp(store, state.plan, state.launcherPaths.application);
  if (validated && (validated.bootstrapExecutable !== state.launcherPaths.bootstrapExecutable
    || validated.helperSha256 !== state.launcherPaths.helperSha256
    || validated.signedShortcut !== state.launcherPaths.signedShortcut))
    throw new Error('Profile app binding changed; preserving the desktop instance');
}
async function readState(store, id) {
  const root = paths(store, id).root;
  if (!await exists(root)) return null;
  await privateDirectory(root);
  const file = paths(store, id).journal;
  return await exists(file) ? validateState(await readJSON(file), store, id) : null;
}
/** Called under the shared operation guard before removing a profile binding. */
export async function prepareDesktopInstanceRemoval(store, id, options = {}) {
  const state = await readState(store, id);
  if (!state) return;
  if (state.phase !== 'closed')
    throw new Error('Profile has an unfinished desktop instance; close or recover it before deleting or unbinding the profile');
  // A crash can leave the control marker after the closed journal is saved.
  await releaseInstanceControl(state.owner, options);
}
async function save(store, state, phase = state.phase) {
  state.phase = phase; state.updatedAt = new Date().toISOString();
  validateState(state, store, state.profileId);
  await record(paths(store, state.profileId).journal, state);
}
async function assertBinding(store, state, runtime, { allowLegacyDeviceChange = false, prepared = false } = {}) {
  const { native, environment } = await resolveHome(store, state.profileId), plan = state.plan;
  if (native.root !== plan.nativeRoot || environment.id !== plan.environmentId || environment.home !== plan.home || environment.desktopData !== plan.desktopData
    || environment.launch.env.HOME !== plan.userHome || environment.launch.env.TMPDIR !== plan.temporary) throw bindingChanged();
  const binding = plan.durableRootIdentity ? await readDesktopRoots(native.root, environment.home, runtime.readVolumeUuids)
    : { rootIdentity: await nativeRootIdentity(native.root, environment.home) };
  if (plan.durableRootIdentity) {
    if (!sameDurableRootIdentity(plan.durableRootIdentity, binding.durableRootIdentity)
      || (prepared && !equal(plan.rootIdentity, binding.rootIdentity))) throw bindingChanged();
  } else if (plan.rootIdentity && !equal(plan.rootIdentity, binding.rootIdentity)) {
    const sameInodes = plan.rootIdentity.every(([, ino], index) => Number.isSafeInteger(ino) && ino === binding.rootIdentity[index][1]);
    const sameGrouping = ([root, home]) => root[0] === home[0];
    if (!allowLegacyDeviceChange || !sameInodes || sameGrouping(plan.rootIdentity) !== sameGrouping(binding.rootIdentity)) throw bindingChanged();
    binding.legacyDeviceChanged = true;
  }
  return binding;
}
async function ownedReservation(state) {
  const lock = join(state.plan.nativeRoot, '.run-lock');
  if (!await exists(lock)) return false;
  await privateDirectory(lock);
  const owners = await readProfileOwners(state.plan.nativeRoot);
  if (owners.length === 1 && isCodexCliParticipant(owners[0]) && owners[0].storePath === state.owner.storePath
    && owners[0].profileId === state.profileId && owners[0].home === state.plan.home && owners[0].environmentId === state.plan.environmentId) return false;
  if (owners.every(owner => ['review-task', 'audit-experiment'].includes(owner?.kind)
    && owner.home === state.plan.home)) return false;
  if (!owners.some(owner => equal(owner, state.owner)))
    throw new Error('Desktop profile reservation belongs to another operation; preserving it');
  return true;
}
function launchReceipt(state, main = state.main) {
  const p = state.plan;
  return { schemaVersion: 1, kind: 'desktop-instance-launch', runId: state.runId, profileId: state.profileId,
    home: p.home, desktopData: p.desktopData, userHome: p.userHome, temporary: p.temporary,
    app: { appPath: p.app.appPath, bundleId: p.app.bundleId, executable: p.app.executable },
    ...(state.launcherPaths?.application ? { application: state.launcherPaths.application } : {}), main };
}
async function assertLaunchReceipt(store, state) {
  if (!state.main || !equal(await readJSON(receiptPath(store, state)), launchReceipt(state)))
    throw new Error('Desktop launch receipt is missing or changed; preserving the instance');
}
async function observation(state, runtime, { allowAncestor = false } = {}) {
  if (state.main) return runtime.observe(state.main, { trackedProcesses: state.processes,
    ...(allowAncestor ? { allowAncestor } : {}),
    ...(state.launcherPaths?.signedShortcut ? { helperExecutable: await pinnedHelper(state) } : {}) });
  if (state.phase === 'opening') {
    const baseline = new Set(state.baselineMains.map(processIdentity));
    const unknown = (await runtime.snapshot()).filter(row => [applicationOf(state).executable, state.launcherPaths?.bootstrapExecutable].includes(row.executable)
      && !baseline.has(processIdentity(row)));
    if (unknown.length) return { status: 'unknown-launch', processes: unknown,
      reason: `An earlier Desktop launch has no verified process identity; ownership is uncertain. Observed Codex instances: ${unknown.map(row => `PID ${row.pid} (started ${row.startedAt})`).join(', ')}. Close these Codex instances normally, then retry opening this profile. The stopped launch will be recovered using the current vendor installation; its reservation is preserved until then.` };
  }
  return { status: 'stopped', processes: [] };
}

function isoTimestamp(value) {
  const match = typeof value === 'string' && /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match || match[0] !== value) return NaN;
  const [, dateTime, fraction = '', zone] = match;
  const clock = `${dateTime}.${fraction.padEnd(3, '0')}`;
  const utc = Date.parse(`${clock}Z`);
  if (!Number.isFinite(utc) || new Date(utc).toISOString() !== `${clock}Z`) return NaN;
  return Date.parse(`${clock}${zone}`);
}

function processTimestamp(value) {
  const ps = /^([A-Z][a-z]{2}) ([A-Z][a-z]{2}) +([0-9]{1,2}) (\d{2}:\d{2}:\d{2}) (\d{4})(?: UTC)?$/.exec(value);
  if (!ps || ps[0] !== value) return isoTimestamp(value);
  const [, weekday, month, day, time, year] = ps;
  const standard = `${weekday}, ${day.padStart(2, '0')} ${month} ${year} ${time} GMT`;
  const millis = Date.parse(standard);
  return Number.isFinite(millis) && new Date(millis).toUTCString() === standard ? millis : NaN;
}

async function recoveryObservation(store, state, runtime, { legacyDeviceChanged = false, bootstrapCaller, bootTime, allowAncestor = false } = {}) {
  if (bootTime === undefined) bootTime = state.main && await runtime.readBootTime?.();
  const bootSecond = Math.floor(bootTime / 1000) * 1000;
  const updatedAt = isoTimestamp(state.updatedAt);
  const owned = [state.main, ...state.processes, ...(state.launcher ? [state.launcher] : [])];
  // ps records whole seconds, so a start during the boot second cannot prove a prior boot.
  if (!Number.isFinite(bootTime) || bootTime <= 0 || !Number.isFinite(updatedAt) || updatedAt >= bootTime
    || !owned.every(row => processTimestamp(row.startedAt) < bootSecond)) {
    if (legacyDeviceChanged) throw bindingChanged();
    return observation(state, runtime, { allowAncestor });
  }
  await assertLaunchReceipt(store, state);
  const pids = new Set(owned.map(row => row.pid));
  const appRoot = join(paths(store, state.profileId).root, 'apps', state.profileId);
  const current = await runtime.snapshot();
  if (current.some(row => {
    if (matchesProcessIdentity(row, bootstrapCaller) && row.ppid === bootstrapCaller.ppid
      && processTimestamp(row.startedAt) >= bootSecond) return false;
    return row.executable.startsWith(`${appRoot}/`) || row.executable === state.launcherPaths?.launcherExecutable
      || (pids.has(row.pid) && !(processTimestamp(row.startedAt) >= bootSecond));
  }))
    throw new Error('Desktop process ownership is uncertain; preserving its reservation');
  return { status: 'stopped', processes: [] };
}
/** Attest an exact Desktop peer under the profile operation guard. */
export async function observeCodexDesktopPeer(store, plan, owner, runtime, { joining = false, allowAncestor = false, recovering = false } = {}) {
  const state = await readState(store, plan.profileId);
  if (!state || !equal(state.owner, owner) || state.plan.home !== plan.home || state.plan.nativeRoot !== plan.nativeRoot
    || state.plan.environmentId !== plan.environmentId || !await ownedReservation(state))
    throw new Error('Desktop peer does not match its saved reservation.');
  const binding = await assertBinding(store, state, runtime, { allowLegacyDeviceChange: recovering });
  const observed = recovering ? await recoveryObservation(store, state, runtime, { ...binding, allowAncestor })
    : await observation(state, runtime, { allowAncestor });
  if (observed.status === 'stopped' && !joining) return observed;
  if (observed.status !== 'running' || observed.orphaned || !observed.processes.every(rowValid)
    || (joining ? state.phase !== 'running' : !['opening', 'running', 'closing'].includes(state.phase)))
    throw new Error('Desktop peer is not ready or its process ownership is uncertain.');
  await assertLaunchReceipt(store, state);
  if (joining) {
    const currentApp = await runtime.inspectApp(), planned = state.plan.app;
    if (!state.plan.rootIdentity || !sameDesktopApp(planned, currentApp)
      || ['version', 'build', 'asarSha256'].some(key => planned[key] !== currentApp[key]))
      throw new Error('Desktop installation or profile identity changed; reopen Desktop before sharing this profile.');
    await runtime.assertResourcesIdle(resources(state.plan), { allowedProcesses: observed.processes, profileHome: state.plan.home,
      requiredHolderPath: state.plan.desktopData });
  }
  return observed;
}
async function finishStopped(store, state, runtime, options, binding, bootstrapCaller) {
  const bootTime = (state.main && await runtime.readBootTime?.()) ?? null;
  const assertStopped = async () => {
    const observed = await recoveryObservation(store, state, runtime, { ...binding, bootstrapCaller, bootTime });
    if (observed.status !== 'stopped') throw new Error(observed.reason ?? 'Desktop instance still runs or its ownership is uncertain; preserving its reservation');
  };
  await assertStopped();
  const reserved = await ownedReservation(state);
  const owners = await exists(join(state.plan.nativeRoot, '.run-lock')) ? await readProfileOwners(state.plan.nativeRoot) : [];
  if (reserved !== owners.some(owner => equal(owner, state.owner)))
    throw new Error('Desktop profile reservation changed; preserving it');
  if (owners.some(isCodexAccountCheckParticipant))
    throw new Error('Finish or recover the Codex account check before releasing Desktop.');
  const reviews = owners.filter(owner => owner.kind === 'review-task');
  if (binding.legacyDeviceChanged && !reserved && (owners.length !== reviews.length
    || reviews.some(review => review.storePath !== state.owner.storePath || review.profileId !== state.profileId
      || review.host !== state.owner.host || review.runId === state.runId)))
    throw new Error('Desktop profile reservation does not match the earlier launch; preserving it');
  const allowedProcesses = [];
  const cliOwner = owners.find(isCodexCliParticipant);
  if (cliOwner) allowedProcesses.push(...(await observeCodexCli(store, state.plan, cliOwner, runtime)).processes);
  for (const review of reviews) {
    if (review.home !== state.plan.home || !uuid.test(review.runId))
      throw new Error('Review participant identity is unavailable; preserving reservation');
    const taskRoot = join(review.storePath, 'review-tasks', review.runId);
    await privateDirectory(review.storePath); await privateDirectory(join(review.storePath, 'review-tasks')); await privateDirectory(taskRoot);
    const task = await readJSON(join(taskRoot, 'task.json'));
    if (task.kind !== 'xfx-review-task' || task.id !== review.runId || !equal(task.reservation?.owner, review)
      || task.profile?.reservationRoot !== state.plan.nativeRoot)
      throw new Error('Review participant record changed; preserving reservation');
    if (task.process?.nativeIdentity) {
      const observedReview = await runtime.observe(task.process.nativeIdentity, { trackedProcesses: [task.process.nativeIdentity] });
      if (!['running', 'stopped'].includes(observedReview.status) || observedReview.orphaned)
        throw new Error('Review process ownership is uncertain; preserving reservation');
      allowedProcesses.push(...observedReview.processes);
    } else if (task.captureIntent) throw new Error('Review process identity is unavailable; preserving reservation');
  }
  await runtime.assertResourcesIdle(resources(state.plan), { allowedProcesses, profileHome: state.plan.home });
  if (!equal(await assertBinding(store, state, runtime, { allowLegacyDeviceChange: true }), binding)) throw bindingChanged();
  await assertStopped();
  if (!equal(await readState(store, state.profileId), state))
    throw new Error('Desktop instance record changed; preserving its reservation');
  const currentOwners = await exists(join(state.plan.nativeRoot, '.run-lock')) ? await readProfileOwners(state.plan.nativeRoot) : [];
  if (!equal(currentOwners, owners)) throw new Error('Desktop profile reservation changed; preserving it');
  await reserveInstanceControl(state.owner, options);
  if (reserved) await releaseProfileParticipant(state.plan.nativeRoot, state.owner);
  await save(store, state, 'closed');
  await clearStoppedControl(store, state, options);
}

async function clearStoppedControl(store, state, options) {
  await releaseInstanceControl(state.owner, options);
  // A separate write-once receipt survives interruption without extending the
  // shared lock format. Once the instance is stopped it no longer authorizes control.
  const receipt = receiptPath(store, state);
  if (await exists(receipt) && state.main && equal(await readJSON(receipt), launchReceipt(state))) await unlink(receipt);
}

// Serialize profile lifecycle and maintenance operations across controller stores.
// The guard is released while an instance is running.
export async function withProfileOperation(store, id, options, action) {
  const guardPath = `${options.lockPath ?? globalLock()}.operation`;
  const deadline = Date.now() + (options.waitMs ?? 0);
  const owner = { kind: 'desktop-instance-operation', host: hostname(), pid: process.pid, runId: randomUUID(),
    storePath: store.directory, profileId: id, journalPath: paths(store, id).journal };
  while (true) {
    try {
      if (await exists(guardPath)) {
        await privateDirectory(guardPath);
        const old = await readJSON(join(guardPath, 'owner.json'));
        const localOwner = old?.kind === owner.kind && old.host === owner.host && uuid.test(old.runId ?? '')
          && Number.isSafeInteger(old.pid) && old.pid > 0;
        const canRecover = options.recovery && localOwner && old.storePath === owner.storePath
          && old.profileId === id && old.journalPath === owner.journalPath;
        const isAlive = options.isAlive ?? alive;
        if (!canRecover || isAlive(old.pid)) {
          if (Date.now() >= deadline) {
            const profileId = localOwner && old.storePath === owner.storePath && typeof old.profileId === 'string'
              && uuid.test(old.profileId) && old.journalPath === paths(store, old.profileId).journal ? old.profileId : null;
            const operationOwner = localOwner ? { profileId, presentPid: canRecover || isAlive(old.pid) ? old.pid : null } : null;
            throw Object.assign(new Error('Another desktop operation is running or interrupted; preserve it and recover that profile'), {
              code: 'profile-operation-busy', operationOwner,
            });
          }
          await new Promise(resolve => setTimeout(resolve, 25)); continue;
        }
        await release(guardPath, old);
      }
      await acquire(guardPath, owner, true); break;
    } catch (error) {
      // A live operation can release between exists/read, or another waiter
      // can acquire first. Only bounded waiters retry this short-lived gate.
      if (Date.now() >= deadline) throw error;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  }
  try { return await action(); } finally { await release(guardPath, owner); }
}
const withOperation = withProfileOperation;

/** Reconcile a normal application quit without signalling any process. */
export async function reconcileDesktopInstance(store, id, { runtime = createDesktopInstanceRuntime(), guarded = false, ...options } = {}) {
  const reconcile = async () => {
    const state = await readState(store, id);
    if (!state || state.phase === 'closed') return;
    if (!['running', 'closing'].includes(state.phase)) throw new Error('Desktop launch is unfinished; preserve it for recovery');
    const binding = await assertBinding(store, state, runtime, { allowLegacyDeviceChange: true });
    const observed = await recoveryObservation(store, state, runtime, binding);
    if (observed.status === 'stopped') await finishStopped(store, state, runtime, options, binding);
    else if (observed.status === 'running' && !observed.orphaned) {
      if (!await ownedReservation(state)) throw new Error('Desktop reservation changed; preserving instance');
      state.processes = observed.processes; await save(store, state);
    } else throw new Error('Desktop process ownership is uncertain; preserving instance');
  };
  return guarded ? reconcile() : withOperation(store, id, options, reconcile);
}

export async function desktopInstancePlan(store, name, { runtime = createDesktopInstanceRuntime() } = {}) {
  const { profile, native, environment } = await resolveHome(store, name);
  return { profileId: profile.id, name: profile.name, environmentId: environment.id, nativeRoot: native.root,
    home: environment.home, desktopData: environment.desktopData, temporary: environment.launch.env.TMPDIR, userHome: environment.launch.env.HOME,
    ...await readDesktopRoots(native.root, environment.home, runtime.readVolumeUuids),
    app: await runtime.inspectApp(), displayName: `Codex · ${profile.name}`, liveHomeChanged: false,
    sameProfileConcurrency: 'execution-participants', nativeAcceptance: 'pending' };
}
function result(state, status) {
  return { status, profileId: state.profileId, name: state.plan.name, main: state.main,
    mainStartSeconds: state.main ? targetStartSeconds(state.main.startedAt) : null,
    application: state.launcherPaths?.application ?? null, applicationPath: state.launcherPaths?.application?.appPath ?? null,
    ...(state.launcherPaths?.signedShortcut ? { signedAppPath: state.plan.app.appPath } : {}),
    home: state.plan.home, desktopData: state.plan.desktopData,
    liveHomeChanged: false, nativeAcceptance: 'pending' };
}
async function launcherCaller(runtime, launcherPaths, env) {
  const pid = env.XFX_DESKTOP_LAUNCHER_PID, executable = env.XFX_DESKTOP_LAUNCHER_EXECUTABLE;
  if (pid === undefined && executable === undefined) return null;
  if (!/^[1-9]\d*$/.test(pid ?? '') || executable !== launcherPaths.bootstrapExecutable)
    throw new Error('Invalid profile launcher caller');
  const row = (await runtime.snapshot()).find(row => row.pid === Number(pid));
  if (!rowValid(row) || row.executable !== executable || row.pid !== process.ppid)
    throw new Error('Profile launcher caller is unavailable or changed');
  return row;
}

/** Explicitly create or refresh a cached app, without launching or closing it. */
export async function prepareDesktopInstance(store, name, {
  runtime = createDesktopInstanceRuntime(), prepareLauncher = prepareShortcut, ...options
} = {}) {
  const id = find(await store.read(), name).id;
  return withOperation(store, id, options, async () => {
    const previous = await readState(store, id);
    if (previous && previous.phase !== 'closed')
      throw new Error('Profile has a running or unfinished desktop instance; prepare or refresh only after it stops and is closed or recovered');
    const plan = await desktopInstancePlan(store, id, { runtime });
    await assertNoLegacyAuditLease(store.directory, plan.home);
    const reservation = join(plan.nativeRoot, '.run-lock');
    if (await exists(reservation)) throw new Error('Profile is in use or has an unfinished operation; preserve its reservation');
    // A raw Finder/CLI launch can bypass the controller journal. Never replace
    // any app in this profile's cache while its bootstrap, main or helpers run.
    const appDirectory = join(paths(store, id).root, 'apps', id);
    if ((await runtime.snapshot()).some(row => row.executable.startsWith(`${appDirectory}/`)))
      throw new Error('Profile app processes are still running; prepare or refresh only after they stop');
    await runtime.assertResourcesIdle(resources(plan), { profileHome: plan.home });
    await privateDirectory(store.directory); await privateDirectory(paths(store, id).root, true);
    if (previous) await releaseInstanceControl(previous.owner, options);
    const runId = randomUUID();
    const owner = { kind: 'desktop-instance', host: hostname(), pid: process.pid, runId, storePath: store.directory,
      profileId: id, journalPath: paths(store, id).journal };
    const state = { schemaVersion: 1, kind: 'desktop-instance', profileId: id, runId, owner, plan, phase: 'preparing',
      main: null, processes: [], baselineMains: [], launcher: null, launcherPaths: null };
    await save(store, state);
    let reserved = false;
    try {
      await acquire(reservation, owner, true); reserved = true;
      await reserveInstanceControl(owner, options);
      await assertBinding(store, state, runtime, { prepared: true });
      await runtime.assertResourcesIdle(resources(plan), { profileHome: plan.home });
      if ((await runtime.snapshot()).some(row => row.executable.startsWith(`${appDirectory}/`)))
        throw new Error('Profile app processes are still running; preserving the prepared app');
      await assertBinding(store, state, runtime, { prepared: true });
      state.launcherPaths = await prepareLauncher(store, plan);
      validateLauncherPaths(state.launcherPaths, store, id);
      await save(store, state, 'closed');
      return result(state, 'prepared');
    } catch (error) {
      state.error = error.code ?? 'DESKTOP_PREPARE_FAILED';
      await save(store, state, 'closed');
      throw error;
    } finally {
      if (reserved && await ownedReservation(state)) await release(reservation, owner);
      await releaseInstanceControl(owner, options);
    }
  });
}

async function confirmSharedDesktopStorage(state, runtime) {
  const deadline = Date.now() + 10000;
  for (;;) {
    const observed = await observation(state, runtime);
    if (observed.status !== 'running' || observed.orphaned)
      throw new Error('Desktop stopped or its ownership changed before opening the selected profile storage.');
    try {
      await assertCodexHolder(runtime, [state.plan.desktopData], observed.processes);
      return observed.processes;
    } catch (error) {
      if (error.code !== 'CODEX_HOLDER_UNVERIFIED' || Date.now() >= deadline) throw error;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
}

export async function openDesktopInstance(store, name, {
  runtime = createDesktopInstanceRuntime(), loadLauncher = loadShortcut, prepareLauncher = prepareShortcut,
  validateApp = validateProfileApp, ramLogs,
  launcherEnvironment = process.env, onBootstrapReady, ...options
} = {}) {
  const id = find(await store.read(), name).id;
  return withOperation(store, id, { ...options, recovery: true }, async () => {
    let state = await readState(store, id);
    if (state?.phase === 'closed') await releaseInstanceControl(state.owner, options);
    if (state && state.phase !== 'closed') {
      const binding = await assertBinding(store, state, runtime, { allowLegacyDeviceChange: true });
      const caller = state.launcherPaths?.application ? await launcherCaller(runtime, state.launcherPaths, launcherEnvironment) : null;
      if (caller) {
        if (typeof onBootstrapReady !== 'function') throw new Error('Profile bootstrap needs a controller handshake');
        await pinnedApplication(store, state, validateApp);
      }
      const observed = await recoveryObservation(store, state, runtime, { ...binding, bootstrapCaller: caller });
      if (observed.status === 'stopped') await finishStopped(store, state, runtime, options, binding, caller);
      else {
        if (!await ownedReservation(state)) throw new Error('Desktop instance lost its reservation; preserve it for recovery');
        await reserveInstanceControl(state.owner, options);
        if ((state.phase !== 'running' && (state.phase !== 'opening' || state.sharedStartup))
          || !state.main || !state.launcherPaths || observed.status !== 'running' || observed.orphaned)
          throw new Error(observed.reason ?? 'Desktop launch is incomplete or still running; use desktop recover PROFILE after it stops');
        if (!state.launcherPaths.application) throw new Error('Close or recover the previous desktop test before opening the named app');
        await assertLaunchReceipt(store, state);
        if (!caller) await pinnedApplication(store, state, validateApp);
        state.processes = observed.processes;
        const helperExecutable = await pinnedHelper(state);
        await runtime.focus(state.main, { helperExecutable });
        await save(store, state, 'running');
        if (caller) await onBootstrapReady({ kind: 'xfx-profile-bootstrap', status: 'already-running', profileId: id, pid: caller.pid });
        return result(state, 'focused');
      }
    }
    const plan = await desktopInstancePlan(store, id, { runtime });
    await assertNoLegacyAuditLease(store.directory, plan.home);
    const lock = join(plan.nativeRoot, '.run-lock');
    let cliOwner, allowedProcesses = [];
    if (await exists(lock)) {
      const owners = await readProfileOwners(plan.nativeRoot);
      if (owners.length !== 1 || !isCodexCliParticipant(owners[0]))
        throw new Error('Profile is in use or has an unfinished operation; preserve its reservation');
      cliOwner = owners[0];
      await assertSavedCodexSignIn(plan.home);
      allowedProcesses = (await observeCodexCli(store, plan, cliOwner, runtime, { joining: true })).processes;
      await assertCodexHolder(runtime, [plan.home], allowedProcesses, plan.home);
    }
    await privateDirectory(store.directory); await privateDirectory(paths(store, id).root, true);
    const runId = randomUUID();
    const owner = { kind: 'desktop-instance', host: hostname(), pid: process.pid, runId, storePath: store.directory,
      profileId: id, journalPath: paths(store, id).journal };
    state = { schemaVersion: 1, kind: 'desktop-instance', profileId: id, runId, owner, plan, phase: 'preparing',
      main: null, processes: [], baselineMains: [], launcher: null, launcherPaths: null, ...(cliOwner ? { sharedStartup: true } : {}) };
    // Record the intended owner before reserving; recovery can reconcile a crash
    // between lock acquisition and the next journal write without inventing ownership.
    await save(store, state);
    let reserved = false, launchAttempted = false;
    try {
      await acquireNativeParticipant(plan.nativeRoot, owner, cliOwner); reserved = true;
      await reserveInstanceControl(owner, options);
      await assertBinding(store, state, runtime, { prepared: true });
      await runtime.assertResourcesIdle(resources(plan), { allowedProcesses, profileHome: plan.home });
      await privateDirectory(plan.desktopData, true);
      try { state.launcherPaths = await loadLauncher(store, plan); }
      catch (error) {
        if (!['PROFILE_APP_PREPARE_REQUIRED', 'PROFILE_APP_REFRESH_REQUIRED'].includes(error.code)) throw error;
        // A Finder bootstrap is executing this bundle. Refresh only from the
        // CLI after the old app has stopped, never replace an executing copy.
        if (launcherEnvironment.XFX_DESKTOP_LAUNCHER_PID !== undefined
          || launcherEnvironment.XFX_DESKTOP_LAUNCHER_EXECUTABLE !== undefined)
          throw new Error(`Profile app needs preparation; run xfx desktop open ${JSON.stringify(plan.name)} from a terminal.`);
        const appRoot = `${join(paths(store, id).root, 'apps', id)}/`;
        if ((await runtime.snapshot()).some(row => row.executable.startsWith(appRoot)))
          throw new Error('Profile app is still executing; preserving its cached app and reservation');
        await runtime.assertResourcesIdle(resources(plan), { allowedProcesses, profileHome: plan.home });
        state.launcherPaths = await prepareLauncher(store, plan);
      }
      validateLauncherPaths(state.launcherPaths, store, id);
      await pinnedApplication(store, state, validateApp);
      const bootstrap = await launcherCaller(runtime, state.launcherPaths, launcherEnvironment);
      if (bootstrap && typeof onBootstrapReady !== 'function') throw new Error('Profile bootstrap needs a controller handshake');
      const helperExecutable = await pinnedHelper(state);
      const logs = ramLogs ?? createLogStorage();
      if (cliOwner) {
        await assertBinding(store, state, runtime, { prepared: true });
        await assertSavedCodexSignIn(plan.home);
        allowedProcesses = (await observeCodexCli(store, plan, cliOwner, runtime, { joining: true })).processes;
        await runtime.assertResourcesIdle(resources(plan), { allowedProcesses, profileHome: plan.home });
        await logs.joinHome({ home: plan.home, key: plan.environmentId });
      } else await logs.prepareHome({ home: plan.home, key: plan.environmentId });
      const target = applicationOf(state);
      state.baselineMains = (await runtime.snapshot()).filter(row => row.executable === target.executable);
      await assertBinding(store, state, runtime, { prepared: true });
      await save(store, state, 'opening'); launchAttempted = true;
      const signedShortcut = state.launcherPaths.signedShortcut === true;
      const opened = await runtime.open(plan, { helperExecutable, application: state.launcherPaths.application,
        signedShortcut, bootstrap: signedShortcut ? undefined : bootstrap ?? undefined, onBootstrapReady,
        onDispatchRejected: () => { launchAttempted = false; } });
      if (!rowValid(opened.main) || opened.main.executable !== target.executable || !opened.processes?.every(rowValid))
        throw new Error('Desktop returned incomplete process ownership; preserving its reservation');
      if (state.baselineMains.some(row => processIdentity(row) === processIdentity(opened.main)))
        throw new Error('Desktop returned a preexisting process; preserving its reservation');
      await writeFile(receiptPath(store, state), JSON.stringify(launchReceipt(state, opened.main)), { flag: 'wx', mode: 0o600 });
      state.main = opened.main; state.processes = opened.processes;
      await save(store, state);
      if (cliOwner) state.processes = await confirmSharedDesktopStorage(state, runtime);
      await save(store, state, 'running');
      if (signedShortcut && bootstrap)
        await onBootstrapReady({ kind: 'xfx-profile-bootstrap', status: 'opened', profileId: id, pid: bootstrap.pid });
      return result(state, 'opened');
    } catch (error) {
      state.error = error.code ?? 'DESKTOP_INSTANCE_FAILED';
      if (!launchAttempted) {
        if (reserved && await ownedReservation(state)) await releaseProfileParticipant(plan.nativeRoot, owner);
        await save(store, state, 'closed');
        await releaseInstanceControl(owner, options);
      } else await save(store, state);
      const failure = new Error(`${error.message}${launchAttempted ? '\nInstance reservation preserved. Use desktop recover PROFILE after that instance stops.' : ''}`, { cause: error });
      if (launchAttempted) failure.reservationPreserved = true;
      throw failure;
    }
  });
}

export async function focusDesktopInstance(store, name, { runtime = createDesktopInstanceRuntime(), validateApp = validateProfileApp, ...options } = {}) {
  const id = find(await store.read(), name).id;
  return withOperation(store, id, options, async () => {
    const state = await readState(store, id);
    if (!state || state.phase !== 'running') throw new Error('No running desktop instance is recorded for this profile');
    if (!state.launcherPaths.application) throw new Error('Close or recover the previous desktop test before opening the named app');
    await assertBinding(store, state, runtime);
    if (!await ownedReservation(state)) throw new Error('Desktop instance reservation is missing; preserving state');
    await reserveInstanceControl(state.owner, options);
    const observed = await observation(state, runtime);
    if (observed.status !== 'running' || observed.orphaned) throw new Error('Desktop instance is unavailable or its process identity changed');
    await assertLaunchReceipt(store, state);
    await pinnedApplication(store, state, validateApp);
    await runtime.focus(state.main, { helperExecutable: await pinnedHelper(state) });
    state.processes = observed.processes; await save(store, state);
    return result(state, 'focused');
  });
}

export async function closeDesktopInstance(store, name, { runtime = createDesktopInstanceRuntime(), validateApp = validateProfileApp, ...options } = {}) {
  const id = find(await store.read(), name).id;
  return withOperation(store, id, options, async () => {
    const state = await readState(store, id);
    if (!state) return { status: 'closed', profileId: id, liveHomeChanged: false };
    if (state.phase === 'closed') {
      await releaseInstanceControl(state.owner, options);
      return result(state, 'closed');
    }
    const binding = await assertBinding(store, state, runtime, { allowLegacyDeviceChange: true });
    if (!await ownedReservation(state)) throw new Error('Desktop instance reservation is missing; preserving state');
    if ((await readProfileOwners(state.plan.nativeRoot)).some(isCodexAccountCheckParticipant))
      throw new Error('Finish or recover the Codex account check before closing Desktop.');
    const observed = await recoveryObservation(store, state, runtime, binding);
    if (observed.status !== 'stopped') {
      if (observed.status !== 'running' || observed.orphaned || !state.main) throw new Error('Desktop ownership is uncertain; it was not closed');
      await reserveInstanceControl(state.owner, options);
      await assertLaunchReceipt(store, state);
      if (state.launcherPaths.application) await pinnedApplication(store, state, validateApp);
      state.processes = observed.processes; await save(store, state, 'closing');
      await runtime.close(state.main, {
        helperExecutable: await pinnedHelper(state),
        onTrackedProcesses: async processes => {
          state.processes = processes;
          await save(store, state);
        },
      });
    }
    await finishStopped(store, state, runtime, options, binding);
    return result(state, 'closed');
  });
}

export async function recoverDesktopInstance(store, name, { runtime = createDesktopInstanceRuntime(), onlyIfStopped = false, ...options } = {}) {
  const id = find(await store.read(), name).id;
  if (onlyIfStopped) {
    const state = await readState(store, id);
    if (!state || (state.phase !== 'closed' && (await recoveryObservation(store, state, runtime)).status !== 'stopped')) return;
  }
  return withOperation(store, id, { ...options, recovery: true }, async () => {
    const state = await readState(store, id);
    if (!state) return { status: 'unmanaged', profileId: id, liveHomeChanged: false };
    if (state.phase === 'closed' && !await ownedReservation(state)) await clearStoppedControl(store, state, options);
    else {
      const binding = await assertBinding(store, state, runtime, { allowLegacyDeviceChange: true });
      await finishStopped(store, state, runtime, options, binding);
    }
    return result(state, 'recovered');
  });
}

export async function listDesktopInstances(store, { observe = false, reconcileStopped = true, runtime = createDesktopInstanceRuntime(), ...options } = {}) {
  const root = paths(store, '').root;
  if (!await exists(root)) return { instances: [], observation: observe ? 'processes' : 'last-recorded', liveHomeChanged: false };
  await privateDirectory(root);
  const profiles = (await store.read()).profiles;
  const instances = [];
  for (const entry of (await readdir(root)).filter(name => name.endsWith('.json')).sort()) {
    const id = entry.slice(0, -5);
    if (!uuid.test(id)) throw new Error('Unrecognized desktop instance journal; preserving it');
    const state = await readState(store, id), profile = profiles.find(profile => profile.id === id);
    if (!profile && state.phase !== 'closed') throw new Error('Desktop instance references a missing profile; preserve its recovery record');
    if (state.phase === 'closed') continue;
    const item = { ...result(state, state.phase), name: profile?.name ?? state.plan.name, journalPath: paths(store, id).journal };
    if (observe) {
      try { item.observed = await recoveryObservation(store, state, runtime); }
      catch (error) { item.observed = { status: 'unavailable', code: error.code ?? 'OBSERVATION_FAILED' }; }
      if (reconcileStopped && item.observed.status === 'stopped' && ['running', 'closing'].includes(state.phase)) {
        try { await reconcileDesktopInstance(store, id, { ...options, runtime }); continue; }
        catch (error) { item.observed = { status: 'unavailable', code: error.code ?? 'RECONCILIATION_FAILED' }; }
      }
    }
    instances.push(item);
  }
  return { instances, observation: observe ? 'processes' : 'last-recorded', liveHomeChanged: false };
}
