// owns: browser-level checks for pasted paths, remembered view position and the project file
// edit for: what Save project must carry, what Load project must restore, top-of-view restore
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { jsdom, listen, close, boot, until } = require('./dom-harness.js');
const { server, ROOT } = require('../server.js');

const NAMES = ['core', 'store', 'links', 'edits', 'editor', 'history', 'llm', 'agent', 'guiTest', 'llmUI', 'project'];
const SOURCE = ['Один говорит, что уважает начальника.', 'Другой возражает.', 'Третий молчит.', 'С6 рассудил их.', 'Мастерская закрыта.'];
const TARGET = ['One says he respects his boss.', '', 'Third stays silent.', 'S6 settled them.'];

test('a pasted path opens, the position returns to the top, and a project restores everything',
	{ timeout: 60000 }, async (t) => {
	if (!jsdom) return t.skip('jsdom is not installed (npm i --no-save jsdom)');
	const dir = `draft/.dom-project-${process.pid}`;
	fs.mkdirSync(path.join(ROOT, dir), { recursive: true });
	fs.writeFileSync(path.join(ROOT, dir, 'source.txt'), SOURCE.join('\n'));
	fs.writeFileSync(path.join(ROOT, dir, 'target-en.txt'), TARGET.join('\n'));
	t.after(() => fs.rmSync(path.join(ROOT, dir), { recursive: true, force: true }));

	const port = await listen(server);
	t.after(() => close(server));
	const { dom, win, TS, problems } = await boot(port, NAMES);
	t.after(() => dom.window.close());
	const $ = (id) => win.document.getElementById(id);
	assert.ok(await until(() => $('filesL').options.length > 1), 'the file list never loaded');

	// A Windows paste, quoted and from another machine, is trimmed to the served root.
	const pasted = `"C:\\Users\\ida\\Desktop\\translate-sync\\${dir.replace(/\//g, '\\')}\\source.txt"`;
	const paste = new win.Event('paste', { bubbles: true, cancelable: true });
	paste.clipboardData = { getData: () => pasted };
	$('pathL').dispatchEvent(paste);
	assert.equal($('pathL').value, `${dir}/source.txt`);
	$('openL').click();
	assert.ok(await until(() => TS.state.left.path === `${dir}/source.txt`), 'the pasted path did not open');
	assert.equal(TS.state.left.lines.length, SOURCE.length);

	$('pathR').value = `${dir.replace(/\//g, '\\')}\\target-en.txt`;
	$('openR').click();
	assert.ok(await until(() => TS.state.right.path === `${dir}/target-en.txt`), 'a backslashed relative path did not open');

	// Remember where work stopped, then reopen the same file: the row comes back at the
	// top of the view instead of being nudged into the last visible line.
	TS.editor.setActive(3, 'left', { caret: 5 });
	assert.ok(await until(() => TS.store.positionFor(`${dir}/source.txt`)?.line === 3), 'the position was not remembered');
	$('scroll').scrollTop = 0;
	$('status').textContent = '';
	$('openL').click();
	assert.ok(await until(() => /Opened/.test($('status').textContent)), 'the reopen never finished');
	assert.equal(TS.state.activeLine, 3, 'the position was not restored');
	assert.equal($('scroll').scrollTop, 3 * 22, 'the restored row is not at the top of the view');

	TS.links.acceptPair(SOURCE[2], TARGET[2], false);
	TS.links.dirty = true;
	await TS.links.persist();
	TS.store.saveAgentCursor(4, 3);
	TS.state.settings.agentEffort = 'low';

	$('btnProjSave').click();
	const project = path.join(ROOT, dir, 'source.txt.sync');
	assert.ok(await until(() => fs.existsSync(project)), 'the project file was not written');
	const saved = JSON.parse(fs.readFileSync(project, 'utf8'));
	assert.equal(saved.version, 1);
	assert.equal(saved.source, `${dir}/source.txt`);
	assert.equal(saved.target, `${dir}/target-en.txt`);
	assert.deepEqual(saved.view, { line: 3, side: 'left', caret: { left: 5, right: 0 } });
	assert.deepEqual(saved.cursor, [{ source: `${dir}/source.txt`, target: `${dir}/target-en.txt`, leftIndex: 4, rightIndex: 3 }]);
	// the pairs stay in the target's companion; the project only points at it
	assert.equal(saved.links, `${dir}/target-en.txt.links`);
	assert.equal(fs.readFileSync(path.join(ROOT, saved.links), 'utf8'), `${SOURCE[2]}\n${TARGET[2]}\n\n`);
	// only the changed setting is saved, so untouched defaults never shadow a future default
	assert.deepEqual(saved.settings, { agentEffort: 'low' });

	// A fresh page: only the pasted source path is known, everything else comes from the project.
	TS.links.clear();
	TS.state.positions = {};
	TS.state.agentCursor = {};
	TS.state.left.path = '';
	TS.state.right.path = '';
	TS.editor.setLines('left', [''], { record: false });
	TS.editor.setLines('right', [''], { record: false });
	$('pathL').value = `\\\\srv\\share\\copy\\translate-sync\\${dir.replace(/\//g, '\\')}\\source.txt`;
	$('status').textContent = '';
	$('btnProjLoad').click();
	assert.ok(await until(() => /Loaded project/.test($('status').textContent)), `the project did not load: ${$('status').textContent}`);
	assert.equal(TS.state.right.lines.length, TARGET.length);
	assert.equal($('pathL').value, `${dir}/source.txt`);
	assert.equal(TS.state.left.lines.join('\n'), SOURCE.join('\n'));
	assert.ok(TS.links.pairAt(SOURCE[2], TARGET[2]), 'the accepted pair was not restored');
	assert.equal(TS.state.settings.agentEffort, 'low', 'the changed setting was not restored');
	assert.equal(TS.state.settings.wrap, true, 'an unsaved setting did not come from the defaults');
	// the page is another realm, so compare fields instead of objects
	assert.equal(TS.store.agentCursor().leftIndex, 4);
	assert.equal(TS.store.agentCursor().rightIndex, 3);
	assert.equal(TS.state.activeLine, 3);
	assert.equal($('scroll').scrollTop, 3 * 22, 'the loaded project did not put the row at the top');

	// The walk-like loop the project file exists for: land on the next row that needs work.
	$('btnNextGap').click();
	assert.equal(TS.state.activeLine, 4, 'next gap did not jump to the row without a translation');
	assert.equal(TS.state.activeSide, 'right');
	$('btnNextGap').click();
	assert.equal(TS.state.activeLine, 1, 'next gap did not wrap to the blank target row');
	assert.match($('status').textContent, /no translation yet/);
	assert.deepEqual(problems, []);
});
