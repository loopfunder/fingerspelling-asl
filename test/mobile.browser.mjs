// PLAYWRIGHT_CORE points to an existing playwright-core install. CHROMIUM_PATH is optional.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const root = new URL('../', import.meta.url);
const server = createServer(async (req,res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const file = new URL(url.pathname === '/' ? 'index.html' : '.' + url.pathname, root);
    const body = await readFile(file);
    res.setHeader('Content-Type', ({html:'text/html',js:'text/javascript',mjs:'text/javascript',json:'application/json'})[file.pathname.split('.').pop()] || 'application/octet-stream');
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise(resolve => server.listen(0,'127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH}: {}) });
try {
  const page = await browser.newPage({ viewport:{width:390,height:844},deviceScaleFactor:3 });
  await page.addInitScript(() => {
    window.draws = 0;
    for (const name of ['drawElements', 'drawArrays']) {
      const original = WebGL2RenderingContext.prototype[name];
      WebGL2RenderingContext.prototype[name] = function (...args) {window.draws++;return original.apply(this,args);};
    }
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => window.draws > 0);
  const hud=await page.locator('.stage-hud').boundingBox();
  const canvas=await page.locator('canvas').boundingBox();
  assert.ok(hud.y + hud.height <= canvas.y, '390px HUD must sit above the hand canvas, without covering fingertips');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth),390);
  const buffer = await page.locator('canvas').evaluate(e => ({width:e.width,height:e.height}));
  assert.ok(Math.abs(buffer.width / buffer.height - canvas.width / canvas.height) < 0.01, 'drawing buffer aspect must match displayed canvas, excluding mobile HUD');
  await page.getByRole('button',{name:'Pause',exact:true}).click();
  await page.waitForTimeout(100);
  const pausedDraws=await page.evaluate(() => window.draws);
  await page.waitForTimeout(250);
  assert.equal(await page.evaluate(() => window.draws),pausedDraws,'paused hand must stop drawing unchanged WebGL frames');
  await page.getByRole('button',{name:'Mirror: Right Hand',exact:true}).click();
  await page.waitForTimeout(100);
  assert.ok(await page.evaluate(() => window.draws) > pausedDraws,'paused controls must invalidate the hand');
  await page.evaluate(() => Object.defineProperty(document, 'hidden', {value:true, configurable:true}));
  const hiddenDraws=await page.evaluate(() => window.draws);
  await page.getByRole('button',{name:'Play',exact:true}).click();
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => window.draws),hiddenDraws,'hidden page must not draw even during playback');
  await page.evaluate(() => Object.defineProperty(document, 'hidden', {value:false, configurable:true}));
  await page.waitForTimeout(100);
  const resumed=await page.evaluate(() => window.draws);
  await page.waitForTimeout(150);
  assert.ok(await page.evaluate(() => window.draws) > resumed,'playback must resume drawing');
  console.log('PASS: 390px layout; no horizontal overflow; paused GPU idle; mirror redraw; playback resumes. Desktop Chromium only.');
  await page.close();
} finally {await browser.close();server.close();}
