import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { encodeGif, buildPalette, lzwEncode } from '../src/gif.js';
import {
  DEFAULT_HOLD_SEC,
  DEFAULT_TAIL_SEC,
  DEFAULT_TRANSITION_SEC,
  evaluateWordTimeline,
  sampleClipSchedule,
  timelineDuration,
} from '../src/speller.js';
import { clipFileName, drawClipOverlay, formatByteSize } from '../src/share.js';

const ALL_36 = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ', ...'0123456789'];

// Minimal GIF89a parser + LZW decoder for strict binary verification in Node.
function parseAndDecodeGif(bytes) {
  const magic = Buffer.from(bytes.subarray(0, 6)).toString('ascii');
  assert.equal(magic, 'GIF89a', 'GIF must start with GIF89a header');
  const width = bytes[6] | (bytes[7] << 8);
  const height = bytes[8] | (bytes[9] << 8);
  const packed = bytes[10];
  const hasGct = Boolean(packed & 0x80);
  const gctSize = hasGct ? (1 << ((packed & 0x07) + 1)) : 0;

  let pos = 13;
  const palette = hasGct ? bytes.subarray(pos, pos + gctSize * 3) : null;
  pos += gctSize * 3;

  let hasNetscapeLoop = false;
  const frames = [];
  let pendingDelayCs = 0;

  while (pos < bytes.length) {
    const tag = bytes[pos++];
    if (tag === 0x3b) break; // Trailer
    if (tag === 0x21) {
      const label = bytes[pos++];
      if (label === 0xf9) {
        const blockSize = bytes[pos++];
        assert.equal(blockSize, 4);
        pendingDelayCs = bytes[pos + 1] | (bytes[pos + 2] << 8);
        pos += 4;
        assert.equal(bytes[pos++], 0, 'GCE block terminator');
      } else if (label === 0xff) {
        const appLen = bytes[pos++];
        const appId = Buffer.from(bytes.subarray(pos, pos + appLen)).toString('ascii');
        pos += appLen;
        if (appId === 'NETSCAPE2.0') hasNetscapeLoop = true;
        while (bytes[pos] !== 0) {
          pos += 1 + bytes[pos];
        }
        pos += 1;
      } else {
        while (bytes[pos] !== 0) pos += 1 + bytes[pos];
        pos += 1;
      }
    } else if (tag === 0x2c) {
      const x = bytes[pos] | (bytes[pos + 1] << 8);
      const y = bytes[pos + 2] | (bytes[pos + 3] << 8);
      const w = bytes[pos + 4] | (bytes[pos + 5] << 8);
      const h = bytes[pos + 6] | (bytes[pos + 7] << 8);
      const localPacked = bytes[pos + 8];
      pos += 9;
      if (localPacked & 0x80) {
        const lctSize = 1 << ((localPacked & 0x07) + 1);
        pos += lctSize * 3;
      }
      const minCodeSize = bytes[pos++];
      const lzwChunks = [];
      let totalLzw = 0;
      while (bytes[pos] !== 0) {
        const len = bytes[pos++];
        lzwChunks.push(bytes.subarray(pos, pos + len));
        totalLzw += len;
        pos += len;
      }
      pos += 1; // Block terminator

      const lzwStream = new Uint8Array(totalLzw);
      let off = 0;
      for (const ch of lzwChunks) {
        lzwStream.set(ch, off);
        off += ch.length;
      }
      const pixels = lzwDecode(lzwStream, minCodeSize, w * h);
      frames.push({ x, y, w, h, delayCs: pendingDelayCs, pixels });
    } else {
      throw new Error(`Unexpected GIF block tag 0x${tag.toString(16)} at ${pos - 1}`);
    }
  }

  return { magic, width, height, gctSize, palette, hasNetscapeLoop, frames, trailer: bytes[bytes.length - 1] };
}

function lzwDecode(stream, minCodeSize, expectedLen) {
  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;
  let codeSize = minCodeSize + 1;
  let nextCode = eoiCode + 1;
  const dict = new Array(4096);
  const reset = () => {
    for (let i = 0; i < clearCode; i++) dict[i] = [i];
    dict.length = eoiCode + 1;
    nextCode = eoiCode + 1;
    codeSize = minCodeSize + 1;
  };
  reset();

  let bitPos = 0;
  function readCode() {
    let val = 0;
    for (let b = 0; b < codeSize; b++) {
      const byteIdx = bitPos >> 3;
      const bitIdx = bitPos & 7;
      if (byteIdx >= stream.length) return eoiCode;
      if (stream[byteIdx] & (1 << bitIdx)) val |= 1 << b;
      bitPos++;
    }
    return val;
  }

  const out = [];
  let prev = null;
  for (;;) {
    const code = readCode();
    if (code === eoiCode) break;
    if (code === clearCode) {
      reset();
      prev = null;
      continue;
    }
    let entry;
    if (code < dict.length && dict[code]) {
      entry = dict[code];
    } else if (code === nextCode && prev) {
      entry = [...prev, prev[0]];
    } else {
      throw new Error(`Invalid LZW code ${code} (nextCode=${nextCode}, codeSize=${codeSize})`);
    }
    for (let i = 0; i < entry.length; i++) out.push(entry[i]);
    if (prev && nextCode < 4096) {
      dict[nextCode++] = [...prev, entry[0]];
      if (nextCode === (1 << codeSize) && codeSize < 12) codeSize++;
    }
    prev = entry;
  }
  assert.equal(out.length, expectedLen, `Decoded pixel count ${out.length} !== expected ${expectedLen}`);
  return Uint8Array.from(out);
}

test('pure-JS GIF89a encoder produces valid multi-frame looping binary with exact LZW roundtrip', () => {
  const width = 96;
  const height = 72;
  const frames = [];
  for (let f = 0; f < 5; f++) {
    const rgba = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        const movingSquare = x >= 10 + f * 12 && x < 34 + f * 12 && y >= 16 && y < 44;
        const noise = (((x * 97 + y * 53 + f * 19) * 2654435761) >>> 24) & 31;
        rgba[i] = movingSquare ? 214 : 16 + Math.floor((x / width) * 90) + noise;
        rgba[i + 1] = movingSquare ? 176 : 20 + Math.floor((y / height) * 70) + noise;
        rgba[i + 2] = movingSquare ? 112 : 34 + noise;
        rgba[i + 3] = 255;
      }
    }
    frames.push({ rgba, delayCs: 8 + f });
  }

  const gif = encodeGif({ width, height, frames, loop: 0 });
  assert.ok(gif instanceof Uint8Array);
  assert.ok(gif.length > 5000, `expected multi-frame GIF > 5KB, got ${gif.length} bytes`);
  assert.equal(gif[gif.length - 1], 0x3b, 'GIF must end with 0x3B trailer');

  const parsed = parseAndDecodeGif(gif);
  assert.equal(parsed.magic, 'GIF89a');
  assert.equal(parsed.width, width);
  assert.equal(parsed.height, height);
  assert.equal(parsed.gctSize, 256);
  assert.equal(parsed.hasNetscapeLoop, true);
  assert.equal(parsed.frames.length, 5);
  assert.deepEqual(parsed.frames.map((f) => f.delayCs), [8, 9, 10, 11, 12]);

  // Verify composite canvas pixel matches the gold moving square on each frame
  const canvas = new Uint8Array(width * height);
  for (let f = 0; f < parsed.frames.length; f++) {
    const fr = parsed.frames[f];
    for (let row = 0; row < fr.h; row++) {
      for (let col = 0; col < fr.w; col++) {
        canvas[(fr.y + row) * width + (fr.x + col)] = fr.pixels[row * fr.w + col];
      }
    }
    const sampleIdx = canvas[30 * width + (18 + f * 12)];
    const r = parsed.palette[sampleIdx * 3];
    const g = parsed.palette[sampleIdx * 3 + 1];
    const b = parsed.palette[sampleIdx * 3 + 2];
    assert.ok(Math.abs(r - 214) <= 16 && Math.abs(g - 176) <= 16 && Math.abs(b - 112) <= 16,
      `Frame ${f} square color mismatch: rgb(${r},${g},${b})`);
  }
});

test('GIF89a encoder handles identical frames, solid frames, and LZW dictionary resets cleanly', () => {
  const width = 48;
  const height = 48;
  const solid = new Uint8Array(width * height * 4);
  for (let i = 0; i < solid.length; i += 4) {
    solid[i] = 12; solid[i + 1] = 15; solid[i + 2] = 22; solid[i + 3] = 255;
  }
  const gif = encodeGif({ width, height, frames: [{ rgba: solid, delayMs: 100 }, { rgba: solid, delayMs: 120 }] });
  const parsed = parseAndDecodeGif(gif);
  assert.equal(parsed.frames.length, 2);
  assert.equal(parsed.frames[1].w, 1);
  assert.equal(parsed.frames[1].h, 1);
  assert.equal(parsed.frames[0].delayCs, 10);
  assert.equal(parsed.frames[1].delayCs, 12);

  // Stress LZW dictionary overflow (> 4096 codes) directly
  const noisy = new Uint8Array(20000);
  let seed = 1337;
  for (let i = 0; i < noisy.length; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    noisy[i] = seed & 0xff;
  }
  const encoded = lzwEncode(noisy, 8);
  const chunks = [];
  let p = 0;
  while (encoded[p] !== 0) {
    const len = encoded[p++];
    chunks.push(encoded.subarray(p, p + len));
    p += len;
  }
  const joined = Buffer.concat(chunks);
  const decoded = lzwDecode(joined, 8, noisy.length);
  assert.deepEqual(decoded, noisy, 'LZW encode/decode must round-trip losslessly past clearCode resets');

  const pal = buildPalette([{ rgba: solid }], 256);
  assert.equal(pal.length, 768);
});

test('all 36 poses (A-Z, 0-9) transition and hold smoothly across clip schedule and timeline', () => {
  const bundle = JSON.parse(readFileSync(new URL('../poses/speller-bundle.json', import.meta.url), 'utf8'));
  const getMotionPath = (ch) => bundle.poseMotionPaths?.[ch] || bundle.letters?.[ch]?.motion_path || null;

  for (const ch of ALL_36) {
    assert.ok(bundle.letters[ch], `missing letter metadata for ${ch}`);
    assert.ok(bundle.poseQuaternions[ch], `missing poseQuaternions for ${ch}`);
  }

  // Test full 36-pose sweep in two 18-pose batches (and verify every single pose hits transition + hold)
  const seenTransition = new Set();
  const seenHold = new Set();
  for (const batch of [ALL_36.slice(0, 18), ALL_36.slice(18)]) {
    const schedule = sampleClipSchedule(batch, {
      speed: 1.0,
      hasMotionPath: (ch) => Boolean(getMotionPath(ch)),
    });
    assert.ok(schedule.length > batch.length * 3, 'schedule must have multiple frames per pose');
    let prevProgress = -1;
    for (const item of schedule) {
      assert.ok(item.delayCs >= 4, 'frame delay must be >= 4cs');
      const step = evaluateWordTimeline(batch, item.elapsed, { getMotionPath });
      assert.ok(bundle.poseQuaternions[step.fromKey], `unknown fromKey ${step.fromKey}`);
      assert.ok(bundle.poseQuaternions[step.toKey], `unknown toKey ${step.toKey}`);
      assert.ok(step.alpha >= 0 && step.alpha <= 1, `alpha out of range: ${step.alpha}`);
      assert.ok(step.progress >= prevProgress, 'progress must be monotonically non-decreasing');
      prevProgress = step.progress;
      if (step.phase === 'transition') seenTransition.add(step.activeLetter);
      if (step.phase === 'hold') seenHold.add(step.activeLetter);
    }
  }

  assert.equal(seenTransition.size, 36, 'all 36 poses must pass through smooth transition');
  assert.equal(seenHold.size, 36, 'all 36 poses must reach hold pose');

  // Verify dynamic motion paths (J and Z) and double-letter bounce (HELLO / JAZZ)
  const segDur = DEFAULT_TRANSITION_SEC + DEFAULT_HOLD_SEC;
  const jazz = ['J', 'A', 'Z', 'Z'];
  const jMidHold = evaluateWordTimeline(jazz, DEFAULT_TRANSITION_SEC + DEFAULT_HOLD_SEC * 0.5, { getMotionPath });
  assert.equal(jMidHold.activeLetter, 'J');
  assert.equal(jMidHold.phase, 'hold');
  assert.ok(Array.isArray(jMidHold.motionOffset) && Math.hypot(...jMidHold.motionOffset) > 0, 'J must animate motion_path');

  const zzBounce = evaluateWordTimeline(jazz, segDur * 3 + DEFAULT_TRANSITION_SEC * 0.5, { getMotionPath });
  assert.equal(zzBounce.activeLetter, 'Z');
  assert.equal(zzBounce.phase, 'transition');
  assert.ok(zzBounce.bounceOffsetX > 0, 'repeated Z->Z must apply double-letter bounce');

  const tail = evaluateWordTimeline(jazz, segDur * 4 + DEFAULT_TAIL_SEC * 0.5, { getMotionPath });
  assert.equal(tail.phase, 'rest');
  assert.equal(tail.toKey, 'NEUTRAL');
  assert.equal(timelineDuration(4), segDur * 4 + DEFAULT_TAIL_SEC);
});

test('clip overlay and filename helpers support A-Z and 0-9 cleanly', () => {
  assert.equal(clipFileName('HELLO', 'gif'), 'asl-hello.gif');
  assert.equal(clipFileName('2026', 'gif'), 'asl-2026.gif');
  assert.equal(clipFileName('A1-B2!', 'gif'), 'asl-a1b2.gif');
  assert.equal(formatByteSize(512), '512 B');
  assert.equal(formatByteSize(184320), '180 KB');

  const texts = [];
  const ctx = {
    fillStyle: '', strokeStyle: '', lineWidth: 0, font: '', textAlign: '', textBaseline: '',
    save() {}, restore() {}, fillRect() {},
    fillText(s) { texts.push(s); },
  };
  drawClipOverlay(ctx, 400, 400, {
    letters: ['H', 'E', 'L', 'L', 'O'],
    activeIndex: 1,
    activeLetter: 'E',
    phase: 'hold',
    progress: 0.35,
    mirrored: false,
  });
  assert.ok(texts.includes('E'), 'active letter drawn in badge');
  assert.ok(texts.includes('2 / 5'), 'step counter drawn in badge');
  assert.ok(texts.includes('ASL · RIGHT'), 'hand side drawn in badge');
  for (const ch of ['H', 'E', 'L', 'O']) assert.ok(texts.includes(ch), `tape char ${ch} drawn`);
});
