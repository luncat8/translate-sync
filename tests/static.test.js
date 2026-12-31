// owns: static-serving regression tests tying index.html scripts to the server allowlist
// edit for: script load list, static file serving
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { server } = require('../server.js');

function listen(instance) {
	return new Promise((resolve) => instance.listen(0, '127.0.0.1', () => resolve(instance.address().port)));
}

function close(instance) {
	return new Promise((resolve) => {
		instance.close(resolve);
		instance.closeAllConnections?.();
	});
}

test('every script and stylesheet referenced by index.html is served', async (t) => {
	const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
	const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
	assert.ok(refs.length > 0);
	const port = await listen(server);
	t.after(() => close(server));
	for (const ref of refs) {
		const res = await fetch(`http://127.0.0.1:${port}/${ref}`);
		assert.equal(res.status, 200, `${ref} returned ${res.status}`);
		await res.text();
	}
});

test('links.js loads before editor.js, which paints link buttons at init', () => {
	const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
	assert.ok(html.indexOf('links.js') < html.indexOf('editor.js'));
});

// Classic scripts share one top-level scope in the browser, so a duplicate `const TS`
// is a SyntaxError that silently kills every later file. Node module scopes cannot see
// that; compiling the concatenated load list as one script can.
test('index.html scripts compile together in a shared browser scope', () => {
	const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
	const names = [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
	assert.ok(names.length > 3);
	const code = names.map((name) => fs.readFileSync(path.join(__dirname, '..', name), 'utf8')).join('\n;\n');
	assert.doesNotThrow(() => new vm.Script(code, { filename: names.join('+') }));
});

test('llm-ui.js and gui-test.js load before main.js, which wires them at init', () => {
	const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
	const names = [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
	assert.equal(names.at(-1), 'main.js');
	for (const name of ['llm.js', 'agent.js', 'gui-test.js', 'llm-ui.js']) {
		assert.ok(names.indexOf(name) < names.indexOf('main.js'), `${name} must load before main.js`);
	}
});

test('both prompt fields live in drawers that start closed', () => {
	const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
	for (const [drawerId, fieldId, panelEnd] of [['walkPromptDrawer', 'walkPrompt', 'id="searchBar"'], ['llmPromptDrawer', 'llmPrompt', 'id="walkPanel"']]) {
		const panel = html.slice(html.indexOf('id="llmPanel"'), html.indexOf(panelEnd));
		const drawer = new RegExp(`<details id="${drawerId}"([^>]*)>`).exec(panel);
		assert.ok(drawer, `the ${drawerId} is missing`);
		assert.ok(!/\bopen\b/.test(drawer[1]), `${drawerId} starts expanded`);
		assert.ok(panel.indexOf(`id="${drawerId}"`) < panel.indexOf(`id="${fieldId}"`), `#${fieldId} is outside its drawer`);
	}
});

test('every element id the scripts look up exists in index.html', () => {
	const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
	const ids = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
	const names = [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
	assert.ok(ids.size > 20);
	for (const name of names) {
		const src = fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
		const lookups = [...src.matchAll(/\$'?\(\s*'([A-Za-z0-9_]+)'/g), ...src.matchAll(/getElementById\('([A-Za-z0-9_]+)'\)/g)];
		for (const m of lookups) assert.ok(ids.has(m[1]), `${name} looks up #${m[1]}, which index.html does not define`);
	}
});
