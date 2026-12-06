// Fetch the authoritative contributor credit ledger from the Loopfunder Desk API.
//
//   node tools/remix/fetch-desk-credits.mjs --out _site/credits.json
//   node tools/remix/fetch-desk-credits.mjs --out desk/credits.json
//
// Merges validated checked-in desk/credits.json underneath live Desk API merged entries
// (live Desk entries always take precedence; falls back cleanly offline; never uses git history).
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertCleanMaker, isMainModule, PROJECT_SLUG, stableStringify, syncDeskCreditsFromBoard,
} from './lib.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DEFAULT_API = 'https://loopfunder.com/api/desk';

function readValidatedFallback(resolvedFallback, slug) {
  if (!resolvedFallback || !existsSync(resolvedFallback)) return null;
  const doc = JSON.parse(readFileSync(resolvedFallback, 'utf8'));
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || doc.schema !== 'loopfunder-desk-credits-v1') {
    throw new Error(`Invalid Desk credits fallback (expected schema loopfunder-desk-credits-v1): ${resolvedFallback}`);
  }
  if (!doc.items || typeof doc.items !== 'object' || Array.isArray(doc.items)) {
    throw new Error(`Invalid Desk credits fallback (items must be an object): ${resolvedFallback}`);
  }
  if (doc.slug !== undefined) {
    if (typeof doc.slug !== 'string' || (doc.slug.trim() && doc.slug.trim() !== slug)) {
      throw new Error(`Invalid Desk credits fallback slug "${doc.slug}" (expected "${slug}"): ${resolvedFallback}`);
    }
  }
  const items = {};
  for (const id of Object.keys(doc.items).sort()) {
    const entry = doc.items[id];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`Invalid Desk credits fallback entry for "${id}": ${resolvedFallback}`);
    }
    let makers = [];
    if (entry.makers !== undefined) {
      if (!Array.isArray(entry.makers)) {
        throw new Error(`Invalid Desk credits fallback makers for "${id}": ${resolvedFallback}`);
      }
      for (const m of entry.makers) {
        if (typeof m !== 'string' || !m.trim()) {
          throw new Error(`Invalid Desk credits fallback makers entry for "${id}": ${resolvedFallback}`);
        }
      }
      makers = entry.makers.map((m) => m.trim());
    }
    const rawMaker = entry.maker === undefined ? (makers[0] ?? null) : entry.maker;
    assertCleanMaker(rawMaker, { verifiedDeskMaker: true, context: `${slug}/${id}` });
    const cleanMaker = rawMaker.trim();
    const cleanMakers = makers.length ? makers : [cleanMaker];
    for (const h of cleanMakers) {
      assertCleanMaker(h, { verifiedDeskMaker: true, context: `${slug}/${id}` });
    }
    items[id] = { maker: cleanMaker, makers: cleanMakers };
  }
  return {
    schema: 'loopfunder-desk-credits-v1',
    slug,
    source: typeof doc.source === 'string' && doc.source.trim() ? doc.source.trim() : `fallback:${resolvedFallback}`,
    items,
  };
}

function discoverExpectedSlots(posesDir, requiredSlots) {
  if (Array.isArray(requiredSlots) && requiredSlots.length > 0) {
    return [...new Set(requiredSlots.map((s) => String(s ?? '').trim()).filter(Boolean))].sort();
  }
  if (typeof requiredSlots === 'string' && requiredSlots.trim()) {
    return [...new Set(requiredSlots.split(',').map((s) => s.trim()).filter(Boolean))].sort();
  }
  if (!posesDir || !existsSync(posesDir)) return [];
  return readdirSync(posesDir)
    .filter((name) => {
      if (!/^[a-z0-9]{1,8}$/.test(name)) return false;
      const dir = join(posesDir, name);
      return statSync(dir).isDirectory() && existsSync(join(dir, 'pose.json')) && existsSync(join(dir, 'part.json'));
    })
    .sort((a, b) => a.localeCompare(b));
}

export async function fetchDeskCredits({
  slug = PROJECT_SLUG,
  apiBase = DEFAULT_API,
  outPath = join(ROOT, 'desk/credits.json'),
  fallbackPath = undefined,
  fetchImpl = globalThis.fetch,
  timeoutMs = 8000,
  requireComplete = false,
  posesDir = join(ROOT, 'poses'),
  requiredSlots = null,
} = {}) {
  const targetUrl = `${apiBase.replace(/\/+$/, '')}?action=board&project=${encodeURIComponent(slug)}`;
  const resolvedOut = resolve(outPath);
  const effectiveFallbackPath = fallbackPath === undefined ? (requireComplete ? null : join(ROOT, 'desk/credits.json')) : fallbackPath;
  const resolvedFallback = effectiveFallbackPath ? resolve(effectiveFallbackPath) : null;
  const fallbackCredits = readValidatedFallback(resolvedFallback, slug);
  const expectedSlots = requireComplete ? discoverExpectedSlots(posesDir, requiredSlots) : [];

  let board = null;
  let fetchError = null;
  if (typeof fetchImpl === 'function') {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller && timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await fetchImpl(targetUrl, {
        headers: { accept: 'application/json' },
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (!res || !res.ok) {
        fetchError = new Error(`Desk API returned HTTP ${res?.status ?? 'network_error'} for ${targetUrl}`);
      } else {
        board = await res.json();
      }
    } catch (err) {
      fetchError = err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  } else {
    fetchError = new Error('fetch is unavailable');
  }

  if (!fetchError && board !== null) {
    const liveCredits = syncDeskCreditsFromBoard(board, slug);
    const mergedItems = {
      ...(fallbackCredits?.items ?? {}),
      ...liveCredits.items,
    };
    if (requireComplete && expectedSlots.length > 0) {
      const missing = expectedSlots.filter((id) => !mergedItems[id]?.maker);
      if (missing.length > 0) {
        const preview = `${missing.slice(0, 6).join(', ')}${missing.length > 6 ? ', ...' : ''}`;
        throw new Error(`Live Desk credits incomplete for ${slug}: missing ${missing.length} built pose(s) (${preview})`);
      }
    }
    const credits = {
      schema: 'loopfunder-desk-credits-v1',
      slug,
      source: liveCredits.source,
      items: mergedItems,
    };
    mkdirSync(dirname(resolvedOut), { recursive: true });
    writeFileSync(resolvedOut, stableStringify(credits), 'utf8');
    return {
      source: 'live',
      count: Object.keys(mergedItems).length,
      liveCount: Object.keys(liveCredits.items).length,
      outPath: resolvedOut,
      credits,
    };
  }

  if (fallbackCredits) {
    if (requireComplete && expectedSlots.length > 0) {
      const missing = expectedSlots.filter((id) => !fallbackCredits.items[id]?.maker);
      if (missing.length > 0) {
        const preview = `${missing.slice(0, 6).join(', ')}${missing.length > 6 ? ', ...' : ''}`;
        throw new Error(`Desk credits incomplete for ${slug}: missing ${missing.length} built pose(s) (${preview})`);
      }
    }
    if (resolvedOut !== resolvedFallback) {
      mkdirSync(dirname(resolvedOut), { recursive: true });
      writeFileSync(resolvedOut, stableStringify(fallbackCredits), 'utf8');
    }
    return {
      source: 'fallback',
      count: Object.keys(fallbackCredits.items).length,
      outPath: resolvedOut,
      reason: fetchError?.message ?? 'offline',
      credits: fallbackCredits,
    };
  }

  throw new Error(`Failed to fetch Desk credits (${fetchError?.message ?? 'unknown error'}) and no fallback exists at ${resolvedFallback}`);
}

if (isMainModule(import.meta.url)) {
  const argv = process.argv.slice(2);
  const opt = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback; };
  const requireComplete = argv.includes('--require-complete');
  try {
    const res = await fetchDeskCredits({
      slug: opt('--slug', PROJECT_SLUG),
      apiBase: opt('--api', DEFAULT_API),
      outPath: opt('--out', join(ROOT, 'desk/credits.json')),
      fallbackPath: argv.includes('--fallback') ? opt('--fallback', null) : undefined,
      requireComplete,
      posesDir: opt('--poses-dir', join(ROOT, 'poses')),
      requiredSlots: opt('--require-slots', null),
    });
    if (res.source === 'fallback') {
      console.error(`DESK CREDITS FALLBACK (${res.reason}): using checked-in ledger (${res.count} items) -> ${res.outPath}`);
    } else {
      console.log(`DESK CREDITS OK: ${res.count} items (${res.liveCount} live merged) -> ${res.outPath}`);
    }
  } catch (error) {
    console.error(`DESK CREDITS FAILED: ${error.message}`);
    process.exitCode = 1;
  }
}
