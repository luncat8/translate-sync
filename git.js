// owns: Node-only Git subprocesses, bounded repository discovery and revision records
// edit for: Git commands, root-confined paths, commit/init behavior
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const GIT_TIMEOUT = 10000;
const MAX_GIT_OUTPUT = 32 * 1024 * 1024;
const REVISION_LIMIT = 200;
const REVISION_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

function gitError(message, status = 400) {
	const error = new Error(message);
	error.status = status;
	return error;
}

function outside(parent, child) {
	const relative = path.relative(parent, child);
	return relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
}

function runGit(cwd, args) {
	return new Promise((resolve, reject) => {
		execFile('git', ['-C', cwd, ...args], {
			encoding: 'utf8', timeout: GIT_TIMEOUT, maxBuffer: MAX_GIT_OUTPUT,
		}, (error, stdout, stderr) => {
			if (!error) { resolve(stdout); return; }
			const wrapped = new Error(String(stderr || '').trim() || error.message);
			wrapped.code = error.code;
			reject(wrapped);
		});
	});
}

function parseRevisions(output) {
	const revisions = [];
	for (const raw of output.split('\x1e')) {
		const chunk = raw.replace(/^\r?\n+/, '');
		if (!chunk) continue;
		const nul = chunk.indexOf('\0');
		const header = nul < 0 ? chunk : chunk.slice(0, nul);
		const parts = header.split('\x1f');
		const rev = parts.shift() || '';
		if (!REVISION_RE.test(rev)) continue;
		const date = parts.shift() || '';
		const subject = parts.join('\x1f') || '(no message)';
		const paths = nul < 0 ? [] : chunk.slice(nul + 1).split('\0').filter(Boolean)
			.map((entry) => entry.replace(/^\r?\n/, ''));
		if (!paths[0]) continue;
		revisions.push({ rev: rev.toLowerCase(), path: paths[0], date, subject });
	}
	return revisions;
}

class GitService {
	constructor(root, write) {
		this.root = path.resolve(root);
		this.write = write;
	}

	async available() {
		try { await runGit(this.root, ['--version']); return true; }
		catch { return false; }
	}

	async status() {
		if (!await this.available()) return { git: false, repo: false, root: this.root };
		let top;
		try { top = (await runGit(this.root, ['rev-parse', '--show-toplevel'])).trim(); }
		catch { return { git: true, repo: false, root: this.root }; }
		const [rootReal, topReal] = await Promise.all([
			fs.promises.realpath(this.root).catch(() => this.root),
			fs.promises.realpath(top).catch(() => top),
		]);
		if (path.resolve(rootReal) !== path.resolve(topReal))
			return { git: true, repo: false, root: this.root };
		return { git: true, repo: true, root: this.root };
	}

	resolve(rel) {
		if (typeof rel !== 'string' || !rel || rel.includes('\0') || path.isAbsolute(rel))
			throw gitError('invalid path');
		const abs = path.resolve(this.root, rel);
		if (abs === this.root || outside(this.root, abs)) throw gitError('path is outside the root', 403);
		const relative = path.relative(this.root, abs);
		if (relative.split(path.sep).includes('.git')) throw gitError('invalid path');
		return { abs, relative: relative.split(path.sep).join('/') };
	}

	async assertRealInside(abs) {
		const rootReal = await fs.promises.realpath(this.root).catch(() => this.root);
		let probe = abs;
		while (true) {
			let real;
			try { real = await fs.promises.realpath(probe); }
			catch (error) {
				if (error.code !== 'ENOENT') throw error;
				const parent = path.dirname(probe);
				if (parent === probe) return;
				probe = parent;
				continue;
			}
			if (outside(rootReal, real)) throw gitError('path is outside the root', 403);
			return;
		}
	}

	async context(rel) {
		const resolved = this.resolve(rel);
		await this.assertRealInside(resolved.abs);
		const status = await this.status();
		return { ...resolved, repo: status.repo, root: status.repo ? this.root : null };
	}

	async init() {
		const status = await this.status();
		if (status.repo) return status;
		await runGit(this.root, ['init']);
		for (const [key, value] of [['user.name', 'translate-sync'], ['user.email', 'translate-sync@local']]) {
			let current = '';
			try { current = (await runGit(this.root, ['config', '--get', key])).trim(); }
			catch { /* Set a local identity only when Git has none. */ }
			if (!current) await runGit(this.root, ['config', key, value]);
		}
		return this.status();
	}

	async list(context) {
		const output = await runGit(this.root, [
			'log', '--follow', '--format=%x1e%H%x1f%ad%x1f%s', '--date=iso-strict',
			'-z', '--name-only', '-n', String(REVISION_LIMIT), '--', context.relative,
		]);
		return parseRevisions(output);
	}

	// git log fails on an unborn HEAD; a fresh repository simply has no revisions yet.
	async revisionList(context) {
		try { await runGit(this.root, ['rev-parse', '--verify', '-q', 'HEAD']); }
		catch { return []; }
		return this.list(context);
	}

	async revisions(rel) {
		const context = await this.context(rel);
		if (!context.repo) return { repo: false, revisions: [] };
		try { return { repo: true, revisions: await this.revisionList(context) }; }
		catch (error) { throw gitError(error.message || 'could not read Git history'); }
	}

	async show(rel, rev) {
		if (typeof rev !== 'string' || !REVISION_RE.test(rev)) throw gitError('invalid revision');
		const context = await this.context(rel);
		if (!context.repo) throw gitError('not a git repository; initialize it first', 409);
		let revisions;
		try { revisions = await this.revisionList(context); }
		catch (error) { throw gitError(error.message || 'could not read Git history'); }
		const entry = revisions.find((item) => item.rev === rev.toLowerCase());
		if (!entry) throw gitError('revision not found for this file', 404);
		try {
			const text = await runGit(this.root, ['show', `${entry.rev}:${entry.path}`]);
			return { rev: entry.rev, path: entry.path, text };
		} catch (error) { throw gitError(error.message || 'could not read revision', 404); }
	}

	async commit(rel, message, text) {
		if (typeof message !== 'string' || !message.trim()) throw gitError('commit message is required');
		if (typeof text !== 'string') throw gitError('text is required');
		const context = await this.context(rel);
		if (!context.repo) throw gitError('not a git repository; initialize it first', 409);
		try { await this.write(context.abs, text); }
		catch (error) { error.saved = false; throw error; }
		try {
			await runGit(this.root, ['add', '--', context.relative]);
			const status = await runGit(this.root, ['status', '--porcelain', '--', context.relative]);
			if (!status.trim()) {
				let rev = '';
				try { rev = (await runGit(this.root, ['rev-parse', 'HEAD'])).trim(); }
				catch { /* An unborn repository has no revision to return. */ }
				return { rev: rev || null, noop: true, saved: true };
			}
			await runGit(this.root, ['commit', '--only', '-m', message, '--', context.relative]);
			const rev = (await runGit(this.root, ['rev-parse', 'HEAD'])).trim();
			return { rev, noop: false, saved: true };
		} catch (error) {
			error.saved = true;
			throw error;
		}
	}
}

module.exports = { GitService, parseRevisions, runGit };
