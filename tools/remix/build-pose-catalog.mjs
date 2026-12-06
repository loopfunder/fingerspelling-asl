// Build catalog.json for a pose-set project (schema: loopfunder-pose-catalog-v1).
//
//   node tools/remix/fetch-desk-credits.mjs --out _site/credits.json
//   node tools/remix/build-pose-catalog.mjs --site _site --credits _site/credits.json --out _site/catalog.json
//
// Lists the shared rig (spec and optional glTF/GLB) and every built pose entry with SHA-256 hashes,
// keyframe counts, maker credit, licence, optional review status, and thumbnail when present.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertCleanMaker, assertCreditMatchesMaker, CATALOG_DIR, creditRequired, findThumbnail, gitCommit, gltfToGlb,
  isMainModule, LICENCE, loadDeskCredits, parseGlb, PIECE_ID, pieceCredit, PROJECT, PROJECT_SLUG, PROJECT_TITLE,
  readGitIdentityNames, REPO_URL, resolveMakerFromMeta, sha256, SITE_BASE, stableStringify,
} from './lib.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const POSE_FILE = PROJECT.pose_file ?? 'pose.json';
const META_FILE = PROJECT.meta_file ?? 'part.json';
const RIG_SPEC_PATH = PROJECT.rig_spec ?? 'tools/rig/rig-spec.json';
const REVIEW_LEDGER_PATH = PROJECT.review_ledger ?? 'reviews.json';
const DEFAULT_SERVED = ['pose_json', 'gltf', 'glb'];

function fileEntry(rel, abs, served, baseUrl) {
  const buf = readFileSync(abs);
  return { path: rel, url: served ? `${baseUrl}${rel}` : undefined, bytes: buf.length, sha256: sha256(buf) };
}

export function poseIds(root) {
  const dir = join(root, CATALOG_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => PIECE_ID.test(name) && existsSync(join(dir, name, POSE_FILE)))
    .sort();
}

function loadReviewLedger(root) {
  const abs = join(root, REVIEW_LEDGER_PATH);
  if (!existsSync(abs)) return null;
  try {
    return JSON.parse(readFileSync(abs, 'utf8'));
  } catch {
    return null;
  }
}

function loadRigInfo({ root, siteDir, baseUrl }) {
  const rig = {};
  const specAbs = [siteDir && join(siteDir, RIG_SPEC_PATH), join(root, RIG_SPEC_PATH)].filter(Boolean).find((p) => existsSync(p));
  if (specAbs) {
    const raw = readFileSync(specAbs);
    const servedSpec = Boolean(siteDir && existsSync(join(siteDir, RIG_SPEC_PATH)));
    rig.spec_path = RIG_SPEC_PATH;
    if (servedSpec) rig.spec_url = `${baseUrl}${RIG_SPEC_PATH}`;
    rig.spec_bytes = raw.length;
    rig.spec_sha256 = sha256(raw);
    try {
      const spec = JSON.parse(raw.toString('utf8'));
      if (typeof spec.units === 'string') rig.units = spec.units;
      if (typeof spec.handedness === 'string') rig.handedness = spec.handedness;
      if (Number.isSafeInteger(spec.bone_count)) rig.bone_count = spec.bone_count;
      else if (spec.fingers && spec.thumb) {
        const fingerBones = Object.values(spec.fingers).reduce((n, f) => n + (Array.isArray(f?.lengths) ? f.lengths.length : 0), 0);
        const thumbBones = Array.isArray(spec.thumb?.lengths) ? spec.thumb.lengths.length : 0;
        rig.bone_count = fingerBones + thumbBones + 2; // forearm + wrist
      }
    } catch {
      // keep raw spec metadata only
    }
  }
  for (const [key, rel] of [['gltf', 'rig/rig.gltf'], ['glb', 'rig/rig.glb']]) {
    const abs = [siteDir && join(siteDir, rel), join(root, rel)].filter(Boolean).find((p) => existsSync(p));
    if (abs) rig[key] = fileEntry(rel, abs, Boolean(siteDir && existsSync(join(siteDir, rel))), baseUrl);
  }
  return Object.keys(rig).length ? rig : undefined;
}

export function buildPoseCatalog({
  root = ROOT,
  siteDir,
  commit,
  baseUrl = SITE_BASE,
  credits = null,
  creditsPath = null,
  allowUnverifiedMakers = false,
  served = DEFAULT_SERVED,
  releaseRoot = undefined,
}) {
  if (!/^[0-9a-f]{40}$/.test(commit ?? '')) throw new Error('commit must be a full 40-character sha');
  const servedSet = served instanceof Set
    ? served
    : new Set(Array.isArray(served) ? served : String(served).split(',').map((s) => s.trim()).filter(Boolean));
  const ids = poseIds(root);
  const indexPath = join(root, CATALOG_DIR, 'index.json');
  const index = existsSync(indexPath) ? JSON.parse(readFileSync(indexPath, 'utf8')) : null;
  const indexById = new Map();
  for (const row of index?.pieces ?? index?.items ?? index?.slots ?? []) {
    const key = row?.slot ?? row?.id ?? row?.item_id;
    if (typeof key === 'string') indexById.set(key, row);
  }

  const creditsMap = credits instanceof Map ? credits : loadDeskCredits(root, creditsPath);
  const gitNames = allowUnverifiedMakers ? [] : readGitIdentityNames(root);

  const reviews = loadReviewLedger(root);
  const reviewBySlot = new Map();
  if (reviews?.letters && typeof reviews.letters === 'object') {
    for (const entry of Object.values(reviews.letters)) {
      if (typeof entry?.slot === 'string') reviewBySlot.set(entry.slot, entry);
    }
  }

  const poses = ids.map((id) => {
    const poseRel = `${CATALOG_DIR}/${id}/${POSE_FILE}`;
    const metaRel = `${CATALOG_DIR}/${id}/${META_FILE}`;
    const poseAbs = join(root, poseRel);
    const metaAbs = join(root, metaRel);
    const poseDoc = JSON.parse(readFileSync(poseAbs, 'utf8'));
    const meta = existsSync(metaAbs) ? JSON.parse(readFileSync(metaAbs, 'utf8')) : {};
    const idx = indexById.get(id) ?? null;
    const rev = reviewBySlot.get(id) ?? null;

    const files = {
      pose_json: fileEntry(poseRel, poseAbs, servedSet.has('pose_json'), baseUrl),
    };
    if (existsSync(metaAbs)) {
      files.part_json = fileEntry(metaRel, metaAbs, servedSet.has('pose_json'), baseUrl);
    }

    const gltfRel = `${CATALOG_DIR}/${id}/part.gltf`;
    const gltfAbs = [siteDir && join(siteDir, gltfRel), join(root, gltfRel)].filter(Boolean).find((p) => existsSync(p));
    if (gltfAbs) {
      const gltfServed = servedSet.has('gltf') && Boolean(!siteDir || existsSync(join(siteDir, gltfRel)));
      files.gltf = fileEntry(gltfRel, gltfAbs, gltfServed, baseUrl);
      if (siteDir) {
        const glbRel = `${CATALOG_DIR}/${id}/part.glb`;
        const glbAbs = join(siteDir, glbRel);
        if (!existsSync(glbAbs)) {
          mkdirSync(dirname(glbAbs), { recursive: true });
          const glb = gltfToGlb(readFileSync(gltfAbs, 'utf8'));
          parseGlb(glb);
          writeFileSync(glbAbs, glb);
        }
        files.glb = fileEntry(glbRel, glbAbs, servedSet.has('glb'), baseUrl);
      }
    }

    const usdzRel = `${CATALOG_DIR}/${id}/part.usdz`;
    const usdzSiteAbs = siteDir ? join(siteDir, usdzRel) : null;
    const usdzRootAbs = join(root, usdzRel);
    const usdzAbs = [usdzSiteAbs, usdzRootAbs].filter(Boolean).find((p) => existsSync(p));
    if (usdzAbs) {
      const usdzPresentInSite = !siteDir || existsSync(usdzSiteAbs);
      const usdzServed = servedSet.has('usdz') && usdzPresentInSite;
      files.usdz = fileEntry(usdzRel, usdzAbs, usdzServed, baseUrl);
    }

    const licence = meta.licence ?? idx?.licence ?? LICENCE.allowed[0];
    const deskCredit = creditsMap.get(id) ?? null;
    const maker = deskCredit?.maker ?? idx?.builder ?? idx?.handle ?? resolveMakerFromMeta(meta) ?? null;
    const verifiedDeskMaker = Boolean(deskCredit?.maker);
    if (!allowUnverifiedMakers) {
      assertCleanMaker(maker, { gitNames, verifiedDeskMaker, context: id });
    }
    const label = meta.letter ?? poseDoc.letter ?? meta.title ?? id.toUpperCase();
    const title = meta.title ?? (meta.letter ? `${PROJECT_TITLE}: ${meta.letter}` : `Pose ${label}`);
    const credit = pieceCredit({ title, maker, projectTitle: PROJECT_TITLE, licence });
    assertCreditMatchesMaker({ maker, credit, context: id });

    const keyframes = Array.isArray(poseDoc.keyframes) ? poseDoc.keyframes.length : undefined;
    const frameCount = Number.isSafeInteger(poseDoc.frame_count) ? poseDoc.frame_count : undefined;
    const fps = Number.isFinite(poseDoc.fps) ? poseDoc.fps : undefined;
    const reviewStatus = rev?.status ?? idx?.review_status;
    const signerReviewed = typeof rev?.signer_reviewed === 'boolean'
      ? rev.signer_reviewed
      : (typeof idx?.signer_reviewed === 'boolean' ? idx.signer_reviewed : undefined);

    return {
      id,
      label,
      title,
      note: meta.note,
      maker,
      licence,
      credit,
      credit_required: creditRequired(licence),
      fps,
      frame_count: frameCount,
      keyframes,
      review_status: reviewStatus,
      signer_reviewed: signerReviewed,
      files,
      thumbnail: findThumbnail({ root, siteDir, id, preview: idx?.preview, baseUrl }),
    };
  });

  const formats = {
    pose_json: {
      media_type: 'application/json',
      note: '24 fps joint-angle keyframes for the shared rig',
      present: poses.length > 0,
      served: poses.length > 0 && servedSet.has('pose_json'),
    },
  };
  if (poses.some((p) => p.files.gltf)) {
    const allGltf = poses.length > 0 && poses.every((p) => Boolean(p.files.gltf?.url));
    const isServed = allGltf && servedSet.has('gltf');
    formats.gltf = {
      media_type: 'model/gltf+json',
      note: 'pre-baked pose on the shared rig',
      present: true,
      served: isServed,
      where: !isServed ? 'in the release zip only, at the listed path' : undefined,
    };
    if (!isServed) {
      for (const p of poses) {
        if (p.files.gltf) p.files.gltf.url = undefined;
      }
    }
  }
  if (poses.some((p) => p.files.glb)) {
    const allGlb = poses.length > 0 && poses.every((p) => Boolean(p.files.glb?.url));
    const isServed = allGlb && servedSet.has('glb');
    formats.glb = {
      media_type: 'model/gltf-binary',
      note: 'binary glTF 2.0 pose on the shared rig',
      present: true,
      served: isServed,
      where: !isServed ? 'in the release zip only, at the listed path' : undefined,
    };
    if (!isServed) {
      for (const p of poses) {
        if (p.files.glb) p.files.glb.url = undefined;
      }
    }
  }
  if (poses.some((p) => p.files.usdz)) {
    const allUsdz = poses.length > 0 && poses.every((p) => Boolean(p.files.usdz?.url));
    const isServed = allUsdz && servedSet.has('usdz');
    formats.usdz = {
      media_type: 'model/vnd.usdz+zip',
      note: 'Universal Scene Description for Apple platforms (RealityKit, SceneKit, Quick Look), textures packed inside',
      present: true,
      served: isServed,
      where: !isServed ? 'in the release zip only, at the listed path' : undefined,
    };
    if (!isServed) {
      for (const p of poses) {
        if (p.files.usdz) p.files.usdz.url = undefined;
      }
    }
  }

  const deskItemsDir = join(root, 'desk/items');
  const slots = existsSync(deskItemsDir)
    ? readdirSync(deskItemsDir).filter((n) => n.endsWith('.json')).length
    : (index?.counts?.total ?? poses.length);

  return {
    schema: 'loopfunder-pose-catalog-v1',
    project: { slug: PROJECT_SLUG, title: PROJECT_TITLE, site: baseUrl },
    commit,
    base_url: baseUrl,
    release_root: releaseRoot || undefined,
    licence: {
      assets: LICENCE.assets,
      code: LICENCE.code,
      credit: LICENCE.credit,
      summary: LICENCE.summary,
      credit_line: LICENCE.credit_line,
    },
    rig: loadRigInfo({ root, siteDir, baseUrl }),
    signer_review_required: PROJECT.signer_review_required === true ? true : undefined,
    counts: { poses: poses.length, slots: Math.max(slots, poses.length) },
    formats,
    links: {
      catalog: `${baseUrl}catalog.json`,
      use: `${baseUrl}use.txt`,
      repo: REPO_URL,
      issues: `${REPO_URL}/issues/new`,
      release: `${REPO_URL}/releases/latest`,
    },
    poses,
  };
}

export const poseCatalogText = (catalog) => stableStringify(catalog);

if (isMainModule(import.meta.url)) {
  const argv = process.argv.slice(2);
  const opt = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback; };
  try {
    const out = resolve(opt('--out', join(ROOT, 'catalog.json')));
    const siteDir = opt('--site') ? resolve(opt('--site')) : dirname(out);
    const servedArg = opt('--served', null);
    const served = servedArg ? servedArg.split(',').map((s) => s.trim()).filter(Boolean) : DEFAULT_SERVED;
    const catalog = buildPoseCatalog({
      root: ROOT,
      siteDir,
      commit: opt('--commit') ?? gitCommit(ROOT),
      baseUrl: opt('--base', SITE_BASE),
      creditsPath: opt('--credits', null),
      allowUnverifiedMakers: argv.includes('--allow-unverified-makers'),
      served,
      releaseRoot: opt('--release-root', undefined),
    });
    const text = poseCatalogText(catalog);
    if (argv.includes('--check')) {
      const current = existsSync(out) ? readFileSync(out, 'utf8') : '';
      if (current !== text) throw new Error(`${out} is not current: rebuild it`);
      console.log(`POSE CATALOG CURRENT: ${out}`);
    } else {
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, text);
      console.log(`POSE CATALOG OK: ${catalog.counts.poses} poses into ${out}`);
    }
  } catch (error) {
    console.error(`POSE CATALOG FAILED: ${error.message}`);
    process.exitCode = 1;
  }
}
