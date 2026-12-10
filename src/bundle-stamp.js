// Display reads of installed app bundles. A full bundle verification (deep
// codesign, executable and asar hashes) costs seconds of CPU, so display reads
// reuse the last result while the bundle's current filesystem metadata is
// unchanged and the result is younger than maxAgeMs. An install, update or
// replacement changes the stamp and re-verifies at once. Operations (open,
// focus, close, recovery) keep calling their own fresh inspection.
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';

async function stamp(path) {
  try {
    const info = await lstat(path, { bigint: true });
    return [path, `${info.dev}:${info.ino}:${info.mode}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`];
  } catch (error) { return [path, error.code ?? 'unavailable']; }
}

/** Metadata of the bundle locations a verification depends on. */
export async function bundleStamp(appPath) {
  const contents = join(appPath, 'Contents');
  const paths = [appPath, contents, join(contents, 'Info.plist'), join(contents, 'MacOS'), join(contents, 'Resources', 'app.asar'),
    join(contents, '_CodeSignature'), join(contents, '_CodeSignature', 'CodeResources'), join(contents, 'Frameworks')];
  try { for (const name of (await readdir(join(contents, 'MacOS'))).sort().slice(0, 50)) paths.push(join(contents, 'MacOS', name)); }
  catch { /* A missing executable folder is part of the stamp above. */ }
  return JSON.stringify(await Promise.all(paths.map(stamp)));
}

/**
 * Wrap `inspect(key)` so concurrent and repeated display reads share one
 * verification per unchanged stamp. Failures are never cached, and a result
 * whose stamp changed during inspection is returned but not kept.
 */
export function memoizeByStamp(inspect, { stampOf, maxAgeMs = 10 * 60_000, now = Date.now }) {
  const entries = new Map();
  return async (key, { fresh = false } = {}) => {
    const current = await stampOf(key);
    let entry = entries.get(key);
    if (fresh || !entry || entry.stamp !== current || now() - entry.at >= maxAgeMs) {
      entry = { stamp: current, at: now(), promise: Promise.resolve().then(() => inspect(key)) };
      entries.set(key, entry);
      const pending = entry;
      pending.promise.then(async () => { if (await stampOf(key) !== current && entries.get(key) === pending) entries.delete(key); },
        () => { if (entries.get(key) === pending) entries.delete(key); });
    }
    return structuredClone(await entry.promise);
  };
}
