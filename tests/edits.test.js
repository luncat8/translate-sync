// owns: tests for the line-edit op log (record, coalesce, drift, undo/redo, validation)
// edit for: op semantics, index shifting, refusal reasons
const test = require('node:test');
const assert = require('node:assert/strict');
const edits = require('../edits.js');

test('replace, insert and delete ops undo and redo at their index', () => {
	edits.reset();
	const left = ['a', 'b', 'c'];
	edits.splice(left, 'left', 1, 1, ['B'], 'edit');
	assert.deepEqual(left, ['a', 'B', 'c']);
	assert.equal(edits.undoAt(1, { left }).ok, true);
	assert.deepEqual(left, ['a', 'b', 'c']);
	assert.equal(edits.redoAt(1, { left }).ok, true);
	assert.deepEqual(left, ['a', 'B', 'c']);

	edits.reset();
	const right = ['x', 'y'];
	edits.splice(right, 'right', 1, 0, ['ins'], 'agent');
	assert.deepEqual(right, ['x', 'ins', 'y']);
	assert.equal(edits.undoAt(1, { right }).ok, true);
	assert.deepEqual(right, ['x', 'y']);
	assert.equal(edits.redoAt(1, { right }).ok, true);
	assert.deepEqual(right, ['x', 'ins', 'y']);

	edits.reset();
	const del = ['x', 'y', 'z'];
	edits.splice(del, 'right', 1, 2, ['Y'], 'edit');
	assert.deepEqual(del, ['x', 'Y']);
	assert.equal(edits.undoAt(1, { right: del }).ok, true);
	assert.deepEqual(del, ['x', 'y', 'z']);
});

test('typing coalesces on one row until the row or kind changes', () => {
	edits.reset();
	const left = ['abc'];
	edits.splice(left, 'left', 0, 1, ['abcd'], 'typing');
	edits.splice(left, 'left', 0, 1, ['abcde'], 'typing');
	edits.splice(left, 'left', 0, 1, ['abcdef'], 'typing');
	assert.equal(edits.ops.length, 1);
	assert.deepEqual(edits.ops[0].before, ['abc']);
	assert.deepEqual(edits.ops[0].after, ['abcdef']);
	assert.equal(edits.undoAt(0, { left }).ok, true);
	assert.deepEqual(left, ['abc']);

	edits.reset();
	const two = ['abc', 'xyz'];
	edits.splice(two, 'left', 0, 1, ['abcd'], 'typing');
	edits.splice(two, 'left', 1, 1, ['xy'], 'typing');
	assert.equal(edits.ops.length, 2);

	edits.reset();
	const kinds = ['abc'];
	edits.splice(kinds, 'left', 0, 1, ['abcd'], 'typing');
	edits.splice(kinds, 'left', 0, 1, ['abcde'], 'edit');
	assert.equal(edits.ops.length, 2);
});

test('an insert above shifts the ops below it, so a row keeps its own undo', () => {
	edits.reset();
	const left = ['a', 'b', 'c', 'd'];
	edits.splice(left, 'left', 2, 1, ['C'], 'edit');
	edits.splice(left, 'left', 0, 0, ['head'], 'edit');
	assert.equal(edits.ops[0].index, 3);
	assert.equal(edits.undoAt(3, { left }).ok, true);
	assert.deepEqual(left, ['head', 'a', 'b', 'c', 'd']);
});

test('undo is refused when the row no longer holds the text the op wrote', () => {
	edits.reset();
	const left = ['a', 'b', 'c'];
	edits.splice(left, 'left', 1, 1, ['B'], 'edit');
	left[1] = 'X';
	const result = edits.undoAt(1, { left });
	assert.equal(result.ok, false);
	assert.equal(result.reason, 'changed');

	edits.reset();
	const redo = ['a', 'b', 'c'];
	edits.splice(redo, 'left', 1, 1, ['B'], 'edit');
	edits.undoAt(1, { left: redo });
	redo[1] = 'Z';
	assert.equal(edits.redoAt(1, { left: redo }).reason, 'changed');
});

test('undo is per row: one row reverts without touching another', () => {
	edits.reset();
	const left = ['a', 'b', 'c'];
	edits.splice(left, 'left', 0, 1, ['A'], 'edit');
	edits.splice(left, 'left', 2, 1, ['C'], 'edit');
	assert.equal(edits.undoAt(0, { left }).ok, true);
	assert.deepEqual(left, ['a', 'b', 'C']);
	assert.equal(edits.canUndoAt(0), false);
	assert.equal(edits.canUndoAt(2), true);
});

test('a new edit on a row discards its redone branch; identical splices are not recorded', () => {
	edits.reset();
	const left = ['a'];
	const op = edits.splice(left, 'left', 0, 1, ['b'], 'edit');
	assert.ok(op);
	assert.equal(edits.record('left', 0, ['b'], ['b'], 'edit'), null);

	edits.undoAt(0, { left });
	assert.equal(edits.canRedoAt(0), true);
	edits.splice(left, 'left', 0, 1, ['c'], 'edit');
	assert.equal(edits.canRedoAt(0), false);
	assert.equal(edits.canUndoAt(0), true);
});

test('revert() reverses one recorded op out of order, for reverting a run step', () => {
	edits.reset();
	const right = ['a', 'b', 'c'];
	const first = edits.splice(right, 'right', 0, 1, ['A'], 'agent');
	const second = edits.splice(right, 'right', 2, 1, ['C'], 'agent');
	assert.deepEqual(right, ['A', 'b', 'C']);
	assert.equal(edits.revert(second, { right }).ok, true);
	assert.deepEqual(right, ['A', 'b', 'c']);
	assert.equal(edits.revert(first, { right }).ok, true);
	assert.deepEqual(right, ['a', 'b', 'c']);
});

test('a row undo scoped to one side ignores the other side at the same index', () => {
	edits.reset();
	const left = ['L1', 'L2'];
	const right = ['R1', 'R2'];
	edits.splice(left, 'left', 1, 1, ['L2 edited'], 'edit');
	edits.splice(right, 'right', 1, 1, ['R2 agent'], 'agent');
	assert.equal(edits.undoAt(1, { right }).ok, true);
	assert.deepEqual(right, ['R1', 'R2']);
	assert.deepEqual(left, ['L1', 'L2 edited']);
	assert.equal(edits.canRedoAt(1, { left }), false);
	assert.equal(edits.canRedoAt(1, { right }), true);
	assert.equal(edits.undoAt(1, { left }).ok, true);
	assert.deepEqual(left, ['L1', 'L2']);
});

test('the log keeps the newest ops up to a long walk length', () => {
	edits.reset();
	const lines = ['x'];
	assert.ok(edits.limit >= 2000, 'a long walk must stay reversible from the op log');
	for (let i = 0; i < edits.limit + 25; i++) edits.splice(lines, 'right', 0, 0, [`v${i}`], 'agent');
	assert.equal(edits.ops.length, edits.limit);
	assert.equal(edits.ops.at(-1).after[0], `v${edits.limit + 24}`);
	assert.equal(edits.ops[0].after[0], 'v25');
	assert.equal(edits.undoAt(0, { right: lines }).ok, true);
});
