import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFormats } from '../tools/remix/build-formats.mjs';
import { buildPoseCatalog } from '../tools/remix/build-pose-catalog.mjs';
import { buildRelease, readZipEntries, writeZip } from '../tools/remix/build-release.mjs';
import { VENDOR_OR_MODEL_RE } from '../tools/remix/lib.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const FAKE_COMMIT = 'a'.repeat(40);

test('buildPoseCatalog fails closed on usdz when --served omits usdz and serves it when included', () => {
  const work = mkdtempSync(join(tmpdir(), 'asl-catalog-test-'));
  try {
    const siteDir = join(work, '_site');
    cpSync(join(REPO_ROOT, 'poses', 'a'), join(siteDir, 'poses', 'a'), { recursive: true });
    mkdirSync(join(siteDir, 'thumbs'), { recursive: true });
    cpSync(join(REPO_ROOT, 'thumbs', 'a.jpg'), join(siteDir, 'thumbs', 'a.jpg'));
    writeFileSync(join(siteDir, 'poses', 'a', 'part.usdz'), 'PK\x03\x04dummy-usdz');

    // Create minimal temp repo root with just pose a to keep unit test fast
    const miniRoot = join(work, 'repo');
    cpSync(join(REPO_ROOT, 'poses', 'a'), join(miniRoot, 'poses', 'a'), { recursive: true });
    cpSync(join(REPO_ROOT, 'desk'), join(miniRoot, 'desk'), { recursive: true });
    cpSync(join(REPO_ROOT, 'thumbs', 'a.jpg'), join(miniRoot, 'thumbs', 'a.jpg'));
    cpSync(join(REPO_ROOT, 'reviews.json'), join(miniRoot, 'reviews.json'));
    mkdirSync(join(miniRoot, 'tools', 'rig'), { recursive: true });
    cpSync(join(REPO_ROOT, 'tools', 'rig', 'rig-spec.json'), join(miniRoot, 'tools', 'rig', 'rig-spec.json'));

    const closed = buildPoseCatalog({
      root: miniRoot,
      siteDir,
      commit: FAKE_COMMIT,
      allowUnverifiedMakers: true,
      served: ['pose_json', 'gltf', 'glb'],
    });
    assert.equal(closed.schema, 'loopfunder-pose-catalog-v1');
    assert.equal(closed.formats.usdz.present, true);
    assert.equal(closed.formats.usdz.served, false);
    assert.match(closed.formats.usdz.where, /release zip/);
    assert.equal(closed.poses[0].files.usdz.url, undefined);
    assert.equal(closed.links.release, 'https://github.com/loopfunder/fingerspelling-asl/releases/latest');

    const open = buildPoseCatalog({
      root: miniRoot,
      siteDir,
      commit: FAKE_COMMIT,
      allowUnverifiedMakers: true,
      served: ['pose_json', 'gltf', 'glb', 'usdz'],
      releaseRoot: 'fingerspelling-asl-aaaaaaaaaaaa/',
    });
    assert.equal(open.release_root, 'fingerspelling-asl-aaaaaaaaaaaa/');
    assert.equal(open.formats.usdz.served, true);
    assert.equal(open.formats.usdz.where, undefined);
    assert.equal(open.poses[0].files.usdz.url, 'https://loopfunder.github.io/fingerspelling-asl/poses/a/part.usdz');
    assert.equal(open.signer_review_required, true);
    assert.equal(open.poses[0].review_status, 'machine-checked');
    assert.equal(open.poses[0].signer_reviewed, false);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('buildFormats refuses to write inside repository root or poses/', () => {
  assert.throws(
    () => buildFormats({ root: REPO_ROOT, outDir: REPO_ROOT, ids: ['a'], log: null }),
    /separate output directory/,
  );
  assert.throws(
    () => buildFormats({ root: REPO_ROOT, outDir: join(REPO_ROOT, 'poses'), ids: ['a'], log: null }),
    /never write inside poses/,
  );
  assert.throws(
    () => buildFormats({ root: REPO_ROOT, outDir: join(REPO_ROOT, 'poses', 'a'), ids: ['a'], log: null }),
    /never write inside poses/,
  );
});

test('writeZip and buildRelease produce deterministic release archive with expected entries', () => {
  const work = mkdtempSync(join(tmpdir(), 'asl-release-test-'));
  try {
    const buf1 = writeZip([
      { name: 'b.txt', data: Buffer.from('two\n') },
      { name: 'a.txt', data: Buffer.from('one\n') },
    ]);
    const buf2 = writeZip([
      { name: 'a.txt', data: Buffer.from('one\n') },
      { name: 'b.txt', data: Buffer.from('two\n') },
    ]);
    assert.equal(Buffer.compare(buf1, buf2), 0, 'writeZip must be deterministic regardless of input order');
    assert.deepEqual(readZipEntries(buf1).map((e) => e.name), ['a.txt', 'b.txt']);

    const out1 = join(work, 'out1');
    const out2 = join(work, 'out2');
    const r1 = buildRelease({ root: REPO_ROOT, outDir: out1, commit: FAKE_COMMIT, usdz: false, log: null });
    const r2 = buildRelease({ root: REPO_ROOT, outDir: out2, commit: FAKE_COMMIT, usdz: false, log: null });

    const sha1 = createHash('sha256').update(readFileSync(r1.zipPath)).digest('hex');
    const sha2 = createHash('sha256').update(readFileSync(r2.zipPath)).digest('hex');
    assert.equal(sha1, sha2, 'buildRelease zip output must be deterministic');

    const names = new Set(readZipEntries(readFileSync(r1.zipPath)).map((e) => e.name));
    const prefix = `${r1.name}/`;
    for (const req of [
      `${prefix}catalog.json`,
      `${prefix}CREDITS.txt`,
      `${prefix}use.txt`,
      `${prefix}reviews.json`,
      `${prefix}LICENSE`,
      `${prefix}LICENSE-ASSETS`,
      `${prefix}tools/rig/rig-spec.json`,
      `${prefix}poses/index.json`,
      `${prefix}poses/a/pose.json`,
      `${prefix}poses/a/part.json`,
      `${prefix}poses/a/part.gltf`,
      `${prefix}poses/a/part.glb`,
      `${prefix}thumbs/a.jpg`,
    ]) {
      assert.ok(names.has(req), `Release zip missing ${req}`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('public copy preserves MACHINE-CHECKED badge, exposes AR Quick Look, and avoids forbidden words', () => {
  const html = readFileSync(join(REPO_ROOT, 'index.html'), 'utf8');
  assert.ok(html.includes('MACHINE-CHECKED · PENDING FLUENT DEAF SIGNER REVIEW'));
  assert.ok(html.includes('(36 of 36 slots: A–Z, 0–9)'));
  assert.ok(html.includes('rel="ar"'));
  assert.ok(html.includes('part.usdz'));

  const metaContents = [...html.matchAll(/<meta\b[^>]*\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>/gi)]
    .map((m) => m[1] ?? m[2] ?? '')
    .join(' ');
  const visibleHtml = html
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ');
  const publicHtmlText = `${visibleHtml}\n${metaContents}`;

  const useTxt = readFileSync(join(REPO_ROOT, 'use.txt'), 'utf8');
  const readme = readFileSync(join(REPO_ROOT, 'README.md'), 'utf8');
  const reviews = readFileSync(join(REPO_ROOT, 'reviews.json'), 'utf8');
  const credits = readFileSync(join(REPO_ROOT, 'desk', 'credits.json'), 'utf8');

  for (const [label, text] of [
    ['index.html', publicHtmlText],
    ['use.txt', useTxt],
    ['README.md', readme],
    ['reviews.json', reviews],
    ['desk/credits.json', credits],
  ]) {
    assert.doesNotMatch(text, VENDOR_OR_MODEL_RE, `${label} contains disallowed vendor or model name`);
    assert.doesNotMatch(text, /\b(?:token|tokens|paid|price|pricing|bounty|bounties|dollar|usd|\$\d)\b/i, `${label} contains disallowed word`);
  }
});

test('release.yml workflow is tag/dispatch-only with contents:write and zero secrets', () => {
  const wfPath = join(REPO_ROOT, '.github', 'workflows', 'release.yml');
  assert.equal(existsSync(wfPath), true, 'missing .github/workflows/release.yml');
  const wf = readFileSync(wfPath, 'utf8');
  assert.doesNotMatch(wf, /\bpull_request\b|\bpull_request_target\b/);
  assert.doesNotMatch(wf, /secrets\./);
  assert.match(wf, /permissions:\s*\n\s+contents:\s*write/);
  assert.match(wf, /GH_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}/);
  assert.match(wf, /\^\(latest\|v\[0-9A-Za-z\._-\]\+\)\$/);
  assert.match(wf, /build-release\.mjs/);
});
