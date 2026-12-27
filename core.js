// owns: pure text logic shared by browser and Node tests
// edit for: sentence spans, clipboard format, paste rules, selections, wrap estimation, line/word diff, change ratio, pasted-path cleanup, untranslated-row search
const TS = (typeof window !== 'undefined' ? window : globalThis).TS ||= {};

const PATH_QUOTES = [['"', '"'], ['“', '”'], ['«', '»'], ["'", "'"], ['‘', '’'], ['`', '`']];

// A checkout changes name on the way (translate-sync-main from an archive, a folder
// inside a branch-named clone), so a name carrying the root's plus a suffix still
// points at the same tree.
function isRootName(part, rootName) {
	const a = String(part).toLowerCase();
	const b = String(rootName).toLowerCase();
	return a === b || a.startsWith(`${b}-`) || b.startsWith(`${a}-`);
}

function attachRemoved(result, lines, currentEnd, currentLength) {
	if (!lines.length) return;
	const attach = currentLength ? Math.min(currentEnd, currentLength - 1) : 0;
	const target = result.removed.get(attach) || [];
	for (const line of lines) target.push(line);
	result.removed.set(attach, target);
}

function applyDiffHunk(a, b, aStart, aEnd, bStart, bEnd, offset, currentLength, result) {
	const baseCount = aEnd - aStart;
	const currentCount = bEnd - bStart;
	const paired = Math.min(baseCount, currentCount);
	for (let i = 0; i < paired; i++) {
		const row = offset + bStart + i;
		result.changed.add(row);
		result.pairs.set(row, a[aStart + i]);
	}
	for (let i = paired; i < currentCount; i++) {
		result.changed.add(offset + bStart + i);
		result.added.add(offset + bStart + i);
	}
	if (baseCount > paired) attachRemoved(result, a.slice(aStart + paired, aEnd), offset + bEnd, currentLength);
}

function finishDiff(result) {
	const rows = new Set(result.changed);
	for (const index of result.removed.keys()) rows.add(index);
	result.changeRows = [...rows].sort((a, b) => a - b);
	return result;
}

TS.core = {
	splitText(text) {
		return String(text ?? '').split(/\r\n|\r|\n/);
	},
	joinText(lines) {
		return lines.join('\n');
	},
	// Only wrappers and separators are removed, so a pasted Windows, POSIX, UNC or
	// file:// path becomes one readable form and the caller still knows it was absolute.
	cleanPath(value) {
		let text = String(value ?? '').trim();
		for (const [open, close] of PATH_QUOTES) {
			if (text.length > 1 && text.startsWith(open) && text.endsWith(close)) {
				text = text.slice(1, -1).trim();
				break;
			}
		}
		text = text.replace(/^file:\/\/(?:localhost)?/i, '');
		try { text = decodeURIComponent(text); } catch { /* a stray % stays as typed */ }
		const unc = /^\/\/[^/]+\//.test(text.replace(/\\/g, '/'));
		text = text.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
		if (unc) text = `/${text}`;
		while (text.startsWith('./')) text = text.slice(2);
		text = text.replace(/\/+$/, '');
		return { text, absolute: text.startsWith('/') || /^[A-Za-z]:(\/|$)/.test(text) };
	},
	// Root-relative guesses for a pasted path, best first: the value itself when it was
	// already relative, then the same value trimmed of the server root — matched
	// case-insensitively, and also by the root's last folder name so the same tree
	// copied to another machine or drive still resolves. An absolute path outside the
	// root yields no candidate rather than a directory nobody asked for.
	relPathCandidates(raw, root) {
		const { text, absolute } = TS.core.cleanPath(raw);
		const rootDir = TS.core.cleanPath(root).text.replace(/\/+$/, '');
		const rootName = rootDir.split('/').filter(Boolean).pop() || '';
		const lower = text.toLowerCase();
		const out = [];
		const keep = (rel) => {
			const value = rel.replace(/^\/+|\/+$/g, '');
			if (value && !out.includes(value)) out.push(value);
		};
		if (!absolute) keep(text);
		if (rootDir && (rootDir === '/' ? lower.startsWith('/') : lower.startsWith(`${rootDir.toLowerCase()}/`)))
			keep(text.slice(rootDir === '/' ? 1 : rootDir.length + 1));
		if (rootName) {
			const parts = text.split('/');
			for (let i = 0; i < parts.length - 1; i++)
				if (isRootName(parts[i], rootName)) keep(parts.slice(i + 1).join('/'));
		}
		return out;
	},
	expandTabs(line, tabSize = 8) {
		let out = '';
		for (const ch of String(line)) {
			if (ch === '\t') {
				const pad = tabSize - (out.length % tabSize);
				out += ' '.repeat(pad);
			} else out += ch;
		}
		return out;
	},
	sentenceSpans(line) {
		const out = [];
		let start = 0;
		for (let i = 0; i < line.length; i++) {
			if (line[i] !== '.') continue;
			if (i + 1 > start && line.slice(start, i) !== '') out.push({ start, end: i + 1, text: line.slice(start, i + 1) });
			start = i + 1;
		}
		if (start < line.length) out.push({ start, end: line.length, text: line.slice(start) });
		return out;
	},
	spanAtOffset(line, offset) {
		const spans = TS.core.sentenceSpans(line);
		if (!spans.length) return null;
		const at = Math.max(0, Math.min(offset, line.length));
		// A caret at a boundary right after a terminating dot (offset == span.end)
		// belongs to that sentence, not the next one. The first span whose end
		// reaches the caret therefore selects the terminating sentence.
		for (const span of spans) {
			if (at <= span.end) { span.index = spans.indexOf(span); return span; }
		}
		const last = spans[spans.length - 1];
		last.index = spans.length - 1;
		return last;
	},
	formatClipboard(left, right) {
		return `## left data:\n${left}\n## right data:\n${right}`;
	},
	// A missing left section (left: null) means "left unchanged": unchanged text is not
	// repeated back, so a reply may carry only the right section it actually changed.
	parseClipboard(text) {
		if (typeof text !== 'string') return null;
		const normalized = text.replace(/\r\n?/g, '\n');
		const body = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized;
		const lines = body.split('\n');
		const ri = lines.indexOf('## right data:');
		if (ri < 0) return null;
		const li = lines.indexOf('## left data:');
		if (li > ri) return null;
		return {
			left: li >= 0 ? lines.slice(li + 1, ri).join('\n') : null,
			right: lines.slice(ri + 1).join('\n'),
		};
	},
	replaceLine(lines, index, text) {
		const splice = TS.core.lineSplice(lines, index, text);
		const out = lines.slice();
		out.splice(splice.index, splice.deleteCount, ...splice.parts);
		return out;
	},
	lineSplice(lines, index, text) {
		const parts = String(text).split(/\r\n|\r|\n/);
		if (index < 0) return { index: 0, deleteCount: 0, parts: [] };
		if (index >= lines.length) {
			const inserted = new Array(index - lines.length).fill('');
			inserted.push(...parts);
			return { index: lines.length, deleteCount: 0, parts: inserted };
		}
		return { index, deleteCount: 1, parts };
	},
	insertSplice(lines, index, text) {
		if (index < 0) return { index: 0, deleteCount: 0, parts: [String(text)] };
		if (index >= lines.length) {
			const inserted = new Array(index - lines.length).fill('');
			inserted.push(String(text));
			return { index: lines.length, deleteCount: 0, parts: inserted };
		}
		return { index, deleteCount: 0, parts: [String(text)] };
	},
	replaceSentence(lines, index, ordinal, text) {
		const splice = TS.core.sentenceSplice(lines, index, ordinal, text);
		const out = lines.slice();
		out.splice(splice.index, splice.deleteCount, ...splice.parts);
		return out;
	},
	sentenceSplice(lines, index, ordinal, text) {
		const replacement = String(text);
		if (index < 0) return { index: 0, deleteCount: 0, parts: [] };
		if (index >= lines.length) {
			if (replacement === '') return { index: 0, deleteCount: 0, parts: [] };
			const parts = new Array(index - lines.length).fill('');
			parts.push(...replacement.split(/\r\n|\r|\n/));
			return { index: lines.length, deleteCount: 0, parts };
		}
		const line = lines[index];
		const spans = TS.core.sentenceSpans(line);
		const span = ordinal < spans.length ? spans[ordinal] : { start: line.length, end: line.length };
		const joined = line.slice(0, span.start) + replacement + line.slice(span.end);
		return { index, deleteCount: 1, parts: joined.split(/\r\n|\r|\n/) };
	},
	applyPaste(lines, lastCopy, sideText) {
		const splice = TS.core.pasteSplice(lines, lastCopy, sideText);
		const out = lines.slice();
		out.splice(splice.index, splice.deleteCount, ...splice.parts);
		return out;
	},
	pasteSplice(lines, lastCopy, sideText) {
		if (!lastCopy) return { index: 0, deleteCount: 0, parts: [] };
		if (lastCopy.kind === 'sentence') return TS.core.sentenceSplice(lines, lastCopy.line, lastCopy.seg ?? 0, sideText);
		return TS.core.lineSplice(lines, lastCopy.line, sideText);
	},
	comparePoints(a, b) {
		return a.line - b.line || a.offset - b.offset;
	},
	orderedSelection(anchor, focus) {
		return TS.core.comparePoints(anchor, focus) <= 0 ? { start: anchor, end: focus } : { start: focus, end: anchor };
	},
	selectionText(lines, anchor, focus) {
		const { start, end } = TS.core.orderedSelection(anchor, focus);
		const first = lines[start.line] ?? '';
		if (start.line === end.line) return first.slice(start.offset, end.offset);
		const parts = [first.slice(start.offset)];
		for (let i = start.line + 1; i < end.line; i++) parts.push(lines[i] ?? '');
		parts.push((lines[end.line] ?? '').slice(0, end.offset));
		return parts.join('\n');
	},
	replaceSelection(lines, anchor, focus, text) {
		const { start, end } = TS.core.orderedSelection(anchor, focus);
		if (text === '' && (start.line >= lines.length || start.line === end.line && start.offset === end.offset)) return { lines, caret: start };
		const first = lines[start.line] ?? '';
		const last = lines[end.line] ?? '';
		const parts = String(text).split(/\r\n|\r|\n/);
		const lastPart = parts.length - 1;
		const caret = { line: start.line + lastPart, offset: lastPart ? parts[lastPart].length : start.offset + parts[0].length };
		parts[0] = first.slice(0, start.offset) + parts[0];
		parts[lastPart] += last.slice(end.offset);
		const out = lines.slice();
		while (out.length < start.line) out.push('');
		out.splice(start.line, end.line - start.line + 1, ...parts);
		return { lines: out, caret };
	},
	diffLines(base, current, options = {}) {
		const a = base || [];
		const b = current || [];
		const result = { changed: new Set(), added: new Set(), removed: new Map(), pairs: new Map(), coarse: false };
		let prefix = 0;
		while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
		let aEnd = a.length - 1;
		let bEnd = b.length - 1;
		while (aEnd >= prefix && bEnd >= prefix && a[aEnd] === b[bEnd]) {
			aEnd--;
			bEnd--;
		}
		const aMiddle = a.slice(prefix, aEnd + 1);
		const bMiddle = b.slice(prefix, bEnd + 1);
		const cap = Number.isFinite(options?.maxCells) ? Math.max(1, options.maxCells) : 4000000;
		if (aMiddle.length * bMiddle.length > cap) {
			result.coarse = true;
			for (let i = 0; i < bMiddle.length; i++) result.changed.add(prefix + i);
			attachRemoved(result, aMiddle, prefix + bMiddle.length, b.length);
			return finishDiff(result);
		}
		const n = aMiddle.length;
		const m = bMiddle.length;
		const width = m + 1;
		const table = new Uint32Array((n + 1) * width);
		for (let i = n - 1; i >= 0; i--) {
			for (let j = m - 1; j >= 0; j--) {
				const at = i * width + j;
				table[at] = aMiddle[i] === bMiddle[j]
					? table[(i + 1) * width + j + 1] + 1
					: Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
			}
		}
		let i = 0;
		let j = 0;
		let aHunk = 0;
		let bHunk = 0;
		while (i < n && j < m) {
			if (aMiddle[i] === bMiddle[j]) {
				if (i > aHunk || j > bHunk)
					applyDiffHunk(aMiddle, bMiddle, aHunk, i, bHunk, j, prefix, b.length, result);
				i++;
				j++;
				aHunk = i;
				bHunk = j;
				continue;
			}
			if (table[(i + 1) * width + j] >= table[i * width + j + 1]) i++;
			else j++;
		}
		if (aHunk < n || bHunk < m)
			applyDiffHunk(aMiddle, bMiddle, aHunk, n, bHunk, m, prefix, b.length, result);
		return finishDiff(result);
	},
	// A row still needing work: the source has text and the translation is missing, blank,
	// or an untouched copy of it. Blank source rows are never a gap. Once tags are
	// stripped a row with no letters left (an ellipsis, a bare <br/>) legitimately comes
	// out identical, so copying it across is finished work.
	nextUntranslatedRow(leftLines, rightLines, from = 0) {
		const gap = (index) => {
			const source = String(leftLines[index] ?? '');
			if (!source.trim()) return false;
			const target = rightLines[index];
			if (target === undefined || !String(target).trim()) return true;
			return String(target).trim() === source.trim() && /\p{L}/u.test(source.replace(/<[^>]*>/g, ''));
		};
		for (let i = Math.max(0, from | 0); i < leftLines.length; i++) if (gap(i)) return i;
		for (let i = 0; i < Math.min(leftLines.length, from | 0); i++) if (gap(i)) return i;
		return null;
	},
	// Case-insensitive occurrences in reading order; offsets index the original lines,
	// so a regex (not a lowered copy, whose length can drift) does the matching.
	textMatches(lines, query) {
		const needle = String(query ?? '');
		if (!needle) return [];
		const pattern = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
		const out = [];
		for (let line = 0; line < lines.length; line++) {
			pattern.lastIndex = 0;
			let match;
			while ((match = pattern.exec(String(lines[line] ?? '')))) {
				out.push({ line, start: match.index, end: match.index + match[0].length });
				if (!match[0].length) pattern.lastIndex++;
			}
		}
		return out;
	},
	nextChangeRow(rows, active, dir) {
		if (!rows?.length) return null;
		if (dir > 0) {
			for (const row of rows) if (row > active) return row;
			return rows[0];
		}
		for (let i = rows.length - 1; i >= 0; i--) if (rows[i] < active) return rows[i];
		return rows[rows.length - 1];
	},
	wordDiff(base, current, options = {}) {
		const baseText = String(base ?? '');
		const currentText = String(current ?? '');
		const tokenize = (line) => line.match(/\s+|\S+/g) || [];
		const a = tokenize(baseText);
		const b = tokenize(currentText);
		const push = (segs, kind, text) => {
			if (!text) return;
			const last = segs[segs.length - 1];
			if (last?.kind === kind) last.text += text;
			else segs.push({ kind, text });
		};
		let prefix = 0;
		while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
		let aEnd = a.length - 1;
		let bEnd = b.length - 1;
		while (aEnd >= prefix && bEnd >= prefix && a[aEnd] === b[bEnd]) { aEnd--; bEnd--; }
		const aMid = a.slice(prefix, aEnd + 1);
		const bMid = b.slice(prefix, bEnd + 1);
		const cap = Number.isFinite(options?.maxCells) ? Math.max(1, options.maxCells) : 1000000;
		if (aMid.length * bMid.length > cap) {
			const base = baseText ? [{ kind: 'del', text: baseText }] : [];
			const current = currentText ? [{ kind: 'add', text: currentText }] : [];
			return { coarse: true, base, current, merged: [...base, ...current] };
		}
		const baseSegs = [];
		const currentSegs = [];
		const mergedSegs = [];
		push(baseSegs, 'same', a.slice(0, prefix).join(''));
		push(currentSegs, 'same', b.slice(0, prefix).join(''));
		push(mergedSegs, 'same', a.slice(0, prefix).join(''));
		const n = aMid.length;
		const m = bMid.length;
		const width = m + 1;
		const table = new Uint32Array((n + 1) * width);
		for (let i = n - 1; i >= 0; i--) {
			for (let j = m - 1; j >= 0; j--) {
				const at = i * width + j;
				table[at] = aMid[i] === bMid[j]
					? table[(i + 1) * width + j + 1] + 1
					: Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
			}
		}
		let i = 0;
		let j = 0;
		while (i < n && j < m) {
			if (aMid[i] === bMid[j]) { push(baseSegs, 'same', aMid[i]); push(currentSegs, 'same', bMid[j]); push(mergedSegs, 'same', aMid[i]); i++; j++; continue; }
			if (table[(i + 1) * width + j] >= table[i * width + j + 1]) { push(baseSegs, 'del', aMid[i]); push(mergedSegs, 'del', aMid[i]); i++; }
			else { push(currentSegs, 'add', bMid[j]); push(mergedSegs, 'add', bMid[j]); j++; }
		}
		while (i < n) { push(baseSegs, 'del', aMid[i]); push(mergedSegs, 'del', aMid[i]); i++; }
		while (j < m) { push(currentSegs, 'add', bMid[j]); push(mergedSegs, 'add', bMid[j]); j++; }
		push(baseSegs, 'same', a.slice(aEnd + 1).join(''));
		push(currentSegs, 'same', b.slice(bEnd + 1).join(''));
		push(mergedSegs, 'same', a.slice(aEnd + 1).join(''));
		return { coarse: false, base: baseSegs, current: currentSegs, merged: mergedSegs };
	},
	changeRatio(base, current) {
		const a = String(base ?? '');
		const b = String(current ?? '');
		if (a === b) return 0;
		let changed = 0;
		for (const seg of TS.core.wordDiff(a, b).merged) if (seg.kind !== 'same') changed += seg.text.length;
		return changed / Math.max(1, a.length + b.length);
	},
	wrapCount(line, maxWidth, measure) {
		if (!(maxWidth > 0)) return 1;
		const tokens = TS.core.expandTabs(line).match(/[^ ]+| +/g);
		if (!tokens) return 1;
		let visual = 1;
		let width = 0;
		for (const token of tokens) {
			if (token[0] === ' ') {
				width += measure(token);
				continue;
			}
			let wordWidth = measure(token);
			if (width > 0 && width + wordWidth > maxWidth) {
				visual++;
				width = 0;
			}
			if (wordWidth <= maxWidth) {
				width += wordWidth;
				continue;
			}
			width = 0;
			let chunkWidth = 0;
			for (const ch of token) {
				const cw = measure(ch);
				if (chunkWidth > 0 && chunkWidth + cw > maxWidth) {
					visual++;
					chunkWidth = 0;
				}
				chunkWidth += cw;
				wordWidth = chunkWidth;
			}
			width = chunkWidth;
		}
		return visual;
	},
};

if (typeof module !== 'undefined' && module.exports) module.exports = TS.core;
