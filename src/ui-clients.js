// Read-only client state for the Profiles screen: which processes hold a
// profile's Codex files, and whether each holder belongs to a Codex Desktop app
// or a standalone CLI. Inspection never closes, signals or starts anything.
import { execFile } from 'node:child_process';
import { lstat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { inspectNativeResources, parseNativeResourceResult } from './audit-profile.js';
import { createCodexDesktopSurface } from './desktop-surface.js';

const TARGETS = ['config.toml', 'auth.json', 'state_5.sqlite', 'state_5.sqlite-wal', 'state_5.sqlite-shm'];

async function presentTargets(home) {
  const present = [];
  for (const name of TARGETS) {
    const path = join(home, name);
    try { const info = await lstat(path); if (info.isFile() && !info.isSymbolicLink()) present.push(path); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return present;
}

/**
 * One complete same-user lsof scan shared by every holder check of a single
 * Profiles read. Each exact-path lsof call scans every process anyway, so one
 * scan replaces a call per file. Any scan failure rejects, and callers report
 * the client state as unknown.
 */
export function createResourceScan(homes, { runExecFile = promisify(execFile) } = {}) {
  const targets = homes.filter(Boolean).flatMap(home => TARGETS.map(name => join(home, name)));
  let scan;
  return async paths => {
    scan ??= runExecFile('/usr/sbin/lsof', ['-nP', '-Fpcun', '-u', String(process.getuid())], {
      cwd: '/', env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C' }, encoding: 'utf8', maxBuffer: 64 << 20, timeout: 5000 })
      .then(({ stdout, stderr }) => {
        if (stderr) throw new Error('Native profile resource inspection returned warnings');
        return parseNativeResourceResult(stdout, targets);
      });
    const { clients: matches, records } = await scan;
    const clients = matches.flatMap(client => {
      const matched = client.paths.filter(path => paths.includes(path));
      return matched.length ? [{ ...client, paths: matched }] : [];
    });
    return { pids: [...new Set(clients.map(client => client.pid))], clients, records, partial: false };
  };
}

const insideApp = executable => /\.app\/Contents\//.test(executable ?? '');

/**
 * Classify the holders of one home's files. `desktopRunning` is the named
 * instance journal's observation when there is one. Unknown is never idle.
 */
export async function observeProfileClients(home, { desktopRunning = null, sharedCodexHome = false, inspect = inspectNativeResources,
  desktopSurface = createCodexDesktopSurface(), snapshot = () => desktopSurface.snapshot() } = {}) {
  let holders, rows;
  try {
    holders = (await inspect(await presentTargets(home))).clients;
    rows = holders.length ? await snapshot() : [];
  } catch {
    return { cli: { state: 'unknown', text: 'unknown (couldn’t check)' }, desktop: { state: desktopRunning ? 'running' : 'unknown', text: desktopRunning ? 'open' : 'unknown (couldn’t check)' } };
  }
  const byPid = new Map(rows.map(row => [row.pid, row]));
  const fromApp = pid => {
    const seen = new Set();
    for (let row = byPid.get(pid); row && !seen.has(row.pid); row = byPid.get(row.ppid)) {
      seen.add(row.pid);
      if (insideApp(row.executable)) return true;
    }
    return false;
  };
  const desktopHolders = holders.filter(holder => fromApp(holder.pid));
  const daemonDirectory = join(home, 'packages', 'app-server-daemon') + '/';
  const others = holders.filter(holder => !fromApp(holder.pid)
    && !(sharedCodexHome && byPid.get(holder.pid)?.executable?.startsWith(daemonDirectory)));
  const cliHolders = others.filter(holder => /codex/i.test(basename(byPid.get(holder.pid)?.executable ?? holder.command)));
  const foreign = others.filter(holder => !cliHolders.includes(holder));
  const desktopOpen = desktopRunning === true || desktopHolders.length > 0;
  const cli = cliHolders.length ? { state: 'running', text: `running (PID ${cliHolders.map(h => h.pid).join(', ')})` }
    : foreign.length ? { state: 'unknown', text: `files in use by ${[...new Set(foreign.map(h => h.command))].join(', ')}` }
      : { state: 'not-running', text: 'not running' };
  return { cli, desktop: desktopOpen ? { state: 'running', text: 'open' } : { state: 'not-running', text: 'not running' } };
}
