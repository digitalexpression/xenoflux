import { randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareAuditStartup } from './audit-startup.js';
import { createDesktopInstanceRuntime } from './desktop-instance-runtime.js';
import { observeCodexDesktopPeer, withProfileOperation } from './desktop-instances.js';
import { resolveHome } from './homes.js';
import { discoverCodexExecutable } from './launcher.js';
import { acquire, exists, release } from './metadata.js';
import { resolveNativeSettingsHome } from './native-copy.js';
import { assertSavedCodexSignIn } from './native-participants.js';
import { nativePath } from './node-runtime.js';
import { acquireNativeParticipant, assertNoLegacyAuditLease, readProfileOwners, releaseProfileParticipant } from './profile-reservations.js';
import { strictDescendant } from './profiles.js';
import { probeCodexAccount } from './version-probe.js';

const fileIdentity = info => info && [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs];
const rootIdentities = ({ root, home }) => Promise.all([root, home].map(async path => {
  const { dev, ino } = await lstat(path);
  return [dev, ino];
}));

export function createCodexProfileAccounts(store, { defaultUserHome, terminalEnvironment, lockOptions, probe = probeCodexAccount,
  instanceRuntime = createDesktopInstanceRuntime(), observeDesktopPeer = observeCodexDesktopPeer }) {
  const observed = new Map(), active = new Map();
  const shutdown = new AbortController();

  async function select(name) {
    if (name === 'Default') {
      const { home } = await resolveNativeSettingsHome(store, name, { defaultUserHome });
      if (!(await lstat(home)).isDirectory() || await realpath(home) !== home) throw new Error('Default Codex home is unavailable');
      return { id: 'default', home, root: home, userHome: defaultUserHome };
    }
    const { profile, native, environment } = await resolveHome(store, name);
    return { id: profile.id, home: environment.home, root: native.root,
      environmentId: environment.id, desktopData: environment.desktopData, userHome: environment.launch.env.HOME };
  }

  const scope = async (profile, binary, roots = undefined) => JSON.stringify([profile, binary, roots ?? await rootIdentities(profile),
    await Promise.all(['auth.json', 'config.toml'].map(async file => fileIdentity(await exists(join(profile.home, file)))))]);

  async function inspect(name) {
    const profile = await select(name);
    const binary = await discoverCodexExecutable(terminalEnvironment);
    const executable = await realpath(binary.executable);
    const roots = await rootIdentities(profile);
    const key = await scope(profile, binary, roots);
    const guard = action => withProfileOperation(store, profile.id, lockOptions, action);
    const plan = { profileId: profile.id, nativeRoot: profile.root, home: profile.home,
      environmentId: profile.environmentId, desktopData: profile.desktopData };
    const lock = join(profile.root, '.run-lock');
    const temporary = await realpath(tmpdir());
    // The controller can inherit TMPDIR from the profile it is checking.
    const scratch = temporary === profile.root || strictDescendant(profile.root, temporary) ? await realpath('/tmp') : temporary;
    const cwd = await mkdtemp(join(scratch, 'xfx-codex-account-'));
    const owner = { kind: 'native-account-status', runId: randomUUID(), host: hostname(),
      pid: process.pid, storePath: store.directory, profileId: profile.id,
      binding: { executable, cwd, root: profile.root, home: profile.home, environmentId: profile.environmentId ?? null, roots } };
    let held = false, preserve = false, desktopOwner, result, saved;
    const checkBinding = async () => {
      const current = await select(profile.id === 'default' ? 'Default' : profile.id);
      if (key !== await scope(current, await discoverCodexExecutable(terminalEnvironment)))
        throw new Error('Codex account binding changed. Check sign-in again.');
    };
    try {
      await guard(async () => {
        shutdown.signal.throwIfAborted();
        await checkBinding();
        await assertNoLegacyAuditLease(store.directory, profile.home);
        const owners = profile.id !== 'default' && await exists(lock)
          ? await readProfileOwners(profile.root).catch(error => {
            if (error.code === 'ENOENT') return [];
            throw error;
          }) : [];
        if (owners.length === 1 && owners[0]?.kind === 'desktop-instance') {
          await assertSavedCodexSignIn(profile.home);
          const peer = owners[0];
          await observeDesktopPeer(store, plan, peer, instanceRuntime, { joining: true, allowAncestor: true });
          await checkBinding();
          await acquireNativeParticipant(profile.root, owner, peer);
          desktopOwner = peer;
        } else await acquire(lock, owner, true);
        held = true;
      });
      const env = { PATH: nativePath(terminalEnvironment), HOME: profile.userHome, CODEX_HOME: profile.home,
        CODEX_SQLITE_HOME: profile.home, TMPDIR: cwd };
      let launch = { executable: binary.executable };
      if (desktopOwner) {
        const home = join(cwd, 'codex-home'), sqlite = join(cwd, 'sqlite'), logs = join(cwd, 'logs'), temporary = join(cwd, 'tmp');
        await Promise.all([home, sqlite, logs, temporary].map(path => mkdir(path, { mode: 0o700 })));
        await Promise.all(['auth.json', 'config.toml'].map(file => symlink(join(profile.home, file), join(home, file))));
        Object.assign(env, { CODEX_HOME: home, CODEX_SQLITE_HOME: sqlite, TMPDIR: temporary });
        launch = await prepareAuditStartup({ profile: { ...profile, home }, executable: binary.executable,
          directory: join(cwd, 'startup-protection'), readOnlyRoot: profile.root,
          args: ['-c', `sqlite_home=${JSON.stringify(sqlite)}`, '-c', `log_dir=${JSON.stringify(logs)}`,
            'app-server'] });
      }
      result = await probe({ ...launch, cwd, signal: shutdown.signal, env });
      saved = profile.id === 'default' && (result.state === 'signed-in' || Boolean(await exists(join(profile.home, 'auth.json'))));
      if (!desktopOwner) await checkBinding();
    } catch (error) {
      preserve = error.code === 'SHUTDOWN_FAILED';
      throw error;
    } finally {
      if (held && !preserve && desktopOwner) {
        await withProfileOperation(store, profile.id, { waitMs: 5000, ...lockOptions }, async () => {
          try {
            if (result) {
              const owners = await readProfileOwners(profile.root);
              if (!owners.some(current => JSON.stringify(current) === JSON.stringify(desktopOwner)))
                throw new Error('Desktop reservation changed during the Codex account check. Check sign-in again.');
              await checkBinding();
            }
          } finally {
            await releaseProfileParticipant(profile.root, owner);
            await rm(cwd, { recursive: true });
          }
        });
      } else if (held && !preserve) await release(lock, owner);
      if (!preserve && !desktopOwner) await rm(cwd, { recursive: true });
    }
    observed.set(profile.id, { ...result, key, checkedAt: Date.now() });
    return { state: result.state, ...(result.accountLabel ? { accountLabel: result.accountLabel } : {}),
      ...(profile.id === 'default' ? { saved } : {}) };
  }

  return {
    check(name) {
      if (shutdown.signal.aborted) throw new Error('Xenoflux is stopping');
      if (!active.has(name)) active.set(name, inspect(name).finally(() => active.delete(name)));
      return active.get(name);
    },
    async observed(name, id) {
      const result = observed.get(id);
      if (!result) return null;
      try {
        if (result.key !== await scope(await select(name), await discoverCodexExecutable(terminalEnvironment))) return null;
        return { state: result.state, accountLabel: result.accountLabel,
          stale: Date.now() - result.checkedAt >= 5 * 60 * 1000 };
      } catch { return null; }
    },
    async close() {
      shutdown.abort();
      await Promise.allSettled(active.values());
    },
  };
}
