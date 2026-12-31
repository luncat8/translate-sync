// owns: virtualized paired renderer, native cell editing and scrolling
// edit for: row heights, caret navigation, split/merge, center-copy buttons, row undo buttons, link drag presses, history markers
const LINE_PX = 18;
const PAD_Y = 4;
const FONT = '13px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
const FIXED_W = 46 + 44 + 72 + 44 + 46;
const TEXT_PAD_X = 16;

const ed = TS.editor = {
	scrollEl: null,
	innerEl: null,
	rowLayer: null,
	panes: { left: null, right: null },
	rowsByIdx: new Map(),
	selection: null,
	heights: { left: [], right: [] },
	prefix: [0],
	prefixDirty: true,
	queued: false,
	pendingFocus: null,
	onActiveChange: null,
	onStateChange: null,
	ctx: null,
	mirror: null,
	history: { left: null, right: null },
	preview: null,
	gutterPress: null,
	linkDrag: null,
	linkSwallow: false,
	onLinesChange: null,
	wheelRest: 0,
	hoverLine: -1,
	hoverY: null,
};

function curState() { return TS.state; }
function rowCount() { return Math.max(curState().left.lines.length, curState().right.lines.length, 1); }
function otherSide(side) { return side === 'left' ? 'right' : 'left'; }

function textWidth() {
	if (!ed.scrollEl) return 0;
	const cellW = (ed.scrollEl.clientWidth - FIXED_W) / 2;
	return Math.max(0, cellW - TEXT_PAD_X);
}

function measure(text) {
	ed.ctx.font = FONT;
	return ed.ctx.measureText(text).width;
}

function sideHeight(side, index) {
	let cached = ed.heights[side][index];
	if (cached !== undefined) return cached;
	const line = curState()[side].lines[index];
	let height = LINE_PX + PAD_Y;
	if (line !== undefined && curState().settings.wrap && textWidth() > 0)
		height = TS.core.wrapCount(line, textWidth(), measure) * LINE_PX + PAD_Y;
	ed.heights[side][index] = height;
	return height;
}

function rebuildPrefix() {
	const count = rowCount();
	ed.prefix = new Array(count + 1);
	ed.prefix[0] = 0;
	for (let i = 0; i < count; i++)
		ed.prefix[i + 1] = ed.prefix[i] + Math.max(sideHeight('left', i), sideHeight('right', i));
	ed.prefixDirty = false;
	if (ed.innerEl) ed.innerEl.style.height = `${ed.prefix[count]}px`;
}

function findLineAt(y) {
	if (ed.prefixDirty) rebuildPrefix();
	const count = rowCount();
	let lo = 0;
	let hi = count - 1;
	let found = 0;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		if (ed.prefix[mid] <= y) { found = mid; lo = mid + 1; }
		else hi = mid - 1;
	}
	return Math.min(found, count - 1);
}

function rowTop(index) { return ed.prefixDirty ? (rebuildPrefix(), ed.prefix[index]) : ed.prefix[index]; }
function rowHeightAt(index) { return rowTop(index + 1) - rowTop(index); }

function cellOf(rowEl, side) { return side === 'left' ? rowEl._taL : rowEl._taR; }
function paneCell(rowEl, side) { return side === 'left' ? rowEl._cL : rowEl._cR; }
function cellAt(target) { return target instanceof Element ? target.closest('.cell') : null; }

function focusCellNow(line, side, offset) {
	if (ed.selection) ed.clearSelection?.({ render: false });
	const rowEl = ed.rowsByIdx.get(line);
	if (!rowEl) return;
	const ta = cellOf(rowEl, side);
	// The caret must be placed before focus: focusin reads selectionStart and re-renders the sentence highlight from it.
	try { ta.setSelectionRange(offset, offset); } catch { /* disconnected or missing: caret restore is best-effort */ }
	ta.focus({ preventScroll: true });
	curState().caret[side] = ta.selectionStart ?? offset;
}

function createCell(index, side) {
	const cell = document.createElement('div');
	cell.className = 'cell';
	cell.dataset.idx = String(index);
	cell.dataset.side = side;
	const text = document.createElement('div');
	text.className = 'text';
	text.setAttribute('aria-hidden', 'true');
	text.append(document.createTextNode(''));
	const lineBreak = document.createElement('span');
	lineBreak.className = 'line-break';
	lineBreak.textContent = '\n';
	text.append(lineBreak);
	const ta = document.createElement('textarea');
	ta.dataset.side = side;
	ta.rows = 1;
	ta.spellcheck = false;
	ta.autocomplete = 'off';
	ta.tabIndex = -1;
	ta.setAttribute('aria-label', `${side === 'left' ? 'Left' : 'Right'} line ${index + 1}`);
	ta.wrap = curState().settings.wrap ? 'soft' : 'off';
	const hi = document.createElement('div');
	hi.className = 'sentHi';
	const searchHi = document.createElement('div');
	searchHi.className = 'searchHi';
	cell.append(text, hi, searchHi, ta);
	cell._text = text;
	cell._break = lineBreak;
	cell._ta = ta;
	cell._hi = hi;
	cell._hiBoxes = [];
	cell._sentKey = '';
	cell._searchHi = searchHi;
	cell._searchBoxes = [];
	cell._searchKey = '';
	return cell;
}

function insertCell(pane, cell) {
	const index = Number(cell.dataset.idx);
	const last = pane.lastElementChild;
	if (!last || Number(last.dataset.idx) < index) { pane.append(cell); return; }
	for (const next of pane.children) {
		if (Number(next.dataset.idx) > index) { pane.insertBefore(cell, next); return; }
	}
	pane.append(cell);
}

function createRow(index) {
	const rowEl = document.createElement('div');
	rowEl.className = 'row';
	rowEl.dataset.idx = String(index);
	const gutterL = document.createElement('div');
	gutterL.className = 'gno left';
	const undoCol = document.createElement('div');
	undoCol.className = 'rowUndo';
	const cellL = createCell(index, 'left');
	const center = document.createElement('div');
	center.className = 'center';
	const btnUndo = document.createElement('button');
	btnUndo.type = 'button';
	btnUndo.className = 'cbtn';
	btnUndo.dataset.undo = '';
	btnUndo.title = 'Undo the last edit on this row (Ctrl+Alt+Z)';
	btnUndo.textContent = '⟲';
	const btnRedo = document.createElement('button');
	btnRedo.type = 'button';
	btnRedo.className = 'cbtn';
	btnRedo.dataset.undo = 'redo';
	btnRedo.title = 'Redo this row (Ctrl+Alt+Shift+Z)';
	btnRedo.textContent = '⟳';
	undoCol.append(btnUndo, btnRedo);
	const btnToLeft = document.createElement('button');
	btnToLeft.type = 'button';
	btnToLeft.className = 'cbtn';
	btnToLeft.dataset.copyFrom = 'right';
	btnToLeft.title = 'Copy right line to left (replace) · Shift+click inserts';
	btnToLeft.textContent = '⟵';
	const btnToRight = document.createElement('button');
	btnToRight.type = 'button';
	btnToRight.className = 'cbtn';
	btnToRight.dataset.copyFrom = 'left';
	btnToRight.title = 'Copy left line to right (replace) · Shift+click inserts';
	btnToRight.textContent = '⟶';
	const btnLink = document.createElement('button');
	btnLink.type = 'button';
	btnLink.className = 'linkBtn';
	center.append(btnToLeft, btnLink, btnToRight);
	const cellR = createCell(index, 'right');
	const gutterR = document.createElement('div');
	gutterR.className = 'gno right';
	rowEl.append(gutterL, undoCol, center, gutterR);
	rowEl._taL = cellL._ta;
	rowEl._taR = cellR._ta;
	rowEl._gL = gutterL;
	rowEl._gR = gutterR;
	rowEl._cL = cellL;
	rowEl._cR = cellR;
	rowEl._link = btnLink;
	rowEl._undo = btnUndo;
	rowEl._redo = btnRedo;
	return rowEl;
}

// A gutter preview is a view state, never the buffer: selection is cleared
// first because painted segment nodes do not map to current-line offsets.
function paintPreview(cell, preview) {
	const nodes = preview.segs.map((seg) => {
		if (seg.kind === 'same') return document.createTextNode(seg.text);
		const span = document.createElement('span');
		span.className = seg.kind === 'del' ? 'diffDel' : 'diffAdd';
		span.textContent = seg.text;
		return span;
	});
	cell._text.replaceChildren(...nodes, cell._break);
	cell._previewKey = preview.key;
}

function buildPreviewSegs(mode, pairBase, added, text, removed) {
	if (mode === 'base') {
		if (pairBase !== undefined) return [{ kind: 'same', text: pairBase }];
		return removed?.length ? [{ kind: 'same', text: removed.join('\n') }] : [];
	}
	const segs = pairBase !== undefined
		? TS.core.wordDiff(pairBase, text).merged
		: added ? TS.core.wordDiff('', text).merged
		: text ? [{ kind: 'same', text }] : [];
	if (removed?.length) segs.push({ kind: 'del', text: `${segs.length ? '\n' : ''}${removed.join('\n')}` });
	return segs;
}

function previewHeightPx(segs) {
	if (!ed.scrollEl || !curState().settings.wrap || textWidth() <= 0) return 0;
	const plain = segs.map((seg) => seg.text).join('');
	let lines = 0;
	for (const line of plain.split('\n')) lines += TS.core.wrapCount(line, textWidth(), measure);
	return lines * LINE_PX + PAD_Y;
}

function paintCurrent(cell, text) {
	cell._previewKey = undefined;
	cell._text.replaceChildren(document.createTextNode(text), cell._break);
}

// Highlight boxes sit over the single text node (never inside it),
// so hit-testing and selection offsets keep mapping to the current line.
function paintHiBoxes(cell, overlay, boxes, spans) {
	const node = cell._text.firstChild;
	let used = 0;
	if (node && spans?.length) {
		const cellRect = cell.getBoundingClientRect();
		const range = document.createRange();
		for (const span of spans) {
			const start = Math.max(0, Math.min(span.start, node.length));
			const end = Math.max(start, Math.min(span.end, node.length));
			if (end <= start) continue;
			range.setStart(node, start);
			range.setEnd(node, end);
			for (const rect of range.getClientRects()) {
				if (!rect.width || !rect.height) continue;
				const box = boxes[used] || (boxes[used] = document.createElement('div'));
				box.className = span.className;
				box.style.left = `${rect.left - cellRect.left}px`;
				box.style.top = `${rect.top - cellRect.top}px`;
				box.style.width = `${rect.width}px`;
				box.style.height = `${rect.height}px`;
				if (!box.parentElement) overlay.append(box);
				box.style.display = '';
				used++;
			}
		}
	}
	for (let i = used; i < boxes.length; i++) boxes[i].style.display = 'none';
}

function paintSentHi(cell, span, key) {
	cell._sentKey = key;
	paintHiBoxes(cell, cell._hi, cell._hiBoxes, span ? [{ ...span, className: 'sentHiBox' }] : []);
}

// Search spans come from a snapshot taken before any edit, so they are clamped to the
// current text inside paintHiBoxes rather than trusted against the node length.
function paintSearchHi(cell, spans, key) {
	cell._searchKey = key;
	paintHiBoxes(cell, cell._searchHi, cell._searchBoxes, spans);
}

function sentenceHiSpan(side, index, text, s) {
	if (index !== s.activeLine) return null;
	if (side === s.activeSide) return TS.core.spanAtOffset(text, s.caret[side]);
	const primaryText = s[s.activeSide].lines[index] ?? '';
	const primary = TS.core.spanAtOffset(primaryText, s.caret[s.activeSide]);
	if (!primary) return null;
	return TS.core.sentenceSpans(text)[primary.index] || null;
}

function updateRow(rowEl, index) {
	const s = curState();
	const height = rowHeightAt(index);
	const top = `translateY(${rowTop(index)}px)`;
	rowEl.style.transform = top;
	rowEl.style.height = `${height}px`;
	rowEl.classList.toggle('selected', index === s.activeLine);
	rowEl.classList.toggle('hovered', index === ed.hoverLine);
	const sides = [
		{ side: 'left', ta: rowEl._taL, gno: rowEl._gL, cell: rowEl._cL },
		{ side: 'right', ta: rowEl._taR, gno: rowEl._gR, cell: rowEl._cR },
	];
	for (const part of sides) {
		const lines = s[part.side].lines;
		const text = index < lines.length ? lines[index] : '';
		part.gno.textContent = index < lines.length ? String(index + 1) : '';
		const diff = ed.history[part.side];
		const changed = Boolean(diff?.changed.has(index));
		const added = Boolean(diff?.added.has(index));
		const removed = diff?.removed.get(index);
		const removedCount = removed?.length || 0;
		const pairBase = diff?.pairs?.get(index);
		const canPreview = pairBase !== undefined || added || removedCount > 0;
		const preview = ed.preview;
		const showingPreview = Boolean(preview && preview.side === part.side && preview.line === index && canPreview);
		if (showingPreview) {
			const key = JSON.stringify([part.side, index, preview.mode, pairBase ?? null, added, text, removed ?? null]);
			if (preview.key !== key) {
				preview.segs = buildPreviewSegs(preview.mode, pairBase, added, text, removed);
				preview.key = key;
			}
			if (part.cell._previewKey !== preview.key) paintPreview(part.cell, preview);
		} else if (part.cell._previewKey !== undefined) {
			paintCurrent(part.cell, text);
			part.ta._needsCheck = true;
		} else if (part.cell._text.firstChild.nodeValue !== text) {
			part.cell._text.firstChild.nodeValue = text;
			part.ta._needsCheck = true;
		}
		if (part.ta.value !== text && !part.ta._composing) {
			part.ta.value = text;
			part.ta._needsCheck = true;
		}
		const ownPx = sideHeight(part.side, index);
		const previewPx = showingPreview ? (previewHeightPx(preview.segs) || ownPx) : ownPx;
		part.cell.style.transform = top;
		part.cell.style.height = `${height}px`;
		part.cell._text.style.height = `${previewPx}px`;
		part.ta.style.height = `${ownPx}px`;
		part.ta.tabIndex = index === s.activeLine && s.activeSide === part.side ? 0 : -1;
		part.cell.classList.toggle('missing', index >= lines.length);
		part.cell.classList.toggle('activeCell', index === s.activeLine && s.activeSide === part.side);
		part.cell.classList.toggle('previewing', showingPreview);
		part.cell.classList.toggle('previewDiff', showingPreview && preview.mode === 'diff');
		part.cell.classList.toggle('previewBase', showingPreview && preview.mode === 'base');
		part.cell.classList.toggle('previewAdded', showingPreview && preview.mode === 'base' && pairBase === undefined && !removedCount);
		part.gno.classList.toggle('previewing', showingPreview);
		part.gno.classList.toggle('diffChanged', changed && !added);
		part.gno.classList.toggle('diffAdded', added);
		part.gno.classList.toggle('diffRemoved', removedCount > 0);
		part.cell.classList.toggle('diffChanged', changed && !added);
		part.cell.classList.toggle('diffAdded', added);
		const titleParts = [];
		if (showingPreview) {
			const closer = preview.pinned ? 'click line number again to close · text can be selected' : 'click to pin · long press to return to current';
			titleParts.push(preview.mode === 'diff'
				? `Inline diff vs previous version — ${closer} · Shift+click: previous version plain`
				: `Previous version — ${closer} · Shift+click: inline diff`);
		}
		else if (canPreview) titleParts.push('Click line number to compare with previous version (pins until next click) · Shift+click: previous version plain · long press: return to current');
		else if (diff?.coarse && changed && !added) titleParts.push('Changed — too large for a word-level comparison');
		if (removedCount) titleParts.push(`Removed ${removedCount} line${removedCount === 1 ? '' : 's'}:\n${removed.join('\n')}`);
		if (titleParts.length) part.gno.title = titleParts.join('\n');
		else part.gno.removeAttribute('title');
		if (removedCount) {
			part.gno.dataset.removed = String(removedCount);
			part.cell.title = `Removed ${removedCount} line${removedCount === 1 ? '' : 's'}:\n${removed.join('\n')}`;
		} else {
			delete part.gno.dataset.removed;
			part.cell.removeAttribute('title');
		}
		const sentSpan = showingPreview ? null : sentenceHiSpan(part.side, index, text, s);
		const sentKey = sentSpan ? JSON.stringify([part.side, sentSpan.start, sentSpan.end, text, s.settings.wrap, textWidth(), part.cell._text.scrollLeft]) : '';
		if (part.cell._sentKey !== sentKey) paintSentHi(part.cell, sentSpan, sentKey);
		const searchSpans = showingPreview ? [] : (TS.search?.matchesAt?.(part.side, index) || [])
			.map((m) => ({ start: m.start, end: m.end, className: m.current ? 'searchHiBox current' : 'searchHiBox' }));
		const searchKey = searchSpans.length ? JSON.stringify([part.side, index, searchSpans.map((m) => [m.start, m.end, m.className]), text, s.settings.wrap, textWidth(), part.cell._text.scrollLeft]) : '';
		if (part.cell._searchKey !== searchKey) paintSearchHi(part.cell, searchSpans, searchKey);
	}
	TS.links.paint(rowEl._link, index);
	paintRowUndo(rowEl, index);
}

function rowBuffers() {
	const s = curState();
	return { left: s.left.lines, right: s.right.lines };
}

function paintRowUndo(rowEl, index) {
	if (!TS.edits) return;
	const buffers = rowBuffers();
	const undoOp = TS.edits.findAt(index, false, buffers);
	const redoOp = TS.edits.findAt(index, true, buffers);
	rowEl._undo.hidden = !undoOp;
	rowEl._redo.hidden = !redoOp;
	const op = undoOp || redoOp;
	if (!op) return;
	const label = op.kind === 'agent' ? 'agent line' : op.kind === 'copy' ? 'copied line' : 'edited line';
	const note = `this row's ${label} on the ${op.side}`;
	rowEl._undo.title = `Undo ${note} (Ctrl+Alt+Z)`;
	rowEl._redo.title = `Redo ${note} (Ctrl+Alt+Shift+Z)`;
}

function removeStaleRows(start, end) {
	for (const [index, rowEl] of ed.rowsByIdx) {
		if (index >= start && index <= end) continue;
		if (ed.selection && (index === ed.selection.anchor.line || index === ed.selection.focus.line)) continue;
		if (document.activeElement === rowEl._taL || document.activeElement === rowEl._taR)
			ed.pendingFocus = { line: curState().activeLine, side: curState().activeSide, offset: curState().caret[curState().activeSide] };
		rowEl.remove();
		rowEl._cL.remove();
		rowEl._cR.remove();
		ed.rowsByIdx.delete(index);
	}
}

function renderRow(index) {
	let rowEl = ed.rowsByIdx.get(index);
	if (!rowEl) {
		rowEl = createRow(index);
		ed.rowsByIdx.set(index, rowEl);
		ed.rowLayer.append(rowEl);
		insertCell(ed.panes.left, rowEl._cL);
		insertCell(ed.panes.right, rowEl._cR);
	}
	updateRow(rowEl, index);
	if (!curState().settings.wrap) return false;
	let corrected = false;
	for (const side of ['left', 'right']) {
		const ta = cellOf(rowEl, side);
		// Only committed text can grow the cache; an Enter-split's transient value must not.
		if (ta.value !== (curState()[side].lines[index] ?? '')) continue;
		if (!ta._needsCheck && document.activeElement !== ta) continue;
		ta._needsCheck = false;
		if (ta.scrollHeight > ta.clientHeight + 1 && ta.scrollHeight > ed.heights[side][index]) {
			ed.heights[side][index] = ta.scrollHeight;
			corrected = true;
		}
	}
	return corrected;
}

ed.render = () => {
	if (!ed.scrollEl) return;
	if (ed.prefixDirty) rebuildPrefix();
	const st = ed.scrollEl.scrollTop;
	const vh = ed.scrollEl.clientHeight || 600;
	const start = findLineAt(Math.max(0, st - vh));
	const end = findLineAt(st + vh * 2);
	removeStaleRows(start, end);
	let corrected = false;
	for (let i = start; i <= end; i++) if (renderRow(i)) corrected = true;
	if (ed.selection) {
		const { anchor, focus } = ed.selection;
		if (anchor.line < start || anchor.line > end) if (renderRow(anchor.line)) corrected = true;
		if (focus.line !== anchor.line && (focus.line < start || focus.line > end)) if (renderRow(focus.line)) corrected = true;
	}
	if (corrected) {
		ed.prefixDirty = true;
		rebuildPrefix();
		for (const [i, rowEl] of ed.rowsByIdx) updateRow(rowEl, i);
	}
	if (ed.pendingFocus) {
		const pending = ed.pendingFocus;
		ed.pendingFocus = null;
		focusCellNow(pending.line, pending.side, pending.offset);
	}
	ed.syncSelection?.();
};

ed.queueRender = () => {
	if (ed.queued) return;
	ed.queued = true;
	requestAnimationFrame(() => { ed.queued = false; ed.render(); });
};

ed.setLines = (side, lines, opts = {}) => {
	if (ed.selection?.side === side) ed.clearSelection?.({ render: false });
	if (opts.record !== false) TS.edits.record(side, 0, curState()[side].lines, lines, opts.kind || 'edit');
	curState()[side].lines = lines;
	ed.heights[side] = new Array(lines.length);
	ed.prefixDirty = true;
	ed.render();
	ed.onLinesChange?.(side);
};

ed.spliceLines = (side, index, deleteCount, parts, kind = 'edit') => {
	const op = TS.edits.splice(curState()[side].lines, side, index, deleteCount, parts, kind);
	ed.heights[side].splice(index, deleteCount, ...new Array(parts.length));
	ed.prefixDirty = true;
	ed.onLinesChange?.(side);
	return op;
};

ed.undoRow = (index, forward) => {
	const buffers = rowBuffers();
	const result = forward ? TS.edits.redoAt(index, buffers) : TS.edits.undoAt(index, buffers);
	if (!result.ok) return result;
	ed.invalidateAll();
	ed.render();
	ed.onStateChange?.(result.side);
	return result;
};

ed.setLineText = (side, index, text) => {
	if (ed.selection?.side === side) ed.clearSelection?.({ render: false });
	const splice = TS.core.lineSplice(curState()[side].lines, index, text);
	if (splice.deleteCount !== 0 || splice.parts.length) ed.spliceLines(side, splice.index, splice.deleteCount, splice.parts);
	ed.render();
};

ed.flashRow = (line) => {
	const rowEl = ed.rowEl(line);
	if (!rowEl) return;
	rowEl.classList.remove('changed');
	void rowEl.offsetWidth;
	rowEl.classList.add('changed');
	setTimeout(() => rowEl.classList.remove('changed'), 2500);
};

ed.invalidateAll = () => {
	ed.heights.left = new Array(curState().left.lines.length);
	ed.heights.right = new Array(curState().right.lines.length);
	ed.prefixDirty = true;
};

ed.setWrap = (wrap) => {
	curState().settings.wrap = wrap;
	ed.scrollEl?.classList.toggle('nowrap', !wrap);
	for (const rowEl of ed.rowsByIdx.values()) {
		rowEl._taL.wrap = wrap ? 'soft' : 'off';
		rowEl._taR.wrap = wrap ? 'soft' : 'off';
	}
	ed.invalidateAll();
	ed.render();
};

ed.setHistory = (side, diff) => {
	ed.history[side] = diff;
	ed.render();
};

const GUTTER_HOLD_MS = 350;

function previewable(side, index) {
	const diff = ed.history[side];
	return Boolean(diff && (diff.pairs?.get(index) !== undefined || diff.added?.has(index) || diff.removed?.get(index)?.length));
}

function showPreview(side, index, mode, pinned) {
	ed.clearSelection?.({ render: false });
	ed.setActive(index, side, { caret: 0, focus: false });
	ed.preview = { side, line: index, mode, pinned, segs: null, key: '' };
	ed.render();
	ed.scrollEl?.focus({ preventScroll: true });
}

// A preview is a view state, not a selection: it stays on its line until the
// active line moves, a text cell is pressed, or the same line number is clicked again.
ed.endPreview = () => {
	if (!ed.preview) return;
	ed.preview = null;
	ed.render();
};

// A pinned preview owns its cell: presses there select the historical text natively instead of the current text.
// Cells live in pane layers, never inside .row, so identity comes from the cell's own dataset.
ed.isPreviewCell = (cell) => Boolean(ed.preview?.pinned && cell.dataset.side === ed.preview.side && Number(cell.dataset.idx) === ed.preview.line);

function closePreviewToCell(side, index) {
	ed.preview = null;
	ed.clearSelection?.({ render: false });
	ed.setActive(index, side, { caret: 0, focus: true });
}

function gutterOf(target) {
	if (!(target instanceof Element)) return null;
	const gno = target.closest('.gno');
	const rowEl = gno?.closest('.row');
	if (!rowEl) return null;
	return { gno, side: gno === rowEl._gL ? 'left' : 'right', line: Number(rowEl.dataset.idx) };
}

// Press shows the preview at once: plain = inline diff, Shift = previous
// version plain. A quick click pins it until the next click; a long press, or
// releasing off the gutter, returns to the current line.
function gutterPointerDown(event) {
	if (event.button !== 0 && event.pointerType === 'mouse') return;
	const hit = gutterOf(event.target);
	if (!hit || !previewable(hit.side, hit.line)) return;
	const pinnedMode = ed.preview?.side === hit.side && ed.preview.line === hit.line && ed.preview.pinned ? ed.preview.mode : null;
	ed.gutterPress = { ...hit, mode: event.shiftKey ? 'base' : 'diff', at: performance.now(), pointerId: event.pointerId, pinnedMode, swallow: false };
	showPreview(hit.side, hit.line, ed.gutterPress.mode, false);
}

function gutterPointerUp(event) {
	const press = ed.gutterPress;
	if (!press || event.pointerId !== press.pointerId) return;
	const onGutter = event.target instanceof Element && event.target.closest('.gno') === press.gno;
	if (onGutter && performance.now() - press.at < GUTTER_HOLD_MS) return;
	press.swallow = true;
	ed.preview = null;
	ed.render();
	focusCellNow(press.line, press.side, 0);
	if (!onGutter) ed.gutterPress = null;
}

function cancelGutterPress() {
	const press = ed.gutterPress;
	const restored = press?.pinnedMode;
	ed.gutterPress = null;
	if (!press) return;
	ed.preview = restored ? { side: press.side, line: press.line, mode: restored, pinned: true, segs: null, key: '' } : null;
	ed.render();
	if (restored) ed.scrollEl?.focus({ preventScroll: true });
}

function gutterShift(down) {
	const press = ed.gutterPress;
	if (!press || !ed.preview) return;
	const mode = down ? 'base' : 'diff';
	if (ed.preview.mode === mode) return;
	press.mode = mode;
	ed.preview.mode = mode;
	ed.render();
}

function gutterClick(gno, event) {
	const hit = gutterOf(gno);
	if (!hit) return;
	const { side, line: index } = hit;
	const press = ed.gutterPress;
	ed.gutterPress = null;
	if (press && press.side === side && press.line === index) {
		if (press.swallow) return;
		if (!previewable(side, index)) { closePreviewToCell(side, index); return; }
		if (press.pinnedMode && press.mode === press.pinnedMode) { closePreviewToCell(side, index); return; }
		showPreview(side, index, press.mode, true);
		return;
	}
	const mode = event?.shiftKey ? 'base' : 'diff';
	const current = ed.preview;
	if (current?.side === side && current.line === index && current.pinned && current.mode === mode) { closePreviewToCell(side, index); return; }
	if (previewable(side, index)) { showPreview(side, index, mode, true); return; }
	ed.preview = null;
	ed.clearSelection?.({ render: false });
	ed.setActive(index, side, { caret: 0, focus: true });
}

// A link button works on press: the pressed row decides one target state — linked when
// it was inert, unlinked when it was already linked — and dragging across other link
// buttons sets every row it crosses to that same state. A set, never a per-row toggle.
function linkRowAt(event) {
	if (!(event.target instanceof Element)) return -1;
	const hit = event.target.closest('.linkBtn, .center');
	const row = hit?.closest('.row');
	return row ? Number(row.dataset.idx) : -1;
}

function linkPressStart(event) {
	if (event.button !== 0 && event.pointerType === 'mouse') return;
	if (!(event.target instanceof Element) || !event.target.closest('.linkBtn')) return;
	const index = linkRowAt(event);
	if (index < 0) return;
	const state = TS.links.evaluate(index).state;
	const shift = event.shiftKey;
	// A conflicting pair without Shift keeps its picker, which a click opens.
	if (state === 'failed' && !shift) return;
	event.preventDefault();
	ed.clearSelection?.();
	ed.linkDrag = { index, desired: state !== 'linked', shift, pointerId: event.pointerId };
	TS.links.set(index, ed.linkDrag.desired, shift);
	ed.render();
}

function linkPressMove(event) {
	const drag = ed.linkDrag;
	if (!drag || event.pointerId !== drag.pointerId) return;
	const index = linkRowAt(event);
	if (index < 0 || index === drag.index) return;
	if ((TS.links.evaluate(index).state === 'linked') === drag.desired) return;
	TS.links.set(index, drag.desired, drag.shift);
	ed.render();
}

function linkPressEnd(event) {
	const drag = ed.linkDrag;
	if (!drag || event.pointerId !== drag.pointerId) return;
	ed.linkDrag = null;
	// The press already applied the change, so the click that follows a release on the
	// button must not toggle the row straight back.
	ed.linkSwallow = true;
}

function cancelLinkPress() {
	ed.linkDrag = null;
	ed.linkSwallow = false;
}

ed.rowEl = (index) => ed.rowsByIdx.get(index) || null;
ed.cell = (side, index) => ed.rowsByIdx.has(index) ? paneCell(ed.rowsByIdx.get(index), side) : null;
ed.totalHeight = () => { if (ed.prefixDirty) rebuildPrefix(); return ed.prefix[rowCount()]; };

ed.scrollToLine = (line) => {
	if (ed.prefixDirty) rebuildPrefix();
	const clamped = Math.max(0, Math.min(line, rowCount() - 1));
	ed.scrollEl.scrollTop = rowTop(clamped);
	ed.render();
};

ed.ensureVisible = (line) => {
	if (ed.prefixDirty) rebuildPrefix();
	const el = ed.scrollEl;
	const top = rowTop(line);
	const bottom = top + rowHeightAt(line);
	if (top < el.scrollTop) el.scrollTop = top;
	else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = bottom - el.clientHeight;
};

ed.setActive = (line, side, opts = {}) => {
	const s = curState();
	const previous = s.activeLine;
	s.activeLine = Math.max(0, Math.min(line, rowCount() - 1));
	if (side) s.activeSide = side;
	if (ed.preview && (ed.preview.line !== s.activeLine || ed.preview.side !== s.activeSide)) ed.preview = null;
	if (opts.caret !== undefined) s.caret[s.activeSide] = opts.caret;
	const activeText = s[s.activeSide].lines[s.activeLine] || '';
	s.caret[s.activeSide] = Math.max(0, Math.min(s.caret[s.activeSide], activeText.length));
	// Restoring a position wants the row at the top of the view; walking with the
	// keyboard only needs it not to be hidden below the fold.
	if (opts.scroll === 'top') ed.scrollToLine(s.activeLine);
	else if (opts.scroll) ed.ensureVisible(s.activeLine);
	if (opts.render === false) {
		const old = ed.rowsByIdx.get(previous);
		const current = ed.rowsByIdx.get(s.activeLine);
		if (old) updateRow(old, previous);
		if (current && current !== old) updateRow(current, s.activeLine);
	} else ed.render();
	if (opts.focus) focusCellNow(s.activeLine, s.activeSide, s.caret[s.activeSide]);
	if (opts.notify !== false) ed.onActiveChange?.();
};

ed.focusCell = (line, side, offset) => {
	ed.setActive(line, side, { caret: offset, focus: true, scroll: true });
};

function setHoverLine(line) {
	if (ed.hoverLine === line) return;
	const previous = ed.rowsByIdx.get(ed.hoverLine);
	ed.hoverLine = line;
	if (previous) previous.classList.remove('hovered');
	const current = ed.rowsByIdx.get(line);
	if (current) current.classList.add('hovered');
}

// The center arrows live on the row under the pointer, so no click is needed to move them.
function hoverAt(clientY) {
	setHoverLine(findLineAt(Math.max(0, clientY - ed.scrollEl.getBoundingClientRect().top + ed.scrollEl.scrollTop)));
}

ed.copyLineAcross = (fromSide, insert, line) => {
	const s = curState();
	const toSide = otherSide(fromSide);
	const index = line === undefined ? s.activeLine : Math.max(0, line);
	const source = s[fromSide].lines[index] ?? '';
	const splice = insert
		? TS.core.insertSplice(s[toSide].lines, index, source)
		: TS.core.lineSplice(s[toSide].lines, index, source);
	ed.spliceLines(toSide, splice.index, splice.deleteCount, splice.parts, 'copy');
	ed.setActive(index, s.activeSide, {});
	ed.onStateChange?.(toSide);
};

function caretAtVisualEdge(ta, up) {
	if (!curState().settings.wrap) return true;
	const mirror = ed.mirror;
	const style = getComputedStyle(ta);
	mirror.style.font = style.font;
	mirror.style.lineHeight = style.lineHeight;
	mirror.style.letterSpacing = style.letterSpacing;
	mirror.style.width = `${ta.clientWidth - 16}px`;
	mirror.textContent = `${ta.value.slice(0, ta.selectionStart)}​`;
	const beforeH = mirror.offsetHeight;
	if (up) return beforeH <= LINE_PX + 1;
	mirror.textContent = `${ta.value}​`;
	return mirror.offsetHeight - beforeH <= LINE_PX + 1;
}

function syncFromTextarea(ta) {
	const cell = cellAt(ta);
	if (!cell) return;
	const side = ta.dataset.side;
	const index = Number(cell.dataset.idx);
	const s = curState();
	const value = ta.value;
	if (index > s[side].lines.length) {
		const padded = s[side].lines.slice();
		while (padded.length < index) padded.push('');
		ed.setLines(side, padded);
	}
	if (!value.includes('\n')) {
		ed.spliceLines(side, index, 1, [value], 'typing');
		s.caret[side] = ta.selectionStart ?? value.length;
		ed.render();
		ed.onStateChange?.(side);
		return;
	}
	const parts = value.split('\n');
	let caret = ta.selectionStart ?? value.length;
	let seg = 0;
	let offset = caret;
	for (let i = 0; i < parts.length; i++) {
		if (caret <= parts[i].length) break;
		caret -= parts[i].length + 1;
		seg = i + 1;
		offset = caret;
	}
	if (seg >= parts.length) { seg = parts.length - 1; offset = parts[seg].length; }
	ed.spliceLines(side, index, 1, parts, 'edit');
	s.activeLine = index + seg;
	s.activeSide = side;
	s.caret[side] = offset;
	ed.render();
	focusCellNow(s.activeLine, side, offset);
	ed.onStateChange?.(side);
	ed.onActiveChange?.();
}

function cellKeydown(event) {
	if (event.key === 'Tab' && event.target === ed.scrollEl) ed.endPreview();
	if (event.key === 'Escape' && ed.preview) {
		event.preventDefault();
		if (ed.gutterPress) ed.gutterPress.swallow = true;
		ed.endPreview();
		return;
	}
	if (ed.selectionKeydown?.(event)) {
		// A keyboard selection command edits current text; the historical view must not stay over it.
		if (ed.preview) ed.endPreview();
		return;
	}
	const ta = event.target;
	if (!(ta instanceof HTMLTextAreaElement)) return;
	const cell = cellAt(ta);
	if (!cell) return;
	const side = ta.dataset.side;
	const index = Number(cell.dataset.idx);
	const s = curState();
	if (event.key === 'Tab') {
		event.preventDefault();
		const target = otherSide(side);
		const targetText = s[target].lines[index] || '';
		const offset = Math.min(ta.selectionStart ?? 0, targetText.length);
		ed.setActive(index, target, { focus: true, caret: offset });
		return;
	}
	if (event.key === 'Backspace' && !event.altKey && !event.ctrlKey && !event.metaKey) {
		if (ta.selectionStart !== 0 || ta.selectionEnd !== 0 || index === 0 || index >= s[side].lines.length) return;
		event.preventDefault();
		const prev = s[side].lines[index - 1];
		ed.spliceLines(side, index - 1, 2, [prev + s[side].lines[index]]);
		ed.setActive(index - 1, side, { caret: prev.length, focus: true });
		ed.onStateChange?.(side);
		return;
	}
	if (event.key === 'Delete' && !event.altKey && !event.ctrlKey && !event.metaKey) {
		if (ta.selectionStart !== ta.value.length || ta.selectionEnd !== ta.value.length) return;
		if (index >= s[side].lines.length - 1) return;
		event.preventDefault();
		ed.spliceLines(side, index, 2, [s[side].lines[index] + s[side].lines[index + 1]]);
		ed.setActive(index, side, { caret: ta.value.length, focus: true });
		ed.onStateChange?.(side);
		return;
	}
	if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
		if (event.altKey || event.ctrlKey || event.metaKey) return;
		if (!caretAtVisualEdge(ta, event.key === 'ArrowUp')) return;
		event.preventDefault();
		const target = Math.max(0, Math.min(index + (event.key === 'ArrowUp' ? -1 : 1), rowCount() - 1));
		const targetText = s[side].lines[target] || '';
		ed.setActive(target, side, { focus: true, caret: Math.min(ta.selectionStart ?? 0, targetText.length), scroll: true });
		return;
	}
	if (event.key === 'PageUp' || event.key === 'PageDown') {
		event.preventDefault();
		const dir = event.key === 'PageDown' ? 1 : -1;
		ed.scrollEl.scrollTop += dir * ed.scrollEl.clientHeight * 0.9;
		ed.render();
	}
}

function clampActiveToView() {
	if (ed.selection) return false;
	const s = curState();
	const vh = ed.scrollEl.clientHeight || 600;
	const top = findLineAt(ed.scrollEl.scrollTop);
	const bottom = findLineAt(ed.scrollEl.scrollTop + vh - 1);
	if (s.activeLine >= top && s.activeLine <= bottom) return false;
	s.activeLine = s.activeLine < top ? top : bottom;
	const text = s[s.activeSide].lines[s.activeLine] || '';
	s.caret[s.activeSide] = Math.min(s.caret[s.activeSide], text.length);
	ed.render();
	ed.onActiveChange?.();
	return true;
}

ed.clampActiveToView = clampActiveToView;

function wheelPixels(event, rowPx) {
	if (event.deltaMode === 1) return event.deltaY * rowPx;
	if (event.deltaMode === 2) return event.deltaY * ed.scrollEl.clientHeight;
	return event.deltaY;
}

// Wheel travel is kept in pixels and spent a whole row at a time; the remainder carries
// over so trackpads and slow wheels move rows instead of a row per event.
function wheelRows(event) {
	const rowPx = Math.max(LINE_PX, rowHeightAt(findLineAt(ed.scrollEl.scrollTop)));
	const px = wheelPixels(event, rowPx);
	if (px * ed.wheelRest <= 0) ed.wheelRest = 0;
	ed.wheelRest += px;
	const rows = Math.trunc(ed.wheelRest / rowPx);
	ed.wheelRest -= rows * rowPx;
	return rows;
}

function rowSnapOffset(from, rows) {
	const line = findLineAt(from);
	// Scrolling up out of a partial row first aligns that row; the previous row is another notch away.
	const aligned = rows < 0 && from > rowTop(line) ? line + 1 : line;
	return rowTop(Math.max(0, Math.min(aligned + rows, rowCount() - 1)));
}

ed.wheel = (event) => {
	const el = ed.scrollEl;
	if (!curState().settings.discrete || event.ctrlKey || event.metaKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
		ed.wheelRest = 0;
		return;
	}
	if (!event.deltaY) return;
	const rows = wheelRows(event);
	// A sub-row gesture still belongs to the discrete scroll: it moves once the remainder adds up.
	if (!rows) {
		if (event.cancelable !== false) event.preventDefault();
		return;
	}
	const before = el.scrollTop;
	el.scrollTop = rowSnapOffset(before, rows);
	// The scroll listener repaints; anything the browser clamps away falls back to native
	// scrolling instead of a dead wheel.
	if (el.scrollTop !== before && event.cancelable !== false) event.preventDefault();
};

let resizeTimer = 0;

ed.init = (scrollEl) => {
	ed.scrollEl = scrollEl;
	scrollEl.tabIndex = -1;
	ed.innerEl = document.createElement('div');
	ed.innerEl.id = 'inner';
	ed.rowLayer = document.createElement('div');
	ed.rowLayer.className = 'rowLayer';
	ed.panes.left = document.createElement('div');
	ed.panes.left.className = 'pane left';
	ed.panes.right = document.createElement('div');
	ed.panes.right.className = 'pane right';
	ed.innerEl.append(ed.rowLayer, ed.panes.left, ed.panes.right);
	scrollEl.append(ed.innerEl);
	ed.scrollEl.classList.toggle('nowrap', !curState().settings.wrap);
	ed.ctx = document.createElement('canvas').getContext('2d');
	ed.mirror = document.createElement('div');
	ed.mirror.className = 'mirror';
	scrollEl.append(ed.mirror);
	scrollEl.addEventListener('scroll', () => {
		// Clamping repaints when it moves the active row, so ask for a render only when it did not.
		if (!clampActiveToView()) ed.queueRender();
		if (ed.hoverY !== null) hoverAt(ed.hoverY);
	}, { passive: true });
	scrollEl.addEventListener('wheel', ed.wheel, { capture: true, passive: false });
	window.addEventListener('resize', () => {
		clearTimeout(resizeTimer);
		resizeTimer = setTimeout(() => { ed.invalidateAll(); ed.render(); }, 120);
	});
	ed.innerEl.addEventListener('focusin', (event) => {
		const ta = event.target;
		if (!(ta instanceof HTMLTextAreaElement)) return;
		const cell = cellAt(ta);
		if (!cell) return;
		ed.setActive(Number(cell.dataset.idx), ta.dataset.side, { caret: ta.selectionStart ?? 0 });
	});
	ed.innerEl.addEventListener('input', (event) => {
		if (event.isComposing) return;
		if (event.target instanceof HTMLTextAreaElement) syncFromTextarea(event.target);
	});
	ed.innerEl.addEventListener('compositionstart', (event) => {
		if (event.target instanceof HTMLTextAreaElement) event.target._composing = true;
	});
	ed.innerEl.addEventListener('compositionend', (event) => {
		if (!(event.target instanceof HTMLTextAreaElement)) return;
		event.target._composing = false;
		syncFromTextarea(event.target);
	});
	ed.scrollEl.addEventListener('keydown', cellKeydown);
	ed.innerEl.addEventListener('mousedown', (event) => {
		if (event.target.closest('.cbtn, .linkBtn')) event.preventDefault();
	});
	ed.innerEl.addEventListener('pointermove', (event) => {
		ed.hoverY = event.clientY;
		hoverAt(event.clientY);
	});
	scrollEl.addEventListener('pointerleave', () => {
		ed.hoverY = null;
		setHoverLine(-1);
	});
	ed.innerEl.addEventListener('pointerdown', gutterPointerDown);
	window.addEventListener('pointerup', gutterPointerUp);
	window.addEventListener('pointercancel', cancelGutterPress);
	window.addEventListener('blur', cancelGutterPress);
	window.addEventListener('pointerdown', () => { ed.linkSwallow = false; }, true);
	ed.innerEl.addEventListener('pointerdown', linkPressStart);
	window.addEventListener('pointermove', linkPressMove);
	window.addEventListener('pointerup', linkPressEnd);
	window.addEventListener('pointercancel', cancelLinkPress);
	window.addEventListener('blur', cancelLinkPress);
	window.addEventListener('keydown', (event) => { if (event.key === 'Shift') gutterShift(true); });
	window.addEventListener('keyup', (event) => { if (event.key === 'Shift') gutterShift(false); });
	ed.innerEl.addEventListener('contextmenu', (event) => {
		if (event.target instanceof Element && event.target.closest('.gno')) event.preventDefault();
	});
	ed.innerEl.addEventListener('click', (event) => {
		const undo = event.target.closest('[data-undo]');
		if (undo) {
			const row = undo.closest('.row');
			ed.clearSelection?.();
			ed.undoRow(Number(row.dataset.idx), undo.dataset.undo === 'redo');
			return;
		}
		const btn = event.target.closest('.cbtn');
		if (btn) {
			const row = btn.closest('.row');
			ed.clearSelection?.();
			ed.copyLineAcross(btn.dataset.copyFrom, event.shiftKey, row ? Number(row.dataset.idx) : undefined);
			return;
		}
		const link = event.target.closest('.linkBtn');
		if (link) {
			if (ed.linkSwallow) { ed.linkSwallow = false; return; }
			ed.clearSelection?.();
			TS.links.toggle(Number(link.closest('.row').dataset.idx), event.shiftKey);
			ed.render();
			return;
		}
		if (cellAt(event.target)) return;
		const gno = event.target.closest('.gno');
		if (gno) gutterClick(gno, event);
	});
	ed.innerEl.addEventListener('scroll', (event) => {
		const target = event.target;
		const cell = cellAt(target);
		if (!cell) return;
		const other = target === cell._text ? cell._ta : target === cell._ta ? cell._text : null;
		if (other && other.scrollLeft !== target.scrollLeft) other.scrollLeft = target.scrollLeft;
	}, true);
	document.addEventListener('selectionchange', () => {
		const ta = document.activeElement;
		if (ta instanceof HTMLTextAreaElement && ed.innerEl.contains(ta))
			curState().caret[ta.dataset.side] = ta.selectionStart ?? 0;
	});
	ed.initSelection?.();
	ed.render();
};
