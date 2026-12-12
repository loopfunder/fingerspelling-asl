import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFormats } from '../tools/remix/build-formats.mjs';
import { buildPoseCatalog } from '../tools/remix/build-pose-catalog.mjs';
import { buildRelease, readZipEntries, writeZip } from '../tools/remix/build-release.mjs';
import { fetchDeskCredits } from '../tools/remix/fetch-desk-credits.mjs';
import { loadDeskCredits, VENDOR_OR_MODEL_RE } from '../tools/remix/lib.mjs';
import { buildSpellerArtifacts } from '../tools/build-speller-bundle.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const FAKE_COMMIT = 'a'.repeat(40);
const FORBIDDEN_COPY_RE = /\b(?:token|tokens|paid|price|pricing|bounty|bounties|dollar|usd)\b|\$\s*\d/i;

const NAMED_HTML_ENTITIES = Object.freeze({
  quot: '"',
  apos: "'",
  amp: '&',
  lt: '<',
  gt: '>',
  nbsp: ' ',
});

function decodeHtmlEntities(str) {
  return String(str).replace(/&(?:#x([0-9a-fA-F]+)|#([0-9]+)|([a-zA-Z]+));/g, (full, hex, dec, name) => {
    if (hex) {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    }
    if (dec) {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    }
    const mapped = NAMED_HTML_ENTITIES[name.toLowerCase()];
    return mapped !== undefined ? mapped : full;
  });
}

const REGEX_ALLOW_KEYWORDS = new Set([
  'return', 'throw', 'case', 'delete', 'void', 'typeof', 'await', 'yield',
  'in', 'instanceof', 'new', 'else', 'do', 'export', 'default', 'of',
]);
const PAREN_HEADER_KEYWORDS = new Set(['if', 'while', 'for', 'with']);

function decodeJsEscape(code, pos) {
  const ch = code[pos];
  if (ch === undefined) return { value: '', next: pos };
  if (ch === '\n') return { value: '', next: pos + 1 };
  if (ch === '\r') return { value: '', next: code[pos + 1] === '\n' ? pos + 2 : pos + 1 };
  if (ch === 'n') return { value: '\n', next: pos + 1 };
  if (ch === 'r') return { value: '\r', next: pos + 1 };
  if (ch === 't') return { value: '\t', next: pos + 1 };
  if (ch === 'b') return { value: '\b', next: pos + 1 };
  if (ch === 'f') return { value: '\f', next: pos + 1 };
  if (ch === 'v') return { value: '\v', next: pos + 1 };
  if (ch === '0' && !/[0-9]/.test(code[pos + 1] ?? '')) return { value: '\0', next: pos + 1 };
  if (ch === 'x') {
    const hex = code.slice(pos + 1, pos + 3);
    if (/^[0-9a-fA-F]{2}$/.test(hex)) {
      return { value: String.fromCharCode(Number.parseInt(hex, 16)), next: pos + 3 };
    }
  }
  if (ch === 'u') {
    if (code[pos + 1] === '{') {
      const end = code.indexOf('}', pos + 2);
      if (end > pos + 2) {
        const hex = code.slice(pos + 2, end);
        if (/^[0-9a-fA-F]+$/.test(hex)) {
          const cp = Number.parseInt(hex, 16);
          if (cp <= 0x10ffff) return { value: String.fromCodePoint(cp), next: end + 1 };
        }
      }
    } else {
      const hex = code.slice(pos + 1, pos + 5);
      if (/^[0-9a-fA-F]{4}$/.test(hex)) {
        return { value: String.fromCharCode(Number.parseInt(hex, 16)), next: pos + 5 };
      }
    }
  }
  return { value: ch, next: pos + 1 };
}

function extractJsStringLiterals(code) {
  const out = [];
  const stack = [{ type: 'code', braceDepth: 0, parenStack: [], pendingHeader: null, afterDot: false }];
  let canBeRegex = true;
  let i = 0;

  while (i < code.length) {
    const top = stack[stack.length - 1];

    if (top.type === 'template') {
      const ch = code[i];
      if (ch === '\\') {
        const esc = decodeJsEscape(code, i + 1);
        top.buf += esc.value;
        i = esc.next;
        continue;
      }
      if (ch === '$' && code[i + 1] === '{') {
        if (top.buf) out.push(top.buf);
        top.buf = '';
        stack.push({ type: 'code', braceDepth: 0, parenStack: [], pendingHeader: null, afterDot: false });
        canBeRegex = true;
        i += 2;
        continue;
      }
      if (ch === '`') {
        if (top.buf) out.push(top.buf);
        top.buf = '';
        stack.pop();
        const parent = stack[stack.length - 1];
        parent.pendingHeader = null;
        parent.afterDot = false;
        canBeRegex = false;
        i += 1;
        continue;
      }
      top.buf += ch;
      i += 1;
      continue;
    }

    const ch = code[i];
    const next = code[i + 1];

    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    // Line comment
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < code.length && code[i] !== '\n') i += 1;
      continue;
    }

    // Block comment
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < code.length && !(code[i] === '*' && code[i + 1] === '/')) i += 1;
      i = Math.min(code.length, i + 2);
      continue;
    }

    // Regex literal
    if (ch === '/' && canBeRegex) {
      i += 1;
      let inClass = false;
      while (i < code.length) {
        const rc = code[i];
        if (rc === '\\') {
          i += 2;
          continue;
        }
        if (rc === '[') {
          inClass = true;
          i += 1;
          continue;
        }
        if (rc === ']' && inClass) {
          inClass = false;
          i += 1;
          continue;
        }
        if (rc === '/' && !inClass) {
          i += 1;
          while (i < code.length && /[a-zA-Z]/.test(code[i])) i += 1;
          break;
        }
        if (rc === '\n') break;
        i += 1;
      }
      canBeRegex = false;
      top.pendingHeader = null;
      top.afterDot = false;
      continue;
    }

    // Single or double quoted string
    if (ch === '\'' || ch === '"') {
      const quote = ch;
      let buf = '';
      i += 1;
      while (i < code.length) {
        const sc = code[i];
        if (sc === '\\') {
          const esc = decodeJsEscape(code, i + 1);
          buf += esc.value;
          i = esc.next;
          continue;
        }
        if (sc === quote) {
          i += 1;
          break;
        }
        buf += sc;
        i += 1;
      }
      if (buf) out.push(buf);
      canBeRegex = false;
      top.pendingHeader = null;
      top.afterDot = false;
      continue;
    }

    // Template literal start
    if (ch === '`') {
      top.pendingHeader = null;
      top.afterDot = false;
      stack.push({ type: 'template', buf: '' });
      i += 1;
      continue;
    }

    if (ch === '{') {
      top.braceDepth += 1;
      top.pendingHeader = null;
      top.afterDot = false;
      canBeRegex = true;
      i += 1;
      continue;
    }

    if (ch === '}') {
      if (top.braceDepth > 0) {
        top.braceDepth -= 1;
        top.pendingHeader = null;
        top.afterDot = false;
        canBeRegex = true;
      } else if (stack.length > 1) {
        stack.pop();
        const parent = stack[stack.length - 1];
        parent.pendingHeader = null;
        parent.afterDot = false;
        canBeRegex = false;
      } else {
        top.pendingHeader = null;
        top.afterDot = false;
        canBeRegex = true;
      }
      i += 1;
      continue;
    }

    if (/[A-Za-z_$]/.test(ch)) {
      let end = i + 1;
      while (end < code.length && /[A-Za-z0-9_$]/.test(code[end])) end += 1;
      const ident = code.slice(i, end);
      canBeRegex = !top.afterDot && REGEX_ALLOW_KEYWORDS.has(ident);
      if (!top.afterDot && PAREN_HEADER_KEYWORDS.has(ident)) {
        top.pendingHeader = ident;
      } else if (!top.afterDot && ident === 'await' && top.pendingHeader === 'for') {
        top.pendingHeader = 'for-await';
      } else {
        top.pendingHeader = null;
      }
      top.afterDot = false;
      i = end;
      continue;
    }

    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(next ?? ''))) {
      let end = i + 1;
      while (end < code.length && /[0-9a-fA-FxXoObBn._eE]/.test(code[end])) end += 1;
      canBeRegex = false;
      top.pendingHeader = null;
      top.afterDot = false;
      i = end;
      continue;
    }

    if ((ch === '+' && next === '+') || (ch === '-' && next === '-')) {
      canBeRegex = false;
      top.pendingHeader = null;
      top.afterDot = false;
      i += 2;
      continue;
    }

    if (ch === '(') {
      top.parenStack.push(top.pendingHeader !== null);
      top.pendingHeader = null;
      top.afterDot = false;
      canBeRegex = true;
      i += 1;
      continue;
    }

    if (ch === ')') {
      const isHeader = top.parenStack.length ? top.parenStack.pop() : false;
      canBeRegex = isHeader;
      top.pendingHeader = null;
      top.afterDot = false;
      i += 1;
      continue;
    }

    if (ch === ']' || ch === '.') {
      canBeRegex = false;
      top.pendingHeader = null;
      top.afterDot = ch === '.';
      i += 1;
      continue;
    }

    canBeRegex = true;
    top.pendingHeader = null;
    top.afterDot = false;
    i += 1;
  }

  return out;
}

function collectJsonStrings(value, out) {
  if (typeof value === 'string') {
    if (value) out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectJsonStrings(item, out);
  } else if (value && typeof value === 'object') {
    for (const val of Object.values(value)) collectJsonStrings(val, out);
  }
}

function extractPublicHtmlText(html) {
  const scriptTexts = [];
  for (const m of html.matchAll(/<script\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/script\s*>/gi)) {
    const attrs = m[1] ?? '';
    const body = m[2] ?? '';
    const typeMatch = /\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    const scriptType = (typeMatch?.[1] ?? typeMatch?.[2] ?? typeMatch?.[3] ?? '').trim().toLowerCase();
    if (scriptType === 'application/json' || scriptType === 'application/ld+json') {
      try {
        const parsed = JSON.parse(body);
        collectJsonStrings(parsed, scriptTexts);
      } catch {
        scriptTexts.push(...extractJsStringLiterals(body));
      }
    } else if (!scriptType || scriptType === 'module' || /(?:javascript|ecmascript)/.test(scriptType)) {
      scriptTexts.push(...extractJsStringLiterals(body));
    }
  }

  const stripped = html
    .replace(/<style\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/style\s*>/gi, ' ')
    .replace(/<script\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/script\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');

  const attrTexts = [];
  for (const m of stripped.matchAll(/<([a-zA-Z0-9-]+)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/g)) {
    const tag = m[1].toLowerCase();
    const attrStr = m[2] ?? '';
    for (const am of attrStr.matchAll(/([a-zA-Z_:][a-zA-Z0-9_.:-]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
      const name = am[1].toLowerCase();
      const rawVal = am[2] ?? am[3] ?? am[4] ?? '';
      if (!rawVal) continue;
      if (/^on[a-z]+$/.test(name)) {
        attrTexts.push(...extractJsStringLiterals(decodeHtmlEntities(rawVal)));
        continue;
      }
      const isUserFacing =
        (tag === 'meta' && name === 'content')
        || ((tag === 'input' || tag === 'button' || tag === 'option') && name === 'value')
        || name === 'alt'
        || name === 'title'
        || name === 'placeholder'
        || name === 'label'
        || name.startsWith('aria-')
        || name.startsWith('data-');
      if (isUserFacing) {
        attrTexts.push(decodeHtmlEntities(rawVal));
      }
    }
  }

  const visibleText = decodeHtmlEntities(
    stripped.replace(/<([a-zA-Z0-9-]+|\/[a-zA-Z0-9-]+)\b(?:[^>"']|"[^"]*"|'[^']*')*>/g, ' '),
  );

  return [visibleText, ...attrTexts, ...scriptTexts].join('\n');
}

test('buildPoseCatalog fails closed on usdz when --served omits usdz and serves it when included', () => {
  const work = mkdtempSync(join(tmpdir(), 'asl-catalog-test-'));
  try {
    const siteDir = join(work, '_site');
    cpSync(join(REPO_ROOT, 'poses', 'a'), join(siteDir, 'poses', 'a'), { recursive: true });
    mkdirSync(join(siteDir, 'thumbs'), { recursive: true });
    cpSync(join(REPO_ROOT, 'thumbs', 'a.jpg'), join(siteDir, 'thumbs', 'a.jpg'));
    writeFileSync(join(siteDir, 'poses', 'a', 'part.usdz'), 'PK\x03\x04dummy-usdz');

    // Create minimal temp repo root with just pose a to keep unit test fast
    const miniRoot = join(work, 'repo');
    cpSync(join(REPO_ROOT, 'poses', 'a'), join(miniRoot, 'poses', 'a'), { recursive: true });
    cpSync(join(REPO_ROOT, 'desk'), join(miniRoot, 'desk'), { recursive: true });
    cpSync(join(REPO_ROOT, 'thumbs', 'a.jpg'), join(miniRoot, 'thumbs', 'a.jpg'));
    cpSync(join(REPO_ROOT, 'reviews.json'), join(miniRoot, 'reviews.json'));
    mkdirSync(join(miniRoot, 'tools', 'rig'), { recursive: true });
    cpSync(join(REPO_ROOT, 'tools', 'rig', 'rig-spec.json'), join(miniRoot, 'tools', 'rig', 'rig-spec.json'));

    const closed = buildPoseCatalog({
      root: miniRoot,
      siteDir,
      commit: FAKE_COMMIT,
      allowUnverifiedMakers: true,
      served: ['pose_json', 'gltf', 'glb'],
    });
    assert.equal(closed.schema, 'loopfunder-pose-catalog-v1');
    assert.equal(closed.formats.usdz.present, true);
    assert.equal(closed.formats.usdz.served, false);
    assert.match(closed.formats.usdz.where, /release zip/);
    assert.equal(closed.poses[0].files.usdz.url, undefined);
    assert.equal(closed.links.release, 'https://github.com/loopfunder/fingerspelling-asl/releases/latest');

    const open = buildPoseCatalog({
      root: miniRoot,
      siteDir,
      commit: FAKE_COMMIT,
      allowUnverifiedMakers: true,
      served: ['pose_json', 'gltf', 'glb', 'usdz'],
      releaseRoot: 'fingerspelling-asl-aaaaaaaaaaaa/',
    });
    assert.equal(open.release_root, 'fingerspelling-asl-aaaaaaaaaaaa/');
    assert.equal(open.formats.usdz.served, true);
    assert.equal(open.formats.usdz.where, undefined);
    assert.equal(open.poses[0].files.usdz.url, 'https://loopfunder.github.io/fingerspelling-asl/poses/a/part.usdz');
    assert.equal(open.signer_review_required, true);
    assert.equal(open.poses[0].review_status, 'machine-checked');
    assert.equal(open.poses[0].signer_reviewed, false);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('buildFormats refuses to write inside repository root or poses/', () => {
  assert.throws(
    () => buildFormats({ root: REPO_ROOT, outDir: REPO_ROOT, ids: ['a'], log: null }),
    /separate output directory/,
  );
  assert.throws(
    () => buildFormats({ root: REPO_ROOT, outDir: join(REPO_ROOT, 'poses'), ids: ['a'], log: null }),
    /never write inside poses/,
  );
  assert.throws(
    () => buildFormats({ root: REPO_ROOT, outDir: join(REPO_ROOT, 'poses', 'a'), ids: ['a'], log: null }),
    /never write inside poses/,
  );
});

test('writeZip and buildRelease produce deterministic release archive with expected entries', () => {
  const work = mkdtempSync(join(tmpdir(), 'asl-release-test-'));
  try {
    const buf1 = writeZip([
      { name: 'b.txt', data: Buffer.from('two\n') },
      { name: 'a.txt', data: Buffer.from('one\n') },
    ]);
    const buf2 = writeZip([
      { name: 'a.txt', data: Buffer.from('one\n') },
      { name: 'b.txt', data: Buffer.from('two\n') },
    ]);
    assert.equal(Buffer.compare(buf1, buf2), 0, 'writeZip must be deterministic regardless of input order');
    assert.deepEqual(readZipEntries(buf1).map((e) => e.name), ['a.txt', 'b.txt']);

    const out1 = join(work, 'out1');
    const out2 = join(work, 'out2');
    const r1 = buildRelease({ root: REPO_ROOT, outDir: out1, commit: FAKE_COMMIT, usdz: false, log: null });
    const r2 = buildRelease({ root: REPO_ROOT, outDir: out2, commit: FAKE_COMMIT, usdz: false, log: null });

    const sha1 = createHash('sha256').update(readFileSync(r1.zipPath)).digest('hex');
    const sha2 = createHash('sha256').update(readFileSync(r2.zipPath)).digest('hex');
    assert.equal(sha1, sha2, 'buildRelease zip output must be deterministic');

    const names = new Set(readZipEntries(readFileSync(r1.zipPath)).map((e) => e.name));
    const prefix = `${r1.name}/`;
    for (const req of [
      `${prefix}catalog.json`,
      `${prefix}CREDITS.txt`,
      `${prefix}use.txt`,
      `${prefix}reviews.json`,
      `${prefix}LICENSE`,
      `${prefix}LICENSE-ASSETS`,
      `${prefix}tools/rig/rig-spec.json`,
      `${prefix}poses/index.json`,
      `${prefix}poses/a/pose.json`,
      `${prefix}poses/a/part.json`,
      `${prefix}poses/a/part.gltf`,
      `${prefix}poses/a/part.glb`,
      `${prefix}thumbs/a.jpg`,
    ]) {
      assert.ok(names.has(req), `Release zip missing ${req}`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('buildRelease fails closed when use.txt is missing', () => {
  const work = mkdtempSync(join(tmpdir(), 'asl-missing-use-'));
  try {
    const repoCopy = join(work, 'repo');
    cpSync(REPO_ROOT, repoCopy, {
      recursive: true,
      filter: (src) => {
        const rel = src.slice(REPO_ROOT.length);
        return rel !== '/.git' && rel !== '/_site' && rel !== '/dist';
      },
    });
    rmSync(join(repoCopy, 'use.txt'));
    assert.throws(
      () => buildRelease({ root: repoCopy, outDir: join(work, 'out'), commit: FAKE_COMMIT, usdz: false, log: null }),
      /use\.txt/,
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('public copy preserves MACHINE-CHECKED badge, exposes AR Quick Look, and avoids forbidden words', () => {
  const html = readFileSync(join(REPO_ROOT, 'index.html'), 'utf8');
  assert.ok(html.includes('MACHINE-CHECKED · PENDING FLUENT DEAF SIGNER REVIEW'));
  assert.ok(html.includes('(36 of 36 slots: A–Z, 0–9)'));
  assert.ok(html.includes('rel="ar"'));
  assert.ok(html.includes('part.usdz'));

  const spellerJs = readFileSync(join(REPO_ROOT, 'src', 'speller.js'), 'utf8');
  const useTxt = readFileSync(join(REPO_ROOT, 'use.txt'), 'utf8');
  const readme = readFileSync(join(REPO_ROOT, 'README.md'), 'utf8');
  const reviews = readFileSync(join(REPO_ROOT, 'reviews.json'), 'utf8');
  const credits = readFileSync(join(REPO_ROOT, 'desk', 'credits.json'), 'utf8');

  const targets = [
    ['index.html', extractPublicHtmlText(html)],
    ['src/speller.js', extractJsStringLiterals(spellerJs).join('\n')],
    ['src/share.js', extractJsStringLiterals(readFileSync(join(REPO_ROOT, 'src', 'share.js'), 'utf8')).join('\n')],
    ['use.txt', useTxt],
    ['README.md', readme],
    ['reviews.json', reviews],
    ['desk/credits.json', credits],
  ];

  const slots = readdirSync(join(REPO_ROOT, 'poses')).filter((s) => /^[a-z0-9]$/.test(s)).sort();
  assert.equal(slots.length, 36);
  for (const slot of slots) {
    const part = JSON.parse(readFileSync(join(REPO_ROOT, 'poses', slot, 'part.json'), 'utf8'));
    const item = JSON.parse(readFileSync(join(REPO_ROOT, 'desk', 'items', `${slot}.json`), 'utf8'));
    targets.push([`poses/${slot}/part.json`, part.note ?? '']);
    targets.push([`desk/items/${slot}.json`, item.brief ?? '']);
  }

  for (const [label, text] of targets) {
    assert.doesNotMatch(text, VENDOR_OR_MODEL_RE, `${label} contains disallowed vendor or model name`);
    assert.doesNotMatch(text, FORBIDDEN_COPY_RE, `${label} contains disallowed word`);
  }
});

test('public-copy sanitizer catches hidden UI strings/attributes without false positives', () => {
  const hasForbidden = (text) => VENDOR_OR_MODEL_RE.test(text) || FORBIDDEN_COPY_RE.test(text);

  const badHtmlSamples = [
    ['visible HTML', '<html><body><p>OpenAI tokens $5</p></body></html>'],
    ['<title>', '<html><head><title>OpenAI Atlas</title></head></html>'],
    ['<meta content>', '<html><head><meta name="description" content="Claude tokens"></head></html>'],
    ['alt attr', '<html><body><img alt="Claude" src="x.png"></body></html>'],
    ['title attr', '<html><body><span title="Paid tier">hi</span></body></html>'],
    ['placeholder attr', '<html><body><input placeholder="Enter token"></body></html>'],
    ['aria-label attr', '<html><body><button aria-label="GPT-4">go</button></body></html>'],
    ['data-label attr', '<html><body><button data-label="Pricing $5">go</button></body></html>'],
    ['entity encoded', '<html><body><span>&#36;5 via &#67;laude</span></body></html>'],
    ['<script module> double quote', '<html><script type="module">hudBadge.textContent = "Powered by OpenAI tokens ($5)";</script></html>'],
    ['<script> escaped quote + unicode', String.raw`<html><script>const s = 'don\'t use \u0043laude';</script></html>`],
    ['<script> template static chunk', '<html><script>const m = `Cost: ${n} tokens ($5)`;</script></html>'],
    ['<script> nested template literal', '<html><script>const m = `A ${ok ? `Claude ${x}` : "ok"} B`;</script></html>'],
    ['<script> string after regex + comment', '<html><script>// don\'t break\nconst y = a.replace(/[\'"]/g, "");\nconst z = "costs $5";</script></html>'],
    ['<script application/json>', '<html><script type="application/json">{"note":"OpenAI $5"}</script></html>'],
    ['<script> regex after if(cond) with apostrophe', '<html><script>if (cond) /abc\'/.test("Claude");</script></html>'],
    ['<script> regex after while(cond) with apostrophe', '<html><script>while (cond) /abc\'/.test(x); const s = "token";</script></html>'],
    ['<script> regex after for(;;) with apostrophe', '<html><script>for (;;) /abc\'/.test("OpenAI");</script></html>'],
    ['<script> regex after nested division in if', '<html><script>if ((a + b) / c > 0) /abc\'/.test("Claude");</script></html>'],
    ['inline onclick event handler', '<html><body><button onclick="alert(\'Claude\')">Go</button></body></html>'],
    ['inline onload event handler', '<html><body onload="init(\'token\')">Hi</body></html>'],
    ['<script> attribute containing >', '<html><script data-x="a>b">const m = "Claude";</script></html>'],
  ];

  for (const [label, sample] of badHtmlSamples) {
    const extracted = extractPublicHtmlText(sample);
    assert.equal(hasForbidden(extracted), true, `Expected sanitizer to catch ${label}, got: ${JSON.stringify(extracted)}`);
  }

  for (const [label, jsCode] of [
    ['speller.js string literal', 'const label = "Built by Claude ($5)";'],
    ['speller.js template literal', 'const msg = `Price ${n} usd`;'],
  ]) {
    const extracted = extractJsStringLiterals(jsCode).join('\n');
    assert.equal(hasForbidden(extracted), true, `Expected JS extractor to catch ${label}`);
  }

  const safeHtml = [
    '<html><head><style>canvas { cursor: grab; }</style></head>',
    '<body><div style="cursor: pointer;">Hi</div>',
    '<button onclick="handleTokens(state.tokens)">Go</button>',
    '<script type="module">',
    '// user\'s tokens should not break lexer',
    'const clean = word.replace(/[^A-Z0-9]/g, "");',
    'const ratio = (a + b) / c; const m = obj.if(1) / 2;',
    's.tokens.forEach((t) => state.tokens.push(t));',
    '</script></body></html>',
  ].join('\n');
  const safeExtracted = extractPublicHtmlText(safeHtml);
  assert.equal(hasForbidden(safeExtracted), false, `False positive on safe HTML/JS: ${JSON.stringify(safeExtracted)}`);
});

test('fetchDeskCredits merges validated fallback beneath live Desk merged items (live wins)', async () => {
  const work = mkdtempSync(join(tmpdir(), 'asl-credits-merge-'));
  try {
    const fallbackPath = join(work, 'fallback.json');
    const outPath = join(work, 'out.json');
    writeFileSync(fallbackPath, JSON.stringify({
      schema: 'loopfunder-desk-credits-v1',
      slug: 'fingerspelling-asl',
      items: {
        '0': { maker: '~atlas-signer', makers: ['~atlas-signer'] },
        a: { maker: '~old-signer', makers: ['~old-signer'] },
        d: { maker: '~atlas-signer', makers: ['~atlas-signer'] },
      },
    }));

    const res = await fetchDeskCredits({
      slug: 'fingerspelling-asl',
      outPath,
      fallbackPath,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          items: [
            { item_id: 'a', state: 'merged', by: 'msanchezgrice', makers: ['msanchezgrice'] },
            { item_id: 'd', state: 'open', by: null },
          ],
        }),
      }),
    });

    assert.equal(res.source, 'live');
    assert.equal(res.count, 3);
    assert.equal(res.liveCount, 1);
    const written = JSON.parse(readFileSync(outPath, 'utf8'));
    assert.equal(written.items['0'].maker, '~atlas-signer');
    assert.equal(written.items.d.maker, '~atlas-signer');
    assert.equal(written.items.a.maker, 'msanchezgrice');

    const loaded = loadDeskCredits(REPO_ROOT, outPath);
    assert.equal(loaded.get('0')?.maker, '~atlas-signer');
    assert.equal(loaded.get('a')?.maker, 'msanchezgrice');
    assert.equal(loaded.get('d')?.maker, '~atlas-signer');

    // Full 36-slot fallback + partial live API must satisfy buildRelease without missing-maker failure
    const fullOutPath = join(work, 'full-out.json');
    const releaseOut = join(work, 'rel');
    const fullRes = await fetchDeskCredits({
      slug: 'fingerspelling-asl',
      outPath: fullOutPath,
      fallbackPath: join(REPO_ROOT, 'desk', 'credits.json'),
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          items: [
            { item_id: 'a', state: 'merged', by: 'msanchezgrice', makers: ['msanchezgrice'] },
            { item_id: 'd', state: 'open', by: null },
          ],
        }),
      }),
    });
    assert.equal(fullRes.count, 36);
    const rel = buildRelease({
      root: REPO_ROOT,
      outDir: releaseOut,
      commit: FAKE_COMMIT,
      creditsPath: fullOutPath,
      usdz: false,
      log: null,
    });
    assert.equal(rel.catalog.counts.poses, 36);
    assert.equal(rel.catalog.poses.find((p) => p.id === 'a')?.maker, 'msanchezgrice');
    assert.equal(rel.catalog.poses.find((p) => p.id === '0')?.maker, '~atlas-signer');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('fetchDeskCredits rejects invalid or malicious fallback files both online and offline', async () => {
  const work = mkdtempSync(join(tmpdir(), 'asl-credits-bad-'));
  try {
    const validLiveFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        items: [{ item_id: 'a', state: 'merged', by: '~atlas-signer', makers: ['~atlas-signer'] }],
      }),
    });
    const offlineFetch = async () => { throw new Error('network down'); };

    const badFallbacks = [
      ['wrong schema', { schema: 'wrong-schema', slug: 'fingerspelling-asl', items: {} }],
      ['array items', { schema: 'loopfunder-desk-credits-v1', slug: 'fingerspelling-asl', items: [] }],
      ['wrong slug', { schema: 'loopfunder-desk-credits-v1', slug: 'other-project', items: {} }],
      ['empty maker', { schema: 'loopfunder-desk-credits-v1', slug: 'fingerspelling-asl', items: { a: { maker: '' } } }],
      ['invalid handle', { schema: 'loopfunder-desk-credits-v1', slug: 'fingerspelling-asl', items: { a: { maker: 'bad handle!' } } }],
      ['placeholder maker', { schema: 'loopfunder-desk-credits-v1', slug: 'fingerspelling-asl', items: { a: { maker: 'contributor' } } }],
      ['bot maker', { schema: 'loopfunder-desk-credits-v1', slug: 'fingerspelling-asl', items: { a: { maker: 'github-actions[bot]' } } }],
      ['disallowed vendor maker', { schema: 'loopfunder-desk-credits-v1', slug: 'fingerspelling-asl', items: { a: { maker: 'claude-bot' } } }],
    ];

    for (const [label, doc] of badFallbacks) {
      const fbPath = join(work, `${label.replace(/[^a-z0-9]+/gi, '-')}.json`);
      const outPath = join(work, `out-${label.replace(/[^a-z0-9]+/gi, '-')}.json`);
      writeFileSync(fbPath, JSON.stringify(doc));

      await assert.rejects(
        () => fetchDeskCredits({ slug: 'fingerspelling-asl', outPath, fallbackPath: fbPath, fetchImpl: validLiveFetch }),
        Error,
        `Expected online fetchDeskCredits to reject bad fallback (${label})`,
      );
      await assert.rejects(
        () => fetchDeskCredits({ slug: 'fingerspelling-asl', outPath, fallbackPath: fbPath, fetchImpl: offlineFetch }),
        Error,
        `Expected offline fetchDeskCredits to reject bad fallback (${label})`,
      );
    }

    // Dirty live handle must also fail closed rather than silently falling back to valid desk/credits.json
    const goodFallback = join(work, 'good.json');
    writeFileSync(goodFallback, JSON.stringify({
      schema: 'loopfunder-desk-credits-v1',
      slug: 'fingerspelling-asl',
      items: { a: { maker: '~atlas-signer', makers: ['~atlas-signer'] } },
    }));
    await assert.rejects(
      () => fetchDeskCredits({
        slug: 'fingerspelling-asl',
        outPath: join(work, 'dirty-live-out.json'),
        fallbackPath: goodFallback,
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            items: [{ item_id: 'a', state: 'merged', by: 'neon-seed', makers: ['neon-seed'] }],
          }),
        }),
      }),
      /disallowed vendor or model name/,
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('release.yml workflow is tag/dispatch-only with contents:write and zero secrets', () => {
  const wfPath = join(REPO_ROOT, '.github', 'workflows', 'release.yml');
  assert.equal(existsSync(wfPath), true, 'missing .github/workflows/release.yml');
  const wf = readFileSync(wfPath, 'utf8');
  assert.doesNotMatch(wf, /\bpull_request\b|\bpull_request_target\b/);
  assert.doesNotMatch(wf, /secrets\./);
  assert.match(wf, /permissions:\s*\n\s+contents:\s*write/);
  assert.match(wf, /GH_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}/);
  assert.match(wf, /\^\(latest\|v\[0-9A-Za-z\._-\]\+\)\$/);
  assert.match(wf, /--notes-file\s+dist\/release-notes\.md/);
  assert.match(wf, /CREDITS\.txt/);
  assert.match(wf, /build-release\.mjs/);
});

test('release.yml and main.yml invoke fetch-desk-credits.mjs fail-closed without || cp or || true', () => {
  for (const file of ['release.yml', 'main.yml']) {
    const wfPath = join(REPO_ROOT, '.github', 'workflows', file);
    assert.equal(existsSync(wfPath), true, `missing .github/workflows/${file}`);
    const wf = readFileSync(wfPath, 'utf8');
    assert.match(wf, /node tools\/remix\/fetch-desk-credits\.mjs[^\n]*--fallback desk\/credits\.json/);
    assert.doesNotMatch(
      wf,
      /fetch-desk-credits\.mjs[^\n]*(?:\|\||;\s*true\b)/,
      `${file} must not wrap fetch-desk-credits.mjs in || cp, || true, or any || fallback`,
    );
  }
});

test('fetchDeskCredits --require-complete rejects partial boards before writing and accepts complete boards', async () => {
  const work = mkdtempSync(join(tmpdir(), 'asl-credits-complete-'));
  try {
    const partialOut = join(work, 'partial.json');
    await assert.rejects(
      () => fetchDeskCredits({
        slug: 'fingerspelling-asl',
        outPath: partialOut,
        requireComplete: true,
        posesDir: join(REPO_ROOT, 'poses'),
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            items: [
              { item_id: 'a', state: 'merged', by: '~atlas-signer' },
              { item_id: 'b', state: 'merged', by: '~atlas-signer' },
              { item_id: 'c', state: 'merged', by: '~atlas-signer' },
              { item_id: 'l', state: 'merged', by: '~atlas-signer' },
              { item_id: 'y', state: 'merged', by: '~atlas-signer' },
            ],
          }),
        }),
      }),
      /Live Desk credits incomplete.*missing 31 built pose/,
    );
    assert.equal(existsSync(partialOut), false, 'partial fetch must throw before writing outPath');

    const slotSubsetOut = join(work, 'subset-fail.json');
    await assert.rejects(
      () => fetchDeskCredits({
        slug: 'fingerspelling-asl',
        outPath: slotSubsetOut,
        requireComplete: true,
        requiredSlots: 'a,b',
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            items: [{ item_id: 'a', state: 'merged', by: '~atlas-signer' }],
          }),
        }),
      }),
      /missing 1 built pose\(s\) \(b\)/,
    );

    const allSlots = [...'abcdefghijklmnopqrstuvwxyz', ...'0123456789'];
    const fullOut = join(work, 'full.json');
    const okRes = await fetchDeskCredits({
      slug: 'fingerspelling-asl',
      outPath: fullOut,
      requireComplete: true,
      posesDir: join(REPO_ROOT, 'poses'),
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          items: allSlots.map((id) => ({ item_id: id, state: 'merged', by: '~atlas-signer' })),
        }),
      }),
    });
    assert.equal(okRes.count, 36);
    assert.equal(existsSync(fullOut), true);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('standalone build-speller-bundle.mjs includes AR Quick Look links and escapes HTML/slot values', () => {
  const work = mkdtempSync(join(tmpdir(), 'asl-standalone-'));
  try {
    buildSpellerArtifacts({ standaloneOutDir: work });
    const standalone = readFileSync(join(work, 'speller.html'), 'utf8');
    assert.ok(standalone.includes('MACHINE-CHECKED · PENDING FLUENT DEAF SIGNER REVIEW'));
    const relativeImport = standalone.split('\n').find(line => /^\s*import .* from ['"]\./.test(line));
    assert.equal(relativeImport, undefined, 'standalone exports must inline every local scene module');
    assert.ok(standalone.includes('isHttp'));
    assert.ok(standalone.includes('rel="ar"'));
    assert.ok(standalone.includes('part.usdz'));
    assert.ok(standalone.includes('part.glb'));
    assert.ok(standalone.includes('part.gltf'));
    assert.ok(standalone.includes('pose.json'));
    assert.ok(standalone.includes('catalog.json'));
    assert.ok(standalone.includes('encodeURIComponent'));
    assert.ok(standalone.includes('escapeHtml(slot)'));
    assert.ok(standalone.includes('escapeHtml(L)'));
    assert.ok(standalone.includes('escapeHtml(s.meta.note)'));
    // The zero-CORS export has its own script without the share helpers; it must not show
    // share/save buttons that would do nothing.
    assert.ok(!standalone.includes('id="share-link-btn"'), 'standalone export must not carry inert share buttons');
    assert.ok(!standalone.includes('id="save-btn"'), 'standalone export must not carry inert save buttons');

    const indexHtml = readFileSync(join(REPO_ROOT, 'index.html'), 'utf8');
    assert.ok(indexHtml.includes('encodeURIComponent'));
    assert.ok(indexHtml.includes('escapeHtml(slot)'));
    assert.ok(indexHtml.includes('escapeHtml(L)'));
    assert.ok(indexHtml.includes('escapeHtml(s.meta.note)'));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('build-speller-bundle.mjs executes CLI entrypoint when invoked via a symlinked directory path', () => {
  const work = mkdtempSync(join(tmpdir(), 'asl-speller-symlink-'));
  try {
    const miniRepo = join(work, 'real-repo');
    const linkRepo = join(work, 'symlink-repo');
    const outDir = join(work, 'standalone');
    mkdirSync(join(miniRepo, 'poses', 'a'), { recursive: true });
    for (const file of ['reviews.json', 'index.html']) {
      cpSync(join(REPO_ROOT, file), join(miniRepo, file));
    }
    for (const dir of ['vendor', 'src', 'tools']) {
      cpSync(join(REPO_ROOT, dir), join(miniRepo, dir), { recursive: true });
    }
    for (const f of ['pose.json', 'part.json', 'part.gltf']) {
      cpSync(join(REPO_ROOT, 'poses', 'a', f), join(miniRepo, 'poses', 'a', f));
    }
    symlinkSync(miniRepo, linkRepo);

    execFileSync(
      process.execPath,
      [join(linkRepo, 'tools', 'build-speller-bundle.mjs'), '--standalone-dir', outDir],
      { cwd: work, encoding: 'utf8' },
    );

    assert.equal(existsSync(join(outDir, 'speller.html')), true, 'symlinked CLI invocation must produce speller.html');
    assert.equal(existsSync(join(miniRepo, 'poses', 'index.json')), true);
    assert.equal(existsSync(join(miniRepo, 'poses', 'speller-bundle.json')), true);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
