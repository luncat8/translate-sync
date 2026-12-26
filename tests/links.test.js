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

function reset(left, right) {
	globalThis.TS.state.left.lines = [...left];
	globalThis.TS.state.right.lines = [...right];
	links.clear();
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
