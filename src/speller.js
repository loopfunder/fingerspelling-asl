// Interactive Three.js ASL Fingerspelling Word Speller.
// Loads the shared sculpted alabaster right-hand rig (glTF 2.0) and smoothly SLERPs
// exact joint quaternions between all merged letters in poses/speller-bundle.json.
// Displays live per-letter maker credit, CC0 licence, and "machine-checked" vs "signer-reviewed"
// badge from reviews.json, plus Left-Handed Mirror toggle, dynamic motion paths, and double-letter bounce.

import { lightStage, softbox } from './backdrop.js';
import * as THREE from '../vendor/three.mjs';

// Vertical field of view of the speller camera, and how much room is left around the hand.
export const CAMERA_VFOV_DEG = 36;
export const FRAME_MARGIN = 1.18;
export const DEFAULT_TRANSITION_SEC = 0.36;
export const DEFAULT_HOLD_SEC = 0.74;
export const DEFAULT_TAIL_SEC = 0.55;

// Size of the WebGL drawing buffer for a canvas shown at cssW x cssH CSS pixels.
// Both sides use the same ratio, so the drawing always has the shape of its box.
export function drawingBufferSize(cssW, cssH, devicePixelRatio = 1, maxRatio = 2) {
  const pixelRatio = Math.min(Math.max(Number(devicePixelRatio) || 1, 1), maxRatio);
  return {
    width: Math.max(1, Math.round(Math.max(0, cssW) * pixelRatio)),
    height: Math.max(1, Math.round(Math.max(0, cssH) * pixelRatio)),
    pixelRatio,
  };
}

// Camera distance at which a sphere of the given radius fits inside both the vertical and the
// horizontal field of view (the horizontal one is narrower on portrait screens).
export function fitCameraDistance({ radius, vfovDeg = CAMERA_VFOV_DEG, aspect = 1, margin = FRAME_MARGIN }) {
  const halfV = (vfovDeg * Math.PI) / 360;
  const halfH = Math.atan(Math.tan(halfV) * Math.max(aspect, 1e-3));
  const half = Math.min(halfV, halfH);
  return (radius * margin) / Math.sin(half);
}

export function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

export function sampleMotionPath(points, u) {
  if (!Array.isArray(points) || points.length < 2) return [0, 0, 0];
  const clamped = Math.max(0, Math.min(1, u));
  const scaled = clamped * (points.length - 1);
  const idx = Math.min(points.length - 2, Math.floor(scaled));
  const frac = scaled - idx;
  const a = points[idx];
  const b = points[idx + 1];
  return [
    a[0] + (b[0] - a[0]) * frac,
    a[1] + (b[1] - a[1]) * frac,
    a[2] + (b[2] - a[2]) * frac,
  ];
}

export function timelineDuration(letterCount, {
  transitionSec = DEFAULT_TRANSITION_SEC,
  holdSec = DEFAULT_HOLD_SEC,
  tailSec = DEFAULT_TAIL_SEC,
} = {}) {
  if (!letterCount || letterCount <= 0) return 0;
  return (transitionSec + holdSec) * letterCount + tailSec;
}

// Pure timeline evaluator shared by live WebGL playback and deterministic clip export.
export function evaluateWordTimeline(letters, elapsed, {
  transitionSec = DEFAULT_TRANSITION_SEC,
  holdSec = DEFAULT_HOLD_SEC,
  tailSec = DEFAULT_TAIL_SEC,
  getMotionPath = null,
} = {}) {
  const count = Array.isArray(letters) ? letters.length : 0;
  if (count === 0) {
    return {
      fromKey: 'NEUTRAL',
      toKey: 'NEUTRAL',
      alpha: 1,
      bounceOffsetX: 0,
      motionOffset: null,
      activeIndex: 0,
      activeLetter: null,
      phase: 'rest',
      progress: 0,
      totalDur: 0,
    };
  }
  const segDur = transitionSec + holdSec;
  const totalDur = segDur * count + tailSec;
  const t = Math.max(0, Math.min(totalDur, Number(elapsed) || 0));
  const progress = totalDur > 0 ? Math.max(0, Math.min(1, t / totalDur)) : 1;
  const lookupPath = typeof getMotionPath === 'function' ? getMotionPath : () => null;

  if (t < segDur * count) {
    const idx = Math.min(count - 1, Math.floor(t / segDur));
    const localT = t - idx * segDur;
    const curr = letters[idx];
    const prev = idx === 0 ? 'NEUTRAL' : letters[idx - 1];
    const isRepeat = idx > 0 && curr === prev;

    if (localT < transitionSec - 1e-9) {
      const u = transitionSec > 0 ? localT / transitionSec : 1;
      const prevPath = lookupPath(prev);
      let motionOffset = null;
      if (prevPath) {
        const endPt = prevPath[prevPath.length - 1];
        const fade = 1 - easeInOutCubic(u);
        motionOffset = [endPt[0] * fade, endPt[1] * fade, endPt[2] * fade];
      }
      if (isRepeat) {
        const dip = Math.sin(u * Math.PI);
        return {
          fromKey: curr,
          toKey: 'NEUTRAL',
          alpha: dip * 0.24,
          bounceOffsetX: dip * 0.022,
          motionOffset,
          activeIndex: idx,
          activeLetter: curr,
          phase: 'transition',
          progress,
          totalDur,
        };
      }
      return {
        fromKey: prev,
        toKey: curr,
        alpha: u,
        bounceOffsetX: 0,
        motionOffset,
        activeIndex: idx,
        activeLetter: curr,
        phase: 'transition',
        progress,
        totalDur,
      };
    }

    const holdU = holdSec > 0 ? Math.max(0, Math.min(1, (localT - transitionSec) / holdSec)) : 1;
    const currPath = lookupPath(curr);
    const motionOffset = currPath ? sampleMotionPath(currPath, easeInOutCubic(holdU)) : null;
    return {
      fromKey: curr,
      toKey: curr,
      alpha: 1,
      bounceOffsetX: 0,
      motionOffset,
      activeIndex: idx,
      activeLetter: curr,
      phase: 'hold',
      progress,
      totalDur,
    };
  }

  const tailU = tailSec > 0 ? (t - segDur * count) / tailSec : 1;
  const lastChar = letters[count - 1];
  const lastPath = lookupPath(lastChar);
  let motionOffset = null;
  if (lastPath) {
    const endPt = lastPath[lastPath.length - 1];
    const fade = Math.max(0, 1 - easeInOutCubic(Math.min(1, tailU * 1.4)));
    motionOffset = [endPt[0] * fade, endPt[1] * fade, endPt[2] * fade];
  }
  return {
    fromKey: lastChar,
    toKey: 'NEUTRAL',
    alpha: Math.min(1, tailU * 1.4),
    bounceOffsetX: 0,
    motionOffset,
    activeIndex: count - 1,
    activeLetter: lastChar,
    phase: 'rest',
    progress,
    totalDur,
  };
}

// Builds a deterministic frame schedule (timestamps + centisecond delays) for GIF export:
// dense samples during transitions and dynamic J/Z motion paths, compact holds on static poses.
export function sampleClipSchedule(letters, {
  speed = 1.0,
  transitionSec = DEFAULT_TRANSITION_SEC,
  holdSec = DEFAULT_HOLD_SEC,
  tailSec = DEFAULT_TAIL_SEC,
  hasMotionPath = null,
} = {}) {
  const count = Array.isArray(letters) ? letters.length : 0;
  if (count === 0) return [];
  const safeSpeed = Math.max(0.4, Math.min(2.2, Number(speed) || 1.0));
  const segDur = transitionSec + holdSec;
  const totalDur = segDur * count + tailSec;
  const isDynamic = typeof hasMotionPath === 'function' ? hasMotionPath : (ch) => ch === 'J' || ch === 'Z';

  // Keep total frames compact even for long 24-character words.
  const transSteps = count > 10 ? 3 : 5;
  const staticHoldSteps = count > 12 ? 1 : 2;
  const dynamicHoldSteps = count > 12 ? 5 : 7;
  const tailSteps = count > 12 ? 3 : 4;

  const times = [];
  for (let i = 0; i < count; i++) {
    const segStart = i * segDur;
    for (let s = 0; s < transSteps; s++) {
      times.push(segStart + (s / transSteps) * transitionSec);
    }
    const holdSteps = isDynamic(letters[i]) ? dynamicHoldSteps : staticHoldSteps;
    for (let s = 0; s < holdSteps; s++) {
      times.push(segStart + transitionSec + (s / holdSteps) * holdSec);
    }
  }
  const tailStart = count * segDur;
  for (let s = 0; s < tailSteps; s++) {
    times.push(tailStart + (s / tailSteps) * tailSec);
  }

  return times.map((t, idx) => {
    const nextT = idx + 1 < times.length ? times[idx + 1] : totalDur;
    const realMs = ((nextT - t) / safeSpeed) * 1000;
    const delayCs = Math.max(4, Math.round(realMs / 10));
    return { elapsed: t, delayCs };
  });
}

// Minimal self-contained glTF 2.0 embedded loader (zero external CDN deps, supports
// embedded base64 buffers, PBR baseColor/roughness/normal data-URI JPEGs, and full node hierarchy).
async function parseEmbeddedGltf(gltfJson) {
  const buffers = [];
  for (const buf of gltfJson.buffers || []) {
    if (!buf.uri || !buf.uri.startsWith('data:')) {
      throw new Error('Only embedded data-URI glTF buffers are supported');
    }
    const b64 = buf.uri.split(',')[1];
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    buffers.push(bytes.buffer);
  }

  function getBufferViewBytes(bvIndex) {
    const bv = gltfJson.bufferViews[bvIndex];
    const arrBuf = buffers[bv.buffer];
    return new Uint8Array(arrBuf, bv.byteOffset || 0, bv.byteLength);
  }

  const COMPONENT_TYPES = {
    5120: Int8Array,
    5121: Uint8Array,
    5122: Int16Array,
    5123: Uint16Array,
    5125: Uint32Array,
    5126: Float32Array,
  };
  const TYPE_SIZES = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

  function getAccessorArray(accIndex) {
    const acc = gltfJson.accessors[accIndex];
    const bv = gltfJson.bufferViews[acc.bufferView];
    const Typed = COMPONENT_TYPES[acc.componentType];
    const numComp = TYPE_SIZES[acc.type];
    const byteOffset = (bv.byteOffset || 0) + (acc.byteOffset || 0);
    const stride = bv.byteStride || 0;
    const elemSize = Typed.BYTES_PER_ELEMENT * numComp;

    if (!stride || stride === elemSize) {
      return {
        array: new Typed(buffers[bv.buffer], byteOffset, acc.count * numComp),
        itemSize: numComp,
        normalized: Boolean(acc.normalized),
      };
    }
    const out = new Typed(acc.count * numComp);
    const dv = new DataView(buffers[bv.buffer]);
    for (let i = 0; i < acc.count; i++) {
      const base = byteOffset + i * stride;
      for (let c = 0; c < numComp; c++) {
        const off = base + c * Typed.BYTES_PER_ELEMENT;
        if (Typed === Float32Array) out[i * numComp + c] = dv.getFloat32(off, true);
        else if (Typed === Uint16Array) out[i * numComp + c] = dv.getUint16(off, true);
        else if (Typed === Uint32Array) out[i * numComp + c] = dv.getUint32(off, true);
        else out[i * numComp + c] = dv.getUint8(off);
      }
    }
    return { array: out, itemSize: numComp, normalized: Boolean(acc.normalized) };
  }

  // Decode embedded JPEG/PNG images into THREE.Texture
  const images = [];
  for (const imgDef of gltfJson.images || []) {
    let url = imgDef.uri;
    let revoke = false;
    if (!url && imgDef.bufferView !== undefined) {
      const bytes = getBufferViewBytes(imgDef.bufferView);
      const blob = new Blob([bytes], { type: imgDef.mimeType || 'image/jpeg' });
      url = URL.createObjectURL(blob);
      revoke = true;
    }
    const imgEl = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => {
        if (revoke) URL.revokeObjectURL(url);
        resolve(el);
      };
      el.onerror = (err) => reject(err);
      el.src = url;
    });
    images.push(imgEl);
  }

  function makeTexture(texIndex, isSRGB) {
    if (texIndex === undefined) return null;
    const tDef = gltfJson.textures[texIndex];
    const imgEl = images[tDef.source];
    const tex = new THREE.Texture(imgEl);
    tex.flipY = false;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    if (isSRGB && 'colorSpace' in tex && THREE.SRGBColorSpace) {
      tex.colorSpace = THREE.SRGBColorSpace;
    }
    tex.needsUpdate = true;
    return tex;
  }

  const materials = (gltfJson.materials || []).map((mDef) => {
    const pbr = mDef.pbrMetallicRoughness || {};
    const params = {
      name: mDef.name || '',
      metalness: pbr.metallicFactor !== undefined ? pbr.metallicFactor : 1.0,
      roughness: pbr.roughnessFactor !== undefined ? pbr.roughnessFactor : 1.0,
    };
    if (Array.isArray(pbr.baseColorFactor)) {
      params.color = new THREE.Color().fromArray(pbr.baseColorFactor);
    }
    if (pbr.baseColorTexture) {
      params.map = makeTexture(pbr.baseColorTexture.index, true);
    }
    if (pbr.metallicRoughnessTexture) {
      const mrTex = makeTexture(pbr.metallicRoughnessTexture.index, false);
      params.roughnessMap = mrTex;
      params.metalnessMap = mrTex;
    }
    if (mDef.normalTexture) {
      params.normalMap = makeTexture(mDef.normalTexture.index, false);
      const s = mDef.normalTexture.scale ?? 1.0;
      params.normalScale = new THREE.Vector2(s, s);
    }
    const mat = new THREE.MeshStandardMaterial(params);
    return mat;
  });

  const meshes = (gltfJson.meshes || []).map((meshDef) => {
    const group = new THREE.Group();
    group.name = meshDef.name || '';
    for (const prim of meshDef.primitives) {
      const geo = new THREE.BufferGeometry();
      if (prim.attributes.POSITION !== undefined) {
        const a = getAccessorArray(prim.attributes.POSITION);
        geo.setAttribute('position', new THREE.BufferAttribute(a.array, a.itemSize, a.normalized));
      }
      if (prim.attributes.NORMAL !== undefined) {
        const a = getAccessorArray(prim.attributes.NORMAL);
        geo.setAttribute('normal', new THREE.BufferAttribute(a.array, a.itemSize, a.normalized));
      }
      if (prim.attributes.TEXCOORD_0 !== undefined) {
        const a = getAccessorArray(prim.attributes.TEXCOORD_0);
        geo.setAttribute('uv', new THREE.BufferAttribute(a.array, a.itemSize, a.normalized));
      }
      if (prim.indices !== undefined) {
        const idx = getAccessorArray(prim.indices);
        geo.setIndex(new THREE.BufferAttribute(idx.array, 1));
      }
      if (!geo.attributes.normal) geo.computeVertexNormals();
      const mat = prim.material !== undefined ? materials[prim.material] : new THREE.MeshStandardMaterial();
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
    }
    return group;
  });

  const nodeObjs = (gltfJson.nodes || []).map((nDef) => {
    const obj = nDef.mesh !== undefined ? meshes[nDef.mesh].clone(true) : new THREE.Group();
    obj.name = nDef.name || '';
    if (nDef.translation) obj.position.fromArray(nDef.translation);
    if (nDef.rotation) obj.quaternion.fromArray(nDef.rotation);
    if (nDef.scale) obj.scale.fromArray(nDef.scale);
    return obj;
  });

  (gltfJson.nodes || []).forEach((nDef, idx) => {
    if (Array.isArray(nDef.children)) {
      for (const childIdx of nDef.children) {
        nodeObjs[idx].add(nodeObjs[childIdx]);
      }
    }
  });

  const root = new THREE.Group();
  root.name = 'LoadedHandScene';
  const sceneDef = (gltfJson.scenes || [])[gltfJson.scene || 0];
  for (const rootNodeIdx of sceneDef?.nodes || []) {
    root.add(nodeObjs[rootNodeIdx]);
  }

  const nodesByName = new Map();
  root.traverse((o) => {
    if (o.name) nodesByName.set(o.name, o);
  });

  return { root, nodesByName };
}

// Single-letter practice uses the same positions as word playback. Attach
// the guide outside the translating hand and inside the mirror transform.
function createMotionStudy(pivot, nodesByName, applyPoseBlend, invalidate) {
  const panel = document.getElementById('motion-study');
  const slider = document.getElementById('motion-range');
  const button = document.getElementById('motion-play');
  const label = document.getElementById('motion-label');
  const progress = document.getElementById('motion-percent');
  const guide = new THREE.Group();
  guide.name = 'Fingertip path';
  guide.visible = false;
  pivot.add(guide);

  const stroke = new THREE.CylinderGeometry(1, 1, 1, 12);
  const bead = new THREE.SphereGeometry(1, 18, 12);
  const up = new THREE.Vector3(0, 1, 0);
  const ink = (color, opacity) => new THREE.MeshBasicMaterial({
    color, opacity, transparent: true, depthWrite: false, depthTest: false,
    toneMapped: false, fog: false,
  });
  const shadow = ink(0x0d2234, 0.8);
  const route = ink(0x9deaf0, 0.83);
  const current = ink(0xffc662, 1);
  const centre = ink(0xfff3d1, 1);
  const legs = [];
  let letter = null;
  let points = null;
  let playing = false;
  let fraction = 0;

  function add(geometry, material, order) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.renderOrder = order;
    guide.add(mesh);
    return mesh;
  }

  const cursor = [add(bead, shadow, 4), add(bead, current, 5), add(bead, centre, 6)];
  for (const [i, dot] of cursor.entries()) dot.scale.setScalar([.0048, .0038, .0018][i]);

  function setPlaying(next) {
    playing = next;
    if (!button) return;
    button.setAttribute('aria-pressed', String(next));
    button.textContent = next ? 'Pause' : fraction >= 1 ? 'Replay' : 'Play';
    button.setAttribute('aria-label', button.textContent + ' fingertip motion');
  }

  function move(next) {
    fraction = Math.min(1, Math.max(0, next));
    const offset = sampleMotionPath(points, fraction);
    applyPoseBlend(letter, letter, 1, 0, offset);
    for (const dot of cursor) dot.position.fromArray(offset);
    for (let i = 0; i < points.length - 1; i++) {
      const { line, start, delta } = legs[i];
      const u = Math.max(0, Math.min(1, fraction * (points.length - 1) - i));
      line.visible = u > 0;
      legs[i].joint.material = u > 0 ? current : route;
      line.position.copy(start).addScaledVector(delta, u / 2);
      line.scale.y = delta.length() * u;
    }
    const percent = fraction >= 1 ? 100 : Math.min(99, Math.round(fraction * 100));
    slider.value = String(percent);
    slider.setAttribute('aria-valuetext', letter + ' ' + percent + '%');
    progress.textContent = percent + '%';
    if (fraction >= 1) setPlaying(false);
    invalidate();
  }

  function show(key, path) {
    if (!panel) return;
    const finger = { J: 'pinky', Z: 'index' }[key];
    const tip = nodesByName.get('Phalanx_R_' + finger + '_Dist')?.children[0];
    if (!finger || !tip?.geometry || !path || path.length < 2) return;
    letter = key;
    points = path;
    // The distal phalanx extends up local Y after Blender's Y-up export.
    tip.geometry.computeBoundingBox();
    guide.position.set(0, tip.geometry.boundingBox.max.y, 0);
    pivot.worldToLocal(tip.localToWorld(guide.position));
    for (const leg of legs) {
      leg.joint.visible = false;
      for (const part of leg.meshes) part.visible = false;
    }
    for (let i = 0; i < path.length - 1; i++) {
      if (!legs[i]) {
        const meshes = [add(stroke, shadow, 1), add(stroke, route, 2), add(stroke, current, 3)];
        const joint = add(bead, route, 2);
        joint.scale.setScalar(.00135);
        legs.push({ meshes, line: meshes[2], joint, start: new THREE.Vector3(), delta: new THREE.Vector3() });
      }
      const { start, delta, meshes, joint } = legs[i];
      start.fromArray(path[i]);
      joint.position.copy(start);
      joint.visible = true;
      delta.fromArray(path[i + 1]).sub(start);
      const direction = delta.clone().normalize();
      for (const [j, part] of meshes.entries()) {
        part.visible = true;
        part.position.copy(start).addScaledVector(delta, .5);
        part.quaternion.setFromUnitVectors(up, direction);
        const radius = [.00185, .00108, .00124][j];
        part.scale.set(radius, delta.length(), radius);
      }
    }
    label.textContent = 'Trace ' + letter;
    panel.hidden = false;
    // The letter grid is below the canvas on narrow screens. Keep the
    // fingertip and scrub control together when the user chooses J or Z.
    if (window.matchMedia('(max-width: 920px)').matches) {
      const stage = panel.closest('.stage-wrap');
      const target = stage && stage.offsetHeight <= window.innerHeight ? stage : panel;
      target.scrollIntoView({ block: 'nearest' });
      if (document.activeElement?.matches(':focus-visible')) slider.focus({ preventScroll: true });
    }
    guide.visible = true;
    move(0);
    setPlaying(false);
  }

  function hide() {
    if (panel) panel.hidden = true;
    guide.visible = false;
    letter = null;
    setPlaying(false);
  }

  slider?.addEventListener('input', () => {
    if (!letter) return;
    move(slider.valueAsNumber / 100);
    setPlaying(false);
  });
  button?.addEventListener('click', () => {
    if (!letter) return;
    if (fraction >= 1) move(0);
    setPlaying(!playing);
  });
  return {
    show, hide,
    pause: () => setPlaying(false),
    restore: () => { if (letter) move(fraction); },
    advance(seconds) {
      if (playing) move(fraction + seconds / 1.5);
    },
    drawWithoutGuide(draw) {
      const visible = guide.visible;
      guide.visible = false;
      try { draw(); } finally { guide.visible = visible; }
    },
  };
}

export async function mountWordSpeller({ canvas, data, onStateChange, onFrame }) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  // The drawing buffer is sized in device pixels by drawingBufferSize(); see resize().
  renderer.setPixelRatio(1);
  if ('outputColorSpace' in renderer && THREE.SRGBColorSpace) {
    renderer.outputColorSpace = THREE.SRGBColorSpace;
  }
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const scene = new THREE.Scene();
  scene.background = softbox(new THREE.Color(0x4385a2));
  scene.fog = new THREE.FogExp2(0x0c0f16, 0.55);

  const camera = new THREE.PerspectiveCamera(CAMERA_VFOV_DEG, 1, 0.02, 12);

  // Studio 3-point museum softbox lighting calibrated for warm alabaster + brushed bronze
  const hemi = new THREE.HemisphereLight(0xf6efe6, 0x161c28, 0.65);
  scene.add(hemi);

  const keyLight = new THREE.DirectionalLight(0xfff4e6, 2.35);
  keyLight.position.set(-0.9, 1.25, 1.15);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(1024, 1024);
  keyLight.shadow.camera.near = 0.2;
  keyLight.shadow.camera.far = 4.0;
  keyLight.shadow.camera.left = -0.35;
  keyLight.shadow.camera.right = 0.35;
  keyLight.shadow.camera.top = 0.55;
  keyLight.shadow.camera.bottom = -0.15;
  keyLight.shadow.bias = -0.0005;
  scene.add(keyLight);

  const fillLight = new THREE.DirectionalLight(0xbcd6ff, 0.78);
  fillLight.position.set(1.15, 0.75, 0.85);
  scene.add(fillLight);

  const rimLight = new THREE.DirectionalLight(0xffc49c, 2.15);
  rimLight.position.set(0.42, 1.15, -1.25);
  scene.add(rimLight);

  // Dark museum studio floor disc
  const floorGeo = new THREE.CylinderGeometry(1.6, 1.6, 0.004, 48);
  const floorMat = new THREE.MeshStandardMaterial({ color: 0x14253b, roughness: 0.78, metalness: 0.08 });
  const floor = new THREE.Mesh(floorGeo, floorMat);
  floor.position.y = -0.003;
  floor.receiveShadow = true;
  scene.add(floor);
  const dial=lightStage(.133,new THREE.Color(0xffda91));
  dial.position.y=.001;
  scene.add(dial);
  const plain=document.getElementById('plain-stage');
  plain?.addEventListener('click',()=>{
    const quiet=plain.getAttribute('aria-pressed')!=='true';
    plain.setAttribute('aria-pressed',String(quiet));
    plain.textContent=quiet?'Show studio':'Plain background';
    dial.visible=!quiet;
    scene.background.dispose();
    scene.background=softbox(new THREE.Color(0x4385a2),quiet);
    renderer.render(scene,camera);
  });

  // Load the shared alabaster right-hand glTF rig
  const { root: handScene, nodesByName } = await parseEmbeddedGltf(data.baseGltf);
  const mirrorPivot = new THREE.Group();
  mirrorPivot.name = 'MirrorPivot';
  mirrorPivot.add(handScene);
  scene.add(mirrorPivot);

  // Cache Three.js Quaternions for neutral + every merged letter pose
  const jointNames = data.jointNames;
  const poseQuats = {};
  for (const [key, qMap] of Object.entries(data.poseQuaternions)) {
    poseQuats[key] = {};
    for (const jn of jointNames) {
      const q = qMap[jn] || [0, 0, 0, 1];
      poseQuats[key][jn] = new THREE.Quaternion(q[0], q[1], q[2], q[3]).normalize();
    }
  }

  const poseMotionPaths = data.poseMotionPaths || {};

  function getMotionPath(letter) {
    return poseMotionPaths[letter] || data.letters?.[letter]?.motion_path || null;
  }

  function applyPoseBlend(fromKey, toKey, alpha, bounceOffsetX = 0, motionOffset = null) {
    const qA = poseQuats[fromKey] || poseQuats.NEUTRAL;
    const qB = poseQuats[toKey] || poseQuats.NEUTRAL;
    const t = easeInOutCubic(Math.max(0, Math.min(1, alpha)));
    for (const jn of jointNames) {
      const node = nodesByName.get(jn);
      if (!node || !qA[jn] || !qB[jn]) continue;
      node.quaternion.slerpQuaternions(qA[jn], qB[jn], t);
    }
    const mx = motionOffset ? motionOffset[0] : 0;
    const my = motionOffset ? motionOffset[1] : 0;
    const mz = motionOffset ? motionOffset[2] : 0;
    handScene.position.set(bounceOffsetX + mx, my, mz);
  }

  let needsRender = true;
  const study = createMotionStudy(mirrorPivot, nodesByName, applyPoseBlend, () => { needsRender = true; });

  // Frame the hand itself (wrist to fingertips), not the plinth. Each pose's bounds are measured
  // once; the camera frames the union of the poses in the current word (plus the rest pose and
  // any J/Z motion path), so the whole hand stays in view for every letter of that word.
  // A few letters (G, H point sideways; P, Q point down) reach far, so a single union over all
  // 36 poses would leave the hand small in every other word.
  const wristJoint = nodesByName.get('Wrist_Joint') || handScene;
  const poseBoxes = {};
  for (const key of Object.keys(poseQuats)) {
    applyPoseBlend(key, key, 1, 0);
    handScene.updateMatrixWorld(true);
    poseBoxes[key] = new THREE.Box3().expandByObject(wristJoint);
  }
  applyPoseBlend('NEUTRAL', 'NEUTRAL', 1, 0);

  const handBox = new THREE.Box3();
  const shifted = new THREE.Box3();
  const offset = new THREE.Vector3();
  function measureHandBox(tokens) {
    handBox.makeEmpty();
    for (const key of ['NEUTRAL', ...tokens]) {
      const box = poseBoxes[key];
      if (!box) continue;
      handBox.union(box);
      for (const pt of getMotionPath(key) || []) {
        handBox.union(shifted.copy(box).translate(offset.set(pt[0] || 0, pt[1] || 0, pt[2] || 0)));
      }
    }
    if (state.mirrored) {
      const minX = handBox.min.x;
      handBox.min.x = -handBox.max.x;
      handBox.max.x = -minX;
    }
    return handBox;
  }

  // frameGoal is where the camera should look; frameNow eases towards it so a new word does not
  // jump the view.
  const frameGoal = { x: 0, y: 0.33, z: 0, r: 0.15 };
  const frameNow = { ...frameGoal };
  const sizeTmp = new THREE.Vector3();
  const centerTmp = new THREE.Vector3();
  function setFrameGoal(tokens, { snap = false } = {}) {
    const box = measureHandBox(tokens);
    if (box.isEmpty()) return;
    box.getCenter(centerTmp);
    frameGoal.x = centerTmp.x;
    frameGoal.y = centerTmp.y;
    frameGoal.z = centerTmp.z;
    frameGoal.r = box.getSize(sizeTmp).length() / 2;
    if (snap) Object.assign(frameNow, frameGoal);
    needsRender = true;
  }
  function easeFrame(dt) {
    let moving = false;
    for (const k of ['x', 'y', 'z', 'r']) {
      const diff = frameGoal[k] - frameNow[k];
      if (Math.abs(diff) > 1e-5) {
        frameNow[k] += diff * Math.min(1, dt * 7);
        moving = true;
      } else {
        frameNow[k] = frameGoal[k];
      }
    }
    if (moving) updateCamera();
  }

  // Orbit camera state (drag to rotate, wheel to zoom). `zoom` scales the distance at which the
  // whole hand fits the current canvas shape; `lift` raises the look-at point (metres).
  const CAMERA_PRESETS = {
    front: { az: 0.0, el: 0.08, zoom: 1.0, lift: 0 },
    hero: { az: -0.44, el: 0.16, zoom: 1.03, lift: 0 },
    opposite: { az: 0.48, el: 0.14, zoom: 1.03, lift: 0 },
    macro: { az: -0.22, el: 0.12, zoom: 0.64, lift: 0.05 },
  };
  const camState = { ...CAMERA_PRESETS.front, dragging: false, lastX: 0, lastY: 0 };
  const corner = new THREE.Vector3();

  function updateCamera() {
    needsRender = true;
    const fitDist = fitCameraDistance({ radius: frameNow.r, vfovDeg: camera.fov, aspect: camera.aspect, margin: FRAME_MARGIN });
    const dist = fitDist * camState.zoom;
    const ty = frameNow.y + camState.lift;
    camera.position.set(
      frameNow.x + dist * Math.cos(camState.el) * Math.sin(camState.az),
      ty + dist * Math.sin(camState.el),
      frameNow.z + dist * Math.cos(camState.el) * Math.cos(camState.az),
    );
    camera.lookAt(frameNow.x, ty, frameNow.z);
    // Keep the fog the same strength on the hand whatever the distance.
    scene.fog.density = (0.55 * 0.72) / dist;
    camera.updateMatrixWorld(true);
    // Report where the hand's bounds land on screen (0..1, top-left origin) for layout checks.
    let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
    for (let i = 0; i < 8; i++) {
      corner.set(i & 1 ? handBox.max.x : handBox.min.x, i & 2 ? handBox.max.y : handBox.min.y, i & 4 ? handBox.max.z : handBox.min.z);
      corner.project(camera);
      const sx = (corner.x + 1) / 2;
      const sy = (1 - corner.y) / 2;
      x0 = Math.min(x0, sx); x1 = Math.max(x1, sx); y0 = Math.min(y0, sy); y1 = Math.max(y1, sy);
    }
    canvas.dataset.handFrame = [x0, y0, x1, y1].map((v) => v.toFixed(4)).join(',');
  }

  canvas.addEventListener('pointerdown', (e) => {
    camState.dragging = true;
    camState.lastX = e.clientX;
    camState.lastY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!camState.dragging) return;
    const dx = e.clientX - camState.lastX;
    const dy = e.clientY - camState.lastY;
    camState.lastX = e.clientX;
    camState.lastY = e.clientY;
    camState.az = Math.max(-2.6, Math.min(2.6, camState.az - dx * 0.008));
    camState.el = Math.max(-0.35, Math.min(0.85, camState.el + dy * 0.006));
    updateCamera();
  });
  canvas.addEventListener('pointerup', () => { camState.dragging = false; });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    camState.zoom = Math.max(0.47, Math.min(1.9, camState.zoom + e.deltaY * 0.0011));
    updateCamera();
  }, { passive: false });

  // Playback timeline state
  const availableSet = new Set(Object.keys(data.letters));
  const state = {
    word: 'CAB',
    tokens: ['C', 'A', 'B'],
    unsupported: [],
    playing: true,
    loop: true,
    mirrored: false,
    speed: 1.0,
    activeIndex: 0,
    activeLetter: 'C',
    phase: 'hold',
    elapsed: 0,
    transitionSec: 0.36,
    holdSec: 0.74,
    mode: 'word', // 'word' | 'single'
  };

  function setWord(rawText, { autoPlay = true } = {}) {
    const clean = String(rawText || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const tokens = [];
    const unsupported = [];
    for (const ch of clean) {
      if (availableSet.has(ch)) tokens.push(ch);
      else if (!unsupported.includes(ch)) unsupported.push(ch);
    }
    state.word = clean;
    state.tokens = tokens;
    state.unsupported = unsupported;
    study.hide();
    state.mode = 'word';
    state.activeIndex = 0;
    state.elapsed = 0;
    state.playing = autoPlay && tokens.length > 0;
    state.activeLetter = tokens[0] || null;
    setFrameGoal(tokens);
    if (!tokens.length) {
      applyPoseBlend('NEUTRAL', 'NEUTRAL', 1, 0);
    } else if (!state.playing) {
      applyPoseBlend(tokens[0], tokens[0], 1, 0);
    }
    notify();
  }

  function holdSingleLetter(letter) {
    if (!availableSet.has(letter)) return;
    study.hide();
    state.mode = 'single';
    state.tokens = [letter];
    state.word = letter;
    state.unsupported = [];
    state.activeIndex = 0;
    state.activeLetter = letter;
    state.playing = false;
    state.phase = 'hold';
    setFrameGoal([letter]);
    applyPoseBlend(letter, letter, 1, 0);
    study.show(letter, getMotionPath(letter));
    notify();
  }

  function setMirrored(val) {
    state.mirrored = Boolean(val);
    mirrorPivot.scale.x = state.mirrored ? -1 : 1;
    setFrameGoal(state.tokens, { snap: true });
    updateCamera();
    notify();
  }

  function setPlaying(val) {
    if (!val) study.pause();
    if (state.mode === 'single' && val) {
      study.hide();
      state.mode = 'word';
      state.elapsed = 0;
    }
    state.playing = Boolean(val);
    notify();
  }

  function setSpeed(val) {
    state.speed = Math.max(0.4, Math.min(2.2, Number(val) || 1.0));
    notify();
  }

  function setCameraPreset(name) {
    const p = CAMERA_PRESETS[name];
    if (!p) return;
    Object.assign(camState, p);
    updateCamera();
  }

  // Play the current word once from its first letter (used while saving a clip).
  function restart() {
    if (!state.tokens.length) return;
    study.hide();
    state.mode = 'word';
    state.elapsed = 0;
    state.activeIndex = 0;
    state.playing = true;
    notify();
  }

  // Seconds one pass of the current word takes at the current speed.
  function passSeconds() {
    return timelineDuration(state.tokens.length, {
      transitionSec: state.transitionSec,
      holdSec: state.holdSec,
      tailSec: DEFAULT_TAIL_SEC,
    }) / state.speed;
  }

  function getClipSchedule() {
    return sampleClipSchedule(state.tokens, {
      speed: state.speed,
      transitionSec: state.transitionSec,
      holdSec: state.holdSec,
      tailSec: DEFAULT_TAIL_SEC,
      hasMotionPath: (ch) => Boolean(getMotionPath(ch)),
    });
  }

  function blitCanvasTo(ctx, x, y, w, h) {
    const sw = canvas.width;
    const sh = canvas.height;
    const scale = Math.min(sw / w, sh / h);
    const cw = w * scale;
    const ch = h * scale;
    ctx.drawImage(canvas, (sw - cw) / 2, (sh - ch) / 2, cw, ch, x, y, w, h);
  }

  // Deterministically renders one timeline frame (for animated GIF export) into a 2D context.
  function renderTimelineFrame(elapsed, ctx, x, y, w, h) {
    if (!state.tokens.length) return null;
    setFrameGoal(state.tokens, { snap: true });
    updateCamera();
    const step = evaluateWordTimeline(state.tokens, elapsed, {
      transitionSec: state.transitionSec,
      holdSec: state.holdSec,
      tailSec: DEFAULT_TAIL_SEC,
      getMotionPath,
    });
    applyPoseBlend(step.fromKey, step.toKey, step.alpha, step.bounceOffsetX, step.motionOffset);
    study.drawWithoutGuide(() => renderer.render(scene, camera));
    blitCanvasTo(ctx, x, y, w, h);
    needsRender = true;
    return step;
  }

  // Draws one letter, held, into a 2D context (for the "Save picture" strip). The frame is
  // copied straight after rendering, so no preserved drawing buffer is needed.
  function renderLetterTo(letter, ctx, x, y, w, h) {
    if (!availableSet.has(letter)) return false;
    const motion = getMotionPath(letter);
    applyPoseBlend(letter, letter, 1, 0, motion ? sampleMotionPath(motion, 1) : null);
    study.drawWithoutGuide(() => renderer.render(scene, camera));
    blitCanvasTo(ctx, x, y, w, h);
    needsRender = true;
    return true;
  }

  // Put the hand back after renderLetterTo() or renderTimelineFrame() drew other poses.
  function restorePose() {
    if (state.mode === 'single' && state.activeLetter) {
      applyPoseBlend(state.activeLetter, state.activeLetter, 1, 0);
      study.restore();
    } else if (state.tokens.length) {
      const step = evaluateWordTimeline(state.tokens, state.elapsed, {
        transitionSec: state.transitionSec,
        holdSec: state.holdSec,
        tailSec: DEFAULT_TAIL_SEC,
        getMotionPath,
      });
      applyPoseBlend(step.fromKey, step.toKey, step.alpha, step.bounceOffsetX, step.motionOffset);
    }
    needsRender = true;
  }

  function notify() {
    needsRender = true;
    if (typeof onStateChange === 'function') {
      const meta = state.activeLetter ? data.letters[state.activeLetter] : null;
      const review = state.activeLetter ? data.reviews.letters?.[state.activeLetter] : null;
      onStateChange({ ...state, meta, review });
    }
  }

  // The drawing buffer follows the canvas's own box. A ResizeObserver catches every change to
  // that box (side panel content, fonts, banner wrapping), not only window resizes.
  function resize() {
    needsRender = true;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    const { width, height } = drawingBufferSize(rect.width, rect.height, window.devicePixelRatio || 1);
    if (canvas.width !== width || canvas.height !== height) renderer.setSize(width, height, false);
    camera.aspect = rect.width / rect.height;
    camera.updateProjectionMatrix();
    updateCamera();
  }
  resize();
  window.addEventListener('resize', resize);
  if (typeof ResizeObserver === 'function') new ResizeObserver(resize).observe(canvas);

  let lastTime = performance.now();
  function tick(now) {
    requestAnimationFrame(tick);
    const dt = Math.max(0, Math.min(0.05, (now - lastTime) / 1000));
    lastTime = now;
    // Keep paused/hidden views off the GPU; controls request a fresh frame.
    if (document.hidden) return;
    easeFrame(dt);
    study.advance(dt * state.speed);
    if (state.playing) needsRender = true;
    if (!needsRender) return;

    let frameMeta = {
      activeIndex: state.activeIndex,
      activeLetter: state.activeLetter,
      phase: state.phase,
      progress: 0,
    };

    if (state.mode === 'word' && state.tokens.length > 0) {
      const totalDur = timelineDuration(state.tokens.length, {
        transitionSec: state.transitionSec,
        holdSec: state.holdSec,
        tailSec: DEFAULT_TAIL_SEC,
      });
      if (state.playing) {
        state.elapsed += dt * state.speed;
        if (state.elapsed >= totalDur) {
          state.elapsed = state.loop ? state.elapsed % totalDur : totalDur - 0.001;
          if (!state.loop) state.playing = false;
        }
      }

      const step = evaluateWordTimeline(state.tokens, state.elapsed, {
        transitionSec: state.transitionSec,
        holdSec: state.holdSec,
        tailSec: DEFAULT_TAIL_SEC,
        getMotionPath,
      });
      applyPoseBlend(step.fromKey, step.toKey, step.alpha, step.bounceOffsetX, step.motionOffset);
      if (
        state.activeIndex !== step.activeIndex
        || state.activeLetter !== step.activeLetter
        || state.phase !== step.phase
      ) {
        state.activeIndex = step.activeIndex;
        state.activeLetter = step.activeLetter;
        state.phase = step.phase;
        notify();
      }
      frameMeta = step;
    }

    renderer.render(scene, camera);
    needsRender = false;
    if (typeof onFrame === 'function') onFrame(canvas, frameMeta);
  }

  setWord('CAB', { autoPlay: true });
  setFrameGoal(state.tokens, { snap: true });
  updateCamera();
  requestAnimationFrame(tick);

  return {
    setWord,
    holdSingleLetter,
    setMirrored,
    setPlaying,
    setSpeed,
    setCameraPreset,
    restart,
    passSeconds,
    getClipSchedule,
    renderTimelineFrame,
    renderLetterTo,
    restorePose,
    getWord: () => state.word,
    getTokens: () => [...state.tokens],
    getSpeed: () => state.speed,
    isMirrored: () => state.mirrored,
  };
}
