// owns: walk-contract tests — window shape, answer parsing, validation, cursor advance
// edit for: parser tolerance, guard rules, prompt prefix stability
const test = require('node:test');
const assert = require('node:assert/strict');
const agent = require('../agent.js');

const LEFT = ['a1', 'a2', 'a3', 'a4'];
const RIGHT = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7'];

function links(pairs) {
	const byLeft = new Map();
	const byRight = new Map();
	for (const [left, right] of pairs) {
		if (!byLeft.has(left)) byLeft.set(left, new Map());
		byLeft.get(left).set(right, { left, right });
		if (!byRight.has(right)) byRight.set(right, new Map());
		byRight.get(right).set(left, { left, right });
	}
	return {
		byLeft,
		byRight,
		pairAt: (left, right) => byLeft.get(left)?.get(right),
	};
}

function env(overrides = {}) {
	return { left: LEFT, right: RIGHT, leftIndex: 1, rightIndex: 1, links: links([]), ...overrides };
}

test('buildWindow carries non-empty context before and after both sides and caps the block', () => {
	const view = agent.buildWindow(LEFT, RIGHT, 1, 1, links([]));
	assert.deepEqual(view.leftContext, ['a1']);
	assert.deepEqual(view.leftSource, ['a2', 'a3']);
	assert.deepEqual(view.leftNext, ['a4']);
	assert.deepEqual(view.rightContext, ['r1']);
	assert.deepEqual(view.rightBlock, ['r2', 'r3', 'r4', 'r5']);
	assert.deepEqual(view.rightNext, ['r6', 'r7']);
	const first = agent.buildWindow(LEFT, RIGHT, 0, 0, links([]));
	assert.deepEqual(first.leftContext, []);
	assert.deepEqual(first.rightContext, []);
	const tail = agent.buildWindow(LEFT, RIGHT, 3, RIGHT.length - 1, links([]));
	assert.deepEqual(tail.leftNext, []);
	assert.deepEqual(tail.rightBlock, ['r7']);
	assert.deepEqual(tail.rightNext, []);
});

test('buildWindow skips empty lines when gathering previous and next non-empty context', () => {
	const left = ['intro', '', '', 'new line', '<br/>', 'p1', '', 'p2', 'p3', 'p4'];
	const right = ['intro-tr', '<br/>', 'p1-tr', '', 'p2-tr', 'p3-tr', 'p4-tr', 'p5-tr'];
	const view = agent.buildWindow(left, right, 1, 1, links([]));
	assert.deepEqual(view.leftContext, ['intro']);
	assert.deepEqual(view.leftSource, ['', '']);
	assert.deepEqual(view.leftNext, ['new line', '<br/>', 'p1']);
	assert.deepEqual(view.rightContext, ['intro-tr']);
	assert.deepEqual(view.rightBlock, ['<br/>', 'p1-tr', '', 'p2-tr']);
	assert.deepEqual(view.rightNext, ['p3-tr', 'p4-tr', 'p5-tr']);
});

test('buildWindow carries at most three accepted pairs from the same rows above', () => {
	const store = links([['a1', 'r1'], ['a2', 'r2'], ['a3', 'r3'], ['a0', 'r0']]);
	const aligned = ['r0', 'r1', 'r2', 'r3', 'r4'];
	const view = agent.buildWindow(['a0', 'a1', 'a2', 'a3', 'a4'], aligned, 4, 4, store);
	assert.deepEqual(view.acceptedAbove, [
		{ left: 'a3', right: 'r3' },
		{ left: 'a2', right: 'r2' },
		{ left: 'a1', right: 'r1' },
	]);
});

test('formatStep labels every block so the model can tell context from payload', () => {
	const view = agent.buildWindow(LEFT, RIGHT, 1, 1, links([['a1', 'r1']]));
	const step = agent.formatStep(view);
	for (const label of [
		'[left previous non-empty]', '[left source]', '[left next non-empty]',
		'[right previous non-empty]', '[right current]', '[right next non-empty]',
		'[accepted above]',
	]) {
		assert.ok(step.includes(label), `missing ${label}`);
	}
	assert.match(step, /left "a1" -> right "r1"/);
	assert.ok(step.indexOf('[left previous non-empty]') < step.indexOf('[left source]'));
	assert.ok(step.indexOf('[left source]') < step.indexOf('[left next non-empty]'));
});

test('data rows keep the tab prefix of the answer contract and blanks read as rows', () => {
	const view = agent.buildWindow(['a1', 'a2', 'a3'], ['r1', '', 'r3'], 1, 1, links([]));
	const step = agent.formatStep(view);
	assert.ok(step.includes('\n\ta2\n'), JSON.stringify(step));
	assert.ok(step.includes('\n\t\n'), 'an empty right row lost its tab marker');
	assert.ok(step.includes('[left previous non-empty]\na1'));
	const edges = agent.formatStep(agent.buildWindow(['a1'], ['r1'], 0, 0, links([])));
	assert.match(edges, /\[left previous non-empty\]\n\(none\)/);
	assert.match(edges, /\[left next non-empty\]\n\(none\)/);
	assert.match(edges, /\[right next non-empty\]\n\(none\)/);
});

test('parseAnswer drops prose, fences and blank lines before the contract', () => {
	const raw = [
		'Sure, here is the update:', '',
		'```',
		'consumed: 2',
		'replaced: 1',
		'produced: 2',
		'supersedes:',
		'\tr2',
		'right:',
		'\tR2 new',
		'\tR2b extra',
		'```',
	].join('\n');
	const answer = agent.parseAnswer(raw);
	assert.deepEqual(answer, { consumed: 2, replaced: 1, produced: 2, mismatch: '', left: [], supersedes: ['r2'], right: ['R2 new', 'R2b extra'] });
});

test('parseAnswer tolerates spaced colons and prose after the bodies', () => {
	const answer = agent.parseAnswer('consumed :1\nreplaced = 0\nproduced :1\nright:\n\tR2\nI hope that helps.');
	assert.equal(answer.consumed, 1);
	assert.equal(answer.replaced, 0);
	assert.equal(answer.produced, 1);
	assert.deepEqual(answer.right, ['R2']);
});

test('parseAnswer returns nothing usable for an empty or contract-free answer', () => {
	assert.equal(agent.parseAnswer('').consumed, undefined);
	assert.equal(agent.parseAnswer('The translation is already correct.').right.length, 0);
});

test('a missing translation becomes an insert, never a replacement', () => {
	const answer = { consumed: 1, replaced: 0, produced: 1, supersedes: [], right: ['neu'] };
	const check = agent.validateAnswer(answer, env({ rightIndex: 0 }));
	assert.equal(check.ok, true);
	assert.equal(check.noop, false);
});

test('counts must agree with the number of body lines', () => {
	const base = { consumed: 1, produced: 1, supersedes: [], right: ['x'] };
	assert.match(agent.validateAnswer({ ...base, replaced: 2 }, env()).reason, /supersedes/);
	assert.match(agent.validateAnswer({ ...base, replaced: 1, supersedes: ['r2'], right: [] }, env()).reason, /produced/);
	assert.match(agent.validateAnswer({ ...base, consumed: 0 }, env()).reason, /consumed/);
	assert.match(agent.validateAnswer({ ...base, replaced: 1, produced: 9 }, env()).reason, /produced count/);
});

test('supersedes has to echo the current rows exactly', () => {
	const answer = { consumed: 1, replaced: 2, produced: 1, supersedes: ['r2', 'WRONG'], right: ['x'] };
	assert.equal(agent.validateAnswer(answer, env()).reason, 'supersedes mismatch');
});

test('the walk refuses to read past the end of either column', () => {
	assert.equal(agent.validateAnswer({ consumed: 2, replaced: 0, produced: 1, supersedes: [], right: ['x'] }, env({ leftIndex: 3 })).reason, 'consumed past end');
	assert.equal(agent.validateAnswer({ consumed: 1, replaced: 2, produced: 1, supersedes: ['r7', 'ghost'], right: ['x'] }, env({ rightIndex: RIGHT.length - 1 })).reason, 'supersedes past end');
});

test('superseding an approved right row is refused', () => {
	const store = links([['other', 'r2']]);
	const answer = { consumed: 1, replaced: 1, produced: 1, supersedes: ['r2'], right: ['changed'] };
	assert.equal(agent.validateAnswer(answer, env({ links: store })).reason, 'approved right superseded');
});

test('an answer contradicting an approved translation is refused', () => {
	const store = links([['a2', 'genehmigt']]);
	const answer = { consumed: 1, replaced: 0, produced: 1, supersedes: [], right: ['anderes'] };
	assert.equal(agent.validateAnswer(answer, env({ links: store })).reason, 'contradicts accepted translation');
	const same = { consumed: 1, replaced: 0, produced: 1, supersedes: [], right: ['genehmigt'] };
	assert.equal(agent.validateAnswer(same, env({ links: store })).ok, true);
});

test('an all-blank translation of a non-empty source is refused', () => {
	const answer = { consumed: 1, replaced: 0, produced: 1, supersedes: [], right: ['   '] };
	assert.equal(agent.validateAnswer(answer, env()).reason, 'empty translation');
});

test('an answer that rewrites nothing is reported as a noop', () => {
	const answer = { consumed: 1, replaced: 2, produced: 2, supersedes: ['r2', 'r3'], right: ['r2', 'r3'] };
	const check = agent.validateAnswer(answer, env());
	assert.equal(check.ok, true);
	assert.equal(check.noop, true);
});

test('a keep answer omits supersedes and writes only the unchanged translation', () => {
	const answer = agent.parseAnswer('consumed: 1\nreplaced: 2\nproduced: 2\nright:\n\tr2\n\tr3');
	assert.deepEqual(answer.supersedes, []);
	assert.deepEqual(answer.right, ['r2', 'r3']);
	assert.deepEqual(agent.validateAnswer(answer, env()), { ok: true, noop: true });
	assert.equal(agent.caseLabel(answer, true), 'keep');
});

test('changing a row without quoting it in supersedes is refused', () => {
	const answer = agent.parseAnswer('consumed: 1\nreplaced: 1\nproduced: 1\nright:\n\tchanged');
	assert.equal(agent.validateAnswer(answer, env()).reason, 'supersedes lines');
	const dropped = agent.parseAnswer('consumed: 1\nreplaced: 2\nproduced: 1\nright:\n\tr2');
	assert.equal(agent.validateAnswer(dropped, env()).reason, 'supersedes lines');
});

test('keeping a blank row over a non-empty source is still an empty translation', () => {
	const answer = { consumed: 1, replaced: 1, produced: 1, supersedes: [], right: [''] };
	const check = agent.validateAnswer(answer, env({ left: ['a2'], right: [''], leftIndex: 0, rightIndex: 0 }));
	assert.equal(check.reason, 'empty translation');
});

test('advance moves both cursors by the answered counts', () => {
	assert.deepEqual(agent.advance({ leftIndex: 1, rightIndex: 1 }, { consumed: 2, produced: 1 }), { leftIndex: 3, rightIndex: 2 });
	assert.deepEqual(agent.advance({ leftIndex: 1, rightIndex: 1 }, {}), { leftIndex: 1, rightIndex: 1 });
});

test('the system prompt states direction, minimal changes and the answer contract', () => {
	const text = agent.DEFAULT_SYSTEM;
	for (const phrase of ['left text is the updated source', 'may not exist', 'minimal changes', 'keeping style, rhythm and emphasis', 'Decide first whether the right side needs any change', 'write only the translation', 'consumed:', 'replaced:', 'produced:', 'supersedes:', 'right:']) {
		assert.ok(text.includes(phrase), `missing "${phrase}"`);
	}
});

test('the prompt prefix is stable while only the step changes', () => {
	const a = ['SYS', 'RUN', 'step one'];
	const b = ['SYS', 'RUN', 'step two'];
	assert.equal(agent.hashPrefix(a), agent.hashPrefix(b));
	assert.notEqual(agent.hashPrefix(a), agent.hashPrefix(['SYS changed', 'RUN', 'step one']));
	assert.notEqual(agent.hashPrefix(a), agent.hashPrefix(['SYS', 'RUN changed', 'step one']));
});

test('the step window is the only part of the message list that changes', () => {
	const view = agent.buildWindow(LEFT, RIGHT, 1, 1, links([]));
	assert.deepEqual(view.leftSource, ['a2', 'a3']);
	assert.equal(agent.maxTokensFor(view) > 0, true);
});

test('a mismatch answer carries no counts and writes nothing', () => {
	const answer = agent.parseAnswer('Looking at this…\nmismatch: the right rows are a different scene');
	assert.equal(answer.mismatch, 'the right rows are a different scene');
	assert.equal(answer.consumed, undefined);
	const check = agent.validateAnswer(answer, env());
	assert.deepEqual(check, { ok: true, mismatch: true });
	const bare = agent.parseAnswer('mismatch:');
	assert.equal(bare.mismatch, 'mismatch');
	assert.deepEqual(agent.validateAnswer(bare, env()), { ok: true, mismatch: true });
});

test('parseAnswer preserves a trailing tab-only empty row under right:', () => {
	const raw = 'consumed: 1\nreplaced: 0\nproduced: 1\nright:\n\t';
	const answer = agent.parseAnswer(raw);
	assert.deepEqual(answer.right, ['']);
	const check = agent.validateAnswer(answer, env({ left: [''], right: ['<br/>'], leftIndex: 0, rightIndex: 0 }));
	assert.deepEqual(check, { ok: true, noop: false });
	const fenced = agent.parseAnswer(`\`\`\`\n${raw}\n\`\`\``);
	assert.deepEqual(fenced.right, ['']);
});

test('an empty translation is rejected when any consumed source row is non-empty', () => {
	const answer = { consumed: 2, replaced: 0, produced: 1, supersedes: [], right: [''] };
	assert.equal(agent.validateAnswer(answer, env({ left: ['', 'text'], leftIndex: 0 })).reason, 'empty translation');
});

test('a left block fixes the source lines it consumed', () => {
	const answer = agent.parseAnswer('consumed: 1\nreplaced: 1\nproduced: 1\nleft:\n\ta2 fixed\nsupersedes:\n\tr2\nright:\n\tR2');
	assert.deepEqual(answer.left, ['a2 fixed']);
	const check = agent.validateAnswer(answer, env());
	assert.deepEqual(check, { ok: true, noop: false });
	assert.deepEqual(agent.leftFix(answer, LEFT, 1, 1), ['a2 fixed']);
});

test('an echoed left block is the no-fix decision, and a wrong line count is refused', () => {
	const echoed = agent.parseAnswer('consumed: 1\nreplaced: 0\nproduced: 1\nleft:\n\ta2\nright:\n\tR2');
	assert.equal(agent.validateAnswer(echoed, env()).ok, true);
	assert.equal(agent.leftFix(echoed, LEFT, 1, 1), null);
	const short = agent.parseAnswer('consumed: 2\nreplaced: 0\nproduced: 1\nleft:\n\ta2 fixed\nright:\n\tR2');
	assert.equal(agent.validateAnswer(short, env()).reason, 'left lines');
});

test('caseLabel names what the counts decided', () => {
	assert.equal(agent.caseLabel({ consumed: 1, replaced: 0, produced: 1 }, false), 'fill');
	assert.equal(agent.caseLabel({ replaced: 1, produced: 1 }, true), 'keep');
	assert.equal(agent.caseLabel({ replaced: 1, produced: 2 }, false), 'split');
	assert.equal(agent.caseLabel({ replaced: 2, produced: 1 }, false), 'merge');
	assert.equal(agent.caseLabel({ replaced: 1, produced: 1 }, false), 'update');
	assert.equal(agent.caseLabel({ mismatch: 'other scene', replaced: 1, produced: 1 }, false), 'mismatch');
});
