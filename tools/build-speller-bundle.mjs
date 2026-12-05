#!/usr/bin/env node
// Builds poses/index.json and poses/speller-bundle.json from the 5 verified poses + built glTFs,
// and optionally exports a zero-CORS standalone speller.html (works identically on file:// and http://).
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyPoseBundle } from './desk-check/pose-part.mjs';
import { loadRigSpec } from './desk-check/lib/hand-fk.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');

const SLOTS = ['a', 'b', 'c', 'l', 'y'];
const JOINT_NAMES = [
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
];

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function decodeBuffer(gltf) {
  const uri = gltf.buffers[0].uri;
  return Buffer.from(uri.split(',')[1], 'base64');
}

function readQuatAtFrame0(gltf, nodeIdx) {
  const anim = gltf.animations?.[0];
  if (!anim) return null;
  const ch = anim.channels.find((c) => c.target.node === nodeIdx && c.target.path === 'rotation');
  if (!ch) return null;
  const sampler = anim.samplers[ch.sampler];
  const acc = gltf.accessors[sampler.output];
  const bv = gltf.bufferViews[acc.bufferView];
  const buf = decodeBuffer(gltf);
  const off = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  return [
    Number(buf.readFloatLE(off + 0).toFixed(6)),
    Number(buf.readFloatLE(off + 4).toFixed(6)),
    Number(buf.readFloatLE(off + 8).toFixed(6)),
    Number(buf.readFloatLE(off + 12).toFixed(6)),
  ];
}

function extractQuatMap(gltf, fromFrame0 = false) {
  const map = {};
  const nodeIndexByName = new Map();
  (gltf.nodes || []).forEach((n, idx) => {
    if (n.name) nodeIndexByName.set(n.name, idx);
  });
  for (const jn of JOINT_NAMES) {
    const idx = nodeIndexByName.get(jn);
    if (idx === undefined) {
      map[jn] = [0, 0, 0, 1];
      continue;
    }
    if (fromFrame0) {
      map[jn] = readQuatAtFrame0(gltf, idx) || gltf.nodes[idx].rotation || [0, 0, 0, 1];
    } else {
      map[jn] = (gltf.nodes[idx].rotation || [0, 0, 0, 1]).map((v) => Number(v.toFixed(6)));
    }
  }
  return map;
}

export function buildSpellerArtifacts({ standaloneOutDir = null } = {}) {
  const rigSpec = loadRigSpec();
  const reviews = JSON.parse(readFileSync(join(REPO_ROOT, 'reviews.json'), 'utf8'));

  const indexEntries = [];
  const letters = {};
  const poseQuaternions = {};
  let baseGltf = null;

  for (const slot of SLOTS) {
    const dir = join(REPO_ROOT, 'poses', slot);
    const poseText = readFileSync(join(dir, 'pose.json'), 'utf8');
    const partText = readFileSync(join(dir, 'part.json'), 'utf8');
    const gltfText = readFileSync(join(dir, 'part.gltf'), 'utf8');
    const gltf = JSON.parse(gltfText);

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

    if (!baseGltf) {
      // Strip animation tracks from the base rig glTF to keep speller-bundle compact
      baseGltf = { ...gltf };
      delete baseGltf.animations;
      poseQuaternions.NEUTRAL = extractQuatMap(gltf, true);
    }

    const L = check.meta.letter;
    poseQuaternions[L] = extractQuatMap(gltf, false);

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
      pose_sha256: sha256(poseText),
      gltf_sha256: sha256(gltfText),
      gltf_bytes: Buffer.byteLength(gltfText, 'utf8'),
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
      gltf_url: `poses/${slot}/part.gltf`,
      pose_sha256: letters[L].pose_sha256,
      gltf_sha256: letters[L].gltf_sha256,
      fk_confidence: check.stats.fk_confidence,
    });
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
    jointNames: JOINT_NAMES,
    letters,
    reviews,
    poseQuaternions,
    baseGltf,
  };
  writeFileSync(join(REPO_ROOT, 'poses', 'speller-bundle.json'), JSON.stringify(bundleDoc) + '\n', 'utf8');
  console.log(`WROTE poses/index.json (${indexEntries.length} pieces) and poses/speller-bundle.json`);

  if (standaloneOutDir) {
    mkdirSync(standaloneOutDir, { recursive: true });
    // Copy raw poses + glTFs + reviews.json + vendor right next to speller.html
    copyFileSync(join(REPO_ROOT, 'reviews.json'), join(standaloneOutDir, 'reviews.json'));
    copyFileSync(join(REPO_ROOT, 'poses', 'index.json'), join(standaloneOutDir, 'poses-index.json'));
    for (const slot of SLOTS) {
      const dst = join(standaloneOutDir, 'poses', slot);
      mkdirSync(dst, { recursive: true });
      copyFileSync(join(REPO_ROOT, 'poses', slot, 'pose.json'), join(dst, 'pose.json'));
      copyFileSync(join(REPO_ROOT, 'poses', slot, 'part.json'), join(dst, 'part.json'));
      copyFileSync(join(REPO_ROOT, 'poses', slot, 'part.gltf'), join(dst, 'part.gltf'));
    }

    // Build zero-CORS standalone speller.html by embedding three.mjs (via Blob ES module) + speller.js + bundleDoc
    // Works cleanly when opened directly via file:// OR any HTTP server!
    let html = readFileSync(join(REPO_ROOT, 'index.html'), 'utf8');
    const threeSrc = readFileSync(join(REPO_ROOT, 'vendor', 'three.mjs'), 'utf8');
    const spellerSrc = readFileSync(join(REPO_ROOT, 'src', 'speller.js'), 'utf8');

    const safeJson = JSON.stringify(bundleDoc).replace(/<\//g, '<\\/');
    const spellerBody = spellerSrc
      .replace(/import \* as THREE from '\.\.\/vendor\/three\.mjs';/, '')
      .replace(/export async function mountWordSpeller/, 'async function mountWordSpeller');

    // Replace inline data + module script with self-contained Blob-import bootstrap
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
    const speedRange = document.getElementById('speed-range');
    const speedVal = document.getElementById('speed-val');
    const statsBox = document.getElementById('stats-box');

    const letterButtons = new Map();
    for (const L of Object.keys(data.letters).sort()) {
      const info = data.letters[L];
      const btn = document.createElement('button');
      btn.className = 'letter-btn';
      btn.innerHTML = '<strong>' + L + '</strong><span>' + Math.round((info.fk_confidence || 0) * 100) + '% FK</span>';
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
        statsBox.innerHTML =
          '<div><strong>Slot ' + s.meta.slot + ' (Letter ' + L + ')</strong> — ' + s.meta.note + '</div>' +
          '<div style="margin-top:6px;">FK 21-landmark confidence: <strong>' + (s.meta.fk_confidence * 100).toFixed(1) + '%</strong> · ' +
          'Max capsule penetration: <strong>' + s.meta.worst_penetration_mm.toFixed(2) + ' mm</strong><br/>' +
          'Review ledger (<code>reviews.json</code>): <strong>' + (s.review?.signer_reviewed ? 'signer-reviewed' : 'machine-checked') + '</strong></div>';
      }
      const reviewed = Boolean(s.review?.signer_reviewed);
      hudBadge.className = 'badge ' + (reviewed ? 'reviewed' : 'machine');
      hudBadge.textContent = reviewed ? '✓ signer-reviewed (' + s.review.reviewer + ')' : '● machine-checked (awaiting Deaf signer review)';

      warnLine.textContent = s.unsupported.length
        ? 'Skipped unbuilt letters in 5-letter sample: ' + s.unsupported.join(', ') + ' (available: A, B, C, L, Y)'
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
      handTag.textContent = (s.mirrored ? 'Left Hand (Mirrored)' : 'Right Hand') + ' · Drag to orbit · Scroll to zoom';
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

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outIdx = process.argv.indexOf('--standalone-dir');
  const standaloneOutDir = outIdx >= 0 ? process.argv[outIdx + 1] : null;
  buildSpellerArtifacts({ standaloneOutDir });
}
