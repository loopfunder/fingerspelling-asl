// "My name in ASL": share link, saved clip and saved picture helpers for the Word Speller.
// Pure helpers (no DOM access at import time) so they can be tested in Node.
// Nothing here sends data anywhere: links are built locally, files are made in the browser.

// Same words as the banner at the top of index.html.
export const REVIEW_NOTICE = 'MACHINE-CHECKED · PENDING FLUENT DEAF SIGNER REVIEW';
export const SITE_ADDRESS = 'loopfunder.github.io/fingerspelling-asl';
export const MAX_SPELL_LETTERS = 24;

// Letters A to Z only, upper-cased, at most 24. Everything else is dropped.
export function cleanSpellLetters(raw) {
  return String(raw ?? '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, MAX_SPELL_LETTERS);
}

export function readSpellParam(search) {
  const params = new URLSearchParams(String(search ?? ''));
  return cleanSpellLetters(params.get('spell'));
}

// The page address with no query or fragment except ?spell=<letters>.
export function buildSpellUrl(pageHref, word) {
  const url = new URL(pageHref);
  url.search = '';
  url.hash = '';
  const letters = cleanSpellLetters(word);
  if (letters) url.searchParams.set('spell', letters);
  return url.toString();
}

// H.264 MP4 first: it plays on phones and in most apps a clip gets shared to.
const CLIP_TYPES = [
  { mime: 'video/mp4;codecs=avc1.42E01E', ext: 'mp4' },
  { mime: 'video/mp4', ext: 'mp4' },
  { mime: 'video/webm;codecs=vp9', ext: 'webm' },
  { mime: 'video/webm;codecs=vp8', ext: 'webm' },
  { mime: 'video/webm', ext: 'webm' },
];

export function pickClipType(isTypeSupported) {
  if (typeof isTypeSupported !== 'function') return null;
  for (const t of CLIP_TYPES) {
    try {
      if (isTypeSupported(t.mime)) return { ...t };
    } catch { /* treat as unsupported */ }
  }
  return null;
}

// 'clip' when the browser's own recorder can record a canvas stream, 'picture' otherwise.
export function chooseSaveMode({ MediaRecorder, canCaptureCanvas }) {
  if (typeof MediaRecorder !== 'function' || !canCaptureCanvas) return 'picture';
  return pickClipType(MediaRecorder.isTypeSupported?.bind(MediaRecorder)) ? 'clip' : 'picture';
}

export function clipFileName(word, ext) {
  const letters = cleanSpellLetters(word).toLowerCase();
  return `asl-${letters || 'fingerspelling'}.${ext}`;
}

// Height of the caption band burned into the bottom of a clip or picture.
export function burnInHeight(width, height) {
  return Math.round(Math.min(height * 0.22, Math.max(84, Math.min(width, height) * 0.17)));
}

function fitFont(ctx, text, weight, maxPx, maxWidth) {
  let px = maxPx;
  for (;;) {
    ctx.font = `${weight} ${px}px -apple-system, "Segoe UI", Roboto, sans-serif`;
    if (ctx.measureText(text).width <= maxWidth || px <= 8) return px;
    px = Math.max(8, Math.floor(px * 0.92));
  }
}

// Burns the word, the review notice and the site address into the bottom of the frame.
// Returns the band height.
export function drawBurnIn(ctx, width, height, word) {
  const band = burnInHeight(width, height);
  const top = height - band;
  const maxWidth = width * 0.92;
  const cx = width / 2;
  ctx.save();
  ctx.globalAlpha = 0.86;
  ctx.fillStyle = '#0b0e15';
  ctx.fillRect(0, top, width, band);
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#f59e0b';
  ctx.fillRect(0, top, width, Math.max(2, Math.round(band * 0.03)));
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  // The word as spelled on screen (letters and digits), not a link value.
  const letters = String(word ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, MAX_SPELL_LETTERS);
  fitFont(ctx, letters || ' ', 700, Math.round(band * 0.34), maxWidth);
  ctx.fillStyle = '#ece6db';
  if (letters) ctx.fillText(letters, cx, top + band * 0.27);

  fitFont(ctx, REVIEW_NOTICE, 700, Math.round(band * 0.17), maxWidth);
  ctx.fillStyle = '#fcd34d';
  ctx.fillText(REVIEW_NOTICE, cx, top + band * 0.6);

  fitFont(ctx, SITE_ADDRESS, 500, Math.round(band * 0.15), maxWidth);
  ctx.fillStyle = '#98a2b3';
  ctx.fillText(SITE_ADDRESS, cx, top + band * 0.84);
  ctx.restore();
  return band;
}

// Grid for the "Save picture" strip: one cell per letter, at most 8 a row.
export function stripLayout(count, cell) {
  const n = Math.max(1, count);
  const cols = Math.min(n, 8);
  const rows = Math.ceil(n / cols);
  return { cols, rows, width: cols * cell, height: rows * cell };
}

// Device share sheet when there is one; otherwise copy the link; otherwise the caller shows it.
export async function shareLink(data, nav) {
  if (nav && typeof nav.share === 'function') {
    try {
      await nav.share(data);
      return 'shared';
    } catch (err) {
      if (err && err.name === 'AbortError') return 'cancelled';
    }
  }
  if (nav && nav.clipboard && typeof nav.clipboard.writeText === 'function') {
    try {
      await nav.clipboard.writeText(data.url);
      return 'copied';
    } catch { /* fall through */ }
  }
  return 'manual';
}
