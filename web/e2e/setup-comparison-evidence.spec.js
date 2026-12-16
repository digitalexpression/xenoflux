import { chmod, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, expect } from './fixtures.js';

const pair = '/compare/setups?a=baseline&b=strict-review';
const config = (effort, extra = '') => `allow_symlinked_codex_home = true\ncli_auth_credentials_store = "file"\nmodel_reasoning_effort = "${effort}"\n${extra}`;
const button = (scope, name) => scope.getByRole('button', { name, exact: true });

test('an integration in one profile is reported on that side, not as changed', async ({ app, page }) => {
  await writeFile(join(app.homes.strict.home, 'config.toml'), config('high', '[mcp_servers.docs]\ncommand = "fixture-server"\n'));
  await page.goto(app.origin + pair);
  await page.getByRole('searchbox').fill('docs');
  const overview = page.getByRole('region', { name: 'Comparison overview' });
  await expect(overview).toContainText('1 only in strict-review');
  await expect(overview).toContainText('0 changed · 1 on one side');
  await button(page, 'Different').click();
  await page.getByRole('button', { name: /^strict-review only/ }).click();
  await expect(page.getByRole('complementary', { name: 'Inspector' })).toContainText('Only strict-review lists docs here.');
  await button(page, 'Export').click();
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download HTML').click()]);
  expect(await readFile(await download.path(), 'utf8')).toMatch(/Profile A<\/small>Not present.*Profile B<\/small>Present/);
});

test('files missing from both profiles and unread files are not counted as matches or reads', async ({ app, page }) => {
  for (const { home } of Object.values(app.homes)) await writeFile(join(home, 'AGENTS.md'), 'Same.\n');
  // Xenoflux refuses to read a file other users can change.
  await chmod(join(app.homes.baseline.home, 'config.toml'), 0o666);
  await page.goto(app.origin + pair);
  const map = page.getByRole('region', { name: 'Connection map' });
  await expect(map.getByRole('button', { name: /^Explore Settings, baseline · Codex 0 and 1 unread,/ })).toContainText('1 unread');
  const missingCount = await map.getByRole('button', { name: /^\d+ missing from both$/ }).innerText();
  await expect(page.getByRole('region', { name: 'Comparison overview' })).toContainText(missingCount);
  const missing = button(page, 'Missing from both');
  await missing.click();
  const results = page.getByRole('region', { name: 'Comparison results' });
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  await expect(results.getByRole('button', { name: /^Missing from both / }).first()).toBeVisible();
  await expect(inspector).toContainText('Neither profile lists this file.');
  await expect(inspector.getByText('Same', { exact: true })).toHaveCount(0);
  await button(page, 'Export').click();
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download HTML').click()]);
  const report = await readFile(await download.path(), 'utf8');
  expect(report).toContain('Missing from both');
  expect(report).not.toContain('identical');
  await page.keyboard.press('Escape');
  await button(page, 'Same').click();
  const matches = results.getByRole('button', { name: /^Same / });
  await expect(matches.first()).toBeVisible();
  for (const row of await matches.all()) await expect(row).not.toContainText('Missing');
});

test('a reviewed item reopens after its content changes and survives an unchanged refresh and a swap', async ({ app, page }) => {
  await page.goto(app.origin + pair);
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  const open = () => page.getByRole('button', { name: /^Different model_reasoning_effort/ }).click();
  await open();
  await button(inspector, 'Shortlist').click();
  await button(inspector, 'Mark reviewed').click();
  await button(page, 'Refresh setups').click();
  await expect(button(page, 'Refresh setups')).toBeEnabled();
  await button(page, 'Swap the two profiles').click();
  await open();
  await expect(button(inspector, 'Reviewed')).toBeVisible();
  await page.evaluate(() => {
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    const pending = new Promise(resolve => { window.resumeReviews = resolve; });
    crypto.subtle.digest = async (...args) => { await pending; return digest(...args); };
  });
  await writeFile(join(app.homes.strict.home, 'config.toml'), config('low'));
  await button(page, 'Refresh setups').click();
  await expect(inspector.getByText('low', { exact: true }).first()).toBeVisible();
  await expect(button(inspector, 'Mark reviewed')).toBeDisabled();
  await expect(button(page, 'Export')).toBeDisabled();
  await page.evaluate(() => window.resumeReviews());
  await expect(inspector).toContainText('Changed since your review');
  await expect(button(inspector, 'Mark reviewed')).toBeVisible();
  await expect(button(inspector, 'Shortlisted')).toBeVisible();
  await page.reload();
  await open();
  await expect(inspector).toContainText('Changed since your review');
  await button(inspector, 'Mark reviewed').click();
  await expect(button(inspector, 'Reviewed')).toBeVisible();
  await expect(inspector).not.toContainText('Changed since your review');
});

async function openPaste(app, page) {
  await page.goto(app.origin + pair);
  await button(page, 'Walk me through it').click();
  const tour = page.getByRole('dialog', { name: 'Walk me through it' });
  await button(tour, 'Sources').click();
  await button(tour, 'Compare pasted text').click();
  return { tour, scratch: page.getByRole('dialog', { name: 'Compare text' }) };
}

test('pasted text over the limit is refused instead of being cut', async ({ app, page }) => {
  const { scratch } = await openPaste(app, page);
  const long = 'x'.repeat(30000);
  await scratch.getByLabel('Text A').fill(long + 'a');
  await scratch.getByLabel('Text B').fill(long + 'b');
  await button(scratch, 'Compare text').click();
  await expect(scratch.getByRole('alert')).toContainText('30,000 characters');
  await expect(scratch).not.toContainText('No differences');
});

test('arrow keys in the paste dialog do not step the walkthrough behind it', async ({ app, page }) => {
  const { tour, scratch } = await openPaste(app, page);
  await scratch.getByLabel('Text A').fill('one');
  await scratch.getByLabel('Text B').fill('two');
  await button(scratch, 'Compare text').click();
  await page.keyboard.press('ArrowRight');
  await expect(scratch.getByLabel('Text A')).toHaveValue('one');
  await page.keyboard.press('Escape');
  await expect(button(tour, 'Compare pasted text')).toBeFocused();
  await expect(tour).toContainText('1 of');
  await page.keyboard.press('ArrowRight');
  await expect(tour).toContainText('2 of');
});

test('an empty category between vendors keeps its reading limits', async ({ app, page }) => {
  await page.goto(`${app.origin}/compare/setups?a=baseline&b=Default&bClient=claude-code`);
  const map = page.getByRole('region', { name: 'Connection map' });
  await map.getByRole('button', { name: /^Explore Tools/ }).click();
  const results = page.getByRole('region', { name: 'Comparison results' });
  await expect(results).toContainText('No items were observed in this category.');
  await expect(results).toContainText('Tools: ');
  await page.getByRole('searchbox').fill('no such item');
  await expect(results).toContainText('Nothing matches this view.');
});

test('a comparison bundle that cannot load keeps the page and offers a reload', async ({ app, page }) => {
  await page.route(/\/assets\/setup-workspace-.*\.js$/, route => route.abort());
  await page.goto(app.origin + pair);
  await expect(page.getByRole('alert')).toContainText('Couldn’t load the comparison');
  await expect(page.getByRole('navigation').first()).toBeVisible();
  await page.unroute(/\/assets\/setup-workspace-.*\.js$/);
  await button(page, 'Reload page').click();
  await expect(page.getByRole('region', { name: 'Connection map' })).toBeVisible();
});

test('a plugin and MCP server with the same name keep separate review marks', async ({ app, page }) => {
  const sources = '[mcp_servers.docs]\ncommand = "fixture-server"\n[plugins.docs]\nenabled = true\n';
  await writeFile(join(app.homes.strict.home, 'config.toml'), config('high', sources));
  await page.goto(app.origin + pair);
  const rows = page.getByRole('region', { name: 'Comparison results' }).getByRole('button', { name: /^Different docs Integration/ });
  await expect(rows).toHaveCount(2);
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  await rows.first().click();
  await button(inspector, 'Shortlist').click();
  await button(inspector, 'Mark reviewed').click();
  await rows.last().click();
  await expect(button(inspector, 'Shortlist')).toBeEnabled();
  await expect(button(inspector, 'Mark reviewed')).toBeEnabled();
  await expect(inspector).not.toContainText('Changed since your review');
  await rows.first().click();
  await expect(button(inspector, 'Shortlisted')).toBeVisible();
  await expect(button(inspector, 'Reviewed')).toBeVisible();
});

test('a one-sided setting keeps its shortlist and reopens when the other profile adds it', async ({ app, page }) => {
  const key = 'fixture_setting';
  await writeFile(join(app.homes.strict.home, 'config.toml'), config('high', key + ' = true\n'));
  await page.goto(app.origin + pair);
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  const row = page.getByRole('button', { name: /^Different fixture_setting/ });
  await row.click();
  await button(inspector, 'Shortlist').click();
  await button(inspector, 'Mark reviewed').click();
  await writeFile(join(app.homes.baseline.home, 'config.toml'), config('medium', key + ' = false\n'));
  await button(page, 'Refresh setups').click();
  await expect(inspector).toContainText('Changed since your review');
  await expect(button(inspector, 'Shortlisted')).toBeEnabled();
  await button(page, 'Swap the two profiles').click();
  await row.click();
  await expect(inspector).toContainText('Changed since your review');
  await expect(button(inspector, 'Shortlisted')).toBeEnabled();
});
