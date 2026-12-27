// owns: shared state, localStorage settings, file-API client and link migration
// edit for: settings schema, saved positions, link file requests, fetch wrappers
const KEY = 'translate-sync/v1';

// Project files store only the settings that differ from these, so a new default here
// reaches every user who has not chosen their own value.
function defaultSettings() {
	return {
		discrete: true,
		wrap: true,
		gitHistory: true,
		sendToLLM: false,
		llmFixSource: false,
		llmTranslate: true,
		llmPrompt: '',
		llmServer: '',
		llmModel: '',
		agentPrompt: '',
		agentOnReject: 'stop',
		agentEffort: 'auto',
		agentCheckpoint: true,
		reasoningProbe: {},
	};
}

TS.state = {
	left: { path: '', lines: [''], dirty: false },
	right: { path: '', lines: [''], dirty: false },
	activeLine: 0,
	activeSide: 'left',
	caret: { left: 0, right: 0 },
	lastCopy: null,
	settings: defaultSettings(),
	positions: {},
	agentCursor: {},
};

let saveTimer = 0;
let legacyLinks = {};
let migration = Promise.resolve();
const linkTasks = new Map();

function linkPaths(context) {
	if (typeof context !== 'string') return null;
	const parts = context.split('\0');
	return parts.length === 2 && parts[0] && parts[1] ? { left: parts[0], right: parts[1] } : null;
}

function queueLinks(context, action) {
	const previous = linkTasks.get(context) || Promise.resolve();
	const task = previous.catch(() => {}).then(action);
	linkTasks.set(context, task);
	const clear = () => { if (linkTasks.get(context) === task) linkTasks.delete(context); };
	task.then(clear, clear);
	return task;
}

function withLegacy(pairs, legacy) {
	if (!legacy) return pairs;
	const result = Object.assign(Object.create(null), pairs);
	for (const [left, rights] of Object.entries(legacy)) {
		if (!Array.isArray(rights)) continue;
		const current = Array.isArray(result[left]) ? [...result[left]] : [];
		result[left] = current;
		for (const right of rights) if (typeof right === 'string' && !current.includes(right)) current.push(right);
	}
	return result;
}

function migrateLinks(data) {
	legacyLinks = {};
	TS.store.linkMigrationError = null;
	if (data && typeof data === 'object' && !Array.isArray(data)) legacyLinks = { ...data };
	const contexts = Object.keys(legacyLinks);
	if (!contexts.length) {
		migration = data === undefined ? Promise.resolve() : Promise.resolve().then(() => TS.store.save());
		return;
	}
	const tasks = [];
	for (const context of contexts) {
		const paths = linkPaths(context);
		const grouped = legacyLinks[context];
		if (!paths || !grouped || typeof grouped !== 'object' || Array.isArray(grouped)) { delete legacyLinks[context]; continue; }
		tasks.push(TS.api.writeLinks(paths.left, paths.right, grouped, true).then(() => {
			delete legacyLinks[context];
		}).catch((error) => {
			TS.store.linkMigrationError = error;
			TS.store.onLinkError?.(error);
		}));
	}
	migration = Promise.all(tasks).then(() => TS.store.save());
}

TS.store = {
	defaultSettings,
	load() {
		let data = null;
		try { data = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { data = null; }
		if (!data) { migrateLinks(); return { left: '', right: '' }; }
		const s = TS.state;
		if (data.settings) s.settings = { ...s.settings, ...data.settings };
		if (data.lastCopy) s.lastCopy = data.lastCopy;
		if (data.positions) s.positions = data.positions;
		if (data.agentCursor && typeof data.agentCursor === 'object') s.agentCursor = data.agentCursor;
		migrateLinks(data.translationMemory);
		if (Number.isInteger(data.activeLine)) s.activeLine = data.activeLine;
		if (data.activeSide === 'left' || data.activeSide === 'right') s.activeSide = data.activeSide;
		return { left: data.files?.left?.path || '', right: data.files?.right?.path || '' };
	},
	save() {
		const s = TS.state;
		const data = {
			settings: s.settings,
			lastCopy: s.lastCopy,
			positions: s.positions,
			agentCursor: s.agentCursor,
			activeLine: s.activeLine,
			activeSide: s.activeSide,
			files: { left: { path: s.left.path }, right: { path: s.right.path } },
		};
		if (Object.keys(legacyLinks).length) data.translationMemory = legacyLinks;
		try { localStorage.setItem(KEY, JSON.stringify(data)); }
		catch { /* storage full or blocked: editing still works, just not remembered */ }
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
	agentCursorKey() {
		return TS.links?.contextKey?.() || null;
	},
	saveAgentCursor(leftIndex, rightIndex) {
		const key = this.agentCursorKey();
		if (!key) return;
		TS.state.agentCursor[key] = { leftIndex, rightIndex };
	},
	agentCursor() {
		const key = this.agentCursorKey();
		return key ? TS.state.agentCursor[key] || null : null;
	},
	linkMigrationError: null,
	onLinkError: null,
	linksFor(context) {
		const paths = linkPaths(context);
		if (!paths) return Promise.resolve(null);
		return queueLinks(context, async () => {
			await migration;
			try {
				const data = await TS.api.readLinks(paths.left, paths.right);
				return withLegacy(data.pairs, legacyLinks[context]);
			} catch (error) {
				if (legacyLinks[context]) return legacyLinks[context];
				throw error;
			}
		});
	},
	saveLinks(context, grouped) {
		const paths = linkPaths(context);
		if (!paths) return Promise.resolve();
		return queueLinks(context, async () => {
			await migration;
			const result = await TS.api.writeLinks(paths.left, paths.right, grouped);
			if (legacyLinks[context]) {
				delete legacyLinks[context];
				if (!Object.keys(legacyLinks).length) TS.store.linkMigrationError = null;
				TS.store.save();
			}
			return result;
		});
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
	readProject(source) {
		return apiJson(`api/project?source=${encodeURIComponent(source)}`);
	},
	writeProject(source, snapshot) {
		return apiJson('api/project', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ source, snapshot }),
		});
	},
	readLinks(left, right) {
		return apiJson(`api/links?left=${encodeURIComponent(left)}&right=${encodeURIComponent(right)}`);
	},
	writeLinks(left, right, pairs, merge = false) {
		return apiJson('api/links', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ left, right, pairs, merge }),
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
