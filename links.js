// owns: accepted-translation string pairs (translation memory) and the remote-pair picker
// edit for: link button states, change severity, picker candidates, link lifetime
const LINK_FULL_CHANGE = 0.5;
const LINK_HUE_CHANGED = 48;
const LINK_TITLES = {
	inert: 'Accept this left/right pair as the translation everywhere it occurs',
	inertEmpty: 'Fill both sides, then click to accept this translation pair',
	linked: 'Accepted — click to unlink this pair everywhere it occurs',
};

function clip(text, max) {
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function indexPair(index, key, subkey, pair) {
	let inner = index.get(key);
	if (!inner) {
		inner = new Map();
		index.set(key, inner);
	}
	inner.set(subkey, pair);
}

function unindexPair(index, key, subkey) {
	const inner = index.get(key);
	if (!inner) return;
	inner.delete(subkey);
	if (!inner.size) index.delete(key);
}

const pickLeft = (pair) => pair.left;
const pickRight = (pair) => pair.right;

// Closest accepted pair sharing a side: tracks the best (lowest) change ratio in the scratch object, allocating nothing.
function scanBest(out, inner, pick, current, writeSide) {
	if (!inner) return;
	for (const pair of inner.values()) {
		const expected = pick(pair);
		if (expected === current) continue;
		out.candidates++;
		const ratio = TS.core.changeRatio(expected, current);
		if (ratio < out.ratio) {
			out.ratio = ratio;
			out.expected = expected;
			out.writeSide = writeSide;
		}
	}
}

// A link is an accepted pair of strings, indexed by each side's text. No row
// number is stored, so inserting lines or the files drifting cannot move a
// link onto another string; every row carrying the pair reads as linked.
// Both sides must be non-empty: blank lines would otherwise match everywhere.
TS.links = {
	byLeft: new Map(),
	byRight: new Map(),
	scratch: { state: 'inert', ratio: 0, writeSide: null, expected: '', candidates: 0 },
	dlg: null,
	pickerIndex: -1,

	clear() {
		this.byLeft.clear();
		this.byRight.clear();
		this.closePicker();
	},

	contextKey() {
		const s = TS.state;
		return s.left.path && s.right.path ? `${s.left.path}\0${s.right.path}` : null;
	},

	// Null-prototype object: a left string of "__proto__" must stay data, not set a prototype.
	snapshot() {
		const grouped = Object.create(null);
		for (const [left, rights] of this.byLeft) grouped[left] = [...rights.keys()];
		return grouped;
	},

	restore(grouped) {
		if (!grouped || typeof grouped !== 'object' || Array.isArray(grouped)) return;
		for (const [left, rights] of Object.entries(grouped)) {
			if (!Array.isArray(rights)) continue;
			for (const right of rights) {
				if (typeof right === 'string') this.acceptPair(left, right);
			}
		}
	},

	persist() {
		const key = this.contextKey();
		if (key) TS.store?.saveLinks(key, this.snapshot());
	},

	detach() {
		this.persist();
		this.byLeft.clear();
		this.byRight.clear();
		this.closePicker();
	},

	attach() {
		const key = this.contextKey();
		if (key) this.restore(TS.store?.linksFor(key));
	},

	pairAt(left, right) {
		return this.byLeft.get(left)?.get(right);
	},

	acceptPair(left, right) {
		if (!left || !right) return false;
		if (this.pairAt(left, right)) return true;
		const pair = { left, right };
		indexPair(this.byLeft, left, right, pair);
		indexPair(this.byRight, right, left, pair);
		return true;
	},

	removePair(pair) {
		if (!pair) return;
		unindexPair(this.byLeft, pair.left, pair.right);
		unindexPair(this.byRight, pair.right, pair.left);
	},

	accept(index) {
		const s = TS.state;
		return this.acceptPair(s.left.lines[index] ?? '', s.right.lines[index] ?? '');
	},

	candidates(index) {
		const s = TS.state;
		const left = s.left.lines[index] ?? '';
		const right = s.right.lines[index] ?? '';
		const out = [];
		const shareLeft = left ? this.byLeft.get(left) : null;
		if (shareLeft) for (const pair of shareLeft.values()) {
			if (pair.right === right) continue;
			out.push({ pair, writeSide: 'right', expected: pair.right, ratio: TS.core.changeRatio(pair.right, right) });
		}
		const shareRight = right ? this.byRight.get(right) : null;
		if (shareRight) for (const pair of shareRight.values()) {
			if (pair.left === left) continue;
			out.push({ pair, writeSide: 'left', expected: pair.left, ratio: TS.core.changeRatio(pair.left, left) });
		}
		out.sort((a, b) => a.ratio - b.ratio);
		return out;
	},

	evaluate(index) {
		const out = this.scratch;
		const s = TS.state;
		const left = s.left.lines[index] ?? '';
		const right = s.right.lines[index] ?? '';
		out.writeSide = null;
		out.expected = '';
		out.candidates = 0;
		out.ratio = Infinity;
		if (this.pairAt(left, right)) {
			out.state = 'linked';
			out.ratio = 0;
			return out;
		}
		scanBest(out, left ? this.byLeft.get(left) : null, pickRight, right, 'right');
		scanBest(out, right ? this.byRight.get(right) : null, pickLeft, left, 'left');
		out.state = out.candidates ? 'failed' : 'inert';
		if (!out.candidates) out.ratio = 0;
		return out;
	},

	acceptMine(index) {
		const s = TS.state;
		if (!s.left.lines[index] || !s.right.lines[index]) return;
		for (const cand of this.candidates(index)) this.removePair(cand.pair);
		this.accept(index);
		this.persist();
	},

	useHere(index, cand) {
		TS.editor.setLineText(cand.writeSide, index, cand.expected);
		TS.editor.onStateChange?.(cand.writeSide);
	},

	toggle(index, shift = false) {
		const s = TS.state;
		const left = s.left.lines[index] ?? '';
		const right = s.right.lines[index] ?? '';
		const pair = this.pairAt(left, right);
		if (pair) {
			this.removePair(pair);
			this.persist();
			return;
		}
		if (this.evaluate(index).state !== 'failed') {
			if (this.acceptPair(left, right)) this.persist();
			return;
		}
		if (shift) this.acceptMine(index);
		else this.openPicker(index);
	},

	paint(btn, index) {
		const ev = this.evaluate(index);
		if (btn.dataset.state !== ev.state) btn.dataset.state = ev.state;
		if (ev.state === 'linked') {
			btn.textContent = '✓';
			btn.title = LINK_TITLES.linked;
			return;
		}
		if (ev.state === 'failed') {
			const severity = Math.min(1, ev.ratio / LINK_FULL_CHANGE);
			btn.style.setProperty('--hue', String(Math.round(LINK_HUE_CHANGED * (1 - severity))));
			btn.textContent = '!';
			const pct = Math.max(1, Math.round(ev.ratio * 100));
			btn.title = ev.candidates > 1
				? `Several accepted translations share a line with this row (${pct}% changed for the closest) — click to choose one · Shift+click accepts the current pair`
				: `${ev.writeSide === 'left' ? 'Left' : 'Right'} line is accepted as "${clip(ev.expected, 80)}" — click to use the remote translation here · Shift+click accepts the current pair (${pct}% changed)`;
			return;
		}
		btn.textContent = '○';
		const s = TS.state;
		btn.title = s.left.lines[index] && s.right.lines[index] ? LINK_TITLES.inert : LINK_TITLES.inertEmpty;
	},

	occurrences(pair) {
		const s = TS.state;
		const rows = Math.max(s.left.lines.length, s.right.lines.length);
		const out = [];
		for (let i = 0; i < rows; i++) {
			if ((s.left.lines[i] ?? '') === pair.left && (s.right.lines[i] ?? '') === pair.right) out.push(i + 1);
		}
		return out;
	},

	ensurePicker() {
		if (this.dlg) return this.dlg;
		const dlg = document.createElement('dialog');
		dlg.className = 'linkDlg';
		const title = document.createElement('p');
		title.className = 'linkDlgTitle';
		const list = document.createElement('div');
		list.className = 'linkDlgList';
		const bar = document.createElement('div');
		bar.className = 'dlgButtons';
		const mine = document.createElement('button');
		mine.type = 'button';
		mine.textContent = 'Accept mine';
		mine.title = 'Discard the accepted remote pair(s) sharing a line with this row and accept the current pair';
		const cancel = document.createElement('button');
		cancel.type = 'button';
		cancel.textContent = 'Cancel';
		mine.addEventListener('click', () => {
			this.acceptMine(this.pickerIndex);
			this.closePicker();
			TS.editor.render();
		});
		cancel.addEventListener('click', () => this.closePicker());
		bar.append(mine, cancel);
		dlg.append(title, list, bar);
		dlg._title = title;
		dlg._list = list;
		dlg._mine = mine;
		document.body.append(dlg);
		this.dlg = dlg;
		return dlg;
	},

	closePicker() {
		if (this.dlg?.open) this.dlg.close();
	},

	candidateEl(index, cand) {
		const row = document.createElement('div');
		row.className = 'linkCand';
		const expected = document.createElement('div');
		expected.className = 'linkCandText';
		expected.textContent = cand.expected;
		const pairLine = document.createElement('div');
		pairLine.className = 'linkCandPair';
		pairLine.textContent = `left "${clip(cand.pair.left, 60)}" ↔ right "${clip(cand.pair.right, 60)}"`;
		const where = document.createElement('div');
		where.className = 'linkCandWhere';
		const occ = this.occurrences(cand.pair);
		const pct = Math.max(1, Math.round(cand.ratio * 100));
		where.textContent = `${occ.length ? `on line${occ.length > 1 ? 's' : ''} ${occ.slice(0, 6).join(', ')}${occ.length > 6 ? '…' : ''}` : 'accepted pair, currently on no row'} · ${pct}% different here`;
		const btn = document.createElement('button');
		btn.type = 'button';
		btn.textContent = 'Use here';
		btn.addEventListener('click', () => {
			this.useHere(index, cand);
			this.closePicker();
		});
		row.append(expected, pairLine, where, btn);
		return row;
	},

	openPicker(index) {
		const cands = this.candidates(index);
		if (!cands.length) return;
		const dlg = this.ensurePicker();
		this.pickerIndex = index;
		const s = TS.state;
		dlg._mine.disabled = !(s.left.lines[index] && s.right.lines[index]);
		dlg._title.textContent = cands.length > 1
			? 'Accepted translations sharing a line with this row — choose the remote pair to use here:'
			: 'Accepted translation sharing a line with this row — use the remote pair here:';
		dlg._list.replaceChildren(...cands.map((cand) => this.candidateEl(index, cand)));
		if (!dlg.open) dlg.showModal();
		dlg.querySelector('button')?.focus();
	},
};
