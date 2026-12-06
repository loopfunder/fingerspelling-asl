import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyPoseBundle } from '../tools/desk-check/pose-part.mjs';
import {
  JOINT_NAMES,
  checkCapsuleInterpenetration,
  getApexPoseFrame,
  interpolatePoseFrame,
  loadRigSpec,
  poseFrameToGltfQuatMap,
  quaternionAngleDeg,
} from '../tools/desk-check/lib/hand-fk.mjs';
import { extractGltfQuatMapAtSample } from '../tools/build-speller-bundle.mjs';
import { runPrGate } from '../tools/desk-check/pr-gate.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const ALL_SLOTS = [...'abcdefghijklmnopqrstuvwxyz', ...'0123456789'];
const ALL_LETTERS = ALL_SLOTS.map((s) => s.toUpperCase());

test('all 36 poses (A-Z, 0-9) pass deterministic sandbox gate', () => {
  const rigSpec = loadRigSpec();
  for (const slot of ALL_SLOTS) {
    const dir = join(REPO_ROOT, 'poses', slot);
    const poseText = readFileSync(join(dir, 'pose.json'), 'utf8');
    const partText = readFileSync(join(dir, 'part.json'), 'utf8');
    const res = verifyPoseBundle({
      itemId: slot,
      files: [
        { rel: 'pose.json', text: poseText, bytes: Buffer.byteLength(poseText, 'utf8') },
        { rel: 'part.json', text: partText, bytes: Buffer.byteLength(partText, 'utf8') },
      ],
      rigSpec,
    });
    assert.equal(res.accepted, true, `slot ${slot} rejected: ${res.reason}`);
    assert.equal(res.meta.licence, 'CC0-1.0');
    assert.equal(res.meta.attested_original, true);
    assert.ok(res.stats.fk_confidence >= 0.70, `slot ${slot} low FK confidence ${res.stats.fk_confidence}`);
  }
});

test('all 36 poses maintain <= 4.50 mm capsule penetration across every integer frame and keyframe subframes', () => {
  const rigSpec = loadRigSpec();
  const subframeTs = [0.2, 0.25, 0.4, 0.5, 0.6, 0.75, 0.8, 0.85, 0.9, 1];
  for (const slot of ALL_SLOTS) {
    const pose = JSON.parse(readFileSync(join(REPO_ROOT, 'poses', slot, 'pose.json'), 'utf8'));
    const kfs = [...pose.keyframes].sort((a, b) => a.frame - b.frame);
    const evalAt = (frameNum) => {
      for (let i = 0; i < kfs.length - 1; i++) {
        if (kfs[i].frame <= frameNum && kfs[i + 1].frame >= frameNum) {
          const t = kfs[i + 1].frame === kfs[i].frame ? 0 : (frameNum - kfs[i].frame) / (kfs[i + 1].frame - kfs[i].frame);
          return interpolatePoseFrame(kfs[i], kfs[i + 1], t);
        }
      }
      return kfs[0];
    };
    for (let f = 1; f <= pose.frame_count; f++) {
      const col = checkCapsuleInterpenetration(evalAt(f), rigSpec);
      assert.equal(col.ok, true, `slot ${slot} frame ${f} penetration ${(col.worstPenetration_m * 1000).toFixed(2)}mm (${col.worstPair})`);
      assert.ok(col.worstPenetration_m <= 0.0045, `slot ${slot} frame ${f} > 4.50mm`);
    }
    for (let i = 0; i < kfs.length - 1; i++) {
      for (const t of subframeTs) {
        const subCol = checkCapsuleInterpenetration(interpolatePoseFrame(kfs[i], kfs[i + 1], t), rigSpec);
        assert.equal(subCol.ok, true, `slot ${slot} subframe ${kfs[i].frame}->${kfs[i + 1].frame} t=${t} penetration ${(subCol.worstPenetration_m * 1000).toFixed(2)}mm (${subCol.worstPair})`);
        assert.ok(subCol.worstPenetration_m <= 0.0045, `slot ${slot} subframe ${kfs[i].frame}->${kfs[i + 1].frame} t=${t} > 4.50mm`);
      }
    }
  }
});

test('all 36 built part.gltf, contact sheets, and thumbnails exist with zero external URIs', () => {
  for (const slot of ALL_SLOTS) {
    const L = slot.toUpperCase();
    const gltfPath = join(REPO_ROOT, 'poses', slot, 'part.gltf');
    assert.equal(existsSync(gltfPath), true, `missing ${gltfPath}`);
    const doc = JSON.parse(readFileSync(gltfPath, 'utf8'));
    assert.equal(doc.asset?.version, '2.0');
    assert.ok(Array.isArray(doc.buffers) && doc.buffers.length === 1);
    assert.ok(doc.buffers[0].uri.startsWith('data:application/octet-stream;base64,'));
    for (const img of doc.images || []) {
      if (img.uri) assert.ok(img.uri.startsWith('data:'), `external image URI in ${slot}`);
    }
    assert.ok((doc.animations || []).length >= 1, `missing animation clip in ${slot}`);

    assert.equal(existsSync(join(REPO_ROOT, 'thumbs', `${slot}.jpg`)), true, `missing thumbs/${slot}.jpg`);
    assert.equal(existsSync(join(REPO_ROOT, 'thumbs', `${slot}.svg`)), true, `missing thumbs/${slot}.svg`);
    assert.equal(existsSync(join(REPO_ROOT, 'renders', 'contacts', `contact-${L}.png`)), true, `missing contact-${L}.png`);
    assert.equal(existsSync(join(REPO_ROOT, 'desk', 'items', `${slot}.json`)), true, `missing desk/items/${slot}.json`);
  }
});

test('reviews.json, poses/index.json, and desk/project.json keep all 36 slots badged machine-checked', () => {
  const project = JSON.parse(readFileSync(join(REPO_ROOT, 'desk', 'project.json'), 'utf8'));
  assert.equal(project.review_status, 'machine-checked');
  assert.equal(project.signer_review_required, true);
  assert.equal(project.full_set_slot_count, 36);

  const reviews = JSON.parse(readFileSync(join(REPO_ROOT, 'reviews.json'), 'utf8'));
  assert.equal(Object.keys(reviews.letters).length, 36);
  for (const L of ALL_LETTERS) {
    assert.ok(reviews.letters[L], `missing reviews.letters.${L}`);
    assert.equal(reviews.letters[L].signer_reviewed, false);
    assert.equal(reviews.letters[L].status, 'machine-checked');
  }

  const indexDoc = JSON.parse(readFileSync(join(REPO_ROOT, 'poses', 'index.json'), 'utf8'));
  assert.equal(indexDoc.count, 36);
  assert.equal(indexDoc.public_release_blocked, true);
  assert.equal(indexDoc.signer_review_required, true);
});

test('hand_rig.py and contributor docs expose zero letter-named presets', () => {
  const forbidden = ['FIST_A', 'FLAT_B', 'C_CURVE', 'L_SHAPE', 'Y_HORNS', 'HANDSHAPES'];
  const files = [
    join(REPO_ROOT, 'tools', 'rig', 'hand_rig.py'),
    join(REPO_ROOT, 'docs', 'FORMAT.md'),
    join(REPO_ROOT, 'CONTRIBUTING.md'),
  ];
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    for (const tok of forbidden) {
      assert.equal(text.includes(tok), false, `Forbidden preset token '${tok}' found in ${f}`);
    }
  }
});

test('speller.js uses only THREE symbols exported by vendor/three.mjs', async () => {
  const THREE = await import(new URL('../vendor/three.mjs', import.meta.url));
  const src = readFileSync(join(REPO_ROOT, 'src', 'speller.js'), 'utf8');
  const used = [...new Set([...src.matchAll(/THREE\.([A-Za-z0-9_]+)/g)].map((m) => m[1]))];
  const missing = used.filter((sym) => !(sym in THREE));
  assert.deepEqual(missing, [], `Missing vendored Three.js exports: ${missing.join(', ')}`);
});

test('speller-bundle.json has distinct non-neutral apex quaternions across all 36 slots matching glTF apex frames', () => {
  const bundle = JSON.parse(readFileSync(join(REPO_ROOT, 'poses', 'speller-bundle.json'), 'utf8'));
  const rigSpec = loadRigSpec();

  assert.ok(bundle.poseQuaternions?.NEUTRAL, 'missing NEUTRAL quaternions');
  for (const key of ['NEUTRAL', ...ALL_LETTERS]) {
    const qMap = bundle.poseQuaternions[key];
    assert.ok(qMap, `missing poseQuaternions.${key}`);
    for (const jn of JOINT_NAMES) {
      const q = qMap[jn];
      assert.ok(Array.isArray(q) && q.length === 4, `invalid quat for ${key}.${jn}`);
      const len = Math.hypot(q[0], q[1], q[2], q[3]);
      assert.ok(Math.abs(len - 1) < 1e-4, `non-unit quat for ${key}.${jn}: len=${len}`);
    }
  }

  // Dynamic letters J and Z must expose converted motion paths
  assert.ok(Array.isArray(bundle.poseMotionPaths?.J) && bundle.poseMotionPaths.J.length >= 3, 'missing J motionPath');
  assert.ok(Array.isArray(bundle.poseMotionPaths?.Z) && bundle.poseMotionPaths.Z.length >= 3, 'missing Z motionPath');

  function maxPoseDiffDeg(keyA, keyB) {
    let maxDeg = 0;
    for (const jn of JOINT_NAMES) {
      const deg = quaternionAngleDeg(bundle.poseQuaternions[keyA][jn], bundle.poseQuaternions[keyB][jn]);
      if (deg > maxDeg) maxDeg = deg;
    }
    return maxDeg;
  }

  // Every pose must differ substantially from NEUTRAL (> 25 deg)
  for (const L of ALL_LETTERS) {
    const diff = maxPoseDiffDeg('NEUTRAL', L);
    assert.ok(diff > 25, `Pose ${L} too close to NEUTRAL (max diff ${diff.toFixed(2)} deg <= 25 deg)`);
  }

  // Every distinct pair of poses must differ substantially (> 25 deg)
  for (let i = 0; i < ALL_LETTERS.length; i++) {
    for (let j = i + 1; j < ALL_LETTERS.length; j++) {
      const a = ALL_LETTERS[i];
      const b = ALL_LETTERS[j];
      const diff = maxPoseDiffDeg(a, b);
      assert.ok(diff > 25, `Poses ${a} and ${b} too close (max diff ${diff.toFixed(2)} deg <= 25 deg)`);
    }
  }

  // Pure-Node apex quaternions must match baked glTF apex animation frames for all 36 slots
  for (const slot of ALL_SLOTS) {
    const poseDoc = JSON.parse(readFileSync(join(REPO_ROOT, 'poses', slot, 'pose.json'), 'utf8'));
    const gltf = JSON.parse(readFileSync(join(REPO_ROOT, 'poses', slot, 'part.gltf'), 'utf8'));
    const { apexFrame, pose } = getApexPoseFrame(poseDoc);
    const pureQuats = poseFrameToGltfQuatMap(pose, rigSpec);
    const gltfQuats = extractGltfQuatMapAtSample(gltf, apexFrame - 1);
    const L = poseDoc.letter;

    for (const jn of JOINT_NAMES) {
      const a = pureQuats[jn];
      const b = gltfQuats[jn];
      const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
      const s = dot < 0 ? -1 : 1;
      for (let k = 0; k < 4; k++) {
        assert.ok(
          Math.abs(a[k] - b[k] * s) < 1e-3,
          `Slot ${slot} ${jn}[${k}] pure-Node vs glTF mismatch: ${a[k]} vs ${b[k] * s}`,
        );
      }
      assert.deepEqual(bundle.poseQuaternions[L][jn], pureQuats[jn], `Bundle ${L}.${jn} out of sync with pure-Node apex quat`);
    }
  }
});

test('favicon, Open Graph / Twitter metadata, and Desk contract are wired', () => {
  assert.equal(existsSync(join(REPO_ROOT, 'favicon.svg')), true, 'missing favicon.svg');
  const html = readFileSync(join(REPO_ROOT, 'index.html'), 'utf8');
  for (const needle of [
    'href="./favicon.svg"',
    'rel="canonical"',
    'property="og:title"',
    'property="og:description"',
    'property="og:image"',
    'name="twitter:card"',
    'summary_large_image',
    'MACHINE-CHECKED · PENDING FLUENT DEAF SIGNER REVIEW',
  ]) {
    assert.ok(html.includes(needle), `index.html missing ${needle}`);
  }

  const project = JSON.parse(readFileSync(join(REPO_ROOT, 'desk', 'project.json'), 'utf8'));
  assert.equal(project.check_name, 'desk-check');
  assert.equal(project.desk_bot_id, 363262555);
  assert.ok(Array.isArray(project.slots) && project.slots.length >= 1);
  assert.ok(Array.isArray(project.protected) && project.protected.includes('tools/**'));
  assert.ok(existsSync(join(REPO_ROOT, '.github', 'workflows', 'desk-check.yml')));
  assert.ok(existsSync(join(REPO_ROOT, '.github', 'workflows', 'rebuild-speller.yml')));
});

test('pr-gate accepts valid pose-only PRs and rejects protected paths, extra files, and symlinks', () => {
  const work = mkdtempSync(join(tmpdir(), 'fingerspelling-gate-'));
  try {
    const repoDir = join(work, 'repo');
    const baseDir = join(work, 'base');
    cpSync(REPO_ROOT, repoDir, {
      recursive: true,
      filter: (src) => !src.includes(`${join(REPO_ROOT, '.git')}`),
    });
    cpSync(repoDir, baseDir, { recursive: true });

    const git = (...args) =>
      execFileSync('git', ['-C', repoDir, ...args], {
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 'test@example.com',
          GIT_COMMITTER_NAME: 'Test',
          GIT_COMMITTER_EMAIL: 'test@example.com',
        },
        encoding: 'utf8',
      }).trim();

    git('init', '-q');
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    const baseSha = git('rev-parse', 'HEAD');

    // 1. Valid pose update on slot a
    const partPath = join(repoDir, 'poses', 'a', 'part.json');
    const partDoc = JSON.parse(readFileSync(partPath, 'utf8'));
    partDoc.note = 'Updated valid CC0 note for slot A.';
    writeFileSync(partPath, JSON.stringify(partDoc, null, 2) + '\n', 'utf8');
    git('add', 'poses/a/part.json');
    git('commit', '-q', '-m', 'valid pose update');
    const validSha = git('rev-parse', 'HEAD');

    const okRes = runPrGate({
      repo: repoDir,
      baseSha,
      targetSha: validSha,
      baseDir,
      projectPath: join(baseDir, 'desk', 'project.json'),
    });
    assert.equal(okRes.accepted, true);
    assert.deepEqual(okRes.slots, ['a']);

    // 2. Reject protected file edit (index.html)
    git('checkout', '-q', baseSha);
    writeFileSync(join(repoDir, 'index.html'), '<!-- tampered -->\n', 'utf8');
    git('add', 'index.html');
    git('commit', '-q', '-m', 'tamper index');
    const badProtectedSha = git('rev-parse', 'HEAD');
    const rejProtected = runPrGate({
      repo: repoDir,
      baseSha,
      targetSha: badProtectedSha,
      baseDir,
      projectPath: join(baseDir, 'desk', 'project.json'),
    });
    assert.equal(rejProtected.accepted, false);
    assert.match(rejProtected.reason, /outside allowed pose slots/);

    // 3. Reject symlink replacing existing pose file (status T) AND newly added symlink (mode 120000)
    git('checkout', '-q', baseSha);
    rmSync(join(repoDir, 'poses', 'a', 'pose.json'));
    symlinkSync('../b/pose.json', join(repoDir, 'poses', 'a', 'pose.json'));
    git('add', 'poses/a/pose.json');
    git('commit', '-q', '-m', 'symlink replace attack');
    const badSymlinkReplaceSha = git('rev-parse', 'HEAD');
    const rejSymlinkReplace = runPrGate({
      repo: repoDir,
      baseSha,
      targetSha: badSymlinkReplaceSha,
      baseDir,
      projectPath: join(baseDir, 'desk', 'project.json'),
    });
    assert.equal(rejSymlinkReplace.accepted, false);
    assert.match(rejSymlinkReplace.reason, /disallowed change status 'T'|120000|symlinks/);

    git('checkout', '-q', baseSha);
    const badSlotDir = join(repoDir, 'poses', 'd');
    rmSync(join(badSlotDir, 'pose.json'));
    symlinkSync('../a/pose.json', join(badSlotDir, 'pose.json'));
    git('add', 'poses/d/pose.json');
    git('commit', '-q', '-m', 'symlink replace d attack');
    const badSymlinkAddSha = git('rev-parse', 'HEAD');
    const rejSymlinkAdd = runPrGate({
      repo: repoDir,
      baseSha,
      targetSha: badSymlinkAddSha,
      baseDir,
      projectPath: join(baseDir, 'desk', 'project.json'),
    });
    assert.equal(rejSymlinkAdd.accepted, false);
    assert.match(rejSymlinkAdd.reason, /disallowed change status 'T'|120000|symlinks/);

    // 4. Reject extra non-pose file inside slot (part.gltf)
    git('checkout', '-q', baseSha);
    writeFileSync(join(repoDir, 'poses', 'a', 'part.gltf'), '{"modified":true}\n', 'utf8');
    git('add', 'poses/a/part.gltf');
    git('commit', '-q', '-m', 'mesh file in PR');
    const badMeshSha = git('rev-parse', 'HEAD');
    const rejMesh = runPrGate({
      repo: repoDir,
      baseSha,
      targetSha: badMeshSha,
      baseDir,
      projectPath: join(baseDir, 'desk', 'project.json'),
    });
    assert.equal(rejMesh.accepted, false);
    assert.match(rejMesh.reason, /outside allowed pose slots/);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
