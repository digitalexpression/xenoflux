// Reusable private task inputs. Saving, listing and restoring never start a
// client, run a command or change an earlier comparison.
import { execFile as execFileCallback } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { resolveAuditRepositoryCommit } from './audit-workspace.js';
import { privateDirectory, readJSON, record } from './metadata.js';
import { requestFromSpec, requestSpec } from './ui-runs.js';
import { UiError } from './ui-server.js';

const execFile = promisify(execFileCallback);
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SIDES = ['a', 'b'];
const SIDE_LABEL = { a: 'Left', b: 'Right' };
const UNSELECTED = 'unselected';
const titleOf = task => task.trim().split('\n', 1)[0].slice(0, 200);
const short = commit => commit.slice(0, 8);
const selectionOf = (request, side) => ({ sideId: side, name: request[side], ...(request.clients?.[side] ? { client: request.clients[side] } : {}),
  ...(request.advanced.program && (request.clients?.[side] ?? 'codex') === 'codex' ? { executable: request.advanced.program } : {}) });

function clearSide(request, side) {
  request[side] = '';
  request.execution[side] = {};
  delete request.clients?.[side];
  delete request.temporary?.[side];
}

/** Read one small root file from the pinned commit, never from the working tree. */
async function gitText(repository, ...args) {
  const { stdout } = await execFile('git', ['-C', repository, '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args], {
    encoding: 'utf8', timeout: 10000, maxBuffer: 1024 * 1024,
    env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0',
      GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1' } });
  return stdout;
}

const NODE_MANAGERS = [
  { lock: 'pnpm-lock.yaml', run: 'pnpm run', install: 'pnpm install --frozen-lockfile' },
  { lock: 'yarn.lock', run: 'yarn run', install: 'yarn install' },
  { lock: 'bun.lock', run: 'bun run', install: 'bun install --frozen-lockfile' },
  { lock: 'bun.lockb', run: 'bun run', install: 'bun install --frozen-lockfile' },
  { lock: 'package-lock.json', run: 'npm run', install: 'npm ci' },
];

/** Suggest commands the committed project already declares. Nothing is run or added. */
export async function suggestTaskChecks({ repository, commit } = {}) {
  let source, names;
  try {
    source = await resolveAuditRepositoryCommit(repository, commit);
    names = new Set((await gitText(source.repository, 'ls-tree', '--name-only', '--full-tree', '-z', source.commit)).split('\0'));
  } catch { throw new UiError(422, 'Couldn’t read that repository and commit. Check both fields, then try again.', 'task-source-unavailable'); }
  const read = name => names.has(name) ? gitText(source.repository, 'cat-file', 'blob', `${source.commit}:${name}`).catch(() => '') : '';
  const checks = [], setup = [];
  let manifest = null;
  try { manifest = JSON.parse(await read('package.json')); } catch { /* absent or not a JSON manifest */ }
  if (manifest && typeof manifest === 'object') {
    const manager = NODE_MANAGERS.find(({ lock }) => names.has(lock)) ?? { run: 'npm run', install: 'npm install' };
    for (const name of ['test', 'typecheck', 'lint', 'check', 'build']) {
      const script = manifest.scripts?.[name];
      if (typeof script === 'string' && script.trim() && !script.includes('no test specified'))
        checks.push({ name, command: `${manager.run} ${name}`, source: 'package.json' });
    }
    if (checks.length && [manifest.dependencies, manifest.devDependencies].some(value => value && Object.keys(value).length))
      setup.push({ name: 'install', command: manager.install, source: 'package.json' });
  }
  if (names.has('Cargo.toml')) checks.push({ name: 'cargo test', command: 'cargo test', source: 'Cargo.toml' });
  if (names.has('go.mod')) checks.push({ name: 'go test', command: 'go test ./...', source: 'go.mod' });
  if (names.has('pytest.ini') || (await read('pyproject.toml')).includes('pytest'))
    checks.push({ name: 'pytest', command: 'pytest', source: names.has('pytest.ini') ? 'pytest.ini' : 'pyproject.toml' });
  return { commit: source.commit, checks, setup };
}

export function createUiTasks({ store, runs }) {
  const directory = join(store.directory, 'ui-tasks');
  const summary = ({ id, revision, updatedAt, request }) => ({ id, revision, updatedAt, title: titleOf(request.task),
    repository: request.repository, commit: request.commit });

  async function read(id) {
    if (typeof id !== 'string' || !UUID.test(id)) throw new UiError(400, 'Choose a saved task.', 'invalid-task');
    let value;
    try {
      await privateDirectory(store.directory);
      await privateDirectory(directory);
      value = await readJSON(join(directory, `${id}.json`));
    } catch (error) {
      if (error.code === 'ENOENT') throw new UiError(404, 'This saved task was not found.', 'task-missing');
      throw new UiError(500, 'Couldn’t read this saved task. Its file has not been changed.', 'task-read-failed');
    }
    if (value?.schemaVersion !== 1 || value.id !== id || !Number.isSafeInteger(value.revision) || value.revision < 1
      || typeof value.updatedAt !== 'string' || typeof value.request?.task !== 'string' || !value.request.execution || !value.request.advanced || !Array.isArray(value.setup)
      || value.setup.some(row => !SIDES.includes(row?.sideId)) || SIDES.some(side => typeof value.request[side] !== 'string'))
      throw new UiError(500, 'Couldn’t read this saved task. Its file has not been changed.', 'task-read-failed');
    return value;
  }

  async function list() {
    let names;
    try {
      await privateDirectory(directory);
      names = (await readdir(directory)).filter(name => name.endsWith('.json') && UUID.test(name.slice(0, -5)));
    } catch (error) {
      if (error.code === 'ENOENT') return { tasks: [], unreadable: 0 };
      throw new UiError(500, 'Couldn’t read saved tasks.', 'task-read-failed');
    }
    const rows = await Promise.all(names.map(name => read(name.slice(0, -5)).then(summary, () => null)));
    const tasks = rows.filter(Boolean).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return { tasks, unreadable: rows.length - tasks.length };
  }

  async function locked(action) {
    const deadline = Date.now() + 5000;
    while (true) {
      try { return await store.withLock(action); }
      catch (error) {
        if (error instanceof UiError) throw error;
        if (!error.message.startsWith('Store is locked:')) throw new UiError(500, 'Couldn’t save this task.', 'task-save-failed');
        if (Date.now() >= deadline) throw new UiError(409, 'Local storage is busy. Try saving again.', 'task-busy');
        await delay(25);
      }
    }
  }

  /** Save validated inputs with an exact commit. Setup choices are optional and stay editable. */
  async function save({ id, revision, request: input } = {}) {
    let spec;
    const selected = SIDES.filter(side => typeof input?.[side] === 'string' && input[side].trim());
    try {
      const draft = { ...input, clients: { ...input?.clients }, execution: { ...input?.execution }, temporary: { ...input?.temporary } };
      for (const side of SIDES) if (!selected.includes(side)) { clearSide(draft, side); draft[side] = UNSELECTED; }
      ({ spec } = requestSpec(draft));
    } catch (error) { throw new UiError(400, error.message, 'invalid-task'); }
    let source;
    try { source = await resolveAuditRepositoryCommit(spec.repository, spec.revision); }
    catch { throw new UiError(422, 'Choose a Git repository and a commit it contains before saving.', 'task-source-unavailable'); }
    const request = requestFromSpec({ ...spec, repository: source.repository, revision: source.commit });
    request.task = input.task;
    request.criteria = input.criteria ?? '';
    for (const side of SIDES) if (!selected.includes(side)) clearSide(request, side);
    const setup = await runs.setupState(source.repository, selected.map(side => selectionOf(request, side)));
    return locked(async () => {
      const current = id === undefined ? null : await read(id);
      if (current && current.revision !== revision)
        throw new UiError(409, 'This saved task changed in another window. Reopen it before saving, or save a new task.', 'task-stale');
      await privateDirectory(directory, true);
      const now = new Date().toISOString();
      const value = { schemaVersion: 1, id: current?.id ?? randomUUID(), revision: (current?.revision ?? 0) + 1,
        createdAt: current?.createdAt ?? now, updatedAt: now, sourceHead: source.sourceHead, request, setup };
      await record(join(directory, `${value.id}.json`), value);
      return summary(value);
    });
  }

  // Advance only the settings metadata that matched immediately before this Start added trust.
  async function refreshTrust({ id, revision }, repository, changes) {
    await locked(async () => {
      const current = await read(id);
      if (current.revision !== revision || current.request.repository !== repository) return;
      let changed = false;
      for (const row of current.setup) {
        const update = changes.find(item => item.sideId === row.sideId && item.profileId === row.profileId);
        if (!update?.settings || !update.before || row.settings?.algorithm !== update.before.algorithm
          || row.settings.digest !== update.before.digest) continue;
        row.settings = update.settings;
        changed = true;
      }
      if (changed) await record(join(directory, `${id}.json`), current);
    });
  }

  /** Prefill a new comparison and report what moved since the inputs were captured. */
  async function draft({ run, task }) {
    let source;
    if (task !== undefined) {
      const saved = await read(task);
      source = { ...saved, title: titleOf(saved.request.task), savedAt: saved.updatedAt, kind: 'task',
        origin: { task: { id: saved.id, revision: saved.revision } } };
    } else source = { ...await runs.runInputs(run), kind: 'run' };
    const request = structuredClone(source.request), changes = [], missing = [];
    const data = await store.read();
    const setupOf = side => source.setup.find(row => row.sideId === side);
    for (const side of SIDES) {
      const name = request[side];
      if (!name || name.toLowerCase() === 'default') continue;
      const profileId = setupOf(side)?.profileId;
      const current = data.profiles.find(profile => profileId ? profile.id === profileId
        : profile.name === name && (profile.client ?? 'codex') === (request.clients?.[side] ?? 'codex'));
      if (!current) {
        missing.push({ kind: 'profile', side, text: `${SIDE_LABEL[side]}: ${name} is no longer available. Choose another profile.` });
        clearSide(request, side);
      } else if (current.name !== name) {
        changes.push({ kind: 'profile-renamed', side, text: `${SIDE_LABEL[side]}: ${name} is now named ${current.name}.` });
        request[side] = current.name;
      }
    }
    const { repository, commit } = request;
    const head = await resolveAuditRepositoryCommit(repository, 'HEAD').catch(() => null);
    if (!head) missing.push({ kind: 'repository', text: `The repository at ${repository} can’t be read. Choose its current location.` });
    else {
      const pinned = await resolveAuditRepositoryCommit(repository, commit).catch(() => null);
      if (!pinned) missing.push({ kind: 'commit', text: `Commit ${short(commit)} is no longer in this repository. Choose another commit.` });
      else if (head.sourceHead !== (source.sourceHead ?? commit))
        changes.push({ kind: 'head', text: `HEAD is now ${short(head.sourceHead)}. These inputs are pinned to the original commit ${short(commit)}.` });
      const sides = SIDES.filter(side => request[side]);
      for (const now of await runs.setupState(head.repository, sides.map(side => selectionOf(request, side)))) {
        const before = setupOf(now.sideId)?.settings, label = `${SIDE_LABEL[now.sideId]}: ${request[now.sideId]}`;
        if (!before || !now.settings || before.algorithm !== now.settings.algorithm)
          changes.push({ kind: 'profile-unchecked', side: now.sideId, text: `${label} may have changed. Its earlier settings can’t be compared.` });
        else if (before.digest !== now.settings.digest)
          changes.push({ kind: 'profile', side: now.sideId, text: `${label} settings files have changed since then.` });
      }
    }
    return { source: { kind: source.kind, title: source.title, savedAt: source.savedAt, ...(source.kind === 'run' ? { href: `/runs/${source.origin.run}` } : {}) },
      request: { ...request, origin: source.origin }, changes, missing };
  }

  return { read, list, save, draft, refreshTrust };
}
