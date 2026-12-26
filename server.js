// owns: static serving and the root-confined file API (Node stdlib only)
// edit for: endpoints, path confinement, atomic writes
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = process.env.TS_ROOT ? path.resolve(process.env.TS_ROOT) : __dirname;
const MAX_BODY = 21 * 1024 * 1024;
const MAX_FILE = 20 * 1024 * 1024;
const STATIC_FILES = new Set(['index.html', 'style.css', 'core.js', 'store.js', 'editor.js', 'selection.js', 'llm.js', 'main.js']);
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const SKIP_DIRS = new Set(['.git', 'node_modules']);
const LLM_SERVERS = [
	{ id: 'unsloth', label: 'Unsloth Desktop', baseUrl: 'http://127.0.0.1:8888/v1' },
	{ id: 'llamacpp', label: 'llama.cpp', baseUrl: 'http://127.0.0.1:8080/v1' },
	{ id: 'atomic', label: 'Atomic Chat', baseUrl: 'http://127.0.0.1:1337/v1' },
	{ id: 'kobold', label: 'KoboldCpp', baseUrl: 'http://127.0.0.1:5001/v1' },
	{ id: 'lmstudio', label: 'LM Studio', baseUrl: 'http://127.0.0.1:1234/v1' },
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
	const abs = resolveInRoot(url.searchParams.get('dir') || '');
	if (!abs) return sendJson(res, 403, { error: 'path is outside the root' });
	let stat;
	try { stat = await fs.promises.stat(abs); } catch { return sendJson(res, 404, { error: 'directory not found' }); }
	if (!stat.isDirectory()) return sendJson(res, 400, { error: 'not a directory' });
	const dirents = await fs.promises.readdir(abs, { withFileTypes: true });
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
	return sendJson(res, 200, { dir: relOf(abs), entries });
}

async function handleRead(res, url) {
	const rel = url.searchParams.get('path') || '';
	if (!rel) return sendJson(res, 400, { error: 'path is required' });
	const abs = resolveInRoot(rel);
	if (!abs) return sendJson(res, 403, { error: 'path is outside the root' });
	let stat;
	try { stat = await fs.promises.stat(abs); } catch { return sendJson(res, 404, { error: 'file not found' }); }
	if (!stat.isFile()) return sendJson(res, 400, { error: 'not a file' });
	if (stat.size > MAX_FILE) return sendJson(res, 413, { error: 'file too large' });
	const text = await fs.promises.readFile(abs, 'utf8');
	return sendJson(res, 200, { path: relOf(abs), text, size: stat.size });
}

async function handleWrite(req, res) {
	let data;
	try { data = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: 'invalid JSON body' }); }
	if (typeof data?.path !== 'string' || !data.path || typeof data?.text !== 'string')
		return sendJson(res, 400, { error: 'path and text are required' });
	const abs = resolveInRoot(data.path);
	if (!abs || abs === ROOT) return sendJson(res, 403, { error: 'path is outside the root' });
	let stat = null;
	try { stat = await fs.promises.stat(abs); } catch { stat = null; }
	if (stat?.isDirectory()) return sendJson(res, 400, { error: 'path is a directory' });
	await fs.promises.mkdir(path.dirname(abs), { recursive: true });
	const tmp = `${abs}.tmp-${process.pid}`;
	await fs.promises.writeFile(tmp, data.text, 'utf8');
	await fs.promises.rename(tmp, abs);
	return sendJson(res, 200, { ok: true, size: Buffer.byteLength(data.text, 'utf8') });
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
			hostname: url.hostname,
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

async function probeLlmServer(entry) {
	try {
		const res = await requestJson(`${entry.baseUrl}/models`, { timeout: 450 });
		if (res.status < 200 || res.status >= 300) return { ...entry, available: false, models: [] };
		const list = Array.isArray(res.data?.data) ? res.data.data : [];
		const models = list.map((m) => (typeof m?.id === 'string' ? m.id : String(m?.name || ''))).filter(Boolean);
		return { ...entry, available: true, models };
	} catch {
		return { ...entry, available: false, models: [] };
	}
}

async function handleLlmDiscover(res) {
	const servers = await Promise.all(LLM_SERVERS.map(probeLlmServer));
	return sendJson(res, 200, { servers });
}

async function handleLlmChat(req, res) {
	let body;
	try { body = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: 'invalid JSON body' }); }
	let target;
	try { target = new URL(`${String(body?.baseUrl || '').replace(/\/+$/, '')}/chat/completions`); } catch {
		return sendJson(res, 400, { error: 'invalid baseUrl' });
	}
	if (target.protocol !== 'http:' || !LOCAL_HOSTS.has(target.hostname))
		return sendJson(res, 403, { error: 'only local http LLM servers are allowed' });
	const payload = {
		model: body.model || undefined,
		messages: Array.isArray(body.messages) ? body.messages : [],
		temperature: typeof body.temperature === 'number' ? body.temperature : 0.2,
	};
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
		if (req.method === 'GET' && url.pathname === '/api/llm/discover') return await handleLlmDiscover(res);
		if (req.method === 'POST' && url.pathname === '/api/llm/chat') return await handleLlmChat(req, res);
		if (req.method === 'GET') return await handleStatic(res, url);
		return sendJson(res, 405, { error: 'method not allowed' });
	} catch (error) {
		return sendJson(res, 500, { error: error.message || 'server error' });
	}
});

if (require.main === module) {
	const port = Number(process.env.PORT || 5173);
	server.listen(port, process.env.HOST || '0.0.0.0', () => {
		console.log(`translate-sync http://localhost:${port}/ root=${ROOT}`);
	});
}

module.exports = { server, ROOT };
