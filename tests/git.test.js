// owns: temporary-repository tests for git.js (run: node --test tests/git.test.js)
// edit for: Git status, revisions, rename handling, path safety and per-file commits
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { GitService, parseRevisions } = require('../git.js');

function git(root, ...args) {
	return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
}

function fixture(t) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'translate-sync-git-'));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const write = async (abs, text) => {
		await fs.promises.mkdir(path.dirname(abs), { recursive: true });
		await fs.promises.writeFile(abs, text, 'utf8');
	};
	return { root, service: new GitService(root, write), write };
}

async function initialized(t) {
	const value = fixture(t);
	await value.service.init();
	return value;
}

test('status, init, commit, revisions, show and no-op commit', async (t) => {
	const { root, service } = fixture(t);
	assert.deepEqual(await service.status(), { git: true, repo: false, root });
	await service.init();
	assert.equal((await service.status()).repo, true);
	assert.equal(git(root, 'config', '--get', 'user.name'), 'translate-sync');
	const first = await service.commit('a.txt', 'first', 'one\n');
	assert.match(first.rev, /^[0-9a-f]{40}$/);
	assert.equal(first.noop, false);
	let history = await service.revisions('a.txt');
	assert.equal(history.repo, true);
	assert.equal(history.revisions.length, 1);
	assert.equal(history.revisions[0].path, 'a.txt');
	assert.equal(history.revisions[0].subject, 'first');
	assert.equal((await service.show('a.txt', first.rev)).text, 'one\n');
	const second = await service.commit('a.txt', 'second', 'two\n');
	history = await service.revisions('a.txt');
	assert.equal(history.revisions.length, 2);
	assert.equal((await service.show('a.txt', first.rev)).text, 'one\n');
	assert.equal((await service.show('a.txt', second.rev)).text, 'two\n');
	const noop = await service.commit('a.txt', 'noop', 'two\n');
	assert.equal(noop.noop, true);
	assert.equal(noop.rev, second.rev);
});

test('commit saves and commits only the requested file', async (t) => {
	const { root, service, write } = await initialized(t);
	await service.commit('a.txt', 'initial a', 'a1\n');
	await service.commit('b.txt', 'initial b', 'b1\n');
	await write(path.join(root, 'b.txt'), 'b2 staged\n');
	git(root, 'add', '--', 'b.txt');
	const result = await service.commit('a.txt', 'only a', 'a2\n');
	assert.equal(result.noop, false);
	assert.equal(git(root, 'show', 'HEAD:a.txt'), 'a2');
	assert.equal(git(root, 'show', 'HEAD:b.txt'), 'b1');
	assert.equal(git(root, 'diff', '--cached', '--name-only'), 'b.txt');
});

test('followed rename history reads the path at each revision', async (t) => {
	const { root, service } = await initialized(t);
	const first = await service.commit('old.txt', 'initial', 'one\n');
	git(root, 'mv', 'old.txt', 'new.txt');
	git(root, 'commit', '-m', 'rename');
	const renamed = git(root, 'rev-parse', 'HEAD');
	const last = await service.commit('new.txt', 'after rename', 'one\ntwo\n');
	const history = await service.revisions('new.txt');
	assert.deepEqual(history.revisions.map((entry) => entry.rev), [last.rev, renamed, first.rev]);
	assert.deepEqual(history.revisions.map((entry) => entry.path), ['new.txt', 'new.txt', 'old.txt']);
	assert.equal((await service.show('new.txt', first.rev)).text, 'one\n');
	assert.equal((await service.show('new.txt', renamed)).text, 'one\n');
	assert.equal((await service.show('new.txt', last.rev)).text, 'one\ntwo\n');
});

test('paths and revisions are confined and validated', async (t) => {
	const { service } = await initialized(t);
	const { rev } = await service.commit('a.txt', 'initial', 'one\n');
	await assert.rejects(service.revisions('../outside.txt'), /outside/);
	await assert.rejects(service.revisions('/tmp/outside.txt'), /invalid path/);
	await assert.rejects(service.revisions('.git/config'), /invalid path/);
	await assert.rejects(service.show('a.txt', 'HEAD'), /invalid revision/);
	await assert.rejects(service.show('a.txt', `${rev};init`), /invalid revision/);
	await assert.rejects(service.show('a.txt', '0'.repeat(40)), /not found/);
});

test('commit reports when the buffer could not be saved', async (t) => {
	const { service } = await initialized(t);
	service.write = async () => { throw new Error('disk full'); };
	await assert.rejects(service.commit('a.txt', 'message', 'text'), (error) => error.message === 'disk full' && error.saved === false);
});

test('a freshly initialized repository has an empty history, not an error', async (t) => {
	const { root, service } = await initialized(t);
	assert.equal((await service.status()).repo, true);
	assert.deepEqual(await service.revisions('a.txt'), { repo: true, revisions: [] });
	await assert.rejects(service.show('a.txt', '0'.repeat(40)), /not found/);
	git(root, 'config', 'user.name', 'someone-else');
	await service.init();
	assert.equal(git(root, 'config', '--get', 'user.name'), 'someone-else');
});

test('revision parsing labels an empty commit subject', () => {
	const rev = 'a'.repeat(40);
	const output = `\x1e${rev}\x1f2026-01-01T00:00:00+00:00\x1f\0a.txt\0`;
	assert.deepEqual(parseRevisions(output), [
		{ rev, path: 'a.txt', date: '2026-01-01T00:00:00+00:00', subject: '(no message)' },
	]);
});

test('a parent repository is not adopted by a separate workspace', async (t) => {
	const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'translate-sync-parent-'));
	t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
	git(parent, 'init', '-q');
	const root = path.join(parent, 'workspace');
	fs.mkdirSync(root);
	const service = new GitService(root, async () => {});
	assert.equal((await service.status()).repo, false);
	await service.init();
	assert.equal((await service.status()).repo, true);
	assert.equal(git(root, 'rev-parse', '--show-toplevel'), root);
});
