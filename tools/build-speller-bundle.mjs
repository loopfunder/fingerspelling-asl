#!/usr/bin/env node
// Builds poses/index.json and poses/speller-bundle.json dynamically from all verified poses
// under poses/*/ using pure-Node apex-frame quaternion math (no Blender required in CI),
// cross-checking against part.gltf apex animation frames whenever present.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyPoseBundle } from './desk-check/pose-part.mjs';
import {
  JOINT_NAMES,
  getApexPoseFrame,
  loadRigSpec,
  poseFrameToGltfQuatMap,
} from './desk-check/lib/hand-fk.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function discoverSlots(posesDir = join(REPO_ROOT, 'poses')) {
  if (!existsSync(posesDir)) return [];
  const slots = readdirSync(posesDir).filter((name) => {
    if (!/^[a-z0-9]$/.test(name)) return false;
    const dir = join(posesDir, name);
    return (
      statSync(dir).isDirectory() &&
      existsSync(join(dir, 'pose.json')) &&
      existsSync(join(dir, 'part.json'))
    );
  });
  // Canonical order: letters a-z first, then digits 0-9
  return slots.sort((a, b) => {
    const aDigit = /^[0-9]$/.test(a) ? 1 : 0;
    const bDigit = /^[0-9]$/.test(b) ? 1 : 0;
    if (aDigit !== bDigit) return aDigit - bDigit;
    return a.localeCompare(b);
  });
}

function decodeBuffer(gltf) {
  const uri = gltf.buffers[0].uri;
  return Buffer.from(uri.split(',')[1], 'base64');
}

export function extractGltfQuatMapAtSample(gltf, sampleIndex) {
  const anim = gltf.animations?.[0];
  const buf = decodeBuffer(gltf);
  const nodeIndexByName = new Map();
  (gltf.nodes || []).forEach((n, idx) => {
    if (n.name) nodeIndexByName.set(n.name, idx);
  });

  const map = {};
  for (const jn of JOINT_NAMES) {
    const idx = nodeIndexByName.get(jn);
    if (idx === undefined) {
      map[jn] = [0, 0, 0, 1];
      continue;
    }
    const ch = anim?.channels?.find((c) => c.target.node === idx && c.target.path === 'rotation');
    if (ch) {
      const sampler = anim.samplers[ch.sampler];
      const acc = gltf.accessors[sampler.output];
      const bv = gltf.bufferViews[acc.bufferView];
      const clampedIdx = Math.max(0, Math.min(acc.count - 1, sampleIndex));
      const off = (bv.byteOffset || 0) + (acc.byteOffset || 0) + clampedIdx * 16;
      const raw = [
        buf.readFloatLE(off + 0),
        buf.readFloatLE(off + 4),
        buf.readFloatLE(off + 8),
        buf.readFloatLE(off + 12),
      ];
      const sign = raw[3] < 0 ? -1 : 1;
      map[jn] = raw.map((v) => {
        const n = Number((v * sign).toFixed(6));
        return Object.is(n, -0) ? 0 : n;
      });
    } else {
      const raw = gltf.nodes[idx].rotation || [0, 0, 0, 1];
      const sign = raw[3] < 0 ? -1 : 1;
      map[jn] = raw.map((v) => {
        const n = Number((v * sign).toFixed(6));
        return Object.is(n, -0) ? 0 : n;
      });
    }
  }
  return map;
}

function maxQuatMapComponentDiff(mapA, mapB) {
  let maxDiff = 0;
  let worstJoint = null;
  for (const jn of JOINT_NAMES) {
    const a = mapA[jn] || [0, 0, 0, 1];
    const b = mapB[jn] || [0, 0, 0, 1];
    // Account for q and -q representing the same rotation
    const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
    const s = dot < 0 ? -1 : 1;
    for (let i = 0; i < 4; i++) {
      const d = Math.abs(a[i] - b[i] * s);
      if (d > maxDiff) {
        maxDiff = d;
        worstJoint = jn;
      }
    }
  }
  return { maxDiff, worstJoint };
}

function convertMotionPathToGltf(motionPath) {
  if (!Array.isArray(motionPath) || motionPath.length < 2) return null;
  const origin = motionPath[0];
  return motionPath.map((pt) => {
    const dx = Number((pt[0] - origin[0]).toFixed(6));
    const dy = Number((pt[1] - origin[1]).toFixed(6));
    const dz = Number((pt[2] - origin[2]).toFixed(6));
    // Blender Z-up (x, y, z) -> glTF Y-up (x, z, -y)
    return [
      Object.is(dx, -0) ? 0 : dx,
      Object.is(dz, -0) ? 0 : dz,
      Object.is(-dy, -0) ? 0 : -dy,
    ];
  });
}

export function buildSpellerArtifacts({ standaloneOutDir = null } = {}) {
  const rigSpec = loadRigSpec();
  const reviews = JSON.parse(readFileSync(join(REPO_ROOT, 'reviews.json'), 'utf8'));
  const slots = discoverSlots();
  if (slots.length === 0) {
    throw new Error('No pose slots found under poses/*/');
  }

  const indexEntries = [];
  const letters = {};
  const poseQuaternions = {
    NEUTRAL: poseFrameToGltfQuatMap(rigSpec.neutral_hand, rigSpec),
  };
  const poseMotionPaths = {};
  let baseGltf = null;

  for (const slot of slots) {
    const dir = join(REPO_ROOT, 'poses', slot);
    const poseText = readFileSync(join(dir, 'pose.json'), 'utf8');
    const partText = readFileSync(join(dir, 'part.json'), 'utf8');
    const gltfPath = join(dir, 'part.gltf');
    const hasGltf = existsSync(gltfPath);
    const gltfText = hasGltf ? readFileSync(gltfPath, 'utf8') : null;
    const gltf = hasGltf ? JSON.parse(gltfText) : null;

    const check = verifyPoseBundle({
      itemId: slot,
      files: [
        { rel: 'pose.json', text: poseText, bytes: Buffer.byteLength(poseText, 'utf8') },
        { rel: 'part.json', text: partText, bytes: Buffer.byteLength(partText, 'utf8') },
      ],
      rigSpec,
    });
    if (!check.accepted) {
      throw new Error(`Slot '${slot}' failed verifyPoseBundle: ${check.reason}`);
    }

    const poseDoc = JSON.parse(poseText);
    const { apexFrame, pose: apexPose } = getApexPoseFrame(poseDoc);
    const L = check.meta.letter;
    const computedQuats = poseFrameToGltfQuatMap(apexPose, rigSpec);

    if (gltf) {
      if (!baseGltf) {
        // Strip animation tracks from the base rig glTF to keep speller-bundle compact
        baseGltf = { ...gltf };
        delete baseGltf.animations;
      }
      // Cross-check pure-Node apex quaternions against baked glTF apex animation frame
      const gltfApexQuats = extractGltfQuatMapAtSample(gltf, apexFrame - 1);
      const { maxDiff, worstJoint } = maxQuatMapComponentDiff(computedQuats, gltfApexQuats);
      if (maxDiff > 0.002) {
        throw new Error(
          `Slot '${slot}' pure-Node apex quaternion mismatch vs part.gltf at frame ${apexFrame} on ${worstJoint} (maxDiff=${maxDiff.toFixed(6)})`,
        );
      }
    }

    poseQuaternions[L] = computedQuats;
    const gltfMotionPath = convertMotionPathToGltf(poseDoc.motion_path);
    if (gltfMotionPath) {
      poseMotionPaths[L] = gltfMotionPath;
    }

    const review = reviews.letters?.[L] || { status: 'machine-checked', signer_reviewed: false };
    letters[L] = {
      slot,
      letter: L,
      handle: check.meta.handle,
      licence: check.meta.licence,
      attested_original: check.meta.attested_original,
      note: check.meta.note,
      fk_confidence: check.stats.fk_confidence,
      fk_fit: check.stats.fk_fit,
      worst_penetration_mm: check.stats.worst_penetration_mm,
      review_status: review.signer_reviewed ? 'signer-reviewed' : 'machine-checked',
      signer_reviewed: Boolean(review.signer_reviewed),
      motion_path: gltfMotionPath,
      pose_sha256: sha256(poseText),
      gltf_sha256: gltfText ? sha256(gltfText) : null,
      gltf_bytes: gltfText ? Buffer.byteLength(gltfText, 'utf8') : 0,
    };

    indexEntries.push({
      slot,
      letter: L,
      handle: check.meta.handle,
      licence: check.meta.licence,
      attested_original: true,
      review_status: letters[L].review_status,
      signer_reviewed: letters[L].signer_reviewed,
      pose_url: `poses/${slot}/pose.json`,
      part_url: `poses/${slot}/part.json`,
      gltf_url: hasGltf ? `poses/${slot}/part.gltf` : null,
      pose_sha256: letters[L].pose_sha256,
      gltf_sha256: letters[L].gltf_sha256,
      fk_confidence: check.stats.fk_confidence,
    });
  }

  if (!baseGltf) {
    const existingBundlePath = join(REPO_ROOT, 'poses', 'speller-bundle.json');
    if (existsSync(existingBundlePath)) {
      const existing = JSON.parse(readFileSync(existingBundlePath, 'utf8'));
      baseGltf = existing.baseGltf || null;
    }
  }
  if (!baseGltf) {
    throw new Error('Could not locate base hand rig glTF from any pose slot or existing bundle');
  }

  const indexDoc = {
    version: 1,
    project: 'fingerspelling-asl',
    archetype: 'pose-set',
    licence: 'CC0-1.0',
    public_release_blocked: true,
    signer_review_required: true,
    count: indexEntries.length,
    pieces: indexEntries,
  };
  writeFileSync(join(REPO_ROOT, 'poses', 'index.json'), JSON.stringify(indexDoc, null, 2) + '\n', 'utf8');

  const bundleDoc = {
    version: 1,
    jointNames: [...JOINT_NAMES],
    letters,
    reviews,
    poseQuaternions,
    poseMotionPaths,
    baseGltf,
  };
  writeFileSync(join(REPO_ROOT, 'poses', 'speller-bundle.json'), JSON.stringify(bundleDoc) + '\n', 'utf8');
  console.log(`WROTE poses/index.json (${indexEntries.length} pieces) and poses/speller-bundle.json`);

  if (standaloneOutDir) {
    mkdirSync(standaloneOutDir, { recursive: true });
    copyFileSync(join(REPO_ROOT, 'reviews.json'), join(standaloneOutDir, 'reviews.json'));
    copyFileSync(join(REPO_ROOT, 'poses', 'index.json'), join(standaloneOutDir, 'poses-index.json'));
    for (const slot of slots) {
      const dst = join(standaloneOutDir, 'poses', slot);
      mkdirSync(dst, { recursive: true });
      copyFileSync(join(REPO_ROOT, 'poses', slot, 'pose.json'), join(dst, 'pose.json'));
      copyFileSync(join(REPO_ROOT, 'poses', slot, 'part.json'), join(dst, 'part.json'));
      const gltfSrc = join(REPO_ROOT, 'poses', slot, 'part.gltf');
      if (existsSync(gltfSrc)) {
        copyFileSync(gltfSrc, join(dst, 'part.gltf'));
      }
    }

    let html = readFileSync(join(REPO_ROOT, 'index.html'), 'utf8');
    // The share/save tools need src/share.js, which this single-file export does not carry.
    html = html.replace(/[ \t]*<!-- share-tools:start -->[\s\S]*?<!-- share-tools:end -->\n?/, '');
    const threeSrc = readFileSync(join(REPO_ROOT, 'vendor', 'three.mjs'), 'utf8');
    const spellerSrc = readFileSync(join(REPO_ROOT, 'src', 'speller.js'), 'utf8');

    const backdropSrc = readFileSync(join(REPO_ROOT, 'src', 'backdrop.js'), 'utf8');
    const safeJson = JSON.stringify(bundleDoc).replace(/<\//g, '<\\/');
    // file:// cannot resolve a sibling scene module. Include both in the same scope.
    const spellerBody = [backdropSrc, spellerSrc].join('\n')
      .replace(/import \{ lightStage, softbox \} from '\.\/backdrop\.js';/, '')
      .replace(/import \* as THREE from '\.\.\/vendor\/three\.mjs';/g, '')
      .replace(/export async function mountWordSpeller/, 'async function mountWordSpeller');

    const safeThreeB64 = Buffer.from(threeSrc, 'utf8').toString('base64');
    const standaloneScript = `
  <script id="speller-inline-data" type="application/json">${safeJson}</script>
  <script id="three-b64" type="text/plain">${safeThreeB64}</script>
  <script type="module">
    const b64 = document.getElementById('three-b64').textContent.trim();
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const threeUrl = URL.createObjectURL(new Blob([bytes], { type: 'text/javascript' }));
    const THREE = await import(threeUrl);

    ${spellerBody}

    const data = JSON.parse(document.getElementById('speller-inline-data').textContent);
    const canvas = document.getElementById('viewport');
    const wordInput = document.getElementById('word-input');
    const warnLine = document.getElementById('warn-line');
    const hudLetter = document.getElementById('hud-letter');
    const hudMaker = document.getElementById('hud-maker');
    const hudMeta = document.getElementById('hud-meta');
    const hudBadge = document.getElementById('hud-badge');
    const wordTape = document.getElementById('word-tape');
    const letterGrid = document.getElementById('letter-grid');
    const playBtn = document.getElementById('play-btn');
    const mirrorBtn = document.getElementById('mirror-btn');
    const handTag = document.getElementById('hand-tag');
    const mobileHandHint = document.getElementById('mobile-hand-hint');
    const speedRange = document.getElementById('speed-range');
    const speedVal = document.getElementById('speed-val');
    const statsBox = document.getElementById('stats-box');

    const availableLetters = Object.keys(data.letters).sort((a, b) => {
      const ad = /^[0-9]$/.test(a) ? 1 : 0;
      const bd = /^[0-9]$/.test(b) ? 1 : 0;
      return ad - bd || a.localeCompare(b);
    });
    const availLettersText = document.getElementById('avail-letters-text');
    const bannerSlots = document.getElementById('banner-slots');
    const slotSummary = availableLetters.length === 36 ? 'A–Z, 0–9' : availableLetters.join(', ');
    if (availLettersText) availLettersText.textContent = slotSummary;
    if (bannerSlots) bannerSlots.textContent = '(' + availableLetters.length + ' of 36 slots: ' + slotSummary + ')';
    const isHttp = location.protocol === 'http:' || location.protocol === 'https:';
    function escapeHtml(value) {
      return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }
    const letterButtons = new Map();
    for (const L of availableLetters) {
      const info = data.letters[L];
      const btn = document.createElement('button');
      btn.className = 'letter-btn';
      if (info.motion_path) btn.title = 'Inspect ' + L + ' and trace the fingertip motion';
      btn.innerHTML = '<strong>' + escapeHtml(L) + '</strong><span>' + Math.round((info.fk_confidence || 0) * 100) + '% FK</span>';
      btn.addEventListener('click', () => {
        wordInput.value = L;
        speller.holdSingleLetter(L);
      });
      letterGrid.appendChild(btn);
      letterButtons.set(L, btn);
    }

    function renderUI(s) {
      const L = s.activeLetter || '—';
      hudLetter.textContent = L;
      if (s.meta) {
        hudMaker.textContent = s.meta.handle;
        hudMeta.textContent = s.meta.licence + ' · attested_original · FK ' + (s.meta.fk_confidence * 100).toFixed(1) + '%';
        const slot = s.meta.slot;
        const safeSlot = escapeHtml(encodeURIComponent(String(slot ?? '')));
        const assetLinks = isHttp
          ? '<div style="margin-top:8px;display:flex;flex-wrap:wrap;gap:8px;">' +
            '<a rel="ar" href="poses/' + safeSlot + '/part.usdz" style="color:#d6b070;font-weight:600;text-decoration:underline;">View in AR (.usdz)<img src="thumbs/' + safeSlot + '.jpg" alt="" style="display:none"/></a>' +
            '<a href="poses/' + safeSlot + '/part.glb" download style="color:#98a2b3;">part.glb</a>' +
            '<a href="poses/' + safeSlot + '/part.gltf" download style="color:#98a2b3;">part.gltf</a>' +
            '<a href="poses/' + safeSlot + '/pose.json" download style="color:#98a2b3;">pose.json</a>' +
            '<a href="catalog.json" style="color:#98a2b3;">catalog.json</a>' +
            '</div>'
          : '';
        statsBox.innerHTML =
          '<div><strong>Slot ' + escapeHtml(slot) + ' (Letter ' + escapeHtml(L) + ')</strong> — ' + escapeHtml(s.meta.note) + '</div>' +
          '<div style="margin-top:6px;">FK 21-landmark confidence: <strong>' + (s.meta.fk_confidence * 100).toFixed(1) + '%</strong> · ' +
          'Max capsule penetration: <strong>' + s.meta.worst_penetration_mm.toFixed(2) + ' mm</strong><br/>' +
          'Review ledger (<code>reviews.json</code>): <strong>' + (s.review?.signer_reviewed ? 'signer-reviewed' : 'machine-checked') + '</strong></div>' +
          assetLinks;
      }
      const reviewed = Boolean(s.review?.signer_reviewed);
      hudBadge.className = 'badge ' + (reviewed ? 'reviewed' : 'machine');
      hudBadge.textContent = reviewed ? '✓ signer-reviewed (' + s.review.reviewer + ')' : '● machine-checked (awaiting Deaf signer review)';

      warnLine.textContent = s.unsupported.length
        ? 'Skipped unbuilt letters: ' + s.unsupported.join(', ') + ' (available: ' + availableLetters.join(', ') + ')'
        : '';

      wordTape.innerHTML = '';
      s.tokens.forEach((ch, idx) => {
        const el = document.createElement('div');
        el.className = 'tape-char' + (idx === s.activeIndex && s.phase !== 'rest' ? ' active' : '');
        el.textContent = ch;
        wordTape.appendChild(el);
      });

      for (const [k, btn] of letterButtons.entries()) {
        btn.classList.toggle('active', k === L);
      }

      playBtn.textContent = s.playing ? 'Pause' : 'Play';
      playBtn.classList.toggle('on', s.playing);
      mirrorBtn.textContent = s.mirrored ? 'Mirror: Left Hand' : 'Mirror: Right Hand';
      mirrorBtn.classList.toggle('on', s.mirrored);
      const handLabel = (s.mirrored ? 'Left Hand (Mirrored)' : 'Right Hand') + ' · Drag to orbit · Scroll to zoom';
      handTag.textContent = handLabel;
      if (mobileHandHint) mobileHandHint.textContent = handLabel;
      speedVal.textContent = s.speed.toFixed(1) + '×';
    }

    const speller = await mountWordSpeller({ canvas, data, onStateChange: renderUI });

    document.getElementById('spell-btn').addEventListener('click', () => speller.setWord(wordInput.value, { autoPlay: true }));
    wordInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') speller.setWord(wordInput.value, { autoPlay: true });
    });
    document.querySelectorAll('#word-chips .chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        wordInput.value = chip.dataset.word;
        speller.setWord(chip.dataset.word, { autoPlay: true });
      });
    });
    playBtn.addEventListener('click', () => speller.setPlaying(!playBtn.classList.contains('on')));
    mirrorBtn.addEventListener('click', () => speller.setMirrored(!mirrorBtn.classList.contains('on')));
    speedRange.addEventListener('input', () => speller.setSpeed(speedRange.value));
    document.querySelectorAll('#cam-pills button').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#cam-pills button').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        speller.setCameraPreset(btn.dataset.cam);
      });
    });
  </script>
</body>
</html>`;

    const marker = '  <!-- Optional inline data block populated in standalone export';
    const idx = html.indexOf(marker);
    if (idx === -1) throw new Error('Could not find inline data marker in index.html');
    const standaloneHtml = html.slice(0, idx) + standaloneScript + '\n';
    const outPath = join(standaloneOutDir, 'speller.html');
    writeFileSync(outPath, standaloneHtml, 'utf8');
    console.log(`WROTE standalone zero-CORS ${outPath} (${(Buffer.byteLength(standaloneHtml) / 1024).toFixed(0)} KiB)`);
  }
}

function isMainModule(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(metaUrl));
  } catch {
    return resolve(process.argv[1]) === fileURLToPath(metaUrl);
  }
}

if (isMainModule(import.meta.url)) {
  const outIdx = process.argv.indexOf('--standalone-dir');
  const standaloneOutDir = outIdx >= 0 ? process.argv[outIdx + 1] : null;
  buildSpellerArtifacts({ standaloneOutDir });
}
