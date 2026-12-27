// owns: boot/wiring, file bars, clipboard actions, status line, key bindings
// edit for: toolbar buttons, open/save flow, status line, keyboard shortcuts
const $ = (id) => document.getElementById(id);
const state = TS.state;
const core = TS.core;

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

function updateStatus(extra) {
	const info = sentenceInfo();
	const seg = info.span ? `sentence ${info.ordinal + 1}/${info.spans.length} "${info.span.text}"` : 'no sentence';
	const copied = state.lastCopy
		? `copied ${state.lastCopy.kind} @ line ${state.lastCopy.line + 1}${state.lastCopy.kind === 'sentence' ? ` #${state.lastCopy.seg + 1}` : ''}`
		: 'nothing copied yet';
	const dirty = ['left', 'right'].filter((side) => state[side].dirty).join(', ');
	setStatus(extra || `Line ${info.line + 1} · ${info.side} · ${seg} · ${copied}${dirty ? ` · unsaved: ${dirty}` : ''}${TS.llmUI.walkNote ? ` · ${TS.llmUI.walkNote}` : ''}`);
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
		setStatus('Clipboard is not in "## right data:" format (the "## left data:" section may be omitted when left is unchanged) — nothing changed.');
		return false;
	}
	if (parsed.left !== null) {
		const sl = core.pasteSplice(state.left.lines, state.lastCopy, parsed.left);
		TS.editor.spliceLines('left', sl.index, sl.deleteCount, sl.parts);
		state.left.dirty = true;
	}
	const sr = core.pasteSplice(state.right.lines, state.lastCopy, parsed.right);
	TS.editor.spliceLines('right', sr.index, sr.deleteCount, sr.parts);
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
let serverRoot = '';

// A pasted absolute path (quoted, backslashed, from another machine) is shown as the
// root-relative one the server will actually open.
function tidyPath(raw) {
	const candidates = TS.core.relPathCandidates(raw, serverRoot);
	return candidates.length ? candidates[0] : '';
}

function pastePath(event) {
	const pasted = event.clipboardData?.getData('text/plain') ?? '';
	const rel = tidyPath(pasted);
	if (!rel || rel === pasted.trim()) return;
	const input = event.target;
	const start = input.selectionStart ?? input.value.length;
	const end = input.selectionEnd ?? start;
	event.preventDefault();
	input.value = `${input.value.slice(0, start)}${rel}${input.value.slice(end)}`;
	input.setSelectionRange(start + rel.length, start + rel.length);
	updateSaveButtons();
}

async function refreshFileList(side) {
	const select = $(side === 'left' ? 'filesL' : 'filesR');
	try {
		const data = await TS.api.list(fileDir[side]);
		serverRoot = data.root || serverRoot;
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
		// A remembered position belongs at the top of the view, where the work continues.
		if (saved) TS.editor.setActive(saved.line, side, { caret: saved.offset, scroll: 'top' });
		else TS.editor.setActive(state.activeLine, side, { scroll: true });
		await refreshFileList(side);
		TS.store.save();
		TS.project?.sync();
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
		input.value = state[side].path;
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
	$(`path${suffix}`).addEventListener('paste', pastePath);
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
		if (event.code === 'KeyG' && !event.shiftKey) {
			event.preventDefault();
			if (!event.repeat) jumpNextGap();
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

// The row under the caret is the one being worked on, so a second press must move:
// when the current row is itself the gap, look past it.
function jumpNextGap() {
	const at = TS.core.nextUntranslatedRow(state.left.lines, state.right.lines, state.activeLine);
	const line = at === state.activeLine ? TS.core.nextUntranslatedRow(state.left.lines, state.right.lines, at + 1) : at;
	if (line === null) {
		setStatus('No rows left to translate: every source line has its own translation.');
		return;
	}
	TS.editor.setActive(line, 'right', { caret: 0, scroll: 'top', focus: true });
	setStatus(`Line ${line + 1}: ${state.right.lines[line]?.trim() ? 'still a copy of the source' : 'no translation yet'}.`);
}

function sendOrCopy(kind) {
	if (state.settings.sendToLLM) void TS.llmUI.send(kind);
	else void doCopy(kind);
}

function init() {
	const saved = TS.store.load();
	TS.store.onLinkError = (error) => setStatus(`Cannot migrate saved links to file: ${error.message}`);
	TS.links.onError = (error) => setStatus(`Link file: ${error.message}`);
	if (TS.store.linkMigrationError) TS.store.onLinkError(TS.store.linkMigrationError);
	$('chkDiscrete').checked = state.settings.discrete;
	$('chkWrap').checked = state.settings.wrap;
	$('pathL').value = saved.left;
	$('pathR').value = saved.right;
	fileDir.left = dirOf(saved.left);
	fileDir.right = dirOf(saved.right);
	TS.editor.init($('scroll'));
	TS.history.init({ setStatus, updateStatus });
	TS.guiTest.init({ setStatus, sideText, copyOnly, applyPasteText });
	TS.llmUI.init({ setStatus, updateStatus, copyOnly, applyPasteText });
	TS.search.init();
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
	$('btnCopyLine').addEventListener('click', () => sendOrCopy('line'));
	$('btnCopySentence').addEventListener('click', () => sendOrCopy('sentence'));
	$('btnPaste').addEventListener('click', () => doPaste());
	$('btnTest').addEventListener('click', () => { if (TS.guiTest.fill(false)) void TS.guiTest.run(); });
	$('btnNextGap').addEventListener('click', jumpNextGap);
	TS.project.init({ setStatus, updateStatus, openSide, saveSide });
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
		TS.llmUI.syncSendMode();
		TS.store.save();
		if (state.settings.sendToLLM) void TS.llmUI.scan();
	});
	$('pasteApply').addEventListener('click', () => {
		if (applyPasteText($('pasteText').value)) $('pasteDlg').close();
	});
	refreshFileList('left');
	refreshFileList('right');
	updateStatus();
	(async () => {
		if (saved.left) await openSide('left');
		if (saved.right) await openSide('right');
		if (saved.left) TS.editor.setActive(state.activeLine, state.activeSide, { scroll: 'top' });
	})();
}

init();
