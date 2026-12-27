// owns: browser-level checks for in-panel search — Ctrl+F, active panel, Next/Enter, Esc
// edit for: search bar wiring, panel switching, scroll-into-view and match selection
const test = require('node:test');
const assert = require('node:assert/strict');
const { jsdom, listen, close, boot } = require('./dom-harness.js');

test('Ctrl+F searches the last-interacted panel, Next moves and scrolls, switching panels retargets', { timeout: 30000 }, async (t) => {
	if (!jsdom) return t.skip('jsdom is not installed (npm i --no-save jsdom)');
	const { server } = require('../server.js');
	const port = await listen(server);
	t.after(() => close(server));
	const names = ['core', 'store', 'links', 'edits', 'editor', 'llm', 'agent', 'guiTest', 'llmUI', 'search'];
	const { dom, win, TS, problems } = await boot(port, names);
	t.after(() => dom.window.close());
	const $ = (id) => win.document.getElementById(id);
	for (const name of names) assert.ok(TS?.[name], `${name} did not register on TS`);
	assert.equal(TS.guiTest.fill(true), true, 'the GUI fixture did not fill');

	// the fixture leaves the caret on the left panel: that panel is the search target
	const open = new win.KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true });
	win.document.dispatchEvent(open);
	assert.equal(open.defaultPrevented, true, 'Ctrl+F was not claimed (browser find would open)');
	assert.equal($('searchBar').hidden, false, 'the search bar did not open');
	assert.equal(win.document.activeElement, $('searchInput'), 'the search field did not take focus');
	assert.equal($('searchSide').textContent, 'Left panel');

	const input = $('searchInput');
	input.value = 'gamma';
	input.dispatchEvent(new win.Event('input', { bubbles: true }));
	const found = { ...TS.search.current };
	assert.equal(found.side, 'left');
	assert.ok(found.line >= 350, `first match jumped backwards to line ${found.line + 1}`);
	assert.match($('searchCount').textContent, /^[1-9]\d*\/[1-9]\d*$/);
	assert.equal(TS.state.activeLine, found.line, 'the found row did not become active');
	assert.equal(TS.state.activeSide, 'left');
	const foundRow = TS.editor.rowEl(found.line);
	assert.ok(foundRow, 'the found row was not scrolled into view and rendered');
	assert.ok(foundRow._cL._searchKey, 'the found row carries no search highlight');
	assert.equal(foundRow._taL.value.slice(found.start, found.end).toLowerCase(), 'gamma');

	// Next button and Enter in the field both move to the following match and wrap the count
	$('btnSearchNext').click();
	const next = { ...TS.search.current };
	assert.ok(next.line > found.line || (next.line === found.line && next.start > found.start), 'Next did not advance');
	assert.equal(win.document.activeElement, input, 'Next stole focus from the search field');
	input.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
	const afterEnter = { ...TS.search.current };
	assert.ok(afterEnter.line > next.line || (afterEnter.line === next.line && afterEnter.start > next.start), 'Enter did not advance');

	// interacting with the right panel makes it the target; Next lands after that click point
	TS.editor.focusCell(10, 'right', 0);
	assert.equal($('searchSide').textContent, 'Right panel');
	assert.equal(TS.search.current, null, 'the old panel match survived the switch');
	$('btnSearchNext').click();
	const right = { ...TS.search.current };
	assert.equal(right.side, 'right');
	assert.ok(right.line >= 10, `right-panel match jumped backwards to line ${right.line + 1}`);
	assert.equal(TS.state.activeSide, 'right');
	assert.equal(TS.state.activeLine, right.line);
	assert.ok(TS.editor.rowEl(right.line), 'the right-panel found row was not rendered');

	// no-match queries say so instead of moving
	input.value = 'no-such-text-anywhere';
	input.dispatchEvent(new win.Event('input', { bubbles: true }));
	assert.equal($('searchCount').textContent, '0/0');
	assert.equal(TS.search.current, null);
	assert.equal($('btnSearchNext').disabled, true);

	// Esc closes and puts the caret back in the panel on the last found text
	input.value = 'gamma';
	input.dispatchEvent(new win.Event('input', { bubbles: true }));
	const last = { ...TS.search.current };
	win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
	assert.equal($('searchBar').hidden, true, 'Esc did not close the search bar');
	assert.equal(TS.search.current, null);
	const ta = TS.editor.rowEl(last.line)?._taR;
	assert.equal(win.document.activeElement, ta, 'Esc did not return focus to the found cell');
	assert.equal(ta.selectionStart, last.start, 'the found text was not selected on close');
	assert.equal(ta.selectionEnd, last.end);
	assert.deepEqual(problems, []);
});
