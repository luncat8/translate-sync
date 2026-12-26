// owns: storage-boundary tests for settings and file-backed link requests
// edit for: migration, ordering, and localStorage isolation
const test = require('node:test');
const assert = require('node:assert/strict');

const backing = new Map();
const files = new Map();
const requests = [];
let failWrites = false;
let failReads = false;
let failLocal = false;
let delay = 0;
const KEY = 'translate-sync/v1';
const context = 'a.txt\0b.txt';

globalThis.localStorage = {
	getItem: (key) => (backing.has(key) ? backing.get(key) : null),
	setItem: (key, value) => {
		if (failLocal) throw new Error('quota');
		backing.set(key, String(value));
	},
};

function response(status, data) {
	return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(data)) };
}

function merge(first, second) {
	const result = Object.assign(Object.create(null), first);
	for (const [left, rights] of Object.entries(second)) {
		const current = result[left] || (result[left] = []);
		for (const right of rights) if (!current.includes(right)) current.push(right);
	}
	return result;
}

globalThis.fetch = async (url, options = {}) => {
	const parsed = new URL(url, 'http://test/');
	assert.equal(parsed.pathname, '/api/links');
	const body = options.body ? JSON.parse(options.body) : null;
	const left = body?.left ?? parsed.searchParams.get('left');
	const right = body?.right ?? parsed.searchParams.get('right');
	const key = JSON.stringify([left, right]);
	requests.push({ left, right, body });
	if (body) {
		if (failWrites) return response(500, { error: 'disk full' });
		if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
		const pairs = body.merge ? merge(files.get(key) || {}, body.pairs) : body.pairs;
		files.set(key, pairs);
		return response(200, { pairs });
	}
	if (failReads) return response(500, { error: 'read failed' });
	return response(200, { pairs: files.get(key) || {} });
};

globalThis.TS = {};
require('../store.js');
const store = globalThis.TS.store;

function reset() {
	backing.clear();
	files.clear();
	requests.length = 0;
	failWrites = false;
	failReads = false;
	failLocal = false;
	delay = 0;
	globalThis.TS.state.settings.wrap = true;
	store.onLinkError = null;
	store.load();
}

test('settings still use localStorage, but link status is never written there', async () => {
	reset();
	globalThis.TS.state.settings.wrap = false;
	await store.saveLinks(context, { Cancel: ['Annuler', 'Abandonner'] });
	store.save();
	const raw = JSON.parse(backing.get(KEY));
	assert.equal(raw.settings.wrap, false);
	assert.equal('translationMemory' in raw, false);
	assert.equal('translationMemory' in globalThis.TS.state, false);
	assert.deepEqual(await store.linksFor(context), { Cancel: ['Annuler', 'Abandonner'] });
	assert.deepEqual(await store.linksFor('missing\0ctx'), {});
});

test('saving an empty grouped memory persists an empty file state', async () => {
	reset();
	await store.saveLinks(context, { Cancel: ['Annuler'] });
	await store.saveLinks(context, Object.create(null));
	assert.deepEqual(await store.linksFor(context), {});
	assert.equal('translationMemory' in JSON.parse(backing.get(KEY) || '{}'), false);
});

test('file-backed contexts have no 20-context cap', async () => {
	reset();
	for (let i = 0; i < 25; i++) await store.saveLinks(`f${i}.txt\0g.txt`, { [`L${i}`]: [`R${i}`] });
	assert.deepEqual(await store.linksFor('f0.txt\0g.txt'), { L0: ['R0'] });
	assert.deepEqual(await store.linksFor('f24.txt\0g.txt'), { L24: ['R24'] });
});

test('rapid writes and a following read stay ordered per context', async () => {
	reset();
	delay = 15;
	const first = store.saveLinks(context, { First: ['One'] });
	const second = store.saveLinks(context, { Second: ['Two'] });
	const read = store.linksFor(context);
	await Promise.all([first, second]);
	assert.deepEqual(await read, { Second: ['Two'] });
	assert.deepEqual(requests.map((r) => Boolean(r.body)), [true, true, false]);
});

test('legacy localStorage pairs migrate once and merge with existing file links', async () => {
	reset();
	files.set(JSON.stringify(['a.txt', 'b.txt']), { Cancel: ['Abandonner'] });
	backing.set(KEY, JSON.stringify({ translationMemory: { [context]: { Cancel: ['Annuler'] }, invalid: 'junk' } }));
	store.load();
	assert.deepEqual(await store.linksFor(context), { Cancel: ['Abandonner', 'Annuler'] });
	assert.equal(requests[0].body.merge, true);
	assert.equal('translationMemory' in JSON.parse(backing.get(KEY)), false);
	assert.equal(store.linkMigrationError, null);
});

test('failed migration is retained for retry and still available to the editor', async () => {
	reset();
	backing.set(KEY, JSON.stringify({ translationMemory: { [context]: { Cancel: ['Annuler'] } } }));
	failWrites = true;
	const errors = [];
	store.onLinkError = (error) => errors.push(error.message);
	store.load();
	assert.deepEqual({ ...await store.linksFor(context) }, { Cancel: ['Annuler'] });
	assert.deepEqual(JSON.parse(backing.get(KEY)).translationMemory[context], { Cancel: ['Annuler'] });
	assert.equal(store.linkMigrationError.message, 'disk full');
	assert.deepEqual(errors, ['disk full']);
});

test('corrupt localStorage and failed settings writes never break link files', async () => {
	reset();
	backing.set(KEY, '{not json');
	assert.doesNotThrow(() => store.load());
	failLocal = true;
	assert.doesNotThrow(() => store.save());
	await store.saveLinks(context, { Cancel: ['Annuler'] });
	assert.deepEqual(await store.linksFor(context), { Cancel: ['Annuler'] });
});

test('malformed legacy data is removed and a later successful save clears failed migration', async () => {
	reset();
	backing.set(KEY, JSON.stringify({ translationMemory: ['junk'] }));
	store.load();
	await store.linksFor(context);
	assert.equal('translationMemory' in JSON.parse(backing.get(KEY)), false);
	backing.set(KEY, JSON.stringify({ translationMemory: { [context]: { Cancel: ['Annuler'] } } }));
	failWrites = true;
	store.load();
	await store.linksFor(context);
	failWrites = false;
	await store.saveLinks(context, { Cancel: ['Annuler'] });
	assert.equal('translationMemory' in JSON.parse(backing.get(KEY)), false);
	assert.equal(store.linkMigrationError, null);
});

test('link file errors propagate so the editor can report them', async () => {
	reset();
	failWrites = true;
	await assert.rejects(store.saveLinks(context, { Cancel: ['Annuler'] }), /disk full/);
	failReads = true;
	await assert.rejects(store.linksFor(context), /read failed/);
});
