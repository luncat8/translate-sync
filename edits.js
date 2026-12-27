// owns: the line-edit op log behind per-line undo/redo
// edit for: op recording, coalescing, index drift, position validation, revert/redo
(function (root) {
	const TS = (root.TS ||= {});

	// A walk of a few thousand lines has to stay reversible, so the log outlives one long run.
	const OP_LIMIT = 2000;

	function sameLines(a, b) {
		if (a.length !== b.length) return false;
		for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
		return true;
	}

	// A splice below an existing op moves that op's row; shift it so a row's ops stay with its content.
	function shiftAbove(ops, side, index, delta) {
		if (!delta) return;
		for (const op of ops) if (op.side === side && op.index > index) op.index += delta;
	}

	TS.edits = {
		ops: [],
		limit: OP_LIMIT,

		reset() {
			this.ops.length = 0;
		},

		record(side, index, before, after, kind) {
			if (sameLines(before, after)) return null;
			shiftAbove(this.ops, side, index, after.length - before.length);
			if (kind === 'typing') {
				const last = this.ops[this.ops.length - 1];
				if (last && last.side === side && last.index === index && last.kind === 'typing' && sameLines(last.after, before)) {
					last.after = after;
					return last;
				}
			}
			for (let i = this.ops.length - 1; i >= 0; i--) {
				const op = this.ops[i];
				if (op.side === side && op.index === index && op.undone) this.ops.splice(i, 1);
			}
			const op = { side, index, before, after, kind, undone: false };
			this.ops.push(op);
			if (this.ops.length > this.limit) this.ops.splice(0, this.ops.length - this.limit);
			return op;
		},

		// Mutates `lines` and records the splice. The editor fixes heights and prefix afterwards.
		splice(lines, side, index, deleteCount, parts, kind) {
			const before = lines.slice(index, index + deleteCount);
			lines.splice(index, deleteCount, ...parts);
			return this.record(side, index, before, parts, kind);
		},

		// Only ops whose side is present in `buffers` are candidates, so a caller can undo one pane.
		findAt(index, undone, buffers) {
			for (let i = this.ops.length - 1; i >= 0; i--) {
				const op = this.ops[i];
				if (op.index !== index || op.undone !== undone) continue;
				if (buffers && !(op.side in buffers)) continue;
				return op;
			}
			return null;
		},

		canUndoAt(index, buffers) {
			return Boolean(this.findAt(index, false, buffers));
		},

		canRedoAt(index, buffers) {
			return Boolean(this.findAt(index, true, buffers));
		},

		undoAt(index, buffers) {
			const op = this.findAt(index, false, buffers);
			if (!op) return { ok: false, reason: 'noop' };
			return this.revert(op, buffers);
		},

		redoAt(index, buffers) {
			const op = this.findAt(index, true, buffers);
			if (!op) return { ok: false, reason: 'noop' };
			return this.replay(op, buffers);
		},

		// Reverse one recorded op. Refused when the row no longer holds the text the op wrote.
		revert(op, buffers) {
			const lines = buffers[op.side];
			if (!sameLines(lines.slice(op.index, op.index + op.after.length), op.after)) return { ok: false, reason: 'changed' };
			lines.splice(op.index, op.after.length, ...op.before);
			op.undone = true;
			shiftAbove(this.ops, op.side, op.index, op.before.length - op.after.length);
			return { ok: true, side: op.side, index: op.index, before: op.after, after: op.before };
		},

		replay(op, buffers) {
			const lines = buffers[op.side];
			if (!sameLines(lines.slice(op.index, op.index + op.before.length), op.before)) return { ok: false, reason: 'changed' };
			lines.splice(op.index, op.before.length, ...op.after);
			op.undone = false;
			shiftAbove(this.ops, op.side, op.index, op.after.length - op.before.length);
			return { ok: true, side: op.side, index: op.index, before: op.before, after: op.after };
		},
	};

	if (typeof module !== 'undefined' && module.exports) module.exports = TS.edits;
})(typeof window !== 'undefined' ? window : globalThis);
