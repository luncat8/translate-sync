// owns: link sidecar naming and the plain-text pair format (Node only)
// edit for: path identity, validation, and lossless pair serialization
const crypto = require('node:crypto');
const path = require('node:path');

const LINK_DIR = '.translate-sync-links';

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

function slug(file) {
	const base = path.basename(file).replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^[.-]+|[.-]+$/g, '');
	let result = '';
	for (const ch of base) {
		if (Buffer.byteLength(result + ch) > 32) break;
		result += ch;
	}
	return result || 'file';
}

function fileName(left, right) {
	const key = crypto.createHash('sha256').update(JSON.stringify([left, right])).digest('hex');
	return `${slug(left)}--${slug(right)}--${key}.txt`;
}

module.exports = { LINK_DIR, validString, normalize, merge, format, parse, fileName };
