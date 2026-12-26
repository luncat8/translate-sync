// owns: virtualized paired renderer, cell editing, scrolling/selection
// edit for: row heights, caret navigation, split/merge, center-copy buttons
const LINE_PX = 18;
const PAD_Y = 4;
const FONT = '13px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
const FIXED_W = 46 + 54 + 46;
const TEXT_PAD_X = 16;

const ed = TS.editor = {
	scrollEl: null,
	innerEl: null,
	rowsByIdx: new Map(),
	heights: { left: [], right: [] },
	prefix: [0],
	prefixDirty: true,
	queued: false,
	pendingFocus: null,
	onActiveChange: null,
	onStateChange: null,
	ctx: null,
	mirror: null,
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

function focusCellNow(line, side, offset) {
	const rowEl = ed.rowsByIdx.get(line);
	if (!rowEl) return;
	const ta = cellOf(rowEl, side);
	ta.focus({ preventScroll: true });
	try { ta.setSelectionRange(offset, offset); } catch { /* disconnected or missing: caret restore is best-effort */ }
	curState().caret[side] = ta.selectionStart ?? offset;
}

function createRow(index) {
	const rowEl = document.createElement('div');
	rowEl.className = 'row';
	rowEl.dataset.idx = String(index);
	const gutterL = document.createElement('div');
	gutterL.className = 'gno';
	const cellL = document.createElement('div');
	cellL.className = 'cell';
	const taL = document.createElement('textarea');
	taL.dataset.side = 'left';
	taL.rows = 1;
	taL.spellcheck = false;
	taL.autocomplete = 'off';
	taL.wrap = curState().settings.wrap ? 'soft' : 'off';
	cellL.append(taL);
	const center = document.createElement('div');
	center.className = 'center';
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
	center.append(btnToLeft, btnToRight);
	const cellR = document.createElement('div');
	cellR.className = 'cell';
	const taR = document.createElement('textarea');
	taR.dataset.side = 'right';
	taR.rows = 1;
	taR.spellcheck = false;
	taR.autocomplete = 'off';
	taR.wrap = curState().settings.wrap ? 'soft' : 'off';
	cellR.append(taR);
	const gutterR = document.createElement('div');
	gutterR.className = 'gno';
	rowEl.append(gutterL, cellL, center, cellR, gutterR);
	rowEl._taL = taL;
	rowEl._taR = taR;
	rowEl._gL = gutterL;
	rowEl._gR = gutterR;
	rowEl._cL = cellL;
	rowEl._cR = cellR;
	return rowEl;
}

function updateRow(rowEl, index) {
	const s = curState();
	const height = rowHeightAt(index);
	rowEl.style.transform = `translateY(${rowTop(index)}px)`;
	rowEl.style.height = `${height}px`;
	rowEl.classList.toggle('selected', index === s.activeLine);
	const sides = [
		{ side: 'left', ta: rowEl._taL, gno: rowEl._gL, cell: rowEl._cL },
		{ side: 'right', ta: rowEl._taR, gno: rowEl._gR, cell: rowEl._cR },
	];
	for (const part of sides) {
		const lines = s[part.side].lines;
		const text = index < lines.length ? lines[index] : '';
		part.gno.textContent = index < lines.length ? String(index + 1) : '';
		if (document.activeElement !== part.ta && part.ta.value !== text) {
			part.ta.value = text;
			part.ta._needsCheck = true;
		}
		part.ta.style.height = `${sideHeight(part.side, index)}px`;
		part.cell.classList.toggle('missing', index >= lines.length);
		part.cell.classList.toggle('activeCell', index === s.activeLine && s.activeSide === part.side);
	}
}

function removeStaleRows(start, end) {
	for (const [index, rowEl] of [...ed.rowsByIdx]) {
		if (index >= start && index <= end) continue;
		if (rowEl.contains(document.activeElement)) ed.pendingFocus = { line: curState().activeLine, side: curState().activeSide, offset: curState().caret[curState().activeSide] };
		rowEl.remove();
		ed.rowsByIdx.delete(index);
	}
}

ed.render = () => {
	if (!ed.scrollEl) return;
	const s = curState();
	if (ed.prefixDirty) rebuildPrefix();
	const st = ed.scrollEl.scrollTop;
	const vh = ed.scrollEl.clientHeight || 600;
	const start = findLineAt(Math.max(0, st - vh));
	const end = findLineAt(st + vh * 2);
	removeStaleRows(start, end);
	let corrected = false;
	for (let i = start; i <= end; i++) {
		let rowEl = ed.rowsByIdx.get(i);
		if (!rowEl) {
			rowEl = createRow(i);
			ed.rowsByIdx.set(i, rowEl);
			ed.innerEl.append(rowEl);
		}
		updateRow(rowEl, i);
		if (!s.settings.wrap) continue;
		for (const side of ['left', 'right']) {
			const ta = cellOf(rowEl, side);
			// A transient value such as the newline before an Enter-split is rendered
			// would add a phantom row; correction only grows, so never cache that height.
			if (ta.value !== (s[side].lines[i] ?? '')) continue;
			if (!ta._needsCheck && document.activeElement !== ta) continue;
			ta._needsCheck = false;
			if (ta.scrollHeight > ta.clientHeight + 1 && ta.scrollHeight > ed.heights[side][i]) {
				ed.heights[side][i] = ta.scrollHeight;
				corrected = true;
			}
		}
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
};

ed.queueRender = () => {
	if (ed.queued) return;
	ed.queued = true;
	requestAnimationFrame(() => { ed.queued = false; ed.render(); });
};

ed.setLines = (side, lines) => {
	curState()[side].lines = lines;
	ed.heights[side] = new Array(lines.length);
	ed.prefixDirty = true;
	ed.render();
};

ed.spliceLines = (side, index, deleteCount, parts) => {
	curState()[side].lines.splice(index, deleteCount, ...parts);
	ed.heights[side].splice(index, deleteCount, ...new Array(parts.length));
	ed.prefixDirty = true;
};

ed.setLineText = (side, index, text) => {
	if (index >= curState()[side].lines.length) {
		ed.setLines(side, TS.core.replaceLine(curState()[side].lines, index, text));
		return;
	}
	ed.spliceLines(side, index, 1, [text]);
	ed.render();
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

ed.rowEl = (index) => ed.rowsByIdx.get(index) || null;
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
	s.activeLine = Math.max(0, Math.min(line, rowCount() - 1));
	if (side) s.activeSide = side;
	if (opts.caret !== undefined) s.caret[s.activeSide] = opts.caret;
	const activeText = s[s.activeSide].lines[s.activeLine] || '';
	s.caret[s.activeSide] = Math.max(0, Math.min(s.caret[s.activeSide], activeText.length));
	if (opts.scroll) ed.ensureVisible(s.activeLine);
	ed.render();
	if (opts.focus) focusCellNow(s.activeLine, s.activeSide, s.caret[s.activeSide]);
	ed.onActiveChange?.();
};

ed.focusCell = (line, side, offset) => {
	ed.setActive(line, side, { caret: offset, focus: true, scroll: true });
};

ed.copyLineAcross = (fromSide, insert) => {
	const s = curState();
	const toSide = otherSide(fromSide);
	const index = s.activeLine;
	const source = s[fromSide].lines[index] ?? '';
	if (insert) {
		const dest = s[toSide].lines.slice();
		while (dest.length < index) dest.push('');
		dest.splice(index, 0, source);
		ed.setLines(toSide, dest);
	} else {
		ed.setLines(toSide, TS.core.replaceLine(s[toSide].lines, index, source));
	}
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
	const rowEl = ta.closest('.row');
	if (!rowEl) return;
	const side = ta.dataset.side;
	const index = Number(rowEl.dataset.idx);
	const s = curState();
	const value = ta.value;
	if (index > s[side].lines.length) {
		const padded = s[side].lines.slice();
		while (padded.length < index) padded.push('');
		ed.setLines(side, padded);
	}
	if (!value.includes('\n')) {
		ed.spliceLines(side, index, 1, [value]);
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
	ed.spliceLines(side, index, 1, parts);
	s.activeLine = index + seg;
	s.activeSide = side;
	s.caret[side] = offset;
	ed.render();
	focusCellNow(s.activeLine, side, offset);
	ed.onStateChange?.(side);
	ed.onActiveChange?.();
}

function cellKeydown(event) {
	const ta = event.target;
	if (!(ta instanceof HTMLTextAreaElement)) return;
	const rowEl = ta.closest('.row');
	if (!rowEl) return;
	const side = ta.dataset.side;
	const index = Number(rowEl.dataset.idx);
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
	const s = curState();
	const vh = ed.scrollEl.clientHeight || 600;
	const top = findLineAt(ed.scrollEl.scrollTop);
	const bottom = findLineAt(ed.scrollEl.scrollTop + vh - 1);
	if (s.activeLine >= top && s.activeLine <= bottom) return;
	s.activeLine = s.activeLine < top ? top : bottom;
	const text = s[s.activeSide].lines[s.activeLine] || '';
	s.caret[s.activeSide] = Math.min(s.caret[s.activeSide], text.length);
	ed.render();
	ed.onActiveChange?.();
}

let resizeTimer = 0;

ed.init = (scrollEl) => {
	ed.scrollEl = scrollEl;
	ed.innerEl = document.createElement('div');
	ed.innerEl.id = 'inner';
	scrollEl.append(ed.innerEl);
	ed.scrollEl.classList.toggle('nowrap', !curState().settings.wrap);
	ed.ctx = document.createElement('canvas').getContext('2d');
	ed.mirror = document.createElement('div');
	ed.mirror.className = 'mirror';
	scrollEl.append(ed.mirror);
	scrollEl.addEventListener('scroll', () => {
		ed.queueRender();
		clampActiveToView();
	}, { passive: true });
	scrollEl.addEventListener('wheel', (event) => {
		if (!curState().settings.discrete) return;
		if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
		event.preventDefault();
		const dir = event.deltaY > 0 ? 1 : -1;
		const steps = event.deltaMode === 1 ? Math.max(1, Math.round(Math.abs(event.deltaY))) : 1;
		const target = Math.max(0, Math.min(findLineAt(scrollEl.scrollTop) + dir * steps, rowCount() - 1));
		scrollEl.scrollTop = rowTop(target);
		ed.render();
	}, { passive: false });
	window.addEventListener('resize', () => {
		clearTimeout(resizeTimer);
		resizeTimer = setTimeout(() => { ed.invalidateAll(); ed.render(); }, 120);
	});
	ed.innerEl.addEventListener('focusin', (event) => {
		const ta = event.target;
		if (!(ta instanceof HTMLTextAreaElement)) return;
		const rowEl = ta.closest('.row');
		if (!rowEl) return;
		ed.setActive(Number(rowEl.dataset.idx), ta.dataset.side, { caret: ta.selectionStart ?? 0 });
	});
	ed.innerEl.addEventListener('input', (event) => {
		if (event.isComposing) return;
		if (event.target instanceof HTMLTextAreaElement) syncFromTextarea(event.target);
	});
	ed.innerEl.addEventListener('compositionend', (event) => {
		if (event.target instanceof HTMLTextAreaElement) syncFromTextarea(event.target);
	});
	ed.innerEl.addEventListener('keydown', cellKeydown);
	ed.innerEl.addEventListener('mousedown', (event) => {
		if (event.target.closest('.cbtn')) event.preventDefault();
	});
	ed.innerEl.addEventListener('click', (event) => {
		const btn = event.target.closest('.cbtn');
		if (btn) {
			ed.copyLineAcross(btn.dataset.copyFrom, event.shiftKey);
			return;
		}
		const ta = event.target;
		if (ta instanceof HTMLTextAreaElement) {
			const rowEl = ta.closest('.row');
			if (rowEl) ed.setActive(Number(rowEl.dataset.idx), ta.dataset.side, { caret: ta.selectionStart ?? 0 });
			return;
		}
		const gno = event.target.closest('.gno');
		if (gno) {
			const rowEl = gno.closest('.row');
			const side = gno === rowEl._gL ? 'left' : 'right';
			ed.setActive(Number(rowEl.dataset.idx), side, { focus: true, caret: 0 });
		}
	});
	document.addEventListener('selectionchange', () => {
		const ta = document.activeElement;
		if (ta instanceof HTMLTextAreaElement && ed.innerEl.contains(ta))
			curState().caret[ta.dataset.side] = ta.selectionStart ?? 0;
	});
	ed.render();
};
