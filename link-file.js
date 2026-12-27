// owns: link companion naming, legacy sidecar path and the plain-text pair format (Node only)
// edit for: path identity, pruning, migration, validation, and lossless pair serialization
const crypto = require('node:crypto');
const path = require('node:path');

const LINK_DIR = '.translate-sync-links';
const LINK_EXT = '.links';

function validString(value) {
	return typeof value === 'string' && value.length > 0 && !/[\r\n]/.test(value);
}

function addPair(grouped, left, right) {
	if (!validString(left) || !validString(right)) return;
	let rights = grouped[left];
	if (!rights) rights = grouped[left] = [];
	if (!rights.includes(right)) rights.push(right);
}

function normalize(grouped) {
	const result = Object.create(null);
	if (!grouped || typeof grouped !== 'object' || Array.isArray(grouped)) return result;
	for (const [left, rights] of Object.entries(grouped)) {
		if (!Array.isArray(rights)) continue;
		for (const right of rights) addPair(result, left, right);
	}
	return result;
}

function merge(first, second) {
	const result = normalize(first);
	for (const [left, rights] of Object.entries(normalize(second)))
		for (const right of rights) addPair(result, left, right);
	return result;
}

function format(grouped) {
	const blocks = [];
	for (const [left, rights] of Object.entries(normalize(grouped)))
		for (const right of rights) blocks.push(`${left}\n${right}`);
	return blocks.length ? `${blocks.join('\n\n')}\n\n` : '';
}

function parse(text) {
	const grouped = Object.create(null);
	if (typeof text !== 'string') return grouped;
	let left = null;
	let right = null;
	let malformed = false;
	for (const line of text.split(/\r\n|\r|\n/)) {
		if (line === '') {
			if (!malformed && left !== null && right !== null) addPair(grouped, left, right);
			left = null;
			right = null;
			malformed = false;
		} else if (left === null) left = line;
		else if (right === null) right = line;
		else malformed = true;
	}
	if (!malformed && left !== null && right !== null) addPair(grouped, left, right);
	return grouped;
}

// A pair whose strings occur on neither side can never surface on a row
// (row state needs a shared side), so only that pure trash is pruned; a
// pair with one side still present remains a diverged hint (plan 0.5).
// Missing files (either lines argument null) mean "cannot judge": keep all.
function prune(grouped, leftLines, rightLines) {
	const pairs = normalize(grouped);
	if (!leftLines || !rightLines) return pairs;
	const leftSet = new Set(leftLines);
	const rightSet = new Set(rightLines);
	const result = Object.create(null);
	for (const [left, rights] of Object.entries(pairs)) {
		if (leftSet.has(left)) {
			result[left] = rights;
			continue;
		}
		const kept = rights.filter((right) => rightSet.has(right));
		if (kept.length) result[left] = kept;
	}
	return result;
}

// One-time move out of the pre-0.7 system folder: companion pairs win,
// legacy pairs merge in, dead pairs drop. Returns null when there is no
// legacy file, so callers keep whatever the companion already held.
function migrateLinks(companion, legacy, leftLines, rightLines) {
	if (legacy === null || legacy === undefined) return null;
	return prune(merge(companion || {}, legacy), leftLines, rightLines);
}

function companionPath(right) {
	return `${right}${LINK_EXT}`;
}

function slug(file) {
	const base = path.basename(file).replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^[.-]+|[.-]+$/g, '');
	let result = '';
	for (const ch of base) {
		if (Buffer.byteLength(result + ch) > 32) break;
		result += ch;
	}
	return result || 'file';
}

function legacyName(left, right) {
	const key = crypto.createHash('sha256').update(JSON.stringify([left, right])).digest('hex');
	return `${slug(left)}--${slug(right)}--${key}.txt`;
}

module.exports = { LINK_DIR, LINK_EXT, companionPath, legacyName, validString, normalize, merge, format, parse, prune, migrateLinks };
