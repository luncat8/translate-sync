// owns: pure-logic tests for links.js string-pair memory (run: node --test tests/)
// edit for: accept/evaluate/candidate/accept-mine/use-here cases
const test = require('node:test');
const assert = require('node:assert/strict');

globalThis.TS = {
	state: {
		left: { lines: [] },
		right: { lines: [] },
	},
};
require('../core.js');
require('../links.js');
const links = globalThis.TS.links;

function reset(left, right, leftPath = '', rightPath = '') {
	globalThis.TS.state.left.lines = [...left];
	globalThis.TS.state.right.lines = [...right];
	globalThis.TS.state.left.path = leftPath;
	globalThis.TS.state.right.path = rightPath;
	links.clear();
	links.onError = null;
}

function stubStore() {
	const saved = {};
	globalThis.TS.store = {
		linksFor: (key) => saved[key] ?? null,
		saveLinks: (key, grouped) => { saved[key] = grouped; },
	};
	return saved;
}

function stateAt(index) {
	const ev = links.evaluate(index);
	return { state: ev.state, ratio: ev.ratio, writeSide: ev.writeSide, expected: ev.expected, candidates: ev.candidates };
}

test('accepted pair reads linked at any row, including duplicates and after drift', () => {
	reset(['Cancel', 'OK', 'Cancel'], ['Annuler', 'OK', '']);
	links.accept(0);
	assert.equal(stateAt(0).state, 'linked');
	// Remote duplicate sharing the source: diverged, expects the accepted right text.
	const dup = stateAt(2);
	assert.equal(dup.state, 'failed');
	assert.equal(dup.writeSide, 'right');
	assert.equal(dup.expected, 'Annuler');
	assert.equal(dup.ratio, 1);
	// One-sided insert splits the row pair; links follow the strings, not row numbers.
	globalThis.TS.state.left.lines.unshift('Header');
	assert.equal(stateAt(1).state, 'failed');
	assert.equal(stateAt(1).writeSide, 'right');
	assert.equal(stateAt(0).state, 'failed');
	assert.equal(stateAt(0).writeSide, 'left');
	assert.equal(stateAt(0).expected, 'Cancel');
});

test('toggling a linked pair unlinks it everywhere', () => {
	reset(['OK', 'OK'], ['OK', 'OK']);
	links.toggle(0);
	assert.equal(stateAt(0).state, 'linked');
	assert.equal(stateAt(1).state, 'linked');
	links.toggle(1);
	assert.equal(stateAt(0).state, 'inert');
	assert.equal(stateAt(1).state, 'inert');
});

test('set links or unlinks rows to one state instead of toggling each one', () => {
	reset(['a', 'b', 'c', 'd'], ['A', 'B', 'C', 'D']);
	links.set(0, true);
	links.set(1, true);
	links.set(2, true);
	links.set(0, true);
	for (const index of [0, 1, 2, 3]) assert.equal(stateAt(index).state, index === 3 ? 'inert' : 'linked');
	// Unlinking with set is idempotent too: rows already unlinked stay unlinked.
	links.set(1, false);
	links.set(1, false);
	links.set(3, false);
	assert.equal(stateAt(1).state, 'inert');
	assert.equal(stateAt(0).state, 'linked');
	assert.equal(stateAt(3).state, 'inert');
});

test('set with Shift links a conflicting row to the current text', () => {
	reset(['Cancel', 'Cancel'], ['Annuler', 'Abandonner']);
	links.accept(0);
	links.set(1, true, true);
	assert.equal(stateAt(1).state, 'linked');
	assert.equal(stateAt(0).expected, 'Abandonner');
});

test('a pair with an empty side is never accepted', () => {
	reset(['Hello', ''], ['', 'world']);
	links.toggle(0);
	links.toggle(1);
	assert.equal(links.acceptPair('', 'x'), false);
	assert.equal(links.acceptPair('x', ''), false);
	assert.equal(stateAt(0).state, 'inert');
	assert.equal(stateAt(1).state, 'inert');
});

test('conflicting candidates are ordered closest first', () => {
	reset(['OK', 'OK', 'OK'], ['Tout à fait', 'OK bien', 'OK bien!']);
	links.accept(0);
	links.accept(1);
	const cands = links.candidates(2);
	assert.equal(cands.length, 2);
	assert.equal(cands[0].expected, 'OK bien');
	assert.equal(cands[0].writeSide, 'right');
	assert.equal(stateAt(2).candidates, 2);
	assert.ok(cands[0].ratio < cands[1].ratio);
});

test('small edit of an accepted translation is diverged with low severity', () => {
	reset(['Cancel', 'Cancel'], ['Annuler la commande en cours', 'Annuler la commande en ligne']);
	links.accept(0);
	const ev = stateAt(1);
	assert.equal(ev.state, 'failed');
	assert.equal(ev.expected, 'Annuler la commande en cours');
	assert.ok(ev.ratio > 0 && ev.ratio < 0.2);
});

test('acceptMine replaces the sharing pairs with the current pair', () => {
	reset(['Cancel', 'Cancel'], ['Annuler', 'Abandonner']);
	links.accept(0);
	links.toggle(1, true);
	assert.equal(stateAt(1).state, 'linked');
	// The old pair is gone; row 0 now diverges from the replacement pair.
	const ev = stateAt(0);
	assert.equal(ev.state, 'failed');
	assert.equal(ev.expected, 'Abandonner');
});

test('useHere writes the remote expected text into this row', () => {
	reset(['Cancel', 'Cancel'], ['Annuler', '']);
	links.accept(0);
	const calls = [];
	const dirty = [];
	globalThis.TS.editor = {
		setLineText(side, index, text) {
			globalThis.TS.state[side].lines[index] = text;
			calls.push([side, index, text]);
		},
		onStateChange(side) { dirty.push(side); },
		render() {},
	};
	const cand = links.candidates(1)[0];
	links.useHere(1, cand);
	assert.deepEqual(calls, [['right', 1, 'Annuler']]);
	assert.deepEqual(dirty, ['right']);
	assert.equal(stateAt(1).state, 'linked');
	delete globalThis.TS.editor;
});

test('acceptMine with an empty side keeps the remote pairs', () => {
	reset(['Cancel', 'Cancel'], ['Annuler', '']);
	links.accept(0);
	links.toggle(1, true);
	const ev = stateAt(1);
	assert.equal(ev.state, 'failed');
	assert.equal(ev.expected, 'Annuler');
});

test('clear drops every accepted pair', () => {
	reset(['Cancel'], ['Annuler']);
	links.accept(0);
	links.clear();
	assert.equal(stateAt(0).state, 'inert');
});

test('snapshot groups rights by left and survives a JSON round-trip, __proto__ included', () => {
	reset(['Cancel', 'Cancel', '__proto__'], ['Annuler', 'Abandonner', 'x']);
	links.accept(0);
	links.accept(1);
	links.accept(2);
	const parsed = JSON.parse(JSON.stringify(links.snapshot()));
	assert.deepEqual(parsed.Cancel, ['Annuler', 'Abandonner']);
	assert.deepEqual(parsed['__proto__'], ['x']);
	links.clear();
	links.restore(parsed);
	assert.ok(links.pairAt('Cancel', 'Abandonner'));
	assert.ok(links.pairAt('__proto__', 'x'));
});

test('restore skips malformed entries without throwing', () => {
	reset(['b'], ['ok']);
	links.restore(null);
	links.restore('junk');
	links.restore({ a: 'nope', b: [1, null, 'ok'], '': ['x'], c: [''] });
	assert.ok(links.pairAt('b', 'ok'));
	assert.equal(links.pairAt('a', 'nope'), undefined);
	assert.equal(links.byLeft.size, 1);
});

test('mutations persist under the current file pair only', () => {
	const saved = stubStore();
	reset(['Cancel'], ['Annuler'], 'a.txt', 'b.txt');
	links.toggle(0);
	assert.deepEqual(saved['a.txt\0b.txt'].Cancel, ['Annuler']);
	links.toggle(0);
	assert.equal(saved['a.txt\0b.txt'].Cancel, undefined);
	delete globalThis.TS.store;
});

test('detach saves and clears; attach restores only the matching context', async () => {
	const saved = stubStore();
	reset(['Cancel'], ['Annuler'], 'a.txt', 'b.txt');
	links.accept(0);
	await links.detach();
	assert.equal(stateAt(0).state, 'inert');
	assert.deepEqual(saved['a.txt\0b.txt'].Cancel, ['Annuler']);
	globalThis.TS.state.right.path = 'c.txt';
	await links.attach();
	assert.equal(stateAt(0).state, 'inert');
	globalThis.TS.state.right.path = 'b.txt';
	const attached = links.attach();
	assert.equal(stateAt(0).state, 'linked');
	await attached;
	assert.equal(links.dirty, false);
	delete globalThis.TS.store;
});

test('a late read cannot restore links into a different context', async () => {
	reset(['Cancel'], ['Annuler'], 'a.txt', 'b.txt');
	const pending = new Map();
	globalThis.TS.store = { linksFor: (key) => new Promise((resolve) => pending.set(key, resolve)) };
	const old = links.attach();
	assert.equal(links.loading, true);
	await links.detach();
	globalThis.TS.state.right.path = 'c.txt';
	const next = links.attach();
	pending.get('a.txt\0c.txt')({ Other: ['Autre'] });
	await next;
	pending.get('a.txt\0b.txt')({ Cancel: ['Annuler'] });
	await old;
	assert.equal(links.pairAt('Cancel', 'Annuler'), undefined);
	assert.ok(links.pairAt('Other', 'Autre'));
	assert.equal(links.loading, false);
	delete globalThis.TS.store;
});

test('line breaks are rejected and disk errors stay visible without losing the dirty pair', async () => {
	reset(['Cancel'], ['Annuler'], 'a.txt', 'b.txt');
	assert.equal(links.acceptPair('two\nlines', 'right'), false);
	assert.equal(links.acceptPair('left', 'two\rlines'), false);
	const errors = [];
	links.onError = (error) => errors.push(error.message);
	globalThis.TS.store = { saveLinks: () => Promise.reject(new Error('disk full')) };
	links.toggle(0);
	await new Promise(setImmediate);
	assert.deepEqual(errors, ['disk full']);
	assert.equal(links.dirty, true);
	assert.equal(stateAt(0).state, 'linked');
	delete globalThis.TS.store;
});
