// owns: discrete wheel scrolling regressions for the paired editor
// edit for: notch distance, sub-row accumulation, wheel modes and native fallback
const test = require('node:test');
const assert = require('node:assert/strict');

globalThis.TS = { state: { left: { lines: Array(40).fill('') }, right: { lines: [] }, settings: { discrete: true } } };
require('../editor.js');
const ed = globalThis.TS.editor;
let top = 0;
let renders = 0;

// 40 rows of 22px, a 66px viewport: the last row top (858) is beyond the last scroll position (814).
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
	ed.wheelRest = 0;
	globalThis.TS.state.settings.discrete = true;
	renders = 0;
}

function wheel(deltaY, options = {}) {
	const event = { deltaY, deltaX: 0, deltaMode: 0, cancelable: true, prevented: false, ...options };
	event.preventDefault = () => { event.prevented = true; };
	ed.wheel(event);
	return event;
}

test('a wheel notch moves the rows its pixel travel covers', () => {
	reset();
	assert.equal(wheel(120).prevented, true);
	assert.equal(ed.scrollEl.scrollTop, 770);
	wheel(-120);
	assert.equal(ed.scrollEl.scrollTop, 660);
});

test('sub-row travel accumulates instead of jumping a row per event', () => {
	reset();
	assert.equal(wheel(10).prevented, true);
	assert.equal(ed.scrollEl.scrollTop, 660);
	wheel(10);
	assert.equal(ed.scrollEl.scrollTop, 660);
	wheel(10);
	assert.equal(ed.scrollEl.scrollTop, 682);
	assert.equal(ed.scrollEl.scrollTop - 660, 22);
});

test('a reversed gesture spends its own travel, not the leftover of the previous one', () => {
	reset(660);
	wheel(120);
	wheel(-60);
	assert.equal(ed.scrollEl.scrollTop, 726);
	wheel(60);
	assert.equal(ed.scrollEl.scrollTop, 770);
});

test('scrolling up from a partial row aligns it before moving to the previous row', () => {
	reset(665);
	wheel(-22);
	assert.equal(ed.scrollEl.scrollTop, 660);
	wheel(-120);
	assert.equal(ed.scrollEl.scrollTop, 550);
});

test('line and page deltas use the row height and the viewport', () => {
	reset();
	wheel(3, { deltaMode: 1 });
	assert.equal(ed.scrollEl.scrollTop, 726);
	reset();
	wheel(1, { deltaMode: 2 });
	assert.equal(ed.scrollEl.scrollTop, 726);
});

test('horizontal, zoom and empty gestures stay native', () => {
	reset(665);
	assert.equal(wheel(0).prevented, false);
	assert.equal(ed.scrollEl.scrollTop, 665);
	wheel(3, { deltaX: 20 });
	wheel(120, { ctrlKey: true });
	wheel(120, { metaKey: true });
	assert.equal(ed.scrollEl.scrollTop, 665);
});

test('a jump the browser clamps away falls back to native scrolling', () => {
	reset(814);
	assert.equal(wheel(120).prevented, false);
	assert.equal(ed.scrollEl.scrollTop, 814);
});

test('the wheel handler leaves painting to the scroll listener', () => {
	reset();
	wheel(120);
	wheel(120);
	assert.equal(renders, 0);
});

test('discrete scrolling off leaves native scrolling alone and forgets the remainder', () => {
	reset();
	globalThis.TS.state.settings.discrete = false;
	assert.equal(wheel(120).prevented, false);
	assert.equal(ed.scrollEl.scrollTop, 660);
	assert.equal(ed.wheelRest, 0);
});
