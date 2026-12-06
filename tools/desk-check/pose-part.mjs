// Pure-Node deterministic sandbox verifier for ASL Fingerspelling (pose-set archetype).
// Checks:
//   1. Bundle hygiene: strictly pose.json + part.json, byte caps, strict JSON parsing.
//   2. Licence & originality: ALLOWED_LICENCES = ['CC0-1.0'] ONLY, attested_original === true required.
//   3. Schema & anatomical joint limits on every keyframe (22-DOF right hand + wrist + forearm).
//   4. Keyframe track: 24 fps, neutral -> letter (hold >= 12 frames) -> neutral; motion_path for J/Z.
//   5. Capsule finger-segment interpenetration check on actual rig segment lengths.
//   6. Deterministic 21-landmark FK + licence-free geometric ASL classifier read-back.
import { parseStrictJson } from './lib/strict-json.mjs';
import { checkCapsuleInterpenetration, loadRigSpec } from './lib/hand-fk.mjs';
import { classifyLandmarks } from './lib/asl-classifier.mjs';

export const STAGE = 'pose-part';
export const MAX_BUNDLE_FILES = 2;
export const ALLOWED_BUNDLE_FILES = new Set(['pose.json', 'part.json']);
export const ALLOWED_LICENCES = Object.freeze(['CC0-1.0']);
const ALLOWED_LICENCE_SET = new Set(ALLOWED_LICENCES);

const PART_META_KEYS = new Set(['slot', 'letter', 'licence', 'handle', 'attested_original', 'note']);
const POSE_ROOT_KEYS = new Set(['version', 'slot', 'letter', 'fps', 'frame_count', 'hold_range', 'keyframes', 'motion_path']);
const KF_KEYS = new Set(['frame', 'phase', 'forearm', 'wrist', 'thumb', 'index', 'middle', 'ring', 'pinky']);
const FINGER_NAMES = ['index', 'middle', 'ring', 'pinky'];
const FINGER_DOF_KEYS = ['mcp_flex', 'mcp_splay', 'pip', 'dip'];
const THUMB_DOF_KEYS = ['cmc_oppose', 'cmc_abduct', 'mcp', 'ip'];
const DYNAMIC_LETTERS = new Set(['J', 'Z']);
const DISALLOWED_TEXT_RE = /[\x00-\x1f\x7f-\x9f\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/;
const HANDLE_RE = /^~?[a-z0-9][a-z0-9._-]{1,39}$/i;
const SLOT_RE = /^[a-z0-9]{1,8}$/;
const LETTER_RE = /^[A-Z0-9]$/;

export const CLASSIFIER_MIN_CONFIDENCE = 0.70;

function checkCleanString(name, value, minLen, maxLen) {
  if (typeof value !== 'string') {
    throw new Error(`${name} is missing or not a string`);
  }
  if (DISALLOWED_TEXT_RE.test(value)) {
    throw new Error(`${name} contains disallowed control, bidi, or zero-width characters`);
  }
  const trimmed = value.trim();
  if (trimmed.length < minLen || trimmed.length > maxLen) {
    throw new Error(`${name} length ${trimmed.length} outside [${minLen}, ${maxLen}]`);
  }
  return trimmed;
}

export function parsePartMetadata(rawText, expectedSlot = null) {
  if (typeof rawText !== 'string' || !rawText.length || Buffer.byteLength(rawText, 'utf8') > 4096) {
    throw new Error('part.json is empty or exceeds 4096 bytes');
  }
  let doc;
  try {
    doc = parseStrictJson(rawText, { maxDepth: 4 });
  } catch (err) {
    throw new Error(`part.json is not valid strict JSON (${err.message})`);
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new Error('part.json must be a JSON object');
  }
  for (const key of Object.keys(doc)) {
    if (!PART_META_KEYS.has(key)) {
      throw new Error(`part.json has unknown key '${key}'`);
    }
  }
  const slot = checkCleanString('part.json slot', doc.slot, 1, 8);
  if (!SLOT_RE.test(slot)) {
    throw new Error(`part.json slot '${slot}' must match ${SLOT_RE}`);
  }
  if (expectedSlot && slot !== expectedSlot) {
    throw new Error(`part.json slot '${slot}' does not match expected slot '${expectedSlot}'`);
  }
  const letter = checkCleanString('part.json letter', doc.letter, 1, 1);
  if (!LETTER_RE.test(letter)) {
    throw new Error(`part.json letter '${letter}' must be a single uppercase A-Z or 0-9 character`);
  }
  if (slot.toUpperCase() !== letter) {
    throw new Error(`part.json slot '${slot}' does not match letter '${letter}'`);
  }
  if (typeof doc.licence !== 'string' || !ALLOWED_LICENCE_SET.has(doc.licence)) {
    throw new Error(`part.json licence '${doc.licence ?? 'missing'}' is not allowed (only CC0-1.0 is accepted)`);
  }
  const handle = checkCleanString('part.json handle', doc.handle, 2, 42);
  if (!HANDLE_RE.test(handle)) {
    throw new Error(`part.json handle '${handle}' is invalid`);
  }
  if (doc.attested_original !== true) {
    throw new Error('part.json must explicitly set "attested_original": true');
  }
  const note = doc.note !== undefined ? checkCleanString('part.json note', doc.note, 4, 240) : '';
  return { slot, letter, licence: doc.licence, handle, attested_original: true, note };
}

function assertRange(label, val, [minV, maxV]) {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new Error(`${label} must be a finite number`);
  }
  if (val < minV || val > maxV) {
    throw new Error(`${label} = ${val}° is outside anatomical limits [${minV}°, ${maxV}°]`);
  }
}

function validateVec3(label, arr, limitsObj) {
  if (!Array.isArray(arr) || arr.length !== 3) {
    throw new Error(`${label} must be a 3-element array [rx, ry, rz]`);
  }
  assertRange(`${label}[0] (rx)`, arr[0], limitsObj.rx);
  assertRange(`${label}[1] (ry)`, arr[1], limitsObj.ry);
  assertRange(`${label}[2] (rz)`, arr[2], limitsObj.rz);
}

function validateKeyframe(kf, idx, rigSpec, frameCount) {
  if (!kf || typeof kf !== 'object' || Array.isArray(kf)) {
    throw new Error(`keyframes[${idx}] must be an object`);
  }
  for (const k of Object.keys(kf)) {
    if (!KF_KEYS.has(k)) {
      throw new Error(`keyframes[${idx}] has unknown key '${k}' (letter presets are disallowed)`);
    }
  }
  if (!Number.isInteger(kf.frame) || kf.frame < 1 || kf.frame > frameCount) {
    throw new Error(`keyframes[${idx}].frame (${kf.frame}) must be an integer in [1, ${frameCount}]`);
  }
  if (!['neutral', 'hold', 'motion'].includes(kf.phase)) {
    throw new Error(`keyframes[${idx}].phase must be 'neutral', 'hold', or 'motion'`);
  }
  const lim = rigSpec.joint_limits_deg;
  validateVec3(`keyframes[${idx}].forearm`, kf.forearm, lim.forearm);
  validateVec3(`keyframes[${idx}].wrist`, kf.wrist, lim.wrist);

  // Thumb 4 DOF
  if (!kf.thumb || typeof kf.thumb !== 'object' || Array.isArray(kf.thumb)) {
    throw new Error(`keyframes[${idx}].thumb must be an object`);
  }
  for (const k of Object.keys(kf.thumb)) {
    if (!THUMB_DOF_KEYS.includes(k)) throw new Error(`keyframes[${idx}].thumb has unknown key '${k}'`);
  }
  for (const k of THUMB_DOF_KEYS) {
    assertRange(`keyframes[${idx}].thumb.${k}`, kf.thumb[k], lim.thumb[k]);
  }

  // 4 fingers × 4 DOF = 16 DOF (+ 4 thumb + 2 wrist/forearm extras; 22-DOF hand total)
  for (const fname of FINGER_NAMES) {
    const fObj = kf[fname];
    if (!fObj || typeof fObj !== 'object' || Array.isArray(fObj)) {
      throw new Error(`keyframes[${idx}].${fname} must be an object`);
    }
    for (const k of Object.keys(fObj)) {
      if (!FINGER_DOF_KEYS.includes(k)) throw new Error(`keyframes[${idx}].${fname} has unknown key '${k}'`);
    }
    for (const k of FINGER_DOF_KEYS) {
      assertRange(`keyframes[${idx}].${fname}.${k}`, fObj[k], lim[fname][k]);
    }
  }
}

function interpolatePose(a, b, t) {
  const lerp = (x, y) => x + (y - x) * t;
  const out = {
    forearm: [0, 1, 2].map((i) => lerp(a.forearm[i], b.forearm[i])),
    wrist: [0, 1, 2].map((i) => lerp(a.wrist[i], b.wrist[i])),
    thumb: Object.fromEntries(THUMB_DOF_KEYS.map((k) => [k, lerp(a.thumb[k], b.thumb[k])])),
  };
  for (const fname of FINGER_NAMES) {
    out[fname] = Object.fromEntries(FINGER_DOF_KEYS.map((k) => [k, lerp(a[fname][k], b[fname][k])]));
  }
  return out;
}

export function parsePoseDocument(rawText, rigSpec = loadRigSpec(), expectedLetter = null) {
  const maxPoseBytes = rigSpec.animation_limits.max_pose_bytes;
  if (typeof rawText !== 'string' || !rawText.length || Buffer.byteLength(rawText, 'utf8') > maxPoseBytes) {
    throw new Error(`pose.json is empty or exceeds ${maxPoseBytes} bytes`);
  }
  let doc;
  try {
    doc = parseStrictJson(rawText, { maxDepth: 6 });
  } catch (err) {
    throw new Error(`pose.json is not valid strict JSON (${err.message})`);
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new Error('pose.json must be a JSON object');
  }
  for (const k of Object.keys(doc)) {
    if (!POSE_ROOT_KEYS.has(k)) {
      throw new Error(`pose.json has unknown key '${k}'`);
    }
  }
  if (doc.version !== 1) {
    throw new Error(`pose.json version must be 1 (got ${doc.version})`);
  }
  const slot = checkCleanString('pose.json slot', doc.slot, 1, 8);
  const letter = checkCleanString('pose.json letter', doc.letter, 1, 1);
  if (!LETTER_RE.test(letter) || slot.toUpperCase() !== letter) {
    throw new Error(`pose.json slot '${slot}' and letter '${letter}' mismatch`);
  }
  if (expectedLetter && letter !== expectedLetter) {
    throw new Error(`pose.json letter '${letter}' does not match expected letter '${expectedLetter}'`);
  }

  const animLim = rigSpec.animation_limits;
  if (doc.fps !== animLim.fps) {
    throw new Error(`pose.json fps must be ${animLim.fps} (got ${doc.fps})`);
  }
  if (!Number.isInteger(doc.frame_count) || doc.frame_count < animLim.min_frames || doc.frame_count > animLim.max_frames) {
    throw new Error(`pose.json frame_count (${doc.frame_count}) outside [${animLim.min_frames}, ${animLim.max_frames}]`);
  }
  if (!Array.isArray(doc.hold_range) || doc.hold_range.length !== 2 ||
      !Number.isInteger(doc.hold_range[0]) || !Number.isInteger(doc.hold_range[1])) {
    throw new Error('pose.json hold_range must be [startFrame, endFrame] integers');
  }
  const [holdStart, holdEnd] = doc.hold_range;
  const holdLen = holdEnd - holdStart + 1;
  if (holdStart < 2 || holdEnd >= doc.frame_count || holdLen < animLim.min_hold_frames) {
    throw new Error(`pose.json hold_range [${holdStart}, ${holdEnd}] has length ${holdLen}, needs >= ${animLim.min_hold_frames} interior frames`);
  }

  if (!Array.isArray(doc.keyframes) || doc.keyframes.length < 4 || doc.keyframes.length > 24) {
    throw new Error('pose.json keyframes must contain between 4 and 24 keyframes (neutral -> hold -> neutral)');
  }
  let prevFrame = 0;
  for (let i = 0; i < doc.keyframes.length; i++) {
    validateKeyframe(doc.keyframes[i], i, rigSpec, doc.frame_count);
    if (doc.keyframes[i].frame <= prevFrame) {
      throw new Error('pose.json keyframes must be strictly ascending by frame');
    }
    prevFrame = doc.keyframes[i].frame;
  }
  const first = doc.keyframes[0];
  const last = doc.keyframes[doc.keyframes.length - 1];
  if (first.frame !== 1 || first.phase !== 'neutral') {
    throw new Error('pose.json must start at frame 1 with phase "neutral"');
  }
  if (last.frame !== doc.frame_count || last.phase !== 'neutral') {
    throw new Error(`pose.json must end at frame ${doc.frame_count} with phase "neutral"`);
  }

  const holdFrames = doc.keyframes.filter((kf) => kf.phase === 'hold' || kf.phase === 'motion');
  if (holdFrames.length < 2) {
    throw new Error('pose.json must include at least two hold/motion keyframes spanning hold_range');
  }
  if (holdFrames[0].frame > holdStart || holdFrames[holdFrames.length - 1].frame < holdEnd) {
    throw new Error('pose.json hold keyframes must span the declared hold_range');
  }

  // Optional motion_path: required for dynamic letters J & Z, null/empty for static letters
  if (DYNAMIC_LETTERS.has(letter)) {
    if (!Array.isArray(doc.motion_path) || doc.motion_path.length < 3) {
      throw new Error(`Dynamic letter ${letter} requires motion_path with at least 3 [x, y, z] control points`);
    }
    for (let i = 0; i < doc.motion_path.length; i++) {
      const pt = doc.motion_path[i];
      if (!Array.isArray(pt) || pt.length !== 3 || !pt.every((v) => typeof v === 'number' && Number.isFinite(v))) {
        throw new Error(`pose.json motion_path[${i}] must be a finite [x, y, z] array`);
      }
    }
  } else if (doc.motion_path !== undefined && doc.motion_path !== null) {
    if (!Array.isArray(doc.motion_path) || doc.motion_path.length > 0) {
      throw new Error(`Static letter ${letter} must set motion_path to null or []`);
    }
  }

  return doc;
}

export function verifyPoseBundle({
  itemId,
  files,
  rigSpec = loadRigSpec(),
  minConfidence = CLASSIFIER_MIN_CONFIDENCE,
  bundleSha256 = '',
}) {
  const fail = (reason, extra = {}) => ({
    stage: STAGE,
    item_id: itemId,
    bundle_sha256: bundleSha256,
    accepted: false,
    reason,
    ...extra,
  });

  if (!Array.isArray(files) || files.length !== MAX_BUNDLE_FILES) {
    return fail(`found ${files?.length ?? 0} files in bundle, need exactly 2 files: pose.json and part.json`);
  }
  const byRel = new Map();
  let totalBytes = 0;
  for (const f of files) {
    if (!ALLOWED_BUNDLE_FILES.has(f.rel)) {
      return fail(`disallowed bundle file '${f.rel}'; pose-set contributions accept pose.json and part.json only (never meshes)`);
    }
    if (byRel.has(f.rel)) {
      return fail(`duplicate bundle file '${f.rel}'`);
    }
    const bytes = Number.isSafeInteger(f.bytes) ? f.bytes : Buffer.byteLength(f.text ?? '', 'utf8');
    totalBytes += bytes;
    byRel.set(f.rel, f);
  }
  if (totalBytes > rigSpec.animation_limits.max_bundle_bytes) {
    return fail(`bundle total size ${totalBytes} bytes exceeds cap ${rigSpec.animation_limits.max_bundle_bytes} bytes`);
  }

  const partFile = byRel.get('part.json');
  const poseFile = byRel.get('pose.json');
  if (!partFile) return fail('missing required bundle file part.json');
  if (!poseFile) return fail('missing required bundle file pose.json');

  let meta;
  try {
    meta = parsePartMetadata(partFile.text, itemId);
  } catch (err) {
    return fail(err.message);
  }

  let pose;
  try {
    pose = parsePoseDocument(poseFile.text, rigSpec, meta.letter);
  } catch (err) {
    return fail(err.message);
  }

  // Select representative apex hold frame (middle of hold_range)
  const apexFrame = Math.round((pose.hold_range[0] + pose.hold_range[1]) / 2);
  let holdPose = pose.keyframes.find((kf) => kf.phase === 'hold' || kf.phase === 'motion');
  for (let i = 0; i < pose.keyframes.length - 1; i++) {
    const a = pose.keyframes[i];
    const b = pose.keyframes[i + 1];
    if (a.frame <= apexFrame && b.frame >= apexFrame) {
      const t = b.frame === a.frame ? 0 : (apexFrame - a.frame) / (b.frame - a.frame);
      holdPose = interpolatePose(a, b, t);
      break;
    }
  }

  // Capsule interpenetration check across every integer frame 1..frame_count
  // and subframe steps (0.05 increments, covering 0.1..0.9, 0.25/0.75, and 0.85)
  // across every consecutive keyframe segment (<= 4.50 mm across the full clip).
  const evalAtFrame = (frameNum) => {
    for (let i = 0; i < pose.keyframes.length - 1; i++) {
      const a = pose.keyframes[i];
      const b = pose.keyframes[i + 1];
      if (a.frame <= frameNum && b.frame >= frameNum) {
        const t = b.frame === a.frame ? 0 : (frameNum - a.frame) / (b.frame - a.frame);
        return interpolatePose(a, b, t);
      }
    }
    return pose.keyframes[0];
  };

  let worstClipPenetration_m = 0;
  for (let frame = 1; frame <= pose.frame_count; frame++) {
    const res = checkCapsuleInterpenetration(evalAtFrame(frame), rigSpec);
    if (res.worstPenetration_m > worstClipPenetration_m) {
      worstClipPenetration_m = res.worstPenetration_m;
    }
    if (!res.ok) {
      const c = res.collisions[0];
      return fail(
        `finger interpenetration on frame ${frame}: ${c.a} intersects ${c.b} by ${(c.penetration_m * 1000).toFixed(2)} mm (limit ${(res.maxAllowed_m * 1000).toFixed(2)} mm)`,
        { collisions: res.collisions },
      );
    }
  }
  for (let i = 0; i < pose.keyframes.length - 1; i++) {
    const a = pose.keyframes[i];
    const b = pose.keyframes[i + 1];
    for (let step = 1; step < 20; step++) {
      const t = step / 20;
      const subFrame = Number((a.frame + (b.frame - a.frame) * t).toFixed(3));
      const subPose = interpolatePose(a, b, t);
      const subCol = checkCapsuleInterpenetration(subPose, rigSpec);
      if (subCol.worstPenetration_m > worstClipPenetration_m) {
        worstClipPenetration_m = subCol.worstPenetration_m;
      }
      if (!subCol.ok) {
        const c = subCol.collisions[0];
        return fail(
          `finger interpenetration during transition ${a.frame}->${b.frame} (frame ${subFrame}, t=${t.toFixed(2)}): ${c.a} intersects ${c.b} by ${(c.penetration_m * 1000).toFixed(2)} mm (limit ${(subCol.maxAllowed_m * 1000).toFixed(2)} mm)`,
          { collisions: subCol.collisions },
        );
      }
    }
  }

  // Deterministic 21-landmark FK + geometric classifier check
  const apexCheck = checkCapsuleInterpenetration(holdPose, rigSpec);
  const classification = classifyLandmarks(apexCheck.fk.localLandmarks, {
    worldLandmarks: apexCheck.fk.worldLandmarks,
    worldAxis: 'blender-z-up',
    motionPath: pose.motion_path,
  });

  if (classification.predicted !== meta.letter) {
    return fail(
      `FK landmark classifier predicted '${classification.predicted}' (${(classification.confidence * 100).toFixed(1)}%) instead of expected slot letter '${meta.letter}' (${((classification.scores[meta.letter] ?? 0) * 100).toFixed(1)}%)`,
      { classification },
    );
  }
  if (classification.confidence < minConfidence) {
    return fail(
      `FK landmark classifier confidence for '${meta.letter}' is ${classification.confidence.toFixed(4)}, below required ${minConfidence.toFixed(2)}`,
      { classification },
    );
  }

  return {
    stage: STAGE,
    item_id: itemId,
    bundle_sha256: bundleSha256,
    accepted: true,
    summary: `${itemId} (${meta.letter}): CC0-1.0, ${pose.frame_count}f @ ${pose.fps}fps, hold ${pose.hold_range[0]}..${pose.hold_range[1]}, max_pen=${(worstClipPenetration_m * 1000).toFixed(2)}mm, FK=${classification.predicted} (${(classification.confidence * 100).toFixed(1)}%)`,
    meta,
    stats: {
      total_bytes: totalBytes,
      frame_count: pose.frame_count,
      fps: pose.fps,
      hold_frames: pose.hold_range[1] - pose.hold_range[0] + 1,
      apex_frame: apexFrame,
      worst_penetration_mm: Number((worstClipPenetration_m * 1000).toFixed(3)),
      fk_predicted: classification.predicted,
      fk_confidence: classification.confidence,
      fk_fit: classification.fit,
      fk_runner_up: classification.runnerUp,
      fk_runner_up_confidence: classification.runnerUpConfidence,
    },
    landmarks_21_local: apexCheck.fk.localLandmarks,
    landmarks_21_world: apexCheck.fk.worldLandmarks,
    classification,
  };
}
