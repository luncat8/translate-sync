// owns: the project save file beside the source — snapshot, restore, its two buttons
// edit for: what a project carries, restore order, its keyboard shortcut
(() => {
	const $ = (id) => document.getElementById(id);
	const state = TS.state;
	let ui = {};
	let busy = false;

	function contextPath() {
		return state.left.path || TS.core.cleanPath($('pathL').value).text || '';
	}

	// A freshly opened pair loads its companion asynchronously; saving inside that window
	// would write an empty link set over the real one.
	async function settleLinks() {
		for (let i = 0; TS.links.loading && i < 100; i++) await new Promise((resolve) => setTimeout(resolve, 50));
	}

	function snapshot() {
		return {
			version: 1,
			source: state.left.path,
			target: state.right.path,
			view: { line: state.activeLine, side: state.activeSide, caret: { left: state.caret.left, right: state.caret.right } },
			positions: state.positions,
			cursor: state.agentCursor,
			links: TS.links.snapshot(),
			settings: state.settings,
		};
	}

	function syncControls() {
		$('chkDiscrete').checked = state.settings.discrete !== false;
		$('chkWrap').checked = state.settings.wrap !== false;
		TS.editor.setWrap(state.settings.wrap !== false);
		// Git owns its own enable/disable path, so the checkbox is only touched when the
		// project actually changes it and the change event is replayed for the handler.
		const git = $('chkGit');
		const wantGit = state.settings.gitHistory !== false;
		if (git.checked !== wantGit) {
			git.checked = wantGit;
			git.dispatchEvent(new Event('change'));
		}
		TS.llmUI.syncSettings();
		TS.llmUI.syncSendMode();
		if (state.settings.sendToLLM) TS.llmUI.scan();
	}

	function mergePositions(positions) {
		for (const [path, entry] of Object.entries(positions || {}))
			if (!state.positions[path]) state.positions[path] = entry;
	}

	function mergeCursors(entries) {
		for (const entry of entries || []) {
			const key = `${entry.source}\0${entry.target}`;
			if (!state.agentCursor[key]) state.agentCursor[key] = { leftIndex: entry.leftIndex, rightIndex: entry.rightIndex };
		}
	}

	// The companion of the target file is what the rows read, so the project's pairs are
	// merged there before the panes are opened: an accepted pair survives a lost .links.
	async function restoreLinks(snapshotData) {
		const pairs = snapshotData.links;
		if (!Object.keys(pairs || {}).length) return;
		try { await TS.api.writeLinks(snapshotData.source, snapshotData.target, pairs, true); }
		catch (error) { ui.setStatus?.(`Cannot restore links: ${error.message}`); }
	}

	async function restore(snapshotData) {
		state.settings = { ...state.settings, ...snapshotData.settings };
		mergePositions(snapshotData.positions);
		mergeCursors(snapshotData.cursor);
		syncControls();
		await restoreLinks(snapshotData);
		$('pathL').value = snapshotData.source;
		$('pathR').value = snapshotData.target;
		if (!(await ui.openSide('left'))) return false;
		if (!(await ui.openSide('right'))) return false;
		const view = snapshotData.view;
		TS.editor.setActive(view.line, view.side, { caret: view.caret[view.side === 'right' ? 'right' : 'left'], scroll: 'top' });
		TS.store.save();
		ui.updateStatus?.();
		return true;
	}

	async function save() {
		const source = contextPath();
		if (!source) { ui.setStatus?.('Open the source file first — the project is saved beside it.'); return false; }
		if (busy) return false;
		busy = true;
		await settleLinks();
		updateButtons('Saving…');
		try {
			const data = await TS.api.writeProject(source, snapshot());
			ui.setStatus?.(`Saved project ${data.path} (${data.size} bytes).`);
			return true;
		} catch (error) {
			ui.setStatus?.(`Cannot save the project: ${error.message}`);
			return false;
		} finally {
			busy = false;
			updateButtons();
		}
	}

	async function load() {
		const source = contextPath();
		if (!source) { ui.setStatus?.('Type the source file (or its .sync path) to load a project.'); return false; }
		if (busy) return false;
		busy = true;
		updateButtons('Loading…');
		try {
			const data = await TS.api.readProject(source);
			if (!data.snapshot) {
				ui.setStatus?.(`No project file at ${data.path}.`);
				return false;
			}
			const ok = await restore(data.snapshot);
			if (ok) ui.setStatus?.(`Loaded project ${data.path}: ${state.left.path} + ${state.right.path}, line ${state.activeLine + 1}.`);
			return ok;
		} catch (error) {
			ui.setStatus?.(`Cannot load the project: ${error.message}`);
			return false;
		} finally {
			busy = false;
			updateButtons();
		}
	}

	function updateButtons(note) {
		$('btnProjSave').textContent = note ? `Project ${note}` : 'Save project';
		$('btnProjSave').disabled = busy || !contextPath();
		$('btnProjLoad').disabled = busy;
	}

	// One key for the whole cycle: flush unsaved text, then write the project beside it.
	async function saveAll() {
		for (const side of ['left', 'right']) if (state[side].dirty) await ui.saveSide?.(side);
		return save();
	}

	TS.project = {
		sync: updateButtons,
		save,
		load,
		init(deps) {
			ui = deps;
			$('btnProjSave').addEventListener('click', () => void saveAll());
			$('btnProjLoad').addEventListener('click', () => void load());
			$('pathL').addEventListener('input', () => updateButtons());
			document.addEventListener('keydown', (event) => {
				if ((event.ctrlKey || event.metaKey) && !event.altKey && event.code === 'KeyS') {
					event.preventDefault();
					void saveAll();
				}
			});
			updateButtons();
		},
	};
})();
