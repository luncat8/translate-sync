// owns: same-pane text ranges, pointer/keyboard selection and native clipboard
// edit for: cross-line selection, hit testing, selection editing and auto-scroll
(() => {
	const ed = TS.editor;
	const core = TS.core;
	let pointer = null;
	let scrollFrame = 0;
	let preferredX = null;
	let syncing = false;

	function state() { return TS.state; }
	function lineText(side, line) { return state()[side].lines[line] ?? ''; }
	function collapsed(range) { return core.comparePoints(range.anchor, range.focus) === 0; }
	function clampPoint(side, point) {
		const line = Math.max(0, Math.min(point.line, rowCount() - 1));
		return { line, offset: Math.max(0, Math.min(point.offset, lineText(side, line).length)) };
	}
	function textNode(cell) { return cell?._text.firstChild; }
	function nodeCell(node) {
		const el = node instanceof Element ? node : node?.parentElement;
		return el?.closest('.cell') || null;
	}
	function nodePoint(node, offset) {
		const cell = nodeCell(node);
		if (!cell || !cell._text.contains(node) && node !== cell._text) return null;
		const length = lineText(cell.dataset.side, Number(cell.dataset.idx)).length;
		if (!length) return { line: Number(cell.dataset.idx), offset: 0 };
		if (node === cell._text.firstChild) return { line: Number(cell.dataset.idx), offset: Math.min(offset, length) };
		if (node === cell._text) return { line: Number(cell.dataset.idx), offset: offset ? length : 0 };
		if (node === cell._break.firstChild) return { line: Number(cell.dataset.idx), offset: length };
		return null;
	}
	function focusScroll() {
		if (document.activeElement !== ed.scrollEl) ed.scrollEl.focus({ preventScroll: true });
	}
	function activate(side, point, notify) {
		const s = state();
		const changed = s.activeLine !== point.line || s.activeSide !== side;
		s.caret[side] = point.offset;
	if (changed) ed.setActive(point.line, side, { caret: point.offset, render: false, notify });
	else if (notify) ed.onActiveChange?.();
	}
	function nativeSelection() { return window.getSelection(); }

	ed.syncSelection = () => {
		const range = ed.selection;
		const selection = nativeSelection();
		if (!selection || !range) return;
		if (collapsed(range)) {
			if (nodeCell(selection.anchorNode) && nodeCell(selection.focusNode)) selection.removeAllRanges();
			return;
		}
		const anchor = textNode(ed.cell(range.side, range.anchor.line));
		const focus = textNode(ed.cell(range.side, range.focus.line));
		if (!anchor || !focus) return;
		if (selection.anchorNode === anchor && selection.anchorOffset === range.anchor.offset && selection.focusNode === focus && selection.focusOffset === range.focus.offset) return;
		syncing = true;
		if (selection.setBaseAndExtent) selection.setBaseAndExtent(anchor, range.anchor.offset, focus, range.focus.offset);
		else {
			const ordered = core.orderedSelection(range.anchor, range.focus);
			const domRange = document.createRange();
			domRange.setStart(ordered.start === range.anchor ? anchor : focus, ordered.start.offset);
			domRange.setEnd(ordered.end === range.focus ? focus : anchor, ordered.end.offset);
			selection.removeAllRanges();
			selection.addRange(domRange);
		}
		syncing = false;
	};

	ed.clearSelection = (opts = {}) => {
		const range = ed.selection;
		if (!range) return;
		ed.selection = null;
		const selection = nativeSelection();
		if (selection && (nodeCell(selection.anchorNode) || nodeCell(selection.focusNode))) selection.removeAllRanges();
		if (opts.render !== false) ed.render();
	};

	ed.selectRange = (side, anchor, focus = anchor, opts = {}) => {
		if (side !== 'left' && side !== 'right') return;
		const a = clampPoint(side, anchor);
		const f = clampPoint(side, focus);
		if (!core.comparePoints(a, f) && opts.focus !== false) {
			ed.clearSelection({ render: false });
			ed.focusCell(f.line, side, f.offset);
			return;
		}
		ed.selection = { side, anchor: a, focus: f };
		if (opts.focus !== false && core.comparePoints(a, f)) focusScroll();
		if (!ed.cell(side, a.line) || !ed.cell(side, f.line)) ed.render();
		activate(side, f, opts.notify !== false);
		ed.syncSelection();
	};

	ed.selectionRange = () => {
		const range = ed.selection;
		return range ? { side: range.side, anchor: { ...range.anchor }, focus: { ...range.focus } } : null;
	};

	ed.selectedText = () => {
		const range = ed.selection;
		return range ? core.selectionText(state()[range.side].lines, range.anchor, range.focus) : '';
	};

	ed.replaceSelection = (text) => {
		const range = ed.selection;
		if (!range || collapsed(range)) return false;
		const lines = state()[range.side].lines;
		const { start, end } = core.orderedSelection(range.anchor, range.focus);
		const result = core.replaceSelection(lines, range.anchor, range.focus, text);
		ed.clearSelection({ render: false });
		if (result.lines !== lines) {
			if (start.line > lines.length) ed.setLines(range.side, result.lines);
			else ed.spliceLines(range.side, start.line, end.line - start.line + 1, result.lines.slice(start.line, result.caret.line + 1));
		}
		ed.focusCell(result.caret.line, range.side, result.caret.offset);
		ed.onStateChange?.(range.side);
		return true;
	};

	function caretAt(x, y, text) {
		const ta = text.parentElement._ta;
		if (document.caretPositionFromPoint) {
			const hit = document.caretPositionFromPoint(x, y);
			if (hit && (hit.offsetNode === ta || hit.offsetNode === text || text.contains(hit.offsetNode))) return hit;
		}
		if (document.caretRangeFromPoint) {
			const hit = document.caretRangeFromPoint(x, y);
			if (hit && (hit.startContainer === ta || hit.startContainer === text || text.contains(hit.startContainer))) return { offsetNode: hit.startContainer, offset: hit.startOffset };
		}
		return null;
	}

	function offsetAt(x, y, text) {
		const node = text.firstChild;
		const length = node.length;
		if (!length) return 0;
		const hit = caretAt(x, y, text);
		if (hit) {
			if (hit.offsetNode === node || hit.offsetNode === text.parentElement._ta) return Math.min(hit.offset, length);
			if (hit.offsetNode === text) return hit.offset ? length : 0;
			if (hit.offsetNode === text.parentElement._break.firstChild) return length;
		}
		const range = document.createRange();
		let best = 0;
		let bestDistance = Infinity;
		for (let i = 0; i <= length; i++) {
			range.setStart(node, i);
			range.collapse(true);
			const rects = range.getClientRects();
			for (const rect of rects) {
				const dy = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
				const distance = dy * 10000 + Math.abs(x - rect.left);
				if (distance < bestDistance) { bestDistance = distance; best = i; }
			}
		}
		return best;
	}

	function pointAtClient(x, y, side) {
		const scroll = ed.scrollEl;
		const rect = scroll.getBoundingClientRect();
		const top = rect.top;
		const bottom = top + scroll.clientHeight;
		let line = findLineAt(Math.max(0, scroll.scrollTop + Math.min(Math.max(y, top), bottom - 1) - top));
		line = Math.max(0, Math.min(line, rowCount() - 1));
		if (!ed.cell(side, line)) ed.render();
		const cell = ed.cell(side, line);
		const text = cell?._text;
		if (!text) return { line, offset: 0 };
		const textRect = text.getBoundingClientRect();
		const length = lineText(side, line).length;
		if (y < top || y < textRect.top || x <= textRect.left + 8) return { line, offset: 0 };
		if (y >= bottom || y >= textRect.bottom || x >= textRect.right - 8) return { line, offset: length };
		return { line, offset: offsetAt(x, y, text) };
	}

	function caretRect(side, point) {
		const cell = ed.cell(side, point.line);
		if (!cell) return null;
		const text = cell._text;
		const box = text.getBoundingClientRect();
		const node = text.firstChild;
		if (node.length) {
			const range = document.createRange();
			range.setStart(node, point.offset);
			range.collapse(true);
			const rect = range.getBoundingClientRect();
			if (rect.height) return rect;
		}
		return { left: box.left + 8, top: box.top + 2, height: LINE_PX };
	}

	function verticalPoint(side, point, dir) {
		let cell = ed.cell(side, point.line);
		if (!cell) { ed.render(); cell = ed.cell(side, point.line); }
		const rect = caretRect(side, point);
		if (!cell || !rect) return point;
		if (preferredX === null) preferredX = rect.left;
		const y = rect.top + rect.height / 2 + dir * LINE_PX;
		const box = cell._text.getBoundingClientRect();
		if (y >= box.top + 2 && y < box.bottom - 2) return { line: point.line, offset: offsetAt(preferredX, y, cell._text) };
		const line = point.line + dir;
		if (line < 0) return { line: point.line, offset: 0 };
		if (line >= rowCount()) return { line: point.line, offset: lineText(side, point.line).length };
		ed.ensureVisible(line);
		ed.render();
		cell = ed.cell(side, line);
		if (!cell) return { line, offset: 0 };
		const next = cell._text.getBoundingClientRect();
		const targetY = dir > 0 ? next.top + 2 + LINE_PX / 2 : next.bottom - 2 - LINE_PX / 2;
		return { line, offset: offsetAt(preferredX, targetY, cell._text) };
	}

	function horizontalPoint(side, point, dir, word) {
		const text = lineText(side, point.line);
		let offset = point.offset;
		if (dir < 0 && offset > 0) {
			offset--;
			if (offset > 0 && /[\uDC00-\uDFFF]/.test(text[offset]) && /[\uD800-\uDBFF]/.test(text[offset - 1])) offset--;
			if (word) {
				while (offset > 0 && !/[\p{L}\p{N}_]/u.test(text[offset - 1])) offset--;
				while (offset > 0 && /[\p{L}\p{N}_]/u.test(text[offset - 1])) offset--;
			}
			return { line: point.line, offset };
		}
		if (dir > 0 && offset < text.length) {
			offset++;
			if (offset < text.length && /[\uD800-\uDBFF]/.test(text[offset - 1]) && /[\uDC00-\uDFFF]/.test(text[offset])) offset++;
			if (word) {
				while (offset < text.length && !/[\p{L}\p{N}_]/u.test(text[offset])) offset++;
				while (offset < text.length && /[\p{L}\p{N}_]/u.test(text[offset])) offset++;
			}
			return { line: point.line, offset };
		}
		const line = point.line + dir;
		if (line < 0 || line >= rowCount()) return point;
		return { line, offset: dir < 0 ? lineText(side, line).length : 0 };
	}

	function keyboardRange(ta) {
		if (ed.selection) return ed.selection;
		const cell = cellAt(ta);
		const side = cell?.dataset.side || state().activeSide;
		const line = cell ? Number(cell.dataset.idx) : state().activeLine;
		const start = cell ? ta.selectionStart : state().caret[side];
		const end = cell ? ta.selectionEnd : start;
		const backward = cell && ta.selectionDirection === 'backward';
		return { side, anchor: { line, offset: backward ? end : start }, focus: { line, offset: backward ? start : end } };
	}

	function collapseAt(side, point) {
		ed.clearSelection({ render: false });
		ed.focusCell(point.line, side, point.offset);
	}

	ed.selectionKeydown = (event) => {
		const ta = event.target instanceof HTMLTextAreaElement ? event.target : null;
		if (event.target !== ed.scrollEl && !cellAt(ta)) return false;
		const range = keyboardRange(ta);
		const ctrl = event.ctrlKey || event.metaKey;
		const key = event.key;
		if (ctrl && !event.altKey && key.toLowerCase() === 'a') {
			event.preventDefault();
			const last = state()[range.side].lines.length - 1;
			ed.selectRange(range.side, { line: 0, offset: 0 }, { line: last, offset: lineText(range.side, last).length });
			return true;
		}
		if (key === 'Escape' && ed.selection && !collapsed(ed.selection)) {
			event.preventDefault(); collapseAt(range.side, range.focus); return true;
		}
		if (key === 'Tab' && ed.selection && !collapsed(ed.selection)) {
			event.preventDefault();
			const side = range.side === 'left' ? 'right' : 'left';
			ed.clearSelection({ render: false });
			ed.focusCell(range.focus.line, side, Math.min(range.focus.offset, lineText(side, range.focus.line).length));
			return true;
		}
		if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(key)) {
			if (event.altKey) return false;
			if (event.shiftKey) {
				event.preventDefault();
				const vertical = key === 'ArrowUp' || key === 'ArrowDown';
				const dir = key === 'ArrowUp' || key === 'ArrowLeft' ? -1 : 1;
				if (!vertical) preferredX = null;
				const focus = vertical ? (ctrl ? horizontalPoint(range.side, range.focus, dir, false) : verticalPoint(range.side, range.focus, dir)) : horizontalPoint(range.side, range.focus, dir, ctrl);
				ed.selectRange(range.side, range.anchor, focus);
				return true;
			}
			preferredX = null;
			if (ed.selection && !collapsed(ed.selection)) {
				event.preventDefault();
				const ordered = core.orderedSelection(range.anchor, range.focus);
				collapseAt(range.side, key === 'ArrowLeft' || key === 'ArrowUp' ? ordered.start : ordered.end);
				return true;
			}
			return false;
		}
		if (key === 'Home' || key === 'End') {
			if (event.altKey) return false;
			preferredX = null;
			const start = key === 'Home';
			const line = ctrl ? (start ? 0 : state()[range.side].lines.length - 1) : range.focus.line;
			const point = { line, offset: start ? 0 : lineText(range.side, line).length };
			if (event.shiftKey) { event.preventDefault(); ed.selectRange(range.side, range.anchor, point); return true; }
			if (ed.selection && !collapsed(ed.selection)) { event.preventDefault(); collapseAt(range.side, point); return true; }
			return false;
		}
		if (!ed.selection || collapsed(ed.selection)) return false;
		if (key === 'Backspace' || key === 'Delete') {
			if (ctrl || event.metaKey || event.altKey) return false;
			event.preventDefault(); ed.replaceSelection(''); return true;
		}
		if (key === 'Enter' && !ctrl && !event.altKey) {
			event.preventDefault(); ed.replaceSelection('\n'); return true;
		}
		if (key === 'Process' || key === 'Unidentified' || event.keyCode === 229) {
			ed.replaceSelection(''); return true;
		}
		if (!ctrl && !event.altKey && key.length === 1 && !event.isComposing) {
			event.preventDefault(); ed.replaceSelection(key); return true;
		}
		return false;
	};

	function updatePointer() {
		if (!pointer) return;
		const point = pointAtClient(pointer.x, pointer.y, pointer.side);
		const range = ed.selection;
		if (range && range.focus.line === point.line && range.focus.offset === point.offset) return;
		ed.selectRange(pointer.side, pointer.anchor, point, { focus: false, notify: false });
	}

	function autoScroll() {
		scrollFrame = 0;
		if (!pointer) return;
		const rect = ed.scrollEl.getBoundingClientRect();
		const edge = 18;
		let delta = 0;
		if (pointer.y < rect.top + edge) delta = -Math.min(30, Math.ceil((rect.top + edge - pointer.y) / 2));
		if (pointer.y > rect.bottom - edge) delta = Math.min(30, Math.ceil((pointer.y - rect.bottom + edge) / 2));
		if (!delta) return;
		const before = ed.scrollEl.scrollTop;
		ed.scrollEl.scrollTop += delta;
		if (ed.scrollEl.scrollTop === before) return;
		ed.render(); updatePointer();
		scrollFrame = requestAnimationFrame(autoScroll);
	}

	function scheduleScroll() {
		if (!pointer || scrollFrame) return;
		const rect = ed.scrollEl.getBoundingClientRect();
		if (pointer.y < rect.top + 18 || pointer.y > rect.bottom - 18) scrollFrame = requestAnimationFrame(autoScroll);
	}

	function endPointer(event) {
		if (!pointer) return;
		if (event) {
			pointer.x = event.clientX; pointer.y = event.clientY;
			if (Math.abs(pointer.x - pointer.startX) + Math.abs(pointer.y - pointer.startY) > 3) pointer.moved = true;
			if (pointer.moved) updatePointer();
		}
		const current = pointer;
		pointer = null;
		if (scrollFrame) cancelAnimationFrame(scrollFrame);
		scrollFrame = 0;
		const range = ed.selection;
		if (!range) return;
		if (current.detail >= 3 && !current.moved) {
			const line = current.anchor.line;
			ed.selectRange(current.side, { line, offset: 0 }, { line, offset: lineText(current.side, line).length });
			return;
		}
		if (collapsed(range)) collapseAt(range.side, range.focus);
		else { focusScroll(); ed.onActiveChange?.(); }
	}

	function pointerDown(event) {
		const cell = cellAt(event.target);
		if (event.button !== 0 || !cell || ed.isPreviewCell(cell)) return;
		event.preventDefault();
		ed.endPreview();
		const side = cell.dataset.side;
		const point = pointAtClient(event.clientX, event.clientY, side);
		const previous = ed.selection;
		const active = state();
		const anchor = event.shiftKey && previous?.side === side ? previous.anchor
			: event.shiftKey && active.activeSide === side ? { line: active.activeLine, offset: active.caret[side] } : point;
		preferredX = null;
		pointer = { side, anchor, x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY, moved: false, detail: event.detail };
		focusScroll();
		ed.selectRange(side, anchor, point, { focus: false, notify: false });
	}

	function pointerMove(event) {
		if (!pointer) return;
		pointer.x = event.clientX; pointer.y = event.clientY;
		if (Math.abs(pointer.x - pointer.startX) + Math.abs(pointer.y - pointer.startY) > 3) pointer.moved = true;
		if (pointer.moved) updatePointer();
		scheduleScroll();
	}

	function doubleClick(event) {
		const cell = cellAt(event.target);
		if (!cell || ed.isPreviewCell(cell)) return;
		event.preventDefault();
		const side = cell.dataset.side;
		const point = pointAtClient(event.clientX, event.clientY, side);
		const text = lineText(side, point.line);
		for (const match of text.matchAll(/[\p{L}\p{N}_]+/gu)) {
			if (point.offset < match.index || point.offset > match.index + match[0].length) continue;
			ed.selectRange(side, { line: point.line, offset: match.index }, { line: point.line, offset: match.index + match[0].length });
			return;
		}
	}

	function clipboardRange(event) {
		if (!ed.selection || collapsed(ed.selection)) return null;
		const target = event.target;
		if (target !== document && target !== document.body && target !== ed.scrollEl && !ed.innerEl.contains(target)) return null;
		return ed.selection;
	}

	ed.initSelection = () => {
		ed.innerEl.addEventListener('mousedown', pointerDown);
		ed.innerEl.addEventListener('dblclick', doubleClick);
		document.addEventListener('mousedown', (event) => {
			if (ed.scrollEl.contains(event.target) || !ed.selection) return;
			ed.clearSelection();
			ed.clampActiveToView();
		});
		document.addEventListener('mousemove', pointerMove);
		document.addEventListener('mouseup', endPointer);
		window.addEventListener('blur', () => endPointer());
		document.addEventListener('copy', (event) => {
			if (!clipboardRange(event) || !event.clipboardData) return;
			event.clipboardData.setData('text/plain', ed.selectedText());
			event.preventDefault();
		});
		document.addEventListener('cut', (event) => {
			if (!clipboardRange(event) || !event.clipboardData) return;
			event.clipboardData.setData('text/plain', ed.selectedText());
			event.preventDefault();
			ed.replaceSelection('');
		});
		document.addEventListener('paste', (event) => {
			if (!clipboardRange(event) || !event.clipboardData) return;
			const text = event.clipboardData.getData('text/plain');
			if (!text) return;
			event.preventDefault();
			ed.replaceSelection(text);
		});
		document.addEventListener('selectionchange', () => {
			if (pointer || syncing) return;
			const selection = nativeSelection();
			if (!selection || !selection.rangeCount || selection.isCollapsed) return;
			const previewCell = nodeCell(selection.anchorNode);
			if (previewCell && ed.isPreviewCell(previewCell)) return;
			const a = nodePoint(selection.anchorNode, selection.anchorOffset);
			const f = nodePoint(selection.focusNode, selection.focusOffset);
			const side = nodeCell(selection.anchorNode)?.dataset.side;
			if (!a || !f || side !== nodeCell(selection.focusNode)?.dataset.side) return;
			const current = ed.selection;
			if (current?.side === side && !core.comparePoints(current.anchor, a) && !core.comparePoints(current.focus, f)) return;
			ed.selectRange(side, a, f, { focus: false, notify: false });
		});
	};
})();
