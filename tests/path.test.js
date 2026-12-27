// owns: pasted-path normalization in core and how the file API resolves it to the root
// edit for: accepted path spellings, root trimming, read/list/write confinement
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
globalThis.TS ||= {};
require('../core.js');
const core = globalThis.TS.core;
const { server, ROOT } = require('../server.js');

const WIN_ROOT = 'C:\\Users\\ida\\Documents\\text\\translate-sync';
const POSIX_ROOT = '/home/ida/text/translate-sync';

function listen(instance) {
	return new Promise((resolve) => instance.listen(0, '127.0.0.1', () => resolve(instance.address().port)));
}

async function send(url, options) {
	const res = await fetch(url, options);
	const text = await res.text();
	let data = null;
	try { data = JSON.parse(text); } catch { data = { raw: text }; }
	return { status: res.status, data };
}

function close(instance) {
	return new Promise((resolve) => {
		instance.close(resolve);
		instance.closeAllConnections?.();
	});
}

test('a quoted Windows paste is trimmed at the root folder name', () => {
	assert.deepEqual(core.relPathCandidates('"C:\\Text\\translate-sync\\draft\\example1\\target-en.txt"', WIN_ROOT), ['draft/example1/target-en.txt']);
	assert.deepEqual(core.relPathCandidates('‘C:/Text/translate-sync/draft/example1/target-en.txt’', WIN_ROOT), ['draft/example1/target-en.txt']);
	// another machine, same folder name: the exact prefix does not match, the name does
	assert.deepEqual(core.relPathCandidates(WIN_ROOT + '\\draft\\example1\\source.txt', 'D:\\Work\\translate-sync\\'), ['draft/example1/source.txt']);
});

test('absolute POSIX, file:// and UNC spellings trim to the root', () => {
	assert.deepEqual(core.relPathCandidates('/home/ida/text/translate-sync/draft/example1/source.txt', POSIX_ROOT), ['draft/example1/source.txt']);
	assert.deepEqual(core.relPathCandidates('file:///home/ida/text/translate-sync/draft/example1/target%20en.txt', POSIX_ROOT), ['draft/example1/target en.txt']);
	assert.deepEqual(core.relPathCandidates('\\\\wsl.localhost\\Ubuntu\\home\\ida\\text\\translate-sync\\draft\\a.txt', POSIX_ROOT), ['draft/a.txt']);
	assert.deepEqual(core.relPathCandidates(POSIX_ROOT, POSIX_ROOT), []);
});

test('a relative path is kept, only separators and ./ cleaned', () => {
	assert.deepEqual(core.relPathCandidates('draft\\example1\\target-en.txt', WIN_ROOT), ['draft/example1/target-en.txt']);
	assert.deepEqual(core.relPathCandidates('./draft/example1/', WIN_ROOT), ['draft/example1']);
	assert.deepEqual(core.relPathCandidates('  draft/a.txt  ', WIN_ROOT), ['draft/a.txt']);
	// the root folder may also appear inside a relative paste: both readings are offered
	assert.deepEqual(core.relPathCandidates('translate-sync/draft/a.txt', WIN_ROOT), ['translate-sync/draft/a.txt', 'draft/a.txt']);
});

test('an absolute path outside the root offers nothing', () => {
	assert.deepEqual(core.relPathCandidates('C:\\Windows\\notepad.exe', WIN_ROOT), []);
	assert.deepEqual(core.relPathCandidates('/etc/passwd', POSIX_ROOT), []);
});

test('read resolves a pasted absolute path to the root-relative file', async (t) => {
	const port = await listen(server);
	t.after(() => close(server));
	const app = `http://127.0.0.1:${port}`;
	const pasted = `\\\\srv\\share${path.sep}Text${path.sep}translate-sync${path.sep}draft\\example1\\source.txt`;
	const found = await send(`${app}/api/read?path=${encodeURIComponent(pasted)}`);
	assert.equal(found.status, 200, JSON.stringify(found.data));
	assert.equal(found.data.path, 'draft/example1/source.txt');
	assert.ok(found.data.text.length > 0);
});

test('read refuses an absolute path outside the root and a missing relative one', async (t) => {
	const port = await listen(server);
	t.after(() => close(server));
	const app = `http://127.0.0.1:${port}`;
	const outside = await send(`${app}/api/read?path=${encodeURIComponent('/etc/passwd')}`);
	assert.equal(outside.status, 403);
	assert.match(outside.data.error, /outside the root/);
	const missing = await send(`${app}/api/read?path=${encodeURIComponent('draft/example1/nope.txt')}`);
	assert.equal(missing.status, 404);
});

test('list accepts a pasted absolute directory', async (t) => {
	const port = await listen(server);
	t.after(() => close(server));
	const app = `http://127.0.0.1:${port}`;
	const listed = await send(`${app}/api/list?dir=${encodeURIComponent(`${ROOT}\\draft\\example1`)}`);
	assert.equal(listed.status, 200, JSON.stringify(listed.data));
	assert.equal(listed.data.dir, 'draft/example1');
	assert.ok(listed.data.entries.some((entry) => entry.name === 'source.txt'));
	assert.ok(listed.data.root);
});

test('write creates the trimmed path and reports it back', async (t) => {
	const dir = `draft/.path-test-${process.pid}`;
	const scratch = path.join(ROOT, '.path-test-marker');
	t.after(() => {
		fs.rmSync(path.join(ROOT, dir), { recursive: true, force: true });
		fs.rmSync(scratch, { force: true });
	});
	const port = await listen(server);
	t.after(() => close(server));
	const app = `http://127.0.0.1:${port}`;
	const pasted = `"C:\\Someone\\Else\\translate-sync\\${dir}\\target-en.txt"`;
	const written = await send(`${app}/api/write`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ path: pasted, text: 'hello\n' }),
	});
	assert.equal(written.status, 200, JSON.stringify(written.data));
	assert.equal(written.data.path, `${dir}/target-en.txt`);
	assert.equal(fs.readFileSync(path.join(ROOT, dir, 'target-en.txt'), 'utf8'), 'hello\n');
	const refused = await send(`${app}/api/write`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ path: 'C:\\Windows\\system32\\evil.txt', text: 'x' }),
	});
	assert.equal(refused.status, 403);
});
