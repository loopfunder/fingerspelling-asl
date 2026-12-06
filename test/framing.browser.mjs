// Browser check of the hand framing at the three sizes the site is checked at.
// PLAYWRIGHT_CORE points to an existing playwright-core install. CHROMIUM_PATH is optional.
//   PLAYWRIGHT_CORE=/path/to/playwright-core node test/framing.browser.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || 'playwright-core');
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
const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });

async function measure(page) {
  return page.evaluate(() => {
    const c = document.getElementById('viewport');
    const r = c.getBoundingClientRect();
    const frame = (c.dataset.handFrame || '').split(',').map(Number);
    return { bufW: c.width, bufH: c.height, cssW: r.width, cssH: r.height, top: r.top, bottom: r.bottom, frame };
  });
}

function checkFrame(label, m) {
  assert.ok(Math.abs(m.bufW / m.bufH - m.cssW / m.cssH) < 0.01,
    `${label}: drawing ${m.bufW}x${m.bufH} must match its ${m.cssW.toFixed(0)}x${m.cssH.toFixed(0)} box`);
  assert.equal(m.frame.length, 4, `${label}: canvas must report the hand's screen box`);
  const [x0, y0, x1, y1] = m.frame;
  for (const v of m.frame) assert.ok(v >= 0 && v <= 1, `${label}: hand leaves the view (${m.frame.map((n) => n.toFixed(2))})`);
  assert.ok(Math.abs((x0 + x1) / 2 - 0.5) < 0.08, `${label}: hand not centred across (${((x0 + x1) / 2).toFixed(2)})`);
  assert.ok(Math.abs((y0 + y1) / 2 - 0.5) < 0.08, `${label}: hand not centred up-down (${((y0 + y1) / 2).toFixed(2)})`);
}

try {
  for (const [w, h, dpr] of [[1440, 900, 2], [1024, 768, 2], [375, 812, 3]]) {
    const label = `${w}x${h}`;
    const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: dpr });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.waitForFunction(() => document.getElementById('viewport').dataset.handFrame);
    await page.waitForTimeout(300);
    const m = await measure(page);
    checkFrame(label, m);
    if (w > 920) {
      assert.ok(m.bottom <= h + 1, `${label}: the hand stage must fit the window (bottom ${m.bottom} > ${h})`);
    } else {
      assert.ok(m.bottom <= h + 1, `${label}: the hand must be on the first screen (bottom ${m.bottom} > ${h})`);
    }
    // Side panel content changes height; the drawing must follow its box without a window resize.
    await page.getByRole('button', { name: /^M\b/ }).first().click();
    await page.waitForTimeout(300);
    checkFrame(`${label} after panel change`, await measure(page));
    console.log(`PASS ${label}: buffer ${m.bufW}x${m.bufH} in ${m.cssW.toFixed(0)}x${m.cssH.toFixed(0)} box; hand box ${m.frame.map((n) => n.toFixed(2)).join(',')}`);
    await page.close();
  }
} finally { await browser.close(); server.close(); }
