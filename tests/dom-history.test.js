// owns: browser-level checks for the commit row — one button, dated message, fast repeat
// edit for: commit button states, the default message, the note field
const test = require('node:test');
const assert = require('node:assert/strict');
const { jsdom, listen, close, boot, until } = require('./dom-harness.js');
const { server } = require('../server.js');

const NAMES = ['core', 'store', 'links', 'edits', 'editor', 'history', 'llm', 'agent', 'guiTest', 'llmUI', 'project'];
const STAMP = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/;
const STAMP_FIRST = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}( · .+)?$/;
const REV = 'a'.repeat(40);

test('the commit button opens empty, commits with the date, and stays put for the next one',
	{ timeout: 60000 }, async (t) => {
	if (!jsdom) return t.skip('jsdom is not installed (npm i --no-save jsdom)');
	const port = await listen(server);
	t.after(() => close(server));
	const { dom, win, TS, problems } = await boot(port, NAMES);
	t.after(() => dom.window.close());
	const $ = (id) => win.document.getElementById(id);
	assert.ok(await until(() => /history|revision/.test($('historyStatusL').textContent)), 'the page did not finish booting');

	// Git is stubbed: this checks the button and the message, not the repository.
	const commits = [];
	TS.api = Object.assign({}, TS.api, {
		gitStatus: async () => ({ git: true, repo: true, root: '/repo' }),
		gitRevisions: async () => ({ repo: true, revisions: [{ rev: REV, path: 'draft/example1/source.txt', date: '2026-01-01T09:00:00Z', subject: 'earlier' }] }),
		gitShow: async () => ({ rev: REV, path: 'draft/example1/source.txt', text: 'old line\n' }),
		gitCommit: async (path, message, text) => { commits.push({ path, message, text }); return { rev: REV, noop: false, saved: true }; },
	});
	TS.state.left.path = 'draft/example1/source.txt';
	TS.editor.setLines('left', ['Один говорит.', 'Другой возражает.'], { record: false });
	const git = $('chkGit');
	git.checked = false;
	git.dispatchEvent(new win.Event('change', { bubbles: true }));
	git.checked = true;
	git.dispatchEvent(new win.Event('change', { bubbles: true }));
	assert.ok(await until(() => !$('commitL').disabled), 'the history panel never became ready');

	assert.equal($('commitRowL').hidden, true, 'the commit row is open at boot');
	assert.equal($('commitL').textContent, 'Commit this file');
	$('commitL').click();
	assert.equal($('commitRowL').hidden, false, 'the first click did not open the commit row');
	assert.equal($('commitL').textContent, 'Commit now', 'the button did not move to its commit role');
	assert.equal($('commitMsgL').value, '', 'the message field must start empty');
	assert.match($('commitMsgL').placeholder, STAMP_FIRST, 'the placeholder does not show the date that will be used');

	$('commitL').click();
	assert.ok(await until(() => commits.length === 1), 'the second click did not commit');
	assert.equal(commits[0].path, 'draft/example1/source.txt');
	assert.match(commits[0].message, STAMP, 'an empty note must commit with the date alone');
	assert.equal(commits[0].text, 'Один говорит.\nДругой возражает.');
	assert.ok(await until(() => $('commitRowL').hidden), 'the message row did not auto-close after the commit');
	assert.equal($('commitL').textContent, 'Commit this file', 'the button did not return to its idle label');
	assert.equal($('commitMsgL').value, '', 'the used note was not cleared for the next commit');

	// the panel stays busy while the revision list reloads after a commit
	assert.ok(await until(() => !$('commitMsgL').disabled), 'the panel never came back from the commit');
	$('commitL').click();
	assert.equal($('commitRowL').hidden, false, 'the first click after an auto-close did not reopen the row');
	$('commitMsgL').value = 'before the rewrite';
	$('commitL').click();
	assert.ok(await until(() => commits.length === 2), 'the same button did not commit again');
	assert.match(commits[1].message, new RegExp(` ${'before the rewrite'}$`), 'the note was not appended to the date');

	assert.ok(await until(() => !$('commitXL').disabled), 'the commit row never came back from the second commit');
	assert.ok(await until(() => $('commitRowL').hidden), 'the row did not auto-close after the second commit');
	assert.equal($('commitL').textContent, 'Commit this file');
	assert.deepEqual(problems, []);
});
