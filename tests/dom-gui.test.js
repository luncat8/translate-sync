// owns: browser-level check that the GUI test results panel costs no space until it has results
// edit for: results panel visibility, the run that fills it
const test = require('node:test');
const assert = require('node:assert/strict');
const { jsdom, listen, close, boot } = require('./dom-harness.js');

test('the GUI test results panel is hidden and empty until a run fills it', { timeout: 60000 }, async (t) => {
	if (!jsdom) return t.skip('jsdom is not installed (npm i --no-save jsdom)');
	const { server } = require('../server.js');
	const port = await listen(server);
	t.after(() => close(server));
	const { dom, TS } = await boot(port, ['core', 'editor', 'guiTest']);
	t.after(() => dom.window.close());
	const doc = dom.window.document;
	const panel = doc.getElementById('testPanel');
	const results = doc.getElementById('testResults');
	assert.equal(panel.hidden, true, 'the empty results panel takes space at boot');
	assert.equal(panel.open, false, 'the empty results panel is expanded at boot');
	assert.equal(results.textContent, '', 'the results panel starts with text');
	await TS.guiTest.run();
	assert.equal(panel.hidden, false, 'the panel stayed hidden after a run');
	assert.equal(panel.open, true, 'the panel stayed collapsed after a run');
	assert.match(results.textContent, /^PASS /, 'the panel does not show the first check');
	assert.ok(results.textContent.split('\n').length > 5, 'the panel is missing later checks');
});
