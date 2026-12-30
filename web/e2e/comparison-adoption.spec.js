import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createUiRunsFixture } from '../../test-support/ui-runs-fixture.js';
import { beginCommandOutput, finishCommandOutput } from '../../src/audit-command-output.js';
import { assessUsageSequence, nativeUsageAccounting, normalizeUsageSnapshot } from '../../src/audit-usage.js';

const hash = text => createHash('sha256').update(text).digest('hex');
const fixed = 'module.exports = saved => saved.remaining ?? 60;\n';
const check = 'node -e "require(\'node:assert\').equal(require(\'./timer.cjs\')({remaining:0}),0)"';

// Simulate the client and wrapper only. Use real receipts, task-end snapshots,
// verifier processes, Git transfers, profile homes and the browser throughout.
function timerCapture(capture) {
  return async input => {
    const { workspace, outputMode: mode } = input;
    const state = await beginCommandOutput(mode, workspace);
    state.evidence.sentMode = mode;
    const log = '.bench-logs/00001.log', raw = 'restoring timer\nexpected 0, got 60\n';
    await mkdir(join(workspace, '.bench-logs'), { mode: 0o700 });
    await writeFile(join(workspace, log), raw);
    const results = [];
    async function record(event, fields, command, output) {
      await writeFile(join(workspace, '.bench-logs', event + '.returned'), output);
      await writeFile(join(workspace, '.bench-logs', event + '.json'), JSON.stringify({ event, ...fields, log,
        raw_sha256: hash(raw), returned_bytes: Buffer.byteLength(output), returned_sha256: hash(output) }));
      results.push({ id: event, type: 'commandExecution', cwd: workspace, status: fields.exit ? 'failed' : 'completed',
        command: 'python3 bench.py ' + command, aggregatedOutput: output, exitCode: fields.exit ?? 0 });
    }
    await record('00001', { kind: 'native', operation: 'test', mode, exit: 1, raw_bytes: Buffer.byteLength(raw) },
      'test', (mode === 'compact' ? '' : raw) + 'Exit 1 | ' + log + '\n');
    if (mode === 'compact') await record('00002', { kind: 'read', first: 2, last: 2 }, 'read ' + log + ' 2 2',
      'expected 0, got 60\nRead ' + log + ' lines 2..2 | event 00002\n');
    await writeFile(join(workspace, 'timer.cjs'), mode === 'compact' ? fixed.replace('saved.remaining ?? 60', 'saved.remaining == null ? 60 : saved.remaining') : fixed);
    return capture({ ...input, onTaskEnd: async evidence => {
      const { run } = evidence;
      const { agentId, turnId } = run.turns[0];
      const inputTokens = mode === 'compact' ? 502 : 501;
      const total = { inputTokens, cacheWriteInputTokens: 0, cachedInputTokens: 0, outputTokens: 10, reasoningOutputTokens: 0, totalTokens: inputTokens + 10 };
      const accounting = nativeUsageAccounting('0.164.0');
      Object.assign(run.source, { kind: 'native-app-server-v2', version: accounting.version, historyMode: 'paginated', freshThread: true });
      run.coverage.usage = 'complete';
      Object.assign(run.agents[0], { role: 'root', terminal: true });
      const snapshotUsage = normalizeUsageSnapshot({ agentId, turnId, total, last: total, source: 'thread/tokenUsage/updated', sourceLine: 30 });
      run.usage = { accounting, [agentId]: { total, snapshots: 1 }, observations: assessUsageSequence([snapshotUsage]).observations };
      run.events = results.map((item, index) => {
        const sourceLine = index + 10;
        state.consume({ item, agentId, turnId, sourceLine });
        return { kind: 'item/completed', itemType: item.type, agentId, turnId, sourceLine, itemId: item.id, exitCode: item.exitCode };
      });
      const snapshot = await input.onTaskEnd(evidence);
      await finishCommandOutput(state, { workspace, directory: dirname(input.processOptions.stdoutPath), snapshot });
      run.commandOutput = state.evidence;
      return snapshot;
    } });
  };
}

async function reviewer(options) {
  const threadId = 'timer-review', turnId = 'review-turn';
  const run = { status: 'ready', source: { threadId }, agents: [], turns: [], events: [], warnings: [] };
  await options.onSession(run, { checkpoint: 'native-session-started' });
  await options.onTurn({ threadId, turnId });
  const answer = options.task.includes('harness.json')
    ? { verdict: 'unclear', reason: 'Compact output required a reread.', nextChange: 'Include the failure line.', hypotheses: [],
      inputSavings: null, citations: ['implementation', 'candidate-1.completion', 'candidate-2.completion', 'candidate-2.setup'] }
    : { verdict: 'candidate-1', reason: 'Restores zero.', citations: ['task', 'candidate-1.changes', 'candidate-2.changes'] };
  return { process: { status: 'exited', exitCode: 0, elapsedMs: 1, shutdown: { groupTerminated: true }, output: { bytes: 1, truncated: false } },
    run, capture: { status: 'ready', checkpoint: 'final', errors: [], effectiveSettings: {} },
    response: { status: 'complete', text: JSON.stringify(answer), threadId, turnId, source: 'thread/read' } };
}

test('act on separate timer choices and retry from the pinned commit without changing any judgment', async ({ page }, testInfo) => {
  test.setTimeout(100_000);
  const app = await createUiRunsFixture({ reviewContext: { capture: reviewer } });
  try {
    const git = (...args) => execFileSync('git', args, { cwd: app.repository, encoding: 'utf8' }).trim();
    await writeFile(join(app.repository, 'timer.cjs'), fixed.replace('??', '||'));
    await writeFile(join(app.repository, 'bench.py'), '# fixture wrapper\n');
    await writeFile(join(app.repository, '.gitignore'), '.bench-logs/\n');
    git('add', '.'); git('commit', '-qm', 'timer bug');
    const original = git('rev-parse', 'HEAD');
    app.runContext.capture = timerCapture(app.runContext.capture);
    delete app.runContext.process;
    await app.restartServer();
    const preview = await app.provider.runPreview({ task: 'Restore an expired timer without resetting it.', files: 'timer.cjs',
      a: 'baseline', b: 'strict-review', repository: app.repository, commit: 'HEAD', checks: [{ name: 'restore', command: check }],
      temporary: { a: { outputMode: 'conventional' }, b: { outputMode: 'compact' } } });
    expect(preview.ready, JSON.stringify(preview.blocked)).toBe(true);
    const started = await app.provider.startRun({ previewToken: preview.previewToken });
    await expect.poll(async () => (await app.provider.run(started)).reportHref, { timeout: 30000 }).toBeTruthy();
    const ref = 'e.' + started.id;
    const report = await app.provider.report({ ref });
    const stage = async kind => {
      const reviewers = ['baseline', 'strict-review'].map(profile => ({ profile, cwd: app.repository }));
      const { previewToken } = await app.provider.previewReviewGroup({ ref, reviewers, ...kind });
      const { id } = await app.provider.startReviewGroup({ ref, previewToken });
      await expect.poll(async () => (await app.provider.reviewGroup({ id })).reviewers.map(r => r.status),
        { timeout: 30000 }).toEqual(['completed', 'completed']);
      return app.provider.reviewGroup({ id });
    };
    const code = await stage({ implementation: true });
    const harness = await stage({ implementationReviewId: code.reviewers[0].id });
    for (const group of [code, harness]) expect(group.agreement.validated).toBe(2);
    const open = () => page.goto(app.origin + '/reports/' + ref);
    await page.goto(app.url);
    await open();
    await expect(page.getByRole('region', { name: 'Task result' })).toContainText('1 passed');
    const usage = page.getByRole('region', { name: 'Recorded time and usage' });
    await expect(usage).toContainText(/Measured input tokens.*501.*502/s);
    await expect(usage).toContainText('A command output comparison requires independent verification of both modes.');
    const link = name => page.getByRole('link', { name, exact: true });
    const button = name => page.getByRole('button', { name, exact: true });
    await link('Inspect temporary changes and observed behavior').click();
    for (const mode of ['conventional', 'compact'])
      await expect(page.getByText('Requested ' + mode + ' · Sent ' + mode + ' · Observed ' + mode)).toBeVisible();
    await expect(page.getByText('Linked commands 1 · Linked reads 1 · Unlinked results 0')).toBeVisible();
    await button('Inspect wrapper and receipts (2)').click();
    await expect(page.getByText(/00001 · test · linked · Exit 1/)).toBeVisible();
    await expect(page.getByText('Log 00001 · lines 2–2')).toBeVisible();
    await expect(page.getByText(/00002 · read · linked/)).toBeVisible();
    await open();
    const choices = page.getByRole('region', { name: 'Your choices' });
    await choices.getByLabel('Implementation', { exact: true }).selectOption('a');
    await choices.getByLabel('Setup', { exact: true }).selectOption('b');
    await button('Save choices').click();
    await button('Adopt code from A').press('Enter');
    await expect(button('Show workspace in Finder')).toBeVisible();
    await button('Preview patch export').click();
    await expect(choices.locator('pre')).toContainText(fixed.trim());
    await button('Export patch').click();
    await expect(choices.getByText(/Patch saved to/)).toBeVisible();
    const patch = await choices.locator('[role=status] code').textContent();
    expect(await readFile(patch, 'utf8')).toContain(fixed.trim());
    git('apply', '--check', patch);
    await button('Review another action').click();
    await choices.getByLabel('New branch name').fill('restore-timer');
    await button('Preview branch').click();
    await expect(button('Create branch')).toBeVisible();
    await choices.screenshot({ path: testInfo.outputPath('branch.png') });
    await button('Create branch').click();
    await expect(choices.getByText(/Your checkout stayed/)).toBeVisible();
    expect(git('show', 'restore-timer:timer.cjs')).toBe(fixed.trim());
    expect(git('rev-parse', 'restore-timer^')).toBe(original);
    expect(git('rev-parse', 'HEAD')).toBe(original);
    expect(git('status', '--porcelain')).toBe('');
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: 390, height: 900 });
    await button('Keep setup B').press('Space');
    await choices.getByLabel('Save temporary settings as a new profile').fill('timer-compact');
    await choices.screenshot({ path: testInfo.outputPath('keep.png') });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await link('Preview new profile').click();
    await expect(page.getByRole('region', { name: 'Comparison settings' })).toContainText('compact');
    await button('Create timer-compact with comparison settings').click();
    await expect(link('Back to Profiles')).toBeVisible();
    git('commit', '--allow-empty', '-qm', 'later');
    await link('Back to comparison').click();
    await link('Try another setup').click();
    await expect(page.getByLabel('Commit or branch')).toHaveValue(original);
    await page.getByLabel('Second · right side of the report').selectOption('baseline');
    await expect(page.getByLabel('Command output · Right')).toHaveValue('');
    await page.getByLabel('Second · right side of the report').selectOption('timer-compact');
    await expect(page.getByLabel('Command output · Right')).toHaveValue('compact');
    const repository = page.getByLabel('Repository', { exact: true });
    await repository.fill(app.repository + '/other');
    await expect(page.getByLabel('Command output · Right')).toHaveValue('compact');
    await repository.fill(app.repository);
    await page.getByLabel('Commit or branch').fill(original);
    await button('Review before starting').click();
    await expect(page.getByText('Pinned commit: ' + original)).toBeVisible();
    await button('Start 2 model runs').click();
    await expect(link('Open the report')).toBeVisible({ timeout: 30000 });
    await expect(link('earlier comparison')).toHaveAttribute('href', '/runs/' + started.id);
    expect(app.calls.captures.slice(2).sort()).toEqual(['baseline', 'timer-compact']);
    expect(await app.provider.report({ ref })).toEqual(report);
    for (const group of [code, harness]) expect(await app.provider.reviewGroup({ id: group.id })).toEqual(group);
  } finally { await app.close(); }
});
