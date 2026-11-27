import test from 'node:test';
import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, realpath, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readDesktopRoots, validDurableRootIdentity } from '../src/desktop-root-identity.js';

const uuids = ['00000000-0000-4000-8000-00000000000A', '00000000-0000-4000-8000-00000000000B'];

async function roots(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "xfx roots ' ")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'codex-home');
  await mkdir(home, { mode: 0o700 });
  return [root, home];
}

test('Desktop identity captures exact inodes and the UUID of each bound directory', async t => {
  const paths = await roots(t);
  const actual = await readDesktopRoots(...paths, async incoming => {
    assert.deepEqual(incoming, paths);
    return uuids;
  });
  const stats = await Promise.all(paths.map(path => lstat(path, { bigint: true })));
  assert.deepEqual(actual.rootIdentity, stats.map(({ dev, ino }) => [Number(dev), Number(ino)]));
  assert.deepEqual(actual.durableRootIdentity, stats.map(({ ino }, index) => ({ volumeUuid: uuids[index].toLowerCase(), inode: ino.toString() })));
});

test('Desktop identity refuses malformed volume evidence and directories replaced during inspection', async t => {
  const paths = await roots(t);
  for (const volumes of [null, uuids.slice(0, 1), ['invalid', uuids[1]], [...uuids, uuids[1]]]) {
    await assert.rejects(readDesktopRoots(...paths, async () => volumes), /volume identity unavailable/);
  }
  const [, home] = paths;
  await assert.rejects(readDesktopRoots(...paths, async () => {
    await rename(home, `${home}-old`);
    await mkdir(home, { mode: 0o700 });
    return uuids;
  }), /roots changed during identity inspection/);
});

test('Foundation returns matching volume UUIDs for both private fixture directories', { skip: process.platform !== 'darwin' }, async t => {
  const paths = await roots(t);
  const identity = await readDesktopRoots(...paths);
  assert.ok(validDurableRootIdentity(identity.durableRootIdentity));
  assert.equal(identity.durableRootIdentity[0].volumeUuid, identity.durableRootIdentity[1].volumeUuid);
});
