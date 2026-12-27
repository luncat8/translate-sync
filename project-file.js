// owns: Node-only project companion naming, snapshot validation and its JSON format
// edit for: what a project save carries, tolerance of a hand-edited file; links are only
// referenced by path, the pairs stay in the target's .links companion
const path = require('node:path');
const linkFile = require('./link-file.js');

const PROJECT_EXT = '.sync';
const PROJECT_VERSION = 1;

function projectPath(source) {
	return `${source}${PROJECT_EXT}`;
}

function isProjectPath(p) {
	return String(p || '').toLowerCase().endsWith(PROJECT_EXT);
}

function textOr(value, fallback = '') {
	return typeof value === 'string' ? value : fallback;
}

function lineOr(value) {
	return Number.isInteger(value) && value >= 0 ? value : 0;
}

// Root-relative and non-escaping only: a project file is meant to be portable inside the
// served tree, so an absolute or ".." carrying path is not a path the app can use.
function posixRel(value) {
	const text = textOr(value).replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/^\.\/+/, '').replace(/\/+$/, '');
	if (!text || text.includes('\0') || path.posix.isAbsolute(text) || /^[A-Za-z]:(\/|$)/.test(text)) return '';
	if (text.split('/').includes('..')) return '';
	return text;
}

function positionsOf(value) {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
	const out = {};
	for (const [key, entry] of Object.entries(value)) {
		const rel = posixRel(key);
		if (!rel || !entry || typeof entry !== 'object') continue;
		out[rel] = { line: lineOr(entry.line), offset: lineOr(entry.offset) };
	}
	return out;
}

// The browser keys its walk cursors by "source\0target"; a project file is meant to be
// readable and hand-editable, so cursors and paths land as explicit fields instead.
function cursorsOf(value) {
	if (!value || typeof value !== 'object') return [];
	const entries = Array.isArray(value) ? value.map((entry) => [null, entry]) : Object.entries(value);
	const out = [];
	for (const [key, entry] of entries) {
		if (!entry || typeof entry !== 'object') continue;
		const [pairSource, pairTarget] = typeof key === 'string' && key.includes('\0') ? key.split('\0') : [entry.source, entry.target];
		const source = posixRel(pairSource);
		const target = posixRel(pairTarget);
		const leftIndex = lineOr(entry.leftIndex);
		const rightIndex = lineOr(entry.rightIndex);
		if (!source || !target || !leftIndex && !rightIndex) continue;
		out.push({ source, target, leftIndex, rightIndex });
	}
	return out;
}

function settingsOf(value) {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
	const out = {};
	for (const [key, entry] of Object.entries(value)) {
		const type = typeof entry;
		if (entry === null || type === 'string' || type === 'boolean' || type === 'number') out[key] = entry;
	}
	return out;
}

function viewOf(value) {
	const view = value && typeof value === 'object' ? value : {};
	const side = view.side === 'right' ? 'right' : 'left';
	const caret = view.caret && typeof view.caret === 'object' ? view.caret : {};
	return { line: lineOr(view.line), side, caret: { left: lineOr(caret.left), right: lineOr(caret.right) } };
}

// Two writers share one project file — the editor and a scripted walk — so a cursor for a
// pair the incoming save knows nothing about stays, and the fresher one of a pair wins.
function mergeCursors(previous, next) {
	const byPair = new Map();
	for (const entry of [...cursorsOf(previous), ...cursorsOf(next)]) byPair.set(`${entry.source}\0${entry.target}`, entry);
	return [...byPair.values()];
}

function normalize(snapshot) {
	if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null;
	if (Number(snapshot.version) !== PROJECT_VERSION) return null;
	const source = posixRel(snapshot.source);
	const target = posixRel(snapshot.target);
	if (!source || !target) return null;
	return {
		version: PROJECT_VERSION,
		source,
		target,
		view: viewOf(snapshot.view),
		positions: positionsOf(snapshot.positions),
		cursor: cursorsOf(snapshot.cursor),
		links: linkFile.companionPath(target),
		settings: settingsOf(snapshot.settings),
	};
}

function serialize(snapshot) {
	const clean = normalize(snapshot);
	if (!clean) return '';
	return `${JSON.stringify(clean, null, '\t')}\n`;
}

function deserialize(text) {
	if (typeof text !== 'string' || !text.trim()) return null;
	let parsed;
	try { parsed = JSON.parse(text); } catch { return null; }
	return normalize(parsed);
}

module.exports = { PROJECT_EXT, PROJECT_VERSION, projectPath, isProjectPath, normalize, mergeCursors, serialize, deserialize };
