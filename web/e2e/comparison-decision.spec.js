import { test, expect } from '@playwright/test';
import { createUiRunsFixture } from '../../test-support/ui-runs-fixture.js';

test('save separate code and setup choices and reopen the same evidence after restart', async ({ page }) => {
  const app = await createUiRunsFixture({ mode: { check: 'pass' } });
  try {
    const preview = await app.provider.runPreview({
      task: 'Inspect the disposable project.', files: '', a: 'baseline', b: 'strict-review',
      repository: app.repository, commit: 'HEAD', checks: [{ name: 'smoke', command: 'true' }],
    });
    expect(preview.ready).toBe(true);
    const started = await app.provider.startRun({ previewToken: preview.previewToken });
    await expect.poll(async () => (await app.provider.run(started)).reportHref, { timeout: 15000 }).toBeTruthy();
    const { reportHref } = await app.provider.run(started);
    const ref = reportHref.split('/').at(-1);
    const before = await app.provider.report({ ref });
    await page.goto(app.url);
    await page.goto(app.origin + reportHref);
    const outcome = page.getByRole('region', { name: 'Task result' });
    await expect(outcome).toContainText('1 passed');
    const usage = page.getByRole('region', { name: 'Recorded time and usage' });
    await expect(usage.getByText('Whole-workflow tokens', { exact: true })).toBeVisible();
    const behavior = page.getByRole('region', { name: 'Observed differences' });
    await expect(behavior).toBeVisible();
    const choices = page.getByRole('region', { name: 'Your choices' });
    await choices.getByLabel('Implementation', { exact: true }).selectOption('a');
    await choices.getByLabel('Setup', { exact: true }).selectOption('b');
    await choices.getByText('Reason for your choices (optional)', { exact: true }).click();
    await choices.getByRole('textbox', { name: 'Reason for your choices', exact: true }).fill('Keep the implementation from A and the setup from B.');
    await choices.getByRole('button', { name: 'Save choices', exact: true }).click();
    await expect(choices.getByRole('status')).toHaveText('Choices saved for this comparison.');
    await expect(page.getByRole('link', { name: 'Review implementations' })).toHaveAttribute('href', reportHref + '/reviews?new=1&implementation=1');

    await app.restartServer();
    await page.goto(app.url);
    await page.goto(app.origin + reportHref);
    await expect(choices.getByLabel('Implementation', { exact: true })).toHaveValue('a');
    await expect(choices.getByLabel('Setup', { exact: true })).toHaveValue('b');
    await choices.getByText('Reason for your choices (optional) · Saved', { exact: true }).click();
    await expect(choices.getByRole('textbox', { name: 'Reason for your choices', exact: true }))
      .toHaveValue('Keep the implementation from A and the setup from B.');
    await page.getByRole('link', { name: 'View code changes' }).click();
    await expect(page.getByRole('heading', { name: 'Outcome and code', exact: true })).toBeFocused();
    expect(await app.provider.report({ ref })).toEqual(before);
    expect(app.calls.captures).toHaveLength(2);
  } finally { await app.close(); }
});
