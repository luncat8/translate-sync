// owns: boot/wiring, file bars, clipboard actions, LLM GUI, GUI test fixture
// edit for: toolbar buttons, status line, open/save flow, LLM controls, test checks
const $ = (id) => document.getElementById(id);
const state = TS.state;
const core = TS.core;
const raf2 = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

function setStatus(text) {
	$('status').textContent = text;
}

function sideText(side, index) {
	return state[side].lines[index] ?? '';
}

function selectionPoint() {
	const ta = document.activeElement;
	const cell = ta instanceof HTMLTextAreaElement ? ta.closest('.cell') : null;
	if (cell) return { side: ta.dataset.side, line: Number(cell.dataset.idx), offset: ta.selectionStart ?? 0 };
	return { side: state.activeSide, line: state.activeLine, offset: state.caret[state.activeSide] };
}

function sentenceInfo() {
	const point = selectionPoint();
	const line = sideText(point.side, point.line);
	const spans = core.sentenceSpans(line);
	const span = core.spanAtOffset(line, point.offset);
	return { side: point.side, line: point.line, spans, span, ordinal: span ? span.index : -1 };
}

let walkNote = '';

function updateStatus(extra) {
	const info = sentenceInfo();
	const seg = info.span ? `sentence ${info.ordinal + 1}/${info.spans.length} "${info.span.text}"` : 'no sentence';
	const copied = state.lastCopy
		? `copied ${state.lastCopy.kind} @ line ${state.lastCopy.line + 1}${state.lastCopy.kind === 'sentence' ? ` #${state.lastCopy.seg + 1}` : ''}`
		: 'nothing copied yet';
	const dirty = ['left', 'right'].filter((side) => state[side].dirty).join(', ');
	setStatus(extra || `Line ${info.line + 1} · ${info.side} · ${seg} · ${copied}${dirty ? ` · unsaved: ${dirty}` : ''}${walkNote ? ` · ${walkNote}` : ''}`);
	updateSaveButtons();
}

function updateSaveButtons() {
	$('saveL').textContent = `Save${state.left.dirty ? ' ●' : ''}`;
	$('saveR').textContent = `Save${state.right.dirty ? ' ●' : ''}`;
	$('saveL').disabled = !$('pathL').value.trim();
	$('saveR').disabled = !$('pathR').value.trim();
}

// Last text this app copied: paste-back falls back to it when the system
// clipboard read is blocked, so Ctrl+1 then Ctrl+3 works regardless.
let lastWrittenClip = '';

async function writeClipboard(text) {
	lastWrittenClip = text;
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {
		const ta = document.createElement('textarea');
		ta.value = text;
		ta.style.position = 'fixed';
		ta.style.opacity = '0';
		document.body.append(ta);
		ta.select();
		let ok = false;
		try { ok = document.execCommand('copy'); } catch { ok = false; }
		ta.remove();
		return ok;
	}
}

function copyOnly(kind) {
	const line = selectionPoint().line;
	if (kind === 'line') {
		state.lastCopy = { kind, line, seg: null };
	} else {
		const info = sentenceInfo();
		if (!info.span) {
			setStatus('No sentence on the active line to copy.');
			return null;
		}
		state.lastCopy = { kind, line, seg: info.ordinal };
	}
	TS.store.save();
	const at = (side) => {
		if (kind === 'line') return sideText(side, line);
		const spans = core.sentenceSpans(sideText(side, line));
		return state.lastCopy.seg < spans.length ? spans[state.lastCopy.seg].text : '';
	};
	return core.formatClipboard(at('left'), at('right'));
}

async function doCopy(kind) {
	const text = copyOnly(kind);
	if (text === null) return;
	const ok = await writeClipboard(text);
	updateStatus(ok ? `Copied ${kind} at line ${state.lastCopy.line + 1} to clipboard.` : `Clipboard write failed — copy manually: ${text}`);
}

function applyPasteText(text) {
	if (!state.lastCopy) {
		setStatus('Nothing to paste into: press Ctrl+1 or Ctrl+2 to copy first.');
		return false;
	}
	const parsed = core.parseClipboard(text);
	if (!parsed) {
		setStatus('Clipboard is not in "## left data: / ## right data:" format — nothing changed.');
		return false;
	}
	const sl = core.pasteSplice(state.left.lines, state.lastCopy, parsed.left);
	const sr = core.pasteSplice(state.right.lines, state.lastCopy, parsed.right);
	TS.editor.spliceLines('left', sl.index, sl.deleteCount, sl.parts);
	TS.editor.spliceLines('right', sr.index, sr.deleteCount, sr.parts);
	state.left.dirty = true;
	state.right.dirty = true;
	TS.editor.setActive(state.lastCopy.line, state.activeSide, { caret: state.caret[state.activeSide], scroll: true });
	TS.store.saveSoon();
	updateStatus(`Pasted ${state.lastCopy.kind} back at line ${state.lastCopy.line + 1}.`);
	return true;
}

async function doPaste() {
	if (!state.lastCopy) {
		setStatus('Nothing to paste into: press Ctrl+1 or Ctrl+2 to copy first.');
		return;
	}
	let text = null;
	try {
		text = await navigator.clipboard.readText();
	} catch {
		if (lastWrittenClip && applyPasteText(lastWrittenClip))
			setStatus(`Pasted ${state.lastCopy.kind} back at line ${state.lastCopy.line + 1} (system clipboard read blocked; used the last text copied here).`);
		else {
			$('pasteText').value = '';
			$('pasteDlg').showModal();
			setStatus('Clipboard read was blocked by the browser — paste into the dialog instead.');
		}
		return;
	}
	if (!text && lastWrittenClip) text = lastWrittenClip;
	if (!text) {
		setStatus('Clipboard is empty.');
		return;
	}
	applyPasteText(text);
}

function dirOf(path) {
	const at = path.lastIndexOf('/');
	return at < 0 ? '' : path.slice(0, at);
}

function joinPath(dir, name) {
	return dir ? `${dir}/${name}` : name;
}

function parentOf(dir) {
	if (!dir) return '';
	const at = dir.lastIndexOf('/');
	return at < 0 ? '' : dir.slice(0, at);
}

const fileDir = { left: '', right: '' };

async function refreshFileList(side) {
	const select = $(side === 'left' ? 'filesL' : 'filesR');
	try {
		const data = await TS.api.list(fileDir[side]);
		select.replaceChildren();
		// a placeholder must absorb the browser's auto-selected first option,
		// else picking the first real entry (dir:.. inside a folder) fires no change event
		const here = document.createElement('option');
		here.value = '';
		here.hidden = true;
		select.append(here);
		if (fileDir[side]) {
			const up = document.createElement('option');
			up.value = 'dir:..';
			up.textContent = '↑ ..';
			select.append(up);
		}
		for (const entry of data.entries) {
			const option = document.createElement('option');
			option.value = `${entry.dir ? 'dir' : 'file'}:${entry.name}`;
			option.textContent = entry.dir ? `▸ ${entry.name}/` : entry.name;
			select.append(option);
		}
	} catch (error) {
		setStatus(`Cannot list files: ${error.message} — is the server running?`);
	}
}

async function openSide(side) {
	const input = $(side === 'left' ? 'pathL' : 'pathR');
	const path = input.value.trim();
	if (!path) {
		setStatus('Type a file path first, or pick one from the file list.');
		return false;
	}
	try {
		const data = await TS.api.read(path);
		await TS.links.detach();
		state[side].path = data.path;
		state[side].dirty = false;
		input.value = data.path;
		fileDir[side] = dirOf(data.path);
		TS.editor.setLines(side, core.splitText(data.text), { record: false });
		await TS.links.attach();
		const saved = TS.store.positionFor(data.path);
		if (saved) TS.editor.setActive(saved.line, side, { caret: saved.offset, scroll: true });
		else TS.editor.setActive(state.activeLine, side, { scroll: true });
		await refreshFileList(side);
		TS.store.save();
		updateStatus(`Opened ${data.path} (${state[side].lines.length} lines).`);
		return true;
	} catch (error) {
		setStatus(`Cannot open ${path}: ${error.message}`);
		return false;
	}
}

async function saveSide(side) {
	const input = $(side === 'left' ? 'pathL' : 'pathR');
	const path = input.value.trim();
	if (!path) {
		setStatus('Type a file path to save into.');
		return;
	}
	try {
		const data = await TS.api.write(path, core.joinText(state[side].lines));
		await TS.links.detach();
		state[side].path = data.path || path;
		await TS.links.attach();
		state[side].dirty = false;
		fileDir[side] = dirOf(state[side].path);
		await refreshFileList(side);
		TS.store.save();
		void TS.history?.saved(side);
		updateStatus(`Saved ${state[side].path} (${data.size} bytes).`);
	} catch (error) {
		setStatus(`Cannot save ${path}: ${error.message}`);
	}
}

function bindFileBar(side) {
	const suffix = side === 'left' ? 'L' : 'R';
	$(`open${suffix}`).addEventListener('click', () => openSide(side));
	$(`save${suffix}`).addEventListener('click', () => saveSide(side));
	$(`path${suffix}`).addEventListener('input', updateSaveButtons);
	$(`path${suffix}`).addEventListener('keydown', (event) => {
		if (event.key === 'Enter') openSide(side);
	});
	$(`files${suffix}`).addEventListener('change', async (event) => {
		const value = event.target.value;
		event.target.value = '';
		if (!value) return;
		const [kind, name] = [value.slice(0, value.indexOf(':')), value.slice(value.indexOf(':') + 1)];
		if (kind === 'dir') {
			fileDir[side] = name === '..' ? parentOf(fileDir[side]) : joinPath(fileDir[side], name);
			await refreshFileList(side);
			return;
		}
		$(`path${suffix}`).value = joinPath(fileDir[side], name);
		await openSide(side);
	});
}

function makeFixtureLines(word) {
	const lines = [];
	for (let i = 1; i <= 600; i++) {
		const long = i % 50 === 0;
		lines.push(long
			? `${i}. ${(`long ${word} sentence with several words to wrap. `).repeat(10)}end${i}`
			: `${i}.alpha ${word} beta.gamma ${word} delta`);
	}
	return lines;
}

function fillTestText(force) {
	if (!force && (state.left.dirty || state.right.dirty) && !confirm('Replace both buffers with GUI test text? Unsaved edits will be lost.'))
		return false;
	TS.editor.setLines('left', makeFixtureLines('left'), { record: false });
	TS.editor.setLines('right', makeFixtureLines('right'), { record: false });
	void TS.links.detach();
	state.left.path = '';
	state.right.path = '';
	state.left.dirty = false;
	state.right.dirty = false;
	$('pathL').value = '';
	$('pathR').value = '';
	TS.editor.setActive(350, 'left', { caret: 3 });
	TS.editor.scrollToLine(350);
	return true;
}

function assert(cond, message) {
	if (!cond) throw new Error(message);
}

async function runGuiChecks() {
	const results = [];
	const check = async (name, fn) => {
		try {
			await fn();
			results.push(`PASS ${name}`);
		} catch (error) {
			results.push(`FAIL ${name}: ${error.message}`);
		}
	};
	fillTestText(true);
	await raf2();
	await check('selected line Y and numbers align on both sides', async () => {
		TS.editor.setActive(350, 'left', { caret: 3 });
		TS.editor.scrollToLine(350);
		await raf2();
		const row = TS.editor.rowEl(350);
		assert(row, 'row 350 is not rendered');
		assert(row.classList.contains('selected'), 'row 350 is not selected');
		assert(row._gL.textContent === '351' && row._gR.textContent === '351', `gutters are "${row._gL.textContent}"/"${row._gR.textContent}"`);
		assert(row._taL.offsetTop === row._taR.offsetTop, 'cell Y differs between sides');
	});
	await check('sentence round-trip matches the draft example', async () => {
		TS.editor.setLineText('left', 350, '1.222');
		TS.editor.setLineText('right', 350, 'b.c.d');
		TS.editor.setActive(350, 'left', { caret: 3 });
		const copied = copyOnly('sentence');
		assert(copied === core.formatClipboard('222', 'c.'), `copied ${JSON.stringify(copied)}`);
		assert(applyPasteText(core.formatClipboard('', 'c2')), 'paste was rejected');
		assert(sideText('left', 350) === '1.', `left is "${sideText('left', 350)}"`);
		assert(sideText('right', 350) === 'b.c2d', `right is "${sideText('right', 350)}"`);
	});
	await check('caret sentence is highlighted in both panes', async () => {
		TS.editor.setLineText('left', 350, '1.222');
		TS.editor.setLineText('right', 350, 'b.c.d');
		TS.editor.setActive(350, 'left', { caret: 3 });
		TS.editor.render();
		const row = TS.editor.rowEl(350);
		assert(row, 'row 350 is not rendered');
		assert(row._cL._sentKey && row._cR._sentKey, 'sentence highlight missing on a side');
		assert(row._cL._hiBoxes.some((b) => b.style.display !== 'none'), 'left highlight box hidden');
		assert(row._cR._hiBoxes.some((b) => b.style.display !== 'none'), 'right highlight box hidden');
	});
	await check('line-number press: hold peeks diff, click pins, Shift+click shows previous plain', async () => {
		TS.editor.setLineText('left', 350, 'the new fox');
		TS.editor.setHistory('left', {
			changed: new Set([350]), added: new Set(), removed: new Map(),
			pairs: new Map([[350, 'the old fox']]), coarse: false, changeRows: [350],
		});
		TS.editor.setActive(350, 'left', { caret: 0 });
		TS.editor.render();
		const row = TS.editor.rowEl(350);
		const gno = row._gL;
		const press = (shift) => {
			gno.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 9, shiftKey: shift }));
			gno.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 9, shiftKey: shift }));
			gno.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: shift }));
		};
		gno.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 9 }));
		assert(row._cL.querySelector('.diffDel')?.textContent === 'old', 'hold does not strike the removed word');
		assert(row._cL.querySelector('.diffAdd')?.textContent === 'new', 'hold does not mark the added word');
		assert(row._taL.value === 'the new fox', 'hold changed the buffer');
		assert(TS.editor.preview && !TS.editor.preview.pinned && TS.editor.preview.mode === 'diff', 'hold is not an unpinned diff peek');
		gno.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 9 }));
		gno.dispatchEvent(new MouseEvent('click', { bubbles: true }));
		assert(TS.editor.preview?.pinned && TS.editor.preview.mode === 'diff', 'quick click did not pin the diff');
		press(true);
		assert(TS.editor.preview?.pinned && TS.editor.preview.mode === 'base', 'Shift+press did not switch to the previous version');
		assert(!row._cL.querySelector('.diffDel, .diffAdd'), 'previous version plain still carries diff marks');
		assert(row._cL._text.textContent.startsWith('the old fox'), 'previous version plain shows the wrong line');
		press(false);
		assert(TS.editor.preview?.mode === 'diff', 'plain press did not switch back to the diff');
		press(false);
		assert(TS.editor.preview === null, 'second plain click did not close the preview');
		press(false);
		assert(TS.editor.preview?.pinned, 'click did not pin the diff again');
		assert(TS.editor.isPreviewCell(row._cL) && !TS.editor.isPreviewCell(row._cR), 'pinned preview does not own its cell');
		row._cL._text.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
		assert(TS.editor.preview?.pinned && TS.editor.preview.line === 350, 'press on the pinned preview cell reverted it to the current version');
		row._cL._text.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, button: 0 }));
		assert(TS.editor.preview?.pinned && !TS.editor.selection, 'double-click on the pinned preview hijacked the selection');
		gno.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 9 }));
		TS.editor.gutterPress.at -= 1000;
		gno.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 9 }));
		assert(TS.editor.preview === null, 'long press did not return to the current line');
		assert(row._taL.value === 'the new fox', 'preview changed the buffer');
		TS.editor.setHistory('left', null);
	});
	await check('line copy/paste replaces both lines', async () => {
		TS.editor.setLineText('left', 350, 'hello left');
		TS.editor.setLineText('right', 350, 'hello right');
		TS.editor.setActive(350, 'left', { caret: 3 });
		assert(copyOnly('line') === core.formatClipboard('hello left', 'hello right'), 'line clipboard mismatch');
		assert(applyPasteText(core.formatClipboard('changed left', 'changed right')), 'paste was rejected');
		assert(sideText('left', 350) === 'changed left' && sideText('right', 350) === 'changed right', 'lines not replaced');
	});
	await check('center replace and shift-insert', async () => {
		TS.editor.setLineText('left', 350, 'from left');
		TS.editor.setLineText('right', 350, 'old right');
		TS.editor.setActive(350, 'left', { caret: 3 });
		TS.editor.copyLineAcross('left', false);
		assert(sideText('right', 350) === 'from left', 'replace failed');
		TS.editor.setLineText('right', 350, 'insert me');
		const before = state.left.lines.length;
		TS.editor.copyLineAcross('right', true);
		assert(state.left.lines.length === before + 1, 'insert did not add a line');
		assert(sideText('left', 350) === 'insert me' && sideText('left', 351) === 'from left', 'insert did not shift content down');
		TS.editor.setLines('right', ['r0']);
		TS.editor.setActive(4, 'left', { caret: 0 });
		TS.editor.copyLineAcross('left', false);
		assert(state.right.lines.length === 5 && sideText('right', 2) === '' && sideText('right', 4) === sideText('left', 4), 'replace did not pad missing lines');
		TS.editor.setLines('right', ['r0']);
		TS.editor.setActive(3, 'left', { caret: 0 });
		TS.editor.copyLineAcross('left', true);
		assert(state.right.lines.length === 4 && sideText('right', 3) === sideText('left', 3), 'insert did not pad missing lines');
	});
	await check('Enter splits and Backspace merges a line', async () => {
		TS.editor.setLineText('left', 350, 'abcd');
		TS.editor.focusCell(350, 'left', 2);
		const row = TS.editor.rowEl(350);
		assert(row, 'row 350 is not rendered for editing');
		TS.editor.setLineText('right', 350, 'long paired line '.repeat(30));
		TS.editor.render();
		assert(row._taL.style.height === '22px', `short cell height is ${row._taL.style.height} next to a long paired line, expected one row (22px)`);
		row._taL.value = 'ab\ncd';
		row._taL.setSelectionRange(5, 5);
		row._taL.dispatchEvent(new Event('input', { bubbles: true }));
		assert(sideText('left', 350) === 'ab' && sideText('left', 351) === 'cd', `split gave "${sideText('left', 350)}"/"${sideText('left', 351)}"`);
		assert(row._taL.style.height === '22px', `previous line cell height is ${row._taL.style.height} after Enter, expected one row (22px)`);
		const rowNow = TS.editor.rowEl(351);
		assert(rowNow, 'row 351 is not rendered after split');
		assert(rowNow._taL.style.height === '22px', `new line cell height is ${rowNow._taL.style.height}, expected one row (22px)`);
		rowNow._taL.setSelectionRange(0, 0);
		rowNow._taL.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }));
		assert(sideText('left', 350) === 'abcd', `merge gave "${sideText('left', 350)}"`);
	});
	await check('multi-line selection stays in one pane and includes empty lines', async () => {
		TS.editor.setLineText('left', 350, 'alpha');
		TS.editor.setLineText('left', 351, 'middle');
		TS.editor.setLineText('left', 352, 'gamma');
		TS.editor.setLineText('right', 351, 'other pane');
		TS.editor.selectRange('left', { line: 350, offset: 2 }, { line: 352, offset: 3 });
		const selection = window.getSelection();
		assert(TS.editor.selectedText() === 'pha\nmiddle\ngam', `selected ${JSON.stringify(TS.editor.selectedText())}`);
		if (selection?.setBaseAndExtent) assert(selection.toString() === 'pha\nmiddle\ngam', `native selection is ${JSON.stringify(selection.toString())}`);
		TS.editor.setLineText('left', 351, '');
		TS.editor.selectRange('left', { line: 350, offset: 2 }, { line: 352, offset: 3 });
		assert(TS.editor.selectedText() === 'pha\n\ngam', `selected ${JSON.stringify(TS.editor.selectedText())}`);
		if (selection?.setBaseAndExtent) assert(selection.toString() === 'pha\n\ngam', `native selection is ${JSON.stringify(selection.toString())}`);
		TS.editor.clearSelection();
	});
	await check('multi-line selection replacement keeps surrounding text', async () => {
		TS.editor.setLineText('left', 350, 'alpha');
		TS.editor.setLineText('left', 351, 'middle');
		TS.editor.setLineText('left', 352, 'gamma');
		TS.editor.selectRange('left', { line: 352, offset: 3 }, { line: 350, offset: 2 });
		assert(TS.editor.replaceSelection('X\nY'), 'selection replacement was rejected');
		assert(sideText('left', 350) === 'alX' && sideText('left', 351) === 'Yma', `replacement gave "${sideText('left', 350)}"/"${sideText('left', 351)}"`);
		assert(document.activeElement === TS.editor.rowEl(351)?._taL, 'replacement did not restore the editing caret');
	});
	await check('virtualized selection pins endpoints and copies unmounted lines', async () => {
		const last = state.left.lines.length - 1;
		TS.editor.selectRange('left', { line: 0, offset: 0 }, { line: last, offset: sideText('left', last).length });
		assert(TS.editor.rowEl(0) && TS.editor.rowEl(last), 'selection endpoints were not mounted');
		assert(TS.editor.selectedText() === core.joinText(state.left.lines), 'selection omitted unmounted lines');
		assert(TS.editor.rowsByIdx.size < state.left.lines.length, 'selection rendered the whole file');
		TS.editor.clearSelection();
	});
	await check('center arrows follow the hovered row', async () => {
		TS.editor.setLineText('left', 20, 'hover source');
		TS.editor.setLineText('right', 20, 'hover target');
		TS.editor.setActive(10, 'left', { caret: 0 });
		TS.editor.scrollToLine(20);
		await raf2();
		const row = TS.editor.rowEl(20);
		assert(row, 'row 20 is not rendered');
		const rect = row._taL.getBoundingClientRect();
		row._taL.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: rect.left + 4, clientY: rect.top + 4 }));
		assert(row.classList.contains('hovered'), 'the hovered row is not marked');
		assert(!TS.editor.rowEl(10)?.classList.contains('hovered'), 'a stale row kept the arrows');
		row.querySelector('.cbtn[data-copy-from="left"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
		assert(sideText('right', 20) === 'hover source', `the arrow copied row ${state.activeLine} instead of the hovered row`);
		assert(state.activeLine === 20, 'the copied row did not become the active line');
	});
	await check('wheel keeps scrolling by whole rows', async () => {
		const scrollEl = $('scroll');
		const discrete = state.settings.discrete;
		state.settings.discrete = true;
		try {
			TS.editor.scrollToLine(300);
			await raf2();
			const notch = () => TS.editor.panes.left.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, deltaMode: 0, bubbles: true, cancelable: true }));
			const start = scrollEl.scrollTop;
			notch();
			await raf2();
			const first = scrollEl.scrollTop;
			assert(first - start >= 18, `one notch moved only ${first - start}px`);
			notch();
			notch();
			await raf2();
			assert(scrollEl.scrollTop > first, `the wheel stopped ${first - start}px into the file`);
		} finally {
			state.settings.discrete = discrete;
		}
	});
	fillTestText(true);
	$('testResults').textContent = results.join('\n');
	$('testPanel').open = true;
	setStatus(`GUI checks finished: ${results.filter((r) => r.startsWith('PASS')).length}/${results.length} passed — details below the panes.`);
}

function reportRowUndo(index, forward) {
	const result = TS.editor.undoRow(index, forward);
	if (result.ok) {
		updateStatus(`${forward ? 'Redid' : 'Undid'} line ${index + 1} on the ${result.side}`);
		return;
	}
	updateStatus(`${forward ? 'Nothing to redo' : 'Nothing to undo'} on line ${index + 1}${result.reason === 'changed' ? ' — the row text changed' : ''}`);
}

function bindKeys() {
	document.addEventListener('keydown', (event) => {
		if (event.metaKey || (!event.ctrlKey && !event.altKey)) return;
		if (event.ctrlKey && event.altKey && event.code === 'KeyZ') {
			event.preventDefault();
			if (!event.repeat) reportRowUndo(state.activeLine, event.shiftKey);
			return;
		}
		const digit = /^Digit([123])$|^Numpad([123])$/.exec(event.code);
		if (!digit) return;
		event.preventDefault();
		if (event.repeat) return;
		const which = digit[1] || digit[2];
		if (which === '1') sendOrCopy('line');
		else if (which === '2') sendOrCopy('sentence');
		else if (!state.settings.sendToLLM) doPaste();
	});
}

let llmServers = [];
let llmScan = null;

function renderLlmLogs() {
	$('llmLog').textContent = TS.llm.logs.map(TS.llm.formatLogEntry).join('\n\n');
}

function highlightRow(line) {
	const row = TS.editor.rowEl(line);
	if (!row) return;
	row.classList.remove('changed');
	void row.offsetWidth;
	row.classList.add('changed');
	setTimeout(() => row.classList.remove('changed'), 2500);
}

function llmStatus(text) {
	if (!$('llmPanel').hidden) setStatus(text);
}

function llmEntry(baseUrl) {
	return llmServers.find((server) => server.baseUrl === baseUrl);
}

function renderLlmServerOptions(selected) {
	const select = $('llmServer');
	select.replaceChildren();
	for (const server of llmServers) {
		const option = document.createElement('option');
		option.value = server.baseUrl;
		const models = Array.isArray(server.models) ? server.models : [];
		const tag = server.available
			? models.length ? `${models.length} model${models.length > 1 ? 's' : ''}` : 'no loaded model'
			: 'offline';
		option.textContent = `${server.label} (${tag})`;
		select.append(option);
	}
	const custom = document.createElement('option');
	custom.value = 'custom';
	custom.textContent = 'Custom…';
	select.append(custom);
	select.value = selected || 'custom';
}

function syncCustomLlmControls(baseUrl) {
	const entry = llmEntry(baseUrl);
	const custom = baseUrl === 'custom' || entry?.id === 'custom';
	$('llmCustomWrap').hidden = !custom;
	$('btnLlmProbe').hidden = !custom;
	if (entry?.id === 'custom') $('llmCustomUrl').value = entry.baseUrl;
}

function populateLlmModels(baseUrl, preferred) {
	const select = $('llmModel');
	select.replaceChildren();
	const entry = llmEntry(baseUrl);
	const models = Array.isArray(entry?.models) ? entry.models : [];
	if (!models.length) {
		const option = document.createElement('option');
		option.value = preferred || '';
		option.textContent = preferred || (entry?.available ? '(no loaded model)' : '(offline)');
		select.append(option);
		return;
	}
	for (const id of models) {
		const option = document.createElement('option');
		option.value = id;
		option.textContent = id;
		select.append(option);
	}
	select.value = preferred && models.includes(preferred) ? preferred : models[0];
}

function applyDiscoveredLlmServers(servers) {
	llmServers = servers;
	const savedUrl = TS.llm.normalizeBaseUrl(state.settings.llmServer);
	const picked = TS.llm.pickInitialServer(llmServers, savedUrl);
	const savedEntry = llmEntry(savedUrl);
	const selected = picked?.baseUrl || (savedEntry ? savedUrl : llmServers[0]?.baseUrl || 'custom');
	renderLlmServerOptions(selected);
	syncCustomLlmControls(selected);
	if (!picked) {
		populateLlmModels(selected, selected === savedUrl ? state.settings.llmModel : '');
		llmStatus('No local LLM server responded on default ports. Use Custom… for another local URL.');
		return;
	}
	$('llmServer').value = picked.baseUrl;
	populateLlmModels(picked.baseUrl, state.settings.llmModel);
	state.settings.llmServer = picked.baseUrl;
	state.settings.llmModel = $('llmModel').value;
	TS.store.saveSoon();
	const model = state.settings.llmModel;
	llmStatus(`LLM ready: ${picked.label}${model ? ` · ${model}` : ' · no loaded model'}`);
}

function scanLlmServers() {
	if (llmScan) return llmScan;
	llmScan = (async () => {
		$('btnLlmScan').disabled = true;
		llmStatus('Scanning local LLM servers...');
		try {
			const servers = await TS.llm.discover();
			const savedUrl = TS.llm.normalizeBaseUrl(state.settings.llmServer);
			if (savedUrl && /^http:\/\//.test(savedUrl) && !servers.some((server) => server.baseUrl === savedUrl)) {
				try { servers.push(await TS.llm.probe(savedUrl)); } catch {
					servers.push({ id: 'custom', label: 'Custom', baseUrl: savedUrl, available: false, models: [] });
				}
			}
			applyDiscoveredLlmServers(servers);
		} catch (error) {
			llmStatus(`LLM scan failed: ${error.message}`);
		} finally {
			$('btnLlmScan').disabled = false;
			llmScan = null;
		}
	})();
	return llmScan;
}

async function probeCustomLlmServer() {
	const baseUrl = TS.llm.normalizeBaseUrl($('llmCustomUrl').value);
	if (!baseUrl) {
		setStatus('Enter a local LLM base URL, for example http://127.0.0.1:1234/v1.');
		return;
	}
	$('btnLlmProbe').disabled = true;
	setStatus(`Probing ${baseUrl}...`);
	try {
		const result = await TS.llm.probe(baseUrl);
		if (!result.available) {
			setStatus(`No LLM responded at ${baseUrl}. Check the URL and that the server is running.`);
			return;
		}
		const index = llmServers.findIndex((server) => server.baseUrl === baseUrl);
		if (index < 0) llmServers.push(result);
		else llmServers[index] = result;
		renderLlmServerOptions(baseUrl);
		$('llmServer').value = baseUrl;
		syncCustomLlmControls(baseUrl);
		populateLlmModels(baseUrl, state.settings.llmModel);
		state.settings.llmServer = baseUrl;
		state.settings.llmModel = $('llmModel').value;
		TS.store.saveSoon();
		setStatus(`LLM ready: Custom${state.settings.llmModel ? ` · ${state.settings.llmModel}` : ' · no loaded model'}`);
	} catch (error) {
		setStatus(`LLM probe failed: ${error.message}`);
	} finally {
		$('btnLlmProbe').disabled = false;
	}
}

async function sendToLLM(kind) {
	const baseUrl = $('llmServer').value;
	const model = $('llmModel').value;
	if (!baseUrl || baseUrl === 'custom') {
		setStatus('Select a scanned LLM server or probe a custom local URL first.');
		return;
	}
	const formatted = copyOnly(kind);
	if (formatted === null) return;
	const parsedIn = core.parseClipboard(formatted);
	if (!parsedIn) return;
	const prompt = $('llmPrompt').value;
	$('btnCopyLine').disabled = true;
	$('btnCopySentence').disabled = true;
	setStatus(`Sending ${kind} at line ${state.lastCopy.line + 1} to LLM...`);
	try {
		const result = await TS.llm.chat({ baseUrl, model, prompt, left: parsedIn.left, right: parsedIn.right });
		TS.llm.addLog({ kind: `chat (${kind} @ line ${state.lastCopy.line + 1})`, url: `${baseUrl}/chat/completions`, model, request: result.request, response: result.response });
		renderLlmLogs();
		const cleaned = TS.llm.stripCodeFence(result.text);
		if (!applyPasteText(cleaned)) {
			$('llmLogPanel').open = true;
			setStatus('LLM reply was not in "## left data: / ## right data:" format — see LLM log.');
			return;
		}
		highlightRow(state.lastCopy.line);
	} catch (error) {
		TS.llm.addLog({ kind: `error (${kind} @ line ${state.lastCopy.line + 1})`, url: `${baseUrl}/chat/completions`, model, request: error.request, response: error.response, error: error.message });
		renderLlmLogs();
		$('llmLogPanel').open = true;
		setStatus(`LLM call failed: ${error.message}`);
	} finally {
		$('btnCopyLine').disabled = false;
		$('btnCopySentence').disabled = false;
	}
}

function syncLlmVisibility(on) {
	$('llmPanel').hidden = !on;
	$('llmLogPanel').hidden = !on;
	$('walkPanel').hidden = !on;
}

function renderWalkLog() {
	$('walkLog').textContent = TS.agent.state.log.join('\n');
}

function syncWalkControls() {
	const running = TS.agent.state.running;
	$('btnWalkStart').hidden = running;
	$('btnWalkStop').hidden = !running;
	$('btnWalkRevert').hidden = running || !TS.agent.state.cursor?.stepOps?.length;
}

function bindWalk() {
	TS.agent.state.onStatus = (text) => { walkNote = text; updateStatus(); syncWalkControls(); };
	TS.agent.state.onStep = () => { renderWalkLog(); syncWalkControls(); TS.store.saveSoon(); };
	TS.agent.state.onRejectRow = (index) => { highlightRow(index); $('llmLogPanel').open = true; renderLlmLogs(); };
	$('walkPrompt').value = state.settings.agentPrompt || '';
	$('walkPrompt').placeholder = TS.agent.DEFAULT_SYSTEM;
	$('walkReject').value = state.settings.agentOnReject || 'stop';
	$('walkEffort').value = state.settings.agentEffort || 'auto';
	$('btnWalkStart').addEventListener('click', () => {
		if (TS.agent.start(state.activeLine)) syncWalkControls();
	});
	$('btnWalkStop').addEventListener('click', () => TS.agent.stop());
	$('btnWalkRevert').addEventListener('click', () => {
		TS.agent.revertRun();
		renderWalkLog();
		updateStatus();
	});
	$('walkPrompt').addEventListener('input', (event) => {
		state.settings.agentPrompt = event.target.value;
		TS.store.saveSoon();
	});
	$('walkReject').addEventListener('change', (event) => {
		state.settings.agentOnReject = event.target.value;
		TS.store.save();
	});
	$('walkEffort').addEventListener('change', (event) => {
		state.settings.agentEffort = event.target.value;
		TS.store.save();
	});
	syncWalkControls();
}

function sendOrCopy(kind) {
	if (state.settings.sendToLLM) void sendToLLM(kind);
	else void doCopy(kind);
}

function syncSendMode() {
	const send = Boolean(state.settings.sendToLLM);
	$('chkSendLLM').checked = send;
	$('btnCopyLine').textContent = send ? 'line' : 'Copy line';
	$('btnCopyLine').title = send ? 'Send selected line to LLM (Ctrl+1 / Alt+1)' : 'Copy selected line from both sides (Ctrl+1 / Alt+1)';
	$('btnCopySentence').textContent = send ? 'sentence' : 'Copy sentence';
	$('btnCopySentence').title = send ? 'Send selected sentence to LLM (Ctrl+2 / Alt+2)' : 'Copy selected sentence from both sides (Ctrl+2 / Alt+2)';
	$('btnPaste').hidden = send;
	syncLlmVisibility(send);
}

function init() {
	const saved = TS.store.load();
	TS.store.onLinkError = (error) => setStatus(`Cannot migrate saved links to file: ${error.message}`);
	TS.links.onError = (error) => setStatus(`Link file: ${error.message}`);
	if (TS.store.linkMigrationError) TS.store.onLinkError(TS.store.linkMigrationError);
	$('chkDiscrete').checked = state.settings.discrete;
	$('chkWrap').checked = state.settings.wrap;
	$('chkFixSource').checked = Boolean(state.settings.llmFixSource);
	$('chkTranslate').checked = state.settings.llmTranslate !== false;
	$('llmPrompt').value = state.settings.llmPrompt || TS.llm.buildPrompt({ fixSource: state.settings.llmFixSource, translate: state.settings.llmTranslate });
	syncSendMode();
	$('pathL').value = saved.left;
	$('pathR').value = saved.right;
	fileDir.left = dirOf(saved.left);
	fileDir.right = dirOf(saved.right);
	TS.editor.init($('scroll'));
	TS.history.init({ setStatus, updateStatus });
	TS.editor.onActiveChange = () => { TS.store.rememberPosition('left'); TS.store.rememberPosition('right'); TS.store.saveSoon(); updateStatus(); TS.history.updateNav(); };
	TS.editor.onStateChange = (side) => {
		state[side].dirty = true;
		TS.store.rememberPosition(side);
		TS.store.saveSoon();
		updateStatus();
	};
	bindFileBar('left');
	bindFileBar('right');
	bindKeys();
	bindWalk();
	$('btnCopyLine').addEventListener('click', () => sendOrCopy('line'));
	$('btnCopySentence').addEventListener('click', () => sendOrCopy('sentence'));
	$('btnPaste').addEventListener('click', () => doPaste());
	$('btnTest').addEventListener('click', () => { if (fillTestText(false)) runGuiChecks(); });
	$('chkDiscrete').addEventListener('change', (event) => {
		state.settings.discrete = event.target.checked;
		TS.store.save();
		setStatus(`Discrete line scrolling ${event.target.checked ? 'on' : 'off'}.`);
	});
	$('chkWrap').addEventListener('change', (event) => {
		TS.editor.setWrap(event.target.checked);
		TS.store.save();
		setStatus(`Wrap long lines ${event.target.checked ? 'on' : 'off'}.`);
	});
	$('chkSendLLM').addEventListener('change', (event) => {
		state.settings.sendToLLM = event.target.checked;
		syncSendMode();
		TS.store.save();
		if (state.settings.sendToLLM) scanLlmServers();
	});
	$('btnLlmScan').addEventListener('click', () => scanLlmServers());
	$('btnLlmProbe').addEventListener('click', () => probeCustomLlmServer());
	$('llmCustomUrl').addEventListener('keydown', (event) => {
		if (event.key !== 'Enter') return;
		event.preventDefault();
		probeCustomLlmServer();
	});
	$('llmServer').addEventListener('change', (event) => {
		const value = event.target.value;
		if (value === 'custom') {
			syncCustomLlmControls(value);
			if (!$('llmCustomUrl').value && state.settings.llmServer) $('llmCustomUrl').value = state.settings.llmServer;
			populateLlmModels('', '');
			return;
		}
		syncCustomLlmControls(value);
		populateLlmModels(value, '');
		state.settings.llmServer = value;
		state.settings.llmModel = $('llmModel').value;
		TS.store.saveSoon();
	});
	$('llmModel').addEventListener('change', (event) => {
		state.settings.llmModel = event.target.value;
		TS.store.saveSoon();
	});
	const refreshPrompt = () => {
		state.settings.llmFixSource = $('chkFixSource').checked;
		state.settings.llmTranslate = $('chkTranslate').checked;
		state.settings.llmPrompt = TS.llm.buildPrompt({ fixSource: state.settings.llmFixSource, translate: state.settings.llmTranslate });
		$('llmPrompt').value = state.settings.llmPrompt;
		TS.store.saveSoon();
	};
	$('chkFixSource').addEventListener('change', refreshPrompt);
	$('chkTranslate').addEventListener('change', refreshPrompt);
	$('llmPrompt').addEventListener('input', (event) => {
		state.settings.llmPrompt = event.target.value;
		TS.store.saveSoon();
	});
	$('btnClearLlmLog').addEventListener('click', (event) => {
		event.preventDefault();
		TS.llm.clearLogs();
		renderLlmLogs();
	});
	if (state.settings.sendToLLM) scanLlmServers();
	$('pasteApply').addEventListener('click', () => {
		if (applyPasteText($('pasteText').value)) $('pasteDlg').close();
	});
	refreshFileList('left');
	refreshFileList('right');
	updateStatus();
	(async () => {
		if (saved.left) await openSide('left');
		if (saved.right) await openSide('right');
		if (saved.left) TS.editor.setActive(state.activeLine, state.activeSide, { scroll: true });
	})();
}

init();
