#!/usr/bin/env node
// Trusted PR gate for ASL Fingerspelling (pose-set archetype).
// Inspects raw git diff-tree between base and target commits in a bare PR snapshot,
// rejects any PR touching protected/outside paths, deletions, renames, symlinks,
// executables, submodules, or oversized blobs, extracts ONLY changed poses/<slot>/{pose.json,part.json}
// blobs into the trusted base checkout, and runs base/tools/desk-check/local.mjs on the changed slots.
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const v = argv[i + 1];
      if (!v || v.startsWith('--')) {
        throw new Error(`Missing value for --${k}`);
      }
      out[k] = v;
      i++;
    }
  }
  return out;
}

function reject(msg) {
  console.error(`REJECTED: ${msg}`);
  process.exit(1);
}

export function parseRawDiffTreeZ(buf) {
  // Format: ":<oldMode> <newMode> <oldOid> <newOid> <status>\0<path>\0"
  const text = buf.toString('utf8');
  if (!text) return [];
  const tokens = text.split('\0');
  const entries = [];
  let i = 0;
  while (i < tokens.length) {
    const header = tokens[i];
    if (!header) {
      i++;
      continue;
    }
    if (!header.startsWith(':')) {
      throw new Error(`Unexpected git diff-tree record: ${header}`);
    }
    const parts = header.slice(1).split(' ');
    if (parts.length !== 5) {
      throw new Error(`Malformed git diff-tree header: ${header}`);
    }
    const [oldMode, newMode, oldOid, newOid, status] = parts;
    const path = tokens[i + 1];
    if (typeof path !== 'string' || !path.length) {
      throw new Error(`Missing path in git diff-tree record for ${newOid}`);
    }
    entries.push({ oldMode, newMode, oldOid, newOid, status, path });
    i += 2;
  }
  return entries;
}

export function runPrGate({ repo, baseSha, targetSha, baseDir, projectPath }) {
  const project = JSON.parse(readFileSync(projectPath, 'utf8'));
  const slotDef = project.slots?.[0];
  if (!slotDef?.pattern) {
    throw new Error('desk/project.json missing slots[0].pattern');
  }
  const slotRe = new RegExp(slotDef.pattern);
  const maxBytes = Number.isInteger(slotDef.max_bytes) ? slotDef.max_bytes : 24576;

  const rawDiff = execFileSync(
    'git',
    ['-C', repo, 'diff-tree', '-r', '--raw', '--no-renames', '-z', baseSha, targetSha],
    { maxBuffer: 4 * 1024 * 1024 },
  );

  const entries = parseRawDiffTreeZ(rawDiff);
  if (entries.length === 0) {
    return { accepted: false, reason: 'pull request contains no file changes' };
  }

  const changedSlots = new Set();
  const stagedFiles = [];
  const bytesBySlot = new Map();

  for (const entry of entries) {
    const { status, newMode, newOid, path } = entry;
    if (/[\x00-\x1f\x7f]/.test(path) || path.startsWith('/') || path.includes('..')) {
      return { accepted: false, reason: `unsafe path '${path}'` };
    }
    if (status !== 'A' && status !== 'M') {
      return { accepted: false, reason: `disallowed change status '${status}' on '${path}' (only adding/updating pose files is allowed)` };
    }
    if (newMode !== '100644') {
      return { accepted: false, reason: `disallowed git mode '${newMode}' on '${path}' (symlinks, executables, and submodules are forbidden)` };
    }
    const match = slotRe.exec(path);
    if (!match || !match.groups?.item || !match.groups?.rel) {
      return {
        accepted: false,
        reason: `file '${path}' is outside allowed pose slots (must match ${slotDef.pattern})`,
      };
    }

    const sizeStr = execFileSync('git', ['-C', repo, 'cat-file', '-s', newOid], { encoding: 'utf8' }).trim();
    const blobBytes = Number(sizeStr);
    if (!Number.isSafeInteger(blobBytes) || blobBytes <= 0 || blobBytes > maxBytes) {
      return {
        accepted: false,
        reason: `blob '${path}' size ${blobBytes} bytes exceeds allowed limit ${maxBytes} bytes`,
      };
    }

    const slot = match.groups.item;
    const rel = match.groups.rel;
    const prevSlotBytes = bytesBySlot.get(slot) || 0;
    if (prevSlotBytes + blobBytes > maxBytes) {
      return {
        accepted: false,
        reason: `slot '${slot}' total changed size exceeds ${maxBytes} bytes`,
      };
    }
    bytesBySlot.set(slot, prevSlotBytes + blobBytes);
    changedSlots.add(slot);
    stagedFiles.push({ slot, rel, newOid, path });
  }

  // Extract ONLY verified pose blobs into the trusted base checkout
  const posesRoot = resolve(baseDir, 'poses');
  if (existsSync(posesRoot) && lstatSync(posesRoot).isSymbolicLink()) {
    return { accepted: false, reason: 'poses directory in base checkout is a symlink' };
  }

  for (const f of stagedFiles) {
    const slotDir = resolve(posesRoot, f.slot);
    mkdirSync(slotDir, { recursive: true });
    if (lstatSync(slotDir).isSymbolicLink()) {
      return { accepted: false, reason: `slot directory 'poses/${f.slot}' is a symlink` };
    }
    const dest = resolve(slotDir, f.rel);
    if (existsSync(dest) && lstatSync(dest).isSymbolicLink()) {
      return { accepted: false, reason: `target file 'poses/${f.slot}/${f.rel}' is a symlink` };
    }
    const blob = execFileSync('git', ['-C', repo, 'cat-file', 'blob', f.newOid], {
      maxBuffer: maxBytes + 1024,
    });
    writeFileSync(dest, blob);
  }

  const slotList = [...changedSlots].sort();
  const checkerPath = resolve(baseDir, 'tools', 'desk-check', 'local.mjs');
  execFileSync(process.execPath, [checkerPath, ...slotList], {
    cwd: baseDir,
    stdio: 'inherit',
  });

  return { accepted: true, slots: slotList, files: stagedFiles.map((f) => f.path) };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  const args = parseArgs(process.argv.slice(2));
  for (const req of ['repo', 'base', 'target', 'base-dir', 'project']) {
    if (!args[req]) reject(`missing required flag --${req}`);
  }
  try {
    const res = runPrGate({
      repo: args.repo,
      baseSha: args.base,
      targetSha: args.target,
      baseDir: resolve(args['base-dir']),
      projectPath: resolve(args.project),
    });
    if (!res.accepted) {
      reject(res.reason);
    }
    console.log(`GATE PASSED: verified ${res.slots.length} slot(s): ${res.slots.join(', ')}`);
  } catch (err) {
    if (typeof err?.status === 'number' && err.status !== 0) {
      process.exit(err.status);
    }
    reject(err?.message || String(err));
  }
}
