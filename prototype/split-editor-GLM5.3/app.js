/* Split Editor — vanilla JS, no build.
 * Two synced text panes, line/sentence copy-paste between them, optional git history.
 */
'use strict';

/* ============================ constants ============================ */
const LH = 20;            // line height in px (must match CSS .editor-text line-height)
const PAD_T = 8;           // textarea padding-top (must match CSS)
const LS_KEY = 'sge.state.v1';
const CLIP_LEFT = '## left data:';
const CLIP_RIGHT = '## right data:';

/* ============================ app state ============================ */
const state = {
  server: null,           // /api/ping result or null (standalone mode)
  wrap: true,
  discrete: false,
  panelOpen: true,
  selectedSide: 'left',   // pane the caret is in
  selectedLine: 1,        // 1-based, shared between panes
  copyRecord: null,        // last copy position: {mode, lineIdx, left:{...}|null, right:{...}|null}
  internalClip: null,     // last text written by the app (clipboard fallback)
  panelOverride: false,   // GUI test panel clipboard override
};
const sides = { left: null, right: null };
const els = {};           // dom refs

/* ============================ tiny utils ============================ */
const $ = (id) => document.getElementById(id);
function basename(p){ return (p || '').split(/[\\/]/).pop() || p; }
function debounce(fn, ms){ let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
function trunc(s, n = 24){ s = String(s); return s.length > n ? s.slice(0, n) + '...' : s; }
function esc(s){ return s.replace(/&/g, '&amp;').replace(/</g, '&lt;'); }

let toastTimer;
function toast(msg){
  els.toast.textContent = msg;
  els.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('show'), 2400);
}
function log(msg, cls){
  const d = document.createElement('div');
  if (cls) d.className = cls;
  const t = new Date().toTimeString().slice(0, 8);
  d.textContent = t + '  ' + msg;
  els.tpLog.appendChild(d);
  while (els.tpLog.childNodes.length > 300) els.tpLog.firstChild.remove();
  els.tpLog.scrollTop = els.tpLog.scrollHeight;
}

/* ============================ side construction ============================ */
function makeSide(name){
  const pane = document.createElement('section');
  pane.className = 'pane';
  pane.dataset.side = name;
  pane.innerHTML = `
    <div class="pane-bar">
      <button class="btn small open" title="open a file into this pane">Open...</button>
      <span class="path" title="">(no file)</span>
      <span class="dirty" hidden>&#9679;</span>
      <select class="history" title="historical versions of this file (git)" hidden>
        <option value="current">current</option>
      </select>
      <span class="savegap"></span>
      <button class="btn small save" disabled title="write file to disk (browser storage in standalone mode)">Save</button>
      <button class="btn small commit" hidden title="commit ONLY this file to git (inits repo if needed)">Commit</button>
      <button class="btn small dl" hidden title="download content as a file">Download</button>
    </div>
    <div class="commit-row" hidden>
      <input type="text" class="commit-msg" placeholder="commit message" spellcheck="false">
      <button class="btn small commit-go">Commit now</button>
      <button class="btn small commit-x" title="cancel">&times;</button>
    </div>
    <div class="editor">
      <div class="gutter-clip"><div class="gutter-inner"></div></div>
      <div class="edit-clip">
        <div class="overlay"><div class="overlay-inner editor-text"></div></div>
        <textarea class="editor-text" spellcheck="false" autocomplete="off" autocapitalize="off" wrap="soft"></textarea>
      </div>
    </div>
    <div class="pane-status">Ln 1, Col 1</div>`;
  const q = (sel) => pane.querySelector(sel);
  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.style.display = 'none';
  pane.appendChild(fileInput);
  document.getElementById('panes').appendChild(name === 'left' ? pane : pane);

  const side = {
    name,
    els: {
      pane, open: q('.open'), path: q('.path'), dirty: q('.dirty'), hist: q('.history'),
      save: q('.save'), commit: q('.commit'), dl: q('.dl'), fileInput,
      commitRow: q('.commit-row'), commitMsg: q('.commit-msg'),
      commitGo: q('.commit-go'), commitX: q('.commit-x'),
      ta: q('textarea'), overlay: q('.overlay'), overlayInner: q('.overlay-inner'),
      gutter: q('.gutter-clip'), gutterInner: q('.gutter-inner'),
      editClip: q('.edit-clip'), status: q('.pane-status'),
    },
    path: null, content: '', viewing: 'current', versionText: null,
    dirty: false, diff: null,
    /* incremental line model — see the layout / measurement section */
    lines: [''], lineHeights: [LH], cum: [0, LH], topLine: 0, cursorLine: 0, cursorCol: 0,
    olMap: new Map(), gMap: new Map(), olPool: [], gPool: [],
    _raw: '', _cw: 0, _wrap: null, _splits: 0, _scans: 0,
    _mirror: null, _mirrorW: 0, _gw: 0, _prog: false, _spanIdx: -1,
  };
  wireSide(side);
  return side;
}

function wireSide(side){
  const ta = side.els.ta;

  ta.addEventListener('input', () => {
    if (side.viewing !== 'current') return;
    side.content = ta.value;
    markDirty(side);
    scheduleRelayout(side);
    schedulePersist();
  });

  ta.addEventListener('scroll', () => {
    paint(side);                     /* cheap virtualized repaint of this pane */
    if (!side._prog) syncFrom(side); /* broadcast only real user scrolling */
  });

  // caret tracking
  for (const ev of ['click', 'keyup', 'focus']) ta.addEventListener(ev, () => updateCursor(side));
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault();
      if (side.viewing === 'current') {
        ta.setRangeText('\t', ta.selectionStart, ta.selectionEnd, 'end');
        side.content = ta.value;
        markDirty(side);
        scheduleRelayout(side);
        schedulePersist();
      }
    }
  });

  side.els.open.addEventListener('click', () => {
    if (state.server) showOpenDialog(side);
    else side.els.fileInput.click();
  });

  side.els.fileInput.addEventListener('change', async () => {
    const f = side.els.fileInput.files && side.els.fileInput.files[0];
    if (!f) return;
    const text = await f.text();
    side.path = f.name;
    side.content = text;
    side.viewing = 'current'; side.versionText = null; side.diff = null;
    side.els.ta.readOnly = false; side.els.ta.value = text;
    side.els.ta.setSelectionRange(0, 0);
    side.dirty = false;
    side.els.path.textContent = f.name + ' (browser storage)';
    updateDots(side); updateModeUI();
    relayout(side); updateStatus(side);
    log('imported ' + f.name + ' (' + text.split('\n').length + ' lines) — standalone mode');
    persistNow();
  });

  side.els.save.addEventListener('click', () => saveSide(side));

  side.els.commit.addEventListener('click', () => {
    if (!side.path) { toast('open a file in this pane first'); return; }
    if (side.viewing !== 'current') { toast('switch back to current before committing'); return; }
    side.els.commitRow.hidden = false;
    side.els.commitMsg.value = 'update ' + basename(side.path);
    side.els.commitMsg.focus();
  });
  side.els.commitGo.addEventListener('click', () => doCommit(side));
  side.els.commitMsg.addEventListener('keydown', (e) => { if (e.key === 'Enter') doCommit(side); });
  side.els.commitX.addEventListener('click', () => { side.els.commitRow.hidden = true; });

  side.els.dl.addEventListener('click', () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([side.content], { type: 'text/plain' }));
    a.download = basename(side.path) || (side.name + '.txt');
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  });

  side.els.hist.addEventListener('change', () => showVersion(side, side.els.hist.value));

  side.els.gutterInner.addEventListener('click', (e) => {
    const t = e.target.closest('.g-num');
    if (!t) return;
    setCursor(side.name, Number(t.dataset.i) + 1, 0);
  });
}

/* ============================ content helpers ============================ */
/* lines are cached on each side and kept in sync with the textarea value by
 * refreshMetrics() — no re-splitting of the whole text on every call */
function linesOf(side){
  return side.lines;
}
function getLine(side, i){
  return (i >= 0 && i < side.lines.length) ? side.lines[i] : null;
}
function setSideContent(side, text, opts = {}){
  side.content = text;
  if (side.viewing === 'current'){
    side.els.ta.value = text;
    side.els.ta.setSelectionRange(0, 0);   /* keep the deferred caret-reveal at the top */
    if (!opts.keepClean) markDirty(side);
  }
  relayout(side, { keepTop: true });
  syncFrom(side);
  updateStatus(side);
}
function markDirty(side){
  side.dirty = true;
  updateDots(side);
}
function updateDots(side){
  side.els.dirty.hidden = !side.dirty;
  side.els.save.disabled = state.server ? !side.path : false;
}
function detachPath(side){
  side.path = null; side.dirty = false; side.viewing = 'current';
  side.versionText = null; side.diff = null;
  side.els.ta.readOnly = false;
  side.els.path.textContent = '(no file)';
  side.els.path.title = '';
  updateDots(side); updateModeUI();
}

/* ============================ layout / measurement ============================ */
/* Incremental line model, kept per pane:
 *   side.lines        cached logical lines (split of the textarea value)
 *   side.lineHeights  rendered height of each line, including soft-wrap rows
 *   side.cum          prefix sums: cum[i] = pixel top of line i (excl. padding)
 *
 * Wrapped heights come from an offscreen mirror div that reproduces the
 * textarea's exact wrap metrics; a canvas measureText pre-filter skips lines
 * that cannot wrap, so only lines that really wrap pay for a layout. Typing
 * re-measures only the edited lines (common prefix/suffix), and the overlay /
 * gutter render only the visible window plus the selected line — the whole
 * text is never re-rendered. */

const MONO_STACK = 'ui-monospace,"Cascadia Mono","JetBrains Mono",Menlo,Consolas,"DejaVu Sans Mono",monospace';
let _ctx2d = null;
function measureCtx(){
  if (!_ctx2d){
    _ctx2d = document.createElement('canvas').getContext('2d');
    _ctx2d.font = '13px ' + MONO_STACK;
  }
  return _ctx2d;
}

function ensureMirror(side){
  if (!side._mirror){
    const m = document.createElement('div');
    m.className = 'editor-text measure-mirror';
    document.body.appendChild(m);
    side._mirror = m;
  }
  const cw = side.els.ta.clientWidth;
  if (side._mirrorW !== cw){
    side._mirrorW = cw;
    side._mirror.style.width = cw + 'px';
  }
  return side._mirror;
}

/* wrapped heights for the given texts — all wrap candidates are laid out in
 * ONE mirror batch (append every div first, then read the heights once) */
function measureLines(side, texts){
  const n = texts.length;
  side._scans += n;
  if (!state.wrap){
    const H = new Array(n);
    for (let i = 0; i < n; i++) H[i] = LH;
    return H;
  }
  const cw = Math.max(40, side.els.ta.clientWidth - 20);   /* minus horizontal padding */
  const ctx = measureCtx();
  const H = new Array(n);
  const need = [];
  for (let i = 0; i < n; i++){
    const t = texts[i];
    if (t.length === 0 || (t.indexOf('\t') < 0 && ctx.measureText(t).width <= cw - 2)) H[i] = LH;
    else need.push(i);
  }
  if (need.length){
    const m = ensureMirror(side);
    const frag = document.createDocumentFragment();
    const nodes = new Array(need.length);
    for (let k = 0; k < need.length; k++){
      const d = document.createElement('div');
      d.className = 'm-line';
      d.textContent = texts[need[k]];
      frag.appendChild(d);
      nodes[k] = d;
    }
    m.textContent = '';
    m.appendChild(frag);
    for (let k = 0; k < need.length; k++){    /* one reflow for the whole batch */
      const h = nodes[k].offsetHeight;
      H[need[k]] = (h > 0 && h >= LH) ? h : LH;
    }
    m.textContent = '';
  }
  return H;
}

/* update side.lines / lineHeights / cum. modes:
 *   'full'    — the whole content was replaced (open, paste, load, ...)
 *   'edit'    — small in-place edit: only the changed lines re-measured
 *   'metrics' — same text, but wrap width or wrap mode changed            */
function refreshMetrics(side, mode){
  const ta = side.els.ta;
  if (ta.clientWidth !== side._cw || state.wrap !== side._wrap){
    side._cw = ta.clientWidth;
    side._wrap = state.wrap;
    if (mode !== 'full') mode = 'metrics';
  }
  if (mode !== 'edit' && ta.value !== side._raw) mode = 'full';   /* edit mode trusts the caller */

  if (mode === 'full'){
    side._raw = ta.value;
    side.lines = ta.value.split('\n');
    side._splits++;
    side.lineHeights = measureLines(side, side.lines);
  } else if (mode === 'edit'){
    if (ta.value !== side._raw){
      const oldL = side.lines;
      const newL = ta.value.split('\n');
      side._splits++;
      const min = Math.min(oldL.length, newL.length);
      let p = 0;
      while (p < min && oldL[p] === newL[p]) p++;
      let sfx = 0;
      while (sfx < min - p && oldL[oldL.length - 1 - sfx] === newL[newL.length - 1 - sfx]) sfx++;
      const mid = newL.slice(p, newL.length - sfx);
      const midH = measureLines(side, mid);
      side.lineHeights = side.lineHeights.slice(0, p).concat(midH, side.lineHeights.slice(side.lineHeights.length - sfx));
      side.lines = newL;
      side._raw = ta.value;
    }
  } else {                                        /* metrics */
    side.lineHeights = measureLines(side, side.lines);
  }

  const H = side.lineHeights, n = H.length;       /* prefix sums — plain loop, no DOM */
  const c = new Array(n + 1);
  c[0] = 0;
  for (let i = 0; i < n; i++) c[i + 1] = c[i] + H[i];
  side.cum = c;

  const gw = 12 + Math.max(3, String(n).length) * 8 + 8;
  if (side._gw !== gw){
    side._gw = gw;
    side.els.gutter.style.width = gw + 'px';
    side._cw = ta.clientWidth;   /* the gutter resize changes the text width — keep _cw exact,
                                    otherwise the next edit would misdetect a width change */
  }
  side.els.overlayInner.style.width = state.wrap ? (ta.clientWidth + 'px') : 'max-content';
}

function relayout(side, opts = {}){
  const mode = opts.mode || 'full';
  refreshMetrics(side, mode);
  const ta = side.els.ta;
  if (opts.keepTop){
    const t = offsetOfLine(side, Math.min(side.topLine, side.lines.length - 1));
    if (Math.abs(ta.scrollTop - t) > 0.5) setScrollTop(side, t);
  }
  if (mode === 'edit' && document.activeElement === ta) ensureCaretVisible(side);
  updateSelectionRender();
  updateStatus(side);
}

/* ---------- virtualized overlay + gutter (visible window + selected line) --- */
function layerNode(side, kind){
  const d = document.createElement('div');
  d.className = (kind === 'ol') ? 'ol-line' : 'g-num';
  (kind === 'ol' ? side.els.overlayInner : side.els.gutterInner).appendChild(d);
  return d;
}

/* sentence span inside an overlay line: plain - highlighted - plain */
function fillSpan(node, text, a, b){
  node.textContent = '';
  node.appendChild(document.createTextNode(text.slice(0, a)));
  const sp = document.createElement('span');
  sp.className = 'hl-sent';
  sp.textContent = text.slice(a, b);
  node.appendChild(sp);
  node.appendChild(document.createTextNode(text.slice(b)));
}

function renderLayer(side, kind, must, decorate){
  const map = (kind === 'ol') ? side.olMap : side.gMap;
  const pool = (kind === 'ol') ? side.olPool : side.gPool;
  for (const [i, node] of map){
    if (!must.has(i)){                        /* recycle out-of-window nodes */
      map.delete(i);
      node.classList.remove('sel', 'diff-old');
      node.textContent = '';
      node.style.display = 'none';
      pool.push(node);
    }
  }
  const c = side.cum, H = side.lineHeights;
  for (const i of must){
    let node = map.get(i);
    const isNew = !node;
    if (isNew){
      node = pool.pop() || layerNode(side, kind);
      node.style.display = '';
      map.set(i, node);
    }
    node.dataset.i = String(i);
    node.style.top = (PAD_T + c[i]) + 'px';  /* wrap-aware: counts soft rows */
    node.style.height = H[i] + 'px';         /* highlight covers ALL wrapped rows */
    decorate(i, node, isNew);
  }
}

function renderSide(side){
  const ta = side.els.ta;
  const n = side.lines.length;
  const st = ta.scrollTop;
  const vh = ta.clientHeight || 400;

  const li = Math.max(0, Math.min(state.selectedLine - 1, n - 1));   /* shared selected line */
  const selIdx = Math.max(0, Math.min((li < side.topLine) ? side.topLine : li, n - 1));

  const first = Math.max(0, lineAtOffset(side, st) - 1);
  const last = Math.min(n - 1, lineAtOffset(side, st + Math.max(0, vh - 2 * PAD_T)) + 1);
  const must = new Set();
  for (let i = first; i <= last; i++) must.add(i);
  must.add(selIdx);      /* the selected line is always rendered, in both panes */
  must.add(li);

  /* selected sentence: segment of the primary pane's cursor line; the other
   * pane gets the sentence with the same index on the synced line */
  const pri = sides[state.selectedSide] || sides.left;
  const other = sides[pri.name === 'left' ? 'right' : 'left'];
  const seg = (getLine(pri, li) != null) ? segmentAt(getLine(pri, li), pri.cursorCol) : null;
  const otherLine = getLine(other, li);
  const oseg = (seg && otherLine != null) ? segments(otherLine).find((x) => x.i === seg.i) : null;
  const prevSpanIdx = side._spanIdx;   /* the line that still carries the old sentence span */
  side._spanIdx = ((side === pri) ? seg : oseg) ? li : -1;

  renderLayer(side, 'ol', must, (i, node, isNew) => {
    if (isNew || i === li || i === prevSpanIdx){
      const s = (side === pri) ? seg : oseg;
      if (i === li && s) fillSpan(node, side.lines[i], s.start, s.end);
      else node.textContent = side.lines[i];
    }
    node.classList.toggle('sel', i === selIdx);
    if (side.diff && !side.diff.tooBig) node.classList.toggle('diff-old', side.diff.histDiff.has(i));
  });
  renderLayer(side, 'g', must, (i, node, isNew) => {
    if (isNew) node.textContent = String(i + 1);
    node.classList.toggle('sel', i === selIdx);
  });
}

function paint(side){
  applyTransforms(side);
  renderSide(side);
}

function updateSelectionRender(){
  paint(sides.left);
  paint(sides.right);
  updateReadout();
}

function lineAtOffset(side, st){
  const c = side.cum, n = c.length - 1;
  if (n <= 0) return 0;
  let lo = 0, hi = n - 1, res = 0;
  while (lo <= hi){
    const mid = (lo + hi) >> 1;
    if (PAD_T + c[mid] <= st + 0.6){ res = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return res;
}
function offsetOfLine(side, i){
  const n = side.cum.length - 1;
  if (n <= 0) return 0;
  i = Math.max(0, Math.min(i, n - 1));
  return PAD_T + side.cum[i];
}

function applyTransforms(side){
  const ta = side.els.ta, st = ta.scrollTop, sl = ta.scrollLeft;
  side.els.overlayInner.style.transform = 'translate(' + (-sl) + 'px,' + (-st) + 'px)';
  side.els.gutterInner.style.transform = 'translateY(' + (-st) + 'px)';
  side.topLine = Math.min(lineAtOffset(side, st), Math.max(0, side.lines.length - 1));
}

/* programmatic scrollTop writes set a guard flag so the pane's own scroll
 * listener repaints but does not re-broadcast (no ping-pong) */
function setScrollTop(side, v){
  const ta = side.els.ta;
  if (Math.abs(ta.scrollTop - v) <= 0.5) return false;
  side._prog = true;
  ta.scrollTop = v;
  requestAnimationFrame(() => { side._prog = false; });
  return true;
}

/* line-based scroll sync between the two panes: the same logical top line.
 * Wrap-aware — each pane is set to ITS OWN pixel offset of that line, so a
 * pane whose copy of a line is longer (soft-wraps to more rows) still lines up. */
function syncFrom(src){
  const st0 = src.els.ta.scrollTop;
  const topIdx = lineAtOffset(src, st0);
  if (state.discrete){
    const snap = offsetOfLine(src, topIdx);
    if (Math.abs(snap - st0) > 0.5) setScrollTop(src, snap);
  }
  for (const s of [sides.left, sides.right]){
    if (s === src) continue;
    const t = offsetOfLine(s, topIdx);
    if (Math.abs(s.els.ta.scrollTop - t) > 0.5) setScrollTop(s, t);
  }
  updateSelectionRender();
}

const _pending = new Set();
function scheduleRelayout(side){
  if (_pending.has(side)) return;
  _pending.add(side);
  requestAnimationFrame(() => {
    _pending.delete(side);
    relayout(side, { keepTop: true, mode: 'edit' });
    syncFrom(side);
  });
}

/* ============================ cursor / selection ============================ */
function updateCursor(side){
  const ta = side.els.ta;
  const v = ta.value, p = ta.selectionStart;
  const before = v.slice(0, p);
  const li = before.length ? before.split('\n').length - 1 : 0;
  const col = p - (before.lastIndexOf('\n') + 1);
  side.cursorLine = li;
  side.cursorCol = col;
  state.selectedSide = side.name;
  state.selectedLine = li + 1;
  /* sync the selected line into BOTH panes, wrap-aware: the other pane
   * scrolls the same logical line into view even when tall soft-wrapped
   * lines sit above it (a wrapped line counts as several visual rows) */
  revealLine(side, li);
  revealLine(sides[side.name === 'left' ? 'right' : 'left'], li);
  updateSelectionRender();
  updateStatus(side);
  schedulePersist();
}

function setCursor(sideName, line1, col, opts = {}){
  const s = sides[sideName];
  const lines = linesOf(s);
  let li = Math.max(0, Math.min(line1 - 1, lines.length - 1));
  const L = lines[li] || '';
  const c = Math.max(0, Math.min(col, L.length));
  let off = 0;
  for (let i = 0; i < li; i++) off += lines[i].length + 1;
  off += c;
  const ta = s.els.ta;
  if (opts.focus !== false) ta.focus();
  ta.setSelectionRange(off, off);
  updateCursor(s);
  ensureCaretVisible(s);
}

/* programmatic cursor moves should reveal the caret line (browsers do not
 * reliably scroll on setSelectionRange, esp. after a value replacement) */
function ensureCaretVisible(s){
  revealLine(s, s.cursorLine);
}

/* bring logical line li of pane s into view — only when it is fully out of
 * view. All math uses cum[] offsets, so lines that soft-wrap to many visual
 * rows are positioned correctly in EITHER pane ("wrap long lines" counted). */
function revealLine(s, li){
  const n = s.lines.length;
  if (n <= 0) return;
  li = Math.max(0, Math.min(li, n - 1));
  const ta = s.els.ta;
  const vh = ta.clientHeight;
  if (vh < 40) return;
  const top = PAD_T + s.cum[li];
  const h = s.lineHeights[li] || LH;
  if (top + h <= ta.scrollTop + PAD_T || top >= ta.scrollTop + vh - PAD_T){
    if (h > vh - 2 * PAD_T) setScrollTop(s, Math.max(0, top - PAD_T));       /* taller than view: show top */
    else if (top < ta.scrollTop) setScrollTop(s, Math.max(0, top - PAD_T)); /* above: pin to top */
    else setScrollTop(s, Math.max(0, top + h + PAD_T - vh));               /* below: pin to bottom */
  }
}

/* ============================ highlight rendering ============================
 * Rendering lives in renderSide()/updateSelectionRender() (layout section):
 * the overlay line and the gutter number of the selected line are highlighted
 * in BOTH panes (same logical line — the L/R selected-line sync), each with
 * its own wrapped height; the sentence span follows the primary pane's caret
 * while the other pane shows the sentence with the same index on the synced
 * line. History diffs get the 'diff-old' class per rendered line. */

function updateReadout(){
  const li = state.selectedLine - 1;
  const pri = sides[state.selectedSide] || sides.left;
  const other = sides[pri.name === 'left' ? 'right' : 'left'];
  const pl = getLine(pri, li);
  const seg = pl ? segmentAt(pl, pri.cursorCol) : null;
  const ol = getLine(other, li);
  const oseg = seg && ol ? segments(ol).find((x) => x.i === seg.i) : null;
  els.tpReadout.textContent =
    'line ' + (li + 1) + ' | ' + pri.name + ' sentence[' + (seg ? seg.i : '-') + '] "' +
    (seg ? seg.text : '') + '" | ' + other.name + ' "' + (oseg ? oseg.text : '') + '"';
}

function updateStatus(side){
  const n = side.lines.length;
  if (side.viewing !== 'current'){
    const d = side.diff;
    side.els.status.textContent = 'history ' + String(side.viewing).slice(0, 7) +
      ' | read-only | ' + (d ? d.histDiff.size : 0) + ' lines differ | ' +
      (d ? d.added : 0) + ' lines only in current | ' + n + ' lines';
  } else {
    side.els.status.textContent = 'Ln ' + (side.cursorLine + 1) + ', Col ' + (side.cursorCol + 1) +
      ' | ' + n + ' lines' + (side.dirty ? ' | modified' : '');
  }
}

/* ============================ sentence segmentation ============================ */
/* split a line by '.', skip empty segments; ranges refer to positions in the line */
function segments(line){
  const parts = String(line).split('.');
  const out = [];
  let pos = 0;
  for (let k = 0; k < parts.length; k++){
    const t = parts[k];
    if (t.length > 0) out.push({ start: pos, end: pos + t.length, text: t, dotAfter: k < parts.length - 1 });
    pos += t.length + 1;
  }
  out.forEach((s, i) => { s.i = i; });
  return out;
}
function segmentAt(line, p){
  const segs = segments(line);
  if (!segs.length) return null;
  for (const s of segs) if (p >= s.start && p < s.end) return s;
  for (const s of segs) if (s.start > p) return s;
  return segs[segs.length - 1];
}

/* ============================ copy / paste ============================ */
function mkSel(li, line, s){
  if (!s) return null;
  return {
    lineIdx: li, start: s.start,
    end: s.end + (s.dotAfter ? 1 : 0),   /* a sentence range includes its trailing dot */
    text: s.text, segIndex: s.i,
  };
}

async function doCopy(mode){
  const pri = sides[state.selectedSide] || sides.left;
  const li = state.selectedLine - 1;
  const L = getLine(sides.left, li);
  const R = getLine(sides.right, li);
  let leftSel = null, rightSel = null;

  if (mode === 'line'){
    if (L != null) leftSel = { lineIdx: li, start: 0, end: L.length, text: L };
    if (R != null) rightSel = { lineIdx: li, start: 0, end: R.length, text: R };
  } else {
    const srcLine = pri.name === 'left' ? L : R;
    if (srcLine != null){
      const seg = segmentAt(srcLine, pri.cursorCol);
      if (seg){
        if (pri.name === 'left'){
          leftSel = mkSel(li, L, seg);
          if (R != null) rightSel = mkSel(li, R, segments(R).find((x) => x.i === seg.i));
        } else {
          rightSel = mkSel(li, R, seg);
          if (L != null) leftSel = mkSel(li, L, segments(L).find((x) => x.i === seg.i));
        }
      }
    }
  }

  const clip = CLIP_LEFT + '\n' + (leftSel ? leftSel.text : '') + '\n' +
               CLIP_RIGHT + '\n' + (rightSel ? rightSel.text : '');
  state.copyRecord = { mode, lineIdx: li, left: leftSel, right: rightSel };
  await writeClipboard(clip);
  log('copy ' + mode + ' (line ' + (li + 1) + '): left "' + trunc(leftSel ? leftSel.text : '') +
      '" [' + (leftSel ? leftSel.start : '-') + ',' + (leftSel ? leftSel.end : '-') + ') | right "' +
      trunc(rightSel ? rightSel.text : '') + '" [' + (rightSel ? rightSel.start : '-') + ',' + (rightSel ? rightSel.end : '-') + ')');
  toast('copied ' + mode + ' from line ' + (li + 1));
}

async function doPaste(){
  if (!state.copyRecord){
    toast('nothing copied yet - use Ctrl+1 or Ctrl+2 first');
    log('paste: no previous copy position');
    return;
  }
  const clip = await readClipboard();
  if (clip == null){ toast('clipboard unavailable'); log('paste: clipboard unavailable'); return; }
  const parsed = parseClipboard(clip);
  if (!parsed){
    toast('clipboard is not in "## left data: / ## right data:" format');
    log('paste: unrecognized clipboard: ' + JSON.stringify(trunc(clip, 60)));
    return;
  }
  const { lineIdx, left, right } = state.copyRecord;
  let changed = null;

  if (left){
    const ls = linesOf(sides.left);
    const L = ls[lineIdx];
    if (L == null){
      log('paste: left line ' + (lineIdx + 1) + ' no longer exists - left skipped');
    } else if (sides.left.viewing !== 'current'){
      log('paste: left pane is in history view - left skipped');
    } else {
      ls[lineIdx] = L.slice(0, left.start) + parsed.leftData + L.slice(left.end);
      sides.left.content = ls.join('\n');
      sides.left.els.ta.value = sides.left.content;
      markDirty(sides.left);
      changed = { side: sides.left, rec: left, data: parsed.leftData };
    }
  }
  if (right && parsed.rightData != null){
    const rs = linesOf(sides.right);
    const Rr = rs[lineIdx];
    if (Rr == null){
      log('paste: right line ' + (lineIdx + 1) + ' no longer exists - right skipped');
    } else if (sides.right.viewing !== 'current'){
      log('paste: right pane is in history view - right skipped');
    } else {
      rs[lineIdx] = Rr.slice(0, right.start) + parsed.rightData + Rr.slice(right.end);
      sides.right.content = rs.join('\n');
      sides.right.els.ta.value = sides.right.content;
      markDirty(sides.right);
      if (!changed) changed = { side: sides.right, rec: right, data: parsed.rightData };
    }
  } else if (!right && parsed.rightData){
    log('paste: no right position recorded - right data ignored');
  }

  relayout(sides.left, { keepTop: true });
  relayout(sides.right, { keepTop: true });
  syncFrom(sides.left);

  if (changed){
    const c = changed;
    setCursor(c.side.name, lineIdx + 1, Math.min(c.rec.start + c.data.length,
      (getLine(c.side, lineIdx) || '').length));
  }
  log('paste: left line ' + (lineIdx + 1) + ' = "' + trunc(getLine(sides.left, lineIdx) || '', 40) +
      '" | right = "' + trunc(getLine(sides.right, lineIdx) || '', 40) + '"');
  toast('pasted at previous copy position (line ' + (lineIdx + 1) + ')');
  refreshPanelContents();
}

function parseClipboard(t){
  if (typeof t !== 'string') return null;
  t = t.replace(/\r\n?/g, '\n');
  const m = t.match(/^##\s*left data:\s*\n([\s\S]*?)\n?##\s*right data:\s*\n?([\s\S]*)$/);
  if (!m) return null;
  let leftData = m[1], rightData = m[2];
  if (rightData.endsWith('\n')) rightData = rightData.slice(0, -1);
  return { leftData, rightData };
}

/* ============================ clipboard plumbing ============================ */
async function writeClipboard(text){
  state.internalClip = text;
  state.panelOverride = false;
  els.tpClip.value = text;
  setOvBadge();
  try {
    await navigator.clipboard.writeText(text);
  } catch (e) {
    try {
      const t = document.createElement('textarea');
      t.value = text;
      t.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(t);
      t.select();
      document.execCommand('copy');
      t.remove();
    } catch (e2) {
      log('system clipboard write unavailable - using internal clipboard');
    }
  }
}
async function readClipboard(){
  if (document.activeElement === els.tpClip) return els.tpClip.value;
  if (state.panelOverride) return els.tpClip.value;
  try {
    const t = await navigator.clipboard.readText();
    if (t && t.trim()) return t;
  } catch (e) { /* denied or unsupported */ }
  if (state.internalClip != null) return state.internalClip;
  return null;
}
function setOvBadge(){
  els.tpOv.textContent = 'override: ' + (state.panelOverride
    ? 'ON - Ctrl+3 uses the panel text' : 'off') + ' | focus or override makes Ctrl+3 read the panel';
}

/* ============================ server API ============================ */
async function api(path, body){
  const r = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'split-editor' },
    body: JSON.stringify(body || {}),
  });
  let j = null;
  try { j = await r.json(); } catch (e) {}
  if (!r.ok || (j && j.error)) throw new Error((j && j.error) || (path + ' failed (' + r.status + ')'));
  return j;
}
async function detectServer(){
  try {
    const r = await fetch('/api/ping', { cache: 'no-store' });
    if (!r.ok) return null;
    const j = await r.json();
    return (j && j.server) ? j : null;
  } catch (e) { return null; }
}

async function openPath(side, path){
  try {
    const j = await api('/api/open', { path });
    side.path = path;
    side.content = j.content;
    side.viewing = 'current'; side.versionText = null; side.diff = null;
    side.dirty = false;
    side.els.ta.readOnly = false;
    side.els.ta.value = j.content;
    side.els.ta.setSelectionRange(0, 0);
    side.els.path.textContent = basename(path);
    side.els.path.title = path;
    updateDots(side);
    await refreshHistory(side);
    relayout(side);
    updateStatus(side);
    log('opened ' + path + ' (' + j.content.split('\n').length + ' lines)');
    persistNow();
  } catch (e) {
    toast('open failed: ' + e.message);
    log('open failed: ' + path + ' - ' + e.message);
  }
}

async function saveSide(side){
  if (!side.path){ toast('no file attached to this pane'); return; }
  if (state.server){
    try {
      await api('/api/save', { path: side.path, content: side.content });
      side.dirty = false;
      updateDots(side);
      toast('saved ' + basename(side.path));
      log('saved ' + side.path);
    } catch (e) {
      toast('save failed: ' + e.message);
      log('save failed: ' + e.message);
    }
  } else {
    try {
      localStorage.setItem('sge.content.' + side.name, side.content);
      side.dirty = false;
      updateDots(side);
      toast('saved to browser storage');
      log('saved ' + side.name + ' to localStorage (standalone mode)');
    } catch (e) {
      toast('localStorage save failed (content too large?)');
    }
  }
  persistNow();
}

async function refreshHistory(side){
  const sel = side.els.hist;
  const show = !!(state.server && state.server.git && side.path);
  sel.hidden = !show;
  if (!show){ sel.innerHTML = ''; return; }
  sel.innerHTML = '';
  sel.appendChild(new Option('current', 'current', true, side.viewing === 'current'));
  try {
    const j = await api('/api/git/history', { path: side.path });
    for (const v of (j.versions || [])){
      const label = (v.hash.slice(0, 7) + ' | ' + String(v.date).slice(0, 16).replace('T', ' ') +
        ' | ' + trunc(v.subject, 34)).slice(0, 58);
      const o = new Option(label, v.hash);
      if (side.viewing === v.hash) o.selected = true;
      sel.appendChild(o);
    }
  } catch (e) {
    log('history refresh failed: ' + e.message);
  }
}

async function showVersion(side, hash){
  if (hash === 'current'){ backToCurrent(side); return; }
  try {
    const j = await api('/api/git/version', { path: side.path, hash });
    side.viewing = hash;
    side.versionText = j.content;
    side.els.ta.readOnly = true;
    side.els.ta.value = j.content;
    side.els.ta.setSelectionRange(0, 0);
    side.diff = computeDiff(side.content.split('\n'), j.content.split('\n'));
    relayout(side, { keepTop: true });
    updateStatus(side);
    log('history: viewing ' + hash.slice(0, 7) + ' of ' + basename(side.path) +
        ' (' + side.diff.histDiff.size + ' lines differ)');
  } catch (e) {
    toast('history load failed: ' + e.message);
    side.els.hist.value = 'current';
  }
}
function backToCurrent(side){
  side.viewing = 'current'; side.versionText = null; side.diff = null;
  side.els.ta.readOnly = false;
  side.els.ta.value = side.content;
  side.els.ta.setSelectionRange(0, 0);
  relayout(side, { keepTop: true });
  updateStatus(side);
}

/* line diff (LCS) between current and historical; classifies lines of the SHOWN
 * (historical) text: histDiff = indices with no equal partner in current. */
function computeDiff(cur, hist){
  const n = cur.length, m = hist.length;
  if (n * m > 2500000) return { tooBig: true, histDiff: new Set(), added: 0 };
  const W = m + 1;
  const dp = new Int32Array((n + 1) * W);
  for (let i = n - 1; i >= 0; i--){
    for (let j = m - 1; j >= 0; j--){
      dp[i * W + j] = (cur[i] === hist[j])
        ? dp[(i + 1) * W + j + 1] + 1
        : Math.max(dp[(i + 1) * W + j], dp[i * W + j + 1]);
    }
  }
  const histDiff = new Set();
  let added = 0, i = 0, j = 0;
  while (i < n && j < m){
    if (cur[i] === hist[j]){ i++; j++; }
    else if (dp[(i + 1) * W + j] >= dp[i * W + j + 1]){ added++; i++; }
    else { histDiff.add(j); j++; }
  }
  while (i < n){ added++; i++; }
  while (j < m){ histDiff.add(j); j++; }
  return { histDiff, added };
}
/* diff highlight for history view is applied per rendered line inside
 * renderSide() ('diff-old' class), so it also works with the virtualized
 * overlay — only visible diff lines are ever touched */

async function doCommit(side){
  side.els.commitRow.hidden = true;
  const msg = (side.els.commitMsg.value || '').trim() || ('update ' + basename(side.path));
  if (!side.path){ toast('open a file in this pane first'); return; }
  if (side.dirty){
    await saveSide(side);
    log('auto-saved before commit');
  }
  try {
    const j = await api('/api/git/commit', { path: side.path, message: msg });
    const out = String(j.out || '').replace(/\s+/g, ' ').trim();
    if (j.ok){
      toast('committed ' + (j.hash || '') + ' - ' + basename(side.path));
      log('commit ok [' + (j.hash || '?') + ']: ' + trunc(out, 90));
    } else {
      toast('commit: ' + trunc(out, 70) || 'failed');
      log('commit: ' + out);
    }
    const other = sides[side.name === 'left' ? 'right' : 'left'];
    await refreshHistory(side);
    if (other.path) await refreshHistory(other);
  } catch (e) {
    toast('commit failed: ' + e.message);
    log('commit error: ' + e.message);
  }
}

/* ============================ open dialog (server mode) ============================ */
let dlgSide = null;
let dlgDir = '';
function showOpenDialog(side){
  dlgSide = side;
  els.dlgTarget.textContent = side.name;
  els.dlgPath.value = dlgDir || (state.server && state.server.root) || '';
  els.dlgList.textContent = '';
  els.dlg.showModal();
  browse(els.dlgPath.value.trim() || (state.server && state.server.root) || '.');
}
async function browse(dir){
  dlgDir = dir;
  els.dlgList.textContent = 'listing...';
  try {
    const r = await fetch('/api/browse?dir=' + encodeURIComponent(dir), { cache: 'no-store' });
    const j = await r.json();
    els.dlgList.textContent = '';
    if (j.error){
      const d = document.createElement('div');
      d.className = 'dlg-row err';
      d.textContent = j.error;
      els.dlgList.appendChild(d);
      return;
    }
    if (j.parent != null){
      const up = document.createElement('div');
      up.className = 'dlg-row dir';
      up.innerHTML = '<span>..</span><span class="sz">up</span>';
      up.addEventListener('click', () => { els.dlgPath.value = j.parent; browse(j.parent); });
      els.dlgList.appendChild(up);
    }
    for (const e of (j.entries || [])){
      const d = document.createElement('div');
      d.className = 'dlg-row' + (e.isDir ? ' dir' : '');
      const full = j.dir + '/' + e.name;
      if (e.isDir){
        d.innerHTML = '<span>' + esc(e.name) + '/</span><span class="sz">dir</span>';
        d.addEventListener('click', () => { els.dlgPath.value = full; browse(full); });
      } else {
        const kb = e.size != null ? (e.size / 1024).toFixed(1) + ' KB' : '';
        d.innerHTML = '<span>' + esc(e.name) + '</span><span class="sz">' + kb + '</span>';
        d.addEventListener('click', () => { els.dlg.close(); openPath(dlgSide, full); });
      }
      els.dlgList.appendChild(d);
    }
  } catch (e) {
    els.dlgList.textContent = '';
    const d = document.createElement('div');
    d.className = 'dlg-row err';
    d.textContent = 'browse failed: ' + e.message;
    els.dlgList.appendChild(d);
  }
}

/* ============================ persistence ============================ */
function persistNow(){
  const data = {
    wrap: state.wrap, discrete: state.discrete, panelOpen: state.panelOpen,
    selectedSide: state.selectedSide,
    left: { path: sides.left.path, scroll: sides.left.els.ta.scrollTop,
            cur: [sides.left.cursorLine, sides.left.cursorCol] },
    right: { path: sides.right.path, scroll: sides.right.els.ta.scrollTop,
             cur: [sides.right.cursorLine, sides.right.cursorCol] },
  };
  try { localStorage.setItem(LS_KEY, JSON.stringify(data)); } catch (e) {}
  if (!state.server){
    for (const n of ['left', 'right']){
      const c = sides[n].content;
      if (c && c.length < 400000){
        try { localStorage.setItem('sge.content.' + n, c); } catch (e) {}
      }
    }
  }
}
const schedulePersist = debounce(persistNow, 500);

async function restoreSession(){
  let st = {};
  try { st = JSON.parse(localStorage.getItem(LS_KEY) || '{}') || {}; } catch (e) {}
  let cL = null, cR = null;
  if (state.server){
    if (st.left && st.left.path) await openPath(sides.left, st.left.path);
    if (st.right && st.right.path) await openPath(sides.right, st.right.path);
  } else {
    try { cL = localStorage.getItem('sge.content.left'); } catch (e) {}
    try { cR = localStorage.getItem('sge.content.right'); } catch (e) {}
    if (cL != null){
      sides.left.content = cL; sides.left.els.ta.value = cL;
      sides.left.path = 'left.txt'; sides.left.els.path.textContent = 'left.txt (browser storage)';
    }
    if (cR != null){
      sides.right.content = cR; sides.right.els.ta.value = cR;
      sides.right.path = 'right.txt'; sides.right.els.path.textContent = 'right.txt (browser storage)';
    }
  }
  const had = (state.server && (sides.left.path || sides.right.path)) ||
              (!state.server && (cL != null || cR != null));
  if (!had) loadExampleIntoEditors(true);
  for (const n of ['left', 'right']){
    const s = sides[n], d = st[n] || {};
    relayout(s);
    if (d.scroll) s.els.ta.scrollTop = d.scroll;
    if (d.cur){
      const li = Math.max(0, Math.min(d.cur[0], linesOf(s).length - 1));
      const L = linesOf(s)[li] || '';
      setCursor(n, li + 1, Math.min(d.cur[1], L.length), { focus: false });
    }
  }
  if (st.selectedSide && sides[st.selectedSide]) state.selectedSide = st.selectedSide;
  syncFrom(sides.left);
}

/* ============================ example / GUI test panel ============================ */
const EXAMPLE = (() => {
  const g = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'iota',
    'kappa', 'lambda', 'mu', 'nu', 'xi', 'omicron', 'pi', 'rho', 'sigma', 'tau', 'upsilon',
    'phi', 'chi', 'psi', 'omega'];
  const L = [], R = [];
  for (let i = 1; i <= 30; i++){
    if (i === 5){ L.push('1.222'); R.push('b.c.d'); continue; }
    const w = g[(i - 1) % g.length];
    const num = String(i).padStart(2, '0');
    if (i === 8){
      L.push('line 08 this line is intentionally very long so it wraps onto several visual rows when the pane is narrow and it demonstrates the wrap checkbox and the per line height measurement . it also keeps several dot separated sentences');
      R.push('row 08 this row is intentionally very long so it wraps onto several visual rows when the pane is narrow which demonstrates that the gutter numbers stay aligned . it also has dot separated sentences');
      continue;
    }
    if (i === 12){
      L.push('line 12 kappa..double.dot');
      R.push('row 12 K..skip.empty');
      continue;
    }
    L.push('line ' + num + ' ' + w + '.' + i);
    R.push('row ' + num + ' ' + w.toUpperCase() + '.' + (i * 2));
  }
  return { left: L, right: R };
})();

function loadExampleIntoEditors(withCursor){
  for (const s of [sides.left, sides.right]){   /* fresh example starts at the top */
    s.topLine = 0;
    s.els.ta.scrollTop = 0;
  }
  detachPath(sides.left);
  detachPath(sides.right);
  setSideContent(sides.left, EXAMPLE.left.join('\n'), { keepClean: true });
  setSideContent(sides.right, EXAMPLE.right.join('\n'), { keepClean: true });
  sides.left.dirty = false; sides.right.dirty = false;
  updateDots(sides.left); updateDots(sides.right);
  if (withCursor !== false){
    setCursor('left', 5, 3);
    log('example loaded (cursor at left line 5 col 3)');
  }
  refreshPanelContents();
}

function refreshPanelContents(){
  els.tpLeft.value = sides.left.content;
  els.tpRight.value = sides.right.content;
}

async function runExampleTest(){
  let pass = 0, total = 0;
  const A = (name, cond, detail) => {
    total++;
    if (cond){ pass++; log('PASS | ' + name, 'pass'); }
    else log('FAIL | ' + name + (detail ? ' - ' + detail : ''), 'fail');
  };
  log('=== example test (from the task description) ===');
  loadExampleIntoEditors(true);
  setCursor('left', 5, 3);
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));  // let pending relayouts settle

  A('selected line is 5', state.selectedLine === 5, 'got ' + state.selectedLine);
  const gutterDetail = () => 'scroll=' + Math.round(sides.left.els.ta.scrollTop) +
    ' topLine=' + sides.left.topLine + ' selIdx=' +
    [...sides.left.gMap.entries()].filter(([, g]) => g.classList.contains('sel')).map(([i]) => i).join(',');
  A('left gutter number 5 is highlighted',
    !!(sides.left.gMap.get(4) && sides.left.gMap.get(4).classList.contains('sel')), gutterDetail());
  A('right gutter number 5 is highlighted',
    !!(sides.right.gMap.get(4) && sides.right.gMap.get(4).classList.contains('sel')), gutterDetail());
  A('left line 5 = "1.222"', getLine(sides.left, 4) === '1.222', 'got "' + getLine(sides.left, 4) + '"');
  A('right line 5 = "b.c.d"', getLine(sides.right, 4) === 'b.c.d', 'got "' + getLine(sides.right, 4) + '"');

  const seg = segmentAt(getLine(sides.left, 4) || '', sides.left.cursorCol);
  A('selected sentence is "222" (index 1)',
    !!seg && seg.text === '222' && seg.i === 1,
    'got "' + (seg ? seg.text : '') + '" idx ' + (seg ? seg.i : '-'));

  await doCopy('line');
  A('Ctrl+1 clipboard exact',
    state.internalClip === '## left data:\n1.222\n## right data:\nb.c.d',
    JSON.stringify(state.internalClip));
  await doPaste();
  A('Ctrl+3 after Ctrl+1 is idempotent',
    getLine(sides.left, 4) === '1.222' && getLine(sides.right, 4) === 'b.c.d',
    'left "' + getLine(sides.left, 4) + '" right "' + getLine(sides.right, 4) + '"');

  await doCopy('sentence');
  A('Ctrl+2 clipboard exact',
    state.internalClip === '## left data:\n222\n## right data:\nc',
    JSON.stringify(state.internalClip));

  els.tpClip.value = '## left data:\n## right data:\nc2';
  state.panelOverride = true;
  setOvBadge();
  await doPaste();
  A('left line 5 becomes "1."', getLine(sides.left, 4) === '1.', 'got "' + getLine(sides.left, 4) + '"');
  A('right line 5 becomes "b.c2d"', getLine(sides.right, 4) === 'b.c2d', 'got "' + getLine(sides.right, 4) + '"');
  A('cursor stays on line 5 after paste', state.selectedLine === 5, 'got ' + state.selectedLine);

  state.panelOverride = false;
  setOvBadge();
  els.tpClip.value = state.internalClip || '';
  refreshPanelContents();
  log('=== result: ' + pass + '/' + total + ' passed ===', pass === total ? 'pass' : 'fail');
  toast('example test: ' + pass + '/' + total + ' passed');
}

/* ============================ wrap-aware sync test (GUI) ============================ */
function lineVisible(s, i){
  const st = s.els.ta.scrollTop, vh = s.els.ta.clientHeight;
  const top = PAD_T + s.cum[i], h = s.lineHeights[i] || LH;
  return top + h > st + PAD_T && top < st + vh - PAD_T;
}

async function runWrapSyncTest(){
  let pass = 0, total = 0;
  const A = (name, cond, detail) => {
    total++;
    if (cond){ pass++; log('PASS | ' + name, 'pass'); }
    else log('FAIL | ' + name + (detail ? ' - ' + detail : ''), 'fail');
  };
  const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  log('=== wrap-aware selected-line sync test ===');

  const savedDiscrete = state.discrete;
  const panes = [sides.left, sides.right];
  const savedStyle = panes.map((s) => ({ flex: s.els.pane.style.flex, width: s.els.pane.style.width }));
  const savedBars = panes.map((s) => {
    const b = s.els.pane.querySelector('.pane-bar');
    return { el: b, display: b.style.display };
  });
  for (const s of panes){                    /* narrow panes -> deterministic wrapping */
    s.els.pane.style.flex = 'none';
    s.els.pane.style.width = '330px';
  }
  for (const b of savedBars) b.el.style.display = 'none';   /* keep the editor tall while narrow */

  const longL = 'left pane line two is deliberately very long so it soft wraps onto many visual rows when the pane is narrow '.repeat(4);
  const longR = 'right pane line two is also long enough to wrap a few times in this narrow pane '.repeat(2);
  const NLINES = 160;   /* more lines than any viewport, so parking/scrolling is deterministic */
  const mk = (special) => Array.from({ length: NLINES }, (_, i) => (i === 1 ? special : 'row ' + (i + 1) + ' short'));
  detachPath(sides.left); detachPath(sides.right);
  setSideContent(sides.left, mk(longL).join('\n'));
  setSideContent(sides.right, mk(longR).join('\n'));
  await frame(); await frame();

  const L = sides.left, R = sides.right;
  A('narrow pane: left line 2 soft-wraps (height > one row)', L.lineHeights[1] > LH, 'h=' + L.lineHeights[1]);
  A('narrow pane: right line 2 soft-wraps too', R.lineHeights[1] > LH, 'h=' + R.lineHeights[1]);
  A('longer line wraps to more rows than the shorter one', L.lineHeights[1] > R.lineHeights[1],
    L.lineHeights[1] + ' vs ' + R.lineHeights[1]);
  A('wrapped rows push the following lines down', L.cum[5] > 5 * LH && R.cum[5] > 5 * LH,
    'cum5 L=' + L.cum[5] + ' R=' + R.cum[5]);
  A('fewer wrapped rows keep lines higher in the right pane', R.cum[5] < L.cum[5],
    R.cum[5] + ' vs ' + L.cum[5]);

  /* selected-line L/R sync with different wrapped heights on the same line */
  setCursor('left', 2, 0);
  await frame();
  A('left gutter 2 highlighted', !!(L.gMap.get(1) && L.gMap.get(1).classList.contains('sel')));
  A('right gutter 2 highlighted too (synced)', !!(R.gMap.get(1) && R.gMap.get(1).classList.contains('sel')));
  const lnL = L.olMap.get(1), lnR = R.olMap.get(1);
  A('left selected-line highlight height = its own wrapped height',
    !!lnL && lnL.style.height === L.lineHeights[1] + 'px', lnL && lnL.style.height);
  A('right selected-line highlight height = its own wrapped height',
    !!lnR && lnR.style.height === R.lineHeights[1] + 'px', lnR && lnR.style.height);

  /* the other pane reveals the synced line even when tall wraps sit above it */
  setScrollTop(R, offsetOfLine(R, 12));       /* park the right pane far below */
  await frame();
  A('parked: line 2 not visible in the right pane', !lineVisible(R, 1),
    'st=' + Math.round(R.els.ta.scrollTop));
  setCursor('left', 2, 0);
  await frame();
  A('right pane scrolled to reveal the synced line 2 (wrap-aware)', lineVisible(R, 1),
    'st=' + Math.round(R.els.ta.scrollTop));
  A('left pane still shows line 2', lineVisible(L, 1), 'st=' + Math.round(L.els.ta.scrollTop));

  /* discrete scroll sync uses each pane's own wrapped metrics */
  els.chkDiscrete.checked = true;
  state.discrete = true;
  setScrollTop(L, offsetOfLine(L, 4));       /* line 5 to the top of the left pane */
  await frame();
  L.els.ta.dispatchEvent(new Event('scroll'));   /* behave like a user scroll */
  await frame();
  A('discrete sync: both panes show top line 5', L.topLine === 4 && R.topLine === 4,
    L.topLine + '/' + R.topLine);
  A('right pane scrolled to its own wrap-aware line-5 offset',
    Math.abs(R.els.ta.scrollTop - offsetOfLine(R, 4)) < 1,
    Math.round(R.els.ta.scrollTop) + ' vs ' + Math.round(offsetOfLine(R, 4)));
  A('right offset counts its own wrapped rows (> naive 4 rows)',
    R.els.ta.scrollTop > PAD_T + 4 * LH, 'st=' + Math.round(R.els.ta.scrollTop));
  els.chkDiscrete.checked = savedDiscrete;
  state.discrete = savedDiscrete;

  /* performance: virtualized rendering, no whole-text DOM, no re-split */
  const N = 4000;
  const big = Array.from({ length: N }, (_, i) => (i % 41 === 0 ? 'long wrapped line '.repeat(18) : 'line ' + (i + 1)));
  setSideContent(L, big.join('\n'));
  setSideContent(R, big.map((t, i) => (i % 41 === 0 ? 'short ' + i : t)).join('\n'));
  await frame(); await frame();
  const oc = L.els.overlayInner.childElementCount, gc = L.els.gutterInner.childElementCount;
  A('overlay renders only the visible window', oc > 0 && oc < 90, oc + ' nodes for ' + N + ' lines');
  A('gutter renders only the visible window', gc > 0 && gc < 90, gc + ' nodes for ' + N + ' lines');
  A('the whole text is NOT rendered into DOM', oc < N && gc < N, oc + '/' + gc);

  const splits0 = L._splits;
  const t0 = performance.now();
  for (let k = 0; k < 30; k++) setCursor('left', 1 + ((k * 271) % (N - 2)), 0);
  const dt = performance.now() - t0;
  await frame();
  A('30 distant cursor moves do not re-split the text', L._splits === splits0, splits0 + ' -> ' + L._splits);
  A('30 distant cursor moves stay fast (< 1s)', dt < 1000, Math.round(dt) + 'ms');
  A('rendered window stays bounded', L.els.gutterInner.childElementCount < 90,
    L.els.gutterInner.childElementCount + ' nodes');

  /* incremental edit: only the edited lines are re-measured */
  setCursor('left', 2000, 0);
  await frame();
  const splits1 = L._splits, scans1 = L._scans;
  const ta = L.els.ta;
  ta.setRangeText('xx', ta.selectionStart, ta.selectionEnd, 'end');
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  await frame(); await frame();
  A('edit splits the text once (incremental)', L._splits === splits1 + 1, splits1 + ' -> ' + L._splits);
  A('edit re-measures only the edited line', L._scans - scans1 <= 2, scans1 + ' -> ' + L._scans);
  A('edit keeps the line count and untouched heights',
    L.lines.length === N && L.lineHeights[1] === LH && L.lineHeights[0] > LH,
    L.lines.length + ' lines, h0=' + L.lineHeights[0]);

  /* restore layout, re-measure at the real width */
  for (const b of savedBars) b.el.style.display = b.display;
  for (let k = 0; k < panes.length; k++){
    panes[k].els.pane.style.flex = savedStyle[k].flex;
    panes[k].els.pane.style.width = savedStyle[k].width;
  }
  relayout(sides.left, { mode: 'metrics' });
  relayout(sides.right, { mode: 'metrics' });
  refreshPanelContents();
  log('=== result: ' + pass + '/' + total + ' passed ===', pass === total ? 'pass' : 'fail');
  toast('wrap-sync test: ' + pass + '/' + total + ' passed');
}

/* ============================ UI wiring ============================ */
function collectRefs(){
  for (const id of ['chkWrap', 'chkDiscrete', 'btnPanel', 'conn', 'panes', 'testPanel',
    'tpLeft', 'tpRight', 'tpApply', 'tpRefresh', 'tpExample', 'tpSide', 'tpLine', 'tpCol',
    'tpSetCursor', 'tpReadout', 'tpCopy1', 'tpCopy2', 'tpPaste3', 'tpClip', 'tpUseClip',
    'tpClearOv', 'tpOv', 'tpRunTest', 'tpRunWrap', 'tpLog', 'dlg', 'dlgTarget', 'dlgPath', 'dlgList',
    'dlgListBtn', 'dlgOpenBtn', 'dlgCancelBtn', 'toast']){
    els[id] = $(id);
  }
}

function updateModeUI(){
  const s = state.server;
  els.conn.textContent = s
    ? (s.git ? 'server | git ' + (s.gitVersion || 'ok') : 'server | git not installed')
    : 'standalone | browser storage (no server)';
  for (const side of [sides.left, sides.right]){
    side.els.commit.hidden = !(s && s.git);
    side.els.hist.hidden = !(s && s.git && side.path);
    side.els.dl.hidden = !!s;
    updateDots(side);
  }
}

function applyWrap(){
  state.wrap = els.chkWrap.checked;
  document.body.classList.toggle('nowrap', !state.wrap);
  for (const s of [sides.left, sides.right]){
    s.els.ta.setAttribute('wrap', state.wrap ? 'soft' : 'off');
    relayout(s, { keepTop: true, mode: 'metrics' });
  }
  syncFrom(sides.left);
  schedulePersist();
}

function wireGlobal(){
  els.chkWrap.addEventListener('change', applyWrap);
  els.chkDiscrete.addEventListener('change', () => {
    state.discrete = els.chkDiscrete.checked;
    syncFrom(sides.left);
    schedulePersist();
    log('discrete scroll by lines: ' + (state.discrete ? 'on' : 'off'));
  });
  els.btnPanel.addEventListener('click', () => {
    state.panelOpen = !state.panelOpen;
    els.testPanel.classList.toggle('hidden', !state.panelOpen);
    schedulePersist();
  });

  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && (e.key === '1' || e.key === '2' || e.key === '3')){
      e.preventDefault();
      if (e.key === '1') doCopy('line');
      else if (e.key === '2') doCopy('sentence');
      else doPaste();
    }
  });

  document.addEventListener('selectionchange', () => {
    const a = document.activeElement;
    if (a && (a === sides.left.els.ta || a === sides.right.els.ta)){
      updateCursor(a === sides.left.els.ta ? sides.left : sides.right);
    }
  });

  window.addEventListener('beforeunload', persistNow);

  /* open dialog */
  els.dlgListBtn.addEventListener('click', () => browse(els.dlgPath.value.trim() || dlgDir || '.'));
  els.dlgPath.addEventListener('keydown', (e) => {
    if (e.key === 'Enter'){ e.preventDefault(); browse(els.dlgPath.value.trim() || '.'); }
  });
  els.dlgOpenBtn.addEventListener('click', () => {
    const p = els.dlgPath.value.trim();
    if (!p) return;
    els.dlg.close();
    openPath(dlgSide, p);
  });
  els.dlgCancelBtn.addEventListener('click', () => els.dlg.close());

  /* GUI test panel */
  els.tpApply.addEventListener('click', () => {
    detachPath(sides.left);
    detachPath(sides.right);
    setSideContent(sides.left, els.tpLeft.value);
    setSideContent(sides.right, els.tpRight.value);
    setCursor('left', 1, 0, { focus: false });
    log('applied panel contents to editors (file paths detached)');
  });
  els.tpRefresh.addEventListener('click', () => {
    refreshPanelContents();
    log('refreshed panel contents from editors');
  });
  els.tpExample.addEventListener('click', () => loadExampleIntoEditors(true));
  els.tpSetCursor.addEventListener('click', () => {
    const side = els.tpSide.value;
    const line = Math.max(1, parseInt(els.tpLine.value, 10) || 1);
    const col = Math.max(0, parseInt(els.tpCol.value, 10) || 0);
    setCursor(side, line, col);
    log('cursor set: ' + side + ' line ' + line + ' col ' + col);
  });
  els.tpCopy1.addEventListener('click', () => doCopy('line'));
  els.tpCopy2.addEventListener('click', () => doCopy('sentence'));
  els.tpPaste3.addEventListener('click', () => doPaste());
  els.tpUseClip.addEventListener('click', () => {
    state.panelOverride = true;
    setOvBadge();
    log('clipboard override ON - Ctrl+3 will use the panel text');
  });
  els.tpClearOv.addEventListener('click', () => {
    state.panelOverride = false;
    setOvBadge();
    log('clipboard override cleared');
  });
  els.tpRunTest.addEventListener('click', () => runExampleTest());
  els.tpRunWrap.addEventListener('click', () => runWrapSyncTest());

  /* keep the panel in sync when editors change a lot */
  const ro = new ResizeObserver(debounce(() => {
    relayout(sides.left, { keepTop: true, mode: 'metrics' });
    relayout(sides.right, { keepTop: true, mode: 'metrics' });
  }, 120));
  ro.observe(sides.left.els.editClip);
  ro.observe(sides.right.els.editClip);
}

/* ============================ boot ============================ */
async function boot(){
  collectRefs();
  sides.left = makeSide('left');
  const sep = document.createElement('div');
  sep.className = 'vsep';
  els.panes.appendChild(sep);
  sides.right = makeSide('right');
  wireGlobal();

  let st = {};
  try { st = JSON.parse(localStorage.getItem(LS_KEY) || '{}') || {}; } catch (e) {}
  state.wrap = (st.wrap != null) ? !!st.wrap : true;
  state.discrete = (st.discrete != null) ? !!st.discrete : false;
  state.panelOpen = (st.panelOpen != null) ? !!st.panelOpen : true;
  els.chkWrap.checked = state.wrap;
  els.chkDiscrete.checked = state.discrete;
  els.testPanel.classList.toggle('hidden', !state.panelOpen);
  applyWrap();

  state.server = await detectServer();
  updateModeUI();
  await restoreSession();
  refreshPanelContents();
  updateSelectionRender();
  log('ready | mode: ' + (state.server
    ? (state.server.git ? 'server + git' : 'server, git not installed')
    : 'standalone (browser storage)') + ' | shortcuts: Ctrl+1 / Ctrl+2 / Ctrl+3');
}
boot();
