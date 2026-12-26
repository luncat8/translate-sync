// owns: storage-boundary tests for store.js translation-memory persistence (run: node --test tests/)
// edit for: corrupt-storage, round-trip, and context-cap cases
const test = require('node:test');
const assert = require('node:assert/strict');

const backing = new Map();
let failWrites = false;
globalThis.localStorage = {
	getItem: (key) => (backing.has(key) ? backing.get(key) : null),
	setItem: (key, value) => {
		if (failWrites) throw new Error('quota');
		backing.set(key, String(value));
	},
};

globalThis.TS = {};
require('../store.js');
const store = globalThis.TS.store;
const KEY = 'translate-sync/v1';

function resetMemory() {
	backing.clear();
	failWrites = false;
	globalThis.TS.state.translationMemory = {};
}

test('corrupt or malformed stored translation memory loads as empty, never throws', () => {
	resetMemory();
	backing.set(KEY, '{not json');
	assert.doesNotThrow(() => store.load());
	assert.deepEqual(globalThis.TS.state.translationMemory, {});
	backing.set(KEY, JSON.stringify({ translationMemory: ['junk'] }));
	store.load();
	assert.deepEqual(globalThis.TS.state.translationMemory, {});
});

test('saveLinks round-trips through localStorage into a fresh load', () => {
	resetMemory();
	store.load();
	store.saveLinks('a.txt\0b.txt', { Cancel: ['Annuler', 'Abandonner'] });
	store.save();
	const raw = JSON.parse(backing.get(KEY));
	assert.deepEqual(raw.translationMemory['a.txt\0b.txt'], { Cancel: ['Annuler', 'Abandonner'] });
	globalThis.TS.state.translationMemory = {};
	store.load();
	assert.deepEqual(store.linksFor('a.txt\0b.txt'), { Cancel: ['Annuler', 'Abandonner'] });
	assert.equal(store.linksFor('missing\0ctx'), null);
});

test('saving an empty grouped memory forgets the context', () => {
	resetMemory();
	store.load();
	store.saveLinks('a.txt\0b.txt', { Cancel: ['Annuler'] });
	store.saveLinks('a.txt\0b.txt', Object.create(null));
	assert.equal(store.linksFor('a.txt\0b.txt'), null);
});

test('at most 20 contexts are remembered, oldest dropped first', () => {
	resetMemory();
	store.load();
	for (let i = 0; i < 25; i++) store.saveLinks(`f${i}.txt\0g.txt`, { [`L${i}`]: [`R${i}`] });
	assert.equal(store.linksFor('f0.txt\0g.txt'), null);
	assert.equal(store.linksFor('f4.txt\0g.txt'), null);
	assert.deepEqual(store.linksFor('f5.txt\0g.txt'), { L5: ['R5'] });
	assert.deepEqual(store.linksFor('f24.txt\0g.txt'), { L24: ['R24'] });
});

test('storage write failures are swallowed', () => {
	resetMemory();
	store.load();
	failWrites = true;
	assert.doesNotThrow(() => store.save());
	assert.doesNotThrow(() => store.saveLinks('a.txt\0b.txt', { Cancel: ['Annuler'] }));
});
