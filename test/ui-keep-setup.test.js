import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createUiRunsFixture } from '../test-support/ui-runs-fixture.js';
import { validateProfileComparisonDefaults } from '../src/profile-comparison-defaults.js';
import { createUiKeepSetup } from '../src/ui-keep-setup.js';
import { auditTemporaryRequest } from '../src/audit-temporary.js';

test('copies selected parts with Undo and saves frozen comparison settings for reuse', async t => {
  const app = await createUiRunsFixture();
  t.after(() => app.close());
  const provider = app.provider;
  const sourceInstructions = join(app.homes.strict.home, 'AGENTS.md');
  const targetInstructions = join(app.homes.baseline.home, 'AGENTS.md');
  await writeFile(sourceInstructions, 'Source instruction\n', { mode: 0o600 });
  await writeFile(targetInstructions, 'Original instruction\n', { mode: 0o600 });
  await writeFile(join(app.homes.strict.home, 'auth.json'), 'private account sentinel', { mode: 0o600 });
  await provider.refreshCatalog({ requestId: randomUUID(), profile: 'strict-review', workspace: app.repository });
  const retained = { instructions: 'Prefer a minimal diff.', workflow: 'solo', outputMode: 'compact' };
  const reviewed = await provider.runPreview({ task: 'Inspect the disposable project.', a: 'baseline', b: 'strict-review',
    repository: app.repository, commit: 'HEAD', temporary: { b: retained },
    execution: { b: { model: 'fixture-left', reasoningEffort: 'low', permissionMode: 'read-only' } }, advanced: { networkAccess: false } });
  assert.equal(reviewed.ready, true, JSON.stringify(reviewed.blocked));
  const { id } = await provider.startRun({ previewToken: reviewed.previewToken });
  let result;
  for (let i = 0; i < 400; i++) {
    result = await provider.run({ id });
    if (result.state !== 'running') break;
    await delay(50);
  }
  assert.notEqual(result.state, 'running');
  const ref = `e.${id}`;
  const report = await provider.report({ ref });
  await assert.rejects(provider.setupCandidate({ ref }), { code: 'keep-setup-choice-required' });
  assert.equal((await provider.saveDecision({ ref, code: 'a', setup: 'b', revision: 0 })).revision, 1);
  const preference = await provider.setupCandidate({ ref });
  assert.equal(preference.source, 'strict-review');
  assert.deepEqual(preference.targets, [{ name: 'baseline' }]);
  assert.deepEqual(preference.temporary, { execution: { model: 'fixture-left', reasoningEffort: 'low' }, temporary: retained });
  await assert.rejects(provider.previewSetupCopy({ ref, side: 'a', target: 'baseline' }), { code: 'keep-setup-changed' });
  await assert.rejects(provider.previewSetupCopy({ ref, side: 'b', target: 'Default' }), { code: 'invalid-keep-setup-target' });

  const config = join(app.homes.strict.home, 'config.toml');
  await writeFile(config, 'approval_policy = "never"\napprovals_reviewer = "user"\nsandbox_mode = "danger-full-access"\n' + await readFile(config, 'utf8'));
  await mkdir(join(app.homes.strict.home, 'rules'), { recursive: true, mode: 0o700 });
  await writeFile(join(app.homes.strict.home, 'rules', 'commands.rules'), 'prefix_rule(pattern=["echo"], decision="allow")\n', { mode: 0o600 });
  const ordinary = await provider.copyPlan({ from: 'strict-review', target: 'baseline' });
  const excluded = ordinary.items.filter(item => ['approval_policy', 'approvals_reviewer', 'sandbox_mode', 'commands.rules'].includes(item.name));
  assert.equal(excluded.length, 4);
  const forged = await provider.previewSetupCopy({ ref, side: 'b', target: 'baseline' });
  assert.ok(forged.items.every(item => !excluded.some(other => other.id === item.id)));
  await assert.rejects(provider.applySetupCopy({ ref, side: 'b', target: 'baseline', planToken: forged.planToken,
    items: [excluded[0].id] }), { code: 'invalid-selection' });
  const copy = await provider.previewSetupCopy({ ref, side: 'b', target: 'baseline' });
  const instruction = copy.items.find(item => item.details.some(detail => detail.path.endsWith('AGENTS.md')));
  assert.ok(instruction);
  assert.doesNotMatch(JSON.stringify(copy), /private account sentinel/);
  const copyArgs = { ref, side: 'b', target: 'baseline', items: [instruction.id], planToken: copy.planToken };
  assert.equal(await readFile(targetInstructions, 'utf8'), 'Original instruction\n');
  await assert.rejects(provider.copyApply({ ...copyArgs, from: 'strict-review' }), { code: 'changed' });
  await provider.saveDecision({ ref, code: 'a', setup: 'a', revision: 1 });
  await assert.rejects(provider.applySetupCopy(copyArgs), { code: 'keep-setup-changed' });
  assert.equal(await readFile(targetInstructions, 'utf8'), 'Original instruction\n');

  await provider.saveDecision({ ref, code: 'a', setup: 'b', revision: 2 });
  const changedSource = await provider.previewSetupCopy({ ref, side: 'b', target: 'baseline' });
  await writeFile(sourceInstructions, 'Updated instruction\n');
  await assert.rejects(provider.applySetupCopy({ ...copyArgs, planToken: changedSource.planToken }), { code: 'changed' });
  assert.equal(await readFile(targetInstructions, 'utf8'), 'Original instruction\n');

  const next = await provider.previewSetupCopy({ ref, side: 'b', target: 'baseline' });
  const applied = await provider.applySetupCopy({ ...copyArgs, planToken: next.planToken });
  assert.equal(await readFile(targetInstructions, 'utf8'), 'Updated instruction\n');
  assert.ok(applied.undo?.id);
  await provider.copyUndo({ id: applied.undo.id });
  assert.equal(await readFile(targetInstructions, 'utf8'), 'Original instruction\n');

  const name = 'kept-review';
  const create = await provider.previewSetupProfile({ ref, side: 'b', name });
  assert.ok(create.items.every(item => !excluded.some(other => other.id === item.id)));
  assert.deepEqual(create.comparisonDefaults, preference.temporary);
  assert.deepEqual((await app.store.read()).profiles.map(profile => profile.name).sort(), ['baseline', 'strict-review']);
  await assert.rejects(provider.createApply({ name, planToken: create.planToken, items: [] }), { code: 'changed' });
  await provider.createSetupProfile({ ref, side: 'b', name, planToken: create.planToken, items: [] });
  const kept = (await app.store.read()).profiles.find(profile => profile.name === name);
  assert.deepEqual(kept.comparisonDefaults, preference.temporary);
  await assert.rejects(readFile(join(kept.native.root, 'codex-home', 'auth.json')), { code: 'ENOENT' });
  assert.doesNotMatch(await readFile(join(kept.native.root, 'codex-home', 'config.toml'), 'utf8'), /projects|XFX_OUTPUT_MODE/);
  assert.deepEqual((await provider.runOptions()).profiles.find(profile => profile.name === name).comparisonDefaults, preference.temporary);
  assert.deepEqual(await provider.report({ ref }), report);
});

test('comparison defaults exclude approval state and vendor-specific modes on other clients', () => {
  for (const value of [
    { execution: { permissionMode: 'workspace-write' } },
    { networkAccess: true },
    { execution: { model: 'auto', route: 'family' } },
    { temporary: { outputMode: 'compact' } },
  ]) assert.throws(() => validateProfileComparisonDefaults(value, 'claude-code'));
});

test('a verified temporary instruction containing credentials cannot become a reusable default', async () => {
  const temporary = { instructions: 'OPENAI_API_KEY=fixture-credential' };
  const left = { profile: { profileId: 'default' }, comparisonConditions: { requestedTemporary: auditTemporaryRequest(temporary) } };
  const service = createUiKeepSetup({
    comparisonFor: async () => ({ value: { left }, execution: 'attempt' }), subjectOf: subject => ({ subject }),
    decisions: { read: async () => ({ setup: 'a', revision: 1 }) }, store: { read: async () => ({ profiles: [] }) },
    runs: { runInputs: async () => ({ request: { temporary: { a: temporary } } }) },
  });
  const candidate = await service.candidate({ ref: 'comparison' });
  assert.equal(candidate.temporary, null);
  assert.match(candidate.limitations.join(' '), /appear to contain credentials/);
  assert.doesNotMatch(JSON.stringify(candidate), /fixture-credential/);
  await assert.rejects(service.preview({ ref: 'comparison', side: 'a', name: 'kept' }), { code: 'keep-setup-no-defaults' });
});
