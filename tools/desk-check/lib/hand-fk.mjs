// Deterministic 21-landmark Forward Kinematics and capsule finger-segment
// interpenetration checker matching tools/rig/rig-spec.json and Blender's XYZ Euler order.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_RIG_SPEC_PATH = join(__dirname, '..', '..', 'rig', 'rig-spec.json');

export function loadRigSpec(path = DEFAULT_RIG_SPEC_PATH) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export const LANDMARK_NAMES = Object.freeze([
  'WRIST',
  'THUMB_CMC',
  'THUMB_MCP',
  'THUMB_IP',
  'THUMB_TIP',
  'INDEX_FINGER_MCP',
  'INDEX_FINGER_PIP',
  'INDEX_FINGER_DIP',
  'INDEX_FINGER_TIP',
  'MIDDLE_FINGER_MCP',
  'MIDDLE_FINGER_PIP',
  'MIDDLE_FINGER_DIP',
  'MIDDLE_FINGER_TIP',
  'RING_FINGER_MCP',
  'RING_FINGER_PIP',
  'RING_FINGER_DIP',
  'RING_FINGER_TIP',
  'PINKY_MCP',
  'PINKY_PIP',
  'PINKY_DIP',
  'PINKY_TIP',
]);

const DEG2RAD = Math.PI / 180;

// 4x4 row-major transform helpers
function mat4Identity() {
  return [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ];
}

function mat4Mul(a, b) {
  const out = new Array(16).fill(0);
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      out[r * 4 + c] =
        a[r * 4 + 0] * b[0 * 4 + c] +
        a[r * 4 + 1] * b[1 * 4 + c] +
        a[r * 4 + 2] * b[2 * 4 + c] +
        a[r * 4 + 3] * b[3 * 4 + c];
    }
  }
  return out;
}

// Blender Euler('XYZ') corresponds to R = Rz * Ry * Rx applied to column vectors
function mat4FromPosEulerXYZ(pos, rxRad, ryRad, rzRad) {
  const cx = Math.cos(rxRad), sx = Math.sin(rxRad);
  const cy = Math.cos(ryRad), sy = Math.sin(ryRad);
  const cz = Math.cos(rzRad), sz = Math.sin(rzRad);

  const r00 = cz * cy;
  const r01 = cz * sy * sx - sz * cx;
  const r02 = cz * sy * cx + sz * sx;

  const r10 = sz * cy;
  const r11 = sz * sy * sx + cz * cx;
  const r12 = sz * sy * cx - cz * sx;

  const r20 = -sy;
  const r21 = cy * sx;
  const r22 = cy * cx;

  return [
    r00, r01, r02, pos[0],
    r10, r11, r12, pos[1],
    r20, r21, r22, pos[2],
    0, 0, 0, 1,
  ];
}

function mat4TransformPoint(m, p) {
  return [
    m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3],
    m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7],
    m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11],
  ];
}

export function computeHandFK(framePose, rigSpec = loadRigSpec()) {
  const forearmDeg = framePose.forearm ?? [0, 0, 0];
  const wristDeg = framePose.wrist ?? [0, 0, 0];

  const mForearm = mat4FromPosEulerXYZ(
    rigSpec.forearm_joint_world,
    forearmDeg[0] * DEG2RAD,
    forearmDeg[1] * DEG2RAD,
    forearmDeg[2] * DEG2RAD,
  );
  const mWristLocal = mat4FromPosEulerXYZ(
    rigSpec.wrist_offset_from_forearm,
    wristDeg[0] * DEG2RAD,
    wristDeg[1] * DEG2RAD,
    wristDeg[2] * DEG2RAD,
  );
  const mWristWorld = mat4Mul(mForearm, mWristLocal);

  // Compute in wrist-local space first (canonical frame), then map to world space
  const localLandmarks = new Array(21);
  localLandmarks[0] = [0, 0, 0]; // WRIST

  const capsulesLocal = [];

  // Palm reference capsule (for detecting fingertips diving deep through the palm)
  if (rigSpec.palm?.collision_capsule) {
    capsulesLocal.push({
      id: 'palm',
      finger: 'palm',
      segIndex: 0,
      a: [...rigSpec.palm.collision_capsule.a],
      b: [...rigSpec.palm.collision_capsule.b],
      radius: rigSpec.palm.collision_capsule.radius,
    });
  }

  // Thumb: indices 1 (CMC), 2 (MCP), 3 (IP), 4 (TIP)
  {
    const tSpec = rigSpec.thumb;
    const tPose = framePose.thumb;
    const coupling = tSpec.cmc_coupling;

    const mBase = mat4FromPosEulerXYZ(
      tSpec.base_pos,
      tSpec.base_rot_deg[0] * DEG2RAD,
      tSpec.base_rot_deg[1] * DEG2RAD,
      tSpec.base_rot_deg[2] * DEG2RAD,
    );
    const cmcRx = (tPose.cmc_oppose * coupling.oppose_to_rx) * DEG2RAD;
    const cmcRy = (tPose.cmc_abduct * coupling.abduct_to_ry + tPose.cmc_oppose * coupling.oppose_to_ry) * DEG2RAD;
    const cmcRz = (tPose.cmc_oppose * coupling.oppose_to_rz) * DEG2RAD;
    const mCmc = mat4Mul(mBase, mat4FromPosEulerXYZ([0, 0, 0], cmcRx, cmcRy, cmcRz));

    const [l1, l2, l3] = tSpec.lengths;
    const mMcp = mat4Mul(mCmc, mat4FromPosEulerXYZ([0, 0, l1], tPose.mcp * DEG2RAD, 0, 0));
    const mIp = mat4Mul(mMcp, mat4FromPosEulerXYZ([0, 0, l2], tPose.ip * DEG2RAD, 0, 0));

    const pCmc = mat4TransformPoint(mCmc, [0, 0, 0]);
    const pMcp = mat4TransformPoint(mMcp, [0, 0, 0]);
    const pIp = mat4TransformPoint(mIp, [0, 0, 0]);
    const pTip = mat4TransformPoint(mIp, [0, 0, l3]);

    localLandmarks[1] = pCmc;
    localLandmarks[2] = pMcp;
    localLandmarks[3] = pIp;
    localLandmarks[4] = pTip;

    const [r1, r2, r3] = tSpec.capsule_radii;
    capsulesLocal.push(
      { id: 'thumb_meta', finger: 'thumb', segIndex: 0, a: pCmc, b: pMcp, radius: r1 },
      { id: 'thumb_prox', finger: 'thumb', segIndex: 1, a: pMcp, b: pIp, radius: r2 },
      { id: 'thumb_dist', finger: 'thumb', segIndex: 2, a: pIp, b: pTip, radius: r3 },
    );
  }

  // Four fingers: index (5..8), middle (9..12), ring (13..16), pinky (17..20)
  const fingerOrder = [
    ['index', 5],
    ['middle', 9],
    ['ring', 13],
    ['pinky', 17],
  ];

  for (const [fname, baseIdx] of fingerOrder) {
    const fSpec = rigSpec.fingers[fname];
    const fPose = framePose[fname];
    const [l1, l2, l3] = fSpec.lengths;

    const mMcp = mat4FromPosEulerXYZ(
      fSpec.mcp_pos,
      fPose.mcp_flex * DEG2RAD,
      -fPose.mcp_splay * DEG2RAD,
      0,
    );
    const mPip = mat4Mul(mMcp, mat4FromPosEulerXYZ([0, 0, l1], fPose.pip * DEG2RAD, 0, 0));
    const mDip = mat4Mul(mPip, mat4FromPosEulerXYZ([0, 0, l2], fPose.dip * DEG2RAD, 0, 0));

    const pMcp = mat4TransformPoint(mMcp, [0, 0, 0]);
    const pPip = mat4TransformPoint(mPip, [0, 0, 0]);
    const pDip = mat4TransformPoint(mDip, [0, 0, 0]);
    const pTip = mat4TransformPoint(mDip, [0, 0, l3]);

    localLandmarks[baseIdx + 0] = pMcp;
    localLandmarks[baseIdx + 1] = pPip;
    localLandmarks[baseIdx + 2] = pDip;
    localLandmarks[baseIdx + 3] = pTip;

    const [r1, r2, r3] = fSpec.capsule_radii;
    capsulesLocal.push(
      { id: `${fname}_prox`, finger: fname, segIndex: 0, a: pMcp, b: pPip, radius: r1 },
      { id: `${fname}_mid`, finger: fname, segIndex: 1, a: pPip, b: pDip, radius: r2 },
      { id: `${fname}_dist`, finger: fname, segIndex: 2, a: pDip, b: pTip, radius: r3 },
    );
  }

  const worldLandmarks = localLandmarks.map((pt) => mat4TransformPoint(mWristWorld, pt));

  return {
    localLandmarks,
    worldLandmarks,
    capsulesLocal,
  };
}

// Exact minimum distance between two 3D line segments [p1, q1] and [p2, q2]
export function segmentSegmentDistance(p1, q1, p2, q2) {
  const d1 = [q1[0] - p1[0], q1[1] - p1[1], q1[2] - p1[2]];
  const d2 = [q2[0] - p2[0], q2[1] - p2[1], q2[2] - p2[2]];
  const r = [p1[0] - p2[0], p1[1] - p2[1], p1[2] - p2[2]];
  const a = d1[0] * d1[0] + d1[1] * d1[1] + d1[2] * d1[2];
  const e = d2[0] * d2[0] + d2[1] * d2[1] + d2[2] * d2[2];
  const f = d2[0] * r[0] + d2[1] * r[1] + d2[2] * r[2];
  const EPS = 1e-12;

  let s, t;
  if (a <= EPS && e <= EPS) {
    return Math.hypot(r[0], r[1], r[2]);
  }
  if (a <= EPS) {
    s = 0;
    t = Math.max(0, Math.min(1, f / e));
  } else {
    const c = d1[0] * r[0] + d1[1] * r[1] + d1[2] * r[2];
    if (e <= EPS) {
      t = 0;
      s = Math.max(0, Math.min(1, -c / a));
    } else {
      const b = d1[0] * d2[0] + d1[1] * d2[1] + d1[2] * d2[2];
      const denom = a * e - b * b;
      if (denom !== 0) {
        s = Math.max(0, Math.min(1, (b * f - c * e) / denom));
      } else {
        s = 0;
      }
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = Math.max(0, Math.min(1, -c / a));
      } else if (t > 1) {
        t = 1;
        s = Math.max(0, Math.min(1, (b - c) / a));
      }
    }
  }

  const c1 = [p1[0] + d1[0] * s, p1[1] + d1[1] * s, p1[2] + d1[2] * s];
  const c2 = [p2[0] + d2[0] * t, p2[1] + d2[1] * t, p2[2] + d2[2] * t];
  return Math.hypot(c1[0] - c2[0], c1[1] - c2[1], c1[2] - c2[2]);
}

function shouldCheckPair(c1, c2) {
  if (c1.finger === c2.finger) {
    // Skip identical or directly connected adjacent phalanges on the same finger
    return Math.abs(c1.segIndex - c2.segIndex) > 1;
  }
  // Skip metacarpal/proximal segments anchored into the palm against the palm itself
  if (c1.finger === 'palm' && c2.segIndex === 0) return false;
  if (c2.finger === 'palm' && c1.segIndex === 0) return false;
  return true;
}

export const JOINT_NAMES = Object.freeze([
  'Forearm_Joint',
  'Wrist_Joint',
  'Hand_R_thumb_CMC',
  'Hand_R_thumb_MCP',
  'Hand_R_thumb_IP',
  'Hand_R_index_MCP',
  'Hand_R_index_PIP',
  'Hand_R_index_DIP',
  'Hand_R_middle_MCP',
  'Hand_R_middle_PIP',
  'Hand_R_middle_DIP',
  'Hand_R_ring_MCP',
  'Hand_R_ring_PIP',
  'Hand_R_ring_DIP',
  'Hand_R_pinky_MCP',
  'Hand_R_pinky_PIP',
  'Hand_R_pinky_DIP',
]);

const FINGER_KEYS = ['index', 'middle', 'ring', 'pinky'];
const FINGER_DOFS = ['mcp_flex', 'mcp_splay', 'pip', 'dip'];
const THUMB_DOFS = ['cmc_oppose', 'cmc_abduct', 'mcp', 'ip'];

function cleanNum(v) {
  const n = Number(v.toFixed(6));
  return Object.is(n, -0) ? 0 : n;
}

// Convert Blender Z-up Euler('XYZ') rotation (in degrees) directly to a glTF Y-up
// unit quaternion [x, y, z, w]. Blender export_yup=True maps (x, y, z) -> (x, z, -y),
// so a Blender quaternion [qx, qy, qz, qw] maps to glTF [qx, qz, -qy, qw].
export function blenderEulerXYZToGltfQuat(rxDeg, ryDeg, rzDeg) {
  const hx = rxDeg * DEG2RAD * 0.5;
  const hy = ryDeg * DEG2RAD * 0.5;
  const hz = rzDeg * DEG2RAD * 0.5;
  const cx = Math.cos(hx), sx = Math.sin(hx);
  const cy = Math.cos(hy), sy = Math.sin(hy);
  const cz = Math.cos(hz), sz = Math.sin(hz);

  // Blender Euler XYZ = Rz * Ry * Rx => q = qz * qy * qx
  const qx = sx * cy * cz - cx * sy * sz;
  const qy = cx * sy * cz + sx * cy * sz;
  const qz = cx * cy * sz - sx * sy * cz;
  const qw = cx * cy * cz + sx * sy * sz;

  const gx = qx;
  const gy = qz;
  const gz = -qy;
  const gw = qw;
  const len = Math.hypot(gx, gy, gz, gw) || 1;
  const sign = gw < 0 ? -1 : 1;
  return [
    cleanNum((gx / len) * sign),
    cleanNum((gy / len) * sign),
    cleanNum((gz / len) * sign),
    cleanNum((gw / len) * sign),
  ];
}

export function interpolatePoseFrame(a, b, t) {
  const lerp = (x, y) => x + (y - x) * t;
  const out = {
    forearm: [0, 1, 2].map((i) => lerp(a.forearm[i], b.forearm[i])),
    wrist: [0, 1, 2].map((i) => lerp(a.wrist[i], b.wrist[i])),
    thumb: Object.fromEntries(THUMB_DOFS.map((k) => [k, lerp(a.thumb[k], b.thumb[k])])),
  };
  for (const fname of FINGER_KEYS) {
    out[fname] = Object.fromEntries(FINGER_DOFS.map((k) => [k, lerp(a[fname][k], b[fname][k])]));
  }
  return out;
}

export function getApexPoseFrame(poseDoc) {
  const apexFrame = Math.round((poseDoc.hold_range[0] + poseDoc.hold_range[1]) / 2);
  const kfs = [...poseDoc.keyframes].sort((a, b) => a.frame - b.frame);
  for (let i = 0; i < kfs.length - 1; i++) {
    const a = kfs[i];
    const b = kfs[i + 1];
    if (a.frame <= apexFrame && b.frame >= apexFrame) {
      const t = b.frame === a.frame ? 0 : (apexFrame - a.frame) / (b.frame - a.frame);
      return { apexFrame, pose: interpolatePoseFrame(a, b, t) };
    }
  }
  const fallback = kfs.find((kf) => kf.phase === 'hold' || kf.phase === 'motion') || kfs[0];
  return { apexFrame, pose: fallback };
}

export function poseFrameToGltfQuatMap(framePose, rigSpec = loadRigSpec()) {
  const forearm = framePose.forearm ?? [0, 0, 0];
  const wrist = framePose.wrist ?? [0, 0, 0];
  const coupling = rigSpec.thumb.cmc_coupling;
  const t = framePose.thumb;

  const map = {
    Forearm_Joint: blenderEulerXYZToGltfQuat(forearm[0], forearm[1], forearm[2]),
    Wrist_Joint: blenderEulerXYZToGltfQuat(wrist[0], wrist[1], wrist[2]),
    Hand_R_thumb_CMC: blenderEulerXYZToGltfQuat(
      t.cmc_oppose * coupling.oppose_to_rx,
      t.cmc_abduct * coupling.abduct_to_ry + t.cmc_oppose * coupling.oppose_to_ry,
      t.cmc_oppose * coupling.oppose_to_rz,
    ),
    Hand_R_thumb_MCP: blenderEulerXYZToGltfQuat(t.mcp, 0, 0),
    Hand_R_thumb_IP: blenderEulerXYZToGltfQuat(t.ip, 0, 0),
  };

  for (const fname of FINGER_KEYS) {
    const fd = framePose[fname];
    map[`Hand_R_${fname}_MCP`] = blenderEulerXYZToGltfQuat(fd.mcp_flex, -fd.mcp_splay, 0);
    map[`Hand_R_${fname}_PIP`] = blenderEulerXYZToGltfQuat(fd.pip, 0, 0);
    map[`Hand_R_${fname}_DIP`] = blenderEulerXYZToGltfQuat(fd.dip, 0, 0);
  }
  return map;
}

export function quaternionAngleDeg(qA, qB) {
  const dot = Math.abs(
    qA[0] * qB[0] + qA[1] * qB[1] + qA[2] * qB[2] + qA[3] * qB[3],
  );
  return (2 * Math.acos(Math.min(1, dot)) * 180) / Math.PI;
}

export function checkCapsuleInterpenetration(framePose, rigSpec = loadRigSpec()) {
  const fk = computeHandFK(framePose, rigSpec);
  const maxPenetration = rigSpec.animation_limits?.max_penetration_m ?? 0.0045;
  const collisions = [];
  let worstPenetration = 0;
  let worstPair = null;

  const caps = fk.capsulesLocal;
  for (let i = 0; i < caps.length; i++) {
    for (let j = i + 1; j < caps.length; j++) {
      const c1 = caps[i];
      const c2 = caps[j];
      if (!shouldCheckPair(c1, c2)) continue;
      // Trim segment endpoints by 12% so knuckle spheres touching adjacent joints don't false-positive
      const trim = (c) => {
        const dx = c.b[0] - c.a[0];
        const dy = c.b[1] - c.a[1];
        const dz = c.b[2] - c.a[2];
        const t0 = c.segIndex === 0 ? 0.18 : 0.12;
        const t1 = 0.88;
        return [
          [c.a[0] + dx * t0, c.a[1] + dy * t0, c.a[2] + dz * t0],
          [c.a[0] + dx * t1, c.a[1] + dy * t1, c.a[2] + dz * t1],
        ];
      };
      const [a1, b1] = c1.finger === 'palm' ? [c1.a, c1.b] : trim(c1);
      const [a2, b2] = c2.finger === 'palm' ? [c2.a, c2.b] : trim(c2);
      const dist = segmentSegmentDistance(a1, b1, a2, b2);
      const minClear = c1.radius + c2.radius;
      const penetration = minClear - dist;
      if (penetration > worstPenetration) {
        worstPenetration = penetration;
        worstPair = `${c1.id} <-> ${c2.id}`;
      }
      if (penetration > maxPenetration) {
        collisions.push({
          a: c1.id,
          b: c2.id,
          distance_m: Number(dist.toFixed(5)),
          min_clear_m: Number(minClear.toFixed(5)),
          penetration_m: Number(penetration.toFixed(5)),
        });
      }
    }
  }

  return {
    ok: collisions.length === 0,
    maxAllowed_m: maxPenetration,
    worstPenetration_m: Number(worstPenetration.toFixed(5)),
    worstPair,
    collisions,
    fk,
  };
}
