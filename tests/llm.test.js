const test = require('node:test');
const assert = require('node:assert/strict');
const llm = require('../llm.js');
const core = require('../core.js');

test('buildPrompt reflects checkboxes and includes output format markers', () => {
	const def = llm.buildPrompt({ fixSource: false, translate: true });
	assert.match(def, /First decide for left data whether it needs any change/);
	assert.match(def, /omit the "## left data:" section entirely — never repeat unchanged left data/);
	assert.match(def, /keeping style, rhythm and emphasis/);
	assert.match(def, /## left data:/);
	assert.match(def, /## right data:/);

	const fix = llm.buildPrompt({ fixSource: true, translate: false });
	assert.match(fix, /make a minimal fix only if one is needed/);
	assert.match(fix, /Keep right data unchanged/);
	// a right-only reply parses with left null, meaning left stays as it was
	assert.deepEqual(core.parseClipboard('## right data:\nx'), { left: null, right: 'x' });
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

test('chat keeps a prepared walk prefix and only sends the knobs it was given', async () => {
	const originalFetch = globalThis.fetch;
	const sent = [];
	globalThis.fetch = async (url, init) => {
		sent.push(JSON.parse(init.body));
		return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'consumed: 1' } }] }) };
	};
	try {
		const result = await llm.chat({
			baseUrl: 'http://127.0.0.1:1/v1',
			model: 'm',
			messages: [{ role: 'system', content: 'SYS' }, { role: 'user', content: 'RUN' }, { role: 'user', content: 'STEP' }],
			maxTokens: 42,
			reasoningEffort: 'minimal',
		});
		assert.equal(result.text, 'consumed: 1');
		assert.equal(sent[0].messages[0].role, 'system');
		assert.equal(sent[0].max_tokens, 42);
		assert.equal(sent[0].reasoning_effort, 'minimal');
		assert.equal(sent[0].chat_template_kwargs, undefined);
		await llm.chat({ baseUrl: 'http://127.0.0.1:1/v1', model: 'm', messages: ['plain string turn'], chatTemplateKwargs: { enable_thinking: false } });
		assert.deepEqual(sent[1].messages, [{ role: 'user', content: 'plain string turn' }]);
		assert.deepEqual(sent[1].chat_template_kwargs, { enable_thinking: false });
		assert.equal(sent[1].max_tokens, undefined);
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test('thinking knobs stay empty when the model rejects both labels', () => {
	assert.deepEqual(llm.effortKnobs('off'), { chatTemplateKwargs: { enable_thinking: false } });
	assert.deepEqual(llm.effortKnobs('low'), { reasoningEffort: 'minimal' });
	assert.deepEqual(llm.effortKnobs('plain'), {});
});
