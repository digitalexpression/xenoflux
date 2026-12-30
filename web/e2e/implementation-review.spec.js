import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { createUiReviewBrowserFixture } from '../../test-support/ui-review-browser-fixture.js';

test('previews the implementation packet, starts one review and reopens its unsupported response', async ({ page }) => {
  test.setTimeout(60_000);
  const app = await createUiReviewBrowserFixture();
  try {
    await page.goto(app.url);
    await expect(page.getByRole('heading', { name: 'Comparisons', exact: true })).toBeVisible();
    await page.goto(`${app.origin}/reports/${app.ref}`);
    await page.getByRole('link', { name: 'Review implementations', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Review implementations', exact: true })).toBeVisible();
    await page.getByLabel('Profile').selectOption({ label: 'baseline' });
    const checkOutput = page.getByRole('checkbox', { name: 'Include retained, redacted check output' });
    await expect(checkOutput).not.toBeChecked();
    await expect(page.getByLabel('Include recorded report content')).toHaveCount(0);

    await page.getByRole('button', { name: 'Preview review' }).click();
    const preview = page.getByRole('region', { name: 'Review task preview' });
    await expect(preview.getByText('Reviewer used in the comparison')).toBeVisible();
    await expect(preview).toContainText('same client and profile as side A');
    await expect(preview).toContainText('native permissions');
    await preview.getByRole('button', { name: 'Show exact evidence packet' }).click();
    const packetText = await preview.locator('pre').filter({ hasText: 'Disposable browser review fixture' }).textContent();
    expect(packetText).toContain('"candidate-1.completion"');
    expect(packetText).toContain('"candidate-2.completion"');
    expect(packetText).not.toContain('strict-review');
    expect(packetText).not.toContain('Synthetic retained replay event');
    await expect(readFile(`${app.executable}.starts`, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });

    await checkOutput.check();
    await expect(preview).toHaveCount(0);
    await page.getByRole('button', { name: 'Preview review' }).click();
    await preview.getByRole('button', { name: 'Show exact evidence packet' }).click();
    // The prompt mentions the packet's path, leaving its exact bytes in a separate preview.
    const approvedPacket = await preview.locator('pre').filter({ hasText: 'Disposable browser review fixture' }).textContent();
    await page.getByRole('button', { name: 'Start review', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Native request' })).toBeVisible({ timeout: 20_000 });
    const request = page.getByRole('region', { name: 'Native request' });
    await expect(request).toContainText('cat report.md');
    await page.getByRole('button', { name: 'Allow once', exact: true }).click();
    await expect(request).toContainText('Review a changed report citation');
    await page.getByRole('button', { name: 'Decline', exact: true }).click();
    await expect(request).toContainText('Allow report lookup');
    await page.getByRole('button', { name: 'Decline permissions' }).click();
    await expect(request).toContainText('Allow optional network follow-up');
    await page.getByRole('button', { name: 'Decline permissions' }).click();
    await request.getByLabel('Should the review include a detailed explanation?').selectOption({ label: 'Yes, include detail' });
    await page.getByRole('button', { name: 'Send answers' }).click();

    await expect(page.getByText('No validated recommendation', { exact: true })).toBeVisible({ timeout: 20_000 });
    const capturedText = page.getByText(/this is a task-scoped review\./i);
    await expect(capturedText).toBeVisible();
    const observed = JSON.parse(await readFile(`${app.executable}.observed`, 'utf8'));
    expect(observed.reportText).toEqual(approvedPacket);
    expect(observed.prompt).toContain(observed.reportPath);
    expect(observed.prompt).not.toContain('report.md.audit.json');

    const taskId = new URL(page.url()).searchParams.get('task');
    expect(taskId).toMatch(/^[a-f0-9-]{36}$/);
    const restarted = await app.restartServer();
    await page.goto(restarted.url);
    await expect(page.getByRole('heading', { name: 'Comparisons', exact: true })).toBeVisible();
    await page.goto(`${restarted.origin}/reports/r.${taskId}/reviews?task=${taskId}`);
    await expect(capturedText).toBeVisible();
    await expect(page.getByText('No validated recommendation', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Show frozen evidence packet' }).click();
    const reopenedPacket = await page.locator('pre').filter({ hasText: 'Disposable browser review fixture' }).textContent();
    expect(reopenedPacket).toEqual(approvedPacket);
    expect(await readFile(`${app.executable}.starts`, 'utf8')).toEqual('1');
  } finally {
    await app.close();
  }
});
