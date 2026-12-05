import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyPoseBundle } from '../tools/desk-check/pose-part.mjs';
import { loadRigSpec } from '../tools/desk-check/lib/hand-fk.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const SAMPLE_SLOTS = ['a', 'b', 'c', 'l', 'y'];

test('all 5 sample poses (A, B, C, L, Y) pass deterministic sandbox gate', () => {
  const rigSpec = loadRigSpec();
  for (const slot of SAMPLE_SLOTS) {
    const dir = join(REPO_ROOT, 'poses', slot);
    const poseText = readFileSync(join(dir, 'pose.json'), 'utf8');
    const partText = readFileSync(join(dir, 'part.json'), 'utf8');
    const res = verifyPoseBundle({
      itemId: slot,
      files: [
        { rel: 'pose.json', text: poseText, bytes: Buffer.byteLength(poseText, 'utf8') },
        { rel: 'part.json', text: partText, bytes: Buffer.byteLength(partText, 'utf8') },
      ],
      rigSpec,
    });
    assert.equal(res.accepted, true, `slot ${slot} rejected: ${res.reason}`);
    assert.equal(res.meta.licence, 'CC0-1.0');
    assert.equal(res.meta.attested_original, true);
    assert.ok(res.stats.fk_confidence >= 0.70, `slot ${slot} low FK confidence ${res.stats.fk_confidence}`);
  }
});

test('all 5 built part.gltf files exist, parse cleanly, and contain zero external URIs', () => {
  for (const slot of SAMPLE_SLOTS) {
    const gltfPath = join(REPO_ROOT, 'poses', slot, 'part.gltf');
    assert.equal(existsSync(gltfPath), true, `missing ${gltfPath}`);
    const doc = JSON.parse(readFileSync(gltfPath, 'utf8'));
    assert.equal(doc.asset?.version, '2.0');
    assert.ok(Array.isArray(doc.buffers) && doc.buffers.length === 1);
    assert.ok(doc.buffers[0].uri.startsWith('data:application/octet-stream;base64,'));
    for (const img of doc.images || []) {
      if (img.uri) assert.ok(img.uri.startsWith('data:'), `external image URI in ${slot}`);
    }
    assert.ok((doc.animations || []).length >= 1, `missing animation clip in ${slot}`);
  }
});

test('reviews.json and desk/project.json keep unreviewed letters explicitly badged machine-checked', () => {
  const project = JSON.parse(readFileSync(join(REPO_ROOT, 'desk', 'project.json'), 'utf8'));
  assert.equal(project.review_status, 'machine-checked');
  assert.equal(project.signer_review_required, true);

  const reviews = JSON.parse(readFileSync(join(REPO_ROOT, 'reviews.json'), 'utf8'));
  for (const L of ['A', 'B', 'C', 'L', 'Y']) {
    assert.equal(reviews.letters[L].signer_reviewed, false);
    assert.equal(reviews.letters[L].status, 'machine-checked');
  }
});

test('hand_rig.py and contributor docs expose zero letter-named presets', () => {
  const forbidden = ['FIST_A', 'FLAT_B', 'C_CURVE', 'L_SHAPE', 'Y_HORNS', 'HANDSHAPES'];
  const files = [
    join(REPO_ROOT, 'tools', 'rig', 'hand_rig.py'),
    join(REPO_ROOT, 'docs', 'FORMAT.md'),
    join(REPO_ROOT, 'CONTRIBUTING.md'),
  ];
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    for (const tok of forbidden) {
      assert.equal(text.includes(tok), false, `Forbidden preset token '${tok}' found in ${f}`);
    }
  }
});

test('speller.js uses only THREE symbols exported by vendor/three.mjs', async () => {
  const THREE = await import(new URL('../vendor/three.mjs', import.meta.url));
  const src = readFileSync(join(REPO_ROOT, 'src', 'speller.js'), 'utf8');
  const used = [...new Set([...src.matchAll(/THREE\.([A-Za-z0-9_]+)/g)].map((m) => m[1]))];
  const missing = used.filter((sym) => !(sym in THREE));
  assert.deepEqual(missing, [], `Missing vendored Three.js exports: ${missing.join(', ')}`);
});
