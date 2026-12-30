import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createAuditAdoption } from '../src/audit-adoption.js';
import { createExperiment, createExperimentRun, finalizeAuditRecord, writeAuditState } from '../src/audit-experiment-store.js';
import { authorizeAuditWorkspaceParent, createAuditWorkspace, inspectAuditRepository, setAuditWorkspaceActive, snapshotAuditWorkspace } from '../src/audit-workspace.js';
import { Store } from '../src/profiles.js';

const git = (directory, ...args) => execFileSync('git', ['-C', directory, ...args], { encoding: 'utf8' }).trimEnd();
const lines = Array.from({ length: 19 }, (_, i) => 'line ' + i).join('\n');
const sourceText = 'setup=original\n' + lines + '\nquota=broken\n';
const setupText = sourceText.replace('setup=original', 'setup=temporary');
const taskText = setupText.replace('quota=broken', 'quota=correct');
const expected = sourceText.replace('quota=broken', 'quota=correct');

async function fixture(t, { source = sourceText, start = setupText, end = taskText, attributes } = {}) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'xfx-adoption-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repository = join(root, 'source'), store = new Store(join(root, 'store')), reportsRoot = join(root, 'reports');
  await mkdir(repository);
  await mkdir(store.directory, { mode: 0o700 });
  git(repository, 'init', '-q', '-b', 'main');
  git(repository, 'config', 'user.name', 'Fixture');
  git(repository, 'config', 'user.email', 'fixture@example.com');
  await writeFile(join(repository, 'app.txt'), source);
  if (attributes) await writeFile(join(repository, '.gitattributes'), attributes);
  await writeFile(join(repository, 'notes.txt'), 'original\n');
  git(repository, 'add', '.');
  git(repository, 'commit', '-qm', 'Pinned source');
  const baseline = await inspectAuditRepository(repository);
  const experiment = await createExperiment(store, { spec: {}, task: 'Fix quota', profiles: [] });
  const run = await createExperimentRun(store, { experimentId: experiment.id, profile: { sideId: 'a' }, baseline });
  const owner = { experimentId: experiment.id, runId: run.id };
  const directory = join(run.directory, 'workspace'), outputDirectory = join(run.directory, 'artifacts');
  await mkdir(outputDirectory, { mode: 0o700 });
  await authorizeAuditWorkspaceParent({ baseDirectory: join(store.directory, 'audits'), parentDirectory: run.directory, owner });
  await createAuditWorkspace({ repository, commit: baseline.commit, expectedTree: baseline.tree, directory, owner });
  await writeFile(join(directory, 'app.txt'), start);
  const before = await snapshotAuditWorkspace({ directory, outputDirectory, owner, label: 'before-task', retainTrackedTree: true });
  await writeFile(join(directory, 'app.txt'), end);
  const after = await snapshotAuditWorkspace({ directory, outputDirectory, owner, label: 'task-end', postSetupSnapshot: before,
    verifiedTaskEnd: true, baselineFingerprint: before.fingerprint });
  await setAuditWorkspaceActive({ directory, owner, active: false });
  await writeAuditState(store, run.id, { status: 'complete', workspace: { directory, active: false, finalFingerprint: after.fingerprint, owner } });
  await finalizeAuditRecord(store, run.id, {
    sourceWorkspace: { directory, sourceCommit: baseline.commit, sourceTree: baseline.tree },
    workspace: { taskEnd: { captureComplete: true, timing: 'task-end', fingerprint: after.fingerprint,
      baselineFingerprint: before.fingerprint, patchSha256: after.patchSha256, patchContent: after.patchContent } },
  });
  const adoption = createAuditAdoption({ store, reportsRoot, loadRun: async (ref, side) => ref === 'comparison' && side === 'a' ? run.id : null });
  return { repository, baseline, directory, outputDirectory, reportsRoot, adoption,
    preview: (action, branch) => adoption.preview({ ref: 'comparison', side: 'a', action, branch }) };
}

test('retained inspection, patch export and new branch preserve source checkout, index and setup-only edits', async t => {
  const f = await fixture(t);
  const { repository, baseline, preview, adoption } = f;
  await writeFile(join(repository, 'notes.txt'), 'staged\n');
  git(repository, 'add', 'notes.txt');
  await writeFile(join(repository, 'app.txt'), 'unsaved\n');
  const index = await readFile(join(repository, '.git', 'index'));
  const inspect = await preview('inspect');
  assert.equal(inspect.workspace, f.directory);
  assert.deepEqual(inspect.files, ['app.txt']);
  assert.equal(inspect.previewToken, null);
  const save = await preview('export');
  await assert.rejects(stat(f.reportsRoot), { code: 'ENOENT' });
  assert.match(save.patch, /^[-+]quota=/m);
  assert.doesNotMatch(save.patch, /setup=temporary/);
  const { patchPath } = await adoption.apply({ previewToken: save.previewToken });
  assert.equal(await readFile(patchPath, 'utf8'), save.patch);
  assert.equal((await stat(patchPath)).mode & 0o777, 0o600);
  await assert.rejects(adoption.apply({ previewToken: save.previewToken }), { code: 'adoption-stale' });
  const create = await preview('branch', 'adopt/quota');
  const { commit } = await adoption.apply({ previewToken: create.previewToken });
  assert.equal(git(repository, 'rev-parse', 'adopt/quota'), commit);
  assert.equal(git(repository, 'rev-parse', 'adopt/quota^'), baseline.commit);
  assert.equal(git(repository, 'show', 'adopt/quota:app.txt') + '\n', expected);
  assert.equal(git(repository, 'symbolic-ref', 'HEAD'), 'refs/heads/main');
  assert.equal(await readFile(join(repository, 'app.txt'), 'utf8'), 'unsaved\n');
  assert.deepEqual(await readFile(join(repository, '.git', 'index')), index);
});

test('adoption respects the captured diff driver even after workspace cleanup', async t => {
  const source = ['<?php', 'class Foo {', '    public function bar() {',
    ...Array(12).fill('        // Existing context'), '        return 0;', '    }', '}', ''].join('\n');
  const end = source.replace('return 0', 'return 1');
  const { preview, adoption, directory, repository } = await fixture(t, {
    source, start: source, end, attributes: 'app.txt diff=php\n',
  });
  assert.match((await preview('inspect')).patch, /@@ .*public function bar/);
  await rm(directory, { recursive: true });
  const save = await preview('export');
  const { patchPath } = await adoption.apply({ previewToken: save.previewToken });
  git(repository, 'apply', '--check', patchPath);
  const create = await preview('branch', 'adopt/php');
  const { commit } = await adoption.apply({ previewToken: create.previewToken });
  assert.equal(git(repository, 'show', commit + ':app.txt') + '\n', end);
  assert.equal(git(repository, 'status', '--porcelain'), '');
});

test('rejects overlapping setup changes that make the agent transfer ambiguous', async t => {
  const f = await fixture(t, { start: sourceText.replace('quota=broken', 'quota=setup'), end: expected });
  assert.match((await f.preview('inspect')).patch, /quota=setup/);
  await assert.rejects(f.preview('export'), /conflict with setup/);
  await assert.rejects(f.preview('branch', 'adopt/fix'), /conflict with setup/);
});

test('rechecks workspace, originals and branch availability at apply', async t => {
  const f = await fixture(t);
  await assert.rejects(f.preview('branch', 'HEAD'), /valid Git branch/);
  let preview = await f.preview('branch', 'adopt/fix');
  git(f.repository, 'branch', 'adopt/fix');
  await assert.rejects(f.adoption.apply({ previewToken: preview.previewToken }), /already exists/);
  preview = await f.preview('export');
  await writeFile(join(f.directory, 'app.txt'), 'later edit\n');
  await assert.rejects(f.adoption.apply({ previewToken: preview.previewToken }), { code: 'adoption-unavailable' });
  await writeFile(join(f.directory, 'app.txt'), taskText);
  preview = await f.preview('export');
  await writeFile(join(f.outputDirectory, 'task-end.patch'), 'tampered');
  await assert.rejects(f.adoption.apply({ previewToken: preview.previewToken }), /does not match/);
  await assert.rejects(stat(f.reportsRoot), { code: 'ENOENT' });
});

test('retained originals permit transfer after workspace cleanup, and a missing original blocks it', async t => {
  const f = await fixture(t);
  await rm(f.directory, { recursive: true });
  assert.equal((await f.preview('inspect')).workspace, null);
  const preview = await f.preview('export');
  await rm(join(f.outputDirectory, 'before-task.patch'));
  await assert.rejects(f.adoption.apply({ previewToken: preview.previewToken }), { code: 'adoption-unavailable' });
});

test('packed branch names and their prefixes cannot be shadowed by case variants', async t => {
  const { repository, baseline, preview, adoption } = await fixture(t);
  const pending = await preview('branch', 'NewFix');
  git(repository, 'branch', 'newfix');
  git(repository, 'branch', 'topic/child');
  git(repository, 'pack-refs', '--all');
  const refs = git(repository, 'show-ref');
  for (const name of ['Main', 'MAIN/child', 'Topic'])
    await assert.rejects(preview('branch', name), /already exists/);
  await assert.rejects(adoption.apply({ previewToken: pending.previewToken }), /already exists/);
  assert.equal(git(repository, 'show-ref'), refs);
  assert.equal(git(repository, 'rev-parse', 'HEAD'), baseline.commit);
  assert.equal(git(repository, 'status', '--porcelain'), '');
});

test('hidden workspace edits are identified and refused before patch export', async t => {
  const f = await fixture(t);
  await writeFile(join(f.directory, '.DS_Store'), 'finder metadata');
  await assert.rejects(f.preview('export'), /workspace changed.*\.DS_Store/);
  await assert.rejects(stat(f.reportsRoot), { code: 'ENOENT' });
});

test('exports are private even when the reports directory is readable by others', async t => {
  const f = await fixture(t);
  await mkdir(f.reportsRoot);
  await chmod(f.reportsRoot, 0o755);
  const { previewToken, exportPath } = await f.preview('export');
  const { patchPath } = await f.adoption.apply({ previewToken });
  assert.equal(patchPath, exportPath);
  assert.equal((await stat(f.reportsRoot)).mode & 0o777, 0o755);
  assert.equal((await stat(dirname(patchPath))).mode & 0o777, 0o700);
  assert.equal((await stat(patchPath)).mode & 0o777, 0o600);
});
