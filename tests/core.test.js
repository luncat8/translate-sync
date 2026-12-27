// owns: pure-logic tests for core.js (run: node --test tests/)
// edit for: sentence, clipboard, paste, selection and wrap cases
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../core.js');

test('split/join round-trips a trailing newline', () => {
	const lines = core.splitText('a\r\nb\n');
	assert.deepEqual(lines, ['a', 'b', '']);
	assert.equal(core.joinText(lines), 'a\nb\n');
	assert.deepEqual(core.splitText(''), ['']);
});

test('sentence spans include the terminating dot and skip empty runs', () => {
	assert.deepEqual(core.sentenceSpans('a..b.'), [
		{ start: 0, end: 2, text: 'a.' },
		{ start: 3, end: 5, text: 'b.' },
	]);
	assert.deepEqual(core.sentenceSpans('...'), []);
	assert.deepEqual(core.sentenceSpans('1.222'), [
		{ start: 0, end: 2, text: '1.' },
		{ start: 2, end: 5, text: '222' },
	]);
	assert.deepEqual(core.sentenceSpans('b.c.d'), [
		{ start: 0, end: 2, text: 'b.' },
		{ start: 2, end: 4, text: 'c.' },
		{ start: 4, end: 5, text: 'd' },
	]);
});

test('span at offset: caret selects its sentence, dot belongs to the preceding one', () => {
	assert.equal(core.spanAtOffset('1.222', 3).text, '222');
	assert.equal(core.spanAtOffset('1.222', 1).text, '1.');
	assert.equal(core.spanAtOffset('1.222', 0).text, '1.');
	assert.equal(core.spanAtOffset('1.222', 5).text, '222');
	assert.equal(core.spanAtOffset('1.222', 3).index, 1);
	// offset 2 is right after the dot that ends "a.", so it belongs to "a."
	assert.equal(core.spanAtOffset('a..b', 2).text, 'a.');
	assert.equal(core.spanAtOffset('...', 1), null);
});

test('span at offset: caret right after a terminating dot belongs to that sentence', () => {
	// offset 2 sits right after the dot that ends "b." -> first sentence, not "c."
	assert.equal(core.spanAtOffset('b.c.d', 2).text, 'b.');
	assert.equal(core.spanAtOffset('b.c.d', 2).index, 0);
	// offset 4 sits right after the dot that ends "c." -> second sentence
	assert.equal(core.spanAtOffset('b.c.d', 4).text, 'c.');
	// offset 2 in "1.222" is right after "1." -> first sentence
	assert.equal(core.spanAtOffset('1.222', 2).text, '1.');
});

test('clipboard format/parse round-trips, order enforced', () => {
	const text = core.formatClipboard('222', 'c');
	assert.equal(text, '## left data:\n222\n## right data:\nc');
	assert.deepEqual(core.parseClipboard(text), { left: '222', right: 'c' });
	assert.deepEqual(core.parseClipboard(`${text}\n`), { left: '222', right: 'c' });
	assert.deepEqual(core.parseClipboard(text.replace(/\n/g, '\r\n')), { left: '222', right: 'c' });
	assert.deepEqual(core.parseClipboard(core.formatClipboard('a\nb', '')), { left: 'a\nb', right: '' });
	assert.equal(core.parseClipboard('222\nc'), null);
	assert.equal(core.parseClipboard('## right data:\nc\n## left data:\n222'), null);
	// a reply that changed only the right side omits left instead of repeating it unchanged
	assert.deepEqual(core.parseClipboard('## right data:\nc'), { left: null, right: 'c' });
	assert.deepEqual(core.parseClipboard('## right data:\nc\nd'), { left: null, right: 'c\nd' });
});

test('draft example: sentence paste with empty left side', () => {
	const copy = { kind: 'sentence', line: 1, seg: 1 };
	const parsed = core.parseClipboard(core.formatClipboard('', 'c2'));
	const left = core.applyPaste(['x', '1.222'], copy, parsed.left);
	const right = core.applyPaste(['y', 'b.c.d'], copy, parsed.right);
	assert.deepEqual(left, ['x', '1.']);
	assert.deepEqual(right, ['y', 'b.c2d']);
});

test('paste pads missing lines up to the target index', () => {
	const lineCopy = { kind: 'line', line: 3, seg: null };
	assert.deepEqual(core.applyPaste(['a'], lineCopy, 'x'), ['a', '', '', 'x']);
	const sentenceCopy = { kind: 'sentence', line: 2, seg: 0 };
	assert.deepEqual(core.applyPaste(['a'], sentenceCopy, 'hey.'), ['a', '', 'hey.']);
	assert.deepEqual(core.applyPaste(['a'], sentenceCopy, ''), ['a']);
});

test('line paste replaces both sides and splits multi-line text', () => {
	const copy = { kind: 'line', line: 0, seg: null };
	assert.deepEqual(core.applyPaste(['old'], copy, 'new'), ['new']);
	assert.deepEqual(core.applyPaste(['old', 'keep'], copy, 'one\ntwo'), ['one', 'two', 'keep']);
	assert.deepEqual(core.applyPaste(['old'], copy, ''), ['']);
});

test('missing sentence ordinal appends at end of line', () => {
	const copy = { kind: 'sentence', line: 0, seg: 5 };
	assert.deepEqual(core.applyPaste(['a.b'], copy, 'z'), ['a.bz']);
});

test('sentence paste replaces the whole dot-terminated segment and splits multi-line replacements', () => {
	const copy = { kind: 'sentence', line: 0, seg: 1 };
	assert.deepEqual(core.applyPaste(['a.b.c'], copy, 'x\ny'), ['a.x', 'yc']);
	assert.deepEqual(core.applyPaste(['a.b.c'], copy, 'x.'), ['a.x.c']);
});

test('selection text handles partial, backward, empty and missing lines', () => {
	const lines = ['alpha', '', 'gamma', 'delta'];
	const a = { line: 0, offset: 2 };
	const b = { line: 2, offset: 3 };
	assert.deepEqual(core.orderedSelection(b, a), { start: a, end: b });
	assert.equal(core.selectionText(lines, a, b), 'pha\n\ngam');
	assert.equal(core.selectionText(lines, b, a), 'pha\n\ngam');
	assert.equal(core.selectionText(lines, { line: 0, offset: 5 }, { line: 1, offset: 0 }), '\n');
	assert.equal(core.selectionText(lines, { line: 1, offset: 0 }, { line: 2, offset: 0 }), '\n');
	assert.equal(core.selectionText(lines, { line: 3, offset: 2 }, { line: 5, offset: 0 }), 'lta\n\n');
	assert.equal(core.selectionText(lines, { line: 0, offset: 1 }, { line: 0, offset: 4 }), 'lph');
});

test('selection replacement preserves both ends and reports the caret', () => {
	const lines = ['alpha', '', 'gamma', 'delta'];
	const a = { line: 0, offset: 2 };
	const b = { line: 2, offset: 3 };
	assert.deepEqual(core.replaceSelection(lines, b, a, 'X\r\nY'), {
		lines: ['alX', 'Yma', 'delta'], caret: { line: 1, offset: 1 },
	});
	assert.deepEqual(core.replaceSelection(lines, a, b, ''), {
		lines: ['alma', 'delta'], caret: { line: 0, offset: 2 },
	});
	assert.deepEqual(core.replaceSelection(['abc'], { line: 0, offset: 1 }, { line: 0, offset: 2 }, 'xy'), {
		lines: ['axyc'], caret: { line: 0, offset: 3 },
	});
	assert.deepEqual(lines, ['alpha', '', 'gamma', 'delta']);
});

test('selection replacement pads missing rows only when inserting text', () => {
	const lines = ['a'];
	const a = { line: 3, offset: 0 };
	assert.deepEqual(core.replaceSelection(lines, a, a, ''), { lines, caret: a });
	assert.deepEqual(core.replaceSelection(lines, a, { line: 4, offset: 0 }, ''), { lines, caret: a });
	assert.deepEqual(core.replaceSelection(lines, a, a, 'x'), {
		lines: ['a', '', '', 'x'], caret: { line: 3, offset: 1 },
	});
});

test('wrap count with a fake 10px-per-char measurer', () => {
	const measure = (s) => s.length * 10;
	assert.equal(core.wrapCount('', 50, measure), 1);
	assert.equal(core.wrapCount('hello world', 50, measure), 2);
	assert.equal(core.wrapCount('helloworld!', 50, measure), 3);
	assert.equal(core.wrapCount('aa bb cc dd ee', 50, measure), 3);
	assert.equal(core.wrapCount('short', 50, measure), 1);
	assert.equal(core.wrapCount('anything', 0, measure), 1);
});

test('expandTabs pads to the next tab stop', () => {
	assert.equal(core.expandTabs('a\tb'), 'a       b');
	assert.equal(core.expandTabs('\tx'), '        x');
});

test('diff marks identical lines and a one-line edit', () => {
	const same = core.diffLines(['a', 'b'], ['a', 'b']);
	assert.equal(same.changed.size, 0);
	assert.equal(same.added.size, 0);
	assert.equal(same.removed.size, 0);
	assert.deepEqual(same.changeRows, []);
	const edited = core.diffLines(['a', 'b', 'c'], ['a', 'B', 'c']);
	assert.deepEqual([...edited.changed], [1]);
	assert.deepEqual([...edited.added], []);
	assert.deepEqual(edited.changeRows, [1]);
	assert.equal(edited.coarse, false);
});

test('diff distinguishes inserted current lines', () => {
	const diff = core.diffLines(['a', 'c'], ['a', 'b', 'c']);
	assert.deepEqual([...diff.changed], [1]);
	assert.deepEqual([...diff.added], [1]);
	assert.deepEqual(diff.changeRows, [1]);
	assert.equal(diff.removed.size, 0);
});

test('diff attaches removed text to the following current row', () => {
	const diff = core.diffLines(['start', 'old 1', 'old 2', 'middle', 'end'], ['start', 'middle', 'end']);
	assert.equal(diff.changed.size, 0);
	assert.deepEqual(diff.removed.get(1), ['old 1', 'old 2']);
	assert.deepEqual(diff.changeRows, [1]);
	const eof = core.diffLines(['a', 'b'], ['a']);
	assert.deepEqual(eof.removed.get(0), ['b']);
	assert.deepEqual(eof.changeRows, [0]);
});

test('diff handles multiple changed rows and empty inputs', () => {
	const diff = core.diffLines(['a', 'b', 'c', 'd'], ['a', 'B', 'x', 'd']);
	assert.deepEqual([...diff.changed], [1, 2]);
	assert.deepEqual(diff.changeRows, [1, 2]);
	assert.equal(core.diffLines([], []).changeRows.length, 0);
	const inserted = core.diffLines([], ['a']);
	assert.deepEqual([...inserted.added], [0]);
	const removed = core.diffLines(['a'], []);
	assert.deepEqual(removed.removed.get(0), ['a']);
});

test('diff pairs modified rows with their historical line', () => {
	const edited = core.diffLines(['a', 'b', 'c'], ['a', 'B', 'c']);
	assert.equal(edited.pairs.get(1), 'b');
	assert.equal(edited.pairs.size, 1);
	const inserted = core.diffLines(['a', 'c'], ['a', 'b', 'c']);
	assert.equal(inserted.pairs.size, 0);
	const grown = core.diffLines(['a', 'old', 'z'], ['a', 'new1', 'new2', 'z']);
	assert.equal(grown.pairs.get(1), 'old');
	assert.equal(grown.pairs.has(2), false);
	assert.deepEqual([...grown.added], [2]);
	const coarse = core.diffLines(['a', 'b', 'c', 'd'], ['w', 'x', 'y', 'z'], { maxCells: 3 });
	assert.equal(coarse.pairs.size, 0);
});

test('word diff marks identical, changed, inserted and deleted words', () => {
	const same = core.wordDiff('a b  c', 'a b  c');
	assert.equal(same.coarse, false);
	assert.deepEqual(same.base, [{ kind: 'same', text: 'a b  c' }]);
	assert.deepEqual(same.current, [{ kind: 'same', text: 'a b  c' }]);
	const changed = core.wordDiff('the quick brown fox', 'the slow brown fox');
	assert.deepEqual(changed.base, [
		{ kind: 'same', text: 'the ' },
		{ kind: 'del', text: 'quick' },
		{ kind: 'same', text: ' brown fox' },
	]);
	assert.deepEqual(changed.current, [
		{ kind: 'same', text: 'the ' },
		{ kind: 'add', text: 'slow' },
		{ kind: 'same', text: ' brown fox' },
	]);
	const inserted = core.wordDiff('a c', 'a b c');
	assert.deepEqual(inserted.base, [{ kind: 'same', text: 'a c' }]);
	assert.deepEqual(inserted.current, [
		{ kind: 'same', text: 'a ' },
		{ kind: 'add', text: 'b ' },
		{ kind: 'same', text: 'c' },
	]);
	const deleted = core.wordDiff('a b c', 'a c');
	assert.deepEqual(deleted.current, [{ kind: 'same', text: 'a c' }]);
	assert.deepEqual(deleted.base, [
		{ kind: 'same', text: 'a ' },
		{ kind: 'del', text: 'b ' },
		{ kind: 'same', text: 'c' },
	]);
	assert.deepEqual(changed.merged, [
		{ kind: 'same', text: 'the ' },
		{ kind: 'del', text: 'quick' },
		{ kind: 'add', text: 'slow' },
		{ kind: 'same', text: ' brown fox' },
	]);
	assert.deepEqual(inserted.merged, [
		{ kind: 'same', text: 'a ' },
		{ kind: 'add', text: 'b ' },
		{ kind: 'same', text: 'c' },
	]);
	assert.deepEqual(same.merged, [{ kind: 'same', text: 'a b  c' }]);
	assert.deepEqual(core.wordDiff('', 'new line').merged, [{ kind: 'add', text: 'new line' }]);
	assert.deepEqual(core.wordDiff('old line', '').merged, [{ kind: 'del', text: 'old line' }]);
});

test('word diff falls back to whole-line segments over its work cap', () => {
	const diff = core.wordDiff('a b c d', 'w x y z', { maxCells: 3 });
	assert.equal(diff.coarse, true);
	assert.deepEqual(diff.base, [{ kind: 'del', text: 'a b c d' }]);
	assert.deepEqual(diff.current, [{ kind: 'add', text: 'w x y z' }]);
	assert.deepEqual(diff.merged, [
		{ kind: 'del', text: 'a b c d' },
		{ kind: 'add', text: 'w x y z' },
	]);
	assert.deepEqual(core.wordDiff('', 'new').current, [{ kind: 'add', text: 'new' }]);
});

test('next change row steps forward and backward and wraps at both ends', () => {
	const rows = [2, 5, 9];
	assert.equal(core.nextChangeRow(rows, 2, 1), 5);
	assert.equal(core.nextChangeRow(rows, 9, 1), 2);
	assert.equal(core.nextChangeRow(rows, 0, 1), 2);
	assert.equal(core.nextChangeRow(rows, 9, -1), 5);
	assert.equal(core.nextChangeRow(rows, 2, -1), 9);
	assert.equal(core.nextChangeRow(rows, 100, -1), 9);
	assert.equal(core.nextChangeRow([], 0, 1), null);
	assert.equal(core.nextChangeRow([3], 3, 1), 3);
	assert.equal(core.nextChangeRow([3], 3, -1), 3);
});

test('diff uses a coarse middle fallback when its work cap is exceeded', () => {
	const diff = core.diffLines(['a', 'b', 'c', 'd'], ['w', 'x', 'y', 'z'], { maxCells: 3 });
	assert.equal(diff.coarse, true);
	assert.deepEqual([...diff.changed], [0, 1, 2, 3]);
	assert.deepEqual(diff.removed.get(3), ['a', 'b', 'c', 'd']);
	assert.deepEqual(diff.changeRows, [0, 1, 2, 3]);
});

test('changeRatio is 0 for identical text and grows with the rewritten share', () => {
	assert.equal(core.changeRatio('same text', 'same text'), 0);
	const small = core.changeRatio('the quick brown fox jumps', 'the quick red fox jumps');
	const big = core.changeRatio('the quick brown fox jumps', 'completely different');
	assert.ok(small > 0 && small < 0.25, `small=${small}`);
	assert.ok(big > 0.5 && big <= 1, `big=${big}`);
	assert.equal(core.changeRatio('', 'added'), 1);
});

test('next untranslated row skips done rows, blanks and untouched copies', () => {
	const left = ['One', '', 'Two', 'Three', 'Four'];
	const right = ['Eins', '', 'Two', 'Deux'];
	assert.equal(core.nextUntranslatedRow(left, right, 0), 2);
	// the search is inclusive, so a row still open keeps answering until it is filled
	assert.equal(core.nextUntranslatedRow(left, right, 2), 2);
	assert.equal(core.nextUntranslatedRow(left, right, 3), 4);
	// past the last row the search wraps to the earlier gap
	assert.equal(core.nextUntranslatedRow(left, right, 5), 2);
	assert.equal(core.nextUntranslatedRow(left, ['Eins', '', 'Zwei', 'Trois', 'Vier'], 0), null);
	assert.equal(core.nextUntranslatedRow(['One', '  '], ['Uno', ''], 0), null);
	// a letterless row copied across is finished work, but a missing copy still counts
	assert.equal(core.nextUntranslatedRow(['<br/>', 'One'], ['<br/>', 'Uno'], 0), null);
	assert.equal(core.nextUntranslatedRow(['<br/>', 'One'], ['', 'Uno'], 0), 0);
});

test('text matches are case-insensitive, ordered and offset into the original lines', () => {
	const lines = ['Fox fox FOX', 'no hit', 'a foX here'];
	assert.deepEqual(core.textMatches(lines, 'fox'), [
		{ line: 0, start: 0, end: 3 },
		{ line: 0, start: 4, end: 7 },
		{ line: 0, start: 8, end: 11 },
		{ line: 2, start: 2, end: 5 },
	]);
	assert.deepEqual(core.textMatches(lines, ''), []);
	assert.deepEqual(core.textMatches(lines, 'absent'), []);
	// regex metacharacters in the query are plain text, not a pattern
	assert.deepEqual(core.textMatches(['a.b axb'], 'a.b'), [{ line: 0, start: 0, end: 3 }]);
});

test('a pasted path from a renamed checkout still trims to the root', () => {
	const root = '/home/ida/text/translate-sync';
	// an archive unzips as <repo>-main, a second clone may sit under <repo>-<branch>
	assert.deepEqual(core.relPathCandidates('C:/Text/translate-sync-main/draft/example1/source.txt', root), ['draft/example1/source.txt']);
	assert.deepEqual(core.relPathCandidates('/srv/translate-sync/draft/example1/source.txt', '/srv/translate-sync-0.8'), ['draft/example1/source.txt']);
	// an unrelated folder name yields nothing, so no stray tree is written inside the root
	assert.deepEqual(core.relPathCandidates('/srv/other-tool/draft/example1/source.txt', root), []);
});
