/* Vendored from https://loopfunder.com/js/project-bar.js. Do not edit here: change it in loopfunder/loopfunder and run scripts/sync-project-bar.mjs. */
/* Loopfunder project bar: the shared frame on every Help build project site.

   Each site adds one line, as early as it likes:
     <script src="https://loopfunder.com/js/project-bar.js" data-project="hospital-prices" defer></script>

   Options on the script tag:
     data-project   the desk slug (required)
     data-mode      "bar" (default): a 44 px strip at the very top of the page, in the normal flow
                    "pill": a small floating pill, for full-screen pages (3D viewers, games, the premiere)
     data-position  pill only: "bottom-left" (default), "bottom-right", "top-left" or "top-right"

   The bar draws inside a Shadow DOM so the site's own CSS can't restyle it, and the site's look stays
   exactly as it is underneath. Name and progress come from the public desk read
   (GET /api/desk?action=projects). If that read fails, the bar still shows the mark, the slug's name
   and the link back. Nothing here blocks or breaks the host page. */
(function () {
  'use strict';

  var ORIGIN = 'https://loopfunder.com';
  var SLUG = /^[a-z0-9][a-z0-9-]{1,62}$/;
  var POSITIONS = ['bottom-left', 'bottom-right', 'top-left', 'top-right'];

  function titleFromSlug(slug) {
    return String(slug).split('-').map(function (w) { return w ? w[0].toUpperCase() + w.slice(1) : w; }).join(' ');
  }

  function plural(n, one, many) { return n === 1 ? one : many; }

  // Pure: what the bar says for one desk project record (or none). Exported for tests.
  function describe(slug, project) {
    var page = ORIGIN + '/help-build/' + slug;
    var base = {
      slug: slug,
      name: titleFromSlug(slug),
      status: '',
      tone: 'none',
      pageUrl: page,
      action: { label: 'How to help', url: page + '#join', accent: false },
    };
    if (!project || typeof project !== 'object') return base;
    var words = project.words || {};
    var built = Number.isFinite(project.built) ? Math.max(0, project.built) : null;
    var total = Number.isFinite(project.total) ? Math.max(0, project.total) : null;
    var open = Number.isFinite(project.open) ? Math.max(0, project.open) : 0;
    var noun = plural(total === null ? built : total, words.built_one || 'piece', words.built_many || 'pieces');
    var out = Object.assign({}, base, { name: String(project.title || base.name).slice(0, 80) });
    if (built !== null && total !== null && total > 0 && built >= total) {
      out.status = 'Complete · ' + total + ' of ' + total + ' ' + noun;
      out.tone = 'done';
      out.action = { label: 'More projects', url: ORIGIN + '/help-build/ideas', accent: false };
    } else if (open > 0) {
      out.status = 'Open · ' + (built !== null && total ? built + ' of ' + total + ' ' + noun + ' built' : open + ' open');
      out.tone = 'open';
      out.action = { label: 'Help build with your agent', url: page + '#join', accent: true };
    } else if (built !== null && total) {
      out.status = built + ' of ' + total + ' ' + noun + ' built';
      out.tone = 'busy';
    }
    return out;
  }

  var CSS = [
    ':host{all:initial;display:block}',
    '*{box-sizing:border-box}',
    'a{color:inherit;text-decoration:none}',
    '.bar{display:flex;align-items:center;gap:14px;height:44px;padding:0 20px;background:#fff;border-bottom:1px solid #e4e2dc;',
    'font:500 13.5px/1 "IBM Plex Sans",system-ui,-apple-system,"Segoe UI",sans-serif;color:#111;-webkit-font-smoothing:antialiased}',
    '.m{font:800 17px/1 "Bricolage Grotesque",system-ui,-apple-system,"Segoe UI",sans-serif;letter-spacing:-.03em;white-space:nowrap}',
    '.c{color:#5f5e5a;white-space:nowrap}',
    '.p{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}',
    '.s{color:#5f5e5a;white-space:nowrap;display:inline-flex;align-items:center;gap:6px}',
    '.dot{width:7px;height:7px;border-radius:50%;background:#b8b5ab;flex:none}',
    '.done .dot{background:#2f8a43}.open .dot{background:#E09B2D}',
    '.sp{flex:1}',
    '.back{font-weight:600;border-bottom:1.5px solid #E09B2D;padding-bottom:1px;white-space:nowrap}',
    '.go{display:inline-flex;align-items:center;height:30px;padding:0 12px;border-radius:8px;background:#111;color:#fff;font-weight:600;font-size:13px;white-space:nowrap}',
    '.go.acc{background:#E09B2D;color:#111}',
    'a:focus-visible{outline:2px solid #2a78d6;outline-offset:2px;border-radius:4px}',
    '@media (max-width:760px){.c,.s{display:none}}',
    '@media (max-width:480px){.bar{padding:0 12px;gap:10px}.back{display:none}.go .long{display:none}}',
    '.go .short{display:none}@media (max-width:480px){.go .short{display:inline}}',
    '.pill{position:fixed;z-index:2147483000;display:flex;align-items:center;gap:10px;height:40px;padding:0 5px 0 14px;border-radius:999px;',
    'background:rgba(255,255,255,.97);box-shadow:0 2px 12px rgba(0,0,0,.28);font:500 13px/1 "IBM Plex Sans",system-ui,-apple-system,sans-serif;color:#111;max-width:calc(100vw - 24px)}',
    '.bottom-left{left:12px;bottom:12px}.bottom-right{right:12px;bottom:12px}.top-left{left:12px;top:12px}.top-right{right:12px;top:12px}',
    '.pill .m{font-size:15px}',
    '.pill .p{color:#5f5e5a;font-weight:500;max-width:220px}',
    '.pill .go{border-radius:999px}',
    '.x{all:unset;cursor:pointer;width:24px;height:24px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;color:#5f5e5a;font-size:16px}',
    '.x:hover{background:#f1eee6}.x:focus-visible{outline:2px solid #2a78d6}',
    '@media (max-width:480px){.pill .p{display:none}}',
  ].join('');

  function el(doc, tag, cls, text) {
    var n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text) n.textContent = text;
    return n;
  }

  function link(doc, cls, href, text) {
    var a = el(doc, 'a', cls, text);
    a.href = href;
    return a;
  }

  function actionLink(doc, action, shortLabel) {
    var a = link(doc, 'go' + (action.accent ? ' acc' : ''), action.url);
    a.appendChild(el(doc, 'span', 'long', action.label));
    a.appendChild(el(doc, 'span', 'short', shortLabel));
    return a;
  }

  function render(root, doc, view, mode, position) {
    while (root.lastChild && root.lastChild.nodeName !== 'STYLE') root.removeChild(root.lastChild);
    var wrap;
    if (mode === 'pill') {
      wrap = el(doc, 'nav', 'pill ' + position + ' ' + view.tone);
      wrap.setAttribute('aria-label', 'Loopfunder');
      wrap.appendChild(link(doc, 'm', view.pageUrl, 'Loopfunder'));
      wrap.appendChild(el(doc, 'span', 'p', view.name));
      wrap.appendChild(actionLink(doc, view.action, 'Help'));
      var x = el(doc, 'button', 'x', '×');
      x.type = 'button';
      x.setAttribute('aria-label', 'Hide the Loopfunder bar');
      x.addEventListener('click', function () {
        wrap.remove();
        try { sessionStorage.setItem('lf-bar-hidden', '1'); } catch (e) { /* storage off */ }
      });
      wrap.appendChild(x);
    } else {
      wrap = el(doc, 'nav', 'bar ' + view.tone);
      wrap.setAttribute('aria-label', 'Loopfunder');
      wrap.appendChild(link(doc, 'm', ORIGIN + '/', 'Loopfunder'));
      wrap.appendChild(link(doc, 'c', ORIGIN + '/help-build', '/ Help build /'));
      wrap.appendChild(el(doc, 'span', 'p', view.name));
      if (view.status) {
        var s = el(doc, 'span', 's');
        s.appendChild(el(doc, 'span', 'dot'));
        s.appendChild(doc.createTextNode(view.status));
        wrap.appendChild(s);
      }
      wrap.appendChild(el(doc, 'span', 'sp'));
      wrap.appendChild(link(doc, 'back', view.pageUrl, 'Project page'));
      wrap.appendChild(actionLink(doc, view.action, 'Help'));
    }
    root.appendChild(wrap);
  }

  function mount(doc, script, fetchImpl) {
    var slug = script && script.getAttribute('data-project');
    if (!slug || !SLUG.test(slug)) return null;
    if (doc.querySelector('loopfunder-project-bar')) return null;
    var mode = script.getAttribute('data-mode') === 'pill' ? 'pill' : 'bar';
    var position = script.getAttribute('data-position');
    if (POSITIONS.indexOf(position) < 0) position = 'bottom-left';
    if (mode === 'pill') {
      try { if (sessionStorage.getItem('lf-bar-hidden') === '1') return null; } catch (e) { /* storage off */ }
    }

    var host = doc.createElement('loopfunder-project-bar');
    var root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
    var style = doc.createElement('style');
    style.textContent = CSS;
    root.appendChild(style);
    render(root, doc, describe(slug, null), mode, position);
    doc.body.insertBefore(host, doc.body.firstChild);

    if (typeof fetchImpl === 'function') {
      fetchImpl(ORIGIN + '/api/desk?action=projects', { credentials: 'omit', mode: 'cors' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (data) {
          var list = data && Array.isArray(data.projects) ? data.projects : [];
          var project = list.filter(function (p) { return p && p.slug === slug; })[0];
          if (project) render(root, doc, describe(slug, project), mode, position);
        })
        .catch(function () { /* keep the fallback bar */ });
    }
    return host;
  }

  var api = { describe: describe, mount: mount, ORIGIN: ORIGIN };
  if (typeof globalThis !== 'undefined') globalThis.LoopfunderProjectBar = api;

  if (typeof document !== 'undefined' && document.currentScript) {
    var script = document.currentScript;
    var start = function () { mount(document, script, typeof fetch === 'function' ? fetch.bind(globalThis) : null); };
    if (document.body) start();
    else document.addEventListener('DOMContentLoaded', start, { once: true });
  }
})();
