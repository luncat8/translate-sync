// owns: integration tests for local LLM discovery and chat proxy endpoints
// edit for: probe responses, model lists, request forwarding, and local-only validation
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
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

test('custom LLM probe and chat proxy use a running local OpenAI-compatible server', async (t) => {
	let chatBody = '';
	const mock = http.createServer((req, res) => {
		if (req.url === '/v1/models') {
			res.writeHead(200, { 'content-type': 'application/json' });
			res.end(JSON.stringify({ data: [{ id: 'mock-model' }] }));
			return;
		}
		if (req.url === '/generic/') {
			res.writeHead(200, { 'content-type': 'text/html' });
			res.end('<html>not an LLM</html>');
			return;
		}
		if (req.url === '/v1/chat/completions') {
			req.on('data', (chunk) => { chatBody += chunk; });
			req.on('end', () => {
				res.writeHead(200, { 'content-type': 'application/json' });
				res.end(JSON.stringify({ choices: [{ message: { content: '## left data:\nhello\n## right data:\nciao' } }] }));
			});
			return;
		}
		res.writeHead(404);
		res.end();
	});
	const mockPort = await listen(mock);
	t.after(() => close(mock));
	const appPort = await listen(server);
	t.after(() => close(server));
	const app = `http://127.0.0.1:${appPort}`;
	const baseUrl = `http://127.0.0.1:${mockPort}/v1`;

	const probeResponse = await fetch(`${app}/api/llm/probe`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ baseUrl: `${baseUrl}/` }),
	});
	assert.equal(probeResponse.status, 200);
	const probe = await probeResponse.json();
	assert.equal(probe.available, true);
	assert.equal(probe.baseUrl, baseUrl);
	assert.deepEqual(probe.models, ['mock-model']);

	const genericResponse = await fetch(`${app}/api/llm/probe`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ baseUrl: `http://127.0.0.1:${mockPort}/generic/v1` }),
	});
	assert.equal((await genericResponse.json()).available, false);

	const chatResponse = await fetch(`${app}/api/llm/chat`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ baseUrl, model: 'mock-model', messages: [{ role: 'user', content: 'Translate.\n\n---\n## left data:\nhello\n## right data:\nciao' }] }),
	});
	assert.equal(chatResponse.status, 200);
	const chat = await chatResponse.json();
	assert.equal(chat.choices[0].message.content, '## left data:\nhello\n## right data:\nciao');
	const forwarded = JSON.parse(chatBody);
	assert.equal(forwarded.model, 'mock-model');
	assert.match(forwarded.messages[0].content, /## left data:\nhello/);

	const rejected = await fetch(`${app}/api/llm/probe`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ baseUrl: 'http://example.com/v1' }),
	});
	assert.equal(rejected.status, 403);
});

test('chat proxy forwards the walk knobs and drops unknown fields', async (t) => {
	let chatBody = '';
	const mock = http.createServer((req, res) => {
		if (req.url !== '/v1/chat/completions') {
			res.writeHead(404);
			res.end();
			return;
		}
		req.on('data', (chunk) => { chatBody += chunk; });
		req.on('end', () => {
			res.writeHead(200, { 'content-type': 'application/json' });
			res.end(JSON.stringify({ choices: [{ message: { content: 'consumed: 1' } }] }));
		});
	});
	const mockPort = await listen(mock);
	const appPort = await listen(server);
	t.after(() => { close(mock); close(server); });
	const res = await fetch(`http://127.0.0.1:${appPort}/api/llm/chat`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			baseUrl: `http://127.0.0.1:${mockPort}/v1`,
			model: 'mock',
			messages: [{ role: 'system', content: 'SYS' }],
			max_tokens: 33,
			stop: ['###'],
			reasoning_effort: 'minimal',
			chat_template_kwargs: { enable_thinking: false },
			baseUrlExtra: 'ignore me',
		}),
	});
	assert.equal(res.status, 200);
	const forwarded = JSON.parse(chatBody);
	assert.equal(forwarded.max_tokens, 33);
	assert.deepEqual(forwarded.stop, ['###']);
	assert.equal(forwarded.reasoning_effort, 'minimal');
	assert.deepEqual(forwarded.chat_template_kwargs, { enable_thinking: false });
	assert.equal(forwarded.baseUrlExtra, undefined);
	assert.equal(forwarded.messages[0].role, 'system');
});
