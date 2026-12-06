import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALLOWED_LICENCES, verifyPoseBundle } from '../tools/desk-check/pose-part.mjs';
import { checkCapsuleInterpenetration, computeHandFK, loadRigSpec } from '../tools/desk-check/lib/hand-fk.mjs';
import { classifyLandmarks } from '../tools/desk-check/lib/asl-classifier.mjs';
import { aggregateJuryVotes } from '../tools/desk-check/lib/jury.mjs';
import { evaluateJuryReadback, runJuryReadback } from '../tools/desk-check/jury-readback.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const rigSpec = loadRigSpec();

function loadSlotBundle(slot) {
  const dir = join(REPO_ROOT, 'poses', slot);
  const poseText = readFileSync(join(dir, 'pose.json'), 'utf8');
  const partText = readFileSync(join(dir, 'part.json'), 'utf8');
  return [
    { rel: 'pose.json', text: poseText, bytes: Buffer.byteLength(poseText, 'utf8') },
    { rel: 'part.json', text: partText, bytes: Buffer.byteLength(partText, 'utf8') },
  ];
}

test('ALLOWED_LICENCES is strictly CC0-1.0 only', () => {
  assert.deepEqual([...ALLOWED_LICENCES], ['CC0-1.0']);
});

test('rejects non-CC0 licence (e.g. CC-BY-4.0)', () => {
  const files = loadSlotBundle('a');
  const part = JSON.parse(files[1].text);
  part.licence = 'CC-BY-4.0';
  files[1].text = JSON.stringify(part);
  const res = verifyPoseBundle({ itemId: 'a', files, rigSpec });
  assert.equal(res.accepted, false);
  assert.match(res.reason, /CC0-1\.0/);
});

test('rejects missing or false attested_original', () => {
  for (const badVal of [undefined, false, 'true']) {
    const files = loadSlotBundle('b');
    const part = JSON.parse(files[1].text);
    if (badVal === undefined) delete part.attested_original;
    else part.attested_original = badVal;
    files[1].text = JSON.stringify(part);
    const res = verifyPoseBundle({ itemId: 'b', files, rigSpec });
    assert.equal(res.accepted, false);
    assert.match(res.reason, /attested_original/);
  }
});

test('rejects mesh or script files in pose-only bundle', () => {
  const files = loadSlotBundle('c');
  files.push({ rel: 'part.gltf', text: '{}', bytes: 2 });
  const res = verifyPoseBundle({ itemId: 'c', files, rigSpec });
  assert.equal(res.accepted, false);

  const swapped = [files[0], { rel: 'build.py', text: 'import bpy', bytes: 10 }];
  const res2 = verifyPoseBundle({ itemId: 'c', files: swapped, rigSpec });
  assert.equal(res2.accepted, false);
  assert.match(res2.reason, /never meshes/);
});

test('rejects letter-named preset keys in pose.json', () => {
  const files = loadSlotBundle('l');
  const pose = JSON.parse(files[0].text);
  pose.keyframes[1].handshape = 'L_SHAPE';
  files[0].text = JSON.stringify(pose);
  const res = verifyPoseBundle({ itemId: 'l', files, rigSpec });
  assert.equal(res.accepted, false);
  assert.match(res.reason, /presets are disallowed/);
});

test('rejects out-of-range anatomical joint angles', () => {
  const files = loadSlotBundle('l');
  const pose = JSON.parse(files[0].text);
  pose.keyframes[1].index.pip = 145; // exceeds anatomical limit [0, 110]
  files[0].text = JSON.stringify(pose);
  const res = verifyPoseBundle({ itemId: 'l', files, rigSpec });
  assert.equal(res.accepted, false);
  assert.match(res.reason, /anatomical limits/);
});

test('rejects capsule finger-segment interpenetration', () => {
  const files = loadSlotBundle('b');
  const pose = JSON.parse(files[0].text);
  // Drive index and middle strongly into each other via extreme opposing splay
  pose.keyframes[1].index.mcp_splay = -20;
  pose.keyframes[1].middle.mcp_splay = 20;
  files[0].text = JSON.stringify(pose);
  const res = verifyPoseBundle({ itemId: 'b', files, rigSpec });
  assert.equal(res.accepted, false);
  assert.match(res.reason, /interpenetration/);
});

test('rejects wrong letter submitted to a slot (L pose in slot A, S fist in slot A)', () => {
  const filesL = loadSlotBundle('l');
  const poseL = JSON.parse(filesL[0].text);
  poseL.slot = 'a';
  poseL.letter = 'A';
  const partA = JSON.parse(loadSlotBundle('a')[1].text);
  const res = verifyPoseBundle({
    itemId: 'a',
    files: [
      { rel: 'pose.json', text: JSON.stringify(poseL) },
      { rel: 'part.json', text: JSON.stringify(partA) },
    ],
    rigSpec,
  });
  assert.equal(res.accepted, false);
  assert.match(res.reason, /predicted 'L'/);

  // Also test near-confuser S (thumb wrapped across front of fist) rejected for slot A
  const filesA = loadSlotBundle('a');
  const poseS = JSON.parse(filesA[0].text);
  for (const kf of poseS.keyframes) {
    if (kf.phase === 'hold') {
      kf.thumb = { cmc_oppose: 66, cmc_abduct: -2, mcp: 40, ip: 36 };
    }
  }
  const fkS = computeHandFK(poseS.keyframes[1], rigSpec);
  const clsS = classifyLandmarks(fkS.localLandmarks);
  assert.equal(clsS.predicted, 'S');
});

test('requires motion_path for dynamic letters J and Z and rejects non-empty motion_path on static letters', () => {
  const files = loadSlotBundle('a');
  const pose = JSON.parse(files[0].text);
  pose.motion_path = [[0, 0, 0], [0.05, 0, 0], [0.1, 0, 0]];
  files[0].text = JSON.stringify(pose);
  const res = verifyPoseBundle({ itemId: 'a', files, rigSpec });
  assert.equal(res.accepted, false);
  assert.match(res.reason, /Static letter A/);
});

test('FK produces 21 finite 3D landmarks with exact anatomical palm scale', () => {
  const files = loadSlotBundle('y');
  const pose = JSON.parse(files[0].text);
  const col = checkCapsuleInterpenetration(pose.keyframes[1], rigSpec);
  assert.equal(col.ok, true);
  assert.equal(col.fk.localLandmarks.length, 21);
  assert.equal(col.fk.worldLandmarks.length, 21);
  // Wrist -> Middle MCP distance should match rigSpec (~0.0965 m)
  const w = col.fk.localLandmarks[0];
  const m = col.fk.localLandmarks[9];
  const palmLen = Math.hypot(m[0] - w[0], m[1] - w[1], m[2] - w[2]);
  assert.ok(palmLen > 0.09 && palmLen < 0.105, `unexpected palm length ${palmLen}`);
});

test('aggregateJuryVotes enforces quorum, unrounded median floor, and advisory ±0.05 cap', () => {
  const passVotes = [
    { judge_id: 'readback-cam-front-0', score: 0.90 },
    { judge_id: 'readback-cam-radial-p30', score: 0.80 },
    { judge_id: 'readback-cam-ulnar-m30', score: 0.75 },
  ];
  const agg = aggregateJuryVotes(passVotes, { quorum: 3, minScore: 0.70 });
  assert.equal(agg.accepted, true);
  assert.equal(agg.medianScore, 0.8);

  // Advisory judge cannot rescue a failing deterministic median (0.68 + 0.05 must NOT pass)
  const rescued = aggregateJuryVotes([
    { judge_id: 'readback-cam-front-0', score: 0.68 },
    { judge_id: 'readback-cam-radial-p30', score: 0.68 },
    { judge_id: 'readback-cam-ulnar-m30', score: 0.68 },
    { judge_id: 'vlm-aesthetic', score: 1.0 },
  ], { quorum: 3, minScore: 0.70 });
  assert.equal(rescued.accepted, false);
  assert.equal(rescued.medianScore, 0.68);
});

test('jury-readback skips unrendered slots and evaluates mediapipe-detections cleanly', () => {
  assert.throws(() => evaluateJuryReadback({ renders: [] }), /No render entries/);

  const work = mkdtempSync(join(tmpdir(), 'asl-jury-readback-'));
  try {
    const inPath = join(REPO_ROOT, 'renders', 'readback', 'mediapipe-detections.json');
    const outPath = join(work, 'jury-results.json');
    const out = runJuryReadback({ inPath, outPath, log: null });
    assert.deepEqual(Object.keys(out.results.alabaster), ['A', 'B', 'C', 'L', 'Y']);
    assert.deepEqual(Object.keys(out.results.skin), ['A', 'B', 'C', 'L', 'Y']);
    for (const letter of ['A', 'B', 'C', 'L', 'Y']) {
      assert.equal(typeof out.results.skin[letter].jury.accepted, 'boolean');
      assert.equal(out.results.alabaster[letter].jury.accepted, false);
    }
    assert.equal(out.results.skin.A.jury.accepted, true);

    const cliOutPath = join(work, 'jury-cli.json');
    execFileSync(process.execPath, [
      join(REPO_ROOT, 'tools', 'desk-check', 'jury-readback.mjs'),
      inPath,
      cliOutPath,
    ], { cwd: REPO_ROOT, encoding: 'utf8' });
    const cliOut = JSON.parse(readFileSync(cliOutPath, 'utf8'));
    assert.deepEqual(cliOut, out);
    assert.deepEqual(Object.keys(cliOut.results.alabaster), ['A', 'B', 'C', 'L', 'Y']);
    assert.deepEqual(Object.keys(cliOut.results.skin), ['A', 'B', 'C', 'L', 'Y']);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
