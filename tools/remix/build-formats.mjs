#!/usr/bin/env node
// Build binary .glb and (with --usdz) apex-frame .usdz into --out for every built pose.
// NEVER writes into the repository's poses/ directory.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATALOG_DIR, gltfToGlb, isMainModule, parseGlb, PIECE_ID, PROJECT } from './lib.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const POSE_FILE = PROJECT.pose_file ?? 'pose.json';

export function discoverBuiltPoseIds(root = ROOT) {
  const dir = join(root, CATALOG_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => {
      if (!PIECE_ID.test(name)) return false;
      const pDir = join(dir, name);
      return existsSync(join(pDir, POSE_FILE)) && existsSync(join(pDir, 'part.gltf'));
    })
    .sort((a, b) => {
      const ad = /^[0-9]$/.test(a) ? 1 : 0;
      const bd = /^[0-9]$/.test(b) ? 1 : 0;
      return ad - bd || a.localeCompare(b);
    });
}

function assertSafeOutDir(root, outDir) {
  const absRoot = resolve(root);
  const absOut = resolve(outDir);
  const absPoses = resolve(root, CATALOG_DIR);
  if (absOut === absRoot) {
    throw new Error('--out must be a separate output directory, never the repository root');
  }
  if (absOut === absPoses || absOut.startsWith(`${absPoses}/`)) {
    throw new Error('--out must never write inside poses/');
  }
}

export function buildFormats({
  root = ROOT,
  outDir,
  ids = null,
  usdz = false,
  verify = false,
  blender = process.env.BLENDER || 'blender',
  log = console.log,
} = {}) {
  if (!outDir) throw new Error('buildFormats requires outDir');
  assertSafeOutDir(root, outDir);

  const selectedIds = Array.isArray(ids) && ids.length ? ids : discoverBuiltPoseIds(root);
  if (selectedIds.length === 0) {
    throw new Error('No built poses with part.gltf found');
  }

  const exportScript = join(root, 'tools', 'remix', 'export_usdz.py');
  const verifyScript = join(root, 'tools', 'remix', 'verify_formats.py');
  const results = [];

  for (const id of selectedIds) {
    const poseAbs = join(root, CATALOG_DIR, id, POSE_FILE);
    const gltfAbs = join(root, CATALOG_DIR, id, 'part.gltf');
    if (!existsSync(gltfAbs)) {
      throw new Error(`Missing part.gltf for pose '${id}': ${gltfAbs}`);
    }

    const outPoseDir = join(outDir, CATALOG_DIR, id);
    mkdirSync(outPoseDir, { recursive: true });

    const glbAbs = join(outPoseDir, 'part.glb');
    const glbBuf = gltfToGlb(readFileSync(gltfAbs, 'utf8'));
    parseGlb(glbBuf);
    writeFileSync(glbAbs, glbBuf);

    let usdzAbs = null;
    let verifyReport = null;

    if (usdz) {
      usdzAbs = join(outPoseDir, 'part.usdz');
      execFileSync(
        blender,
        ['-b', '--factory-startup', '-noaudio', '--python', exportScript, '--', gltfAbs, usdzAbs, '--pose', poseAbs],
        { stdio: 'pipe', encoding: 'utf8' },
      );
      if (!existsSync(usdzAbs) || !statSync(usdzAbs).isFile() || statSync(usdzAbs).size === 0) {
        throw new Error(`USDZ export did not produce a valid file for pose '${id}': ${usdzAbs}`);
      }
      if (verify) {
        const out = execFileSync(
          blender,
          ['-b', '--factory-startup', '-noaudio', '--python', verifyScript, '--', gltfAbs, usdzAbs, '--pose', poseAbs],
          { stdio: 'pipe', encoding: 'utf8' },
        );
        const match = out.match(/VERIFY_JSON:\s*(\{.*\})/);
        if (match) verifyReport = JSON.parse(match[1]);
      }
    }

    results.push({
      id,
      glbPath: glbAbs,
      glbBytes: glbBuf.length,
      usdzPath: usdzAbs,
      usdzBytes: usdzAbs ? statSync(usdzAbs).size : 0,
      verify: verifyReport,
    });
    if (log) {
      const usdzInfo = usdzAbs ? `, usdz=${statSync(usdzAbs).size}B` : '';
      const sizeInfo = verifyReport?.usdz?.size_m ? ` size=${JSON.stringify(verifyReport.usdz.size_m)}` : '';
      log(`FORMATS ${id}: glb=${glbBuf.length}B${usdzInfo}${sizeInfo}`);
    }
  }

  return results;
}

if (isMainModule(import.meta.url)) {
  const argv = process.argv.slice(2);
  const opt = (name, fallback = null) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : fallback;
  };
  try {
    const outDir = resolve(opt('--out', join(ROOT, 'dist', 'formats')));
    const idsArg = opt('--ids', null);
    const ids = idsArg ? idsArg.split(',').map((s) => s.trim()).filter(Boolean) : null;
    const usdz = argv.includes('--usdz');
    const verify = argv.includes('--verify');
    const blender = opt('--blender', process.env.BLENDER || 'blender');
    const res = buildFormats({ root: ROOT, outDir, ids, usdz, verify, blender });
    console.log(`FORMATS OK: ${res.length} poses into ${outDir}`);
  } catch (err) {
    console.error(`FORMATS FAILED: ${err.message}`);
    process.exitCode = 1;
  }
}
