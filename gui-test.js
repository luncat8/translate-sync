// owns: the GUI test fixture and the in-app browser checks
// edit for: test text, new checks, what the test button runs
(function (root) {
	const TS = (root.TS ||= {});
	const $ = (id) => root.document.getElementById(id);
	const state = TS.state;
	const core = TS.core;
	const raf2 = () => new Promise((resolve) => root.requestAnimationFrame(() => root.requestAnimationFrame(resolve)));
	const ask = (message) => root.confirm(message);

	let ui = {};
	const setStatus = (text) => ui.setStatus(text);
	const sideText = (side, index) => ui.sideText(side, index);
	const copyOnly = (kind) => ui.copyOnly(kind);
	const applyPasteText = (text) => ui.applyPasteText(text);

	function makeFixtureLines(word) {
		const lines = [];
		for (let i = 1; i <= 600; i++) {
			const long = i % 50 === 0;
			lines.push(long
				? `${i}. ${(`long ${word} sentence with several words to wrap. `).repeat(10)}end${i}`
				: `${i}.alpha ${word} beta.gamma ${word} delta`);
		}
		return lines;
	}

	function fillTestText(force) {
		if (!force && (state.left.dirty || state.right.dirty) && !ask('Replace both buffers with GUI test text? Unsaved edits will be lost.'))
			return false;
		TS.editor.setLines('left', makeFixtureLines('left'), { record: false });
		TS.editor.setLines('right', makeFixtureLines('right'), { record: false });
		void TS.links.detach();
		state.left.path = '';
		state.right.path = '';
		state.left.dirty = false;
		state.right.dirty = false;
		$('pathL').value = '';
		$('pathR').value = '';
		TS.editor.setActive(350, 'left', { caret: 3 });
		TS.editor.scrollToLine(350);
		return true;
	}

	function assert(cond, message) {
		if (!cond) throw new Error(message);
	}

	async function runGuiChecks() {
		const results = [];
		const check = async (name, fn) => {
			try {
				await fn();
				results.push(`PASS ${name}`);
			} catch (error) {
				results.push(`FAIL ${name}: ${error.message}`);
			}
		};
		// A run starts empty: lines from the previous run must not stand in for results
		// that do not exist yet.
		$('testPanel').hidden = true;
		$('testResults').textContent = '';
		fillTestText(true);
		await raf2();
		await check('selected line Y and numbers align on both sides', async () => {
			TS.editor.setActive(350, 'left', { caret: 3 });
			TS.editor.scrollToLine(350);
			await raf2();
			const row = TS.editor.rowEl(350);
			assert(row, 'row 350 is not rendered');
			assert(row.classList.contains('selected'), 'row 350 is not selected');
			assert(row._gL.textContent === '351' && row._gR.textContent === '351', `gutters are "${row._gL.textContent}"/"${row._gR.textContent}"`);
			assert(row._taL.offsetTop === row._taR.offsetTop, 'cell Y differs between sides');
		});
		await check('sentence round-trip matches the draft example', async () => {
			TS.editor.setLineText('left', 350, '1.222');
			TS.editor.setLineText('right', 350, 'b.c.d');
			TS.editor.setActive(350, 'left', { caret: 3 });
			const copied = copyOnly('sentence');
			assert(copied === core.formatClipboard('222', 'c.'), `copied ${JSON.stringify(copied)}`);
			assert(applyPasteText(core.formatClipboard('', 'c2')), 'paste was rejected');
			assert(sideText('left', 350) === '1.', `left is "${sideText('left', 350)}"`);
			assert(sideText('right', 350) === 'b.c2d', `right is "${sideText('right', 350)}"`);
		});
		await check('caret sentence is highlighted in both panes', async () => {
			TS.editor.setLineText('left', 350, '1.222');
			TS.editor.setLineText('right', 350, 'b.c.d');
			TS.editor.setActive(350, 'left', { caret: 3 });
			TS.editor.render();
			const row = TS.editor.rowEl(350);
			assert(row, 'row 350 is not rendered');
			assert(row._cL._sentKey && row._cR._sentKey, 'sentence highlight missing on a side');
			assert(row._cL._hiBoxes.some((b) => b.style.display !== 'none'), 'left highlight box hidden');
			assert(row._cR._hiBoxes.some((b) => b.style.display !== 'none'), 'right highlight box hidden');
		});
		await check('line-number press: hold peeks diff, click pins, Shift+click shows previous plain', async () => {
			TS.editor.setLineText('left', 350, 'the new fox');
			TS.editor.setHistory('left', {
				changed: new Set([350]), added: new Set(), removed: new Map(),
				pairs: new Map([[350, 'the old fox']]), coarse: false, changeRows: [350],
			});
			TS.editor.setActive(350, 'left', { caret: 0 });
			TS.editor.render();
			const row = TS.editor.rowEl(350);
			const gno = row._gL;
			const press = (shift) => {
				gno.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 9, shiftKey: shift }));
				gno.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 9, shiftKey: shift }));
				gno.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: shift }));
			};
			gno.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 9 }));
			assert(row._cL.querySelector('.diffDel')?.textContent === 'old', 'hold does not strike the removed word');
			assert(row._cL.querySelector('.diffAdd')?.textContent === 'new', 'hold does not mark the added word');
			assert(row._taL.value === 'the new fox', 'hold changed the buffer');
			assert(TS.editor.preview && !TS.editor.preview.pinned && TS.editor.preview.mode === 'diff', 'hold is not an unpinned diff peek');
			gno.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 9 }));
			gno.dispatchEvent(new MouseEvent('click', { bubbles: true }));
			assert(TS.editor.preview?.pinned && TS.editor.preview.mode === 'diff', 'quick click did not pin the diff');
			press(true);
			assert(TS.editor.preview?.pinned && TS.editor.preview.mode === 'base', 'Shift+press did not switch to the previous version');
			assert(!row._cL.querySelector('.diffDel, .diffAdd'), 'previous version plain still carries diff marks');
			assert(row._cL._text.textContent.startsWith('the old fox'), 'previous version plain shows the wrong line');
			press(false);
			assert(TS.editor.preview?.mode === 'diff', 'plain press did not switch back to the diff');
			press(false);
			assert(TS.editor.preview === null, 'second plain click did not close the preview');
			press(false);
			assert(TS.editor.preview?.pinned, 'click did not pin the diff again');
			assert(TS.editor.isPreviewCell(row._cL) && !TS.editor.isPreviewCell(row._cR), 'pinned preview does not own its cell');
			row._cL._text.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
			assert(TS.editor.preview?.pinned && TS.editor.preview.line === 350, 'press on the pinned preview cell reverted it to the current version');
			row._cL._text.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, button: 0 }));
			assert(TS.editor.preview?.pinned && !TS.editor.selection, 'double-click on the pinned preview hijacked the selection');
			gno.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 9 }));
			TS.editor.gutterPress.at -= 1000;
			gno.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 9 }));
			assert(TS.editor.preview === null, 'long press did not return to the current line');
			assert(row._taL.value === 'the new fox', 'preview changed the buffer');
			TS.editor.setHistory('left', null);
		});
		await check('line copy/paste replaces both lines', async () => {
			TS.editor.setLineText('left', 350, 'hello left');
			TS.editor.setLineText('right', 350, 'hello right');
			TS.editor.setActive(350, 'left', { caret: 3 });
			assert(copyOnly('line') === core.formatClipboard('hello left', 'hello right'), 'line clipboard mismatch');
			assert(applyPasteText(core.formatClipboard('changed left', 'changed right')), 'paste was rejected');
			assert(sideText('left', 350) === 'changed left' && sideText('right', 350) === 'changed right', 'lines not replaced');
		});
		await check('center replace and shift-insert', async () => {
			TS.editor.setLineText('left', 350, 'from left');
			TS.editor.setLineText('right', 350, 'old right');
			TS.editor.setActive(350, 'left', { caret: 3 });
			TS.editor.copyLineAcross('left', false);
			assert(sideText('right', 350) === 'from left', 'replace failed');
			TS.editor.setLineText('right', 350, 'insert me');
			const before = state.left.lines.length;
			TS.editor.copyLineAcross('right', true);
			assert(state.left.lines.length === before + 1, 'insert did not add a line');
			assert(sideText('left', 350) === 'insert me' && sideText('left', 351) === 'from left', 'insert did not shift content down');
			TS.editor.setLines('right', ['r0']);
			TS.editor.setActive(4, 'left', { caret: 0 });
			TS.editor.copyLineAcross('left', false);
			assert(state.right.lines.length === 5 && sideText('right', 2) === '' && sideText('right', 4) === sideText('left', 4), 'replace did not pad missing lines');
			TS.editor.setLines('right', ['r0']);
			TS.editor.setActive(3, 'left', { caret: 0 });
			TS.editor.copyLineAcross('left', true);
			assert(state.right.lines.length === 4 && sideText('right', 3) === sideText('left', 3), 'insert did not pad missing lines');
		});
		await check('Enter splits and Backspace merges a line', async () => {
			TS.editor.setLineText('left', 350, 'abcd');
			TS.editor.focusCell(350, 'left', 2);
			const row = TS.editor.rowEl(350);
			assert(row, 'row 350 is not rendered for editing');
			TS.editor.setLineText('right', 350, 'long paired line '.repeat(30));
			TS.editor.render();
			assert(row._taL.style.height === '22px', `short cell height is ${row._taL.style.height} next to a long paired line, expected one row (22px)`);
			row._taL.value = 'ab\ncd';
			row._taL.setSelectionRange(5, 5);
			row._taL.dispatchEvent(new Event('input', { bubbles: true }));
			assert(sideText('left', 350) === 'ab' && sideText('left', 351) === 'cd', `split gave "${sideText('left', 350)}"/"${sideText('left', 351)}"`);
			assert(row._taL.style.height === '22px', `previous line cell height is ${row._taL.style.height} after Enter, expected one row (22px)`);
			const rowNow = TS.editor.rowEl(351);
			assert(rowNow, 'row 351 is not rendered after split');
			assert(rowNow._taL.style.height === '22px', `new line cell height is ${rowNow._taL.style.height}, expected one row (22px)`);
			rowNow._taL.setSelectionRange(0, 0);
			rowNow._taL.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }));
			assert(sideText('left', 350) === 'abcd', `merge gave "${sideText('left', 350)}"`);
		});
		await check('multi-line selection stays in one pane and includes empty lines', async () => {
			TS.editor.setLineText('left', 350, 'alpha');
			TS.editor.setLineText('left', 351, 'middle');
			TS.editor.setLineText('left', 352, 'gamma');
			TS.editor.setLineText('right', 351, 'other pane');
			TS.editor.selectRange('left', { line: 350, offset: 2 }, { line: 352, offset: 3 });
			const selection = window.getSelection();
			assert(TS.editor.selectedText() === 'pha\nmiddle\ngam', `selected ${JSON.stringify(TS.editor.selectedText())}`);
			if (selection?.setBaseAndExtent) assert(selection.toString() === 'pha\nmiddle\ngam', `native selection is ${JSON.stringify(selection.toString())}`);
			TS.editor.setLineText('left', 351, '');
			TS.editor.selectRange('left', { line: 350, offset: 2 }, { line: 352, offset: 3 });
			assert(TS.editor.selectedText() === 'pha\n\ngam', `selected ${JSON.stringify(TS.editor.selectedText())}`);
			if (selection?.setBaseAndExtent) assert(selection.toString() === 'pha\n\ngam', `native selection is ${JSON.stringify(selection.toString())}`);
			TS.editor.clearSelection();
		});
		await check('multi-line selection replacement keeps surrounding text', async () => {
			TS.editor.setLineText('left', 350, 'alpha');
			TS.editor.setLineText('left', 351, 'middle');
			TS.editor.setLineText('left', 352, 'gamma');
			TS.editor.selectRange('left', { line: 352, offset: 3 }, { line: 350, offset: 2 });
			assert(TS.editor.replaceSelection('X\nY'), 'selection replacement was rejected');
			assert(sideText('left', 350) === 'alX' && sideText('left', 351) === 'Yma', `replacement gave "${sideText('left', 350)}"/"${sideText('left', 351)}"`);
			assert(document.activeElement === TS.editor.rowEl(351)?._taL, 'replacement did not restore the editing caret');
		});
		await check('virtualized selection pins endpoints and copies unmounted lines', async () => {
			const last = state.left.lines.length - 1;
			TS.editor.selectRange('left', { line: 0, offset: 0 }, { line: last, offset: sideText('left', last).length });
			assert(TS.editor.rowEl(0) && TS.editor.rowEl(last), 'selection endpoints were not mounted');
			assert(TS.editor.selectedText() === core.joinText(state.left.lines), 'selection omitted unmounted lines');
			assert(TS.editor.rowsByIdx.size < state.left.lines.length, 'selection rendered the whole file');
			TS.editor.clearSelection();
		});
		await check('center arrows follow the hovered row', async () => {
			TS.editor.setLineText('left', 20, 'hover source');
			TS.editor.setLineText('right', 20, 'hover target');
			TS.editor.setActive(10, 'left', { caret: 0 });
			TS.editor.scrollToLine(20);
			await raf2();
			const row = TS.editor.rowEl(20);
			assert(row, 'row 20 is not rendered');
			const rect = row._taL.getBoundingClientRect();
			row._taL.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: rect.left + 4, clientY: rect.top + 4 }));
			assert(row.classList.contains('hovered'), 'the hovered row is not marked');
			assert(!TS.editor.rowEl(10)?.classList.contains('hovered'), 'a stale row kept the arrows');
			row.querySelector('.cbtn[data-copy-from="left"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
			assert(sideText('right', 20) === 'hover source', `the arrow copied row ${state.activeLine} instead of the hovered row`);
			assert(state.activeLine === 20, 'the copied row did not become the active line');
		});
		await check('row undo sits by the left line numbers, outside the center', async () => {
			TS.editor.setLineText('left', 20, 'undo me');
			TS.editor.render();
			const row = TS.editor.rowEl(20);
			assert(row._undo.closest('.rowUndo'), 'undo button is not in the undo column');
			assert(row._redo.closest('.rowUndo'), 'redo button is not in the undo column');
			assert(!row.querySelector('.center').contains(row._undo), 'undo button is still in the center');
			assert(row._undo.hidden === false, 'undo button is hidden for an edited row');
		});
		await check('wheel keeps scrolling by whole rows', async () => {
			const scrollEl = $('scroll');
			const discrete = state.settings.discrete;
			state.settings.discrete = true;
			try {
				TS.editor.scrollToLine(300);
				await raf2();
				const notch = () => TS.editor.panes.left.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, deltaMode: 0, bubbles: true, cancelable: true }));
				const start = scrollEl.scrollTop;
				notch();
				await raf2();
				const first = scrollEl.scrollTop;
				assert(first - start >= 18, `one notch moved only ${first - start}px`);
				notch();
				notch();
				await raf2();
				assert(scrollEl.scrollTop > first, `the wheel stopped ${first - start}px into the file`);
			} finally {
				state.settings.discrete = discrete;
			}
		});
		await check('link button works on press and the drag sets every row it crosses', async () => {
			TS.links.clear();
			TS.editor.setLines('left', ['s1', 's2', 's3', 's4'], { record: false });
			TS.editor.setLines('right', ['t1', 't2', 't3', 't4'], { record: false });
			TS.editor.setActive(0, 'left', { caret: 0 });
			TS.editor.scrollToLine(0);
			await raf2();
			const link = (i) => {
				const row = TS.editor.rowEl(i);
				assert(row, `row ${i} is not rendered`);
				return row._link;
			};
			const fire = (target, type) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 7 }));
			const release = (target) => {
				fire(target, 'pointerup');
				target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
			};
			fire(link(0), 'pointerdown');
			assert(TS.links.evaluate(0).state === 'linked', 'the press did not accept the pair');
			fire(link(1), 'pointermove');
			assert(TS.links.evaluate(1).state === 'linked', 'the drag did not reach the next row');
			release(link(1));
			assert(TS.links.evaluate(1).state === 'linked', 'the click after the drag toggled the row back');
			fire(link(2), 'pointerdown');
			release(link(2));
			// The second press starts from a linked row, so the drag unlinks instead.
			fire(link(0), 'pointerdown');
			fire(link(2), 'pointermove');
			release(link(2));
			assert(TS.links.evaluate(0).state === 'inert' && TS.links.evaluate(2).state === 'inert', 'the drag did not unlink both rows');
			assert(TS.links.evaluate(1).state === 'linked', 'the drag unlinked a row it never crossed');
			assert(TS.links.evaluate(3).state === 'inert', 'the drag linked a row it never crossed');
		});
		fillTestText(true);
		// The panel costs no space until a run actually produced results, so an unused
		// page shows no empty results strip under the panes.
		const panel = $('testPanel');
		$('testResults').textContent = results.join('\n');
		panel.hidden = results.length === 0;
		panel.open = results.length > 0;
		setStatus(`GUI checks finished: ${results.filter((r) => r.startsWith('PASS')).length}/${results.length} passed — details below the panes.`);
	}

	TS.guiTest = {
		init(deps) {
			ui = deps;
		},
		fill: fillTestText,
		run: runGuiChecks,
	};
})(typeof window !== 'undefined' ? window : globalThis);
