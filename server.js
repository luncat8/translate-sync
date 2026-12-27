// owns: static serving, root-confined file API and local LLM proxy (Node stdlib only)
// edit for: endpoints, path confinement, atomic writes, LLM discovery
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { GitService } = require('./git.js');
const linkFile = require('./link-file.js');
const projectFile = require('./project-file.js');

globalThis.TS ||= {};
require('./core.js');
const core = globalThis.TS.core;

const ROOT = process.env.TS_ROOT ? path.resolve(process.env.TS_ROOT) : __dirname;
const MAX_BODY = 21 * 1024 * 1024;
const MAX_FILE = 20 * 1024 * 1024;
const STATIC_FILES = new Set(['index.html', 'style.css', 'core.js', 'store.js', 'links.js', 'edits.js', 'editor.js', 'history.js', 'selection.js', 'search.js', 'llm.js', 'agent.js', 'gui-test.js', 'llm-ui.js', 'project.js', 'main.js']);
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const SKIP_DIRS = new Set(['.git', 'node_modules', linkFile.LINK_DIR]);
const gitService = new GitService(ROOT, writeAtomic);
const linkTasks = new Map();
const LLM_SERVERS = [
	{ id: 'unsloth', label: 'Unsloth Desktop', baseUrl: 'http://127.0.0.1:8888/v1' },
	{ id: 'llamacpp', label: 'llama.cpp', baseUrl: 'http://127.0.0.1:8080/v1' },
	{ id: 'atomic', label: 'Atomic Chat', baseUrl: 'http://127.0.0.1:1337/v1' },
	{ id: 'kobold', label: 'KoboldCpp', baseUrl: 'http://127.0.0.1:5001/v1' },
	{ id: 'lmstudio', label: 'LM Studio', baseUrl: 'http://127.0.0.1:1234/v1' },
	{ id: 'ollama', label: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1' },
	{ id: 'vllm', label: 'vLLM', baseUrl: 'http://127.0.0.1:8000/v1' },
	{ id: 'oobabooga', label: 'Text Generation WebUI', baseUrl: 'http://127.0.0.1:5000/v1' },
	{ id: 'gpt4all', label: 'GPT4All', baseUrl: 'http://127.0.0.1:4891/v1' },
];
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

function sendJson(res, status, data) {
	const body = JSON.stringify(data);
	res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) });
	res.end(body);
}

function resolveInRoot(rel) {
	const abs = path.resolve(ROOT, rel || '');
	if (abs !== ROOT && !abs.startsWith(ROOT + path.sep)) return null;
	return abs;
}

function relOf(abs) {
	return path.relative(ROOT, abs).split(path.sep).join('/');
}

// A pasted path may be absolute, quoted and full of backslashes (see core.relPathCandidates),
// so several root-relative readings exist for one input: the first one the predicate
// accepts is the file the user meant.
function resolveInput(raw, accept) {
	for (const rel of core.relPathCandidates(raw, ROOT)) {
		const abs = resolveInRoot(rel);
		if (!abs || abs === ROOT || !accept(abs)) continue;
		return { rel: relOf(abs), abs };
	}
	return null;
}

function isFile(abs) {
	try { return fs.statSync(abs).isFile(); } catch { return false; }
}

function isDirectory(abs) {
	try { return fs.statSync(abs).isDirectory(); } catch { return false; }
}

// A save may create its file, so a missing path is fine while its folder is real.
function isWritablePath(abs) {
	try { return !fs.statSync(abs).isDirectory(); } catch { return isDirectory(path.dirname(abs)); }
}

function resolveWriteTarget(raw) {
	const candidates = core.relPathCandidates(raw, ROOT).map((rel) => resolveInRoot(rel)).filter((abs) => abs && abs !== ROOT);
	if (!candidates.length) return null;
	const abs = candidates.find(isWritablePath) || candidates[0];
	return { rel: relOf(abs), abs };
}

function outsideRootError(raw) {
	return core.relPathCandidates(raw, ROOT).length
		? { status: 404, error: 'file not found' }
		: { status: 403, error: 'path is outside the root' };
}

// The project save is always the companion spelling: an input naming the source gets
// ".sync" appended, and one naming the companion is taken as is, so a write can never
// land on the source file itself.
function projectTarget(raw) {
	for (const rel of core.relPathCandidates(raw, ROOT)) {
		const name = projectFile.isProjectPath(rel) ? rel : projectFile.projectPath(rel);
		const abs = resolveInRoot(name);
		if (abs && abs !== ROOT) return { rel: relOf(abs), abs };
	}
	return null;
}

function rejectPath(res, raw) {
	const { status, error } = outsideRootError(raw);
	return sendJson(res, status, { error });
}

function readBody(req) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		let size = 0;
		req.on('data', (chunk) => {
			size += chunk.length;
			if (size > MAX_BODY) {
				reject(new Error('body too large'));
				req.destroy();
				return;
			}
			chunks.push(chunk);
		});
		req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
		req.on('error', reject);
	});
}

async function handleList(res, url) {
	const raw = url.searchParams.get('dir') || '';
	const abs = raw.trim() ? resolveInput(raw, isDirectory)?.abs : ROOT;
	if (!abs) return rejectPath(res, raw);
	let dirents;
	try { dirents = await fs.promises.readdir(abs, { withFileTypes: true }); }
	catch { return sendJson(res, 404, { error: 'directory not found' }); }
	const entries = [];
	for (const dirent of dirents) {
		if (SKIP_DIRS.has(dirent.name)) continue;
		let size = 0;
		try {
			const st = await fs.promises.stat(path.join(abs, dirent.name));
			size = st.size;
		} catch { continue; }
		entries.push({ name: dirent.name, dir: dirent.isDirectory(), size });
	}
	entries.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
	return sendJson(res, 200, { dir: relOf(abs), root: ROOT, entries });
}

async function handleRead(res, url) {
	const rel = url.searchParams.get('path') || '';
	if (!rel) return sendJson(res, 400, { error: 'path is required' });
	const found = resolveInput(rel, isFile);
	if (!found) {
		const { status, error } = outsideRootError(rel);
		return sendJson(res, status, { error });
	}
	let stat;
	try { stat = fs.statSync(found.abs); } catch { return sendJson(res, 404, { error: 'file not found' }); }
	if (stat.size > MAX_FILE) return sendJson(res, 413, { error: 'file too large' });
	const text = await fs.promises.readFile(found.abs, 'utf8');
	return sendJson(res, 200, { path: found.rel, text, size: stat.size });
}

async function writeAtomic(abs, text) {
	await fs.promises.mkdir(path.dirname(abs), { recursive: true });
	const tmp = `${abs}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`;
	try {
		await fs.promises.writeFile(tmp, text, 'utf8');
		await fs.promises.rename(tmp, abs);
	} catch (error) {
		await fs.promises.unlink(tmp).catch(() => {});
		throw error;
	}
}

async function handleWrite(req, res) {
	let data;
	try { data = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: 'invalid JSON body' }); }
	if (typeof data?.path !== 'string' || !data.path || typeof data?.text !== 'string')
		return sendJson(res, 400, { error: 'path and text are required' });
	const found = resolveWriteTarget(data.path);
	if (!found) return sendJson(res, 403, { error: 'path is outside the root' });
	if (isDirectory(found.abs)) return sendJson(res, 400, { error: 'path is a directory' });
	await writeAtomic(found.abs, data.text);
	return sendJson(res, 200, { ok: true, path: found.rel, size: Buffer.byteLength(data.text, 'utf8') });
}

// The project companion holds paths, view position, links and settings as one JSON
// document, so reading or writing it is a single request either way.
async function handleProjectRead(res, url) {
	const raw = url.searchParams.get('source') || '';
	if (!raw.trim()) return sendJson(res, 400, { error: 'source is required' });
	const target = projectTarget(raw);
	if (!target) return rejectPath(res, raw);
	await gitService.assertRealInside(target.abs);
	const text = await readIfExists(target.abs, 'project');
	return sendJson(res, 200, { path: target.rel, snapshot: projectFile.deserialize(text) });
}

async function handleProjectWrite(req, res) {
	let data;
	try { data = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: 'invalid JSON body' }); }
	if (typeof data?.source !== 'string' || !data.source) return sendJson(res, 400, { error: 'source is required' });
	const target = projectTarget(data.source);
	if (!target) return sendJson(res, 403, { error: 'path is outside the root' });
	await gitService.assertRealInside(target.abs);
	const stored = projectFile.deserialize(await readIfExists(target.abs, 'project'));
	const snapshot = data.snapshot && typeof data.snapshot === 'object'
		? { ...data.snapshot, positions: { ...(stored?.positions || {}), ...(data.snapshot.positions || {}) } }
		: data.snapshot;
	if (snapshot && typeof snapshot === 'object') snapshot.cursor = projectFile.mergeCursors(stored?.cursor, snapshot.cursor);
	const text = projectFile.serialize(snapshot);
	if (!text) return sendJson(res, 400, { error: 'snapshot needs a version, a source and a target path' });
	await writeAtomic(target.abs, text);
	return sendJson(res, 200, { ok: true, path: target.rel, size: Buffer.byteLength(text, 'utf8') });
}

function linkContext(left, right) {
	if (typeof left !== 'string' || !left || typeof right !== 'string' || !right || left.includes('\0') || right.includes('\0')) {
		const error = new Error('left and right file paths are required');
		error.status = 400;
		throw error;
	}
	const a = resolveInRoot(left);
	const b = resolveInRoot(right);
	if (!a || !b || a === ROOT || b === ROOT) {
		const error = new Error('path is outside the root');
		error.status = 403;
		throw error;
	}
	const paths = [relOf(a), relOf(b)];
	const abs = path.join(ROOT, linkFile.companionPath(paths[1]));
	const legacyAbs = path.join(ROOT, linkFile.LINK_DIR, linkFile.legacyName(...paths));
	return { abs, legacyAbs, leftAbs: a, rightAbs: b, left: paths[0], right: paths[1] };
}

function queueLink(abs, action) {
	const previous = linkTasks.get(abs) || Promise.resolve();
	const task = previous.catch(() => {}).then(action);
	linkTasks.set(abs, task);
	const clear = () => { if (linkTasks.get(abs) === task) linkTasks.delete(abs); };
	task.then(clear, clear);
	return task;
}

// Null means "no companion yet"; a directory or an oversized file is a real error.
async function readIfExists(abs, label) {
	try {
		const stat = await fs.promises.stat(abs);
		if (!stat.isFile()) {
			const error = new Error(`${label} path is not a file`);
			error.status = 400;
			throw error;
		}
		if (stat.size > MAX_FILE) {
			const error = new Error(`${label} file too large`);
			error.status = 413;
			throw error;
		}
		return await fs.promises.readFile(abs, 'utf8');
	} catch (error) {
		if (error.code === 'ENOENT') return null;
		throw error;
	}
}

async function linesOf(abs) {
	try {
		return (await fs.promises.readFile(abs, 'utf8')).split(/\r\n|\r|\n/);
	} catch {
		return null;
	}
}

async function pruneFor(context, grouped) {
	const [leftLines, rightLines] = await Promise.all([linesOf(context.leftAbs), linesOf(context.rightAbs)]);
	return linkFile.prune(grouped, leftLines, rightLines);
}

// The companion is the only file written; an empty result deletes it (and
// any legacy twin) so a save never leaves trash behind. The legacy folder
// goes away when its last file migrates out.
async function saveLinkFile(context, grouped) {
	if (linkFile.format(grouped)) await writeAtomic(context.abs, linkFile.format(grouped));
	else await fs.promises.unlink(context.abs).catch(() => {});
	await fs.promises.unlink(context.legacyAbs).catch(() => {});
	await fs.promises.rmdir(path.join(ROOT, linkFile.LINK_DIR)).catch(() => {});
}

// First access for a pair that still has a pre-0.7 system-folder file moves
// its pairs into the companion (pruned) and deletes the legacy file.
async function loadLinkFile(context) {
	const companionText = await readIfExists(context.abs, 'link');
	const legacyText = await readIfExists(context.legacyAbs, 'link');
	const companion = linkFile.parse(companionText || '');
	if (legacyText === null) return companion;
	const [leftLines, rightLines] = await Promise.all([linesOf(context.leftAbs), linesOf(context.rightAbs)]);
	const migrated = linkFile.migrateLinks(companion, linkFile.parse(legacyText), leftLines, rightLines);
	await saveLinkFile(context, migrated);
	return migrated;
}

async function handleLinks(req, res, url) {
	let body = null;
	if (req.method === 'POST') {
		try { body = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: 'invalid JSON body' }); }
		if (!body?.pairs || typeof body.pairs !== 'object' || Array.isArray(body.pairs))
			return sendJson(res, 400, { error: 'pairs must be an object' });
	}
	const context = linkContext(body ? body.left : url.searchParams.get('left'), body ? body.right : url.searchParams.get('right'));
	await gitService.assertRealInside(context.abs);
	await gitService.assertRealInside(context.legacyAbs);
	const pairs = await queueLink(context.abs, async () => {
		if (req.method === 'GET') return loadLinkFile(context);
		const grouped = linkFile.normalize(body.pairs);
		const next = body.merge ? linkFile.merge(await loadLinkFile(context), grouped) : grouped;
		const pruned = await pruneFor(context, next);
		await saveLinkFile(context, pruned);
		return pruned;
	});
	return sendJson(res, 200, { path: relOf(context.abs), pairs });
}

async function handleGitCommit(req, res) {
	let data;
	try { data = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: 'invalid JSON body' }); }
	if (typeof data?.path !== 'string' || !data.path || typeof data?.text !== 'string'
		|| typeof data?.message !== 'string' || !data.message.trim())
		return sendJson(res, 400, { error: 'path, message and text are required' });
	if (Buffer.byteLength(data.text, 'utf8') > MAX_FILE) return sendJson(res, 413, { error: 'file too large' });
	return sendJson(res, 200, await gitService.commit(data.path, data.message, data.text));
}

async function handleStatic(res, url) {
	const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
	if (!STATIC_FILES.has(name)) {
		res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
		res.end('not found');
		return;
	}
	try {
		const body = await fs.promises.readFile(path.join(ROOT, name));
		res.writeHead(200, { 'content-type': MIME[path.extname(name)] || 'application/octet-stream' });
		res.end(body);
	} catch {
		res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
		res.end('not found');
	}
}

function requestJson(targetUrl, { method = 'GET', body = null, timeout = 450 } = {}) {
	return new Promise((resolve, reject) => {
		const url = new URL(targetUrl);
		const payload = body === null ? null : JSON.stringify(body);
		const headers = payload === null ? {} : {
			'content-type': 'application/json',
			'content-length': Buffer.byteLength(payload),
		};
		const req = http.request({
			hostname: url.hostname.replace(/^\[|\]$/g, ''),
			port: url.port || 80,
			path: url.pathname + url.search,
			method,
			headers,
			timeout,
		}, (res) => {
			const chunks = [];
			res.on('data', (chunk) => chunks.push(chunk));
			res.on('end', () => {
				const raw = Buffer.concat(chunks).toString('utf8');
				let data = null;
				try { data = JSON.parse(raw); } catch { data = null; }
				resolve({ status: res.statusCode || 0, data, raw });
			});
		});
		req.on('timeout', () => req.destroy(new Error('timeout')));
		req.on('error', reject);
		if (payload !== null) req.write(payload);
		req.end();
	});
}

const PROBE_TIMEOUT = 1500;

function parseModelList(data) {
	const list = Array.isArray(data) ? data : Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : [];
	return list
		.map((model) => typeof model === 'string' ? model : model?.id || model?.name || model?.model || '')
		.filter(Boolean);
}

function localLlmUrl(baseUrl, endpoint) {
	const target = new URL(`${String(baseUrl || '').replace(/\/+$/, '')}/${endpoint}`);
	const hostname = target.hostname.replace(/^\[|\]$/g, '');
	if (target.protocol !== 'http:' || !LOCAL_HOSTS.has(hostname)) {
		const error = new Error('only local http LLM servers are allowed');
		error.status = 403;
		throw error;
	}
	return target;
}

function checkedBaseUrl(value) {
	const baseUrl = String(value || '').trim().replace(/\/+$/, '');
	try { localLlmUrl(baseUrl, 'models'); } catch (error) {
		if (!error.status) error.status = 400;
		throw error;
	}
	return baseUrl;
}

// Some local servers listen only on IPv6 or only on the localhost name.
function hostVariants(baseUrl) {
	const url = new URL(baseUrl);
	if (url.hostname !== '127.0.0.1') return [baseUrl];
	const alternate = new URL(baseUrl);
	alternate.hostname = 'localhost';
	return [baseUrl, alternate.toString().replace(/\/+$/, '')];
}

async function probeAt(baseUrl) {
	try {
		const res = await requestJson(`${baseUrl}/models`, { timeout: PROBE_TIMEOUT });
		if (res.status < 200 || res.status >= 300 || !res.data || typeof res.data !== 'object') return { available: false, models: [] };
		return { available: true, models: parseModelList(res.data) };
	} catch {
		return { available: false, models: [] };
	}
}

async function probeLlmServer(entry, fallbackHosts = true) {
	const candidates = fallbackHosts ? hostVariants(entry.baseUrl) : [entry.baseUrl];
	for (const baseUrl of candidates) {
		const result = await probeAt(baseUrl);
		if (result.available) return { ...entry, ...result, baseUrl };
	}
	return { ...entry, available: false, models: [] };
}

async function probeCustom(baseUrl) {
	return probeLlmServer({ id: 'custom', label: 'Custom', baseUrl }, false);
}

async function handleLlmDiscover(res) {
	const servers = await Promise.all(LLM_SERVERS.map((entry) => probeLlmServer(entry)));
	return sendJson(res, 200, { servers });
}

async function handleLlmProbe(req, res) {
	let body;
	try { body = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: 'invalid JSON body' }); }
	let baseUrl;
	try { baseUrl = checkedBaseUrl(body?.baseUrl); } catch (error) {
		return sendJson(res, error.status || 400, { error: error.message || 'invalid baseUrl' });
	}
	return sendJson(res, 200, await probeCustom(baseUrl));
}

async function handleLlmChat(req, res) {
	let body;
	try { body = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: 'invalid JSON body' }); }
	let target;
	try {
		const baseUrl = checkedBaseUrl(body?.baseUrl);
		target = localLlmUrl(baseUrl, 'chat/completions');
	} catch (error) {
		return sendJson(res, error.status || 400, { error: error.message || 'invalid baseUrl' });
	}
	const payload = {
		model: body?.model || undefined,
		messages: Array.isArray(body?.messages) ? body.messages : [],
		temperature: typeof body?.temperature === 'number' ? body.temperature : 0.2,
	};
	if (typeof body?.max_tokens === 'number') payload.max_tokens = body.max_tokens;
	if (Array.isArray(body?.stop)) payload.stop = body.stop;
	if (body?.reasoning_effort) payload.reasoning_effort = body.reasoning_effort;
	if (body?.chat_template_kwargs && typeof body.chat_template_kwargs === 'object') payload.chat_template_kwargs = body.chat_template_kwargs;
	try {
		const result = await requestJson(target.href, { method: 'POST', body: payload, timeout: 120000 });
		if (result.status < 200 || result.status >= 300)
			return sendJson(res, result.status || 502, result.data || { error: result.raw || 'upstream error' });
		return sendJson(res, 200, result.data || { raw: result.raw });
	} catch (error) {
		return sendJson(res, 502, { error: error.message || 'failed to reach LLM server' });
	}
}

const server = http.createServer(async (req, res) => {
	try {
		const url = new URL(req.url, 'http://localhost');
		if (req.method === 'GET' && url.pathname === '/api/list') return await handleList(res, url);
		if (req.method === 'GET' && url.pathname === '/api/read') return await handleRead(res, url);
		if (req.method === 'POST' && url.pathname === '/api/write') return await handleWrite(req, res);
		if (req.method === 'GET' && url.pathname === '/api/project') return await handleProjectRead(res, url);
		if (req.method === 'POST' && url.pathname === '/api/project') return await handleProjectWrite(req, res);
		if ((req.method === 'GET' || req.method === 'POST') && url.pathname === '/api/links') return await handleLinks(req, res, url);
		if (req.method === 'GET' && url.pathname === '/api/git/status') return sendJson(res, 200, await gitService.status());
		if (req.method === 'GET' && url.pathname === '/api/git/revisions') return sendJson(res, 200, await gitService.revisions(url.searchParams.get('path') || ''));
		if (req.method === 'GET' && url.pathname === '/api/git/show') return sendJson(res, 200, await gitService.show(url.searchParams.get('path') || '', url.searchParams.get('rev') || ''));
		if (req.method === 'POST' && url.pathname === '/api/git/commit') return await handleGitCommit(req, res);
		if (req.method === 'POST' && url.pathname === '/api/git/init') return sendJson(res, 200, await gitService.init());
		if (req.method === 'GET' && url.pathname === '/api/llm/discover') return await handleLlmDiscover(res);
		if (req.method === 'POST' && url.pathname === '/api/llm/probe') return await handleLlmProbe(req, res);
		if (req.method === 'POST' && url.pathname === '/api/llm/chat') return await handleLlmChat(req, res);
		if (req.method === 'GET') return await handleStatic(res, url);
		return sendJson(res, 405, { error: 'method not allowed' });
	} catch (error) {
		const body = { error: error.message || 'server error' };
		if (error.saved !== undefined) body.saved = error.saved;
		return sendJson(res, error.status || 500, body);
	}
});

if (require.main === module) {
	const port = Number(process.env.PORT || 5173);
	server.listen(port, process.env.HOST || '0.0.0.0', () => {
		console.log(`translate-sync http://localhost:${port}/ root=${ROOT}`);
	});
}

module.exports = { server, ROOT, writeAtomic };
