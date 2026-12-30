import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { createUiReviewBrowserFixture } from '../../test-support/ui-review-browser-fixture.js';

test('previews a harness review bound to the implementation judgment and reconnects to its result', async ({ page }) => {
  test.setTimeout(60_000);
  const app = await createUiReviewBrowserFixture({ mode: 'structured' });
  try {
    await page.goto(app.url);
    await expect(page.getByRole('heading', { name: 'Comparisons', exact: true })).toBeVisible();
    await page.goto(`${app.origin}/reports/${app.ref}/reviews?new=1&implementation=1`);
    await page.getByRole('button', { name: 'Preview review' }).click();
    await page.getByRole('button', { name: 'Start review', exact: true }).click();
    const implementation = page.getByRole('region', { name: 'Reviewer recommendation' });
    await expect(implementation).toContainText('The candidates need independent verification.');
    const implementationReviewId = new URL(page.url()).searchParams.get('task');
    const implementationReceipt = await readFile(`${app.executable}.observed`, 'utf8');

    await implementation.getByRole('link', { name: 'Review the harness' }).click();
    await expect(page.getByRole('heading', { name: 'Review the harness', exact: true })).toBeVisible();
    const priorities = page.getByRole('textbox', { name: 'Setup priorities' });
    await priorities.fill('Prefer reviewable steps.');
    await page.getByRole('button', { name: 'Preview review' }).click();
    const preview = page.getByRole('region', { name: 'Review task preview' });
    await preview.getByRole('button', { name: 'Show exact evidence packet' }).click();
    const packetText = await preview.locator('pre').filter({ hasText: 'Prefer reviewable steps.' }).textContent();
    const packet = JSON.parse(packetText);
    expect(packet.prerequisite.id).toBe(implementationReviewId);
    expect(packetText).toContain('The candidates need independent verification.');
    expect(await readFile(`${app.executable}.starts`, 'utf8')).toBe('1');
    expect(await readFile(`${app.executable}.observed`, 'utf8')).toBe(implementationReceipt);

    await priorities.fill('Prefer reproducible steps.');
    await expect(preview).toHaveCount(0);
    await page.getByRole('button', { name: 'Preview review' }).click();
    await preview.getByRole('button', { name: 'Show exact evidence packet' }).click();
    const approvedPacket = await preview.locator('pre').filter({ hasText: 'Prefer reproducible steps.' }).textContent();
    await page.getByRole('button', { name: 'Start review', exact: true }).click();
    const result = page.getByRole('region', { name: 'Setup recommendation' });
    await expect(result).toContainText('The available checks leave correctness unverified.');
    await expect(result.getByRole('heading', { name: 'Hypotheses' })).toBeVisible();
    await expect(result).toContainText('Try the comparison with a targeted verification check.');
    await expect(result).toContainText('No verified input savings.');
    await expect(result).toContainText('AI interpretation');
    await expect(result).not.toContainText('recorded fewer input tokens');
    const observed = JSON.parse(await readFile(`${app.executable}.observed`, 'utf8'));
    expect(observed.reportText).toBe(approvedPacket);
    expect(await readFile(`${app.executable}.starts`, 'utf8')).toBe('2');

    await page.reload();
    await expect(result).toContainText('The available checks leave correctness unverified.');
    await page.getByRole('link', { name: 'Open the implementation judgment' }).click();
    await expect(implementation).toContainText('The candidates need independent verification.');
    await expect(app.provider.reviews({ ref: app.ref })).resolves.toMatchObject({
      reviewTasks: expect.arrayContaining([expect.objectContaining({ id: implementationReviewId, canReviewHarness: true })]),
    });
    expect(await readFile(`${app.executable}.starts`, 'utf8')).toBe('2');
  } finally {
    await app.close();
  }
});
