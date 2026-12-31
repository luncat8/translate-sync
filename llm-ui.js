// owns: the LLM panel, the walk panel and their controls
// edit for: server picker, prompt field, log rendering, walk buttons and policy selects
(function (root) {
	const TS = (root.TS ||= {});
	const $ = (id) => root.document.getElementById(id);
	const state = TS.state;
	const core = TS.core;

	let ui = {};

	let llmServers = [];
	let llmScan = null;

	function renderLlmLogs() {
		$('llmLog').textContent = TS.llm.logs.map(TS.llm.formatLogEntry).join('\n\n');
	}

	function llmStatus(text) {
		if (!$('llmPanel').hidden) ui.setStatus(text);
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
			ui.setStatus('Enter a local LLM base URL, for example http://127.0.0.1:1234/v1.');
			return;
		}
		$('btnLlmProbe').disabled = true;
		ui.setStatus(`Probing ${baseUrl}...`);
		try {
			const result = await TS.llm.probe(baseUrl);
			if (!result.available) {
				ui.setStatus(`No LLM responded at ${baseUrl}. Check the URL and that the server is running.`);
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
			ui.setStatus(`LLM ready: Custom${state.settings.llmModel ? ` · ${state.settings.llmModel}` : ' · no loaded model'}`);
		} catch (error) {
			ui.setStatus(`LLM probe failed: ${error.message}`);
		} finally {
			$('btnLlmProbe').disabled = false;
		}
	}

	async function sendToLLM(kind) {
		const baseUrl = $('llmServer').value;
		const model = $('llmModel').value;
		if (!baseUrl || baseUrl === 'custom') {
			ui.setStatus('Select a scanned LLM server or probe a custom local URL first.');
			return;
		}
		const formatted = ui.copyOnly(kind);
		if (formatted === null) return;
		const parsedIn = core.parseClipboard(formatted);
		if (!parsedIn) return;
		const prompt = $('llmPrompt').value;
		$('btnCopyLine').disabled = true;
		$('btnCopySentence').disabled = true;
		ui.setStatus(`Sending ${kind} at line ${state.lastCopy.line + 1} to LLM...`);
		try {
			const result = await TS.llm.chat({ baseUrl, model, prompt, left: parsedIn.left, right: parsedIn.right });
			TS.llm.addLog({ kind: `chat (${kind} @ line ${state.lastCopy.line + 1})`, url: `${baseUrl}/chat/completions`, model, request: result.request, response: result.response });
			renderLlmLogs();
			const cleaned = TS.llm.stripCodeFence(result.text);
			if (!ui.applyPasteText(cleaned)) {
				$('llmLogPanel').open = true;
				ui.setStatus('LLM reply was not in "## right data:" format (with "## left data:" only when left changed) — see LLM log.');
				return;
			}
			TS.editor.flashRow(state.lastCopy.line);
		} catch (error) {
			TS.llm.addLog({ kind: `error (${kind} @ line ${state.lastCopy.line + 1})`, url: `${baseUrl}/chat/completions`, model, request: error.request, response: error.response, error: error.message });
			renderLlmLogs();
			$('llmLogPanel').open = true;
			ui.setStatus(`LLM call failed: ${error.message}`);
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
		TS.agent.state.onStatus = (text) => { TS.llmUI.walkNote = text; ui.updateStatus(); syncWalkControls(); };
		TS.agent.state.onStep = () => { renderWalkLog(); syncWalkControls(); TS.store.saveSoon(); };
		TS.agent.state.onRejectRow = (index) => { TS.editor.flashRow(index); $('llmLogPanel').open = true; renderLlmLogs(); };
		$('btnWalkStart').addEventListener('click', () => {
			if (TS.agent.start(state.activeLine)) syncWalkControls();
		});
		$('btnWalkStop').addEventListener('click', () => TS.agent.stop());
		$('btnWalkRevert').addEventListener('click', () => {
			TS.agent.revertRun();
			renderWalkLog();
			ui.updateStatus();
		});
		$('walkPrompt').addEventListener('input', (event) => {
			state.settings.agentPrompt = event.target.value;
			labelWalkPrompt();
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

	// The drawer stays closed, so its summary is the only place that says whether a
	// custom system prompt is in force.
	function labelWalkPrompt() {
		$('walkPromptDrawer').querySelector('summary').textContent = state.settings.agentPrompt ? 'System prompt (custom)' : 'System prompt (default)';
	}

	// Everything the panel shows about the current settings, in one place, so a
	// project file can be applied without re-running the bindings.
	function syncSettings() {
		$('chkFixSource').checked = Boolean(state.settings.llmFixSource);
		$('chkTranslate').checked = state.settings.llmTranslate !== false;
		$('llmPrompt').value = state.settings.llmPrompt || TS.llm.buildPrompt({ fixSource: state.settings.llmFixSource, translate: state.settings.llmTranslate });
		$('walkPrompt').value = state.settings.agentPrompt || '';
		$('walkPrompt').placeholder = TS.agent.DEFAULT_SYSTEM;
		labelWalkPrompt();
		$('walkReject').value = state.settings.agentOnReject || 'stop';
		$('walkEffort').value = state.settings.agentEffort || 'auto';
		$('walkCheckpoint').checked = state.settings.agentCheckpoint !== false;
	}

	function bindControls() {
		$('btnLlmScan').addEventListener('click', () => scanLlmServers());
		$('btnLlmProbe').addEventListener('click', () => probeCustomLlmServer());
		$('llmCustomUrl').addEventListener('keydown', (event) => {
			if (event.key !== 'Enter') return;
			event.preventDefault();
			probeCustomLlmServer();
		});
		$('llmServer').addEventListener('change', (event) => {
			const value = event.target.value;
			syncCustomLlmControls(value);
			if (value === 'custom') {
				if (!$('llmCustomUrl').value && state.settings.llmServer) $('llmCustomUrl').value = state.settings.llmServer;
				populateLlmModels('', '');
				return;
			}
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
	}

	TS.llmUI = {
		walkNote: '',
		scan: scanLlmServers,
		send: sendToLLM,
		syncSendMode,
		syncSettings,
		init(deps) {
			ui = deps;
			syncSettings();
			syncSendMode();
			bindControls();
			bindWalk();
			if (state.settings.sendToLLM) scanLlmServers();
		},
	};
})(typeof window !== 'undefined' ? window : globalThis);
