import { execFileSync } from 'node:child_process';
import { appendFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, expect } from '@playwright/test';
import { addSession, createUiBrowserFixture } from '../../test-support/ui-browser-fixture.js';
import { createUiRunsFixture } from '../../test-support/ui-runs-fixture.js';

const git = (app, ...args) => execFileSync('git', ['-C', app.repository, ...args], { encoding: 'utf8' }).trim();
async function commitFile(app, name, text) {
  await writeFile(join(app.repository, name), text);
  git(app, 'add', name); git(app, 'commit', '-qm', name);
  return git(app, 'rev-parse', 'HEAD');
}
async function open(page, app) {
  await page.goto(app.url);
  // The launch link must finish signing in before another page is opened.
  await page.getByRole('heading', { name: 'Comparisons', level: 1, exact: true }).waitFor();
}
const fits = page => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test('save a task with reviewed suggestions before any run, then reuse it at its original commit', async ({ page }, testInfo) => {
  const app = await createUiRunsFixture();
  try {
    const pinned = await commitFile(app, 'package.json', JSON.stringify({ scripts: { test: 'node --test' }, devDependencies: { example: '1' } }));
    await open(page, app);
    await page.getByRole('link', { name: 'Run a new task' }).click();
    await expect(page.getByText(/Use a saved task/)).toHaveCount(0);
    await page.getByRole('button', { name: 'Save task', exact: true }).click();
    await expect(page.getByText('Describe the task both profiles should do.')).toBeVisible();
    await page.getByRole('textbox', { name: 'What should both profiles do?' }).fill('Fix the date parser.');

    const criteria = page.getByRole('textbox', { name: 'Acceptance criteria (optional)' });
    await page.getByRole('button', { name: 'Draft criteria' }).click();
    await expect(criteria).toHaveValue('');
    await page.getByRole('textbox', { name: 'Suggested criteria' }).fill('- Dates parse in UTC.');
    await page.getByRole('button', { name: 'Add to criteria' }).click();
    await expect(criteria).toHaveValue('- Dates parse in UTC.');

    await page.getByRole('button', { name: 'Suggest checks' }).click();
    await expect(page.getByText('No verification checks selected.')).toBeVisible();
    await page.getByRole('button', { name: 'Add check npm run test' }).click();
    await page.getByRole('button', { name: 'Add setup command npm install' }).click();
    await expect(page.getByRole('textbox', { name: 'Command you already use' })).toHaveValue('npm run test');
    await page.getByRole('button', { name: 'Save task', exact: true }).click();
    await expect(page.getByText(`Saved at commit ${pinned.slice(0, 8)}`)).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('saved.png'), fullPage: true });

    await commitFile(app, 'later.txt', 'later\n');
    await app.restartServer();
    await page.evaluate(() => sessionStorage.clear());
    await open(page, app);
    await page.getByRole('link', { name: 'Run a new task' }).click();
    await page.getByText('Use a saved task (1)').click();
    await page.screenshot({ path: testInfo.outputPath('list.png') });
    await page.getByRole('link', { name: /Fix the date parser/ }).click();
    await expect(page.getByRole('heading', { name: 'Restored from a saved task' })).toBeVisible();
    await expect(page).toHaveURL(/\/runs\/new$/);
    await expect(page.getByText(/^HEAD is now/)).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Commit or branch' })).toHaveValue(pinned);
    await expect(criteria).toHaveValue('- Dates parse in UTC.');

    await criteria.fill('- Dates parse in local time.');
    await page.getByRole('button', { name: 'Update saved task' }).click();
    await expect(page.getByText(/^Saved at commit/)).toBeVisible();
    expect((await app.provider.savedTasks()).tasks.map(task => task.revision)).toEqual([2]);
    await page.getByRole('button', { name: 'Start with a blank task' }).click();
    await expect(page.getByRole('textbox', { name: 'What should both profiles do?' })).toHaveValue('');
    expect([app.calls.captures, app.calls.checks]).toEqual([[], []]);
  } finally { await app.close(); }
});

test('try another setup restores the original commit, shows drift and only Start creates a linked comparison', async ({ page }, testInfo) => {
  test.setTimeout(60000); // Two complete fixture runs.
  const app = await createUiRunsFixture();
  try {
    const original = git(app, 'rev-parse', 'HEAD');
    const preview = await app.provider.runPreview({ task: 'Inspect the disposable project.', criteria: 'Report one finding.', files: '', fileRulesFormat: 'lines',
      a: 'baseline', b: 'strict-review', repository: app.repository, commit: 'HEAD', checks: [{ name: 'smoke', command: 'true' }],
      temporary: { b: { workflow: 'solo' } } });
    const first = await app.provider.startRun({ previewToken: preview.previewToken });
    await expect.poll(async () => (await app.provider.run(first)).reportHref, { timeout: 15000 }).toBeTruthy();
    const report = JSON.stringify(await app.provider.report({ ref: `e.${first.id}` }));
    await commitFile(app, 'later.txt', 'later\n');
    await appendFile(join(app.homes.strict.home, 'config.toml'), '\nmodel_reasoning_effort = "high"\n');
    const captures = app.calls.captures.length;

    await open(page, app);
    await page.goto(`${app.origin}/runs/${first.id}`);
    await page.getByRole('link', { name: 'Try another setup' }).click();
    await expect(page.getByRole('heading', { name: 'Restored from an earlier comparison' })).toBeVisible();
    await expect(page.getByText(/^HEAD is now/)).toBeVisible();
    await expect(page.getByText('Right: strict-review settings files have changed since then.')).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Commit or branch' })).toHaveValue(original);
    await expect(page.getByRole('combobox', { name: 'Workflow guidance · Right' })).toHaveValue('solo');
    for (const [scheme, width] of [['light', 1280], ['dark', 1280], ['dark', 390]]) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.setViewportSize({ width, height: 900 });
      expect(await fits(page)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`retry-${scheme}-${width}.png`), fullPage: true });
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.getByRole('combobox', { name: 'Second · right side of the report' }).selectOption('baseline');
    await page.getByRole('button', { name: 'Review before starting' }).click();
    await expect(page.getByText('Ready to start')).toBeVisible();
    await expect(page.getByText(/creates a new comparison linked to the/)).toBeVisible();
    await expect(page.getByText(`Pinned commit: ${original}`)).toBeVisible();
    await page.goBack();
    await expect(page.getByRole('combobox', { name: 'Second · right side of the report' })).toHaveValue('baseline');
    expect(app.calls.captures.length).toBe(captures);
    await page.getByRole('button', { name: 'Review before starting' }).click();
    await page.getByRole('button', { name: 'Start 2 model runs' }).click();
    await expect(page.getByRole('link', { name: 'Open the report' })).toBeVisible({ timeout: 15000 });
    expect(page.url()).not.toContain(first.id);
    await expect(page.getByRole('link', { name: 'earlier comparison' })).toHaveAttribute('href', `/runs/${first.id}`);
    expect(JSON.stringify(await app.provider.report({ ref: `e.${first.id}` }))).toBe(report);
  } finally { await app.close(); }
});

test('imported sessions name their missing inputs and unknown links recover', async ({ page }) => {
  const app = await createUiBrowserFixture();
  try {
    const { profiles } = await app.store.read();
    const key = (name, n) => `${profiles.find(profile => profile.name === name).id}:00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    await addSession(join(app.defaultUserHome, '.codex'), 5, 'Fix the date test', 'cli', 14);
    const { ref } = await app.provider.compareSessions({ left: 'default:00000000-0000-4000-8000-000000000005', right: key('strict-review', 2) });
    await open(page, app);
    await page.goto(`${app.origin}/runs/new?from=${encodeURIComponent(ref)}`);
    await expect(page.getByRole('heading', { name: 'These sessions have no saved task inputs' })).toBeVisible();
    await expect(page.getByText('The repository and starting commit.')).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'What should both profiles do?' })).toHaveValue('');
    await expect(page.getByRole('combobox', { name: 'Repository' })).toHaveValue('');
    await expect(page.getByRole('combobox', { name: 'First · left side of the report' })).toHaveValue('Default');
    await expect(page.getByRole('combobox', { name: 'Second · right side of the report' })).toHaveValue('strict-review');
    await page.goto(`${app.origin}/runs/new?task=00000000-0000-4000-8000-000000000009`);
    await expect(page.getByRole('alert')).toContainText('This saved task was not found.');
    await page.getByRole('link', { name: 'Describe a new task' }).click();
    await expect(page.getByRole('textbox', { name: 'What should both profiles do?' })).toBeVisible();
  } finally { await app.close(); }
});

test('restoring a saved task still replaces the old draft if tab storage is full', async ({ page }) => {
  const app = await createUiRunsFixture();
  try {
    const task = 'Fix the elapsed time calculation.';
    const saved = await app.provider.saveTask({ request: { task, a: 'baseline', b: 'strict-review',
      commit: 'HEAD', repository: app.repository, checks: [], files: '' } });
    await open(page, app);
    await page.addInitScript(() => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === 'xenoflux-run-draft') throw new DOMException('Full', 'QuotaExceededError');
        set.call(this, key, value);
      };
    });
    await page.goto(`${app.origin}/runs/new?task=${saved.id}`);
    await expect(page.getByRole('textbox', { name: 'What should both profiles do?' })).toHaveValue(task);
    expect(app.calls.captures).toEqual([]);
  } finally { await app.close(); }
});

test('a late save response preserves a newly selected revision', async ({ page }) => {
  const app = await createUiRunsFixture();
  try {
    await open(page, app);
    await page.getByRole('link', { name: 'Run a new task' }).click();
    await page.getByRole('textbox', { name: 'What should both profiles do?' }).fill('Fix the date parser.');
    const commit = page.getByRole('textbox', { name: 'Commit or branch' });
    await page.route('**/api/tasks', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      const response = await route.fetch();
      await commit.fill('new-branch');
      await route.fulfill({ response });
    });
    await page.getByRole('button', { name: 'Save task', exact: true }).click();
    await expect(page.getByText(/^Saved at commit/)).toBeVisible();
    await expect(commit).toHaveValue('new-branch');
  } finally { await app.close(); }
});
