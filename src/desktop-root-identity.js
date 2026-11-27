import { execFile as nodeExecFile } from 'node:child_process';
import { lstat, realpath } from 'node:fs/promises';
import { promisify } from 'node:util';

const execFile = promisify(nodeExecFile);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const validUuid = value => typeof value === 'string' && value.length === 36 && uuid.test(value);
const volumeUuidScript = `
ObjC.import('Foundation');
function run(paths) {
  return JSON.stringify(paths.map(path => {
    const value = Ref();
    const url = $.NSURL.fileURLWithPath($(path));
    if (!url.getResourceValueForKeyError(value, $.NSURLVolumeUUIDStringKey, null))
      throw Error('Volume UUID unavailable');
    return ObjC.unwrap(value[0]);
  }));
}`;

async function readVolumeUuids(paths) {
  try {
    const { stdout, stderr } = await execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', volumeUuidScript, ...paths], {
      encoding: 'utf8', maxBuffer: 4096, timeout: 5000,
    });
    return stderr ? null : JSON.parse(stdout);
  } catch { return null; }
}

async function privateRoots(paths) {
  const uid = BigInt(process.getuid());
  return Promise.all(paths.map(async path => {
    const info = await lstat(path, { bigint: true });
    if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== uid || (info.mode & 0o077n)
      || await realpath(path) !== path) throw new Error(`Expected a private directory: ${path}`);
    return info;
  }));
}

export async function readDesktopRoots(nativeRoot, home, volumeUuids = readVolumeUuids) {
  const paths = [nativeRoot, home];
  const before = await privateRoots(paths);
  const volumes = await volumeUuids(paths);
  if (!Array.isArray(volumes) || volumes.length !== paths.length || !paths.every((_, index) => validUuid(volumes[index])))
    throw new Error('Desktop profile volume identity unavailable; preserving its reservation');
  const after = await privateRoots(paths);
  if (before.some(({ dev, ino }, index) => dev !== after[index].dev || ino !== after[index].ino))
    throw new Error('Desktop profile roots changed during identity inspection; preserving its reservation');
  return {
    rootIdentity: after.map(({ dev, ino }) => [Number(dev), Number(ino)]),
    durableRootIdentity: after.map(({ ino }, index) => ({ volumeUuid: volumes[index].toLowerCase(), inode: String(ino) })),
  };
}

export function validDurableRootIdentity(identity) {
  return Array.isArray(identity) && identity.length === 2 && identity.every(root => validUuid(root?.volumeUuid)
    && typeof root.inode === 'string' && /^[1-9]\d{0,19}$/.test(root.inode));
}

export function sameDurableRootIdentity(saved, current) {
  return saved.every((root, index) => root.volumeUuid.toLowerCase() === current[index].volumeUuid && root.inode === current[index].inode);
}
