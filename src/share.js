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
  const chars = String(word ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, MAX_SPELL_LETTERS).toLowerCase();
  return `asl-${chars || 'fingerspelling'}.${ext}`;
}

export function formatByteSize(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function drawRoundedBox(ctx, x, y, w, h, r) {
  if (typeof ctx.beginPath !== 'function' || typeof ctx.quadraticCurveTo !== 'function') {
    ctx.fillRect(x, y, w, h);
    return;
  }
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
  ctx.fill();
  if (typeof ctx.stroke === 'function' && ctx.lineWidth > 0) ctx.stroke();
}

// Draws the live active-letter badge, word tape, and progress bar onto a clip frame.
export function drawClipOverlay(ctx, width, frameHeight, {
  letters = [],
  activeIndex = 0,
  activeLetter = '',
  phase = 'hold',
  progress = 0,
  mirrored = false,
} = {}) {
  const list = Array.isArray(letters) ? letters : [];
  if (!list.length || width < 40 || frameHeight < 40) return;

  const pad = Math.max(10, Math.round(width * 0.03));
  const isRest = phase === 'rest';
  const shownChar = isRest ? '·' : String(activeLetter || list[activeIndex] || '');

  ctx.save();

  // 1. Top-left active letter badge
  const badgeH = Math.max(38, Math.round(frameHeight * 0.125));
  const charBox = badgeH - 10;
  const stepLabel = isRest ? 'DONE' : `${Math.min(list.length, activeIndex + 1)} / ${list.length}`;
  const subLabel = mirrored ? 'ASL · LEFT' : 'ASL · RIGHT';
  const badgeW = Math.min(width - pad * 2, Math.max(charBox + 74, Math.round(width * 0.34)));

  ctx.fillStyle = 'rgba(14, 18, 28, 0.86)';
  ctx.strokeStyle = 'rgba(214, 176, 112, 0.55)';
  ctx.lineWidth = 1.5;
  drawRoundedBox(ctx, pad, pad, badgeW, badgeH, 10);

  // Highlighted letter square inside badge
  ctx.fillStyle = isRest ? 'rgba(152, 162, 179, 0.14)' : 'rgba(214, 176, 112, 0.2)';
  ctx.strokeStyle = isRest ? 'rgba(152, 162, 179, 0.35)' : '#d6b070';
  ctx.lineWidth = 1.25;
  drawRoundedBox(ctx, pad + 5, pad + 5, charBox, charBox, 7);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = isRest ? '#98a2b3' : '#d6b070';
  ctx.font = `700 ${Math.max(16, Math.round(charBox * 0.62))}px -apple-system, "Segoe UI", Roboto, sans-serif`;
  ctx.fillText(shownChar, pad + 5 + charBox / 2, pad + 5 + charBox / 2 + 1);

  const metaX = pad + charBox + 14;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ece6db';
  ctx.font = `700 ${Math.max(10, Math.round(badgeH * 0.27))}px -apple-system, "Segoe UI", Roboto, sans-serif`;
  ctx.fillText(stepLabel, metaX, pad + badgeH * 0.36);
  ctx.fillStyle = '#98a2b3';
  ctx.font = `600 ${Math.max(9, Math.round(badgeH * 0.2))}px -apple-system, "Segoe UI", Roboto, sans-serif`;
  ctx.fillText(subLabel, metaX, pad + badgeH * 0.69);

  // 2. Centered word progress tape near bottom of hand stage
  const maxVisible = Math.min(list.length, 10);
  const startIdx = list.length <= maxVisible
    ? 0
    : Math.max(0, Math.min(list.length - maxVisible, activeIndex - Math.floor(maxVisible / 2)));
  const visible = list.slice(startIdx, startIdx + maxVisible);
  const chipSize = Math.max(18, Math.min(28, Math.floor((width * 0.84 - (visible.length - 1) * 4) / visible.length)));
  const gap = Math.max(3, Math.round(chipSize * 0.16));
  const tapeInnerW = visible.length * chipSize + (visible.length - 1) * gap;
  const tapePadX = 8;
  const tapePadY = 5;
  const tapeW = tapeInnerW + tapePadX * 2;
  const tapeH = chipSize + tapePadY * 2;
  const tapeX = Math.round((width - tapeW) / 2);
  const tapeY = frameHeight - tapeH - Math.max(10, Math.round(frameHeight * 0.03));

  ctx.fillStyle = 'rgba(14, 18, 28, 0.84)';
  ctx.strokeStyle = 'rgba(35, 43, 62, 0.95)';
  ctx.lineWidth = 1;
  drawRoundedBox(ctx, tapeX, tapeY, tapeW, tapeH, 9);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `700 ${Math.max(11, Math.round(chipSize * 0.56))}px -apple-system, "Segoe UI", Roboto, sans-serif`;
  for (let i = 0; i < visible.length; i++) {
    const absIdx = startIdx + i;
    const isActive = !isRest && absIdx === activeIndex;
    const isDone = isRest || absIdx < activeIndex;
    const cx = tapeX + tapePadX + i * (chipSize + gap);
    const cy = tapeY + tapePadY;
    if (isActive) {
      ctx.fillStyle = 'rgba(214, 176, 112, 0.24)';
      ctx.strokeStyle = '#d6b070';
      ctx.lineWidth = 1.25;
      drawRoundedBox(ctx, cx, cy, chipSize, chipSize, 6);
      ctx.fillStyle = '#f6e2bc';
    } else {
      ctx.fillStyle = isDone ? '#c6ccd8' : '#7a8496';
    }
    ctx.fillText(visible[i], cx + chipSize / 2, cy + chipSize / 2 + 0.5);
  }

  // 3. Slim progress track along the bottom edge of the hand frame
  const barH = Math.max(3, Math.round(frameHeight * 0.008));
  const clampedProg = Math.max(0, Math.min(1, Number(progress) || 0));
  ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.fillRect(0, frameHeight - barH, width, barH);
  ctx.fillStyle = '#d6b070';
  ctx.fillRect(0, frameHeight - barH, Math.round(width * clampedProg), barH);

  ctx.restore();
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
