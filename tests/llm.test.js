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
});

test('extractAssistantText handles OpenAI-compatible choices', () => {
	assert.equal(llm.extractAssistantText({ choices: [{ message: { content: 'ok' } }] }), 'ok');
	assert.equal(llm.extractAssistantText({ choices: [{ text: 'legacy' }] }), 'legacy');
	assert.equal(llm.extractAssistantText({}), '');
});
