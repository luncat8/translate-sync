// owns: pure text logic shared by browser and Node tests
// edit for: sentence spans, clipboard format, paste rules, wrap estimation
const TS = (typeof window !== 'undefined' ? window : globalThis).TS ||= {};

TS.core = {
	splitText(text) {
		return String(text ?? '').split(/\r\n|\r|\n/);
	},
	joinText(lines) {
		return lines.join('\n');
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
	parseClipboard(text) {
		if (typeof text !== 'string') return null;
		const body = text.endsWith('\n') ? text.slice(0, -1) : text;
		const lines = body.split('\n');
		const li = lines.indexOf('## left data:');
		if (li < 0) return null;
		const ri = lines.indexOf('## right data:', li + 1);
		if (ri < 0) return null;
		return {
			left: lines.slice(li + 1, ri).join('\n'),
			right: lines.slice(ri + 1).join('\n'),
		};
	},
	replaceLine(lines, index, text) {
		const out = lines.slice();
		const parts = String(text).split(/\r\n|\r|\n/);
		if (index < 0) return out;
		if (index >= out.length) {
			while (out.length < index) out.push('');
			out.push(...parts);
		} else out.splice(index, 1, ...parts);
		return out;
	},
	replaceSentence(lines, index, ordinal, text) {
		const out = lines.slice();
		if (index < 0) return out;
		const replacement = String(text);
		if (index >= out.length) {
			if (replacement === '') return out;
			while (out.length < index) out.push('');
			out.push(...replacement.split(/\r\n|\r|\n/));
			return out;
		}
		const line = out[index];
		const spans = TS.core.sentenceSpans(line);
		const span = ordinal < spans.length ? spans[ordinal] : { start: line.length, end: line.length };
		const joined = line.slice(0, span.start) + replacement + line.slice(span.end);
		out.splice(index, 1, ...joined.split(/\r\n|\r|\n/));
		return out;
	},
	applyPaste(lines, lastCopy, sideText) {
		if (!lastCopy) return lines.slice();
		if (lastCopy.kind === 'sentence') return TS.core.replaceSentence(lines, lastCopy.line, lastCopy.seg ?? 0, sideText);
		return TS.core.replaceLine(lines, lastCopy.line, sideText);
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
