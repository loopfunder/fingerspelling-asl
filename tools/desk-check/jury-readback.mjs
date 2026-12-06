#!/usr/bin/env node
// Classifies MediaPipe 21-landmark detections from the 3 read-back cameras per letter
// and aggregates each camera as one deterministic judge vote through aggregateJuryVotes.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyLandmarks } from './lib/asl-classifier.mjs';
import { aggregateJuryVotes } from './lib/jury.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');

const CANONICAL_LETTERS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'];
const MATERIALS = ['alabaster', 'skin'];

function isMainModule(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(metaUrl));
  } catch {
    return resolve(process.argv[1]) === fileURLToPath(metaUrl);
  }
}

// Convert MediaPipe world coordinates (+X right in camera, +Y down, +Z away from camera)
// into right-handed anatomical space (flip Y -> +Y up so palm normal matches right-hand rule!)
// Let's verify: in image/world space looking at a right hand palm facing camera:
//   - Middle MCP is ABOVE wrist => in MP, y_mcp < y_wrist => with Y negated, +Y is UP!
//   - Index MCP is to camera-LEFT of pinky MCP => x_index < x_pinky => radial = index - pinky = (-1, 0, 0).
//   - cross(palmUp=(0,1,0), radial=(-1,0,0)) = (0, 0, +1).
//   - In MP world coords, camera is at -Z (closer to camera = MORE NEGATIVE z).
//   - Negating BOTH Y and Z gives a proper right-handed rotation (180° around X, det = +1!):
//     +Y is UP, -X is RADIAL, +Z is TOWARD CAMERA (out of palm)!
//     Check cross(palmUp=(0,1,0), radial=(-1,0,0)) = (0, 0, +1) = TOWARD CAMERA = OUT OF PALM!
//   That is a pure SO(3) rotation (det = +1, zero handedness flip)!
export function mpWorldToAnatomical(landmarks) {
  return landmarks.map(([x, y, z]) => [x, -y, -z]);
}

export function loadMotionPathsByLetter(posesDir = join(REPO_ROOT, 'poses')) {
  const byLetter = {};
  if (!posesDir || !existsSync(posesDir)) return byLetter;
  for (const name of readdirSync(posesDir)) {
    if (!/^[a-z0-9]{1,8}$/.test(name)) continue;
    const posePath = join(posesDir, name, 'pose.json');
    if (!statSync(join(posesDir, name)).isDirectory() || !existsSync(posePath)) continue;
    const doc = JSON.parse(readFileSync(posePath, 'utf8'));
    if (typeof doc.letter === 'string' && doc.letter) {
      byLetter[doc.letter] = doc.motion_path ?? null;
    }
  }
  return byLetter;
}

export function evaluateJuryReadback(raw, { posesDir = join(REPO_ROOT, 'poses'), motionPathsByLetter = null } = {}) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.renders)) {
    throw new Error('Invalid MediaPipe detections payload: renders array is required');
  }
  const motionPaths = motionPathsByLetter ?? loadMotionPathsByLetter(posesDir);

  const byLetterMat = new Map();
  const extraSet = new Set();
  const canonicalSet = new Set(CANONICAL_LETTERS);
  for (const r of raw.renders) {
    if (typeof r?.letter === 'string' && r.letter && !canonicalSet.has(r.letter)) {
      extraSet.add(r.letter);
    }
    const key = `${r.letter}:${r.material}`;
    if (!byLetterMat.has(key)) byLetterMat.set(key, []);
    byLetterMat.get(key).push(r);
  }

  const letters = [...CANONICAL_LETTERS, ...[...extraSet].sort()];
  const matrix = {};
  let evaluatedCount = 0;

  for (const material of MATERIALS) {
    matrix[material] = {};
    for (const letter of letters) {
      const items = byLetterMat.get(`${letter}:${material}`) || [];
      if (items.length === 0) continue; // unrendered slot: skip without fabricating votes

      evaluatedCount += 1;
      const votes = [];
      const cameras = [];

      for (const r of items) {
        const judgeId = `readback-${r.camera.replace(/_/g, '-')}`;
        if (!r.detected || !r.hand_world_landmarks) {
          votes.push({
            judge_id: judgeId,
            score: 0.0,
            reason: `MediaPipe failed to detect hand in ${r.camera} (${material})`,
          });
          cameras.push({
            camera: r.camera,
            detected: false,
            handedness: null,
            handedness_score: 0,
            predicted: null,
            target_score: 0,
            top_confidence: 0,
            jury_score: 0,
          });
          continue;
        }

        const worldAnat = mpWorldToAnatomical(r.hand_world_landmarks);
        const motionPath = Object.prototype.hasOwnProperty.call(motionPaths, letter) ? motionPaths[letter] : null;
        const cls = classifyLandmarks(worldAnat, {
          worldLandmarks: worldAnat,
          worldAxis: 'mediapipe-y-up',
          motionPath,
        });
        const targetScore = cls.scores[letter] ?? 0;
        const targetFit = cls.fits[letter] ?? 0;
        // Camera judge vote score = target letter classifier confidence (exact deterministic vote in [0, 1])
        const voteScore = Number(Math.max(0, Math.min(1, targetScore)).toFixed(4));
        votes.push({
          judge_id: judgeId,
          score: voteScore,
          reason: cls.predicted === letter
            ? `Detected ${letter} (${(voteScore * 100).toFixed(1)}%, fit ${(targetFit * 100).toFixed(1)}%)`
            : `Predicted ${cls.predicted} (${(cls.confidence * 100).toFixed(1)}%) instead of ${letter} (${(voteScore * 100).toFixed(1)}%)`,
        });
        cameras.push({
          camera: r.camera,
          detected: true,
          handedness: r.handedness,
          handedness_score: r.handedness_score,
          predicted: cls.predicted,
          top_confidence: cls.confidence,
          target_score: targetScore,
          target_fit: targetFit,
          runner_up: cls.runnerUp,
          runner_up_confidence: cls.runnerUpConfidence,
          jury_score: voteScore,
        });
      }

      const jury = aggregateJuryVotes(votes, { quorum: 3, minScore: 0.70 });
      matrix[material][letter] = {
        letter,
        material,
        detected_cameras: cameras.filter((c) => c.detected).length,
        total_cameras: cameras.length,
        correct_top1_cameras: cameras.filter((c) => c.predicted === letter).length,
        jury,
        votes,
        cameras,
      };
    }
  }

  if (evaluatedCount === 0) {
    throw new Error('No render entries found in MediaPipe detections payload');
  }

  return {
    detector: raw.detector,
    mediapipe_version: raw.mediapipe_version,
    model: raw.model,
    model_licence: raw.model_licence,
    summary: raw.summary,
    jury_quorum: 3,
    jury_min_score: 0.70,
    results: matrix,
  };
}

export function runJuryReadback({
  inPath = join(REPO_ROOT, 'renders', 'readback', 'mediapipe-detections.json'),
  outPath = join(REPO_ROOT, 'renders', 'readback', 'jury-results.json'),
  posesDir = join(REPO_ROOT, 'poses'),
  log = console.log,
} = {}) {
  if (!existsSync(inPath)) {
    throw new Error(`Missing MediaPipe detections file: ${inPath}`);
  }
  const raw = JSON.parse(readFileSync(inPath, 'utf8'));
  const out = evaluateJuryReadback(raw, { posesDir });
  mkdirSync(dirname(resolve(outPath)), { recursive: true });
  writeFileSync(outPath, JSON.stringify(out, null, 2) + '\n', 'utf8');

  if (log) {
    log('\n=== RUNG 3 RENDERED READ-BACK JURY SUMMARY ===');
    for (const material of MATERIALS) {
      const matSummary = raw.summary?.[material] ?? { detected: 0, total: 0 };
      log(`\nMaterial: ${material.toUpperCase()} (detected ${matSummary.detected}/${matSummary.total})`);
      for (const letter of Object.keys(out.results[material])) {
        const m = out.results[material][letter];
        const camStr = m.cameras
          .map((c) => `${c.camera.replace('cam_', '')}:${c.detected ? `${c.predicted}(${(c.target_score * 100).toFixed(0)}%)` : 'NONE'}`)
          .join(' | ');
        log(`  ${letter}: ${m.jury.accepted ? 'PASS' : 'FAIL'} median=${m.jury.medianScore.toFixed(3)}  [${camStr}]`);
      }
    }
  }
  return out;
}

if (isMainModule(import.meta.url)) {
  const inPath = process.argv[2] || join(REPO_ROOT, 'renders', 'readback', 'mediapipe-detections.json');
  const outPath = process.argv[3] || join(REPO_ROOT, 'renders', 'readback', 'jury-results.json');
  try {
    runJuryReadback({ inPath, outPath });
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
