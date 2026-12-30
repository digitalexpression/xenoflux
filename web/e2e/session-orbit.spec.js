import { resolve } from 'node:path';
import { test, expect } from '@playwright/test';
import { createMixedClientFixture } from '../../test-support/ui-mixed-client-fixture.js';
import { createDemoProvider } from '../../src/ui-demo.js';
import { startUiServer } from '../../src/ui-server.js';

const orbit = test.extend({
  library: async ({ page }, use) => {
    const server = await startUiServer({ provider: createDemoProvider(), staticRoot: resolve('dist/ui') });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    try {
      await page.goto(server.launchUrl);
      await page.goto(server.origin + '/sessions');
      await expect(page.getByRole('region', { name: 'Orbit', exact: true })).toBeVisible();
      await use(page);
      expect(errors).toEqual([]);
    } finally { await server.close(); }
  },
});
const button = (p,name) => p.getByRole('button', { name, exact: typeof name === 'string' });

orbit('filter the map and timeline, save a note, then reopen the same session in list view', async ({ library: page }) => {
  await page.setViewportSize({ width: 1440, height: 940 });
  const reader = page.getByRole('region', { name: 'Selected session' });
  await page.getByLabel('Orbit perspective').selectOption('Vendors');
  await button(page,/^Focus on Claude Code/).click();
  await expect(reader).toContainText('Claude Code');
  await expect(page.getByRole('list', { name:'Sessions' }).getByRole('listitem')).toHaveCount(3);
  await button(page,'Fit all').click();
  await button(page,'Next session').click();
  await button(reader,/^Bookmark /).click();
  await button(page,'Session note').click();
  await page.getByRole('dialog').getByRole('textbox').fill('Review parser evidence');
  await button(page,'Save note').click();
  await page.reload();
  await button(page,'Only bookmarks').click();
  await expect(reader).toContainText('Session 1 of 1');
  await button(page,'List').click();
  await expect(page.locator('.session-orbit')).toHaveCount(0);
  await page.keyboard.press('/');
  await page.keyboard.type('has:notes parser');
  await expect(reader).toContainText('Session 1 of 1');
  await button(page,'Clear all').click();
  await button(page,'Orbit').click();
  await button(page,'Dates').click();
  await button(page,'Today').click();
  await expect(reader).toContainText('Session 1 of 4');
  await button(page,'Show entire timeline').click();
  await expect(reader).toContainText('Session 1 of 12');
  await page.keyboard.press('Control+k');
  await page.getByLabel('Type a command').fill('Your library');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toContainText('Review parser evidence');
});

orbit('two vendors from Orbit reach an ordered report and a saved comparison', async ({ library: page }) => {
  const search = page.getByRole('searchbox', { name:'Search title or project' });
  const history = page.getByRole('list', { name:'Sessions' });
  for (const vendor of ['claude-code','copilot']) {
    await search.fill('vendor:'+vendor+' keyboard');
    await button(history,/^Add to comparison/).click();
  }
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('xenoflux.comparison-tray')).left.prompt)).toBeUndefined();
  await page.getByRole('link', { name:'Compare (2)' }).click();
  await button(page,'Swap sides').click();
  await button(page,'Compare sessions').click();
  const map = page.getByRole('region', { name:'Orbit comparison' });
  await expect(map).toContainText(/A · .*Copilot/);
  await expect(map).toContainText(/B · .*Claude/);
  await button(map,'Differences').click();
  await button(map,'All evidence').click();
  await button(page,'Save to collection').click();
  await page.getByLabel('Collection name').fill('Keyboard access');
  await button(page,'Save comparison').click();
  await page.getByRole('navigation', { name:'Primary' }).getByRole('link',{ name:'Sessions' }).click();
  await button(page,'Your library').click();
  await page.getByRole('link',{ name:'Keyboard access' }).click();
  await expect(map).toBeVisible();
});

orbit('narrow Orbit opens an accessible reader without overflowing', async ({ library: page }, testInfo) => {
  await page.emulateMedia({ reducedMotion:'reduce' });
  for (const width of [390,320]) {
    await page.setViewportSize({ width, height:860 });
    await expect(button(page,'Play timeline')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path:testInfo.outputPath('orbit-'+width+'.png') });
    await page.locator('.orbit-dot').first().click();
    const dialog = page.getByRole('dialog',{ name:'Session preview' });
    await expect(dialog).toContainText('What you asked');
    await expect(button(dialog,'Add to comparison')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await button(page,'Projects').click();
    await expect(page.getByRole('dialog')).toContainText('atlas');
    await page.keyboard.press('Escape');
  }
});

test('real controller lists native sources only on request and compares the two selected records', async ({ page }) => {
  const app = await createMixedClientFixture();
  const requests = [];
  try {
    page.on('request', request => {
      const url = new URL(request.url());
      if (url.pathname === '/api/sessions' && url.searchParams.has('vendor')) requests.push(url.searchParams.get('vendor'));
    });
    await page.goto(app.url);
    await page.goto(app.origin+'/sessions');
    await button(page,'Browse profiles').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Claude managed');
    expect(requests).toEqual([]);
    for (const [vendor,profile] of [['Claude Code','Claude managed'],['Copilot','Copilot managed']]) {
      await button(dialog,'List sessions for '+vendor+' · '+profile).click();
      await expect(dialog.getByRole('status')).toContainText('sessions listed for '+profile);
    }
    await page.keyboard.press('Escape');
    expect(requests).toEqual(['claude-code','copilot']);
    const list = page.getByRole('list', { name:'Sessions' });
    await button(list,/^Add to comparison · Private Claude list title/).click();
    await button(list,/^Add to comparison · Private Copilot list title/).click();
    await page.getByRole('link',{ name:'Compare (2)' }).click();
    await button(page,'Compare sessions').click();
    const map = page.getByRole('region',{name:'Orbit comparison'});
    await expect(map).toContainText(/A · .*Claude/);
    await expect(map).toContainText(/B · .*Copilot/);
    await button(page,'Swap sides in picker').click();
    const choice = page.getByRole('region',{ name:'Your comparison' });
    await expect(button(choice,/^Remove from Left · Private Copilot/)).toBeVisible();
    await expect(button(choice,/^Remove from Right · Private Claude/)).toBeVisible();
    expect(requests).toHaveLength(2);
  } finally { await app.close(); }
});
