// owns: project companion format tests and its endpoints through the real server
// edit for: what a project file must survive, endpoint validation
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const projectFile = require('../project-file.js');
globalThis.TS ||= {};
require('../core.js');
const { server, ROOT } = require('../server.js');

const SNAPSHOT = {
	version: 1,
	source: 'draft/example1/source.txt',
	target: 'draft/example1/target-en.txt',
	view: { line: 12, side: 'right', caret: { left: 3, right: 42 } },
	positions: { 'draft\\example1\\source.txt': { line: 12, offset: 3 }, '': { line: 1 }, '../escape/x': { line: 2 } },
	cursor: { 'draft/example1/source.txt\0draft/example1/target-en.txt': { leftIndex: 12, rightIndex: 11 } },
	links: { 'Один говорит.': ['One says.', 'One speaks.'], bad: 'not an array', '': ['x'] },
	settings: { wrap: true, agentEffort: 'low', reasoningProbe: { big: 'blob' } },
};

function listen(instance) {
	return new Promise((resolve) => instance.listen(0, '127.0.0.1', () => resolve(instance.address().port)));
}

function close(instance) {
	return new Promise((resolve) => {
		instance.close(resolve);
		instance.closeAllConnections?.();
	});
}

async function send(url, options) {
	const res = await fetch(url, options);
	const text = await res.text();
	let data = null;
	try { data = JSON.parse(text); } catch { data = { raw: text }; }
	return { status: res.status, data };
}

test('a project path is the companion of the source', () => {
	assert.equal(projectFile.projectPath('draft/example1/source.txt'), 'draft/example1/source.txt.sync');
	assert.equal(projectFile.isProjectPath('draft/example1/source.txt.SYNC'), true);
	assert.equal(projectFile.isProjectPath('draft/example1/source.txt'), false);
});

test('serialize writes a readable file that deserialize reads back the same', () => {
	const text = projectFile.serialize(SNAPSHOT);
	assert.match(text, /"source": "draft\/example1\/source.txt"/);
	assert.equal(text.endsWith('\n'), true);
	const read = projectFile.deserialize(text);
	assert.equal(read.source, 'draft/example1/source.txt');
	assert.deepEqual(read.view, { line: 12, side: 'right', caret: { left: 3, right: 42 } });
	// separators are unified, junk keys (empty, escaping) dropped
	assert.deepEqual(Object.keys(read.positions), ['draft/example1/source.txt']);
	// a NUL-keyed cursor map becomes an entry a human can edit
	assert.deepEqual(read.cursor, [{ source: 'draft/example1/source.txt', target: 'draft/example1/target-en.txt', leftIndex: 12, rightIndex: 11 }]);
	// links are a reference to the target's companion, never the pairs themselves
	assert.equal(read.links, 'draft/example1/target-en.txt.links');
	assert.doesNotMatch(text, /One says/);
	assert.deepEqual(read.settings, { wrap: true, agentEffort: 'low' });
});

test('a cursor written by one writer keeps the other writer\'s pair', () => {
	const stored = [
		{ source: 'a.txt', target: 'b.txt', leftIndex: 9, rightIndex: 9 },
		{ source: 'c.txt', target: 'd.txt', leftIndex: 3, rightIndex: 2 },
	];
	const incoming = [{ source: 'a.txt', target: 'b.txt', leftIndex: 12, rightIndex: 11 }];
	assert.deepEqual(projectFile.mergeCursors(stored, incoming), [incoming[0], stored[1]]);
	assert.deepEqual(projectFile.mergeCursors(null, incoming), incoming);
});

test('a damaged or foreign document is not a project file', () => {
	assert.equal(projectFile.deserialize('{not json'), null);
	assert.equal(projectFile.deserialize(''), null);
	assert.equal(projectFile.deserialize(JSON.stringify({ ...SNAPSHOT, version: 2 })), null);
	assert.equal(projectFile.deserialize(JSON.stringify({ version: 1, source: 'a.txt' })), null);
	assert.equal(projectFile.deserialize(JSON.stringify({ version: 1, source: '/etc/passwd', target: 'b.txt' })), null);
	assert.equal(projectFile.serialize({ version: 1 }), '');
});

test('the project endpoints round-trip through a pasted path, and read says when nothing is saved', async (t) => {
	const dir = `draft/.project-test-${process.pid}`;
	const source = `${dir}/source.txt`;
	t.after(() => fs.rmSync(path.join(ROOT, dir), { recursive: true, force: true }));
	const port = await listen(server);
	t.after(() => close(server));
	const app = `http://127.0.0.1:${port}`;

	const empty = await send(`${app}/api/project?source=${encodeURIComponent('C:\\Copy\\translate-sync\\' + source)}`);
	assert.equal(empty.status, 200, JSON.stringify(empty.data));
	assert.equal(empty.data.path, `${source}.sync`);
	assert.equal(empty.data.snapshot, null);

	const written = await send(`${app}/api/project`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ source: `"C:\\Copy\\translate-sync\\${source.replace(/\//g, '\\')}"`, snapshot: SNAPSHOT }),
	});
	assert.equal(written.status, 200, JSON.stringify(written.data));
	assert.equal(written.data.path, `${source}.sync`);

	const readBack = await send(`${app}/api/project?source=${encodeURIComponent(`${source}.sync`)}`);
	assert.equal(readBack.status, 200);
	assert.equal(readBack.data.path, `${source}.sync`);
	assert.equal(readBack.data.snapshot.target, 'draft/example1/target-en.txt');

	const rejected = await send(`${app}/api/project`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ source, snapshot: { version: 7 } }),
	});
	assert.equal(rejected.status, 400);
});
