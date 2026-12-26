// owns: discrete wheel scrolling regressions for the paired editor
// edit for: notch direction, partial rows, wheel modes and native scrolling
const test = require('node:test');
const assert = require('node:assert/strict');

globalThis.TS = { state: { left: { lines: Array(40).fill('') }, right: { lines: [] }, settings: { discrete: true } } };
require('../editor.js');
const ed = globalThis.TS.editor;
let top = 0;
let renders = 0;

function reset(position = 660) {
	ed.prefix = Array.from({ length: 41 }, (_, i) => i * 22);
	ed.prefixDirty = false;
	ed.scrollEl = {
		clientHeight: 66,
		scrollHeight: 880,
		get scrollTop() { return top; },
		set scrollTop(value) { top = Math.max(0, Math.min(value, this.scrollHeight - this.clientHeight)); },
	};
	ed.scrollEl.scrollTop = position;
	ed.render = () => { renders++; };
	globalThis.TS.state.settings.discrete = true;
	renders = 0;
}

function wheel(deltaY, options = {}) {
	const event = { deltaY, deltaX: 0, deltaMode: 0, cancelable: true, prevented: false, ...options };
	event.preventDefault = () => { event.prevented = true; };
	ed.wheel(event);
	return event;
}

test('a normal notch scrolls down exactly one row in either panel', () => {
	reset();
	assert.equal(wheel(120).prevented, true);
	assert.equal(ed.scrollEl.scrollTop, 682);
	assert.equal(renders, 1);
	wheel(-120);
	assert.equal(ed.scrollEl.scrollTop, 660);
});

test('zero deltas and horizontal or zoom gestures do not scroll vertically', () => {
	reset(665);
	assert.equal(wheel(0).prevented, false);
	assert.equal(ed.scrollEl.scrollTop, 665);
	wheel(3, { deltaX: 20 });
	wheel(120, { ctrlKey: true });
	wheel(120, { metaKey: true });
	assert.equal(ed.scrollEl.scrollTop, 665);
	assert.equal(renders, 0);
});

test('scrolling up from a partial row aligns it before moving to the previous row', () => {
	reset(665);
	wheel(-120);
	assert.equal(ed.scrollEl.scrollTop, 660);
	wheel(-120);
	assert.equal(ed.scrollEl.scrollTop, 638);
	reset(665);
	wheel(120);
	assert.equal(ed.scrollEl.scrollTop, 682);
});

test('line, page and multi-notch pixel deltas are respected', () => {
	reset();
	wheel(3, { deltaMode: 1 });
	assert.equal(ed.scrollEl.scrollTop, 726);
	reset();
	wheel(240);
	assert.equal(ed.scrollEl.scrollTop, 704);
	reset();
	wheel(1, { deltaMode: 2 });
	assert.equal(ed.scrollEl.scrollTop, 726);
	wheel(-1, { deltaMode: 2 });
	assert.equal(ed.scrollEl.scrollTop, 660);
});

test('discrete scrolling clamps at the end and leaves native scrolling alone when disabled', () => {
	reset(814);
	wheel(120);
	assert.equal(ed.scrollEl.scrollTop, 814);
	wheel(-120);
	assert.equal(ed.scrollEl.scrollTop, 792);
	reset();
	globalThis.TS.state.settings.discrete = false;
	assert.equal(wheel(120).prevented, false);
	assert.equal(ed.scrollEl.scrollTop, 660);
	assert.equal(renders, 0);
});
