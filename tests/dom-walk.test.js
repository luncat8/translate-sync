// owns: browser-level smoke for the walker — real scripts, real DOM, stubbed chat
// edit for: walk UI wiring, row repaint after an applied step, per-row revert
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

let jsdom = null;
try {
	jsdom = require('jsdom');
} catch {
	jsdom = null;
}

function listen(instance) {
	if (instance.listening) return Promise.resolve(instance.address().port);
	return new Promise((resolve) => instance.listen(0, '127.0.0.1', () => resolve(instance.address().port)));
}

function close(instance) {
	return new Promise((resolve) => {
		instance.close(resolve);
		instance.closeAllConnections?.();
	});
}

// jsdom has no canvas metrics, no client rects and no fetch; the app needs all three shapes.
function polyfill(window) {
	window.fetch = (input, init) => globalThis.fetch(new window.URL(input, window.location.href).href, init);
	window.HTMLCanvasElement.prototype.getContext = () => ({
		font: '',
		letterSpacing: '',
		measureText: (text) => ({ width: String(text).length * 7.8 }),
	});
	window.Range.prototype.getClientRects = () => Object.assign([], { item: () => null });
	window.Range.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, width: 0, height: 0 });
}

test('the walk updates the rendered rows and revertRun restores them', { timeout: 30000 }, async (t) => {
	if (!jsdom) return t.skip('jsdom is not installed (npm i --no-save jsdom)');
	const { JSDOM, VirtualConsole } = jsdom;
	const { server } = require('../server.js');
	const port = await listen(server);
	t.after(() => close(server));
	const problems = [];
	const console_ = new VirtualConsole();
	console_.on('jsdomError', (error) => problems.push(error.message));
	const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
	const dom = await JSDOM.fromURL(`http://127.0.0.1:${port}/`, {
		runScripts: 'dangerously',
		resources: 'usable',
		virtualConsole: console_,
		beforeParse: polyfill,
	});
	t.after(() => dom.window.close());
	const win = dom.window;
	const names = ['core', 'store', 'links', 'edits', 'editor', 'llm', 'agent', 'guiTest', 'llmUI'];
	let TS = null;
	for (let i = 0; i < 100; i++) {
		TS = win.TS;
		if (TS && names.every((name) => TS[name])) break;
		await sleep(50);
	}
	for (const name of names) assert.ok(TS?.[name], `${name} did not register on TS`);
	assert.equal(TS.guiTest.fill(true), true, 'the GUI fixture did not fill');
	assert.equal(TS.state.left.lines.length, 600, 'the fixture is not 600 lines');
	TS.state.left.path = 'l.txt';
	TS.state.right.path = 'r.txt';
	TS.store.saveAgentCursor(0, 0);
	TS.editor.setLines('left', ['a1', 'a2', 'a3', 'a4'], { record: false });
	TS.editor.setLines('right', ['r1', 'r2', 'r3', 'r4'], { record: false });
	const send = win.document.getElementById('chkSendLLM');
	send.checked = true;
	send.dispatchEvent(new win.Event('change', { bubbles: true }));
	assert.equal(win.document.getElementById('walkPanel').hidden, false, 'walk panel stayed hidden');
	assert.ok(TS.llmUI.walkNote === '', 'walk note is not a string before the first run');

	const writes = [];
	const realApi = TS.api;
	TS.api = Object.assign({}, realApi, {
		async write(path, text) { writes.push({ path, text }); return { path, size: text.length }; },
		async gitStatus() { return { repo: false }; },
	});
	TS.state.settings.agentCheckpoint = false;
	const answers = [
		'consumed: 1\nreplaced: 1\nproduced: 1\nsupersedes:\n\tr1\nright:\n\tR1',
		'consumed: 1\nreplaced: 0\nproduced: 1\nright:\n\tsplit-off',
		'consumed: 1\nreplaced: 1\nproduced: 1\nsupersedes:\n\tr2\nright:\n\tR2',
		'thinking out loud\nconsumed: 1\nreplaced: 1\nproduced: 1\nsupersedes:\n\tr3\nright:\n\tR3',
	];
	let calls = 0;
	TS.llm.chat = async (request) => ({ text: answers[calls++], request, response: {} });
	TS.llm.effortKnobs = () => ({});
	TS.agent.start(0);
	for (let i = 0; i < 200 && TS.agent.state.running; i++) await new Promise((resolve) => setTimeout(resolve, 5));
	assert.equal(TS.agent.state.running, false, 'the walk did not end');
	assert.deepEqual(TS.state.right.lines, ['R1', 'split-off', 'R2', 'R3', 'r4']);
	TS.editor.scrollToLine(0);
	await sleep(50);
	const shown = [0, 1, 2, 3].map((i) => TS.editor.rowEl(i)?._taR.value);
	assert.deepEqual(shown, ['R1', 'split-off', 'R2', 'R3'], 'the DOM did not follow the buffer');
	assert.equal(calls, 4);
	assert.match(TS.agent.state.log.join('\n'), /line 2 -> 2 fill \(1\/0\/1\)/);
	assert.ok(writes.some((entry) => entry.path === 'r.txt' && entry.text.includes('split-off')), 'the run did not save the translation');
	assert.equal(TS.state.right.dirty, false, 'a saved buffer still claims unsaved work');
	assert.match(TS.agent.state.log.join('\n'), /source exhausted/);
	assert.match(win.document.getElementById('status').textContent, /untranslated trailing rows/);
	assert.equal(win.document.getElementById('btnWalkStart').hidden, false);
	assert.equal(win.document.getElementById('btnWalkStop').hidden, true);
	assert.equal(win.document.getElementById('walkLog').textContent, TS.agent.state.log.join('\n'));

	TS.agent.revertRun();
	assert.deepEqual(TS.state.right.lines, ['r1', 'r2', 'r3', 'r4']);
	assert.deepEqual([0, 1, 2].map((i) => TS.editor.rowEl(i)?._taR.value), ['r1', 'r2', 'r3'], 'revert left the DOM behind');
	assert.deepEqual(problems, []);
});
