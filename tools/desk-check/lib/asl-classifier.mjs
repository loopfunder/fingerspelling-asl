// Licence-free, deterministic 21-landmark geometric ASL fingerspelling classifier.
// Grounded in published ASL manual alphabet handshape geometry (finger extension,
// joint flexion, finger adduction/spread, thumb radial abduction vs opposition, and aperture).
//
// Operates identically on:
//   1. Deterministic 3D Forward Kinematics landmarks (tools/desk-check/lib/hand-fk.mjs)
//   2. MediaPipe HandLandmarker 3D hand_world_landmarks from rendered pixels (Rung 3 read-back)
//
// All features are rigid-transform and uniform-scale invariant via an anatomical palm frame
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

function fingerFeatures(lm, mcpIdx, pipIdx, dipIdx, tipIdx, palmUp, palmScale) {
  const mcp = lm[mcpIdx];
  const pip = lm[pipIdx];
  const dip = lm[dipIdx];
  const tip = lm[tipIdx];

  const v1 = sub(pip, mcp);
  const v2 = sub(dip, pip);
  const v3 = sub(tip, dip);
  const totalLen = norm(v1) + norm(v2) + norm(v3);
  const chord = dist(mcp, tip);

  const straightness = totalLen > 1e-6 ? chord / totalLen : 0; // ~1.0 straight, ~0.72 C-curve, ~0.38 curled
  const mcpBend = angleDeg(palmUp, v1); // 0° straight up, ~45° C-curve, ~90° fist
  const pipBend = angleDeg(v1, v2);     // 0° straight, ~45° C-curve, ~98° fist
  const dipBend = angleDeg(v2, v3);     // 0° straight, ~35° C-curve, ~68° fist
  const totalBend = mcpBend + pipBend + dipBend; // ~5° straight, ~125° C-curve, ~255° tight fist

  // Normalized curl score in [0, 1]: 0 = fully straight, ~0.5 = C-curve, 1.0 = tightly curled into palm
  const curl = Math.max(0, Math.min(1, totalBend / 245));
  const tipHeight = dot(sub(tip, mcp), palmUp) / palmScale; // ~0.9 straight up, ~0.2..0.4 curved, <0.1 curled

  return {
    straightness,
    mcpBend,
    pipBend,
    dipBend,
    totalBend,
    curl,
    tipHeight,
  };
}

export function extractHandFeatures(landmarks) {
  if (!Array.isArray(landmarks) || landmarks.length !== 21) {
    throw new Error(`Expected 21 hand landmarks, got ${landmarks?.length ?? 'invalid'}`);
  }
  const lm = landmarks.map((p) => (Array.isArray(p) ? [Number(p[0]), Number(p[1]), Number(p[2] ?? 0)] : [Number(p.x), Number(p.y), Number(p.z ?? 0)]));

  const wrist = lm[0];
  const indexMcp = lm[5];
  const middleMcp = lm[9];
  const pinkyMcp = lm[17];

  const palmScale = Math.max(dist(wrist, middleMcp), 1e-4);
  const palmUp = normalize(sub(middleMcp, wrist));
  const radialRaw = sub(indexMcp, pinkyMcp); // pinky -> index points radially toward thumb
  let palmNormal = normalize(cross(palmUp, radialRaw));
  if (norm(palmNormal) < 1e-6) {
    palmNormal = [0, -1, 0];
  }
  const palmRadial = normalize(cross(palmNormal, palmUp));
  const palmCenter = scale(add(add(wrist, indexMcp), add(middleMcp, pinkyMcp)), 0.25);

  const index = fingerFeatures(lm, 5, 6, 7, 8, palmUp, palmScale);
  const middle = fingerFeatures(lm, 9, 10, 11, 12, palmUp, palmScale);
  const ring = fingerFeatures(lm, 13, 14, 15, 16, palmUp, palmScale);
  const pinky = fingerFeatures(lm, 17, 18, 19, 20, palmUp, palmScale);

  // Thumb geometry (1: CMC, 2: MCP, 3: IP, 4: TIP)
  const tCmc = lm[1], tMcp = lm[2], tIp = lm[3], tTip = lm[4];
  const tv1 = sub(tMcp, tCmc);
  const tv2 = sub(tIp, tMcp);
  const tv3 = sub(tTip, tIp);
  const tTotalLen = norm(tv1) + norm(tv2) + norm(tv3);
  const thumbStraight = tTotalLen > 1e-6 ? dist(tCmc, tTip) / tTotalLen : 0;
  const thumbDir = normalize(sub(tTip, tCmc));

  // Projections of thumb direction in palm frame
  const thumbRadialOut = dot(thumbDir, palmRadial);  // +1 = sticking straight out radially (L, Y); <0 = tucked across palm (B, S)
  const thumbUpAlign = dot(thumbDir, palmUp);        // +1 = pointing straight up alongside index (A); ~0 = sticking sideways (L)
  const thumbForward = dot(thumbDir, palmNormal);    // +1 = pointing out front of palm (C)

  // Key tip-to-landmark distances normalized by palmScale
  const thumbTipAcross = dot(sub(tTip, indexMcp), scale(palmRadial, -1)) / palmScale; // >0.15 = crossed in front of palm (B, S); < -0.25 = out radially (L, Y)
  const thumbToIndexTip = dist(tTip, lm[8]) / palmScale;
  const thumbToMiddleTip = dist(tTip, lm[12]) / palmScale;
  const thumbToIndexPip = dist(tTip, lm[6]) / palmScale;
  const thumbToPalmCenter = dist(tTip, palmCenter) / palmScale;
  const indexMiddleGap = dist(lm[8], lm[12]) / palmScale;
  const pinkyThumbSpan = dist(tTip, lm[20]) / palmScale;
  const thumbAngleFromIndex = angleDeg(sub(tTip, tCmc), sub(lm[8], lm[5]));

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
      toIndexPip: thumbToIndexPip,
      toPalmCenter: thumbToPalmCenter,
      angleFromIndex: thumbAngleFromIndex,
    },
    spread: {
      indexMiddleGap,
      pinkyThumbSpan,
    },
  };
}

// Each letter template specifies target values [mean, sigma, weight] over anatomical features.
// Templates cover our 5 sample letters (A, B, C, L, Y) plus key ASL confuser letters
// (S, E, O, D, I, V, W, F, U, 5) so near-confuser poses cannot masquerade as the target letter!
const TEMPLATES = {
  A: [
    [(f) => f.index.curl, 0.96, 0.14, 1.4],
    [(f) => f.middle.curl, 0.96, 0.14, 1.4],
    [(f) => f.ring.curl, 0.96, 0.14, 1.3],
    [(f) => f.pinky.curl, 0.95, 0.14, 1.4],
    [(f) => f.thumb.straight, 0.95, 0.12, 1.0],
    [(f) => f.thumb.upAlign, 0.86, 0.18, 1.5],     // Thumb stands upright along radial side of index
    [(f) => f.thumb.tipAcross, -0.22, 0.22, 1.5],  // Thumb stays beside index (NOT crossed over fingers like S!)
    [(f) => f.thumb.radialOut, 0.28, 0.24, 1.0],   // Not sticking wide out like L/Y
  ],
  S: [
    [(f) => f.index.curl, 0.98, 0.14, 1.3],
    [(f) => f.middle.curl, 0.98, 0.14, 1.3],
    [(f) => f.ring.curl, 0.98, 0.14, 1.2],
    [(f) => f.pinky.curl, 0.96, 0.14, 1.2],
    [(f) => f.thumb.tipAcross, 0.35, 0.22, 1.8],   // Thumb wraps across the front of the curled fingers
    [(f) => f.thumb.upAlign, 0.25, 0.25, 1.2],
  ],
  B: [
    [(f) => f.index.curl, 0.04, 0.12, 1.5],
    [(f) => f.middle.curl, 0.04, 0.12, 1.5],
    [(f) => f.ring.curl, 0.04, 0.12, 1.5],
    [(f) => f.pinky.curl, 0.05, 0.12, 1.5],
    [(f) => f.spread.indexMiddleGap, 0.24, 0.16, 1.0], // Fingers held cleanly together
    [(f) => f.thumb.tipAcross, 0.22, 0.24, 1.6],       // Thumb folded cleanly across palm
    [(f) => f.thumb.radialOut, -0.35, 0.30, 1.3],
  ],
  C: [
    [(f) => f.index.curl, 0.50, 0.14, 1.5],
    [(f) => f.middle.curl, 0.50, 0.14, 1.5],
    [(f) => f.ring.curl, 0.51, 0.14, 1.4],
    [(f) => f.pinky.curl, 0.50, 0.14, 1.4],
    [(f) => f.index.straightness, 0.74, 0.14, 1.2],
    [(f) => f.thumb.forward, 0.50, 0.28, 1.2],
    [(f) => f.thumb.toIndexTip, 0.72, 0.26, 1.5],      // Distinct open C aperture (wider than O)
    [(f) => f.thumb.straight, 0.85, 0.16, 0.8],
  ],
  O: [
    [(f) => f.index.curl, 0.68, 0.14, 1.3],
    [(f) => f.middle.curl, 0.68, 0.14, 1.3],
    [(f) => f.ring.curl, 0.68, 0.14, 1.2],
    [(f) => f.pinky.curl, 0.68, 0.14, 1.2],
    [(f) => f.thumb.toIndexTip, 0.18, 0.18, 2.0],      // Thumb & fingertips meet to close the O
  ],
  L: [
    [(f) => f.index.curl, 0.04, 0.12, 1.7],
    [(f) => f.middle.curl, 0.96, 0.14, 1.5],
    [(f) => f.ring.curl, 0.96, 0.14, 1.5],
    [(f) => f.pinky.curl, 0.95, 0.14, 1.6],
    [(f) => f.thumb.straight, 0.96, 0.10, 1.2],
    [(f) => f.thumb.radialOut, 0.88, 0.18, 1.7],       // Thumb extended strongly outward radially
    [(f) => f.thumb.angleFromIndex, 78, 22, 1.4],      // ~70-90 deg L angle between thumb & index
    [(f) => f.thumb.tipAcross, -0.75, 0.25, 1.2],
  ],
  D: [
    [(f) => f.index.curl, 0.04, 0.12, 1.5],
    [(f) => f.middle.curl, 0.72, 0.16, 1.3],
    [(f) => f.ring.curl, 0.78, 0.16, 1.2],
    [(f) => f.pinky.curl, 0.82, 0.16, 1.2],
    [(f) => f.thumb.toMiddleTip, 0.22, 0.20, 1.8],     // Thumb touches middle tip (closed loop)
    [(f) => f.thumb.radialOut, 0.05, 0.25, 1.2],
  ],
  Y: [
    [(f) => f.index.curl, 0.96, 0.14, 1.6],
    [(f) => f.middle.curl, 0.96, 0.14, 1.6],
    [(f) => f.ring.curl, 0.96, 0.14, 1.6],
    [(f) => f.pinky.curl, 0.06, 0.14, 1.8],            // Pinky cleanly extended
    [(f) => f.thumb.straight, 0.95, 0.10, 1.2],
    [(f) => f.thumb.radialOut, 0.86, 0.18, 1.7],       // Thumb strongly extended radially
    [(f) => f.spread.pinkyThumbSpan, 1.85, 0.40, 1.2], // Wide thumb-to-pinky span
  ],
  I: [
    [(f) => f.index.curl, 0.96, 0.14, 1.4],
    [(f) => f.middle.curl, 0.96, 0.14, 1.4],
    [(f) => f.ring.curl, 0.96, 0.14, 1.4],
    [(f) => f.pinky.curl, 0.06, 0.14, 1.6],
    [(f) => f.thumb.tipAcross, 0.28, 0.24, 1.7],       // Thumb folded across palm (distinguishes I from Y!)
    [(f) => f.thumb.radialOut, -0.10, 0.25, 1.4],
  ],
  V: [
    [(f) => f.index.curl, 0.05, 0.12, 1.5],
    [(f) => f.middle.curl, 0.05, 0.12, 1.5],
    [(f) => f.ring.curl, 0.95, 0.14, 1.5],
    [(f) => f.pinky.curl, 0.95, 0.14, 1.5],
    [(f) => f.spread.indexMiddleGap, 0.58, 0.20, 1.4],
  ],
  W: [
    [(f) => f.index.curl, 0.05, 0.12, 1.5],
    [(f) => f.middle.curl, 0.05, 0.12, 1.5],
    [(f) => f.ring.curl, 0.05, 0.12, 1.5],
    [(f) => f.pinky.curl, 0.95, 0.14, 1.6],
  ],
  F: [
    [(f) => f.index.curl, 0.65, 0.16, 1.4],
    [(f) => f.middle.curl, 0.06, 0.14, 1.5],
    [(f) => f.ring.curl, 0.06, 0.14, 1.5],
    [(f) => f.pinky.curl, 0.08, 0.14, 1.5],
    [(f) => f.thumb.toIndexTip, 0.20, 0.20, 1.8],
  ],
  '5': [
    [(f) => f.index.curl, 0.05, 0.12, 1.3],
    [(f) => f.middle.curl, 0.05, 0.12, 1.3],
    [(f) => f.ring.curl, 0.05, 0.12, 1.3],
    [(f) => f.pinky.curl, 0.06, 0.12, 1.3],
    [(f) => f.thumb.radialOut, 0.78, 0.22, 1.6],
    [(f) => f.spread.indexMiddleGap, 0.48, 0.18, 1.2],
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
  // Absolute geometric fit in (0, 1]: 1.0 = exact match, ~0.85 within 0.5 sigma, <0.25 if >1.7 sigma off
  const fit = Math.exp(-0.5 * mse);
  return { mse, fit };
}

export function classifyLandmarks(landmarks) {
  const features = extractHandFeatures(landmarks);
  const raw = {};
  const fits = {};

  for (const [letter, rules] of Object.entries(TEMPLATES)) {
    const { mse, fit } = scoreTemplate(features, rules);
    raw[letter] = mse;
    fits[letter] = fit;
  }

  // Softmax posterior over templates (temperature calibrated to separate near-confusers cleanly)
  const temp = 0.65;
  const maxLog = Math.max(...Object.values(raw).map((mse) => -mse / temp));
  let denom = 0;
  const exps = {};
  for (const [letter, mse] of Object.entries(raw)) {
    const e = Math.exp(-mse / temp - maxLog);
    exps[letter] = e;
    denom += e;
  }

  // Combined confidence = posterior * geometric_fit^0.35 so an out-of-distribution garbage pose
  // cannot get high confidence just by being the least-bad template!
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
