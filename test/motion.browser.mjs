// Run with PLAYWRIGHT_CORE pointing to an existing playwright-core installation.
// Optionally pass a generated speller.html to run the same checks offline.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const root = new URL('../', import.meta.url);
const url = process.argv[2] ? pathToFileURL(process.argv[2]).href : 'https://speller.test/';
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
});
const context = await browser.newContext({ viewport: { width: 1270, height: 930 } });
const page = await context.newPage();
const target = (await (await context.newCDPSession(page)).send('Target.getTargetInfo')).targetInfo.targetId;
console.log('Opened disposable test target', target);
const errors = [];
page.on('pageerror', err => errors.push(err.message));
const labels = { html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json', jpg: 'image/jpeg' };
await page.route('https://speller.test/**', async route => {
  const path = new URL(route.request().url()).pathname;
  const file = new URL(path === '/' ? 'index.html' : '.' + path, root);
  if (!file.href.startsWith(root.href)) return route.abort();
  const body = await readFile(file).catch(() => null);
  return body ? route.fulfill({ body, contentType: labels[path === '/' ? 'html' : path.split('.').pop()] })
    : route.fulfill({ status: 404 });
});
try {
  page.setDefaultTimeout(12000);
  await page.goto(url);
  const panel = page.locator('#motion-study');
  const range = page.locator('#motion-range');
  const play = page.locator('#motion-play');
  const choose = (letter) => page.locator('#letter-grid button strong').filter({ hasText: new RegExp('^' + letter + '$') }).click();
  await page.waitForFunction(() => document.querySelectorAll('#letter-grid button').length === 36);
  assert.equal(await panel.isVisible(), false);
  for (const letter of ['J', 'Z']) {
    await choose(letter);
    assert.equal(await panel.isVisible(), true, `${letter} needs an inspectable path`);
    assert.equal(await range.inputValue(), '0');
    if (letter === 'Z') {
      const box = await panel.boundingBox();
      assert.ok(box.y >= 0 && box.y + box.height <= 844, 'trace controls must stay visible after mobile selection');
    }
    assert.equal(await play.getAttribute('aria-pressed'), 'false');
    await range.focus();
    await range.press('ArrowRight');
    assert.equal(await range.inputValue(), '1');
    await range.fill('44');
    assert.equal(await range.getAttribute('aria-valuetext'), `${letter} 44%`);
    const before = await page.locator('#viewport').screenshot();
    await range.fill('86');
    const after = await page.locator('#viewport').screenshot();
    assert.ok(!before.equals(after), 'scrubbing should change the rendered hand');
    await page.locator('#mirror-btn').click();
    assert.equal(await range.inputValue(), '86');
    await range.press('Home');
    await play.click();
    await page.waitForFunction(() => document.querySelector('#motion-range').valueAsNumber > 0);
    await play.click();
    const paused = await range.inputValue();
    await page.waitForTimeout(120);
    assert.equal(await range.inputValue(), paused);
    await play.click();
    await page.waitForFunction(() => document.querySelector('#motion-range').value === '100');
    assert.equal(await play.getAttribute('aria-pressed'), 'false');
    assert.equal(await play.textContent(), 'Replay');
    await play.click();
    await choose('A');
    assert.equal(await panel.isVisible(), false);
    assert.equal(await play.getAttribute('aria-pressed'), 'false');
    if (letter === 'J') await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  }
  await choose('J');
  await page.locator('[data-word="JAZZ"]').click();
  assert.equal(await panel.isVisible(), false);
  assert.deepEqual(errors, []);
  console.log('Motion controls, mirroring, responsive layout and word playback OK');
} finally {
  await page.close();
  const targets = (await (await browser.newBrowserCDPSession()).send('Target.getTargets')).targetInfos;
  assert.ok(!targets.some(t => t.targetId === target));
  console.log('Closed and verified', target);
  await context.close();
  await browser.close();
}
