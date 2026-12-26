// owns: shared state, localStorage persistence, file-API client
// edit for: settings schema, saved positions, translation-memory storage, fetch wrappers
const KEY = 'translate-sync/v1';
const TM_MAX_CONTEXTS = 20;

TS.state = {
	left: { path: '', lines: [''], dirty: false },
	right: { path: '', lines: [''], dirty: false },
	activeLine: 0,
	activeSide: 'left',
	caret: { left: 0, right: 0 },
	lastCopy: null,
	settings: {
		discrete: true,
		wrap: true,
		gitHistory: true,
		sendToLLM: false,
		llmFixSource: false,
		llmTranslate: true,
		llmPrompt: '',
		llmServer: '',
		llmModel: '',
	},
	positions: {},
	translationMemory: {},
};

let saveTimer = 0;

TS.store = {
	load() {
		let data = null;
		try { data = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { data = null; }
		if (!data) return { left: '', right: '' };
		const s = TS.state;
		if (data.settings) s.settings = { ...s.settings, ...data.settings };
		if (data.lastCopy) s.lastCopy = data.lastCopy;
		if (data.positions) s.positions = data.positions;
		if (data.translationMemory && typeof data.translationMemory === 'object' && !Array.isArray(data.translationMemory)) s.translationMemory = data.translationMemory;
		if (Number.isInteger(data.activeLine)) s.activeLine = data.activeLine;
		if (data.activeSide === 'left' || data.activeSide === 'right') s.activeSide = data.activeSide;
		return { left: data.files?.left?.path || '', right: data.files?.right?.path || '' };
	},
	save() {
		const s = TS.state;
		try {
			localStorage.setItem(KEY, JSON.stringify({
				settings: s.settings,
				lastCopy: s.lastCopy,
				positions: s.positions,
				translationMemory: s.translationMemory,
				activeLine: s.activeLine,
				activeSide: s.activeSide,
				files: { left: { path: s.left.path }, right: { path: s.right.path } },
			}));
		} catch { /* storage full or blocked: editing still works, just not remembered */ }
	},
	saveSoon() {
		clearTimeout(saveTimer);
		saveTimer = setTimeout(() => TS.store.save(), 300);
	},
	rememberPosition(side) {
		const s = TS.state;
		const path = s[side].path;
		if (!path) return;
		s.positions[path] = { line: s.activeLine, offset: s.caret[side] };
	},
	positionFor(path) {
		return TS.state.positions[path] || null;
	},
	linksFor(context) {
		return TS.state.translationMemory[context] ?? null;
	},
	saveLinks(context, grouped) {
		const memory = TS.state.translationMemory;
		delete memory[context];
		if (grouped && Object.keys(grouped).length) memory[context] = grouped;
		const contexts = Object.keys(memory);
		for (let i = 0; i + TM_MAX_CONTEXTS < contexts.length; i++) delete memory[contexts[i]];
		TS.store.saveSoon();
	},
};

async function apiJson(url, options) {
	const res = await fetch(url, options);
	const data = await res.json().catch(() => ({}));
	if (!res.ok) {
		const error = new Error(data.error || `request failed (${res.status})`);
		error.status = res.status;
		error.saved = data.saved;
		throw error;
	}
	return data;
}

TS.api = {
	list(dir) {
		return apiJson(`api/list?dir=${encodeURIComponent(dir || '')}`);
	},
	read(path) {
		return apiJson(`api/read?path=${encodeURIComponent(path)}`);
	},
	write(path, text) {
		return apiJson('api/write', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ path, text }),
		});
	},
	gitStatus() {
		return apiJson('api/git/status');
	},
	gitRevisions(path) {
		return apiJson(`api/git/revisions?path=${encodeURIComponent(path)}`);
	},
	gitShow(path, rev) {
		return apiJson(`api/git/show?path=${encodeURIComponent(path)}&rev=${encodeURIComponent(rev)}`);
	},
	gitCommit(path, message, text) {
		return apiJson('api/git/commit', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ path, message, text }),
		});
	},
	gitInit() {
		return apiJson('api/git/init', { method: 'POST' });
	},
};
