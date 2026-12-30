import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test, expect } from '@playwright/test';
import { createUiReviewBrowserFixture } from '../../test-support/ui-review-browser-fixture.js';

async function open(page, mode) {
  const app = await createUiReviewBrowserFixture({ mode });
  const workspace = join(app.root, 'second-review-workspace');
  await mkdir(workspace, { mode: 0o700 });
  await app.provider.bindProfile({ name: 'strict-review', repository: workspace });
  await page.goto(app.url);
  await expect(page.getByRole('heading', { name: 'Comparisons', exact: true })).toBeVisible();
  await page.goto(`${app.origin}/reports/${app.ref}/reviews?new=1&implementation=1`);
  await page.getByRole('button', { name: 'Add another reviewer' }).click();
  return { app, workspace, second: page.getByRole('group', { name: 'Reviewer 2' }) };
}

test('two reviewers get one packet, disagree visibly and reopen from the comparison', async ({ page }) => {
  test.setTimeout(60_000);
  const { app, workspace, second } = await open(page, 'independent');
  try {
    await expect(second.getByLabel('Profile')).toHaveValue('strict-review');
    await second.getByLabel('Workspace').selectOption(workspace);
    await page.getByRole('button', { name: 'Preview reviews' }).click();
    const preview = page.getByRole('region', { name: 'Independent reviews preview' });
    await expect(preview.getByText('Starts right away.')).toHaveCount(2);
    await expect(preview.getByRole('button', { name: 'Show exact evidence packet' })).toHaveCount(1);
    await second.getByLabel('Workspace').selectOption(app.repository);
    await expect(preview).toHaveCount(0);
    await page.getByRole('button', { name: 'Preview reviews' }).click();
    await expect(preview.getByText('Shares a workspace, so it starts after reviewer 1.')).toBeVisible();
    await preview.getByRole('button', { name: 'Start 2 reviews' }).click();

    await expect(page.getByText('Reviewers disagree', { exact: true })).toBeVisible({ timeout: 20_000 });
    const [left, right] = ['Reviewer 1 · baseline', 'Reviewer 2 · strict-review'].map(name => page.getByRole('article', { name }));
    await expect(left).toContainText('Both changes satisfy the task.');
    await expect(right).toContainText('Neither change is complete.');
    await page.reload();
    await expect(page.getByText('Reviewers disagree', { exact: true })).toBeVisible();

    await right.getByRole('link', { name: 'Open reviewer 2' }).click();
    await expect(page.getByRole('region', { name: 'Reviewer recommendation' })).toContainText('Neither change is complete.');
    await page.getByRole('link', { name: 'Compare with the other reviewers' }).click();
    await page.getByRole('link', { name: 'Return to review form' }).click();
    await page.getByRole('link', { name: /Open 2 independent implementation reviews/ }).click();
    await left.getByRole('link', { name: 'Review the harness using reviewer 1' }).click();
    await expect(page.getByRole('heading', { name: 'Review the harness', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add another reviewer' })).toBeVisible();
  } finally { await app.close(); }
});

test('one reviewer can be cancelled while another waits for an answer', async ({ page }) => {
  test.setTimeout(60_000);
  const { app, second } = await open(page, 'cancel');
  try {
    await second.getByLabel('Workspace').selectOption(app.repository);
    await page.getByRole('button', { name: 'Preview reviews' }).click();
    await page.getByRole('button', { name: 'Start 2 reviews' }).click();
    const left = page.getByRole('article', { name: 'Reviewer 1 · baseline' });
    const right = page.getByRole('article', { name: 'Reviewer 2 · strict-review' });
    await expect(left.getByRole('link', { name: 'Respond to reviewer 1' })).toBeVisible({ timeout: 20_000 });
    await expect(right).toContainText('Waiting for the workspace');
    await right.getByRole('button', { name: 'Cancel reviewer 2' }).click();
    await expect(right).toContainText('Cancelled before this reviewer started.');
    await expect(left).toContainText('Waiting for your response');
    await left.getByRole('button', { name: 'Cancel reviewer 1' }).click();
    await expect(left).toContainText('Cancelled');
    await expect(page.getByText('Not enough verdicts to compare', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  } finally { await app.close(); }
});
