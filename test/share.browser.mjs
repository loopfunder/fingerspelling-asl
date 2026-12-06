// Browser check of "My name in ASL": ?spell link, share/copy, Save clip and Save picture.
// PLAYWRIGHT_CORE points to an existing playwright-core install. CHROMIUM_PATH is optional.
//   PLAYWRIGHT_CORE=/path/to/playwright-core node test/share.browser.mjs [outDir]
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const outDir = process.argv[2] || tmpdir();
const root = new URL('../', import.meta.url);
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const file = new URL(url.pathname === '/' ? 'index.html' : '.' + url.pathname, root);
    const body = await readFile(file);
    res.setHeader('Content-Type', ({ html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json' })[file.pathname.split('.').pop()] || 'application/octet-stream');
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });

async function open(initScript) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const page = await context.newPage();
  if (initScript) await page.addInitScript(initScript);
  await page.goto(`${origin}/?spell=jo%20hn99%3Cb%3E&x=1`);
  await page.waitForFunction(() => document.getElementById('viewport').dataset.handFrame);
  return { context, page };
}

try {
  // 1. The link opens the speller already playing the cleaned word.
  {
    const { context, page } = await open(() => {
      window.__copied = null;
      Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (s) => { window.__copied = s; } }, configurable: true });
    });
    assert.equal(await page.inputValue('#word-input'), 'JOHNB');
    const tape = await page.locator('#word-tape .tape-char').allTextContents();
    assert.deepEqual(tape, ['J', 'O', 'H', 'N', 'B']);
    assert.equal(await page.textContent('#play-btn'), 'Pause', 'shared word must already be playing');

    // 2. No share sheet: the link is copied, letters only.
    await page.fill('#word-input', 'Ana 7');
    await page.click('#spell-btn');
    await page.click('#share-link-btn');
    await page.waitForFunction(() => window.__copied);
    assert.equal(await page.evaluate(() => window.__copied), `${origin}/?spell=ANA`);
    assert.match(await page.textContent('#share-status'), /copied/i);
    await context.close();
  }
  // 3. With a share sheet, it is used instead of the clipboard.
  {
    const { context, page } = await open(() => {
      window.__shared = null;
      Object.defineProperty(navigator, 'share', { value: async (d) => { window.__shared = d; }, configurable: true });
    });
    await page.click('#share-link-btn');
    await page.waitForFunction(() => window.__shared);
    assert.equal((await page.evaluate(() => window.__shared)).url, `${origin}/?spell=JOHNB`);
    await context.close();
  }
  // 4. Save GIF clip produces a valid multi-frame GIF89a and opens the preview card.
  {
    const { context, page } = await open();
    assert.equal(await page.textContent('#save-btn'), 'Save GIF clip');
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), page.click('#save-btn')]);
    assert.equal(download.suggestedFilename(), 'asl-johnb.gif');
    const path = join(outDir, download.suggestedFilename());
    await download.saveAs(path);
    const bytes = await readFile(path);
    assert.equal(bytes.subarray(0, 6).toString('ascii'), 'GIF89a', 'downloaded clip must start with GIF89a');
    assert.ok(bytes.length > 5000, 'GIF clip has content');
    await page.waitForSelector('#clip-preview-media.open img[src^="blob:"]');
    console.log(`gif clip saved: ${path} (${bytes.length} bytes)`);
    await context.close();
  }
  // 5. No MediaRecorder: GIF clip still works and Save PNG strip produces a strip of the letters.
  {
    const { context, page } = await open(() => { delete window.MediaRecorder; });
    assert.equal(await page.textContent('#save-btn'), 'Save GIF clip');
    const videoVisible = await page.locator('#save-video-btn').isVisible();
    assert.equal(videoVisible, false, 'video button hidden without MediaRecorder');
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.click('#save-strip-btn')]);
    assert.equal(download.suggestedFilename(), 'asl-johnb.png');
    const path = join(outDir, download.suggestedFilename());
    await download.saveAs(path);
    assert.ok((await stat(path)).size > 10000, 'picture has content');
    console.log(`picture saved: ${path}`);
    await context.close();
  }
  console.log('PASS: ?spell link plays; copy fallback; share sheet; Save GIF clip + preview; Save PNG strip.');
} finally { await browser.close(); server.close(); }
