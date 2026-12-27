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
