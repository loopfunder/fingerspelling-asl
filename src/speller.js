// Interactive Three.js ASL Fingerspelling Word Speller.
// Loads the shared sculpted alabaster right-hand rig (glTF 2.0) and smoothly SLERPs
// exact Blender-baked joint quaternions between merged letters (A, B, C, L, Y).
// Displays live per-letter maker credit, CC0 licence, and "machine-checked" vs "signer-reviewed"
// badge from reviews.json, plus Left-Handed Mirror toggle and double-letter bounce articulation.

import * as THREE from '../vendor/three.mjs';

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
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

export async function mountWordSpeller({ canvas, data, onStateChange }) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  if ('outputColorSpace' in renderer && THREE.SRGBColorSpace) {
    renderer.outputColorSpace = THREE.SRGBColorSpace;
  }
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0c0f16);
  scene.fog = new THREE.FogExp2(0x0c0f16, 0.55);

  const camera = new THREE.PerspectiveCamera(36, 1, 0.02, 12);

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

  const rimLight = new THREE.DirectionalLight(0xffd79e, 1.55);
  rimLight.position.set(0.42, 1.15, -1.25);
  scene.add(rimLight);

  // Dark museum studio floor disc
  const floorGeo = new THREE.CircleGeometry(1.6, 48);
  const floorMat = new THREE.MeshStandardMaterial({ color: 0x10141e, roughness: 0.52, metalness: 0.08 });
  const floor = new THREE.Mesh(floorGeo, floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.001;
  floor.receiveShadow = true;
  scene.add(floor);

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

  function applyPoseBlend(fromKey, toKey, alpha, bounceOffsetX = 0) {
    const qA = poseQuats[fromKey] || poseQuats.NEUTRAL;
    const qB = poseQuats[toKey] || poseQuats.NEUTRAL;
    const t = easeInOutCubic(Math.max(0, Math.min(1, alpha)));
    for (const jn of jointNames) {
      const node = nodesByName.get(jn);
      if (!node || !qA[jn] || !qB[jn]) continue;
      node.quaternion.slerpQuaternions(qA[jn], qB[jn], t);
    }
    handScene.position.x = bounceOffsetX;
  }

  // Orbit camera state (drag to rotate, wheel to zoom)
  const CAMERA_PRESETS = {
    front: { az: 0.0, el: 0.08, dist: 0.72, targetY: 0.25 },
    hero: { az: -0.44, el: 0.16, dist: 0.74, targetY: 0.25 },
    opposite: { az: 0.48, el: 0.14, dist: 0.74, targetY: 0.25 },
    macro: { az: -0.22, el: 0.12, dist: 0.46, targetY: 0.31 },
  };
  const camState = { ...CAMERA_PRESETS.front, dragging: false, lastX: 0, lastY: 0 };

  function updateCamera() {
    const x = camState.dist * Math.cos(camState.el) * Math.sin(camState.az);
    const y = camState.targetY + camState.dist * Math.sin(camState.el);
    const z = camState.dist * Math.cos(camState.el) * Math.cos(camState.az);
    camera.position.set(x, y, z);
    camera.lookAt(0, camState.targetY, 0);
  }
  updateCamera();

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
    camState.dist = Math.max(0.34, Math.min(1.35, camState.dist + e.deltaY * 0.0008));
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
    state.mode = 'word';
    state.activeIndex = 0;
    state.elapsed = 0;
    state.playing = autoPlay && tokens.length > 0;
    state.activeLetter = tokens[0] || null;
    if (!tokens.length) {
      applyPoseBlend('NEUTRAL', 'NEUTRAL', 1);
    }
    notify();
  }

  function holdSingleLetter(letter) {
    if (!availableSet.has(letter)) return;
    state.mode = 'single';
    state.tokens = [letter];
    state.word = letter;
    state.unsupported = [];
    state.activeIndex = 0;
    state.activeLetter = letter;
    state.playing = false;
    state.phase = 'hold';
    applyPoseBlend(letter, letter, 1, 0);
    notify();
  }

  function setMirrored(val) {
    state.mirrored = Boolean(val);
    mirrorPivot.scale.x = state.mirrored ? -1 : 1;
    notify();
  }

  function setPlaying(val) {
    if (state.mode === 'single' && val) {
      state.mode = 'word';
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

  function notify() {
    if (typeof onStateChange === 'function') {
      const meta = state.activeLetter ? data.letters[state.activeLetter] : null;
      const review = state.activeLetter ? data.reviews.letters?.[state.activeLetter] : null;
      onStateChange({ ...state, meta, review });
    }
  }

  function resize() {
    const rect = canvas.parentElement.getBoundingClientRect();
    const w = Math.max(320, Math.floor(rect.width));
    const h = Math.max(320, Math.floor(rect.height));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  resize();
  window.addEventListener('resize', resize);

  let lastTime = performance.now();
  function tick(now) {
    requestAnimationFrame(tick);
    const dt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;

    if (state.mode === 'word' && state.tokens.length > 0) {
      const segDur = state.transitionSec + state.holdSec;
      const totalDur = segDur * state.tokens.length + 0.55; // trailing return-to-neutral breath
      if (state.playing) {
        state.elapsed += dt * state.speed;
        if (state.elapsed >= totalDur) {
          state.elapsed = state.loop ? state.elapsed % totalDur : totalDur - 0.001;
          if (!state.loop) state.playing = false;
        }
      }

      if (state.elapsed < segDur * state.tokens.length) {
        const idx = Math.min(state.tokens.length - 1, Math.floor(state.elapsed / segDur));
        const localT = state.elapsed - idx * segDur;
        const curr = state.tokens[idx];
        const prev = idx === 0 ? 'NEUTRAL' : state.tokens[idx - 1];
        const isRepeat = idx > 0 && curr === prev;

        if (localT < state.transitionSec) {
          const u = localT / state.transitionSec;
          if (isRepeat) {
            // Double-letter ASL articulation (e.g., CALL / ALL): slight lateral slide & gentle dip
            const dip = Math.sin(u * Math.PI);
            applyPoseBlend(curr, 'NEUTRAL', dip * 0.24, dip * 0.022);
          } else {
            applyPoseBlend(prev, curr, u, 0);
          }
          if (state.activeIndex !== idx || state.phase !== 'transition') {
            state.activeIndex = idx;
            state.activeLetter = curr;
            state.phase = 'transition';
            notify();
          }
        } else {
          applyPoseBlend(curr, curr, 1, 0);
          if (state.activeIndex !== idx || state.phase !== 'hold') {
            state.activeIndex = idx;
            state.activeLetter = curr;
            state.phase = 'hold';
            notify();
          }
        }
      } else {
        const tailU = (state.elapsed - segDur * state.tokens.length) / 0.55;
        const lastChar = state.tokens[state.tokens.length - 1];
        applyPoseBlend(lastChar, 'NEUTRAL', Math.min(1, tailU * 1.4), 0);
        if (state.phase !== 'rest') {
          state.phase = 'rest';
          notify();
        }
      }
    }

    renderer.render(scene, camera);
  }

  setWord('CAB', { autoPlay: true });
  requestAnimationFrame(tick);

  return {
    setWord,
    holdSingleLetter,
    setMirrored,
    setPlaying,
    setSpeed,
    setCameraPreset,
  };
}
