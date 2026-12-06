import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALLOWED_LICENCES, verifyPoseBundle } from '../tools/desk-check/pose-part.mjs';
import { checkCapsuleInterpenetration, computeHandFK, interpolatePoseFrame, loadRigSpec } from '../tools/desk-check/lib/hand-fk.mjs';
import { classifyLandmarks } from '../tools/desk-check/lib/asl-classifier.mjs';
import { aggregateJuryVotes } from '../tools/desk-check/lib/jury.mjs';
import { evaluateJuryReadback, mpWorldToAnatomical, runJuryReadback } from '../tools/desk-check/jury-readback.mjs';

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
  const holdKf = poseS.keyframes.find((kf) => kf.phase === 'hold');
  const fkS = computeHandFK(holdKf, rigSpec);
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

test('rejects intermediate transition-frame interpenetration even when all keyframes pass', () => {
  const files = loadSlotBundle('1');
  const pose = JSON.parse(files[0].text);
  // Strip transition waypoints so only frames 1, 14, 34, 48 remain; each keyframe passes individually
  pose.keyframes = pose.keyframes.filter((kf) => kf.frame === 1 || kf.frame === 14 || kf.frame === 34 || kf.frame === 48);
  for (const kf of pose.keyframes) {
    assert.equal(checkCapsuleInterpenetration(kf, rigSpec).ok, true, `keyframe ${kf.frame} should pass individually`);
  }
  files[0].text = JSON.stringify(pose);
  const res = verifyPoseBundle({ itemId: '1', files, rigSpec });
  assert.equal(res.accepted, false);
  assert.match(res.reason, /interpenetration/);
});

test('rejects subframe t=0.85 interpenetration even when keyframes, integer frames, and t=0.5 midpoints pass', () => {
  const files = loadSlotBundle('n');
  const pose = JSON.parse(files[0].text);
  // Reintroduce the early-thumb-tuck transition across 7->10 where frames 7, 8, 9, 10 and t=0.5 pass,
  // while t=0.85 sweeps pinky_dist through thumb_dist (> 4.50 mm).
  pose.keyframes[1].thumb = { cmc_oppose: 60, cmc_abduct: -8, mcp: 22, ip: 16 };
  pose.keyframes[2].thumb = { cmc_oppose: 60, cmc_abduct: -8, mcp: 22, ip: 16 };
  const kfs = [...pose.keyframes].sort((a, b) => a.frame - b.frame);
  for (let f = 1; f <= pose.frame_count; f++) {
    let fp = kfs[0];
    for (let i = 0; i < kfs.length - 1; i++) {
      if (kfs[i].frame <= f && kfs[i + 1].frame >= f) {
        fp = interpolatePoseFrame(kfs[i], kfs[i + 1], (f - kfs[i].frame) / (kfs[i + 1].frame - kfs[i].frame));
        break;
      }
    }
    assert.equal(checkCapsuleInterpenetration(fp, rigSpec).ok, true, `integer frame ${f} should pass`);
  }
  for (let i = 0; i < kfs.length - 1; i++) {
    assert.equal(checkCapsuleInterpenetration(interpolatePoseFrame(kfs[i], kfs[i + 1], 0.5), rigSpec).ok, true, `midpoint ${i} should pass`);
  }
  assert.equal(checkCapsuleInterpenetration(interpolatePoseFrame(kfs[1], kfs[2], 0.85), rigSpec).ok, false, 't=0.85 must collide');

  files[0].text = JSON.stringify(pose);
  const res = verifyPoseBundle({ itemId: 'n', files, rigSpec });
  assert.equal(res.accepted, false);
  assert.match(res.reason, /interpenetration/);
});

test('rejects degenerate zero, NaN, Infinity, and collinear landmarks cleanly', () => {
  const zeros = Array.from({ length: 21 }, () => [0, 0, 0]);
  const validFk = computeHandFK(JSON.parse(loadSlotBundle('a')[0].text).keyframes[1], rigSpec);

  const nanLandmarks = validFk.localLandmarks.map((pt, i) => (i === 4 ? [NaN, pt[1], pt[2]] : [...pt]));
  const infLandmarks = validFk.localLandmarks.map((pt, i) => (i === 8 ? [pt[0], Infinity, pt[2]] : [...pt]));
  const collinear = validFk.localLandmarks.map((pt, i) => [0, i * 0.01, 0]);

  for (const [label, lm, opts] of [
    ['all-zero', zeros, {}],
    ['NaN coordinate', nanLandmarks, {}],
    ['Infinity coordinate', infLandmarks, {}],
    ['collinear palm', collinear, {}],
    ['degenerate worldLandmarks', validFk.localLandmarks, { worldLandmarks: zeros, worldAxis: 'blender-z-up' }],
  ]) {
    const cls = classifyLandmarks(lm, opts);
    assert.equal(cls.predicted, null, `${label} predicted should be null`);
    assert.equal(cls.confidence, 0, `${label} confidence should be 0`);
    assert.equal(cls.fit, 0, `${label} fit should be 0`);
    assert.equal(cls.runnerUp, null, `${label} runnerUp should be null`);
    assert.equal(cls.runnerUpConfidence, 0, `${label} runnerUpConfidence should be 0`);
    assert.equal(cls.features, null, `${label} features should be null`);
    assert.equal(cls.degenerate, true, `${label} degenerate should be true`);
    assert.ok(typeof cls.reason === 'string' && cls.reason.length > 0, `${label} missing reason`);
    for (const v of Object.values(cls.scores)) assert.equal(v, 0);
    for (const v of Object.values(cls.fits)) assert.equal(v, 0);
  }
});

test('evaluateJuryReadback classifies all 36 letters (A-Z, 0-9) across 3 camera yaws using motion_path', () => {
  const slots = [...'abcdefghijklmnopqrstuvwxyz', ...'0123456789'];
  const blenderToMpWorld = (pt, yawDeg) => {
    const r = (yawDeg * Math.PI) / 180;
    const x = pt[0] * Math.cos(r) - pt[1] * Math.sin(r);
    const y = pt[0] * Math.sin(r) + pt[1] * Math.cos(r);
    const z = pt[2];
    return [x, -z, y];
  };

  const renders = [];
  for (const slot of slots) {
    const pose = JSON.parse(readFileSync(join(REPO_ROOT, 'poses', slot, 'pose.json'), 'utf8'));
    const apexFrame = Math.round((pose.hold_range[0] + pose.hold_range[1]) / 2);
    const kfs = [...pose.keyframes].sort((a, b) => a.frame - b.frame);
    let apexPose = kfs[0];
    for (let i = 0; i < kfs.length - 1; i++) {
      if (kfs[i].frame <= apexFrame && kfs[i + 1].frame >= apexFrame) {
        const t = (apexFrame - kfs[i].frame) / (kfs[i + 1].frame - kfs[i].frame);
        apexPose = interpolatePoseFrame(kfs[i], kfs[i + 1], t);
        break;
      }
    }
    const fk = computeHandFK(apexPose, rigSpec);
    for (const [camName, yaw] of [['cam_front_0', 0], ['cam_radial_p30', 30], ['cam_ulnar_m30', -30]]) {
      const mpWorld = fk.worldLandmarks.map((p) => blenderToMpWorld(p, yaw));
      assert.equal(mpWorldToAnatomical(mpWorld).length, 21);
      renders.push({
        letter: pose.letter,
        material: 'skin',
        camera: camName,
        detected: true,
        handedness: 'Right',
        handedness_score: 0.99,
        hand_world_landmarks: mpWorld,
      });
    }
  }

  const res = evaluateJuryReadback({ detector: 'synthetic-fk', renders });
  assert.equal(Object.keys(res.results.skin).length, 36);
  for (const slot of slots) {
    const L = slot.toUpperCase();
    const entry = res.results.skin[L];
    assert.ok(entry, `missing skin jury result for ${L}`);
    assert.equal(entry.detected_cameras, 3, `${L} detected_cameras`);
    assert.equal(entry.correct_top1_cameras, 3, `${L} correct_top1_cameras`);
    assert.equal(entry.jury.accepted, true, `${L} jury failed: median=${entry.jury.medianScore}`);
    assert.ok(entry.jury.medianScore >= 0.70, `${L} medianScore ${entry.jury.medianScore} < 0.70`);
  }
});
