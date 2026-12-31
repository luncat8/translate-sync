// owns: the line walk — window building, answer contract, applied ops, cursor and run state
// edit for: walk policy, parsing, start/stop, prompt layout
(function (root) {
	const TS = (root.TS ||= {});

	const CONSUMED_MAX = 2;
	const REQUEST_TIMEOUT_MS = 45000;
	const REPLACED_MAX = 4;
	const PRODUCED_MAX = 4;
	const CONTEXT_BEFORE = 2;
	const CONTEXT_AFTER = 3;

	const DEFAULT_SYSTEM = [
		'The left text is the updated source. The right text is the translation: it may already be good,',
		'may be wrong, may be outdated, may be partial, or may not exist. Your task is to update the',
		'translation keeping style, rhythm and emphasis: preserve the source voice, sentence rhythm,',
		'emphasis and punctuation, and preserve inline markup and tags exactly (such as <br/>, <span>, <aside>).',
		'If a translation exists and is up to date, do not rephrase it without a reason; make minimal changes.',
		'Prefer the approach that best fits the source style.',
		'',
		'Fix the source first: if [left source] itself has a small defect — a typo, a broken word, a',
		'missing comma — write the corrected lines under left:. Fix only that defect: keep the wording,',
		'meaning, rhythm and markup. Never rewrite a correct source line, and never repeat unchanged',
		'source lines in the answer.',
		'',
		'Each message gives read-only context before and after the active rows:',
		'- Only consume 1 or 2 lines from the start of [left source].',
		'- Only supersede 0 to 4 lines from the start of [right current].',
		'- [left previous non-empty], [left next non-empty], [right previous non-empty], and',
		'  [right next non-empty] are read-only context to detect insertions, gaps, and alignment.',
		'- [accepted above] shows approved translations for terminology and style.',
		'',
		'Decide first whether the right side needs any change at all, by comparing [left source] +',
		'[left next non-empty] with [right current] + [right next non-empty], then act:',
		'1. Empty current right row: translate in place (replaced: 1 echoing the tab-only blank line,',
		'   never insert above it).',
		'2. Insertion / missing translation (gap): if a later line in [left source] or',
		'   [left next non-empty] already matches the start of [right current], do NOT report mismatch',
		'   and do NOT overwrite [right current]. Insert with replaced: 0 (write the translation, or a',
		'   tab-only blank line when the consumed left line is empty).',
		'3. Outdated, partial, or still-untranslated right row for this source: update it with minimal',
		'   changes, keeping any already-accurate translated part and tags. Echo the superseded lines',
		'   exactly in supersedes:, then write the changed lines under right:',
		'4. Valid existing right row that needs no change: keep it. Omit the supersedes block entirely',
		'   and write only the translation under right: — the same right lines, written once, because',
		'   unchanged text must not be repeated. If it needs even a minimal fix, echo it in supersedes:',
		'   and write the changed lines under right:',
		'5. Mismatch: if [right current] does not belong to [left source] at all — very different',
		'   content, an unexplained extra row, or an empty left row over a non-empty right row not',
		'   explained by an insertion ahead — answer only `mismatch: <short reason>` and write nothing',
		'   else. Never delete or overwrite unrelated text.',
		'',
		'Return only the count header and the bodies (no commentary, no markdown fences).',
		'Every body line starts with a tab; an empty line is a single tab character.',
		'consumed: how many lines from the start of [left source] this answer reads (1 or 2)',
		'replaced: how many lines from the start of [right current] this answer supersedes (0 to 4)',
		'produced: how many right lines this answer writes (1 to 4)',
		'left: the fixed [left source] lines, one tab-prefixed line each, as many as consumed (omit the',
		'  whole block when the source needs no fix)',
		'supersedes: the exact superseded [right current] lines, one tab-prefixed line each (omit when replaced is 0,',
		'  and omit when keeping the current lines unchanged — then right: alone writes them)',
		'right: the resulting right lines, one tab-prefixed line each',
	].join('\n');

	function systemPrompt() {
		return String(TS.state?.settings?.agentPrompt || DEFAULT_SYSTEM).trim();
	}

	function runHeader() {
		const s = TS.state;
		return `left: ${s?.left?.path || '(unsaved)'}\nright: ${s?.right?.path || '(unsaved)'}`;
	}

	function prevNonEmpty(lines, beforeIndex, limit) {
		const out = [];
		for (let k = beforeIndex - 1; k >= 0 && out.length < limit; k--) {
			if (lines[k].trim() !== '') out.push(lines[k]);
		}
		return out.reverse();
	}

	function nextNonEmpty(lines, fromIndex, limit) {
		const out = [];
		for (let k = fromIndex; k < lines.length && out.length < limit; k++) {
			if (lines[k].trim() !== '') out.push(lines[k]);
		}
		return out;
	}

	function buildWindow(left, right, leftIndex, rightIndex, links) {
		const acceptedAbove = [];
		for (let k = leftIndex - 1; k >= 0 && acceptedAbove.length < 3; k--) {
			const pair = links?.pairAt?.(left[k], right[k]);
			if (pair) acceptedAbove.push({ left: pair.left, right: pair.right });
		}
		const leftSource = left.slice(leftIndex, leftIndex + CONSUMED_MAX);
		const rightBlock = right.slice(rightIndex, rightIndex + REPLACED_MAX);
		return {
			leftContext: prevNonEmpty(left, leftIndex, CONTEXT_BEFORE),
			leftSource,
			leftNext: nextNonEmpty(left, leftIndex + leftSource.length, CONTEXT_AFTER),
			rightContext: prevNonEmpty(right, rightIndex, CONTEXT_BEFORE),
			rightBlock,
			rightNext: nextNonEmpty(right, rightIndex + rightBlock.length, CONTEXT_AFTER),
			acceptedAbove,
		};
	}

	function formatLines(lines, tabPrefix) {
		if (!lines.length) return ['(none)'];
		return lines.map((text) => tabPrefix ? `\t${text}` : text);
	}

	// Data rows carry the same leading tab the answer must use, so a blank row reads as a
	// row of text instead of spacing around a label.
	function formatStep(view) {
		const out = [
			'[left previous non-empty]', ...formatLines(view.leftContext, false),
			'[left source]', ...formatLines(view.leftSource, true),
			'[left next non-empty]', ...formatLines(view.leftNext, false),
			'[right previous non-empty]', ...formatLines(view.rightContext, false),
			'[right current]', ...formatLines(view.rightBlock, true),
			'[right next non-empty]', ...formatLines(view.rightNext, false),
		];
		if (view.acceptedAbove.length) {
			out.push('[accepted above]');
			for (const pair of view.acceptedAbove) out.push(`left "${pair.left}" -> right "${pair.right}"`);
		}
		return out.join('\n');
	}

	// Keep tab-prefixed lines so a trailing tab-only empty body row survives trimming.
	function isBlankLine(line) {
		return !line.startsWith('\t') && line.trim() === '';
	}

	function contentRange(lines) {
		let start = 0;
		let end = lines.length;
		while (start < end && isBlankLine(lines[start])) start++;
		while (end > start && isBlankLine(lines[end - 1])) end--;
		if (start < end && /^\s*```/.test(lines[start])) {
			start++;
			let close = end - 1;
			while (close >= start && !/^\s*```\s*$/.test(lines[close])) close--;
			if (close >= start) end = close;
		}
		return { start, end };
	}

	function excerpt(text) {
		const flat = String(text).replace(/\s+/g, ' ').trim();
		return flat.length > 90 ? `${flat.slice(0, 90)}…` : flat;
	}

	// Everything before the first contract keyword is thinking or preamble and is ignored.
	function parseAnswer(text) {
		const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
		const { start, end } = contentRange(lines);
		const answer = { consumed: undefined, replaced: undefined, produced: undefined, mismatch: '', left: [], supersedes: [], right: [] };
		const keyword = /^\s*(consumed|replaced|produced|mismatch|left|supersedes|right)\s*[:=]/;
		let first = -1;
		for (let i = start; i < end; i++) if (keyword.test(lines[i])) { first = i; break; }
		if (first < 0) return answer;
		let mode = 'counts';
		for (let i = first; i < end; i++) {
			const line = lines[i];
			let m;
			if ((m = /^\s*consumed\s*[:=]\s*(\d+)/.exec(line))) { answer.consumed = Number(m[1]); continue; }
			if ((m = /^\s*replaced\s*[:=]\s*(\d+)/.exec(line))) { answer.replaced = Number(m[1]); continue; }
			if ((m = /^\s*produced\s*[:=]\s*(\d+)/.exec(line))) { answer.produced = Number(m[1]); continue; }
			if ((m = /^\s*mismatch\s*[:=]\s*(.*)$/.exec(line))) { answer.mismatch = m[1].trim() || 'mismatch'; continue; }
			if (/^\s*left\s*:\s*$/.test(line)) { mode = 'left'; continue; }
			if (/^\s*supersedes\s*:\s*$/.test(line)) { mode = 'supersedes'; continue; }
			if (/^\s*right\s*:\s*$/.test(line)) { mode = 'right'; continue; }
			if (!line.startsWith('\t')) continue;
			if (mode === 'left') answer.left.push(line.slice(1));
			else if (mode === 'supersedes') answer.supersedes.push(line.slice(1));
			else if (mode === 'right') answer.right.push(line.slice(1));
		}
		return answer;
	}

	// The label is what the counts did, so the log reads as the model's decision.
	function caseLabel(answer, noop) {
		if (answer.mismatch) return 'mismatch';
		if (noop) return 'keep';
		if (!answer.replaced) return 'fill';
		if (answer.produced > answer.replaced) return 'split';
		if (answer.produced < answer.replaced) return 'merge';
		return 'update';
	}

	// A left block is only a fix when it differs from the rows it replaces; an echoed source
	// is the same no-fix decision the model makes by omitting the block.
	function leftFix(answer, left, leftIndex, consumed) {
		if (!(answer.left || []).length) return null;
		return sameLines(answer.left, left.slice(leftIndex, leftIndex + consumed)) ? null : answer.left.slice();
	}

	function sameLines(a, b) {
		if (a.length !== b.length) return false;
		for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
		return true;
	}

	function validateAnswer(answer, env) {
		const { left, right, leftIndex, rightIndex, links } = env;
		const { consumed, replaced, produced } = answer;
		if (answer.mismatch) return { ok: true, mismatch: true };
		if (!Number.isInteger(consumed) || consumed < 1 || consumed > CONSUMED_MAX) return { ok: false, reason: 'consumed count' };
		if (!Number.isInteger(replaced) || replaced < 0 || replaced > REPLACED_MAX) return { ok: false, reason: 'replaced count' };
		if (!Number.isInteger(produced) || produced < 1 || produced > PRODUCED_MAX) return { ok: false, reason: 'produced count' };
		if (answer.right.length !== produced) return { ok: false, reason: 'produced lines' };
		if (answer.left?.length && answer.left.length !== consumed) return { ok: false, reason: 'left lines' };
		if (leftIndex + consumed > left.length) return { ok: false, reason: 'consumed past end' };
		if (rightIndex + replaced > right.length) return { ok: false, reason: 'supersedes past end' };
		// An omitted echo is the keep answer: it may only repeat the current rows unchanged,
		// so a change still cannot delete a row the model did not quote in supersedes:
		const current = right.slice(rightIndex, rightIndex + replaced);
		const echoed = replaced === 0 || answer.supersedes.length > 0;
		if (!echoed && !sameLines(answer.right, current)) return { ok: false, reason: 'supersedes lines' };
		const supersedes = echoed ? answer.supersedes : current;
		if (supersedes.length !== replaced) return { ok: false, reason: 'supersedes lines' };
		if (!sameLines(supersedes, current)) return { ok: false, reason: 'supersedes mismatch' };
		for (let i = 0; i < replaced; i++) {
			const text = supersedes[i];
			if (links?.byRight?.has(text) && !answer.right.includes(text)) return { ok: false, reason: 'approved right superseded' };
		}
		for (let i = 0; i < consumed; i++) {
			const text = left[leftIndex + i];
			const accepted = links?.byLeft?.get(text);
			if (!accepted || !accepted.size) continue;
			let found = false;
			for (const rightText of accepted.keys()) if (answer.right.includes(rightText)) { found = true; break; }
			if (!found) return { ok: false, reason: 'contradicts accepted translation' };
		}
		const hasSource = left.slice(leftIndex, leftIndex + consumed).some((line) => String(line ?? '').trim() !== '');
		if (answer.right.every((line) => line.trim() === '') && hasSource) return { ok: false, reason: 'empty translation' };
		return { ok: true, noop: replaced > 0 && sameLines(answer.right, supersedes) };
	}

	function advance(cursor, answer) {
		return {
			leftIndex: cursor.leftIndex + (answer?.consumed ?? 0),
			rightIndex: cursor.rightIndex + (answer?.produced ?? 0),
		};
	}

	function maxTokensFor(view) {
		const chars = view.leftSource.concat(view.leftSource, view.rightBlock).reduce((sum, line) => sum + line.length, 0);
		// Non-Latin scripts tokenize closer to 2 chars/token; room covers supersedes echo + translation.
		return Math.ceil(chars / 2) + 96;
	}

	function hashPrefix(messages) {
		const text = JSON.stringify(messages.slice(0, 2));
		let hash = 2166136261;
		for (let i = 0; i < text.length; i++) {
			hash ^= text.charCodeAt(i);
			hash = Math.imul(hash, 16777619);
		}
		return (hash >>> 0).toString(16);
	}

	const run = {
		running: false,
		stopRequested: false,
		cursor: null,
		prefixHash: '',
		log: [],
		saveDelay: 1200,
		saveTimer: 0,
		onStatus: null,
		onStep: null,
		onRejectRow: null,
	};

	function fileText(side) {
		return TS.core.joinText(TS.state[side].lines);
	}

	function stamp() {
		const d = new Date();
		return `${String(d.getHours()).padStart(2, '0')}-${String(d.getMinutes()).padStart(2, '0')}`;
	}

	// The run starts from a committed state, so an undo-all is a git revert, not a hope.
	async function checkpoint() {
		if (!TS.state.settings.agentCheckpoint) {
			logStep('git checkpoint off — no commit before the run');
			return;
		}
		for (const side of ['left', 'right']) {
			const path = TS.state[side].path;
			if (!path) {
				logStep(`no git checkpoint: ${side} file has no path`);
				continue;
			}
			try {
				const result = await TS.api.gitCommit(path, `translate-sync walk start ${stamp()}`, fileText(side));
				TS.state[side].dirty = false;
				logStep(`${side} checkpoint ${result.noop ? 'unchanged' : String(result.rev || '').slice(0, 7)}`);
			} catch (error) {
				logStep(`git checkpoint failed (${side}): ${error.message}`);
			}
		}
	}

	function scheduleSave() {
		if (!TS.state.right.path || !run.saveDelay) return;
		if (run.saveTimer) clearTimeout(run.saveTimer);
		run.saveTimer = setTimeout(() => {
			run.saveTimer = 0;
			void flushSave();
		}, run.saveDelay);
	}

	// Disk follows the buffer without a commit; history repaints from the checkpoint. The
	// source is written only when a step fixed it, so a translation run does not touch it.
	async function flushSave() {
		if (!TS.state.right.path) return;
		const sides = TS.state.left.dirty && TS.state.left.path ? ['left', 'right'] : ['right'];
		try {
			for (const side of sides) {
				await TS.api.write(TS.state[side].path, fileText(side));
				TS.state[side].dirty = false;
			}
			await TS.links.persist();
			for (const side of sides) TS.history?.saved?.(side);
		} catch (error) {
			if (run.cursor) run.cursor.saveErrors += 1;
			logStep(`save failed: ${error.message}`);
			if (run.cursor) status(progressLine());
		}
	}

	function status(text) {
		run.onStatus?.(text);
	}

	function logStep(text) {
		run.log.unshift(text);
		if (run.log.length > 200) run.log.pop();
		TS.llm.addLog({ kind: `agent: ${text}` });
		run.onStep?.(text);
	}

	function saveCursor(cursor) {
		TS.store.saveAgentCursor?.(cursor.leftIndex, cursor.rightIndex);
	}

	async function loop() {
		await checkpoint();
		while (run.running && !run.stopRequested) {
			if (!await stepOnce(false)) break;
			status(progressLine());
		}
		finish('walk stopped');
	}

	function progressLine(reason) {
		const c = run.cursor;
		const seconds = c.startedAt ? (Date.now() - c.startedAt) / 1000 : 0;
		const rate = seconds > 0 && c.done ? Math.round((c.done / seconds) * 60) : 0;
		const remaining = Math.max(0, TS.state.left.lines.length - c.leftIndex);
		const trailing = Math.max(0, TS.state.right.lines.length - c.rightIndex);
		return [
			`line ${c.leftIndex + 1}`,
			`done ${c.done}`,
			`skipped ${c.skipped}`,
			`failed ${c.failed}`,
			c.halted ? `halted ${c.halted}` : '',
			c.saveErrors ? `save failed ${c.saveErrors}x` : '',
			rate ? `${rate}/min` : '',
			rate && remaining ? `~${Math.max(1, Math.ceil(remaining / rate))} min left` : '',
			// Only an ended run has left rows that will never be asked about.
			reason && trailing ? `${trailing} untranslated trailing rows` : '',
			reason,
		].filter(Boolean).join(' · ');
	}

	function finish(reason) {
		if (!run.running) return;
		run.running = false;
		run.stopRequested = false;
		if (run.saveTimer) clearTimeout(run.saveTimer);
		run.saveTimer = 0;
		void flushSave();
		status(progressLine(reason));
		const c = run.cursor;
		logStep(`${reason} at line ${c.leftIndex + 1} (done ${c.done}, skipped ${c.skipped}, failed ${c.failed}, halted ${c.halted})`);
	}

	// The row the run stopped on is the row the user has to look at.
	function showRow(line) {
		TS.editor.setActive(line, 'right', { scroll: true });
	}

	async function stepOnce(retried) {
		const s = TS.state;
		const c = run.cursor;
		const L = s.left.lines;
		const R = s.right.lines;
		if (c.leftIndex >= L.length) {
			finish('source exhausted');
			return null;
		}
		const li = c.leftIndex;
		const ri = c.rightIndex;
		if (TS.links.pairAt(L[li], R[ri])) {
			c.leftIndex += 1;
			c.rightIndex += 1;
			c.skipped += 1;
			logStep(`line ${li + 1} linked`);
			saveCursor(c);
			return { kind: 'linked' };
		}
		if (!String(L[li]).trim() && (ri >= R.length || !String(R[ri]).trim())) {
			c.leftIndex += 1;
			if (ri < R.length) c.rightIndex += 1;
			c.skipped += 1;
			logStep(`line ${li + 1} blank`);
			saveCursor(c);
			return { kind: 'blank' };
		}
		const view = buildWindow(L, R, li, ri, TS.links);
		const messages = [
			{ role: 'system', content: systemPrompt() },
			{ role: 'user', content: runHeader() },
			{ role: 'user', content: formatStep(view) },
		];
		const prefix = hashPrefix(messages);
		if (run.prefixHash && run.prefixHash !== prefix) logStep('prompt prefix changed, server cache restarted');
		run.prefixHash = prefix;
		const maxTokens = maxTokensFor(view);
		const effort = s.settings.agentEffort || 'auto';
		const knobs = effort === 'auto'
			? await TS.llm.thinkingKnobs(s.settings.llmServer, s.settings.llmModel)
			: TS.llm.effortKnobs(effort);
		const started = Date.now();
		let result;
		try {
			result = await TS.llm.chat({
				baseUrl: s.settings.llmServer,
				model: s.settings.llmModel,
				messages,
				maxTokens,
				timeoutMs: REQUEST_TIMEOUT_MS,
				...knobs,
			});
		} catch (error) {
			return reject(`request failed: ${error.message}`, null, retried, error);
		}
		TS.llm.addLog({
			kind: `agent line ${li + 1}`,
			url: `${s.settings.llmServer}/chat/completions`,
			model: s.settings.llmModel,
			request: result.request,
			response: result.response,
		});
		const elapsed = Date.now() - started;
		const answer = parseAnswer(result.text);
		const check = validateAnswer(answer, { left: L, right: R, leftIndex: li, rightIndex: ri, links: TS.links });
		if (!check.ok) return reject(check.reason, answer, retried, null, result.text);
		if (check.mismatch) {
			const where = ri === li ? '' : ` (target row ${ri + 1})`;
			return halt(li, `the model says the rows do not match: ${answer.mismatch}${where}`);
		}
		const counts = `${answer.consumed}/${answer.replaced}/${answer.produced}`;
		const fix = leftFix(answer, L, li, answer.consumed);
		if (fix) {
			const fixOp = TS.editor.spliceLines('left', li, answer.consumed, fix, 'agent');
			if (fixOp) c.stepOps.push({ op: fixOp, leftIndex: li, rightIndex: ri });
			TS.editor.onStateChange?.('left');
		}
		const fixMark = fix ? ' source fixed' : '';
		// A row the answer matched one-to-one is a translation worth remembering: linked,
		// the next run or the next session skips it instead of asking the model again.
		const accepted = answer.consumed === 1 && answer.replaced <= 1 && answer.produced === 1
			&& TS.links.acceptPair(L[li], answer.right[0]);
		const mark = accepted ? ' linked' : '';
		if (check.noop) {
			if (fix) scheduleSave();
			c.done += 1;
			logStep(`line ${li + 1} ${caseLabel(answer, true)} (${counts}) ${elapsed} ms${mark}${fixMark}`);
			Object.assign(c, advance(c, answer));
			saveCursor(c);
			return { kind: 'noop', answer };
		}
		const op = TS.editor.spliceLines('right', ri, answer.replaced, answer.right, 'agent');
		if (op) c.stepOps.push({ op, leftIndex: li, rightIndex: ri });
		TS.editor.render();
		TS.editor.onStateChange?.('right');
		scheduleSave();
		c.done += 1;
		Object.assign(c, advance(c, answer));
		saveCursor(c);
		logStep(`line ${li + 1} -> ${ri + 1} ${caseLabel(answer, false)} (${counts}) ${elapsed} ms${mark}${fixMark}`);
		TS.editor.setActive(c.leftIndex, s.activeSide, { scroll: true });
		return { kind: 'applied', answer };
	}

	// A halt is the user's decision point: the run ends there and the row is on screen.
	function halt(line, reason) {
		run.cursor.halted += 1;
		logStep(`line ${line + 1} halted: ${reason}`);
		run.onRejectRow?.(line);
		showRow(line);
		finish(`halted on line ${line + 1}: ${reason}`);
		return null;
	}

	async function reject(reason, answer, retried, error, raw) {
		const s = TS.state;
		const c = run.cursor;
		const policy = s.settings.agentOnReject || 'stop';
		const li = c.leftIndex;
		logStep(`line ${li + 1} rejected: ${reason}${raw ? ` · ${excerpt(raw)}` : ''}`);
		run.onRejectRow?.(li);
		if (error) TS.llm.addLog({ kind: `agent error line ${li + 1}`, error: error.message, request: error.request, response: error.response });
		if (policy === 'retry' && !retried) return stepOnce(true);
		if (policy !== 'skip') {
			c.failed += 1;
			showRow(li);
			finish(`stopped on line ${li + 1}: ${reason}`);
			return null;
		}
		c.skipped += 1;
		Object.assign(c, advance(c, { consumed: answer?.consumed || 1, produced: answer?.produced || 0 }));
		saveCursor(c);
		return { kind: 'skipped', reason };
	}

	function start(line) {
		if (run.running) return false;
		const s = TS.state;
		if (!s.left.lines.length || !s.right.lines.length) {
			status('Open both files before walking.');
			return false;
		}
		const saved = TS.store.agentCursor();
		let leftIndex = Number.isInteger(line) ? line : saved?.leftIndex ?? s.activeLine;
		leftIndex = Math.max(0, Math.min(leftIndex, s.left.lines.length - 1));
		// A remembered alignment survives inserts: reuse it only when the walk resumes on the same row.
		const rightIndex = saved && saved.leftIndex === leftIndex
			? Math.max(0, Math.min(saved.rightIndex, s.right.lines.length))
			: leftIndex;
		run.prefixHash = '';
		run.cursor = { leftIndex, rightIndex, done: 0, skipped: 0, failed: 0, halted: 0, saveErrors: 0, startedAt: Date.now(), stepOps: [] };
		run.log = [];
		run.running = true;
		run.stopRequested = false;
		status(`walk started at line ${leftIndex + 1}${rightIndex !== leftIndex ? ` -> row ${rightIndex + 1}` : ''}`);
		logStep(`start at line ${leftIndex + 1}`);
		void loop();
		return true;
	}

	function stop() {
		if (!run.running) return;
		run.stopRequested = true;
		status('stopping after the current request…');
	}

	// Reverse the run newest-first. A row the user already undid or edited by hand is left
	// alone and reported, because inventing a splice there is how a rollback eats text.
	function revertRun() {
		const c = run.cursor;
		if (!c?.stepOps?.length) return 0;
		const buffers = { left: TS.state.left.lines, right: TS.state.right.lines };
		let reverted = 0;
		let kept = 0;
		while (c.stepOps.length) {
			const step = c.stepOps[c.stepOps.length - 1];
			if (step.op.undone) {
				c.stepOps.pop();
				c.leftIndex = step.leftIndex;
				c.rightIndex = step.rightIndex;
				continue;
			}
			if (!TS.edits.revert(step.op, buffers).ok) {
				kept++;
				break;
			}
			c.stepOps.pop();
			reverted++;
			c.leftIndex = step.leftIndex;
			c.rightIndex = step.rightIndex;
		}
		TS.editor.invalidateAll();
		TS.editor.render();
		TS.editor.onStateChange?.('right');
		void flushSave();
		TS.store.saveAgentCursor(c.leftIndex, c.rightIndex);
		logStep(`reverted ${reverted} step${reverted === 1 ? '' : 's'}${kept ? `, ${kept} left as edited` : ''}`);
		return reverted;
	}

	TS.agent = {
		CONSUMED_MAX,
		REPLACED_MAX,
		PRODUCED_MAX,
		CONTEXT_BEFORE,
		CONTEXT_AFTER,
		DEFAULT_SYSTEM,
		state: run,
		systemPrompt,
		runHeader,
		buildWindow,
		formatStep,
		parseAnswer,
		validateAnswer,
		advance,
		leftFix,
		maxTokensFor,
		hashPrefix,
		caseLabel,
		progressLine,
		start,
		stop,
		revertRun,
	};

	if (typeof module !== 'undefined' && module.exports) module.exports = TS.agent;
})(typeof window !== 'undefined' ? window : globalThis);
