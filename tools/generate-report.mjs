#!/usr/bin/env node
// Generates report.json from live sandbox checks + MediaPipe jury results + index.json
// and copies all owner-review artifacts into the target artifacts directory.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyPoseBundle } from './desk-check/pose-part.mjs';
import { loadRigSpec } from './desk-check/lib/hand-fk.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const outDir = process.argv[2];
if (!outDir) {
  console.error('Usage: node tools/generate-report.mjs <artifact-samples-dir>');
  process.exit(1);
}

const rigSpec = loadRigSpec();
const juryPath = join(REPO_ROOT, 'renders', 'readback', 'jury-results.json');
const jury = existsSync(juryPath) ? JSON.parse(readFileSync(juryPath, 'utf8')) : { summary: { alabaster: { detected: 0, total: 0 }, skin: { detected: 0, total: 0 } }, results: { alabaster: {}, skin: {} } };
const reviews = JSON.parse(readFileSync(join(REPO_ROOT, 'reviews.json'), 'utf8'));
const indexDoc = JSON.parse(readFileSync(join(REPO_ROOT, 'poses', 'index.json'), 'utf8'));

const SLOTS = readdirSync(join(REPO_ROOT, 'poses'))
  .filter((name) => /^[a-z0-9]$/.test(name) && statSync(join(REPO_ROOT, 'poses', name)).isDirectory() && existsSync(join(REPO_ROOT, 'poses', name, 'pose.json')))
  .sort((a, b) => {
    const ad = /^[0-9]$/.test(a) ? 1 : 0;
    const bd = /^[0-9]$/.test(b) ? 1 : 0;
    return ad - bd || a.localeCompare(b);
  });

const sandboxChecks = {};
for (const slot of SLOTS) {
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
  const L = slot.toUpperCase();
  sandboxChecks[L] = {
    slot,
    accepted: res.accepted,
    licence: res.meta.licence,
    handle: res.meta.handle,
    attested_original: res.meta.attested_original,
    stats: res.stats,
    runner_up: res.classification.runnerUp,
    runner_up_confidence: res.classification.runnerUpConfidence,
    review_status: reviews.letters[L]?.status ?? 'machine-checked',
    signer_reviewed: Boolean(reviews.letters[L]?.signer_reviewed),
  };
}

const report = {
  generated_at: new Date().toISOString(),
  project: 'fingerspelling-asl',
  archetype: 'pose-set',
  visibility: 'public',
  open_on_live_desk: true,
  public_posting_blocked_until: 'fluent Deaf signer review recorded in reviews.json',
  repo: 'loopfunder/fingerspelling-asl',
  sample_letters: SLOTS.map((s) => s.toUpperCase()),
  licence_policy: {
    data: 'CC0-1.0',
    code: 'Apache-2.0',
    allowed_licences: ['CC0-1.0'],
    require_attested_original: true,
    letter_presets_exposed: false,
  },
  tests: {
    sandbox_gate_passed: Object.values(sandboxChecks).filter((c) => c.accepted).length,
    sandbox_gate_total: SLOTS.length,
  },
  dataset_licence_audit: {
    verdict: 'no_clean_cc0_mit_apache_isolated_dataset_cleared',
    classifier_used: 'licence-free deterministic 21-landmark geometric classifier (tools/desk-check/lib/asl-classifier.mjs)',
    readback_detector: {
      name: 'MediaPipe HandLandmarker',
      version: jury.mediapipe_version ?? null,
      model: jury.model ?? null,
      licence: jury.model_licence ?? null,
    },
  },
  sandbox_fk_checks: sandboxChecks,
  rendered_readback_3cam: {
    cameras: ['cam_front_0', 'cam_radial_p30', 'cam_ulnar_m30'],
    jury_quorum: jury.jury_quorum ?? 3,
    jury_min_score: jury.jury_min_score ?? 0.70,
    summary: {
      alabaster: {
        detected: jury.summary.alabaster.detected,
        total: jury.summary.alabaster.total,
        detection_rate: jury.summary.alabaster.total ? Number((jury.summary.alabaster.detected / jury.summary.alabaster.total).toFixed(4)) : 0,
        jury_passed: Object.values(jury.results.alabaster || {}).filter((r) => r.jury?.accepted).length,
      },
      skin: {
        detected: jury.summary.skin.detected,
        total: jury.summary.skin.total,
        detection_rate: jury.summary.skin.total ? Number((jury.summary.skin.detected / jury.summary.skin.total).toFixed(4)) : 0,
        top1_correct_cameras: Object.values(jury.results.skin || {}).reduce((acc, r) => acc + (r.correct_top1_cameras || 0), 0),
        jury_passed: Object.values(jury.results.skin || {}).filter((r) => r.jury?.accepted).length,
      },
    },
    results: jury.results,
  },
  pieces_index_count: indexDoc.count,
};

mkdirSync(outDir, { recursive: true });
writeFileSync(join(REPO_ROOT, 'docs', 'report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
writeFileSync(join(outDir, 'report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
copyFileSync(join(REPO_ROOT, 'docs', 'REPORT.md'), join(outDir, 'REPORT.md'));
copyFileSync(join(REPO_ROOT, 'docs', 'RECOGNISER.md'), join(outDir, 'RECOGNISER.md'));

let copied = 0;
for (const slot of SLOTS) {
  const L = slot.toUpperCase();
  const src = join(REPO_ROOT, 'renders', 'contacts', `contact-${L}.png`);
  if (existsSync(src)) {
    copyFileSync(src, join(outDir, `contact-${L}.png`));
    copied++;
  }
}

console.log(`Exported report.json (${SLOTS.length} slots), REPORT.md, RECOGNISER.md, and ${copied} contact sheets to ${outDir}`);
