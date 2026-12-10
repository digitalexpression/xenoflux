// Process ownership for an isolated, natively launched Codex desktop instance.
// This observes only safe `ps` identity fields and delegates activation/quit to
// the one-shot native helper; it never kills a process.
import { execFile as nodeExecFile } from 'node:child_process';
import { promisify } from 'node:util';
import { userInfo as nodeUserInfo } from 'node:os';
import { lstat as nodeLstat, realpath as nodeRealpath } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { installedProcessHelper } from './profile-launcher.js';
import { DESKTOP_APP, inspectDesktopApp, inspectInstalledDesktopApp, sameDesktopApp } from './desktop-runtime.js';

const execFileDefault = promisify(nodeExecFile);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const fail = (code, remainingProcesses = []) => Object.assign(new Error(code), { code, remainingProcesses });
function resourceInspectionFailure(stage, path, reason) {
  const error = fail('RESOURCE_INSPECTION_FAILED');
  // Keep diagnostics useful without copying arbitrary child-process output or
  // resource contents into logs/UI errors.
  error.message = `RESOURCE_INSPECTION_FAILED: ${stage} for ${path}: ${reason}`;
  return error;
}
function safeResourceErrorReason(error) {
  if (error?.code === 'ETIMEDOUT' || error?.timedOut) return 'timed out';
  if (error?.signal) return `terminated by ${String(error.signal).replace(/[^A-Z0-9_-]/gi, '').slice(0, 24) || 'signal'}`;
  if (Number.isInteger(error?.code)) {
    const stderr = typeof error.stderr === 'string' ? error.stderr.toLowerCase() : '';
    if (/permission denied|operation not permitted/.test(stderr)) return `exit status ${error.code} (permission denied)`;
    return `exit status ${error.code}`;
  }
  if (typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{0,31}$/.test(error.code)) return error.code;
  return 'operation failed';
}
const absoluteCanonical = value => typeof value === 'string' && value.startsWith('/') && resolve(value) === value && !/[\x00-\x1f\x7f]/.test(value);
function identityChanged(previous, current) {
  const fields = current
    ? ['pid', 'startedAt', 'uid', 'executable'].filter(field => previous?.[field] !== current[field])
    : ['presence'];
  const describe = row => row ? `PID ${row.pid} (started ${row.startedAt}, UID ${row.uid}, executable ${row.executable})` : 'no current process row';
  const difference = { previous: previous ? { pid: previous.pid, startedAt: previous.startedAt, uid: previous.uid, executable: previous.executable } : null,
    current: current ? { pid: current.pid, startedAt: current.startedAt, uid: current.uid, executable: current.executable } : null, fields };
  const error = fail('PROCESS_IDENTITY_CHANGED', current ? [current] : []);
  error.message = `PROCESS_IDENTITY_CHANGED: ${describe(previous)} became ${describe(current)}; changed fields: ${fields.join(', ') || 'presence'}`;
  error.identityChange = difference;
  return error;
}

function parsePs(stdout) {
  if (typeof stdout !== 'string') throw fail('PROCESS_OBSERVATION_INVALID');
  const rows = [];
  for (const line of stdout.split('\n')) {
    if (!line.trim()) continue;
    // macOS may report a negative UID sentinel (for example -2) for a
    // process whose account cannot be resolved. Such a row cannot belong to
    // the current numeric UID and is irrelevant to same-user ownership.
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(-?\d+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(\S+)\s+(.+?)\s*$/);
    if (!m) throw fail('PROCESS_OBSERVATION_INVALID');
    // A zombie retains a PID and start time but no longer has a live executable
    // or open resources. Do not compare its ps command label with the former
    // executable identity or try to control it.
    if (+m[3] < 0 || m[5].startsWith('Z')) continue;
    rows.push({ pid: +m[1], ppid: +m[2], uid: +m[3], startedAt: `${m[4]} UTC`, executable: m[6] });
  }
  return rows;
}

function validateRows(rows) {
  if (!Array.isArray(rows)) throw fail('PROCESS_OBSERVATION_INVALID');
  const pids = new Set();
  return rows.map(r => {
    if (!r || !Number.isSafeInteger(r.pid) || r.pid < 1 || !Number.isSafeInteger(r.ppid) || r.ppid < 0
      || !Number.isSafeInteger(r.uid) || r.uid < 0 || typeof r.startedAt !== 'string' || !r.startedAt
      || typeof r.executable !== 'string' || !r.executable || /[\x00-\x1f\x7f]/.test(r.executable) || pids.has(r.pid))
      throw fail('PROCESS_OBSERVATION_INVALID');
    pids.add(r.pid);
    return { pid: r.pid, ppid: r.ppid, uid: r.uid, startedAt: r.startedAt, executable: r.executable };
  });
}

export function processIdentity(row) {
  return `${row.pid}:${row.startedAt}:${row.uid}:${row.executable}`;
}
export function matchesProcessIdentity(row, identity) {
  return Boolean(row && identity && row.pid === identity.pid && row.startedAt === identity.startedAt
    && row.uid === identity.uid && row.executable === identity.executable);
}
// macOS ps may lose argv before a quitting process becomes a zombie and fall
// back to a short command label, sometimes in parentheses. This is uncertain executable identity:
// close may only wait for it to disappear, keeping the PID/UID/start guards.
function awaitingExit(row, identity) {
  return Boolean(row && identity && row.pid === identity.pid && row.startedAt === identity.startedAt
    && row.uid === identity.uid && !row.executable.includes('/'));
}
export function targetStartSeconds(startedAt) {
  const millis = Date.parse(startedAt);
  if (!Number.isFinite(millis)) throw fail('PROCESS_OBSERVATION_INVALID');
  return String(Math.floor(millis / 1000));
}

export function createDesktopInstanceRuntime({
  execFile = execFileDefault, processSnapshot, inspectApp: inspectAppInjected,
  lstat = nodeLstat, realpath = nodeRealpath,
  now = () => Date.now(), sleep = delay, userInfo = nodeUserInfo,
  currentPid = process.pid, systemTimeoutMs = 5000, openTimeoutMs = 15000,
  closeTimeoutMs = 10000, pollIntervalMs = 100,
} = {}) {
  if (typeof execFile !== 'function' || typeof lstat !== 'function' || typeof realpath !== 'function'
    || (processSnapshot !== undefined && typeof processSnapshot !== 'function')
    || typeof now !== 'function' || typeof sleep !== 'function' || typeof userInfo !== 'function'
    || !Number.isSafeInteger(currentPid) || currentPid < 1
    || ![systemTimeoutMs, openTimeoutMs, closeTimeoutMs, pollIntervalMs].every(x => Number.isFinite(x) && x > 0)) throw fail('INVALID_OPTIONS');
  const uid = userInfo().uid;
  let app;
  const ownership = new Map();
  const ownedFor = main => {
    const key = processIdentity(main);
    if (!ownership.has(key)) ownership.set(key, new Map());
    return ownership.get(key);
  };

  // `cached` is for display reads; operations always verify the bundle again.
  async function inspectApp({ cached = false } = {}) {
    app = inspectAppInjected ? await inspectAppInjected()
      : cached && execFile === execFileDefault && systemTimeoutMs === 5000 ? await inspectInstalledDesktopApp()
        : await inspectDesktopApp({ execFile, timeoutMs: systemTimeoutMs });
    if (!app || app.bundleId !== DESKTOP_APP.bundleId || app.executable !== DESKTOP_APP.executable && !app.executable.startsWith(`${app.appPath}/Contents/MacOS/`))
      throw fail('APP_IDENTITY_MISMATCH');
    return app;
  }
  async function readBootTime() {
    try {
      const { stdout, stderr } = await execFile('/usr/sbin/sysctl', ['-n', 'kern.boottime'], {
        encoding: 'utf8', maxBuffer: 4096, timeout: systemTimeoutMs, env: { LC_ALL: 'C' },
      });
      const match = typeof stdout === 'string' && stdout.match(/^\{\s*sec = (\d+), usec = (\d+)\s*\}(?: [^\r\n]+)?\n?$/);
      if (!match || stderr) return null;
      const [seconds, micros] = match.slice(1).map(Number);
      const time = seconds * 1000 + micros / 1000;
      return Number.isSafeInteger(seconds * 1000) && seconds > 0 && micros < 1000000 && time <= now() ? time : null;
    } catch { return null; }
  }
  async function snapshot() {
    let rows;
    try {
      if (processSnapshot) rows = await processSnapshot();
      else {
        const { stdout, stderr } = await execFile('/bin/ps', ['-axo', 'pid=,ppid=,uid=,lstart=,state=,comm='], {
          encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: systemTimeoutMs,
          // ASCII locales escape the middle dot in every generated app path.
          // Use English UTF-8 paths and explicit UTC process timestamps.
          env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'en_US.UTF-8', TZ: 'UTC' },
        });
        if (stderr || typeof stdout !== 'string' || !stdout.trim()) throw fail('PROCESS_INSPECTION_FAILED');
        rows = parsePs(stdout);
      }
    } catch (e) { if (e?.code === 'PROCESS_OBSERVATION_INVALID') throw e; throw fail('PROCESS_INSPECTION_FAILED'); }
    if (Array.isArray(rows)) {
      for (const row of rows) if (row?.state !== undefined && (typeof row.state !== 'string' || !/^[A-Z][A-Za-z+<>]*$/.test(row.state)))
        throw fail('PROCESS_OBSERVATION_INVALID');
      rows = rows.filter(row => !row?.state?.startsWith('Z'));
    }
    return validateRows(rows).filter(row => row.uid === uid);
  }
  let processHelper;
  async function canonicalProcess(row) {
    if (absoluteCanonical(row.executable)) return row;
    try {
      const helper = await (processHelper ??= installedProcessHelper());
      const { stdout } = await execFile(helper, ['--process-executable', String(row.pid), targetStartSeconds(row.startedAt)],
        { cwd: '/', encoding: 'utf8', maxBuffer: 8192, timeout: systemTimeoutMs });
      const executable = stdout.replace(/\n$/, '');
      if (absoluteCanonical(executable)) return { ...row, executable };
    } catch { /* Short labels never qualify as exact process identities. */ }
    return row;
  }
  function ancestors(rows) {
    const byPid = new Map(rows.map(r => [r.pid, r]));
    let cursor = byPid.get(currentPid); const seen = new Set();
    while (cursor && !seen.has(cursor.pid)) {
      seen.add(cursor.pid);
      cursor = byPid.get(cursor.ppid);
      if (cursor?.pid === currentPid) break;
    }
    return seen;
  }
  function descendants(rows, root) {
    const selected = new Map([[root.pid, root]]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const row of rows) if (!selected.has(row.pid) && selected.has(row.ppid)) {
        selected.set(row.pid, row); changed = true;
      }
    }
    return [...selected.values()];
  }
  async function snapshotFor(main, helperExecutable, known = new Map(), initialRows) {
    let rows = initialRows ?? await snapshot();
    if (!helperExecutable) return rows;
    // ps may show a short command label while a newly forked child is
    // starting or exiting. Resolve only that descendant via the kernel.
    for (let attempt = 0; attempt < 3; attempt++) {
      const root = rows.find(row => matchesProcessIdentity(row, main) || awaitingExit(row, main));
      if (!root) break;
      const unknown = descendants(rows, root).filter(row => row.pid !== main.pid
        && !absoluteCanonical(row.executable) && !awaitingExit(row, known.get(row.pid)));
      if (!unknown.length) break;
      await Promise.all(unknown.map(async row => {
        try {
          const { stdout } = await execFile(helperExecutable, ['--process-executable', String(row.pid), targetStartSeconds(row.startedAt)],
            { cwd: '/', encoding: 'utf8', maxBuffer: 8192, timeout: systemTimeoutMs });
          const executable = stdout.replace(/\n$/, '');
          if (absoluteCanonical(executable)) row.executable = executable;
        } catch { /* The process may already have exited. Check the next snapshot. */ }
      }));
      if (unknown.every(row => absoluteCanonical(row.executable)) || attempt === 2) break;
      rows = await snapshot();
    }
    return rows;
  }
  function appDescendants(rows, root, excludePid) {
    const selected = new Map([[root.pid, root]]), excluded = new Set();
    let changed = true;
    while (changed) {
      changed = false;
      for (const row of rows) {
        if (selected.has(row.pid) || excluded.has(row.pid)) continue;
        if (selected.has(row.ppid)) {
          if (row.pid === excludePid) excluded.add(row.pid);
          else selected.set(row.pid, row);
          changed = true;
        } else if (excluded.has(row.ppid)) { excluded.add(row.pid); changed = true; }
      }
    }
    return [...selected.values()];
  }
  function validateTarget(rows, main, { allowAncestor = false } = {}) {
    if (!main || !Number.isSafeInteger(main.pid) || main.pid < 1 || main.uid !== uid || !main.startedAt || !main.executable)
      throw fail('INVALID_TARGET');
    if (!allowAncestor && ancestors(rows).has(main.pid)) throw fail('SELF_HOSTED', [main]);
    const current = rows.find(r => r.pid === main.pid);
    if (!current || !matchesProcessIdentity(current, main)) throw identityChanged(main, current);
    return current;
  }
  async function open(plan, { helperExecutable, application, signedShortcut = false, bootstrap, onBootstrapReady, onDispatchRejected } = {}) {
    const inspected = await inspectApp();
    if (!sameDesktopApp(plan?.app, inspected) || ['version', 'build', 'asarSha256'].some(key => plan.app[key] !== inspected[key])) {
      onDispatchRejected?.();
      throw fail('APP_IDENTITY_CHANGED');
    }
    const before = await snapshot();
    // Desktop needs the real account HOME to locate the macOS login keychain.
    // plan.userHome remains the isolated CLI route, not the Desktop OS context.
    const userHome = userInfo().homedir;
    if (![plan?.home, plan?.desktopData, userHome, plan?.temporary, helperExecutable,
      application?.appPath, application?.executable].every(absoluteCanonical)
      || typeof application?.bundleId !== 'string' || !application.bundleId) throw fail('INVALID_PLAN');
    const vendorName = signedShortcut ? 'XfxProfileLauncher' : basename(inspected.executable);
    if (application.bundleId !== `com.xenoflux.profile.${String(plan.profileId ?? '').toLowerCase()}`
      || application.appPath === inspected.appPath || !basename(application.appPath).startsWith('Codex · ')
      || !basename(application.appPath).endsWith('.app')
      || application.executable !== join(application.appPath, 'Contents', 'MacOS', vendorName)) throw fail('APP_IDENTITY_CHANGED');
    const bootstrapExecutable = join(application.appPath, 'Contents', 'MacOS', 'XfxProfileLauncher');
    if (bootstrap != null) {
      if (signedShortcut || !bootstrap || !Number.isSafeInteger(bootstrap.pid) || bootstrap.pid <= 0
        || !Number.isSafeInteger(bootstrap.ppid) || bootstrap.ppid < 0 || bootstrap.uid !== uid
        || typeof bootstrap.startedAt !== 'string' || !bootstrap.startedAt
        || bootstrap.executable !== bootstrapExecutable || typeof onBootstrapReady !== 'function') throw fail('PROFILE_BOOTSTRAP_INVALID');
      const observed = before.find(row => row.pid === bootstrap.pid);
      if (!observed || !matchesProcessIdentity(observed, bootstrap) || observed.ppid !== bootstrap.ppid)
        throw identityChanged(bootstrap, observed);
      const caller = before.find(row => row.pid === currentPid);
      if (!caller || caller.ppid !== bootstrap.pid) throw fail('PROFILE_BOOTSTRAP_CALLER_MISMATCH', [observed]);
      await onBootstrapReady({ kind: 'xfx-profile-bootstrap', status: 'launch', profileId: plan.profileId, pid: bootstrap.pid });
      const deadline = now() + openTimeoutMs;
      while (now() <= deadline) {
        const after = await snapshot();
        const row = after.find(item => item.pid === bootstrap.pid);
        if (!row) throw fail('PROFILE_BOOTSTRAP_EXITED', []);
        if (row.uid !== bootstrap.uid || row.startedAt !== bootstrap.startedAt)
          throw identityChanged(bootstrap, row);
        if (row.executable === application.executable) {
          const main = row;
          const processes = appDescendants(after, main, currentPid);
          const owned = ownedFor(main);
          for (const process of processes) owned.set(process.pid, process);
          return { main, processes };
        }
        if (row.executable !== bootstrapExecutable) throw identityChanged(bootstrap, row);
        await sleep(pollIntervalMs);
      }
      throw fail('DESKTOP_OPEN_TIMEOUT', []);
    }
    const target = signedShortcut ? inspected : application;
    const args = [signedShortcut ? '--open-signed-app' : '--open-app', target.appPath, '--home', plan.home, '--desktop-data', plan.desktopData,
      '--user-home', userHome, '--temporary', plan.temporary, '--target-executable', target.executable];
    let receipt, result;
    try {
      result = await execFile(helperExecutable, args, {
        // Leave time for the native helper's bounded verification failure to
        // reach stderr instead of racing the controller's process timer.
        cwd: '/', env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: userHome }, encoding: 'utf8', maxBuffer: 65536, timeout: openTimeoutMs + 2000,
      });
    } catch (cause) {
      const error = fail('DESKTOP_OPEN_FAILED');
      const details = typeof cause.stderr === 'string' ? cause.stderr.trim().slice(0, 4096) : '';
      error.message += `: ${cause.killed ? 'Native launch helper timed out.' : details || 'Native launch helper failed without diagnostics.'}`;
      error.cause = cause;
      throw error;
    }
    try {
      const output = result?.stdout;
      if (typeof output !== 'string' || result.stderr || !output.trim()) throw new Error();
      receipt = JSON.parse(output.trim());
      if (!receipt || Array.isArray(receipt) || Object.keys(receipt).sort().join(',') !== 'executable,pid,startSeconds'
        || !Number.isSafeInteger(receipt.pid) || receipt.pid < 1
        || typeof receipt.executable !== 'string' || !receipt.executable.startsWith('/') || /[\x00-\x1f\x7f]/.test(receipt.executable)
        || !Number.isSafeInteger(receipt.startSeconds) || receipt.startSeconds < 0
        || receipt.executable !== target.executable) throw new Error();
    } catch { throw fail('DESKTOP_OPEN_RECEIPT_INVALID'); }
    const prior = new Set(before.map(processIdentity));
    const deadline = now() + openTimeoutMs;
    while (now() <= deadline) {
      const after = await snapshot();
      const row = after.find(r => r.pid === receipt.pid);
      if (row) {
        if (row.uid !== uid || row.executable !== receipt.executable || targetStartSeconds(row.startedAt) !== String(receipt.startSeconds)) {
          const error = fail('DESKTOP_OPEN_RECEIPT_MISMATCH', [row]);
          error.message += `: expected PID ${receipt.pid}, UID ${uid}, executable ${receipt.executable}, start ${receipt.startSeconds}; observed PID ${row.pid}, UID ${row.uid}, executable ${row.executable}, start ${targetStartSeconds(row.startedAt)} (${row.startedAt}).`;
          throw error;
        }
        if (prior.has(processIdentity(row))) throw fail('DESKTOP_OPEN_PREEXISTING', [row]);
        const main = row;
        const resolved = signedShortcut ? await snapshotFor(main, helperExecutable, undefined, after) : after;
        const current = resolved.find(process => process.pid === main.pid);
        if (!matchesProcessIdentity(current, main)) throw identityChanged(main, current);
        const processes = descendants(resolved, main).filter(process => !signedShortcut || absoluteCanonical(process.executable));
        const owned = ownedFor(main);
        for (const row of processes) owned.set(row.pid, row);
        return { main, processes };
      }
      await sleep(pollIntervalMs);
    }
    throw fail('DESKTOP_OPEN_TIMEOUT', []);
  }
  async function observe(main, { trackedProcesses = [], helperExecutable, resolveExecutable = false, allowAncestor = false } = {}) {
    if (!Array.isArray(trackedProcesses)) throw fail('PROCESS_OBSERVATION_INVALID');
    const owned = ownedFor(main);
    for (const row of trackedProcesses) {
      if (!row || row.uid !== uid || !Number.isSafeInteger(row.pid) || !row.startedAt || !row.executable)
        throw fail('PROCESS_OBSERVATION_INVALID');
      owned.set(row.pid, { pid: row.pid, ppid: row.ppid, uid: row.uid, startedAt: row.startedAt, executable: row.executable });
    }
    let rows = await snapshotFor(main, helperExecutable, owned);
    if (resolveExecutable) {
      const root = rows.find(row => matchesProcessIdentity(row, main) || awaitingExit(row, main));
      if (root) {
        const exact = new Map((await Promise.all(descendants(rows, root).map(canonicalProcess))).map(row => [row.pid, row]));
        rows = rows.map(row => exact.get(row.pid) ?? row);
      }
    }
    const samePid = rows.find(r => r.pid === main?.pid);
    if (samePid && !matchesProcessIdentity(samePid, main)) return { status: 'identity-changed', processes: [samePid], identityChange: identityChanged(main, samePid).identityChange };
    const liveTracked = [];
    for (const [pid, previous] of owned) {
      const row = rows.find(r => r.pid === pid);
      if (!row) continue;
      if (!matchesProcessIdentity(row, previous)) return { status: 'identity-changed', processes: [row], identityChange: identityChanged(previous, row).identityChange };
      if (pid !== main?.pid) liveTracked.push(row);
    }
    if (!samePid) return liveTracked.length
      ? { status: 'running', orphaned: true, processes: liveTracked }
      : { status: 'stopped', processes: [] };
    validateTarget(rows, main, { allowAncestor });
    const tree = descendants(rows, samePid);
    const treePids = new Set(tree.map(row => row.pid));
    const escaped = liveTracked.filter(row => !treePids.has(row.pid));
    const processes = [...tree.filter(row => !helperExecutable || absoluteCanonical(row.executable)), ...escaped];
    for (const row of tree) if (absoluteCanonical(row.executable)) owned.set(row.pid, row);
    return { status: 'running', ...(escaped.length ? { orphaned: true } : {}), processes };
  }
  async function assertResourcesIdle(paths, { allowedProcesses = [], profileHome, requiredHolderPath } = {}, displayScan) {
    validateRows(allowedProcesses);
    if (!Array.isArray(paths) || paths.some(path => typeof path !== 'string' || !path.startsWith('/') || /[\x00-\x1f\x7f]/.test(path) || resolve(path) !== path))
      throw fail('INVALID_RESOURCE_PATHS');
    if ([profileHome, requiredHolderPath].some(path => path !== undefined && (!absoluteCanonical(path) || !paths.includes(path))))
      throw fail('INVALID_RESOURCE_PATHS');
    const present = [];
    for (const path of new Set(paths)) {
      let stat;
      try { stat = await lstat(path); }
      catch (e) { if (e.code === 'ENOENT') continue; throw resourceInspectionFailure('lstat', path, safeResourceErrorReason(e)); }
      let canonical;
      try { canonical = await realpath(path); } catch (e) { throw resourceInspectionFailure('realpath', path, safeResourceErrorReason(e)); }
      if (canonical !== path) throw resourceInspectionFailure('canonicality check', path, `resolved to ${canonical}`);
      if (stat.isSymbolicLink?.()) throw resourceInspectionFailure('lstat', path, 'path is a symbolic link');
      present.push({ path, directory: stat.isDirectory?.() === true });
    }
    const holders = new Set(), partialPaths = [], cacheExecutables = [];
    // A full scan repeats the same shared libraries across processes. Resolve
    // each reported absolute name once; an unresolvable name is compared as reported.
    const canonicalNames = displayScan?.canonicalNames ?? new Map();
    const canonicalName = value => {
      if (!canonicalNames.has(value)) canonicalNames.set(value, realpath(value).catch(() => value));
      return canonicalNames.get(value);
    };
    let hasRequiredHolder = false;
    const fullScan = present.find(item => item.directory);
    const scans = fullScan ? [{ item: fullScan, targets: present }] : present.map(item => ({ item, targets: [item] }));
    for (const { item, targets } of scans) {
      let result;
      // +D can exit 1 for unused expanded paths. A complete same-user scan
      // lets us distinguish passive cache references without accepting partial evidence.
      const args = ['-nP', '-Fpcunt', '-u', String(uid), ...(item.directory ? [] : ['-a', '--', item.path])];
      try {
        const scan = () => execFile('/usr/sbin/lsof', args, {
          cwd: '/', encoding: 'utf8', timeout: systemTimeoutMs, maxBuffer: 4 * 1024 * 1024,
          env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C' } });
        result = await (item.directory && displayScan ? displayScan.output ??= scan() : scan());
      } catch (e) {
        if (item.directory) throw resourceInspectionFailure('lsof', item.path, safeResourceErrorReason(e));
        if (e.code === 1 && e.stdout === '' && e.stderr === '') continue;
        // Exact-path exit-1 rows prove activity, never completeness.
        if (e.code !== 1 || typeof e.stdout !== 'string' || !e.stdout || e.stderr !== '')
          throw resourceInspectionFailure('lsof', item.path, safeResourceErrorReason(e));
        result = { stdout: e.stdout, stderr: '' };
        partialPaths.push(item.path);
      }
      if (!result || typeof result.stdout !== 'string') throw resourceInspectionFailure('lsof output', item.path, 'stdout was not text');
      if (result.stderr) {
        const reason = /permission denied|operation not permitted/i.test(result.stderr) ? 'reported permission denied' : 'reported warnings';
        throw resourceInspectionFailure('lsof output', item.path, reason);
      }
      let currentPidSeen, descriptor, fileType, sawCommand = false, sawUid = false, sawName = false;
      const finishProcess = () => {
        if (descriptor !== undefined) throw resourceInspectionFailure('lsof fields', item.path, 'file descriptor missing name');
        if (currentPidSeen !== undefined && (!sawCommand || !sawUid || !sawName)) {
          const missing = [['command', sawCommand], ['uid', sawUid], ['name', sawName]].filter(([, seen]) => !seen).map(([name]) => name);
          throw resourceInspectionFailure('lsof fields', item.path, `PID ${currentPidSeen} missing ${missing.join(', ')}`);
        }
      };
      const readLines = () => {
        const lines = result.stdout.split('\n');
        for (const line of lines) if (line.startsWith('n/')) canonicalName(line.slice(1));
        return lines;
      };
      const lines = item.directory && displayScan ? displayScan.lines ??= readLines() : readLines();
      for (const line of lines) {
        if (!line) continue;
        const field = line[0], value = line.slice(1);
        if (field === 'p') {
          finishProcess();
          if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1)
            throw resourceInspectionFailure('lsof fields', item.path, 'invalid PID field');
          currentPidSeen = Number(value);
          descriptor = undefined;
          fileType = undefined;
          sawCommand = sawUid = sawName = false;
        } else if (field === 'c' && currentPidSeen !== undefined) {
          if (!value) throw resourceInspectionFailure('lsof fields', item.path, `PID ${currentPidSeen} has an empty command field`);
          sawCommand = true;
        } else if (field === 'u' && currentPidSeen !== undefined) {
          if (value !== String(uid)) throw resourceInspectionFailure('lsof fields', item.path, `PID ${currentPidSeen} has an unexpected UID field`);
          sawUid = true;
        } else if (field === 'f' && currentPidSeen !== undefined) {
          if (descriptor !== undefined) throw resourceInspectionFailure('lsof fields', item.path, 'file descriptor missing name');
          if (!value || /[\x00-\x1f\x7f]/.test(value)) throw resourceInspectionFailure('lsof fields', item.path, 'invalid file descriptor');
          descriptor = value;
          fileType = undefined;
        } else if (field === 't' && currentPidSeen !== undefined) {
          fileType = value;
        } else if (field === 'n' && currentPidSeen !== undefined) {
          // These kernel/network objects have no filesystem path on macOS.
          const namelessObject = item.directory && ['NPOLICY', 'NEXUS', 'PIPE'].includes(fileType);
          if (!value && !namelessObject) throw resourceInspectionFailure('lsof fields', item.path, `PID ${currentPidSeen} has an empty name field`);
          sawName = true;
          const fileDescriptor = descriptor;
          descriptor = undefined;
          const observed = value.startsWith('/') ? await canonicalName(value) : value;
          for (const target of targets) {
            if (observed !== target.path && !(target.directory && observed.startsWith(`${target.path}/`))) continue;
            const cache = target.path === profileHome ? `${profileHome}/plugins/cache/` : undefined;
            const inCache = cache && value.startsWith(cache) && observed.startsWith(cache);
            if (inCache && fileDescriptor === 'cwd') continue;
            if (inCache && fileDescriptor === 'txt') cacheExecutables.push({ pid: currentPidSeen, path: observed });
            else {
              holders.add(currentPidSeen);
              hasRequiredHolder ||= target.path === requiredHolderPath;
            }
          }
        }
      }
      finishProcess();
    }
    const assertComplete = () => {
      if (partialPaths.length) throw resourceInspectionFailure('lsof', partialPaths.join(', '), 'exit status 1 with incomplete resource evidence');
      if (requiredHolderPath !== undefined && !hasRequiredHolder)
        throw Object.assign(new Error('The selected Codex storage holder is not verified.'), { code: 'CODEX_HOLDER_UNVERIFIED' });
    };
    if (!holders.size && !cacheExecutables.length) { assertComplete(); return { idle: true, processes: [] }; }
    const rows = await snapshot();
    const byPid = new Map(rows.map(row => [row.pid, row]));
    for (const reference of cacheExecutables) {
      const row = byPid.get(reference.pid);
      let executable;
      try { if (row) executable = await realpath(row.executable); } catch { /* unknown mappings remain busy */ }
      // Exempt only the running image, never other mappings or open files
      // belonging to the same process (including SQLite/WAL/SHM files).
      if (executable !== reference.path) holders.add(reference.pid);
    }
    const missingPid = [...holders].find(pid => !byPid.has(pid));
    if (missingPid !== undefined) throw resourceInspectionFailure('process snapshot', present.map(item => item.path).join(', '), `holder PID ${missingPid} was absent`);
    const processes = await Promise.all([...holders].map(pid => {
      const row = byPid.get(pid);
      return allowedProcesses.some(expected => awaitingExit(row, expected)) ? canonicalProcess(row) : row;
    }));
    const unexpected = processes.filter(row => !allowedProcesses.some(expected => matchesProcessIdentity(row, expected)));
    if (unexpected.length) {
      const error = fail('RESOURCE_BUSY', unexpected);
      error.message = `RESOURCE_BUSY: Profile resources are still open in ${unexpected.map(row => `${basename(row.executable)} (PID ${row.pid})`).join(', ')}. Close those apps or sessions, including terminals or editors using the profile directory, then retry.`;
      throw error;
    }
    assertComplete();
    return { idle: true, processes };
  }
  function createDisplayResourceInspector() {
    // Reuse a single same-user snapshot only while building one inventory response.
    const scan = { canonicalNames: new Map() };
    return paths => assertResourcesIdle(paths, undefined, scan);
  }
  async function control(flag, main, helperExecutable) {
    const rows = await snapshot(); validateTarget(rows, main);
    if (typeof helperExecutable !== 'string' || !helperExecutable.startsWith('/')) throw fail('INVALID_HELPER');
    try {
      await execFile(helperExecutable, [flag, String(main.pid), '--target-executable', main.executable,
        '--target-start-seconds', targetStartSeconds(main.startedAt)], {
        cwd: '/', env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }, encoding: 'utf8', maxBuffer: 65536, timeout: systemTimeoutMs,
      });
    } catch { throw fail(flag === '--focus-pid' ? 'DESKTOP_FOCUS_FAILED' : 'DESKTOP_QUIT_FAILED', [main]); }
  }
  async function focus(main, { helperExecutable } = {}) { return control('--focus-pid', main, helperExecutable); }
  async function close(main, { helperExecutable, onTrackedProcesses } = {}) {
    const owned = ownedFor(main);
    const pending = new Map();
    async function trackDescendants(rows, root) {
      if (root) for (const row of descendants(rows, root)) {
        if (!owned.has(row.pid) && !pending.has(row.pid)) pending.set(row.pid, row);
      }
      let added = false;
      for (const [pid, first] of pending) {
        const current = rows.find(row => row.pid === pid);
        if (!current || current.startedAt !== first.startedAt || current.uid !== first.uid) {
          pending.delete(pid);
        } else if (absoluteCanonical(current.executable)) {
          owned.set(pid, { ...current, ppid: first.ppid });
          pending.delete(pid);
          added = true;
        }
      }
      if (added) await onTrackedProcesses?.([...owned.values()]);
    }
    const before = await snapshotFor(main, helperExecutable, owned);
    const beforeMain = before.find(row => row.pid === main?.pid);
    if (beforeMain && !matchesProcessIdentity(beforeMain, main)) throw identityChanged(main, beforeMain);
    if (beforeMain) {
      validateTarget(before, main);
      await trackDescendants(before, beforeMain);
      try { await control('--quit-pid', main, helperExecutable); }
      catch (error) {
        // The app may exit after our preflight but before the native helper
        // validates it. Recheck before treating that helper failure as natural
        // completion; a live exact target keeps the original helper error.
        const afterFailure = await snapshot();
        const current = afterFailure.find(row => row.pid === main.pid);
        if (current && !matchesProcessIdentity(current, main) && !awaitingExit(current, main)) throw identityChanged(main, current);
        if (current && !awaitingExit(current, main)) throw error;
      }
    }
    const deadline = now() + closeTimeoutMs;
    while (now() <= deadline) {
      const rows = await snapshotFor(main, helperExecutable, owned);
      const byPid = new Map(rows.map(r => [r.pid, r]));
      const root = byPid.get(main.pid);
      if (root && !matchesProcessIdentity(root, main) && !awaitingExit(root, main)) throw identityChanged(main, root);
      // Unresolved command labels are wait-only until the kernel identifies
      // them or the original process exits, including after reparenting.
      await trackDescendants(rows, root ? main : null);
      if (pending.size || [...owned.values()].some(previous => awaitingExit(byPid.get(previous.pid), previous))) {
        for (const previous of owned.values()) {
          const current = byPid.get(previous.pid);
          if (current && !matchesProcessIdentity(current, previous) && !awaitingExit(current, previous))
            throw identityChanged(previous, current);
        }
        await sleep(pollIntervalMs);
        continue;
      }
      const liveOwned = [];
      for (const [pid, previous] of owned) {
        const row = byPid.get(pid);
        if (!row) continue;
        if (!matchesProcessIdentity(row, previous)) throw identityChanged(previous, row);
        if (pid !== main.pid) {
          const parent = owned.get(row.ppid);
          const endedMainParent = row.ppid === main.pid && !root && matchesProcessIdentity(parent, main);
          // launchd can inherit an exact child after its recorded parent exits.
          // It stays in the wait set and is never a target for process control.
          const reparented = row.ppid === 1 && owned.has(previous.ppid) && !byPid.has(previous.ppid);
          if (!endedMainParent && !reparented && !matchesProcessIdentity(byPid.get(row.ppid), parent))
            throw fail('PROCESS_TREE_AMBIGUOUS', [row]);
        }
        liveOwned.push(row);
      }
      if (!liveOwned.length) return { status: 'stopped', processes: [] };
      await sleep(pollIntervalMs);
    }
    const rows = await snapshot();
    const remaining = rows.filter(r => (owned.has(r.pid) && (matchesProcessIdentity(r, owned.get(r.pid)) || awaitingExit(r, owned.get(r.pid))))
      || pending.get(r.pid)?.startedAt === r.startedAt || descendants(rows, main).some(child => child.pid === r.pid));
    // Keep the last verified executable in the reservation when ps cannot read
    // a quitting process's argv. That fallback label is never a control target.
    throw fail('DESKTOP_CLOSE_TIMEOUT', remaining.map(row => awaitingExit(row, owned.get(row.pid)) ? owned.get(row.pid) : row));
  }
  return { inspectApp, readBootTime, snapshot, canonicalProcess, open, observe, focus, close, assertResourcesIdle,
    createDisplayResourceInspector };
}
