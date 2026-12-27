// owns: in-panel search — the Ctrl+F bar, last-interacted-panel matching, next/prev jumps
// edit for: search bar wiring, which panel a search targets, match navigation and highlight state
(() => {
	const $ = (id) => document.getElementById(id);
	let isOpen = false;
	let side = 'left';
	let anchor = { line: 0, start: 0 };
	let matches = [];
	let byLine = new Map();
	let index = -1;

	const search = (TS.search = {
		current: null,
		matchesAt(matchSide, line) {
			if (!isOpen || matchSide !== side) return [];
			return (byLine.get(line) || []).map((m) => ({ start: m.start, end: m.end, current: matches[index] === m }));
		},
		init,
		open: openSearch,
		close: closeSearch,
		step,
	});

	function query() {
		return $('searchInput').value;
	}

	// The searched panel is the one last interacted with: a focused cell wins, otherwise
	// the editor's active side (which mouse selection and Tab keep current) is that panel.
	function activePanelSide() {
		const ta = document.activeElement;
		const cell = ta instanceof HTMLTextAreaElement ? ta.closest('.cell') : null;
		return cell?.dataset.side || TS.state.activeSide;
	}

	function caretPoint() {
		return { line: TS.state.activeLine, start: TS.state.caret[side] || 0 };
	}

	function panelSelection(panel) {
		const range = TS.editor.selectionRange?.();
		if (range?.side === panel) {
			const text = TS.editor.selectedText?.() || '';
			const { start, end } = TS.core.orderedSelection(range.anchor, range.focus);
			if (text && start.line === end.line) return { text, line: start.line, start: start.offset };
		}
		const ta = document.activeElement;
		if (ta instanceof HTMLTextAreaElement && ta.selectionStart < ta.selectionEnd) {
			const cell = ta.closest('.cell');
			if (cell?.dataset.side === panel) return { text: ta.value.slice(ta.selectionStart, ta.selectionEnd), line: Number(cell.dataset.idx), start: ta.selectionStart };
		}
		return null;
	}

	function refreshMatches() {
		matches = TS.core.textMatches(TS.state[side].lines, query());
		byLine = new Map();
		for (const m of matches) {
			if (!byLine.has(m.line)) byLine.set(m.line, []);
			byLine.get(m.line).push(m);
		}
	}

	function updateBar() {
		$('searchSide').textContent = side === 'left' ? 'Left panel' : 'Right panel';
		$('searchCount').textContent = !query() ? '' : !matches.length ? '0/0' : `${index >= 0 ? index + 1 : '–'}/${matches.length}`;
		$('searchCount').classList.toggle('noMatch', Boolean(query() && !matches.length));
		$('btnSearchPrev').disabled = !matches.length;
		$('btnSearchNext').disabled = !matches.length;
	}

	function setCurrentNull() {
		index = -1;
		search.current = null;
	}

	function comparePos(m, point) {
		return m.line - point.line || m.start - point.start;
	}

	function firstFrom(point, dir) {
		if (dir > 0) {
			const at = matches.findIndex((m) => comparePos(m, point) >= 0);
			return at >= 0 ? at : 0;
		}
		let at = -1;
		for (let i = 0; i < matches.length; i++) {
			if (comparePos(matches[i], point) >= 0) break;
			at = i;
		}
		return at >= 0 ? at : matches.length - 1;
	}

	function showCurrent() {
		const m = matches[index];
		search.current = { ...m, side, index: index + 1, total: matches.length };
		TS.editor.setActive(m.line, side, { caret: m.start, scroll: true });
		const ta = TS.editor.cell(side, m.line)?.querySelector('textarea');
		try { ta?.setSelectionRange(m.start, m.end); } catch { /* row virtualized away: the highlight box still marks it */ }
		updateBar();
	}

	// dir 0 lands on the first match at/after the anchor (keeping the current match when it
	// still matches); +1/-1 move from the current match, wrapping at both ends.
	function step(dir) {
		if (!isOpen) return;
		const panel = activePanelSide();
		if (panel !== side) {
			side = panel;
			anchor = caretPoint();
			setCurrentNull();
		}
		const was = search.current ? { line: search.current.line, start: search.current.start } : null;
		refreshMatches();
		if (!matches.length) {
			setCurrentNull();
			updateBar();
			TS.editor.render();
			return;
		}
		const at = was ? matches.findIndex((m) => m.line === was.line && m.start === was.start) : -1;
		if (dir === 0) index = at >= 0 ? at : firstFrom(anchor, 1);
		else if (at >= 0) index = (at + dir + matches.length) % matches.length;
		else index = firstFrom(was || anchor, dir);
		showCurrent();
	}

	function openSearch() {
		const wasOpen = isOpen;
		isOpen = true;
		$('searchBar').hidden = false;
		side = activePanelSide();
		if (!wasOpen) {
			const sel = panelSelection(side);
			anchor = sel ? { line: sel.line, start: sel.start } : caretPoint();
			setCurrentNull();
			if (sel?.text && sel.text.length <= 200 && !sel.text.includes('\n')) $('searchInput').value = sel.text;
		}
		$('searchInput').focus();
		$('searchInput').select();
		if (!wasOpen) step(0);
		else updateBar();
	}

	function closeSearch() {
		if (!isOpen) return;
		isOpen = false;
		const m = search.current;
		const inBar = $('searchBar').contains(document.activeElement);
		$('searchBar').hidden = true;
		matches = [];
		byLine = new Map();
		setCurrentNull();
		if (!inBar) {
			TS.editor.render();
			return;
		}
		if (m) {
			TS.editor.setActive(m.line, m.side, { caret: m.start, focus: true, scroll: true });
			const ta = TS.editor.cell(m.side, m.line)?.querySelector('textarea');
			try { ta?.setSelectionRange(m.start, m.end); } catch { /* caret placement is best-effort */ }
			return;
		}
		TS.editor.focusCell(TS.state.activeLine, TS.state.activeSide, TS.state.caret[TS.state.activeSide]);
	}

	function init() {
		side = TS.state.activeSide;
		$('btnSearch').addEventListener('click', openSearch);
		$('btnSearchNext').addEventListener('click', () => { step(1); $('searchInput').focus(); });
		$('btnSearchPrev').addEventListener('click', () => { step(-1); $('searchInput').focus(); });
		$('btnSearchClose').addEventListener('click', closeSearch);
		$('searchInput').addEventListener('input', () => step(0));
		$('searchInput').addEventListener('keydown', (event) => {
			if (event.key === 'Enter') {
				event.preventDefault();
				step(event.shiftKey ? -1 : 1);
			}
		});
		document.addEventListener('keydown', (event) => {
			if (event.key === 'Escape' && isOpen) {
				event.preventDefault();
				closeSearch();
				return;
			}
			if (event.key === 'F3' && isOpen) {
				event.preventDefault();
				step(event.shiftKey ? -1 : 1);
				return;
			}
			if ((event.ctrlKey || event.metaKey) && !event.altKey && (event.code === 'KeyF' || event.key?.toLowerCase() === 'f')) {
				event.preventDefault();
				openSearch();
			}
		});
		// Interacting with a panel cell while the bar is open makes that panel the search
		// target and the click point the next search anchor; the jump itself waits for Next.
		document.addEventListener('focusin', (event) => {
			if (!isOpen) return;
			const cell = event.target instanceof Element ? event.target.closest('.cell') : null;
			if (!cell) return;
			side = cell.dataset.side;
			anchor = caretPoint();
			setCurrentNull();
			refreshMatches();
			updateBar();
			TS.editor.render();
		});
	}
})();
