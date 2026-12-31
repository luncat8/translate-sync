// owns: headless walk CLI tests — dump, dry-run/write apply, reject stop, prune and legacy migration
// edit for: answers-file fixtures, exit codes, companion contents after a CLI walk
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const script = path.join(__dirname, '..', 'walk-cli.js');

function run(args, env = {}) {
	return new Promise((resolve) => {
		execFile(process.execPath, [script, ...args], { env: { ...process.env, ...env } }, (error, stdout, stderr) => {
			resolve({ code: error ? error.code : 0, stdout, stderr });
		});
	});
}

function fixture(t, files) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'translate-sync-walk-'));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const paths = {};
	for (const [name, text] of Object.entries(files)) {
		paths[name] = path.join(root, name);
		fs.writeFileSync(paths[name], text);
	}
	return { root, paths };
}

const ANSWERS = [
	'thinking out loud is ignored',
	'consumed: 1',
	'replaced: 1',
	'produced: 1',
	'supersedes:',
	'\tUno',
	'right:',
	'\tUn',
	'---',
	'consumed: 1',
	'replaced: 1',
	'produced: 1',
	'supersedes:',
	'\t...',
	'right:',
	'\t',
	'---',
	'consumed: 1',
	'replaced: 0',
	'produced: 1',
	'right:',
	'\tDeux',
	'',
].join('\n');

test('dump prints numbered files, the companion location and the walk contract', async (t) => {
	const { paths } = fixture(t, { 'a.txt': 'One\n\nTwo', 'b.txt': 'Uno\n...' });
	const result = await run(['dump', paths['a.txt'], paths['b.txt']]);
	assert.equal(result.code, 0, result.stderr);
	assert.match(result.stdout, /\[source\]\n1: One\n2: \n3: Two/);
	assert.match(result.stdout, /\[target\]\n1: Uno\n2: \.\.\./);
	assert.match(result.stdout, /b\.txt\.links \(0 pairs\)/);
	assert.match(result.stdout, /\[walk system prompt\]/);
	assert.match(result.stdout, /consumed: how many lines/);
});

test('apply dry-run changes nothing; --write updates target and companion in place', async (t) => {
	const { paths } = fixture(t, { 'a.txt': 'One\n\nTwo', 'b.txt': 'Uno\n...', 'answers.txt': ANSWERS });
	const dry = await run(['apply', paths['a.txt'], paths['b.txt'], '--answers', paths['answers.txt'], '--accept-all']);
	assert.equal(dry.code, 0, dry.stdout);
	assert.match(dry.stdout, /\[target result\]\nUn\n\nDeux/);
	assert.match(dry.stdout, /dry run/);
	assert.equal(fs.readFileSync(paths['b.txt'], 'utf8'), 'Uno\n...');
	assert.equal(fs.existsSync(`${paths['b.txt']}.links`), false);

	const done = await run(['apply', paths['a.txt'], paths['b.txt'], '--answers', paths['answers.txt'], '--accept-all', '--write']);
	assert.equal(done.code, 0, done.stdout);
	assert.match(done.stdout, /line 1 -> 1 update \(1\/1\/1\)/);
	assert.match(done.stdout, /line 2 -> 2 update \(1\/1\/1\)/);
	assert.match(done.stdout, /line 3 -> 3 fill \(1\/0\/1\)/);
	assert.equal(fs.readFileSync(paths['b.txt'], 'utf8'), 'Un\n\nDeux');
	assert.equal(fs.readFileSync(`${paths['b.txt']}.links`, 'utf8'), 'One\nUn\n\nTwo\nDeux\n\n');

	// Accepted rows and the blank row now skip deterministically: no answers needed.
	paths['empty.txt'] = path.join(path.dirname(paths['a.txt']), 'empty.txt');
	fs.writeFileSync(paths['empty.txt'], '');
	const again = await run(['apply', paths['a.txt'], paths['b.txt'], '--answers', paths['empty.txt'], '--write']);
	assert.equal(again.code, 0, again.stdout);
	assert.match(again.stdout, /done 0, linked 2, blank 1/);
	assert.equal(fs.readFileSync(paths['b.txt'], 'utf8'), 'Un\n\nDeux');
});

test('a partial run links what it wrote, so the next run starts past it', async (t) => {
	const { paths } = fixture(t, {
		'a.txt': 'One\nTwo\nThree',
		'b.txt': '',
		'first.txt': 'consumed: 1\nreplaced: 1\nproduced: 1\nsupersedes:\n\t\nright:\n\tUn',
		'next.txt': 'consumed: 1\nreplaced: 0\nproduced: 1\nright:\n\tDeux\n---\nconsumed: 1\nreplaced: 0\nproduced: 1\nright:\n\tTrois',
	});
	const first = await run(['apply', paths['a.txt'], paths['b.txt'], '--answers', paths['first.txt'], '--accept-all', '--write']);
	assert.match(first.stdout, /line 1 -> 1 update/);
	assert.match(first.stdout, /\(1 pairs\)/);
	assert.match(first.stdout, /stopped at line 2/);

	const resume = await run(['dump', paths['a.txt'], paths['b.txt']]);
	assert.match(resume.stdout, /first row to translate: line 2/);

	const second = await run(['apply', paths['a.txt'], paths['b.txt'], '--answers', paths['next.txt'], '--accept-all', '--write']);
	assert.equal(second.code, 0, second.stdout);
	assert.match(second.stdout, /done 2, linked 1, blank 0/);
	assert.match(second.stdout, /\(3 pairs\)/);
	assert.equal(fs.readFileSync(paths['b.txt'], 'utf8'), 'Un\nDeux\nTrois');
});

test('a rejected answer stops the replay, exiting non-zero with progress written', async (t) => {
	const bad = ANSWERS.replace('\t...', '\tWrong');
	const { paths } = fixture(t, { 'a.txt': 'One\n\nTwo', 'b.txt': 'Uno\n...', 'answers.txt': bad });
	const result = await run(['apply', paths['a.txt'], paths['b.txt'], '--answers', paths['answers.txt'], '--write']);
	assert.equal(result.code, 1);
	assert.match(result.stdout, /line 1 -> 1 update/);
	assert.match(result.stdout, /line 2 rejected: supersedes mismatch/);
	assert.equal(fs.readFileSync(paths['b.txt'], 'utf8'), 'Un\n...');
});

test('apply accepts a keep chunk that omits supersedes, and still requires the echo to change', async (t) => {
	const answers = [
		'consumed: 1\nreplaced: 1\nproduced: 1\nright:\n\tUn',
		'---',
		'consumed: 1\nreplaced: 1\nproduced: 1\nsupersedes:\n\tDeux\nright:\n\tDeux !',
		'---',
		'consumed: 1\nreplaced: 1\nproduced: 1\nright:\n\tTrois',
		'',
	].join('\n');
	const { paths } = fixture(t, { 'a.txt': 'One\nTwo\nThree', 'b.txt': 'Un\nDeux\nTrois', 'answers.txt': answers });
	const result = await run(['apply', paths['a.txt'], paths['b.txt'], '--answers', paths['answers.txt'], '--accept-all', '--write']);
	assert.equal(result.code, 0, result.stdout);
	assert.match(result.stdout, /line 1 -> 1 keep \(1\/1\/1\)/);
	assert.match(result.stdout, /line 2 -> 2 update \(1\/1\/1\)/);
	assert.match(result.stdout, /line 3 -> 3 keep \(1\/1\/1\)/);
	assert.equal(fs.readFileSync(paths['b.txt'], 'utf8'), 'Un\nDeux !\nTrois');

	const bad = answers.replace('supersedes:\n\tDeux\n', '');
	const fresh = fixture(t, { 'a.txt': 'One\nTwo\nThree', 'b.txt': 'Un\nDeux\nTrois', 'answers.txt': bad });
	const rejected = await run(['apply', fresh.paths['a.txt'], fresh.paths['b.txt'], '--answers', fresh.paths['answers.txt']]);
	assert.equal(rejected.code, 1);
	assert.match(rejected.stdout, /line 2 rejected: supersedes lines/);
});

test('a left block fixes the source file and links the fixed text', async (t) => {
	const answers = [
		'consumed: 1\nreplaced: 1\nproduced: 1\nleft:\n\tOne fixed\nsupersedes:\n\t\nright:\n\tUn',
		'---',
		'consumed: 1\nreplaced: 0\nproduced: 1\nright:\n\tDeux',
		'',
	].join('\n');
	const { paths } = fixture(t, { 'a.txt': 'One\nTwo', 'b.txt': '', 'answers.txt': answers });
	const dry = await run(['apply', paths['a.txt'], paths['b.txt'], '--answers', paths['answers.txt'], '--accept-all']);
	assert.match(dry.stdout, /line 1 -> 1 update \(1\/1\/1\) source fixed/);
	assert.match(dry.stdout, /\[source result\]\nOne fixed\nTwo/);
	assert.equal(fs.readFileSync(paths['a.txt'], 'utf8'), 'One\nTwo');
	assert.equal(fs.readFileSync(paths['b.txt'], 'utf8'), '');

	const done = await run(['apply', paths['a.txt'], paths['b.txt'], '--answers', paths['answers.txt'], '--accept-all', '--write']);
	assert.equal(done.code, 0, done.stdout);
	assert.match(done.stdout, /source fixed 1/);
	assert.match(done.stdout, /and .*a\.txt \(2 lines\)/);
	assert.equal(fs.readFileSync(paths['a.txt'], 'utf8'), 'One fixed\nTwo');
	assert.equal(fs.readFileSync(paths['b.txt'], 'utf8'), 'Un\nDeux');
	// The pair remembers the fixed source, so the run is resumable past both rows.
	assert.equal(fs.readFileSync(`${paths['b.txt']}.links`, 'utf8'), 'One fixed\nUn\n\nTwo\nDeux\n\n');
});

test('prune drops dead pairs only on --write and migrates legacy pairs into the companion', async (t) => {
	const { root, paths } = fixture(t, {
		'a.txt': 'One\nTwo',
		'b.txt': 'Un\nDeux',
		'b.txt.links': 'One\nUn\n\nDead\nGone\n\n',
	});
	const { legacyName, LINK_DIR, format } = require('../link-file.js');
	const legacyDir = path.join(root, LINK_DIR);
	fs.mkdirSync(legacyDir, { recursive: true });
	const legacy = path.join(legacyDir, legacyName('a.txt', 'b.txt'));
	fs.writeFileSync(legacy, format({ Two: ['Deux'] }));
	const env = { TS_ROOT: root };

	const dry = await run(['prune', paths['a.txt'], paths['b.txt']], env);
	assert.equal(dry.code, 0, dry.stderr);
	assert.match(dry.stdout, /kept 2 pairs, dropped 1/);
	assert.match(dry.stdout, /dry run/);
	assert.equal(fs.readFileSync(paths['b.txt.links'], 'utf8'), 'One\nUn\n\nDead\nGone\n\n');
	assert.equal(fs.existsSync(legacy), true);

	const done = await run(['prune', paths['a.txt'], paths['b.txt'], '--write'], env);
	assert.equal(done.code, 0, done.stdout);
	assert.equal(fs.readFileSync(paths['b.txt.links'], 'utf8'), 'One\nUn\n\nTwo\nDeux\n\n');
	assert.equal(fs.existsSync(legacy), false);
	assert.equal(fs.existsSync(legacyDir), false);
});
