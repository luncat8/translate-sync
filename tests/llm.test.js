const test = require('node:test');
const assert = require('node:assert/strict');
const llm = require('../llm.js');
const core = require('../core.js');

test('buildPrompt reflects checkboxes and includes output format markers', () => {
	const def = llm.buildPrompt({ fixSource: false, translate: true });
	assert.match(def, /Keep left data unchanged/);
	assert.match(def, /style and rhythm/);
	assert.match(def, /## left data:/);
	assert.match(def, /## right data:/);

	const fix = llm.buildPrompt({ fixSource: true, translate: false });
	assert.match(fix, /Minimal fix in left data/);
	assert.match(fix, /Keep right data unchanged/);
});

test('buildUserMessage combines prompt with core clipboard format', () => {
	const msg = llm.buildUserMessage('Translate.', 'hello', 'ciao');
	assert.ok(msg.startsWith('Translate.\n\n---\n'));
	const parsed = core.parseClipboard(msg.split('---\n')[1]);
	assert.deepEqual(parsed, { left: 'hello', right: 'ciao' });
});

test('stripCodeFence unwraps markdown fences and preserves plain text', () => {
	const plain = '## left data:\na\n## right data:\nb';
	assert.equal(llm.stripCodeFence(plain), plain);
	assert.equal(llm.stripCodeFence('```markdown\n' + plain + '\n```'), plain);
	assert.equal(llm.stripCodeFence('```markdown\r\n## left data:\r\na\r\n## right data:\r\nb\r\n```'), plain);
	assert.deepEqual(core.parseClipboard(llm.stripCodeFence('## left data:\r\na\r\n## right data:\r\nb')), { left: 'a', right: 'b' });
});

test('pickInitialServer prefers loaded model, then saved available, then any available', () => {
	const servers = [
		{ id: 'a', baseUrl: 'http://127.0.0.1:1/v1', available: true, models: [] },
		{ id: 'b', baseUrl: 'http://127.0.0.1:2/v1', available: true, models: ['qwen'] },
	];
	assert.equal(llm.pickInitialServer(servers, 'http://127.0.0.1:1/v1').id, 'b');

	const noModels = [
		{ id: 'a', baseUrl: 'http://127.0.0.1:1/v1', available: true, models: [] },
		{ id: 'b', baseUrl: 'http://127.0.0.1:2/v1', available: true, models: [] },
	];
	assert.equal(llm.pickInitialServer(noModels, 'http://127.0.0.1:2/v1').id, 'b');
	assert.equal(llm.pickInitialServer([{ id: 'x', baseUrl: 'http://127.0.0.1:3/v1', available: false, models: [] }], ''), null);
	assert.equal(llm.pickInitialServer([{ id: 'x', baseUrl: 'http://127.0.0.1:3/v1', available: true }], '').id, 'x');
	assert.equal(llm.normalizeBaseUrl(' http://127.0.0.1:1234/v1/ '), 'http://127.0.0.1:1234/v1');
});

test('extractAssistantText handles OpenAI-compatible choices', () => {
	assert.equal(llm.extractAssistantText({ choices: [{ message: { content: 'ok' } }] }), 'ok');
	assert.equal(llm.extractAssistantText({ choices: [{ text: 'legacy' }] }), 'legacy');
	assert.equal(llm.extractAssistantText({}), '');
});

test('chat keeps request data when the local API cannot be reached', async () => {
	const originalFetch = globalThis.fetch;
	globalThis.fetch = async () => { throw new Error('offline'); };
	try {
		await assert.rejects(llm.chat({ baseUrl: 'http://127.0.0.1:1/v1', model: 'm', prompt: 'p', left: 'l', right: 'r' }), (error) => {
			assert.equal(error.message, 'offline');
			assert.match(error.request.messages[0].content, /## left data:\nl/);
			return true;
		});
	} finally {
		globalThis.fetch = originalFetch;
	}
});
