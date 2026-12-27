// owns: plain link format and HTTP sidecar tests
// edit for: exact records, malformed recovery, file identity and atomic writes
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const linkFile = require('../link-file.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'translate-sync-links-'));
process.env.TS_ROOT = root;
const { server } = require('../server.js');
const plain = (value) => ({ ...value });
let base;

function listen() {
	return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
}

function close() {
	return new Promise((resolve) => { server.close(resolve); server.closeAllConnections?.(); });
}

test.before(async () => { base = await listen(); });
test.after(async () => { await close(); fs.rmSync(root, { recursive: true, force: true }); });

async function api(method, left, right, pairs, merge = false) {
	const options = method === 'POST' ? { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ left, right, pairs, merge }) } : {};
	const url = method === 'POST' ? `${base}/api/links` : `${base}/api/links?left=${encodeURIComponent(left)}&right=${encodeURIComponent(right)}`;
	const res = await fetch(url, options);
	return { status: res.status, data: await res.json() };
}

test('plain records preserve exact strings and require no escaping', () => {
	const grouped = JSON.parse('{"Cancel":["Annuler","Abandonner"],"__proto__":["x"],"  spaced  ":["\\t\\\\literal\\\""],"# header":["右"]}');
	const text = linkFile.format(grouped);
	assert.equal(text, 'Cancel\nAnnuler\n\nCancel\nAbandonner\n\n__proto__\nx\n\n  spaced  \n\t\\literal"\n\n# header\n右\n\n');
	assert.deepEqual(plain(linkFile.parse(text)), grouped);
	assert.deepEqual(plain(linkFile.parse('left\nright')), { left: ['right'] });
	assert.deepEqual(plain(linkFile.parse('left\r\nright\r\n\r\n')), { left: ['right'] });
});

test('extra lines in a block are dropped while the first pair and later blocks survive', () => {
	const text = '\nleft\nright\n\norphan\n\nthree\nlines\ninvalid\n\n\n  \n\t\n\nlast\nend';
	assert.deepEqual(plain(linkFile.parse(text)), { left: ['right'], three: ['lines'], '  ': ['\t'], last: ['end'] });
	assert.deepEqual(plain(linkFile.parse('a\nb\n\nc\nd\ntest wrong format, should skip/ remove broken part')), { a: ['b'], c: ['d'] });
	assert.deepEqual(plain(linkFile.parse('left\nright\n\nleft\nright\n\n')), { left: ['right'] });
	assert.equal(linkFile.format({ left: ['right', 'right', '', 'two\nlines'], 'bad\rkey': ['right'] }), 'left\nright\n\n');
	assert.equal(linkFile.format({}), '');
});

test('companion and legacy names are stable, ordered, distinct and bounded', () => {
	assert.equal(linkFile.companionPath('draft/example1/target-en.txt'), 'draft/example1/target-en.txt.links');
	assert.equal(linkFile.companionPath('b.txt'), 'b.txt.links');
	const name = linkFile.legacyName('a.txt', 'b.txt');
	assert.match(name, /^a\.txt--b\.txt--[a-f0-9]{64}\.txt$/);
	assert.equal(linkFile.legacyName('a.txt', 'b.txt'), name);
	assert.notEqual(linkFile.legacyName('b.txt', 'a.txt'), name);
	assert.notEqual(linkFile.legacyName('one/a.txt', 'b.txt'), linkFile.legacyName('two/a.txt', 'b.txt'));
	assert.ok(linkFile.legacyName(`${'x'.repeat(300)}.txt`, 'b.txt').length < 255);
	assert.ok(linkFile.legacyName('翻訳.txt', 'traduction.txt').startsWith('翻訳.txt--traduction.txt--'));
	assert.ok(Buffer.byteLength(linkFile.legacyName(`${'翻'.repeat(100)}.txt`, 'b.txt')) < 255);
});

test('HTTP companions store plain text beside the right file without modifying either source', async () => {
	fs.writeFileSync(path.join(root, 'a.txt'), 'Cancel\n');
	fs.writeFileSync(path.join(root, 'b.txt'), 'Annuler\n');
	const missing = await api('GET', 'a.txt', 'b.txt');
	assert.equal(missing.status, 200);
	assert.deepEqual(missing.data.pairs, {});
	assert.equal(missing.data.path, 'b.txt.links');
	assert.equal(fs.existsSync(path.join(root, missing.data.path)), false);
	const saved = await api('POST', './a.txt', 'b.txt', { Cancel: ['Annuler', 'Abandonner'] });
	assert.equal(saved.status, 200);
	assert.equal(saved.data.path, missing.data.path);
	assert.equal(fs.readFileSync(path.join(root, saved.data.path), 'utf8'), 'Cancel\nAnnuler\n\nCancel\nAbandonner\n\n');
	assert.deepEqual((await api('GET', 'a.txt', 'b.txt')).data.pairs, { Cancel: ['Annuler', 'Abandonner'] });
	assert.equal(fs.readFileSync(path.join(root, 'a.txt'), 'utf8'), 'Cancel\n');
	assert.equal(fs.readFileSync(path.join(root, 'b.txt'), 'utf8'), 'Annuler\n');
	assert.equal(fs.existsSync(path.join(root, '.translate-sync-links')), false);
	const other = await api('GET', 'a.txt', 'c.txt');
	assert.notEqual(other.data.path, saved.data.path);
	assert.deepEqual(other.data.pairs, {});
});

test('merges are serialized and full replacement can empty an existing file', async () => {
	await Promise.all([
		api('POST', 'merge-a', 'merge-b', { First: ['One'] }, true),
		api('POST', 'merge-a', 'merge-b', { Second: ['Two'] }, true),
	]);
	const merged = await api('GET', 'merge-a', 'merge-b');
	assert.deepEqual(merged.data.pairs, { First: ['One'], Second: ['Two'] });
	await api('POST', 'merge-a', 'merge-b', {});
	assert.deepEqual((await api('GET', 'merge-a', 'merge-b')).data.pairs, {});
	assert.equal(fs.existsSync(path.join(root, merged.data.path)), false);
});

function writeLegacy(left, right, grouped) {
	const dir = path.join(root, linkFile.LINK_DIR);
	fs.mkdirSync(dir, { recursive: true });
	const abs = path.join(dir, linkFile.legacyName(left, right));
	fs.writeFileSync(abs, linkFile.format(grouped));
	return abs;
}

test('saving prunes pairs whose strings left both files, keeping one-sided diverged hints', async () => {
	fs.writeFileSync(path.join(root, 'prune-a.txt'), 'Cancel\nKeepLeft\n');
	fs.writeFileSync(path.join(root, 'prune-b.txt'), 'Annuler\nKeepRight\n');
	const saved = await api('POST', 'prune-a.txt', 'prune-b.txt', {
		Cancel: ['Annuler'],
		KeepLeft: ['NoRight'],
		NoLeft: ['KeepRight'],
		Dead: ['Gone'],
	});
	const expected = { Cancel: ['Annuler'], KeepLeft: ['NoRight'], NoLeft: ['KeepRight'] };
	assert.deepEqual(saved.data.pairs, expected);
	assert.equal(fs.readFileSync(path.join(root, saved.data.path), 'utf8'), linkFile.format(expected));
	await api('POST', 'prune-a.txt', 'prune-b.txt', {});
	assert.equal(fs.existsSync(path.join(root, saved.data.path)), false);
});

test('a legacy system-folder file migrates into the companion and is deleted', async () => {
	fs.writeFileSync(path.join(root, 'mig-a.txt'), 'One\nTwo\n');
	fs.writeFileSync(path.join(root, 'mig-b.txt'), 'Un\nDeux\n');
	const legacy = writeLegacy('mig-a.txt', 'mig-b.txt', { One: ['Un'], Dead: ['Gone'] });
	const got = await api('GET', 'mig-a.txt', 'mig-b.txt');
	assert.deepEqual(got.data.pairs, { One: ['Un'] });
	assert.equal(got.data.path, 'mig-b.txt.links');
	assert.equal(fs.readFileSync(path.join(root, got.data.path), 'utf8'), 'One\nUn\n\n');
	assert.equal(fs.existsSync(legacy), false);
	assert.equal(fs.existsSync(path.join(root, linkFile.LINK_DIR)), false);
});

test('legacy pairs merge with an existing companion instead of being discarded', async () => {
	fs.writeFileSync(path.join(root, 'mig2-b.txt.links'), 'One\nUn\n\n');
	const legacy = writeLegacy('mig-a.txt', 'mig2-b.txt', { Two: ['Deux'] });
	const got = await api('GET', 'mig-a.txt', 'mig2-b.txt');
	assert.deepEqual(got.data.pairs, { One: ['Un'], Two: ['Deux'] });
	assert.equal(fs.readFileSync(path.join(root, 'mig2-b.txt.links'), 'utf8'), 'One\nUn\n\nTwo\nDeux\n\n');
	assert.equal(fs.existsSync(legacy), false);
});

test('invalid contexts and bodies are rejected without writing outside the root', async () => {
	assert.equal((await api('GET', '../outside', 'b.txt')).status, 403);
	assert.equal((await api('GET', '', 'b.txt')).status, 400);
	assert.equal((await api('POST', 'a.txt', 'b.txt', [])).status, 400);
	const res = await fetch(`${base}/api/links`, { method: 'POST', body: '{broken' });
	assert.equal(res.status, 400);
});
