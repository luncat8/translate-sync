// owns: the accepted-pair stub shared by the walk-loop tests
// edit for: link calls the walker makes, so the stub keeps pace with links.js
function makeLinks(accepted = []) {
	const byLeft = new Map();
	const byRight = new Map();
	const index = (map, key, value) => {
		if (!map.has(key)) map.set(key, new Map());
		map.get(key).set(value, { left: key, right: value });
	};
	const links = {
		byLeft,
		byRight,
		persisted: 0,
		pairAt(left, right) { return byLeft.get(left)?.get(right); },
		acceptPair(left, right) {
			if (!left || !right || links.pairAt(left, right)) return false;
			index(byLeft, left, right);
			index(byRight, right, left);
			return true;
		},
		persist() { links.persisted++; return Promise.resolve(); },
	};
	for (const [left, right] of accepted) links.acceptPair(left, right);
	return links;
}

module.exports = { makeLinks };
