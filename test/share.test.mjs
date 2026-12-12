import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  REVIEW_NOTICE,
  SITE_ADDRESS,
  MAX_SPELL_LETTERS,
  cleanSpellLetters,
  readSpellParam,
  buildSpellUrl,
  chooseSaveMode,
  pickClipType,
  clipFileName,
  drawBurnIn,
  burnInHeight,
  stripLayout,
  shareLink,
} from '../src/share.js';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('burned-in notice uses the same words as the site banner', () => {
  assert.equal(REVIEW_NOTICE, 'MACHINE-CHECKED · PENDING FLUENT DEAF SIGNER REVIEW');
  assert.ok(html.includes(`<strong>${REVIEW_NOTICE}</strong>`), 'banner must still carry the notice');
  assert.equal(SITE_ADDRESS, 'loopfunder.github.io/fingerspelling-asl');
});

test('spell letters keep A to Z only, upper-cased, at most 24', () => {
  assert.equal(MAX_SPELL_LETTERS, 24);
  assert.equal(cleanSpellLetters('Mía-Rose 2026!'), 'MAROSE');
  assert.equal(cleanSpellLetters('jo hn'), 'JOHN');
  assert.equal(cleanSpellLetters('<script>alert(1)</script>'), 'SCRIPTALERTSCRIPT');
  assert.equal(cleanSpellLetters('a'.repeat(40)), 'A'.repeat(24));
  assert.equal(cleanSpellLetters(null), '');
  assert.equal(cleanSpellLetters('1234'), '');
});

test('?spell is read from the query and nothing else', () => {
  assert.equal(readSpellParam('?spell=hello'), 'HELLO');
  assert.equal(readSpellParam('?spell=he%20llo%3Cb%3E'), 'HELLOB');
  assert.equal(readSpellParam('?other=x'), '');
  assert.equal(readSpellParam(''), '');
  assert.equal(readSpellParam('?spell=' + 'z'.repeat(30)), 'Z'.repeat(24));
});

test('share link carries only ?spell=<letters>', () => {
  const page = 'https://loopfunder.github.io/fingerspelling-asl/index.html?utm=x&spell=OLD#top';
  assert.equal(buildSpellUrl(page, 'Ana 3'), 'https://loopfunder.github.io/fingerspelling-asl/index.html?spell=ANA');
  assert.equal(buildSpellUrl('http://127.0.0.1:8080/', 'deaf'), 'http://127.0.0.1:8080/?spell=DEAF');
  assert.equal(buildSpellUrl('http://127.0.0.1:8080/?spell=X', '2026'), 'http://127.0.0.1:8080/');
});

test('save mode: clip where the browser can record a canvas, picture otherwise', () => {
  const rec = function MediaRecorder() {};
  rec.isTypeSupported = () => true;
  assert.equal(chooseSaveMode({ MediaRecorder: rec, canCaptureCanvas: true }), 'clip');
  assert.equal(chooseSaveMode({ MediaRecorder: undefined, canCaptureCanvas: true }), 'picture');
  assert.equal(chooseSaveMode({ MediaRecorder: rec, canCaptureCanvas: false }), 'picture');
  const none = function MediaRecorder() {};
  none.isTypeSupported = () => false;
  assert.equal(chooseSaveMode({ MediaRecorder: none, canCaptureCanvas: true }), 'picture');
});

test('clip type prefers MP4, then WebM', () => {
  assert.deepEqual(pickClipType((t) => t.startsWith('video/mp4')), { mime: 'video/mp4;codecs=avc1.42E01E', ext: 'mp4' });
  assert.deepEqual(pickClipType((t) => t === 'video/mp4'), { mime: 'video/mp4', ext: 'mp4' });
  assert.deepEqual(pickClipType((t) => t === 'video/webm;codecs=vp9'), { mime: 'video/webm;codecs=vp9', ext: 'webm' });
  assert.equal(pickClipType(() => false), null);
  assert.equal(clipFileName('HELLO', 'webm'), 'asl-hello.webm');
  assert.equal(clipFileName('', 'png'), 'asl-fingerspelling.png');
});

function fakeContext() {
  const texts = [];
  let fontPx = 10;
  return {
    texts,
    set font(v) { fontPx = Number(/(\d+(?:\.\d+)?)px/.exec(v)[1]); },
    get font() { return `${fontPx}px sans-serif`; },
    fillStyle: '', textAlign: '', textBaseline: '', globalAlpha: 1,
    measureText: (s) => ({ width: s.length * fontPx * 0.6 }),
    fillRect() {},
    fillText(s, x) { texts.push({ s, x, width: s.length * fontPx * 0.6 }); },
    save() {}, restore() {},
  };
}

for (const [w, h] of [[2140, 1734], [1308, 1414], [750, 920]]) {
  test(`burn-in at ${w}x${h} carries the word, notice and address, all inside the frame`, () => {
    const ctx = fakeContext();
    const band = drawBurnIn(ctx, w, h, 'HELLO');
    assert.equal(band, burnInHeight(w, h));
    assert.ok(band > 0 && band < h / 3);
    const all = ctx.texts.map((t) => t.s);
    assert.ok(all.includes(REVIEW_NOTICE), 'notice burned in');
    assert.ok(all.includes(SITE_ADDRESS), 'site address burned in');
    assert.ok(all.includes('HELLO'), 'word burned in');
    for (const t of ctx.texts) assert.ok(t.width <= w * 0.94, `"${t.s}" too wide for ${w}px`);
  });
}

test('picture strip wraps at 8 letters a row', () => {
  assert.deepEqual(stripLayout(5, 200), { cols: 5, rows: 1, width: 1000, height: 200 });
  assert.deepEqual(stripLayout(24, 200), { cols: 8, rows: 3, width: 1600, height: 600 });
  assert.deepEqual(stripLayout(0, 200), { cols: 1, rows: 1, width: 200, height: 200 });
});

test('share link uses the device share sheet when there is one', async () => {
  const calls = [];
  const nav = { share: async (d) => { calls.push(d); }, clipboard: { writeText: async () => { throw new Error('no'); } } };
  assert.equal(await shareLink({ url: 'u', title: 't', text: 'x' }, nav), 'shared');
  assert.deepEqual(calls, [{ url: 'u', title: 't', text: 'x' }]);
});

test('share sheet cancelled by the visitor is not an error and copies nothing', async () => {
  let copied = false;
  const nav = {
    share: async () => { const e = new Error('cancel'); e.name = 'AbortError'; throw e; },
    clipboard: { writeText: async () => { copied = true; } },
  };
  assert.equal(await shareLink({ url: 'u' }, nav), 'cancelled');
  assert.equal(copied, false);
});

test('without a share sheet the link is copied; without a clipboard it is shown', async () => {
  let copied = '';
  assert.equal(await shareLink({ url: 'u1' }, { clipboard: { writeText: async (s) => { copied = s; } } }), 'copied');
  assert.equal(copied, 'u1');
  assert.equal(await shareLink({ url: 'u2' }, {}), 'manual');
  const failing = { share: async () => { throw new Error('NotAllowed'); }, clipboard: { writeText: async (s) => { copied = s; } } };
  assert.equal(await shareLink({ url: 'u3' }, failing), 'copied');
});

test('the word field can shrink to leave the Spell button visible on narrow screens', () => {
  // The default intrinsic width of a text input can exceed the remaining row width.
  const rule = /input\[type="text"\]\s*\{([^}]*)\}/.exec(html)?.[1];
  assert.ok(rule, 'Missing word input styles');
  assert.match(rule, /(?:^|;)\s*min-(?:width|inline-size)\s*:\s*0(?:px)?\s*(?:;|$)/);
});
