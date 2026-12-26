// owns: browser Git history controls, per-session cache and diff recomputation
// edit for: revision selectors, change navigation, diff inspector and save/commit wiring
(() => {
	const $ = (id) => document.getElementById(id);
	const panels = {
		left: { path: '', revisions: [], selected: '', base: null, diff: null, token: 0, timer: 0, loading: false, busy: false, error: '' },
		right: { path: '', revisions: [], selected: '', base: null, diff: null, token: 0, timer: 0, loading: false, busy: false, error: '' },
	};
	let enabled = false;
	let gitStatus = null;
	let statusToken = 0;
	let hooks = {};
	let initialized = false;

	const suffix = (side) => side === 'left' ? 'L' : 'R';
	const element = (side, name) => $(`${name}${suffix(side)}`);
	const currentPath = (side) => TS.state[side].path || '';

	function setOptions(side) {
		const panel = panels[side];
		const select = element(side, 'history');
		select.replaceChildren();
		const current = document.createElement('option');
		current.value = '';
		current.textContent = 'current';
		select.append(current);
		for (const entry of panel.revisions) {
			const option = document.createElement('option');
			option.value = entry.rev;
			const date = entry.date ? ` · ${entry.date.slice(0, 10)}` : '';
			option.textContent = `${entry.rev.slice(0, 7)}${date} · ${entry.subject}`;
			select.append(option);
		}
		select.value = panel.selected;
	}

	function updateNav(side) {
		const panel = panels[side];
		const rows = panel.diff?.changeRows;
		const disabled = !enabled || !panel.selected || !rows?.length;
		element(side, 'prev').disabled = disabled;
		element(side, 'next').disabled = disabled;
		renderInspector(side);
	}

	function appendInspectorLine(box, prefix, segments, markKind, markClass) {
		const div = document.createElement('div');
		div.append(document.createTextNode(prefix));
		for (const seg of segments) {
			if (seg.kind === markKind) {
				const span = document.createElement('span');
				span.className = markClass;
				span.textContent = seg.text;
				div.append(span);
			} else div.append(document.createTextNode(seg.text));
		}
		box.append(div);
	}

	function appendPlainLine(box, text) {
		const div = document.createElement('div');
		div.textContent = text;
		box.append(div);
	}

	// The editor keeps one text node per cell for selection; word-level detail lives here instead.
	function renderInspector(side) {
		const box = element(side, 'diff');
		if (!box) return;
		const panel = panels[side];
		const diff = panel.diff;
		const line = TS.state.activeLine;
		box.replaceChildren();
		box.hidden = true;
		if (!enabled || !panel.selected || !diff) return;
		const pairBase = diff.pairs?.get(line);
		const removed = diff.removed.get(line) || [];
		const changed = Boolean(diff.changed.has(line));
		if (!changed && !removed.length) return;
		if (pairBase !== undefined) {
			const segments = TS.core.wordDiff(pairBase, TS.state[side].lines[line] ?? '');
			appendInspectorLine(box, '− ', segments.base, 'del', 'diffDel');
			appendInspectorLine(box, '+ ', segments.current, 'add', 'diffAdd');
		} else if (diff.added.has(line)) {
			appendPlainLine(box, `+ ${TS.state[side].lines[line] ?? ''}`);
		} else if (changed) {
			appendPlainLine(box, `Changed (large region — word highlight unavailable): ${TS.state[side].lines[line] ?? ''}`);
		}
		for (const text of removed) appendPlainLine(box, `− ${text}`);
		box.hidden = box.childElementCount === 0;
	}

	function updateControls() {
		for (const side of ['left', 'right']) {
			const panel = panels[side];
			const hasPath = Boolean(currentPath(side));
			const repo = Boolean(enabled && gitStatus?.git && gitStatus.repo);
			element(side, 'historyControls').hidden = !enabled;
			element(side, 'init').hidden = !(enabled && gitStatus?.git && !gitStatus.repo);
			element(side, 'history').disabled = !repo || !hasPath || panel.loading || panel.busy;
			element(side, 'commit').disabled = !repo || !hasPath || panel.loading || panel.busy;
			let message = '';
			if (enabled && !gitStatus) message = 'Checking Git…';
			else if (enabled && !gitStatus.git) message = 'Git is unavailable';
			else if (enabled && !gitStatus.repo) message = 'Not a Git repository';
			else if (enabled && !hasPath) message = 'Open a file to load history';
			else if (enabled && panel.error) message = panel.error;
			else if (enabled && panel.loading) message = 'Loading…';
			else if (enabled && panel.selected) {
				const count = panel.diff?.changeRows.length;
				message = `${panel.selected.slice(0, 7)} compared with current${count === undefined ? '' : ` · ${count} changed row${count === 1 ? '' : 's'}`}`;
			}
			else if (enabled) message = `${panel.revisions.length} revision${panel.revisions.length === 1 ? '' : 's'}`;
			element(side, 'historyStatus').textContent = message;
			updateNav(side);
		}
	}

	function clearDiff(side) {
		panels[side].base = null;
		panels[side].diff = null;
		TS.editor.setHistory(side, null);
	}

	function resetPanel(side) {
		const panel = panels[side];
		panel.token++;
		clearTimeout(panel.timer);
		panel.timer = 0;
		panel.path = currentPath(side);
		panel.revisions = [];
		panel.selected = '';
		panel.loading = false;
		panel.busy = false;
		panel.error = '';
		clearDiff(side);
		setOptions(side);
		updateControls();
	}

	function requestCurrent(side, token, path) {
		return enabled && panels[side].token === token && currentPath(side) === path;
	}

	function recompute(side) {
		const panel = panels[side];
		if (!enabled || !panel.selected || panel.base === null) return;
		panel.diff = TS.core.diffLines(TS.core.splitText(panel.base), TS.state[side].lines);
		TS.editor.setHistory(side, panel.diff);
		updateControls();
	}

	async function selectRevision(side, rev) {
		const panel = panels[side];
		const path = currentPath(side);
		panel.path = path;
		if (!rev) {
			panel.token++;
			panel.selected = '';
			panel.error = '';
			panel.loading = false;
			clearDiff(side);
			setOptions(side);
			updateControls();
			return;
		}
		const token = ++panel.token;
		panel.selected = rev;
		panel.error = '';
		panel.loading = true;
		clearDiff(side);
		setOptions(side);
		updateControls();
		try {
			const data = await TS.api.gitShow(path, rev);
			if (!requestCurrent(side, token, path)) return;
			panel.base = data.text;
			panel.loading = false;
			recompute(side);
			setOptions(side);
			updateControls();
		} catch (error) {
			if (!requestCurrent(side, token, path)) return;
			panel.loading = false;
			panel.error = error.message;
			clearDiff(side);
			setOptions(side);
			updateControls();
			hooks.setStatus?.(`Cannot load ${rev.slice(0, 7)}: ${error.message}`);
		}
	}

	async function refreshSide(side, preserve = false, autoLatest = false) {
		const panel = panels[side];
		const path = currentPath(side);
		if (panel.path !== path) preserve = false;
		const token = ++panel.token;
		panel.path = path;
		if (!preserve) {
			panel.selected = '';
			panel.revisions = [];
			panel.error = '';
			clearDiff(side);
		}
		if (!enabled || !gitStatus?.repo || !path) {
			panel.revisions = [];
			panel.selected = '';
			panel.loading = false;
			clearDiff(side);
			setOptions(side);
			updateControls();
			return;
		}
		panel.loading = true;
		panel.error = '';
		setOptions(side);
		updateControls();
		try {
			const data = await TS.api.gitRevisions(path);
			if (!requestCurrent(side, token, path)) return;
			panel.revisions = Array.isArray(data.revisions) ? data.revisions : [];
			const wanted = preserve ? panel.selected : autoLatest ? panel.revisions[0]?.rev || '' : '';
			panel.selected = panel.revisions.some((entry) => entry.rev === wanted) ? wanted : '';
			if (!panel.selected) clearDiff(side);
			panel.loading = false;
			setOptions(side);
			updateControls();
			if (panel.selected) await selectRevision(side, panel.selected);
		} catch (error) {
			if (!requestCurrent(side, token, path)) return;
			panel.loading = false;
			panel.error = error.message;
			setOptions(side);
			updateControls();
			hooks.setStatus?.(`Cannot load history for ${path}: ${error.message}`);
		}
	}

	function linesChanged(side) {
		const panel = panels[side];
		if (panel.path !== currentPath(side)) { void refreshSide(side); return; }
		if (!enabled || !panel.selected || panel.base === null) return;
		clearTimeout(panel.timer);
		panel.timer = setTimeout(() => { panel.timer = 0; recompute(side); }, 120);
	}

	async function enable() {
		enabled = true;
		const token = ++statusToken;
		updateControls();
		try {
			const result = await TS.api.gitStatus();
			if (!enabled || token !== statusToken) return;
			gitStatus = result;
		} catch (error) {
			if (!enabled || token !== statusToken) return;
			gitStatus = { git: false, repo: false, root: '' };
			hooks.setStatus?.(`Git history unavailable: ${error.message}`);
		}
		updateControls();
		if (!gitStatus?.repo) {
			for (const side of ['left', 'right']) resetPanel(side);
			return;
		}
		await Promise.all(['left', 'right'].map((side) => refreshSide(side, false, true)));
	}

	function disable() {
		enabled = false;
		statusToken++;
		gitStatus = null;
		for (const side of ['left', 'right']) resetPanel(side);
		hooks.updateStatus?.();
	}

	async function initRepository() {
		if (!gitStatus?.git || gitStatus.repo) return;
		const root = gitStatus.root;
		if (!confirm(`Initialize a Git repository in ${root}?`)) return;
		try {
			await TS.api.gitInit();
			gitStatus = await TS.api.gitStatus();
			updateControls();
			await Promise.all(['left', 'right'].map((side) => refreshSide(side)));
			hooks.setStatus?.(`Initialized Git repository in ${root}.`);
		} catch (error) { hooks.setStatus?.(`Cannot initialize Git: ${error.message}`); }
	}

	function navigate(side, direction) {
		const target = TS.core.nextChangeRow(panels[side].diff?.changeRows, TS.state.activeLine, direction);
		if (target === null) return;
		TS.editor.setActive(target, side, { caret: 0, scroll: true, focus: true });
		updateNav(side);
	}

	async function commit(side) {
		const panel = panels[side];
		const path = currentPath(side);
		if (!enabled || !gitStatus?.repo || !path || panel.busy) return;
		const message = prompt('Commit message', `translate-sync: ${path}`);
		if (!message?.trim()) return;
		const text = TS.core.joinText(TS.state[side].lines);
		panel.busy = true;
		panel.token++;
		panel.loading = false;
		updateControls();
		try {
			const result = await TS.api.gitCommit(path, message, text);
			const samePath = currentPath(side) === path;
			const unchanged = samePath && TS.core.joinText(TS.state[side].lines) === text;
			if (unchanged) TS.state[side].dirty = false;
			TS.store.save();
			panel.busy = false;
			hooks.updateStatus?.();
			if (samePath) await refreshSide(side);
			hooks.setStatus?.(unchanged
				? `${result.noop ? 'No changes to commit' : `Committed ${result.rev?.slice(0, 7) || 'revision'}`} for ${path}.`
				: `Committed the saved version of ${path}; newer edits remain unsaved.`);
		} catch (error) {
			const samePath = currentPath(side) === path;
			const unchanged = samePath && TS.core.joinText(TS.state[side].lines) === text;
			if (unchanged && error.saved) TS.state[side].dirty = false;
			TS.store.save();
			hooks.updateStatus?.();
			const saveNote = error.saved === true ? ' The file was saved, but the commit did not complete.'
				: error.saved === false ? ' The file was not saved.' : '';
			hooks.setStatus?.(`Commit failed for ${path}: ${error.message}${saveNote}`);
		} finally {
			panel.busy = false;
			updateControls();
		}
	}

	function init(options = {}) {
		if (initialized) return;
		initialized = true;
		hooks = options;
		const checkbox = $('chkGit');
		checkbox.disabled = false;
		checkbox.checked = false;
		TS.editor.onLinesChange = linesChanged;
		for (const side of ['left', 'right']) {
			element(side, 'history').addEventListener('change', (event) => void selectRevision(side, event.target.value));
			element(side, 'commit').addEventListener('click', () => void commit(side));
			element(side, 'prev').addEventListener('click', () => navigate(side, -1));
			element(side, 'next').addEventListener('click', () => navigate(side, 1));
			element(side, 'init').addEventListener('click', () => void initRepository());
			setOptions(side);
		}
		checkbox.addEventListener('change', (event) => {
			if (event.target.checked) void enable();
			else disable();
		});
		updateControls();
	}

	TS.history = {
		init,
		updateNav: () => { updateNav('left'); updateNav('right'); },
		saved: (side) => enabled ? refreshSide(side, true) : Promise.resolve(),
	};
})();
