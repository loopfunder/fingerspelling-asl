#!/usr/bin/env node
// Build a deterministic, self-contained release archive for fingerspelling-asl:
//   fingerspelling-asl-<commit12>.zip
//
// Usage:
//   node tools/remix/build-release.mjs --out dist --usdz --verify --blender blender --credits desk/credits.json
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { stageBlenderSources } from './stage-blender-sources.mjs';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import { buildFormats } from './build-formats.mjs';
import { buildPoseCatalog, poseCatalogText, poseIds } from './build-pose-catalog.mjs';
import {
  assertCleanMaker, assertCreditMatchesMaker, CATALOG_DIR, gitCommit, isMainModule, LICENCE,
  loadDeskCredits, PROJECT, PROJECT_SLUG, PROJECT_TITLE, readGitIdentityNames,
} from './lib.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
// Fixed DOS timestamp: 1980-01-01 00:00:00 (ensures deterministic zip bytes across runs/hosts)
const DOS_TIME_1980 = 0x0000;
const DOS_DATE_1980 = 0x0021;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function writeZip(entries) {
  // entries: Array<{ name: string, data: Buffer }>
  const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of sorted) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8');
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    const compressed = deflateRawSync(raw, { level: 6 });
    const useStore = compressed.length >= raw.length;
    const method = useStore ? 0 : 8;
    const payload = useStore ? raw : compressed;
    const crc = crc32(raw);

    const localHead = Buffer.alloc(30);
    localHead.writeUInt32LE(0x04034b50, 0);
    localHead.writeUInt16LE(20, 4); // version needed
    localHead.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHead.writeUInt16LE(method, 8);
    localHead.writeUInt16LE(DOS_TIME_1980, 10);
    localHead.writeUInt16LE(DOS_DATE_1980, 12);
    localHead.writeUInt32LE(crc, 14);
    localHead.writeUInt32LE(payload.length, 18);
    localHead.writeUInt32LE(raw.length, 22);
    localHead.writeUInt16LE(nameBuf.length, 26);
    localHead.writeUInt16LE(0, 28);

    localParts.push(localHead, nameBuf, payload);

    const centralHead = Buffer.alloc(46);
    centralHead.writeUInt32LE(0x02014b50, 0);
    centralHead.writeUInt16LE(0x031e, 4); // Unix + PKZIP 3.0
    centralHead.writeUInt16LE(20, 6);
    centralHead.writeUInt16LE(0x0800, 8);
    centralHead.writeUInt16LE(method, 10);
    centralHead.writeUInt16LE(DOS_TIME_1980, 12);
    centralHead.writeUInt16LE(DOS_DATE_1980, 14);
    centralHead.writeUInt32LE(crc, 16);
    centralHead.writeUInt32LE(payload.length, 20);
    centralHead.writeUInt32LE(raw.length, 24);
    centralHead.writeUInt16LE(nameBuf.length, 28);
    centralHead.writeUInt16LE(0, 30);
    centralHead.writeUInt16LE(0, 32);
    centralHead.writeUInt16LE(0, 34);
    centralHead.writeUInt16LE(0, 36);
    centralHead.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    centralHead.writeUInt32LE(offset, 42);

    centralParts.push(centralHead, nameBuf);
    offset += localHead.length + nameBuf.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(sorted.length, 8);
  eocd.writeUInt16LE(sorted.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

export function readZipEntries(zipBuf) {
  const entries = [];
  let eocdOff = -1;
  for (let i = zipBuf.length - 22; i >= 0; i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOff = i;
      break;
    }
  }
  if (eocdOff < 0) throw new Error('Invalid zip: missing EOCD');
  const count = zipBuf.readUInt16LE(eocdOff + 10);
  let off = zipBuf.readUInt32LE(eocdOff + 16);
  for (let i = 0; i < count; i++) {
    if (zipBuf.readUInt32LE(off) !== 0x02014b50) throw new Error('Invalid central directory header');
    const compSize = zipBuf.readUInt32LE(off + 20);
    const uncompSize = zipBuf.readUInt32LE(off + 24);
    const nameLen = zipBuf.readUInt16LE(off + 28);
    const extraLen = zipBuf.readUInt16LE(off + 30);
    const commentLen = zipBuf.readUInt16LE(off + 32);
    const name = zipBuf.subarray(off + 46, off + 46 + nameLen).toString('utf8');
    entries.push({ name, compSize, uncompSize });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

export function creditsText(catalog) {
  const lines = [
    `${PROJECT_TITLE} — Contributor Credits`,
    '',
    ...(Array.isArray(LICENCE.credits_intro) ? LICENCE.credits_intro : [LICENCE.summary]),
    `  ${LICENCE.credit_line}`,
    '',
    'Poses:',
  ];
  for (const p of catalog.poses) {
    assertCleanMaker(p.maker, { verifiedDeskMaker: true, context: p.id });
    assertCreditMatchesMaker({ maker: p.maker, credit: p.credit, context: p.id });
    lines.push(`- ${p.credit}`);
  }
  lines.push('');
  return lines.join('\n');
}

function collectFiles(dir, prefix = '') {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const abs = join(dir, name);
    const rel = prefix ? `${prefix}/${name}` : name;
    if (statSync(abs).isDirectory()) {
      out.push(...collectFiles(abs, rel));
    } else {
      out.push({ name: rel, data: readFileSync(abs) });
    }
  }
  return out;
}

export function buildRelease({
  root = ROOT,
  outDir = join(ROOT, 'dist'),
  commit = gitCommit(root),
  usdz = false,
  verify = false,
  blender = process.env.BLENDER || 'blender',
  creditsPath = null,
  allowUnverifiedMakers = false,
  log = console.log,
} = {}) {
  if (!/^[0-9a-f]{40}$/.test(commit ?? '')) throw new Error('commit must be a full 40-character sha');
  const name = `${PROJECT_SLUG}-${commit.slice(0, 12)}`;
  const stage = join(outDir, name);
  const zipPath = join(outDir, `${name}.zip`);

  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });

  const copyIfExists = (rel) => {
    const src = join(root, rel);
    if (!existsSync(src)) return;
    const dst = join(stage, rel);
    mkdirSync(dirname(dst), { recursive: true });
    cpSync(src, dst, { recursive: true });
  };

  const useSrc = join(root, 'use.txt');
  if (!existsSync(useSrc)) {
    throw new Error('missing required use.txt');
  }
  cpSync(useSrc, join(stage, 'use.txt'));

  for (const rel of ['reviews.json', 'tools/rig/rig-spec.json', 'poses/index.json', ...(LICENCE.files ?? [])]) {
    copyIfExists(rel);
  }

  const ids = poseIds(root);
  for (const id of ids) {
    for (const f of ['pose.json', 'part.json', 'part.gltf']) {
      copyIfExists(`${CATALOG_DIR}/${id}/${f}`);
    }
    for (const ext of ['.jpg', '.svg']) {
      copyIfExists(`thumbs/${id}${ext}`);
    }
  }

  stageBlenderSources(root, stage);
  buildFormats({ root, outDir: stage, ids, usdz, verify, blender, log });

  const creditsMap = loadDeskCredits(root, creditsPath);
  if (!allowUnverifiedMakers) {
    const gitNames = readGitIdentityNames(root);
    for (const id of ids) {
      const dc = creditsMap.get(id);
      if (!dc?.maker) {
        throw new Error(`${id}: missing verified maker in Desk credits`);
      }
      assertCleanMaker(dc.maker, { gitNames, verifiedDeskMaker: true, context: id });
    }
  }

  const served = usdz ? ['pose_json', 'gltf', 'glb', 'usdz'] : ['pose_json', 'gltf', 'glb'];
  const catalog = buildPoseCatalog({
    root,
    siteDir: stage,
    commit,
    credits: creditsMap,
    allowUnverifiedMakers,
    served,
    releaseRoot: `${name}/`,
  });

  writeFileSync(join(stage, 'catalog.json'), poseCatalogText(catalog), 'utf8');
  writeFileSync(join(stage, 'CREDITS.txt'), creditsText(catalog), 'utf8');

  const files = collectFiles(stage, name);
  const zipBuf = writeZip(files);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(zipPath, zipBuf);

  if (log) {
    log(`RELEASE OK: ${zipPath} (${zipBuf.length} bytes, ${files.length} entries, ${catalog.counts.poses} poses)`);
  }
  return { name, stage, zipPath, bytes: zipBuf.length, entryCount: files.length, catalog };
}

if (isMainModule(import.meta.url)) {
  const argv = process.argv.slice(2);
  const opt = (name, fallback = null) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : fallback;
  };
  try {
    buildRelease({
      root: ROOT,
      outDir: resolve(opt('--out', join(ROOT, 'dist'))),
      commit: opt('--commit', null) ?? gitCommit(ROOT),
      usdz: argv.includes('--usdz'),
      verify: argv.includes('--verify'),
      blender: opt('--blender', process.env.BLENDER || 'blender'),
      creditsPath: opt('--credits', null),
      allowUnverifiedMakers: argv.includes('--allow-unverified-makers'),
    });
  } catch (err) {
    console.error(`RELEASE FAILED: ${err.message}`);
    process.exitCode = 1;
  }
}
