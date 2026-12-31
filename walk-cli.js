// owns: headless line walk for scripted agents — dump, apply and prune over files (Node only)
// edit for: CLI flags, the answers-file contract, in-place writes
const fs = require('node:fs');
const path = require('node:path');
const linkFile = require('./link-file.js');
const projectFile = require('./project-file.js');
const { ROOT, writeAtomic } = require('./server.js');

globalThis.TS ||= {};
require('./core.js');
require('./links.js');
const agent = require('./agent.js');
const core = globalThis.TS.core;
const links = globalThis.TS.links;

const SEPARATOR = /^---\s*$/;

const USAGE = [
	'usage:',
	'  node walk-cli.js dump <source> <target>',
	'  node walk-cli.js apply <source> <target> --answers <file> [--accept-all] [--write]',
	'  node walk-cli.js prune <source> <target> [--write]',
].join('\n');

function countPairs(grouped) {
	let count = 0;
	for (const rights of Object.values(grouped || {})) count += rights.length;
	return count;
}

function splitAnswers(text) {
	const chunks = [];
	let current = [];
	for (const line of String(text).split(/\r\n|\r|\n/)) {
		if (SEPARATOR.test(line)) {
			chunks.push(current.join('\n'));
			current = [];
		} else current.push(line);
	}
	chunks.push(current.join('\n'));
	return chunks.filter((chunk) => chunk.trim() !== '');
}

function companionAbs(targetAbs) {
	return targetAbs + linkFile.LINK_EXT;
}

function legacyAbsFor(sourceAbs, targetAbs) {
	const rel = (abs) => path.relative(ROOT, abs).split(path.sep).join('/');
	const left = rel(sourceAbs);
	const right = rel(targetAbs);
	if (!left || !right || left.startsWith('../') || right.startsWith('../')) return null;
	return path.join(ROOT, linkFile.LINK_DIR, linkFile.legacyName(left, right));
}

function readPairs(abs) {
	if (!abs) return null;
	let text;
	try {
		text = fs.readFileSync(abs, 'utf8');
	} catch (error) {
		if (error.code === 'ENOENT') return null;
		throw error;
	}
	return linkFile.parse(text);
}

function loadContext(sourceAbs, targetAbs, left, right) {
	links.clear();
	const companion = readPairs(companionAbs(targetAbs));
	const legacy = readPairs(legacyAbsFor(sourceAbs, targetAbs));
	const migrated = linkFile.migrateLinks(companion || {}, legacy, left, right);
	const pairs = migrated || companion || Object.create(null);
	links.restore(pairs);
	return { pairs, migrated: migrated !== null, loaded: countPairs(linkFile.merge(companion || {}, legacy || {})) };
}

async function persistLinks(sourceAbs, targetAbs, left, right) {
	const grouped = linkFile.prune(links.snapshot(), left, right);
	const abs = companionAbs(targetAbs);
	if (linkFile.format(grouped)) await writeAtomic(abs, linkFile.format(grouped));
	else await fs.promises.unlink(abs).catch(() => {});
	const legacy = legacyAbsFor(sourceAbs, targetAbs);
	if (legacy) {
		await fs.promises.unlink(legacy).catch(() => {});
		await fs.promises.rmdir(path.dirname(legacy)).catch(() => {});
	}
	return grouped;
}

function loadDocs(sourceAbs, targetAbs) {
	return {
		left: core.splitText(fs.readFileSync(sourceAbs, 'utf8')),
		right: core.splitText(fs.readFileSync(targetAbs, 'utf8')),
	};
}

// Mirrors the deterministic skips in agent.js stepOnce: accepted pairs and
// blank-on-both-sides rows never consume an answer.
function skipDeterministic(left, right, cursor, stats) {
	while (cursor.leftIndex < left.length) {
		const li = cursor.leftIndex;
		const ri = cursor.rightIndex;
		if (links.pairAt(left[li], right[ri])) {
			cursor.leftIndex++;
			cursor.rightIndex++;
			stats.linked++;
			continue;
		}
		if (!String(left[li]).trim() && (ri >= right.length || !String(right[ri]).trim())) {
			cursor.leftIndex++;
			if (ri < right.length) cursor.rightIndex++;
			stats.blank++;
			continue;
		}
		break;
	}
}

function numbered(lines) {
	return lines.map((line, index) => `${index + 1}: ${line}`);
}

function dump(sourceArg, targetArg, sourceAbs, targetAbs, left, right, context) {
	const out = [
		`left: ${sourceArg}`,
		`right: ${targetArg}`,
		`companion: ${companionAbs(targetAbs)} (${countPairs(context.pairs)} pairs${context.migrated ? ', legacy migration pending' : ''})`,
		'[source]',
		...numbered(left),
		'[target]',
		...numbered(right),
		'[accepted pairs]',
	];
	const pairs = links.snapshot();
	const pairLines = [];
	for (const [leftText, rights] of Object.entries(pairs))
		for (const rightText of rights) pairLines.push(`left "${leftText}" -> right "${rightText}"`);
	out.push(...(pairLines.length ? pairLines : ['(none)']));
	const gap = core.nextUntranslatedRow(left, right, 0);
	out.push('[resume]', gap === null ? 'nothing left: every source row has its own translation'
		: `first row to translate: line ${gap + 1} — continue the answers file from there`);
	out.push('[walk system prompt]', agent.DEFAULT_SYSTEM);
	out.push('[answers file]', [
		'Write one answer chunk per walked row, chunks separated by a line containing only ---.',
		'Rows already accepted as a pair, and rows blank on both sides, need no chunk: they are skipped.',
		'First decide per row whether the left source needs a small fix; when it does, write the fixed',
		'lines under left: (as many as consumed), and translate from the fixed text.',
		'Then decide whether the right side needs any change. To keep a row unchanged, omit the',
		'supersedes block entirely and write only the translation under right: (the same lines, once).',
		'To change a row, echo the exact current right lines in supersedes: first, then the new lines.',
		`Apply with: node walk-cli.js apply ${sourceArg} ${targetArg} --answers <file> --write --accept-all`,
	].join('\n'));
	return out.join('\n');
}

// Root-relative, because a project file is meant to be portable inside the served tree.
function relInside(abs) {
	const rel = path.relative(ROOT, abs).split(path.sep).join('/');
	return rel && !rel.startsWith('../') && !path.isAbsolute(rel) ? rel : '';
}

// A scripted walk and the browser have to agree on where the work stopped, so the run
// that writes the target also refreshes the project companion the editor loads back.
async function updateProject(sourceAbs, targetAbs, cursor) {
	const source = relInside(sourceAbs);
	const target = relInside(targetAbs);
	if (!source || !target) return '';
	const abs = projectFile.projectPath(sourceAbs);
	let previous = null;
	try { previous = projectFile.deserialize(fs.readFileSync(abs, 'utf8')); } catch { previous = null; }
	const text = projectFile.serialize({
		...previous,
		version: projectFile.PROJECT_VERSION,
		source,
		target,
		view: { line: cursor.leftIndex, side: 'right', caret: { left: 0, right: 0 } },
		cursor: projectFile.mergeCursors(previous?.cursor, [{ source, target, leftIndex: cursor.leftIndex, rightIndex: cursor.rightIndex }]),
	});
	if (!text) return '';
	await writeAtomic(abs, text);
	return source + projectFile.PROJECT_EXT;
}

async function apply(sourceArg, targetArg, sourceAbs, targetAbs, left, right, options) {
	const chunks = splitAnswers(fs.readFileSync(options.answers, 'utf8'));
	const cursor = { leftIndex: 0, rightIndex: 0 };
	const stats = { done: 0, linked: 0, blank: 0, fixed: 0 };
	let sourceChanged = false;
	const out = [];
	let stopped = null;
	for (let index = 0; index < chunks.length && !stopped; index++) {
		skipDeterministic(left, right, cursor, stats);
		if (cursor.leftIndex >= left.length) {
			stopped = `chunk ${index + 1}: source exhausted, no rows left to answer`;
			break;
		}
		const li = cursor.leftIndex;
		const ri = cursor.rightIndex;
		const answer = agent.parseAnswer(chunks[index]);
		const check = agent.validateAnswer(answer, { left, right, leftIndex: li, rightIndex: ri, links });
		if (!check.ok) {
			stopped = `line ${li + 1} rejected: ${check.reason}`;
			break;
		}
		if (check.mismatch) {
			stopped = `line ${li + 1} mismatch: ${answer.mismatch}`;
			break;
		}
		const fix = agent.leftFix(answer, left, li, answer.consumed);
		if (fix) {
			left.splice(li, answer.consumed, ...fix);
			sourceChanged = true;
			stats.fixed++;
		}
		if (!check.noop) right.splice(ri, answer.replaced, ...answer.right);
		// A row answered one-to-one is its translation: linking it lets the next run — or the
		// editor after a reload — skip the row instead of asking for it again.
		if (options.acceptAll && answer.consumed === 1 && answer.replaced <= 1 && answer.produced === 1)
			links.acceptPair(left[li], answer.right[0], false);
		out.push(`line ${li + 1} -> ${ri + 1} ${agent.caseLabel(answer, check.noop)} (${answer.consumed}/${answer.replaced}/${answer.produced})${fix ? ' source fixed' : ''}`);
		Object.assign(cursor, agent.advance(cursor, answer));
		stats.done++;
	}
	skipDeterministic(left, right, cursor, stats);
	const remaining = left.length - cursor.leftIndex;
	const trailing = Math.max(0, right.length - cursor.rightIndex);
	if (!stopped && remaining) stopped = `stopped at line ${cursor.leftIndex + 1}: ${remaining} source rows left`;
	if (options.acceptAll && !stopped) {
		const rows = Math.min(left.length, right.length);
		for (let i = 0; i < rows; i++) links.acceptPair(left[i], right[i], false);
	}
	if (options.write) {
		if (sourceChanged) await writeAtomic(sourceAbs, core.joinText(left));
		await writeAtomic(targetAbs, core.joinText(right));
		const grouped = await persistLinks(sourceAbs, targetAbs, left, right);
		const project = await updateProject(sourceAbs, targetAbs, cursor);
		out.push(`wrote ${targetArg} (${right.length} lines)${sourceChanged ? ` and ${sourceArg} (${left.length} lines)` : ''}`);
		out.push(`links: ${companionAbs(targetAbs)} (${countPairs(grouped)} pairs)`);
		out.push(project ? `project: ${project} (resume at line ${cursor.leftIndex + 1})` : 'project: outside the served root, not written');
	} else {
		if (sourceChanged) out.push('[source result]', core.joinText(left));
		out.push('[target result]', core.joinText(right));
		out.push(`dry run: would write ${targetArg} and ${companionAbs(targetAbs)}${sourceChanged ? ` and ${sourceArg}` : ''}`);
	}
	out.push(`done ${stats.done}, linked ${stats.linked}, blank ${stats.blank}${stats.fixed ? `, source fixed ${stats.fixed}` : ''}${trailing ? `, ${trailing} trailing rows` : ''}`);
	if (stopped) out.push(stopped);
	console.log(out.join('\n'));
	return stopped ? 1 : 0;
}

async function prune(sourceAbs, targetAbs, left, right, context, options) {
	const grouped = linkFile.prune(links.snapshot(), left, right);
	const out = [`kept ${countPairs(grouped)} pairs, dropped ${context.loaded - countPairs(grouped)}`];
	if (options.write) {
		const saved = await persistLinks(sourceAbs, targetAbs, left, right);
		out.push(linkFile.format(saved) ? `wrote ${companionAbs(targetAbs)}` : `deleted ${companionAbs(targetAbs)} (nothing actual left)`);
	} else {
		out.push(`dry run: would rewrite ${companionAbs(targetAbs)}${context.migrated ? ' with legacy pairs merged in' : ''}`);
	}
	console.log(out.join('\n'));
	return 0;
}

function parseFlags(args) {
	const flags = { write: false, acceptAll: false, answers: null };
	for (let i = 0; i < args.length; i++) {
		if (args[i] === '--write') flags.write = true;
		else if (args[i] === '--accept-all') flags.acceptAll = true;
		else if (args[i] === '--answers' && args[i + 1]) flags.answers = args[++i];
		else throw new Error(`unknown argument: ${args[i]}`);
	}
	return flags;
}

async function main(argv) {
	const [command, sourceArg, targetArg, ...rest] = argv.slice(2);
	if (!['dump', 'apply', 'prune'].includes(command) || !sourceArg || !targetArg) {
		console.error(USAGE);
		return 2;
	}
	let options;
	try {
		options = parseFlags(rest);
	} catch (error) {
		console.error(`${error.message}\n${USAGE}`);
		return 2;
	}
	if (command === 'apply' && !options.answers) {
		console.error(`apply needs --answers <file>\n${USAGE}`);
		return 2;
	}
	const sourceAbs = path.resolve(sourceArg);
	const targetAbs = path.resolve(targetArg);
	const { left, right } = loadDocs(sourceAbs, targetAbs);
	const context = loadContext(sourceAbs, targetAbs, left, right);
	if (command === 'dump') {
		console.log(dump(sourceArg, targetArg, sourceAbs, targetAbs, left, right, context));
		return 0;
	}
	if (command === 'prune') return prune(sourceAbs, targetAbs, left, right, context, options);
	return apply(sourceArg, targetArg, sourceAbs, targetAbs, left, right, options);
}

if (require.main === module) {
	main(process.argv).then(
		(code) => process.exit(code),
		(error) => {
			console.error(error.message || error);
			process.exit(1);
		},
	);
}

module.exports = { main, splitAnswers, countPairs };
