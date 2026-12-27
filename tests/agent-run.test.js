// owns: headless walk-loop tests against stubbed editor/llm/links
// edit for: run control, apply semantics, KV prefix stability
const test = require('node:test');
const assert = require('node:assert/strict');
const agent = require('../agent.js');
const edits = require('../edits.js');
const core = require('../core.js');
const { makeLinks } = require('./links-stub.js');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, limit = 200) {
	for (let i = 0; i < limit; i++) {
		if (predicate()) return true;
		await sleep(1);
	}
	return false;
}

const re = (n) => `consumed: 1\nreplaced: 1\nproduced: 1\nsupersedes:\n\tr${n}\nright:\n\tR${n}`;
const GAP = 'consumed: 1\nreplaced: 0\nproduced: 1\nright:\n\tR-inserted';

function logHas(re2) {
	return agent.state.log.some((entry) => re2.test(entry));
}

function harness(answer, options = {}) {
	const left = (options.left || ['a1', 'a2', 'a3']).slice();
	const right = (options.right || ['r1', 'r2', 'r3']).slice();
	const calls = [];
	const splices = [];
	const status = [];
	const writes = [];
	const commits = [];
	const refreshed = [];
	Object.assign(globalThis.TS, {
		state: {
			left: { lines: left, path: 'l.txt' },
			right: { lines: right, path: 'r.txt' },
			activeLine: 0,
			activeSide: 'left',
			settings: {
				llmServer: 'http://x/v1',
				llmModel: 'm',
				agentOnReject: options.onReject,
				agentEffort: options.effort || 'off',
				agentCheckpoint: options.checkpoint !== false,
			},
		},
		editor: {
			spliceLines(side, index, deleteCount, parts) {
				splices.push({ side, index, deleteCount, parts: parts.slice() });
				return edits.splice(right, side, index, deleteCount, parts, 'agent');
			},
			setActive() {},
			invalidateAll() {},
			render() {},
			onStateChange() {},
		},
		links: makeLinks(options.accepted),
		llm: {
			async chat(request) {
				calls.push(request);
				if (options.fail) throw new Error(options.fail);
				const next = typeof answer === 'function' ? answer(calls.length - 1, request) : answer;
				return { text: next, request: {}, response: {} };
			},
			effortKnobs: () => ({}),
			async thinkingKnobs() { return {}; },
			addLog() {},
		},
		store: { saveSoon() {}, saveAgentCursor() {}, agentCursor: () => null },
		core,
		history: { saved(side) { refreshed.push(side); } },
		api: {
			async write(path, text) { writes.push({ path, text }); return { path, size: text.length }; },
			async gitCommit(path, message, text) { commits.push({ path, message, text }); return { rev: 'deadbeef123', noop: false, saved: true }; },
		},
	});
	edits.reset();
	agent.state.saveDelay = 0;
	agent.state.onStatus = (text) => status.push(text);
	agent.state.onStep = null;
	agent.state.log = [];
	agent.state.cursor = null;
	agent.state.running = false;
	agent.state.stopRequested = false;
	return { calls, splices, right, left, status, writes, commits, refreshed };
}

test('the walk inserts a missing translation without deleting anything', async () => {
	const h = harness((index) => [re(1), GAP, re(2)][index]);
	agent.start(0);
	assert.ok(await waitFor(() => !agent.state.running), 'walk did not finish');
	assert.deepEqual(h.right, ['R1', 'R-inserted', 'R2', 'r3']);
	assert.deepEqual(h.splices.map((s) => [s.side, s.index, s.deleteCount, s.parts]), [
		['right', 0, 1, ['R1']],
		['right', 1, 0, ['R-inserted']],
		['right', 2, 1, ['R2']],
	]);
	assert.equal(agent.state.cursor.done, 3);
	assert.equal(agent.state.cursor.leftIndex, 3);
});

test('a one-to-one answer becomes an accepted pair, a split one does not', async () => {
	const h = harness((index) => [re(1), GAP, re(2)][index]);
	agent.start(0);
	assert.ok(await waitFor(() => !agent.state.running), 'walk did not finish');
	const linked = globalThis.TS.links;
	assert.ok(linked.pairAt('a1', 'R1'), 'the updated row was not linked');
	assert.ok(linked.pairAt('a2', 'R-inserted'), 'the filled row was not linked');
	assert.ok(linked.persisted > 0, 'the companion was never written with the run');

	const split = harness('consumed: 1\nreplaced: 1\nproduced: 2\nsupersedes:\n\tr1\nright:\n\tR1a\n\tR1b');
	agent.start(0);
	assert.ok(await waitFor(() => !agent.state.running), 'split walk did not finish');
	assert.ok(!globalThis.TS.links.pairAt('a1', 'R1a'), 'a row split in two must not claim a pair');
});

test('the system and run header stay identical across steps while the step changes', async () => {
	const h = harness((index) => re(index + 1));
	agent.start(0);
	assert.ok(await waitFor(() => !agent.state.running));
	assert.equal(h.calls.length, 3);
	assert.equal(h.calls[0].messages.length, 3);
	assert.equal(h.calls[0].messages[0].role, 'system');
	const prefix = h.calls[0].messages.slice(0, 2).map((m) => m.content);
	for (const call of h.calls.slice(1)) {
		assert.deepEqual(call.messages.slice(0, 2).map((m) => m.content), prefix);
		assert.notEqual(call.messages[2].content, h.calls[0].messages[2].content);
	}
});

test('already linked rows advance without a request', async () => {
	const h = harness(GAP, { left: ['a1', 'a2'], right: ['r1', 'r2'], accepted: [['a1', 'r1']] });
	agent.start(0);
	assert.ok(await waitFor(() => !agent.state.running));
	assert.equal(h.calls.length, 1);
	assert.ok(logHas(/line 1 linked/));
	assert.equal(agent.state.cursor.skipped, 1);
	assert.deepEqual(h.right, ['r1', 'R-inserted', 'r2']);
});

test('a broken answer stops the run and changes nothing', async () => {
	const h = harness('I think the translation is fine.');
	agent.start(0);
	assert.ok(await waitFor(() => !agent.state.running));
	assert.equal(h.splices.length, 0);
	assert.deepEqual(h.right, ['r1', 'r2', 'r3']);
	assert.equal(agent.state.cursor.failed, 1);
	assert.ok(logHas(/stopped on line 1/));
	assert.ok(logHas(/rejected: consumed count · I think the translation is fine/));
});

test('a keep answer writes nothing, advances, and links the unchanged row', async () => {
	const keep = (n) => `consumed: 1\nreplaced: 1\nproduced: 1\nright:\n\tr${n}`;
	const h = harness((index) => [keep(1), re(2), keep(3)][index]);
	agent.start(0);
	assert.ok(await waitFor(() => !agent.state.running), 'walk did not finish');
	assert.equal(h.calls.length, 3);
	assert.deepEqual(h.splices.map((s) => [s.side, s.index, s.deleteCount, s.parts]), [['right', 1, 1, ['R2']]]);
	assert.deepEqual(h.right, ['r1', 'R2', 'r3']);
	assert.equal(agent.state.cursor.done, 3);
	assert.ok(logHas(/line 1 keep \(1\/1\/1\).*linked/));
	assert.ok(globalThis.TS.links.pairAt('a1', 'r1'), 'the kept row was not linked');
});

test('reject policy skip moves past the line and keeps walking', async () => {
	const h = harness((index) => (index === 0 ? 'nonsense' : re(1)), {
		left: ['a1', 'a2'],
		right: ['r1', 'r2'],
		onReject: 'skip',
	});
	agent.start(0);
	assert.ok(await waitFor(() => !agent.state.running));
	assert.equal(h.calls.length, 2);
	assert.equal(agent.state.cursor.skipped, 1);
	assert.equal(agent.state.cursor.done, 1);
	assert.deepEqual(h.right, ['R1', 'r2']);
	assert.ok(logHas(/line 1 rejected: consumed count/));
});

test('a transport error stops the run instead of looping', async () => {
	const h = harness(null, { fail: 'connection refused' });
	agent.start(0);
	assert.ok(await waitFor(() => !agent.state.running));
	assert.equal(h.calls.length, 1);
	assert.ok(logHas(/stopped on line 1: request failed/));
});

test('stop ends the walk after the request in flight', async () => {
	const h = harness((index) => {
		if (index === 1) agent.stop();
		return re(index + 1);
	});
	agent.start(0);
	assert.ok(await waitFor(() => !agent.state.running));
	assert.equal(h.calls.length, 2);
	assert.equal(agent.state.running, false);
});

test('an exhausted source ends the run and reports trailing rows', async () => {
	const h = harness(re(1), { left: ['a1'], right: ['r1', 'r2', 'r3'] });
	agent.start(0);
	assert.ok(await waitFor(() => !agent.state.running));
	assert.equal(h.calls.length, 1);
	assert.deepEqual(h.right, ['R1', 'r2', 'r3']);
	assert.ok(logHas(/source exhausted/));
	assert.match(h.status.at(-1), /2 untranslated trailing rows/);
	assert.equal(h.status.slice(0, -1).some((line) => line.includes('trailing')), false, 'trailing rows reported mid-run');
});

test('start refuses to walk without two open files', async () => {
	const h = harness(re(1), { left: [], right: [] });
	assert.equal(agent.start(0), false);
	assert.equal(h.calls.length, 0);
	assert.match(h.status.at(-1), /Open both files/);
});

test('revertRun rolls the walk back to where it started', async () => {
	harness((index) => re(index + 1));
	agent.start(0);
	assert.ok(await waitFor(() => !agent.state.running));
	assert.deepEqual(globalThis.TS.state.right.lines, ['R1', 'R2', 'R3']);
	assert.equal(agent.revertRun(), 3);
	assert.deepEqual(globalThis.TS.state.right.lines, ['r1', 'r2', 'r3']);
	assert.deepEqual([agent.state.cursor.leftIndex, agent.state.cursor.rightIndex], [0, 0]);
	assert.equal(agent.state.cursor.stepOps.length, 0);
	assert.ok(logHas(/reverted 3 steps/));
});

test('a step whose row the user edited by hand stops the rollback', async () => {
	harness((index) => re(index + 1));
	agent.start(0);
	assert.ok(await waitFor(() => !agent.state.running));
	globalThis.TS.state.right.lines[1] = 'typed by hand';
	assert.equal(agent.revertRun(), 1);
	assert.deepEqual(globalThis.TS.state.right.lines, ['R1', 'typed by hand', 'r3']);
	assert.deepEqual([agent.state.cursor.leftIndex, agent.state.cursor.rightIndex], [2, 2]);
	assert.equal(agent.state.cursor.stepOps.length, 2);
});

test('a remembered alignment resumes on the saved row pair', async () => {
	harness(re(2), { left: ['a1', 'a2', 'a3'], right: ['r1', 'r2', 'r3'] });
	globalThis.TS.store.agentCursor = () => ({ leftIndex: 2, rightIndex: 1 });
	agent.start();
	assert.deepEqual([agent.state.cursor.leftIndex, agent.state.cursor.rightIndex], [2, 1]);
	await waitFor(() => !agent.state.running);
	assert.deepEqual(globalThis.TS.state.right.lines, ['r1', 'R2', 'r3']);
});

test('a saved cursor for another row does not move the right side', async () => {
	harness(re(3), { left: ['a1', 'a2', 'a3'], right: ['r1', 'r2', 'r3'] });
	globalThis.TS.store.agentCursor = () => ({ leftIndex: 0, rightIndex: 4 });
	agent.start(2);
	assert.deepEqual([agent.state.cursor.leftIndex, agent.state.cursor.rightIndex], [2, 2]);
	await waitFor(() => !agent.state.running);
	assert.deepEqual(globalThis.TS.state.right.lines, ['r1', 'r2', 'R3']);
});

test('the run starts from a git checkpoint and saves without committing', async () => {
	const h = harness((index) => re(index + 1));
	agent.start(0);
	assert.ok(await waitFor(() => !agent.state.running));
	assert.deepEqual(h.commits.map((c) => c.path), ['l.txt', 'r.txt']);
	assert.match(h.commits[0].message, /^translate-sync walk start \d\d-\d\d$/);
	assert.deepEqual(h.commits[1].text, 'r1\nr2\nr3');
	assert.deepEqual(h.commits[0].text, 'a1\na2\na3');
	assert.equal(h.writes.length, 1, 'the run saved more than once');
	assert.match(h.writes[0].text, /R3/);
	assert.deepEqual(h.refreshed, ['right']);
	assert.equal(globalThis.TS.state.right.dirty, false);
	assert.ok(logHas(/left checkpoint deadbee/));
});

test('checkpoint off walks without touching git', async () => {
	const h = harness((index) => re(index + 1), { checkpoint: false });
	agent.start(0);
	assert.ok(await waitFor(() => !agent.state.running));
	assert.equal(h.commits.length, 0);
	assert.ok(logHas(/git checkpoint off/));
});

test('a model mismatch stops the run without writing anything', async () => {
	const h = harness('mismatch: these rows are a different scene entirely');
	agent.start(0);
	assert.ok(await waitFor(() => !agent.state.running));
	assert.equal(h.splices.length, 0);
	assert.deepEqual(h.right, ['r1', 'r2', 'r3']);
	assert.equal(agent.state.cursor.halted, 1);
	assert.ok(logHas(/line 1 halted: the model says the rows do not match/));
	assert.ok(logHas(/halted on line 1/));
});

test('two blank rows step past without a request', async () => {
	const h = harness((index) => (index === 0 ? re(1) : re(3)), { left: ['a1', '', 'a3'], right: ['r1', '', 'r3'] });
	agent.start(0);
	assert.ok(await waitFor(() => !agent.state.running));
	assert.equal(h.calls.length, 2);
	assert.ok(logHas(/line 2 blank/));
	assert.deepEqual(h.right, ['R1', '', 'R3']);
});

test('an empty source row over a filled target row goes to the LLM and halts on mismatch', async () => {
	const h = harness(
		(index) => (index === 0 ? re(1) : 'mismatch: no source text, target row is not empty'),
		{ left: ['a1', '', 'a3', 'a4'], right: ['r1', 'r2', 'r3'] },
	);
	agent.start(0);
	assert.ok(await waitFor(() => !agent.state.running));
	assert.equal(h.calls.length, 2);
	const step2 = h.calls[1].messages[2].content;
	assert.match(step2, /\[left source\]\n\t\n\ta3/);
	assert.match(step2, /\[left next non-empty\]\na4/);
	assert.deepEqual(h.right, ['R1', 'r2', 'r3']);
	assert.equal(agent.state.cursor.halted, 1);
	assert.ok(logHas(/line 2 halted: the model says the rows do not match: no source text, target row is not empty/));
});

test('an empty source row before an inserted line inserts a blank row and continues', async () => {
	const h = harness(
		(index) => [
			re(1),
			'consumed: 1\nreplaced: 0\nproduced: 1\nright:\n\t',
			'consumed: 1\nreplaced: 0\nproduced: 1\nright:\n\tNEW',
			'consumed: 1\nreplaced: 1\nproduced: 1\nsupersedes:\n\t<br/>\nright:\n\t<br/>',
		][index],
		{ left: ['a1', '', 'new', '<br/>'], right: ['r1', '<br/>'] },
	);
	agent.start(0);
	assert.ok(await waitFor(() => !agent.state.running));
	assert.equal(h.calls.length, 4);
	assert.deepEqual(h.right, ['R1', '', 'NEW', '<br/>']);
	assert.equal(agent.state.cursor.halted, 0);
	assert.equal(agent.state.cursor.done, 4);
});

test('an empty source row with no target row left simply advances', async () => {
	const h = harness(re(1), { left: ['a1', ''], right: ['r1'] });
	agent.start(0);
	assert.ok(await waitFor(() => !agent.state.running));
	assert.equal(h.calls.length, 1);
	assert.deepEqual(h.right, ['R1']);
	assert.equal(agent.state.cursor.halted, 0);
});

test('a failed save is reported and the walk keeps its buffer', async () => {
	const h = harness((index) => re(index + 1));
	globalThis.TS.api.write = async () => { throw new Error('disk full'); };
	agent.start(0);
	assert.ok(await waitFor(() => agent.state.cursor.saveErrors === 1), 'the failed write was never reported');
	assert.deepEqual(h.right, ['R1', 'R2', 'R3']);
	assert.ok(logHas(/save failed: disk full/));
	assert.match(h.status.at(-1), /save failed 1x/);
	assert.equal(h.calls.length, 3, 'a save failure stopped the walk');
	globalThis.TS.state.right.dirty = true;
	agent.revertRun();
	await waitFor(() => agent.state.cursor.saveErrors === 2);
	assert.match(agent.state.log.join('\n'), /save failed: disk full/);
});

test('revertRun skips rows the user already undid instead of stopping', async () => {
	harness((index) => re(index + 1));
	agent.start(0);
	assert.ok(await waitFor(() => !agent.state.running));
	assert.equal(edits.undoAt(1, { right: globalThis.TS.state.right.lines }).ok, true);
	TS.editor.invalidateAll();
	assert.deepEqual(globalThis.TS.state.right.lines, ['R1', 'r2', 'R3']);
	assert.equal(agent.revertRun(), 2);
	assert.deepEqual(globalThis.TS.state.right.lines, ['r1', 'r2', 'r3']);
	assert.ok(logHas(/reverted 2 steps/));
});
