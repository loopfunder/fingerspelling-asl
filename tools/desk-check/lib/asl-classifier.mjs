// Licence-free, deterministic 21-landmark geometric ASL fingerspelling classifier.
// Grounded in published ASL manual alphabet & numeral handshape geometry (finger extension,
// joint flexion, finger adduction/spread, crossing, thumb radial abduction vs opposition,
// aperture, world-space palm orientation, and optional motion_path for dynamic J/Z).
//
// Operates identically on:
//   1. Deterministic 3D Forward Kinematics landmarks (tools/desk-check/lib/hand-fk.mjs)
//   2. MediaPipe HandLandmarker 3D hand_world_landmarks from rendered pixels (Rung 3 read-back)
//
// Local features are rigid-transform and uniform-scale invariant via an anatomical palm frame
// constructed directly from landmarks (0: WRIST, 5: INDEX_MCP, 9: MIDDLE_MCP, 17: PINKY_MCP).

const RAD2DEG = 180 / Math.PI;

function sub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function add(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}
function scale(v, s) {
  return [v[0] * s, v[1] * s, v[2] * s];
}
function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}
function norm(v) {
  return Math.hypot(v[0], v[1], v[2]);
}
function dist(a, b) {
  return norm(sub(a, b));
}
function normalize(v) {
  const n = norm(v);
  return n > 1e-9 ? [v[0] / n, v[1] / n, v[2] / n] : [0, 0, 0];
}
function angleDeg(u, v) {
  const nu = normalize(u);
  const nv = normalize(v);
  const c = Math.max(-1, Math.min(1, dot(nu, nv)));
  return Math.acos(c) * RAD2DEG;
}

class DegenerateLandmarksError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DegenerateLandmarksError';
    this.degenerate = true;
  }
}

function normalizeLandmarks(landmarks, label = 'landmarks') {
  if (!Array.isArray(landmarks) || landmarks.length !== 21) {
    throw new Error(`Expected 21 hand landmarks, got ${landmarks?.length ?? 'invalid'}`);
  }
  return landmarks.map((p, idx) => {
    const coords = Array.isArray(p)
      ? [Number(p[0]), Number(p[1]), Number(p[2] ?? 0)]
      : (p && typeof p === 'object' ? [Number(p.x), Number(p.y), Number(p.z ?? 0)] : [NaN, NaN, NaN]);
    if (!coords.every(Number.isFinite)) {
      throw new DegenerateLandmarksError(`${label}[${idx}] contains non-finite coordinates`);
    }
    return coords;
  });
}

function validatePalmFrame(lm, label = 'landmarks') {
  const wrist = lm[0];
  const indexMcp = lm[5];
  const middleMcp = lm[9];
  const pinkyMcp = lm[17];

  const palmScale = dist(wrist, middleMcp);
  if (!Number.isFinite(palmScale) || palmScale <= 1e-3) {
    throw new DegenerateLandmarksError(`${label} has collapsed palmScale (${palmScale})`);
  }

  const palmUp = normalize(sub(middleMcp, wrist));
  const radialRaw = sub(indexMcp, pinkyMcp);
  const palmCross = cross(palmUp, radialRaw);
  const palmCrossNorm = norm(palmCross);
  if (!Number.isFinite(palmCrossNorm) || palmCrossNorm <= 1e-3) {
    throw new DegenerateLandmarksError(`${label} has collapsed or collinear palm frame (norm=${palmCrossNorm})`);
  }

  const palmNormal = normalize(palmCross);
  if (norm(palmNormal) <= 1e-3) {
    throw new DegenerateLandmarksError(`${label} has collapsed palmNormal`);
  }

  return { wrist, indexMcp, middleMcp, pinkyMcp, palmScale, palmUp, radialRaw, palmNormal };
}

function fingerFeatures(lm, mcpIdx, pipIdx, dipIdx, tipIdx, palmUp, palmNormal, palmScale) {
  const mcp = lm[mcpIdx];
  const pip = lm[pipIdx];
  const dip = lm[dipIdx];
  const tip = lm[tipIdx];

  const v1 = sub(pip, mcp);
  const v2 = sub(dip, pip);
  const v3 = sub(tip, dip);
  const totalLen = norm(v1) + norm(v2) + norm(v3);
  const chord = dist(mcp, tip);

  const straightness = totalLen > 1e-6 ? chord / totalLen : 0;
  const mcpBend = angleDeg(palmUp, v1);
  const pipBend = angleDeg(v1, v2);
  const dipBend = angleDeg(v2, v3);
  const totalBend = mcpBend + pipBend + dipBend;

  const curl = Math.max(0, Math.min(1, totalBend / 245));
  const tipHeight = dot(sub(tip, mcp), palmUp) / palmScale;
  const tipForward = dot(sub(tip, mcp), palmNormal) / palmScale;

  return {
    straightness,
    mcpBend,
    pipBend,
    dipBend,
    totalBend,
    curl,
    tipHeight,
    tipForward,
  };
}

export function extractHandFeatures(landmarks, options = {}) {
  const lm = normalizeLandmarks(landmarks, 'landmarks');
  const { wrist, indexMcp, middleMcp, pinkyMcp, palmScale, palmUp, palmNormal } = validatePalmFrame(lm, 'landmarks');
  const palmRadial = normalize(cross(palmNormal, palmUp));
  const palmCenter = scale(add(add(wrist, indexMcp), add(middleMcp, pinkyMcp)), 0.25);

  const index = fingerFeatures(lm, 5, 6, 7, 8, palmUp, palmNormal, palmScale);
  const middle = fingerFeatures(lm, 9, 10, 11, 12, palmUp, palmNormal, palmScale);
  const ring = fingerFeatures(lm, 13, 14, 15, 16, palmUp, palmNormal, palmScale);
  const pinky = fingerFeatures(lm, 17, 18, 19, 20, palmUp, palmNormal, palmScale);

  // Thumb geometry (1: CMC, 2: MCP, 3: IP, 4: TIP)
  const tCmc = lm[1], tMcp = lm[2], tIp = lm[3], tTip = lm[4];
  const tv1 = sub(tMcp, tCmc);
  const tv2 = sub(tIp, tMcp);
  const tv3 = sub(tTip, tIp);
  const tTotalLen = norm(tv1) + norm(tv2) + norm(tv3);
  const thumbStraight = tTotalLen > 1e-6 ? dist(tCmc, tTip) / tTotalLen : 0;
  const thumbDir = normalize(sub(tTip, tCmc));

  const thumbRadialOut = dot(thumbDir, palmRadial);
  const thumbUpAlign = dot(thumbDir, palmUp);
  const thumbForward = dot(thumbDir, palmNormal);

  const thumbTipAcross = dot(sub(tTip, indexMcp), scale(palmRadial, -1)) / palmScale;
  const thumbToIndexTip = dist(tTip, lm[8]) / palmScale;
  const thumbToMiddleTip = dist(tTip, lm[12]) / palmScale;
  const thumbToRingTip = dist(tTip, lm[16]) / palmScale;
  const thumbToPinkyTip = dist(tTip, lm[20]) / palmScale;
  const thumbToIndexPip = dist(tTip, lm[6]) / palmScale;
  const thumbToPalmCenter = dist(tTip, palmCenter) / palmScale;
  const thumbTipHeight = dot(sub(tTip, wrist), palmUp) / palmScale;
  const thumbTipForward = dot(sub(tTip, indexMcp), palmNormal) / palmScale;
  const thumbAngleFromIndex = angleDeg(sub(tTip, tCmc), sub(lm[8], lm[5]));

  const indexMiddleGap = dist(lm[8], lm[12]) / palmScale;
  const middleRingGap = dist(lm[12], lm[16]) / palmScale;
  const ringPinkyGap = dist(lm[16], lm[20]) / palmScale;
  const pinkyThumbSpan = dist(tTip, lm[20]) / palmScale;
  const indexCrossMiddle = dot(sub(lm[8], lm[12]), palmRadial) / palmScale;

  // World-space orientation (optional: defaults to canonical upright when omitted)
  let world = {
    hasWorld: false,
    upZ: 1,
    sidePoint: 0,
    horiz: 0,
    downZ: -1,
    idxZ: 1,
    wristTiltDeg: 0,
    rollSign: 0,
  };

  if (options?.worldLandmarks) {
    const w = normalizeLandmarks(options.worldLandmarks, 'worldLandmarks');
    validatePalmFrame(w, 'worldLandmarks');
    const wUpVec = normalize(sub(w[9], w[0]));
    const wRadVec = normalize(sub(w[5], w[17]));
    const wIdxVec = normalize(sub(w[8], w[5]));
    const zUp = options.worldAxis === 'blender-z-up';
    const upAxis = zUp ? [0, 0, 1] : [0, 1, 0];
    const sideAxis = [-1, 0, 0];
    const upVal = dot(wUpVec, upAxis);
    const sideVal = dot(wUpVec, sideAxis);
    const idxZVal = dot(wIdxVec, upAxis);
    const radUpVal = dot(wRadVec, upAxis);
    world = {
      hasWorld: true,
      upZ: upVal,
      sidePoint: sideVal,
      horiz: 1 - Math.abs(upVal),
      downZ: -upVal,
      idxZ: idxZVal,
      wristTiltDeg: Math.acos(Math.max(-1, Math.min(1, upVal))) * RAD2DEG,
      rollSign: radUpVal,
    };
  }

  const hasMotionInfo = options && options.motionPath !== undefined;
  const hasPath = hasMotionInfo && Array.isArray(options.motionPath) && options.motionPath.length >= 3 ? 1 : 0;

  return {
    palmScale,
    index,
    middle,
    ring,
    pinky,
    thumb: {
      straight: thumbStraight,
      radialOut: thumbRadialOut,
      upAlign: thumbUpAlign,
      forward: thumbForward,
      tipAcross: thumbTipAcross,
      toIndexTip: thumbToIndexTip,
      toMiddleTip: thumbToMiddleTip,
      toRingTip: thumbToRingTip,
      toPinkyTip: thumbToPinkyTip,
      toIndexPip: thumbToIndexPip,
      toPalmCenter: thumbToPalmCenter,
      tipHeight: thumbTipHeight,
      tipForward: thumbTipForward,
      angleFromIndex: thumbAngleFromIndex,
    },
    spread: {
      indexMiddleGap,
      middleRingGap,
      ringPinkyGap,
      pinkyThumbSpan,
      indexCrossMiddle,
    },
    world,
    motion: {
      hasMotionInfo,
      hasPath,
    },
  };
}

// Each template specifies target [getter, mean, sigma, weight] over anatomical features.
// Covers all 36 ASL fingerspelling poses (A-Z, 0-9).
const TEMPLATES = {
  A: [
    [(f) => f.index.curl, 0.96, 0.14, 1.4],
    [(f) => f.middle.curl, 0.96, 0.14, 1.4],
    [(f) => f.ring.curl, 0.96, 0.14, 1.3],
    [(f) => f.pinky.curl, 0.95, 0.14, 1.4],
    [(f) => f.thumb.straight, 0.95, 0.12, 1.0],
    [(f) => f.thumb.upAlign, 0.90, 0.18, 1.6],
    [(f) => f.thumb.tipAcross, -0.18, 0.22, 1.6],
    [(f) => f.thumb.radialOut, 0.12, 0.24, 1.1],
  ],
  B: [
    [(f) => f.index.curl, 0.04, 0.12, 1.5],
    [(f) => f.middle.curl, 0.04, 0.12, 1.5],
    [(f) => f.ring.curl, 0.04, 0.12, 1.5],
    [(f) => f.pinky.curl, 0.05, 0.12, 1.5],
    [(f) => f.spread.indexMiddleGap, 0.25, 0.10, 1.5],
    [(f) => f.spread.ringPinkyGap, 0.25, 0.10, 1.5],
    [(f) => f.thumb.tipAcross, 0.45, 0.24, 1.5],
    [(f) => f.thumb.radialOut, -0.80, 0.28, 1.3],
  ],
  C: [
    [(f) => f.index.curl, 0.50, 0.12, 1.5],
    [(f) => f.middle.curl, 0.50, 0.12, 1.5],
    [(f) => f.ring.curl, 0.50, 0.12, 1.4],
    [(f) => f.pinky.curl, 0.49, 0.12, 1.4],
    [(f) => f.index.straightness, 0.74, 0.14, 1.2],
    [(f) => f.thumb.forward, 0.58, 0.26, 1.2],
    [(f) => f.thumb.toIndexTip, 0.65, 0.22, 1.7],
    [(f) => f.thumb.straight, 0.90, 0.16, 0.8],
  ],
  D: [
    [(f) => f.index.curl, 0.04, 0.12, 1.6],
    [(f) => f.middle.curl, 0.73, 0.15, 1.6],
    [(f) => f.ring.curl, 0.96, 0.14, 1.4],
    [(f) => f.pinky.curl, 0.96, 0.14, 1.4],
    [(f) => f.thumb.toMiddleTip, 0.18, 0.16, 2.0],
    [(f) => f.world.upZ, 0.98, 0.20, 1.2],
    [(f) => f.motion.hasPath, 0, 0.25, 1.2],
  ],
  E: [
    [(f) => f.index.curl, 0.90, 0.10, 1.5],
    [(f) => f.middle.curl, 0.91, 0.10, 1.5],
    [(f) => f.ring.curl, 0.91, 0.10, 1.4],
    [(f) => f.pinky.curl, 0.90, 0.10, 1.4],
    [(f) => f.index.mcpBend, 44, 14, 1.8],
    [(f) => f.index.pipBend, 106, 10, 1.2],
    [(f) => f.thumb.tipAcross, 0.55, 0.22, 1.4],
    [(f) => f.thumb.upAlign, -0.08, 0.20, 1.3],
  ],
  F: [
    [(f) => f.index.curl, 0.68, 0.14, 1.5],
    [(f) => f.middle.curl, 0.04, 0.12, 1.5],
    [(f) => f.ring.curl, 0.07, 0.12, 1.5],
    [(f) => f.pinky.curl, 0.12, 0.14, 1.5],
    [(f) => f.thumb.toIndexTip, 0.18, 0.16, 1.9],
    [(f) => f.spread.middleRingGap, 0.42, 0.10, 1.7],
    [(f) => f.spread.ringPinkyGap, 0.46, 0.08, 1.8],
    [(f) => f.world.wristTiltDeg, 6, 6, 1.5],
    [(f) => f.world.rollSign, 0.08, 0.10, 1.6],
  ],
  G: [
    [(f) => f.index.curl, 0.05, 0.12, 1.6],
    [(f) => f.middle.curl, 0.96, 0.14, 1.5],
    [(f) => f.ring.curl, 0.96, 0.14, 1.4],
    [(f) => f.pinky.curl, 0.96, 0.14, 1.4],
    [(f) => f.thumb.upAlign, 0.80, 0.20, 1.4],
    [(f) => f.thumb.tipAcross, -0.18, 0.22, 1.3],
    [(f) => f.world.sidePoint, 0.85, 0.22, 2.2],
    [(f) => f.world.upZ, 0.30, 0.24, 1.8],
    [(f) => f.world.idxZ, 0.30, 0.25, 1.6],
  ],
  H: [
    [(f) => f.index.curl, 0.04, 0.12, 1.6],
    [(f) => f.middle.curl, 0.04, 0.12, 1.6],
    [(f) => f.ring.curl, 0.96, 0.14, 1.5],
    [(f) => f.pinky.curl, 0.96, 0.14, 1.5],
    [(f) => f.spread.indexMiddleGap, 0.26, 0.14, 1.2],
    [(f) => f.world.sidePoint, 0.85, 0.22, 2.2],
    [(f) => f.world.upZ, 0.30, 0.24, 1.8],
  ],
  I: [
    [(f) => f.index.curl, 0.96, 0.14, 1.5],
    [(f) => f.middle.curl, 0.96, 0.14, 1.5],
    [(f) => f.ring.curl, 0.96, 0.14, 1.5],
    [(f) => f.pinky.curl, 0.07, 0.14, 1.7],
    [(f) => f.thumb.tipAcross, 0.55, 0.25, 1.5],
    [(f) => f.thumb.radialOut, -0.80, 0.30, 1.4],
    [(f) => f.world.wristTiltDeg, 6, 10, 1.5],
    [(f) => f.motion.hasPath, 0, 0.22, 1.8],
  ],
  J: [
    [(f) => f.index.curl, 0.96, 0.14, 1.5],
    [(f) => f.middle.curl, 0.96, 0.14, 1.5],
    [(f) => f.ring.curl, 0.96, 0.14, 1.5],
    [(f) => f.pinky.curl, 0.07, 0.14, 1.7],
    [(f) => f.thumb.tipAcross, 0.55, 0.25, 1.4],
    [(f) => f.world.wristTiltDeg, 30, 12, 1.6],
    [(f) => f.motion.hasPath, 1, 0.22, 2.2],
  ],
  K: [
    [(f) => f.index.curl, 0.04, 0.12, 1.6],
    [(f) => f.middle.curl, 0.21, 0.10, 1.6],
    [(f) => f.middle.tipForward, 0.70, 0.16, 1.8],
    [(f) => f.middle.pipBend, 5, 10, 1.5],
    [(f) => f.ring.curl, 0.96, 0.14, 1.5],
    [(f) => f.pinky.curl, 0.96, 0.14, 1.5],
    [(f) => f.thumb.upAlign, 0.72, 0.20, 1.4],
    [(f) => f.world.upZ, 0.98, 0.22, 2.0],
    [(f) => f.world.idxZ, 0.95, 0.25, 1.6],
  ],
  L: [
    [(f) => f.index.curl, 0.04, 0.12, 1.7],
    [(f) => f.middle.curl, 0.96, 0.14, 1.5],
    [(f) => f.ring.curl, 0.96, 0.14, 1.5],
    [(f) => f.pinky.curl, 0.95, 0.14, 1.6],
    [(f) => f.thumb.straight, 0.96, 0.10, 1.2],
    [(f) => f.thumb.radialOut, 0.80, 0.18, 1.7],
    [(f) => f.thumb.angleFromIndex, 72, 22, 1.4],
    [(f) => f.thumb.tipAcross, -0.78, 0.25, 1.2],
  ],
  M: [
    [(f) => f.index.curl, 0.70, 0.12, 1.6],
    [(f) => f.middle.curl, 0.72, 0.12, 1.6],
    [(f) => f.ring.curl, 0.74, 0.12, 1.8],
    [(f) => f.pinky.curl, 0.98, 0.12, 1.6],
    [(f) => f.index.mcpBend, 74, 12, 1.3],
    [(f) => f.thumb.tipAcross, 0.56, 0.22, 1.2],
  ],
  N: [
    [(f) => f.index.curl, 0.70, 0.12, 1.6],
    [(f) => f.middle.curl, 0.72, 0.12, 1.8],
    [(f) => f.ring.curl, 0.98, 0.12, 1.8],
    [(f) => f.pinky.curl, 0.98, 0.12, 1.6],
    [(f) => f.index.mcpBend, 72, 12, 1.3],
    [(f) => f.thumb.tipAcross, 0.60, 0.22, 1.2],
  ],
  O: [
    [(f) => f.index.curl, 0.65, 0.12, 1.4],
    [(f) => f.middle.curl, 0.70, 0.12, 1.4],
    [(f) => f.ring.curl, 0.71, 0.12, 1.3],
    [(f) => f.pinky.curl, 0.68, 0.12, 1.3],
    [(f) => f.index.pipBend, 60, 8, 1.6],
    [(f) => f.thumb.toIndexTip, 0.17, 0.16, 1.9],
    [(f) => f.world.rollSign, 0.01, 0.10, 1.8],
    [(f) => f.world.sidePoint, 0.18, 0.10, 1.6],
  ],
  P: [
    [(f) => f.index.curl, 0.04, 0.12, 1.5],
    [(f) => f.middle.curl, 0.24, 0.12, 1.5],
    [(f) => f.middle.pipBend, 5, 10, 1.4],
    [(f) => f.ring.curl, 0.96, 0.14, 1.5],
    [(f) => f.pinky.curl, 0.96, 0.14, 1.5],
    [(f) => f.world.upZ, -0.15, 0.24, 2.2],
    [(f) => f.world.idxZ, -0.58, 0.25, 2.0],
  ],
  Q: [
    [(f) => f.index.curl, 0.06, 0.12, 1.5],
    [(f) => f.middle.curl, 0.96, 0.14, 1.5],
    [(f) => f.ring.curl, 0.96, 0.14, 1.4],
    [(f) => f.pinky.curl, 0.96, 0.14, 1.4],
    [(f) => f.thumb.upAlign, 0.80, 0.20, 1.3],
    [(f) => f.world.upZ, -0.15, 0.24, 2.2],
    [(f) => f.world.idxZ, -0.60, 0.25, 2.0],
  ],
  R: [
    [(f) => f.index.curl, 0.09, 0.12, 1.5],
    [(f) => f.middle.curl, 0.16, 0.10, 1.5],
    [(f) => f.ring.curl, 0.96, 0.14, 1.5],
    [(f) => f.pinky.curl, 0.96, 0.14, 1.5],
    [(f) => f.spread.indexCrossMiddle, -0.19, 0.18, 2.4],
    [(f) => f.spread.indexMiddleGap, 0.57, 0.18, 1.3],
    [(f) => f.middle.mcpBend, 25, 10, 1.4],
  ],
  S: [
    [(f) => f.index.curl, 0.98, 0.10, 1.4],
    [(f) => f.middle.curl, 0.98, 0.10, 1.4],
    [(f) => f.ring.curl, 0.98, 0.10, 1.3],
    [(f) => f.pinky.curl, 0.98, 0.10, 1.3],
    [(f) => f.index.mcpBend, 86, 12, 1.6],
    [(f) => f.thumb.tipAcross, 0.50, 0.22, 1.8],
    [(f) => f.thumb.upAlign, 0.05, 0.22, 1.4],
  ],
  T: [
    [(f) => f.index.curl, 0.69, 0.12, 1.6],
    [(f) => f.middle.curl, 0.98, 0.12, 1.7],
    [(f) => f.ring.curl, 0.98, 0.12, 1.6],
    [(f) => f.pinky.curl, 0.98, 0.12, 1.5],
    [(f) => f.thumb.upAlign, 0.85, 0.18, 1.6],
    [(f) => f.thumb.tipAcross, 0.14, 0.20, 1.4],
  ],
  U: [
    [(f) => f.index.curl, 0.05, 0.12, 1.6],
    [(f) => f.middle.curl, 0.04, 0.12, 1.6],
    [(f) => f.ring.curl, 0.96, 0.14, 1.5],
    [(f) => f.pinky.curl, 0.96, 0.14, 1.5],
    [(f) => f.spread.indexMiddleGap, 0.23, 0.10, 2.0],
    [(f) => f.spread.indexCrossMiddle, 0.22, 0.10, 1.5],
    [(f) => f.world.upZ, 0.98, 0.20, 1.8],
  ],
  V: [
    [(f) => f.index.curl, 0.08, 0.12, 1.5],
    [(f) => f.middle.curl, 0.08, 0.12, 1.5],
    [(f) => f.middle.tipForward, 0.03, 0.14, 1.8],
    [(f) => f.ring.curl, 0.96, 0.14, 1.5],
    [(f) => f.pinky.curl, 0.96, 0.14, 1.5],
    [(f) => f.spread.indexMiddleGap, 0.95, 0.18, 1.8],
    [(f) => f.spread.indexCrossMiddle, 0.95, 0.20, 1.8],
    [(f) => f.thumb.tipAcross, 0.60, 0.14, 1.6],
    [(f) => f.world.wristTiltDeg, 6, 8, 1.8],
    [(f) => f.world.rollSign, 0.08, 0.10, 1.6],
  ],
  W: [
    [(f) => f.index.curl, 0.04, 0.12, 1.5],
    [(f) => f.middle.curl, 0.04, 0.12, 1.5],
    [(f) => f.ring.curl, 0.08, 0.12, 1.6],
    [(f) => f.pinky.curl, 0.98, 0.08, 1.9],
    [(f) => f.pinky.pipBend, 96, 8, 1.8],
    [(f) => f.thumb.toPinkyTip, 0.28, 0.10, 1.4],
    [(f) => f.world.rollSign, 0.08, 0.10, 1.7],
    [(f) => f.world.sidePoint, 0.10, 0.10, 1.5],
  ],
  X: [
    [(f) => f.index.curl, 0.78, 0.10, 1.8],
    [(f) => f.index.mcpBend, 36, 12, 1.7],
    [(f) => f.index.pipBend, 90, 12, 1.6],
    [(f) => f.middle.curl, 0.98, 0.12, 1.5],
    [(f) => f.ring.curl, 0.98, 0.12, 1.5],
    [(f) => f.pinky.curl, 0.98, 0.12, 1.5],
  ],
  Y: [
    [(f) => f.index.curl, 0.96, 0.14, 1.6],
    [(f) => f.middle.curl, 0.96, 0.14, 1.6],
    [(f) => f.ring.curl, 0.96, 0.14, 1.6],
    [(f) => f.pinky.curl, 0.10, 0.14, 1.8],
    [(f) => f.thumb.straight, 0.95, 0.10, 1.2],
    [(f) => f.thumb.radialOut, 0.72, 0.18, 1.7],
    [(f) => f.spread.pinkyThumbSpan, 1.90, 0.40, 1.2],
  ],
  Z: [
    [(f) => f.index.curl, 0.04, 0.12, 1.6],
    [(f) => f.middle.curl, 0.96, 0.14, 1.5],
    [(f) => f.ring.curl, 0.96, 0.14, 1.5],
    [(f) => f.pinky.curl, 0.96, 0.14, 1.5],
    [(f) => f.thumb.tipAcross, 0.56, 0.22, 1.4],
    [(f) => f.world.wristTiltDeg, 32, 12, 1.6],
    [(f) => f.motion.hasPath, 1, 0.22, 2.2],
  ],
  '0': [
    [(f) => f.index.curl, 0.60, 0.12, 1.4],
    [(f) => f.middle.curl, 0.67, 0.12, 1.4],
    [(f) => f.ring.curl, 0.67, 0.12, 1.3],
    [(f) => f.pinky.curl, 0.65, 0.12, 1.3],
    [(f) => f.index.pipBend, 48, 8, 1.6],
    [(f) => f.thumb.toIndexTip, 0.16, 0.16, 1.9],
    [(f) => f.world.rollSign, 0.25, 0.10, 1.8],
    [(f) => f.world.sidePoint, 0.01, 0.10, 1.6],
  ],
  '1': [
    [(f) => f.index.curl, 0.04, 0.12, 1.7],
    [(f) => f.middle.curl, 0.96, 0.14, 1.6],
    [(f) => f.ring.curl, 0.96, 0.14, 1.5],
    [(f) => f.pinky.curl, 0.96, 0.14, 1.5],
    [(f) => f.thumb.tipAcross, 0.56, 0.22, 1.7],
    [(f) => f.thumb.toMiddleTip, 0.52, 0.20, 1.4],
    [(f) => f.world.upZ, 0.98, 0.18, 1.6],
    [(f) => f.world.wristTiltDeg, 6, 10, 1.5],
    [(f) => f.motion.hasPath, 0, 0.22, 1.8],
  ],
  '2': [
    [(f) => f.index.curl, 0.07, 0.12, 1.5],
    [(f) => f.middle.curl, 0.10, 0.12, 1.5],
    [(f) => f.middle.tipForward, 0.03, 0.14, 1.8],
    [(f) => f.ring.curl, 0.96, 0.14, 1.5],
    [(f) => f.pinky.curl, 0.96, 0.14, 1.5],
    [(f) => f.spread.indexMiddleGap, 0.83, 0.18, 1.7],
    [(f) => f.spread.indexCrossMiddle, 0.83, 0.20, 1.8],
    [(f) => f.thumb.tipAcross, 0.41, 0.14, 1.6],
    [(f) => f.world.wristTiltDeg, 23, 8, 1.8],
    [(f) => f.world.rollSign, -0.20, 0.10, 1.7],
  ],
  '3': [
    [(f) => f.index.curl, 0.04, 0.12, 1.6],
    [(f) => f.middle.curl, 0.08, 0.12, 1.6],
    [(f) => f.ring.curl, 0.96, 0.14, 1.5],
    [(f) => f.pinky.curl, 0.96, 0.14, 1.5],
    [(f) => f.thumb.radialOut, 0.62, 0.20, 2.0],
    [(f) => f.thumb.tipAcross, -0.65, 0.22, 1.6],
    [(f) => f.spread.indexMiddleGap, 0.58, 0.18, 1.4],
  ],
  '4': [
    [(f) => f.index.curl, 0.06, 0.12, 1.4],
    [(f) => f.middle.curl, 0.04, 0.12, 1.4],
    [(f) => f.ring.curl, 0.08, 0.12, 1.4],
    [(f) => f.pinky.curl, 0.14, 0.12, 1.4],
    [(f) => f.spread.indexMiddleGap, 0.46, 0.10, 1.6],
    [(f) => f.spread.ringPinkyGap, 0.50, 0.10, 1.6],
    [(f) => f.thumb.tipAcross, 0.36, 0.22, 1.6],
    [(f) => f.thumb.radialOut, -0.82, 0.24, 1.7],
  ],
  '5': [
    [(f) => f.index.curl, 0.05, 0.12, 1.4],
    [(f) => f.middle.curl, 0.04, 0.12, 1.4],
    [(f) => f.ring.curl, 0.06, 0.12, 1.4],
    [(f) => f.pinky.curl, 0.12, 0.12, 1.4],
    [(f) => f.thumb.radialOut, 0.62, 0.22, 2.0],
    [(f) => f.thumb.tipAcross, -0.62, 0.22, 1.6],
    [(f) => f.spread.indexMiddleGap, 0.44, 0.16, 1.3],
  ],
  '6': [
    [(f) => f.index.curl, 0.04, 0.12, 1.5],
    [(f) => f.middle.curl, 0.04, 0.12, 1.5],
    [(f) => f.ring.curl, 0.09, 0.12, 1.5],
    [(f) => f.pinky.curl, 0.84, 0.08, 1.9],
    [(f) => f.pinky.pipBend, 82, 8, 1.8],
    [(f) => f.thumb.toPinkyTip, 0.17, 0.10, 1.8],
    [(f) => f.world.rollSign, 0.32, 0.10, 1.7],
    [(f) => f.world.sidePoint, -0.05, 0.10, 1.5],
  ],
  '7': [
    [(f) => f.index.curl, 0.04, 0.12, 1.5],
    [(f) => f.middle.curl, 0.04, 0.12, 1.5],
    [(f) => f.ring.curl, 0.76, 0.14, 1.8],
    [(f) => f.pinky.curl, 0.12, 0.12, 1.6],
    [(f) => f.thumb.toRingTip, 0.18, 0.16, 2.0],
  ],
  '8': [
    [(f) => f.index.curl, 0.05, 0.12, 1.5],
    [(f) => f.middle.curl, 0.75, 0.14, 1.8],
    [(f) => f.ring.curl, 0.08, 0.12, 1.6],
    [(f) => f.pinky.curl, 0.13, 0.12, 1.6],
    [(f) => f.thumb.toMiddleTip, 0.20, 0.16, 2.0],
  ],
  '9': [
    [(f) => f.index.curl, 0.68, 0.14, 1.5],
    [(f) => f.middle.curl, 0.04, 0.12, 1.5],
    [(f) => f.ring.curl, 0.04, 0.12, 1.5],
    [(f) => f.pinky.curl, 0.06, 0.12, 1.5],
    [(f) => f.thumb.toIndexTip, 0.17, 0.16, 1.8],
    [(f) => f.spread.middleRingGap, 0.24, 0.08, 1.8],
    [(f) => f.spread.ringPinkyGap, 0.34, 0.08, 1.8],
    [(f) => f.world.wristTiltDeg, 11, 6, 1.5],
    [(f) => f.world.rollSign, 0.32, 0.10, 1.6],
  ],
};

function scoreTemplate(features, rules) {
  let weightedSqErr = 0;
  let totalWeight = 0;
  for (const [getter, target, sigma, weight] of rules) {
    const val = getter(features);
    const z = (val - target) / sigma;
    weightedSqErr += weight * z * z;
    totalWeight += weight;
  }
  const mse = weightedSqErr / Math.max(totalWeight, 1e-6);
  const fit = Math.exp(-0.5 * mse);
  return { mse, fit };
}

export function classifyLandmarks(landmarks, options = {}) {
  let features;
  try {
    features = extractHandFeatures(landmarks, options);
  } catch (err) {
    if (err?.degenerate) {
      const zeroMap = Object.fromEntries(Object.keys(TEMPLATES).map((k) => [k, 0]));
      return {
        predicted: null,
        confidence: 0,
        fit: 0,
        runnerUp: null,
        runnerUpConfidence: 0,
        scores: zeroMap,
        fits: { ...zeroMap },
        features: null,
        degenerate: true,
        reason: err.message,
      };
    }
    throw err;
  }
  const raw = {};
  const fits = {};

  for (const [letter, rules] of Object.entries(TEMPLATES)) {
    const { mse, fit } = scoreTemplate(features, rules);
    raw[letter] = mse;
    fits[letter] = fit;
  }

  const temp = 0.55;
  const maxLog = Math.max(...Object.values(raw).map((mse) => -mse / temp));
  let denom = 0;
  const exps = {};
  for (const [letter, mse] of Object.entries(raw)) {
    const e = Math.exp(-mse / temp - maxLog);
    exps[letter] = e;
    denom += e;
  }

  const scores = {};
  for (const letter of Object.keys(TEMPLATES)) {
    const posterior = exps[letter] / denom;
    const fit = fits[letter];
    scores[letter] = Number((posterior * Math.pow(fit, 0.35)).toFixed(4));
  }

  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const [predicted, confidence] = ranked[0];
  const [runnerUp, runnerUpConfidence] = ranked[1] ?? [null, 0];

  return {
    predicted,
    confidence,
    fit: Number(fits[predicted].toFixed(4)),
    runnerUp,
    runnerUpConfidence,
    scores,
    fits: Object.fromEntries(Object.entries(fits).map(([k, v]) => [k, Number(v.toFixed(4))])),
    features,
  };
}
