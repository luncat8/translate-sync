// owns: end-to-end walk test — agent.js over llm.js and the real /api/llm/chat proxy
// edit for: proxy payload shape, thinking knobs seen by the model server
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const agent = require('../agent.js');
const { makeLinks } = require('./links-stub.js');
const llm = require('../llm.js');

function listen(instance) {
	return new Promise((resolve) => instance.listen(0, '127.0.0.1', () => resolve(instance.address().port)));
}

function close(instance) {
	return new Promise((resolve) => {
		instance.close(resolve);
		instance.closeAllConnections?.();
	});
}

function section(lines, label) {
	const from = lines.indexOf(label);
	if (from < 0) return [];
	const out = [];
	for (const line of lines.slice(from + 1)) {
		if (line.startsWith('[')) break;
		out.push(line);
	}
	return out;
}

// Answers the contract the way a compliant model would: one source row, the row it supersedes echoed.
function mockAnswer(messages) {
	const step = String(messages[messages.length - 1].content).split('\n');
	const source = (section(step, '[left source]')[0] || '').replace(/^\t/, '');
	const current = section(step, '[right current]').map((line) => line.replace(/^\t/, ''))[0];
	if (current === undefined) throw new Error('the window carried no current row');
	const produced = [`T:${source}`];
	if (source.endsWith('2')) produced.push('T:split');
	const lines = ['consumed: 1', `replaced: ${current ? 1 : 0}`, `produced: ${produced.length}`];
	if (current) lines.push('supersedes:', `\t${current}`);
	lines.push('right:', ...produced.map((text) => `\t${text}`));
	return lines.join('\n');
}

test('a walk run drives the proxy, keeps one cached prefix, and only ever splices the right side', async (t) => {
	const seen = [];
	const mock = http.createServer((req, res) => {
		if (req.url !== '/v1/chat/completions') {
			res.writeHead(404);
			res.end();
			return;
		}
		let body = '';
		req.on('data', (chunk) => { body += chunk; });
		req.on('end', () => {
			const request = JSON.parse(body);
			seen.push(request);
			res.writeHead(200, { 'content-type': 'application/json' });
			res.end(JSON.stringify({ choices: [{ message: { content: mockAnswer(request.messages) } }] }));
		});
	});
	const mockPort = await listen(mock);
	const { server: app } = require('../server.js');
	const appPort = await listen(app);
	t.after(() => { close(mock); close(app); });

	const originalFetch = globalThis.fetch;
	globalThis.fetch = (url, init) => originalFetch(`http://127.0.0.1:${appPort}/${String(url).replace(/^\//, '')}`, init);
	t.after(() => { globalThis.fetch = originalFetch; });

	const left = ['a1', 'a2', 'a3'];
	const right = ['r1', 'r2', 'r3'];
	const splices = [];
	Object.assign(globalThis.TS, {
		state: {
			left: { lines: left, path: 'l.txt' },
			right: { lines: right, path: 'r.txt' },
			activeLine: 0,
			activeSide: 'left',
			settings: { llmServer: `http://127.0.0.1:${mockPort}/v1`, llmModel: 'mock', agentEffort: 'off', agentOnReject: 'stop' },
		},
		editor: {
			spliceLines(side, index, deleteCount, parts) {
				splices.push({ side, index, deleteCount, parts: parts.slice() });
				right.splice(index, deleteCount, ...parts);
				return { side, index, before: [], after: parts.slice() };
			},
			setActive() {},
			invalidateAll() {},
			render() {},
			onStateChange() {},
		},
		links: makeLinks(),
		llm,
		store: { saveSoon() {}, saveAgentCursor() {}, agentCursor: () => null },
	});
	agent.state.onStatus = null;
	agent.state.onStep = null;
	agent.state.log = [];
	agent.state.running = false;

	agent.start(0);
	for (let i = 0; i < 400 && agent.state.running; i++) await new Promise((resolve) => setTimeout(resolve, 5));

	assert.deepEqual(right, ['T:a1', 'T:a2', 'T:split', 'T:a3']);
	assert.equal(seen.length, 3);
	assert.deepEqual(splices.map((s) => s.side), ['right', 'right', 'right']);
	for (const request of seen) {
		assert.equal(request.messages[0].role, 'system');
		assert.match(request.messages[0].content, /left text is the updated source/);
		assert.equal(request.model, 'mock');
		assert.deepEqual(request.chat_template_kwargs, { enable_thinking: false });
		assert.equal(request.max_tokens > 0, true);
	}
	assert.equal(agent.state.cursor.done, 3);
});
