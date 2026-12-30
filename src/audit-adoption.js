import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { readAuditRecord } from './audit-experiment-store.js';
import { localWorkspaceGit as git, inspectRetainedAuditWorkspace, resolveAuditRepositoryCommit } from './audit-workspace.js';
import { captureAuditWorkspacePatch, IMPLEMENTATION_PATCH_BASIS, projectAuditWorkspacePatch } from './audit-workspace-patch.js';
import { privateDirectory } from './metadata.js';
import { UiError } from './ui-server.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const maxPatch = 64 * 1024 * 1024;
const invalid = message => new UiError(422, message, 'adoption-unavailable');
const stale = () => new UiError(409, 'The code adoption preview changed. Preview the action again.', 'adoption-stale');

async function readOriginal(path, limit) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await file.stat();
    if (!before.isFile() || before.nlink !== 1 || before.uid !== process.getuid()
      || (before.mode & 0o077) || before.size > limit) throw invalid('A retained snapshot original is unsafe.');
    const bytes = Buffer.alloc(before.size);
    for (let offset = 0; offset < bytes.length;) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw invalid('A retained snapshot original is incomplete.');
      offset += bytesRead;
    }
    const after = await file.stat();
    if (after.size !== before.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs)
      throw invalid('A retained snapshot original changed during inspection.');
    return bytes;
  } finally { await file.close(); }
}

async function snapshot(artifacts, label, directory, expected) {
  const metadata = JSON.parse((await readOriginal(join(artifacts, label + '.json'), 64 * 1024 * 1024)).toString('utf8'));
  const patch = await readOriginal(join(artifacts, label + '.patch'), maxPatch);
  const patchHash = sha(patch);
  if (metadata.schemaVersion !== 1 || metadata.kind !== 'audit-workspace-snapshot' || metadata.label !== label
    || metadata.directory !== directory || !Array.isArray(metadata.files)
    || metadata.patchBytes !== patch.length || metadata.patchSha256 !== patchHash
    || metadata.fingerprint !== expected || sha(JSON.stringify({ patchHash, records: metadata.files })) !== expected)
    throw invalid('A retained snapshot original does not match the comparison.');
  if (metadata.files.some(file => file?.oldMode === '160000' || file?.newMode === '160000'))
    throw invalid('Code adoption does not support Git submodule changes.');
  return { metadata, patch };
}

async function workspaceDrift(artifacts, directory, expected, end, files) {
  const label = expected === end ? 'task-end' : 'after-checks';
  const original = await snapshot(artifacts, label, directory, expected).catch(() => null);
  const changed = new Set();
  if (original) {
    const previous = new Map(original.metadata.files.map(file => [file.path, JSON.stringify(file)]));
    for (const file of files) {
      if (previous.get(file.path) !== JSON.stringify(file)) changed.add(file.path);
      previous.delete(file.path);
    }
    for (const path of previous.keys()) changed.add(path);
  }
  const paths = [...changed].slice(0, 3).map(path => JSON.stringify(path.slice(0, 160))).join(', ');
  return invalid('The retained workspace changed since capture. ' + (paths ? 'Changed paths include ' + paths + '. ' : '')
    + 'Check for edits or hidden files before trying again.');
}

const diffArgs = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-color', '--src-prefix=a/', '--dst-prefix=b/'];
const gitText = async (directory, ...args) => (await git(directory, ...args)).toString('utf8').trim();
const patchBetween = (directory, before, after, env) => git(directory, ...diffArgs,
  '--binary', '--full-index', '--unified=8', before, after, '--', { env, maxBuffer: maxPatch });
async function changedPaths(directory, before, after, env) {
  const names = await git(directory, ...diffArgs, '--name-only', '-z', before, after, '--', { env, maxBuffer: maxPatch });
  return names.toString('utf8').split('\0').filter(Boolean);
}

async function applyToTree(directory, base, patch, env, threeWay = false) {
  await git(directory, 'read-tree', base, { env });
  if (patch.length) await git(directory, 'apply', '--cached', '--binary', '--whitespace=nowarn',
    ...(threeWay ? ['--3way'] : []), '-', { env, input: patch });
  return gitText(directory, 'write-tree', { env });
}

async function checkBranch(repository, branch) {
  if (typeof branch !== 'string' || branch.length > 200 || !/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(branch)
    || branch.startsWith('refs/')) throw invalid('Enter a new Git branch name.');
  const ref = 'refs/heads/' + branch;
  await git(repository, 'check-ref-format', '--branch', branch).catch(() => { throw invalid('Enter a valid Git branch name.'); });
  const branches = (await git(repository, 'for-each-ref', '--format=%(refname)', 'refs/heads/')).toString('utf8').split('\n').filter(Boolean);
  const worktrees = (await git(repository, 'worktree', 'list', '--porcelain', '-z')).toString('utf8').split('\0');
  // A new loose ref can shadow a packed ref on case-insensitive filesystems.
  const target = ref.toLowerCase();
  const checkedOut = worktrees.filter(field => field.startsWith('branch ')).map(field => field.slice(7));
  if ([...branches, ...checkedOut].some(name => {
    const current = name.toLowerCase();
    return current === target || current.startsWith(target + '/') || target.startsWith(current + '/');
  }))
    throw invalid('That Git branch already exists or is checked out. Choose a new branch name.');
  return ref;
}

// Test the transfer in both directions. The original task delta must apply to
// the pinned source, and applying only the setup delta afterward must recreate
// task-end exactly. Line conflicts or dependencies on setup fail closed.
async function prepareTransfer({ scratch, env, baseTree, setupTree, endTree, isolated, end }) {
  // Capture used the task-end .gitattributes to format diff hunk headers.
  const agentPatch = await patchBetween(scratch, setupTree, endTree, { ...env, GIT_ATTR_SOURCE: endTree });
  if (agentPatch.length !== isolated.isolatedPatchBytes || sha(agentPatch) !== isolated.isolatedPatchSha256)
    throw invalid('The isolated code changes do not match the retained originals.');
  if (!agentPatch.length) throw invalid('There are no verified code changes to adopt.');
  let adoptedTree;
  try {
    adoptedTree = await applyToTree(scratch, baseTree, agentPatch, env, setupTree !== baseTree);
    const setupPatch = await patchBetween(scratch, baseTree, setupTree, env);
    const replay = await applyToTree(scratch, adoptedTree, setupPatch, env, true);
    if (replay !== endTree || adoptedTree === baseTree) throw new Error('Unproven transfer');
  } catch {
    throw invalid('The code changes depend on, overlap with, or conflict with setup changes. Adopt them manually from the retained evidence.');
  }
  const bytes = await patchBetween(scratch, baseTree, adoptedTree, env);
  const display = captureAuditWorkspacePatch(bytes, { fingerprint: end.fingerprint, patchSha256: sha(bytes) }, {
    sourceBaselineCommit: isolated.sourceBaseline.commit, sourceBaselineTree: baseTree, baselineFingerprint: end.baselineFingerprint,
  });
  if (display.status !== 'available' || !Buffer.from(display.text).equals(bytes) || bytes.includes(Buffer.from('\nGIT binary patch\n')))
    throw invalid('The verified transfer cannot be previewed as an exact, safe text patch.');
  if (await applyToTree(scratch, baseTree, bytes, env) !== adoptedTree)
    throw invalid('The preview patch did not recreate the intended tree.');
  return { tree: adoptedTree, patch: display.text, files: await changedPaths(scratch, baseTree, adoptedTree, env) };
}

async function publishBranch({ scratch, env, repository, branch, baseCommit, baseTree, tree }) {
  const ref = await checkBranch(repository, branch);
  const commit = await gitText(scratch, 'commit-tree', tree, '-p', baseCommit, { env: {
    ...env, GIT_AUTHOR_NAME: 'Xenoflux', GIT_AUTHOR_EMAIL: 'xenoflux@localhost',
    GIT_COMMITTER_NAME: 'Xenoflux', GIT_COMMITTER_EMAIL: 'xenoflux@localhost',
  }, input: 'Adopt verified Xenoflux code changes\n' });
  const objects = await git(scratch, 'rev-list', '--objects', '--no-object-names', tree, '^' + baseTree, { env });
  const pack = await git(scratch, 'pack-objects', '--stdout', { env, input: Buffer.concat([Buffer.from(commit + '\n'), objects]),
    maxBuffer: maxPatch * 2 });
  await git(repository, 'unpack-objects', '-q', { input: pack });
  if (await gitText(repository, 'rev-parse', commit + '^{tree}', commit + '^') !== tree + '\n' + baseCommit)
    throw invalid('The Git repository did not receive the verified commit.');
  await checkBranch(repository, branch);
  await git(repository, 'update-ref', '--no-deref', ref, commit, '0'.repeat(commit.length)).catch(() => { throw stale(); });
  return { action: 'branch', branch, commit };
}

/** Adoption is bound to an existing local run via the comparison resolver. */
export function createAuditAdoption({ store, loadRun, reportsRoot }) {
  const previews = new Map();

  async function prepare({ ref, side, action, branch }, operation) {
    if (!['a', 'b'].includes(side) || !['inspect', 'export', 'branch'].includes(action)) throw invalid('Choose a comparison side and code action.');
    const id = await loadRun(ref, side);
    if (!id) throw invalid('This comparison has no verified local run originals.');
    const run = await readAuditRecord(store, id);
    const { state, record, report } = run;
    const source = record.baseline, end = report?.workspace?.taskEnd;
    if (!run.finalized || record.kind !== 'audit-experiment-run' || record.profile?.sideId !== side
      || state.workspace?.active !== false || state.status === 'recovery-required' || !source
      || !oid.test(source.commit) || !oid.test(source.tree) || end?.captureComplete !== true || end?.timing !== 'task-end')
      throw invalid('This run has no verified task-end snapshot.');
    const owned = state.workspace;
    if (!owned.directory || owned.owner?.experimentId !== record.experimentId || owned.owner?.runId !== id
      || report.sourceWorkspace?.sourceCommit !== source.commit || report.sourceWorkspace?.sourceTree !== source.tree)
      throw invalid('The retained workspace does not match the source baseline.');

    const artifacts = join(run.directory, 'artifacts');
    await privateDirectory(artifacts);
    const pinned = await resolveAuditRepositoryCommit(source.repository, source.commit, { localOnly: true });
    const repository = pinned.repository;
    if (repository !== source.repository || pinned.commit !== source.commit
      || await gitText(repository, 'rev-parse', source.commit + '^{tree}') !== source.tree)
      throw invalid('The original repository or pinned source tree is unavailable.');
    const common = await realpath(await gitText(repository, 'rev-parse', '--path-format=absolute', '--git-common-dir'));
    const repoInfo = await lstat(common);
    if (action === 'branch') await checkBranch(repository, branch);
    const scratch = await mkdtemp(join(await realpath(tmpdir()), 'xfx-adopt-'));
    try {
      await git(scratch, 'init', '--bare', '--template=', '--object-format=' + (source.commit.length === 64 ? 'sha256' : 'sha1'));
      const env = { GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(join(common, 'objects')), GIT_INDEX_FILE: join(scratch, 'transfer-index') };
      const retained = await lstat(owned.directory).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
      const expectedFingerprint = owned.finalFingerprint ?? end.fingerprint;
      const workspace = retained ? await inspectRetainedAuditWorkspace(owned.directory, {
        owner: owned.owner, expectedFingerprint, scratch, objects: join(scratch, 'objects'),
      }).catch(async error => {
        if (error.code !== 'workspace-changed') throw error;
        throw await workspaceDrift(artifacts, owned.directory, expectedFingerprint, end.fingerprint, error.files);
      }) : null;
      const before = await snapshot(artifacts, 'before-task', owned.directory, end.baselineFingerprint);
      const after = await snapshot(artifacts, 'task-end', owned.directory, end.fingerprint);
      if (end.patchSha256 !== after.metadata.patchSha256) throw invalid('Task-end patch digest does not match the comparison.');
      const isolated = projectAuditWorkspacePatch(end.patchContent, {
        taskEndFingerprint: end.fingerprint, baselineFingerprint: end.baselineFingerprint,
        sourcePatchSha256: end.patchSha256, sourceBaselineCommit: source.commit, sourceBaselineTree: source.tree,
        captureComplete: true, timing: 'task-end',
      });
      if (isolated?.basis !== IMPLEMENTATION_PATCH_BASIS || !isolated.isolatedPatchSha256)
        throw invalid('The original evidence cannot separate setup from the agent’s changes.');
      const setupTree = await applyToTree(scratch, source.tree, before.patch, env);
      const endTree = await applyToTree(scratch, source.tree, after.patch, env);
      if (setupTree !== before.metadata.trackedTree || setupTree !== isolated.postSetupTree || endTree !== isolated.taskEndTree)
        throw invalid('The retained originals did not recreate the frozen trees.');
      const transfer = action === 'inspect'
        ? { patch: isolated.text ?? '', files: await changedPaths(scratch, setupTree, endTree, env), tree: endTree,
          ...(isolated.status === 'omitted' ? { unavailable: isolated.reason === 'no-changes' ? 'There are no verified code changes.'
            : 'Text preview is unavailable for these changes. Open the retained workspace to inspect the files.' } : {}) }
        : await prepareTransfer({ scratch, env, baseTree: source.tree, setupTree, endTree, isolated, end });
      return await operation({ ...transfer, repository, workspace, baseCommit: source.commit, baseTree: source.tree,
        action, branch: action === 'branch' ? branch : null, scratch, env,
        identity: JSON.stringify([id, common, repoInfo.dev, repoInfo.ino, workspace, end.fingerprint,
          end.baselineFingerprint, transfer.tree, sha(transfer.patch)]),
      });
    } finally { await rm(scratch, { recursive: true, force: true }); }
  }

  async function perform(request, callback) {
    try { return await prepare(request, callback); }
    catch (error) {
      if (error instanceof UiError) throw error;
      throw invalid('The retained originals, workspace, or pinned repository could not be verified.');
    }
  }

  return {
    async preview(request = {}) {
      return perform(request, ({ repository, workspace, baseCommit, action, branch, patch, files, identity, unavailable }) => {
        const previewToken = action === 'inspect' ? null : randomUUID();
        const exportPath = action === 'export' ? join(reportsRoot, 'xenoflux-' + previewToken, 'changes.patch') : null;
        if (previewToken) {
          if (previews.size >= 128) previews.delete(previews.keys().next().value);
          previews.set(previewToken, { request: { ref: request.ref, side: request.side, action, branch }, identity, exportPath, at: Date.now() });
        }
        return { repository, workspace, baseCommit, files, patch, action, branch, exportPath, previewToken,
          ...(unavailable ? { unavailable } : {}) };
      });
    },
    async apply({ previewToken } = {}) {
      const saved = previews.get(previewToken);
      if (!saved) throw stale();
      previews.delete(previewToken);
      if (Date.now() - saved.at > 15 * 60_000) throw stale();
      return perform(saved.request, async current => {
        if (current.identity !== saved.identity) throw stale();
        if (current.action === 'branch') return publishBranch(current);
        const folder = dirname(saved.exportPath);
        try {
          await mkdir(reportsRoot, { recursive: true, mode: 0o700 });
          if (await realpath(reportsRoot) !== reportsRoot) throw invalid('Choose a reports folder without symbolic links.');
          await mkdir(folder, { mode: 0o700 });
          await privateDirectory(folder);
          const file = await open(saved.exportPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
          try {
            await file.writeFile(current.patch);
            await file.sync();
          } catch (error) {
            await rm(saved.exportPath);
            throw error;
          } finally { await file.close(); }
        } catch (error) {
          if (error instanceof UiError) throw error;
          throw invalid('Could not save the patch in the reports folder. Check the folder permissions and preview again.');
        }
        return { action: 'export', patchPath: saved.exportPath };
      });
    },
  };
}
