#!/usr/bin/env node
// Deterministic local sandbox checker CLI for ASL Fingerspelling (pose-set).
// Usage: node tools/desk-check/local.mjs [slot ...] [--json]
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyPoseBundle } from './pose-part.mjs';
import { loadRigSpec } from './lib/hand-fk.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');
const POSES_DIR = join(REPO_ROOT, 'poses');

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const requested = args.filter((a) => !a.startsWith('--'));

function listSlots() {
  if (requested.length > 0) return requested;
  if (!existsSync(POSES_DIR)) return [];
  return readdirSync(POSES_DIR)
    .filter((name) => {
      if (name.startsWith('.') || name === 'index.json') return false;
      const p = join(POSES_DIR, name);
      return statSync(p).isDirectory() && existsSync(join(p, 'pose.json'));
    })
    .sort();
}

const rigSpec = loadRigSpec();
const slots = listSlots();
const results = [];
let allOk = true;

for (const slot of slots) {
  const dir = join(POSES_DIR, slot);
  const files = [];
  for (const rel of ['pose.json', 'part.json']) {
    const full = join(dir, rel);
    if (existsSync(full)) {
      const text = readFileSync(full, 'utf8');
      files.push({ rel, text, bytes: Buffer.byteLength(text, 'utf8') });
    }
  }
  const h = createHash('sha256');
  for (const f of files) {
    h.update(f.rel);
    h.update('\0');
    h.update(f.text);
    h.update('\0');
  }
  const res = verifyPoseBundle({
    itemId: slot,
    files,
    rigSpec,
    bundleSha256: h.digest('hex'),
  });
  results.push(res);
  if (!res.accepted) allOk = false;
  if (!asJson) {
    if (res.accepted) {
      console.log(`ACCEPTED  ${res.summary}`);
    } else {
      console.error(`REJECTED  ${slot}: ${res.reason}`);
    }
  }
}

if (asJson) {
  console.log(JSON.stringify({ ok: allOk, count: results.length, results }, null, 2));
}

if (!allOk || slots.length === 0) {
  process.exit(1);
}
