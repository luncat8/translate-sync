// owns: accepted-translation links between paired rows and their inert/linked/failed state
// edit for: link button states, change severity colouring, link lifetime
const LINK_FULL_CHANGE = 0.5;
const LINK_HUE_CHANGED = 48;
const LINK_TITLES = {
	inert: 'Accept: link this left and right line as the accepted translation',
	linked: 'Accepted — click to unlink. Changing either line marks it as changed',
	failed: 'Changed since accepted — click to accept the current text',
};

// A link is a snapshot of both texts at accept time. State is derived from the
// live lines on every paint, so editing back to the accepted text re-arms it.
// The row index is the key: inserting or deleting rows shifts links onto other
// rows, which then read as changed rather than silently staying green.
TS.links = {
	accepted: new Map(),
	scratch: { state: 'inert', ratio: 0 },

	clear() {
		this.accepted.clear();
	},

	accept(index) {
		const s = TS.state;
		this.accepted.set(index, { left: s.left.lines[index] ?? '', right: s.right.lines[index] ?? '' });
	},

	toggle(index) {
		if (this.evaluate(index).state === 'linked') this.accepted.delete(index);
		else this.accept(index);
	},

	evaluate(index) {
		const out = this.scratch;
		const link = this.accepted.get(index);
		if (!link) {
			out.state = 'inert';
			out.ratio = 0;
			return out;
		}
		const s = TS.state;
		const left = s.left.lines[index] ?? '';
		const right = s.right.lines[index] ?? '';
		if (left === link.left && right === link.right) {
			out.state = 'linked';
			out.ratio = 0;
			return out;
		}
		out.state = 'failed';
		out.ratio = Math.max(TS.core.changeRatio(link.left, left), TS.core.changeRatio(link.right, right));
		return out;
	},

	paint(btn, index) {
		const { state, ratio } = this.evaluate(index);
		if (btn.dataset.state !== state) btn.dataset.state = state;
		if (state === 'failed') {
			const severity = Math.min(1, ratio / LINK_FULL_CHANGE);
			btn.style.setProperty('--hue', String(Math.round(LINK_HUE_CHANGED * (1 - severity))));
			btn.textContent = '!';
			btn.title = `${LINK_TITLES.failed} (${Math.max(1, Math.round(ratio * 100))}% changed)`;
			return;
		}
		btn.textContent = state === 'linked' ? '✓' : '○';
		btn.title = LINK_TITLES[state];
	},
};
