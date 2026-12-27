// owns: the jsdom boot shared by browser-level tests — environment polyfills, ports, module wait
// edit for: anything the page needs that jsdom does not provide
let jsdom = null;
try {
	jsdom = require('jsdom');
} catch {
	jsdom = null;
}

function listen(instance) {
	if (instance.listening) return Promise.resolve(instance.address().port);
	return new Promise((resolve) => instance.listen(0, '127.0.0.1', () => resolve(instance.address().port)));
}

function close(instance) {
	return new Promise((resolve) => {
		instance.close(resolve);
		instance.closeAllConnections?.();
	});
}

// jsdom has no canvas metrics, no client rects and no fetch; the app needs all three shapes.
function polyfill(window) {
	window.fetch = (input, init) => globalThis.fetch(new window.URL(input, window.location.href).href, init);
	window.HTMLCanvasElement.prototype.getContext = () => ({
		font: '',
		letterSpacing: '',
		measureText: (text) => ({ width: String(text).length * 7.8 }),
	});
	window.Range.prototype.getClientRects = () => Object.assign([], { item: () => null });
	window.Range.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, width: 0, height: 0 });
}

// The page is a list of classic scripts, so every owner appears only after the last one
// has run; the editor's scroll element is set by main.js init, which is what a test needs
// before it can drive the page. Poll instead of sleeping a fixed amount.
async function boot(port, names) {
	const problems = [];
	const console_ = new jsdom.VirtualConsole();
	console_.on('jsdomError', (error) => problems.push(error.message));
	const dom = await jsdom.JSDOM.fromURL(`http://127.0.0.1:${port}/`, {
		runScripts: 'dangerously',
		pretendToBeVisual: true,
		resources: 'usable',
		virtualConsole: console_,
		beforeParse: polyfill,
	});
	const win = dom.window;
	let TS = null;
	for (let i = 0; i < 100; i++) {
		TS = win.TS;
		if (TS?.editor?.scrollEl && names.every((name) => TS[name])) break;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	return { dom, win, TS, problems };
}

async function until(check, tries = 200) {
	for (let i = 0; i < tries; i++) {
		const value = check();
		if (value) return value;
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
	return null;
}

module.exports = { jsdom, listen, close, polyfill, boot, until };
