// Pure-JS animated GIF89a encoder with adaptive median-cut palette quantization
// and LZW compression. Zero external dependencies; runs in browsers and Node.

function buildHistogram5Bit(frames) {
  const counts = new Uint32Array(32768);
  const sumR = new Float64Array(32768);
  const sumG = new Float64Array(32768);
  const sumB = new Float64Array(32768);
  const frameCount = frames.length;
  // Sample densely on small/short clips and stride slightly on long clips to stay fast.
  const totalPixels = frames.reduce((acc, f) => acc + (f.rgba.length >>> 2), 0);
  const stride = totalPixels > 600_000 ? Math.max(1, Math.floor(totalPixels / 450_000)) : 1;

  for (let fi = 0; fi < frameCount; fi++) {
    const rgba = frames[fi].rgba;
    const step = stride * 4;
    for (let i = (fi % stride) * 4; i < rgba.length; i += step) {
      const r = rgba[i];
      const g = rgba[i + 1];
      const b = rgba[i + 2];
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      counts[key] += 1;
      sumR[key] += r;
      sumG[key] += g;
      sumB[key] += b;
    }
  }

  const bins = [];
  for (let key = 0; key < 32768; key++) {
    const count = counts[key];
    if (!count) continue;
    bins.push({
      r: sumR[key] / count,
      g: sumG[key] / count,
      b: sumB[key] / count,
      count,
    });
  }
  return bins;
}

function makeBox(bins) {
  let minR = 255; let maxR = 0;
  let minG = 255; let maxG = 0;
  let minB = 255; let maxB = 0;
  let count = 0;
  for (let i = 0; i < bins.length; i++) {
    const p = bins[i];
    if (p.r < minR) minR = p.r;
    if (p.r > maxR) maxR = p.r;
    if (p.g < minG) minG = p.g;
    if (p.g > maxG) maxG = p.g;
    if (p.b < minB) minB = p.b;
    if (p.b > maxB) maxB = p.b;
    count += p.count;
  }
  const dR = maxR - minR;
  const dG = maxG - minG;
  const dB = maxB - minB;
  const maxSpan = Math.max(dR, dG, dB);
  const channel = dG >= dR && dG >= dB ? 'g' : (dR >= dB ? 'r' : 'b');
  // Weight span by sqrt(count) so smooth gradients and small high-contrast accents both get entries.
  const score = bins.length > 1 ? maxSpan * Math.sqrt(count) : 0;
  return { bins, count, channel, score };
}

export function buildPalette(frames, maxColors = 256) {
  const paletteSize = Math.max(2, Math.min(256, maxColors));
  const palette = new Uint8Array(256 * 3);
  const bins = buildHistogram5Bit(frames);
  if (bins.length === 0) return palette;

  const boxes = [makeBox(bins)];
  while (boxes.length < paletteSize) {
    let bestIdx = -1;
    let bestScore = 0;
    for (let i = 0; i < boxes.length; i++) {
      if (boxes[i].score > bestScore) {
        bestScore = boxes[i].score;
        bestIdx = i;
      }
    }
    if (bestIdx === -1) break;

    const box = boxes[bestIdx];
    const ch = box.channel;
    const sorted = box.bins.sort((a, b) => a[ch] - b[ch]);
    const half = box.count / 2;
    let acc = 0;
    let split = 1;
    for (let i = 0; i < sorted.length - 1; i++) {
      acc += sorted[i].count;
      split = i + 1;
      if (acc >= half) break;
    }
    const left = sorted.slice(0, split);
    const right = sorted.slice(split);
    boxes.splice(bestIdx, 1, makeBox(left), makeBox(right));
  }

  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    let sr = 0; let sg = 0; let sb = 0; let total = 0;
    for (let j = 0; j < b.bins.length; j++) {
      const p = b.bins[j];
      sr += p.r * p.count;
      sg += p.g * p.count;
      sb += p.b * p.count;
      total += p.count;
    }
    const off = i * 3;
    palette[off] = Math.max(0, Math.min(255, Math.round(sr / total)));
    palette[off + 1] = Math.max(0, Math.min(255, Math.round(sg / total)));
    palette[off + 2] = Math.max(0, Math.min(255, Math.round(sb / total)));
  }

  return palette;
}

function nearestColorIndex(r, g, b, palette, colorCount) {
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < colorCount; i++) {
    const off = i * 3;
    const dr = r - palette[off];
    const dg = g - palette[off + 1];
    const db = b - palette[off + 2];
    const dist = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
      if (dist === 0) break;
    }
  }
  return bestIdx;
}

export function quantizeFrame(rgba, palette, lut, colorCount = 256) {
  const pixelCount = rgba.length >>> 2;
  const out = new Uint8Array(pixelCount);
  for (let p = 0, i = 0; p < pixelCount; p++, i += 4) {
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    let idx = lut[key];
    if (idx === -1) {
      // Representative RGB for this 5-bit bin
      const rr = (r & 0xf8) | 0x04;
      const gg = (g & 0xf8) | 0x04;
      const bb = (b & 0xf8) | 0x04;
      idx = nearestColorIndex(rr, gg, bb, palette, colorCount);
      lut[key] = idx;
    }
    out[p] = idx;
  }
  return out;
}

export function lzwEncode(indices, minCodeSize = 8) {
  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;
  let nextCode = eoiCode + 1;
  let codeSize = minCodeSize + 1;

  const HASH_SIZE = 8192;
  const HASH_MASK = HASH_SIZE - 1;
  const keys = new Int32Array(HASH_SIZE);
  keys.fill(-1);
  const vals = new Int16Array(HASH_SIZE);

  // Dynamic byte buffer
  let cap = Math.max(256, indices.length + 64);
  let buf = new Uint8Array(cap);
  let len = 0;

  function ensure(extra) {
    if (len + extra <= cap) return;
    while (cap < len + extra) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(buf.subarray(0, len));
    buf = next;
  }

  const sub = new Uint8Array(255);
  let subLen = 0;
  let bitBuf = 0;
  let bitCount = 0;

  function flushSub() {
    if (subLen === 0) return;
    ensure(subLen + 1);
    buf[len++] = subLen;
    buf.set(sub.subarray(0, subLen), len);
    len += subLen;
    subLen = 0;
  }

  function emit(code) {
    bitBuf |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      sub[subLen++] = bitBuf & 0xff;
      bitBuf >>>= 8;
      bitCount -= 8;
      if (subLen === 255) flushSub();
    }
  }

  emit(clearCode);
  if (indices.length > 0) {
    let prefix = indices[0];
    for (let i = 1; i < indices.length; i++) {
      const k = indices[i];
      const key = (prefix << 8) | k;
      let slot = ((prefix << 4) ^ k ^ (prefix >>> 2)) & HASH_MASK;
      let found = -1;
      while (keys[slot] !== -1) {
        if (keys[slot] === key) {
          found = vals[slot];
          break;
        }
        slot = (slot + 1) & HASH_MASK;
      }
      if (found !== -1) {
        prefix = found;
      } else {
        emit(prefix);
        if (nextCode < 4096) {
          keys[slot] = key;
          vals[slot] = nextCode;
          if (nextCode === (1 << codeSize) && codeSize < 12) {
            codeSize += 1;
          }
          nextCode += 1;
        } else {
          emit(clearCode);
          keys.fill(-1);
          nextCode = eoiCode + 1;
          codeSize = minCodeSize + 1;
        }
        prefix = k;
      }
    }
    emit(prefix);
    if (nextCode === (1 << codeSize) && codeSize < 12) {
      codeSize += 1;
    }
  }
  emit(eoiCode);
  if (bitCount > 0) {
    sub[subLen++] = bitBuf & 0xff;
  }
  flushSub();
  ensure(1);
  buf[len++] = 0; // Block terminator

  return buf.subarray(0, len);
}

function findDirtyRect(prev, curr, width, height) {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (prev[row + x] !== curr[row + x]) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) {
    return { x: 0, y: 0, w: 1, h: 1 };
  }
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

function cropIndices(indices, width, rect) {
  if (rect.x === 0 && rect.y === 0 && rect.w === width && rect.h * width === indices.length) {
    return indices;
  }
  const sub = new Uint8Array(rect.w * rect.h);
  for (let row = 0; row < rect.h; row++) {
    const srcOff = (rect.y + row) * width + rect.x;
    sub.set(indices.subarray(srcOff, srcOff + rect.w), row * rect.w);
  }
  return sub;
}

function writeU16LE(arr, off, val) {
  arr[off] = val & 0xff;
  arr[off + 1] = (val >>> 8) & 0xff;
}

export function encodeGif({ width, height, frames, loop = 0 }) {
  if (!Number.isInteger(width) || width <= 0 || width > 65535) {
    throw new Error(`Invalid GIF width: ${width}`);
  }
  if (!Number.isInteger(height) || height <= 0 || height > 65535) {
    throw new Error(`Invalid GIF height: ${height}`);
  }
  if (!Array.isArray(frames) || frames.length === 0) {
    throw new Error('encodeGif requires at least one frame');
  }
  const expectedBytes = width * height * 4;
  for (let i = 0; i < frames.length; i++) {
    if (!frames[i]?.rgba || frames[i].rgba.length !== expectedBytes) {
      throw new Error(`Frame ${i} RGBA length mismatch (expected ${expectedBytes})`);
    }
  }

  const palette = buildPalette(frames, 256);
  const lut = new Int16Array(32768);
  lut.fill(-1);

  const chunks = [];
  let totalBytes = 0;
  function pushChunk(chunk) {
    chunks.push(chunk);
    totalBytes += chunk.length;
  }

  // Header + Logical Screen Descriptor (13 bytes)
  const header = new Uint8Array(13);
  // "GIF89a"
  header[0] = 0x47; header[1] = 0x49; header[2] = 0x46;
  header[3] = 0x38; header[4] = 0x39; header[5] = 0x61;
  writeU16LE(header, 6, width);
  writeU16LE(header, 8, height);
  // Global color table flag (0x80) | color res 8-bit (0x70) | 256 entries (0x07)
  header[10] = 0xf7;
  header[11] = 0; // Background color index
  header[12] = 0; // Pixel aspect ratio
  pushChunk(header);

  // Global Color Table (256 * 3 = 768 bytes)
  pushChunk(palette);

  // NETSCAPE2.0 looping extension (19 bytes)
  if (frames.length > 1 && loop !== null && loop >= 0) {
    const netscape = new Uint8Array([
      0x21, 0xff, 0x0b,
      0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30, // NETSCAPE2.0
      0x03, 0x01,
      loop & 0xff, (loop >>> 8) & 0xff,
      0x00,
    ]);
    pushChunk(netscape);
  }

  let prevIndexed = null;
  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i];
    const indexed = quantizeFrame(frame.rgba, palette, lut, 256);
    const delayCs = frame.delayCs !== undefined
      ? Math.max(2, Math.round(frame.delayCs))
      : Math.max(2, Math.round((frame.delayMs ?? 80) / 10));

    // Graphic Control Extension (8 bytes): disposal = 1 (do not dispose)
    const gce = new Uint8Array(8);
    gce[0] = 0x21;
    gce[1] = 0xf9;
    gce[2] = 0x04;
    gce[3] = 0x04; // disposal method 1 (keep previous)
    writeU16LE(gce, 4, delayCs);
    gce[6] = 0x00;
    gce[7] = 0x00;
    pushChunk(gce);

    const rect = prevIndexed ? findDirtyRect(prevIndexed, indexed, width, height) : { x: 0, y: 0, w: width, h: height };
    const subIndices = cropIndices(indexed, width, rect);

    // Image Descriptor (10 bytes) + LZW min code size (1 byte)
    const desc = new Uint8Array(11);
    desc[0] = 0x2c;
    writeU16LE(desc, 1, rect.x);
    writeU16LE(desc, 3, rect.y);
    writeU16LE(desc, 5, rect.w);
    writeU16LE(desc, 7, rect.h);
    desc[9] = 0x00; // use global color table, non-interlaced
    desc[10] = 8; // LZW minimum code size for 256 colors
    pushChunk(desc);

    pushChunk(lzwEncode(subIndices, 8));
    prevIndexed = indexed;
  }

  // GIF Trailer (0x3B)
  pushChunk(new Uint8Array([0x3b]));

  const out = new Uint8Array(totalBytes);
  let offset = 0;
  for (let i = 0; i < chunks.length; i++) {
    out.set(chunks[i], offset);
    offset += chunks[i].length;
  }
  return out;
}
