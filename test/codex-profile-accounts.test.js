import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { access, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { prepareNativeHome } from '../test-support/native-home-fixture.js';
import { registerHome, resolveHome } from '../src/homes.js';
import { Store } from '../src/profiles.js';
import { createEngineProvider } from '../src/ui-engine.js';
import { createCodexProfileAccounts } from '../src/codex-profile-accounts.js';
import { withProfileOperation } from '../src/desktop-instances.js';
import { acquire } from '../src/metadata.js';
import { readProfileOwners } from '../src/profile-reservations.js';

test('a named Codex account check isolates its runtime while Desktop keeps its reservation',
  { skip: process.platform !== 'darwin' }, async t => {
    const base = await realpath(await mkdtemp(join(tmpdir(), 'xfx-profile-accounts-')));
    t.after(() => rm(base, { recursive: true, force: true }));
    const executable = join(base, 'codex');
    await writeFile(executable, '#!/bin/sh\nexit 99\n', { mode: 0o700 });
    const store = new Store(join(base, 'store'));
    const { root, home } = await prepareNativeHome({ directory: join(base, 'profile'), executable, codexVersion: '0.153.4' });
    await registerHome(store, 'Named', root, { executable, version: '0.153.4' });
    await writeFile(join(home, 'auth.json'), '{}', { mode: 0o600 });
    const { profile } = await resolveHome(store, 'Named');
    const desktop = { kind: 'desktop-instance', runId: randomUUID(), host: hostname(),
      pid: process.pid, storePath: store.directory, profileId: profile.id };
    await acquire(join(root, '.run-lock'), desktop, true);
    let cwd;
    const processes = [{ pid: 123 }];
    const lockOptions = { lockPath: join(base, 'operation'), waitMs: 0 };
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    let otherOperation;
    const accounts = createCodexProfileAccounts(store, {
      defaultUserHome: base, lockOptions,
      terminalEnvironment: { PATH: base + ':/usr/bin:/bin' },
      async observeDesktopPeer(_store, plan, owner) {
        assert.equal(plan.home, home);
        assert.deepEqual(owner, desktop);
        return { status: 'running', processes };
      },
      async probe(launch) {
        cwd = launch.cwd;
        assert.ok(!cwd.startsWith(root + '/'));
        const [desktopOwner, probeOwner] = await readProfileOwners(root);
        assert.deepEqual(desktopOwner, desktop);
        assert.equal(probeOwner.kind, 'native-account-status');
        assert.equal(probeOwner.binding.cwd, cwd);
        assert.equal(launch.env.CODEX_HOME, join(cwd, 'codex-home'));
        assert.equal(await realpath(join(launch.env.CODEX_HOME, 'auth.json')), join(home, 'auth.json'));
        assert.equal(await realpath(join(launch.env.CODEX_HOME, 'config.toml')), join(home, 'config.toml'));
        assert.equal(launch.env.CODEX_SQLITE_HOME, join(cwd, 'sqlite'));
        assert.ok(launch.args.includes('sqlite_home=' + JSON.stringify(join(cwd, 'sqlite'))));
        assert.equal(launch.executable, '/usr/bin/sandbox-exec');
        otherOperation = withProfileOperation(store, randomUUID(), lockOptions, async () => {
          entered.resolve();
          await release.promise;
        });
        await Promise.race([entered.promise, otherOperation]);
        return { state: 'signed-in' };
      },
    });
    const temporary = process.env.TMPDIR;
    process.env.TMPDIR = join(root, 'tmp');
    try {
      assert.deepEqual(await accounts.check('Named'), { state: 'signed-in' });
      assert.deepEqual(await readProfileOwners(root), [desktop]);
      await assert.rejects(access(cwd), { code: 'ENOENT' });
    }
    finally {
      release.resolve();
      await otherOperation;
      if (temporary === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = temporary;
    }
  });

test('Profiles displays only account labels scoped to the selected Codex home and drops changed observations', async t => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'xfx-profile-accounts-')));
  const executable = join(base, 'codex');
  await writeFile(executable, '#!/bin/sh\nexit 99\n', { mode: 0o700 });
  const store = new Store(join(base, 'store'));
  const homes = {};
  for (const name of ['First', 'Second']) {
    const home = await prepareNativeHome({ directory: join(base, name), executable, codexVersion: '0.153.4' });
    await registerHome(store, name, home.root, { executable, version: '0.153.4' });
    await writeFile(join(home.home, 'auth.json'), '{}', { mode: 0o600 });
    homes[name] = home;
  }

  let checked = 0;
  const provider = createEngineProvider({ store, defaultUserHome: base, lockOptions: { lockPath: join(base, 'operation') },
    runContext: { terminalEnvironment: { PATH: base + ':/usr/bin:/bin' } },
    desktopSurface: { async list() { return { instances: [] }; } },
    observeClients: async () => ({ cli: { state: 'unknown', text: '' }, desktop: { state: 'unknown', text: '' } }),
    accountContext: { async probeCodexAccount({ env, executable: selectedExecutable }) {
      ++checked;
      const home = Object.values(homes).find(home => home.home === env.CODEX_HOME);
      assert.ok(home);
      assert.equal(selectedExecutable, executable);
      await access(join(home.root, '.run-lock', 'owner.json'));
      return { state: 'signed-in', accountLabel: home === homes.First ? 'first@example.test' : 'second@example.test' };
    } },
  });
  t.after(async () => { await provider.close(); await rm(base, { recursive: true, force: true }); });
  const card = async name => (await provider.profiles()).profiles.find(profile => profile.name === name);

  assert.equal((await card('First')).account, undefined);
  assert.equal(checked, 0, 'reading inventory does not start a native account check');
  for (const name of Object.keys(homes)) {
    const response = await provider.profileAccount({ name, client: 'codex' });
    assert.equal(response.state, 'signed-in');
    assert.deepEqual(response.accountUpdate, {
      account: { label: name.toLowerCase() + '@example.test', lastChecked: false },
      accountFinding: { state: 'signed-in', lastChecked: false },
    });
  }
  assert.deepEqual((await card('First')).account, { label: 'first@example.test', lastChecked: false });
  assert.deepEqual((await card('Second')).account, { label: 'second@example.test', lastChecked: false });
  await mkdir(join(homes.First.root, '.run-lock'), { mode: 0o700 });
  await assert.rejects(provider.profileAccount({ name: 'First', client: 'codex' }), /locked/);
  assert.equal((await card('First')).account.label, 'first@example.test');
  await writeFile(join(homes.First.home, 'auth.json'), '{"changed":true}');
  assert.equal((await card('First')).account, undefined);
  assert.equal((await card('Second')).account.label, 'second@example.test');
});
