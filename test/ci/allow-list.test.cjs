'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { resolveAllowList, sourceContainsWrite, isTriviallyAlwaysTrue } = require('../lib/allow-list.cjs');
const REPO = path.resolve(__dirname, '../..');

test('an entry with no `because` is a finding', () => {
  const r = resolveAllowList([{ pattern: 'build/bundle', provenBy: () => true }]);
  assert.match(r.findings.join('\n'), /because/);
});

test('an exemption for a writer that does not exist is a finding', () => {
  // THE phase-2 defect, made inexpressible. run.mjs exempted
  // REAL_STORE/build-trace.jsonl in Task 3, BEFORE the Task 5 writer existed. From the
  // moment the writer landed every leak was pre-authorised: ten sites leaked into the
  // operator's real ~/.local/share/clode across three rounds with the guard silent,
  // because we had told it to be.
  const r = resolveAllowList([
    { pattern: 'build/future', because: 'the thing that will write here', provenBy: () => false },
  ]);
  assert.match(r.findings.join('\n'), /does not exist|not reachable/i);
  assert.ok(!r.patterns.includes('build/future'),
    'an unproven exemption must NOT be applied — otherwise it still silences the guard');
});

test('a proven, explained entry yields its pattern and no findings', () => {
  // A REAL, falsifiable proof — not `() => true` (see the isTriviallyAlwaysTrue tests
  // below for why that stub is now rejected outright): this repo really does have a
  // .git directory, so the check can genuinely fail if it didn't.
  const r = resolveAllowList([
    {
      pattern: '.git',
      because: 'git refreshes its own index on read-only commands',
      provenBy: () => fs.existsSync(path.join(REPO, '.git')),
    },
  ]);
  assert.deepStrictEqual(r.findings, []);
  assert.deepStrictEqual(r.patterns, ['.git']);
});

// I4 (coordinator, whole-branch review, 2026-09-04): run.mjs's `node_modules` and
// `test/.harness` TREE_ALLOW entries carried `provenBy: () => true` verbatim — this
// module accepted it silently, exactly the property the `docs` entry was deleted as
// CRITICAL for earlier in this phase. isTriviallyAlwaysTrue() is the detector;
// resolveAllowList must actually USE it to reject the entry, not merely have it
// available.
test('isTriviallyAlwaysTrue recognises the obvious "always true" stub shapes', () => {
  assert.strictEqual(isTriviallyAlwaysTrue(() => true), true);
  assert.strictEqual(isTriviallyAlwaysTrue(() => { return true; }), true);
  assert.strictEqual(isTriviallyAlwaysTrue((fsm) => true), true);
  assert.strictEqual(isTriviallyAlwaysTrue(function () { return true; }), true);
});

test('isTriviallyAlwaysTrue does NOT flag a real, falsifiable check', () => {
  assert.strictEqual(isTriviallyAlwaysTrue(() => false), false);
  assert.strictEqual(isTriviallyAlwaysTrue((fsm) => fsm.existsSync('/x')), false);
  assert.strictEqual(isTriviallyAlwaysTrue(() => 1 === 1), false);
});

test('resolveAllowList rejects a `provenBy: () => true` entry as a finding, and drops it', () => {
  const r = resolveAllowList([
    { pattern: 'node_modules', because: 'zero runtime deps', provenBy: () => true },
  ]);
  assert.match(r.findings.join('\n'), /always true|proves nothing/i);
  assert.ok(!r.patterns.includes('node_modules'),
    'a literal always-true proof must not silently pass through to patterns');
});

test('a provenBy that throws is a finding, not a silent pass', () => {
  const r = resolveAllowList([
    { pattern: 'x', because: 'y', provenBy: () => { throw new Error('boom'); } },
  ]);
  assert.match(r.findings.join('\n'), /boom/);
  assert.ok(!r.patterns.includes('x'));
});

test('plain strings are refused outright', () => {
  assert.throws(() => resolveAllowList(['build/bundle']), /record/i);
});

test('sourceContainsWrite: a clean tree finds nothing', () => {
  const fsm = { readFileSync: () => 'const x = readlinkSync(p); // no write here' };
  const hit = sourceContainsWrite(['/repo/libexec/clode-resolve.cjs'], {
    writeFns: ['writeFileSync', 'symlinkSync'],
    pathLiterals: ["'.local'", "'bin'", "'claude'"],
    fsm,
  });
  assert.deepStrictEqual(hit, { found: false });
});

test('sourceContainsWrite: a writer spelling out the exact path shape is DETECTED', () => {
  const fsm = {
    readFileSync: () => "fs.symlinkSync(target, path.join(home, '.local', 'bin', 'claude'));",
  };
  const hit = sourceContainsWrite(['/repo/libexec/fake-installer.cjs'], {
    writeFns: ['writeFileSync', 'symlinkSync', 'copyFileSync', 'cpSync', 'renameSync', 'appendFileSync'],
    pathLiterals: ["'.local'", "'bin'", "'claude'"],
    fsm,
  });
  assert.strictEqual(hit.found, true);
  assert.strictEqual(hit.file, '/repo/libexec/fake-installer.cjs');
});

test('the claude-bin exemption shape DROPS once its claim is falsified (round-2 fix)', () => {
  // This is run.mjs's LOCAL_BIN_ALLOW 'claude' entry, reproduced here against a fake
  // tree instead of the real repo: it exists to prove clode never writes
  // ~/.local/bin/claude. Add a writer that spells the path out literally (the exact
  // shape a naive future "install ourselves as `claude` too" patch would take) and the
  // entry must drop out of `patterns` — the whole point of making the proof
  // falsifiable, per the coordinator's round-2 finding (base e08e85f).
  const files = ['/repo/libexec/some-future-installer.cjs'];
  const cleanFsm = { readFileSync: () => 'module.exports = {};' };
  const dirtyFsm = {
    readFileSync: () => "fs.symlinkSync(v, path.join(home, '.local', 'bin', 'claude'));",
  };
  const provenBy = (fsm) => !sourceContainsWrite(files, {
    writeFns: ['writeFileSync', 'symlinkSync', 'copyFileSync', 'cpSync', 'renameSync', 'appendFileSync'],
    pathLiterals: ["'.local'", "'bin'", "'claude'"],
    fsm,
  }).found;

  const clean = resolveAllowList(
    [{ pattern: 'claude', because: 'clode never writes ~/.local/bin/claude', provenBy }],
    { fsm: cleanFsm },
  );
  assert.deepStrictEqual(clean.patterns, ['claude']);
  assert.deepStrictEqual(clean.findings, []);

  const dirty = resolveAllowList(
    [{ pattern: 'claude', because: 'clode never writes ~/.local/bin/claude', provenBy }],
    { fsm: dirtyFsm },
  );
  assert.deepStrictEqual(dirty.patterns, [], 'a real writer must drop the exemption, not silence the guard');
  assert.match(dirty.findings.join('\n'), /not reachable/i);
});

// --- THE LAUNCHER ERA: a writer of ~/.local/bin/claude must write the SUITE'S home ---
// Since f97265ce (2026-12-19, "clode is the claude launcher") libexec/clode-launcher.cjs
// legitimately writes ~/.local/bin/claude (`clode install`), so "no writer exists" is
// false for good and the run.mjs exemption dropped: run.mjs exited 2 on every box with a
// native ~/.local/bin/claude (CI has none, so CI stayed green). The exemption's purpose
// still holds when every writer resolves that path from the home the suite redirects
// (test/lib/suite-home.cjs) — then a write during a suite run lands in the suite's home, and
// a change to the REAL one is the operator's own updater. So a found writer must build
// the path from os.homedir()/HOME (or clode-paths' homeDir), never from a constant or
// the real home's saved value; and the suite must really run under a home of its own.
const { homeDerivedWriters } = require('../lib/allow-list.cjs');
const { suiteHomeIsRedirected, REAL_NAME } = require('../lib/suite-home.cjs');

const CLAUDE_BIN = {
  writeFns: ['writeFileSync', 'symlinkSync', 'copyFileSync', 'cpSync', 'renameSync', 'appendFileSync'],
  pathLiterals: ["'.local'", "'bin'", "'claude'"],
};
function writerFsm(src) { return { readFileSync: () => src }; }
function offendersOf(src) {
  return homeDerivedWriters(['/repo/libexec/writer.cjs'], { ...CLAUDE_BIN, fsm: writerFsm(src) }).offenders;
}

test('a ~/.local/bin/claude writer built from os.homedir() keeps the exemption', () => {
  assert.deepStrictEqual(offendersOf("fs.symlinkSync(t, path.join(os.homedir(), '.local', 'bin', 'claude'));"), []);
});

test("the launcher's own shape (env.HOME || os.homedir()) keeps the exemption", () => {
  assert.deepStrictEqual(offendersOf([
    'function claudeLinkPath(env) {',
    "  return path.join(env.HOME || os.homedir(), '.local', 'bin', 'claude');",
    '}',
    'fs.symlinkSync(self, claudeLinkPath(env));',
  ].join('\n')), []);
});

test("clode-paths' homeDir, directly or through one named const, keeps the exemption", () => {
  const req = "const { homeDir } = require('./clode-paths.cjs');\n";
  assert.deepStrictEqual(offendersOf(req + "fs.writeFileSync(path.join(homeDir(env), '.local', 'bin', 'claude'), x);"), []);
  assert.deepStrictEqual(offendersOf(req + "const home = homeDir(env);\nfs.writeFileSync(path.join(home, '.local', 'bin', 'claude'), x);"), []);
});

test('a writer built from a hardcoded home drops the exemption', () => {
  const off = offendersOf("fs.symlinkSync(t, path.join('/Users/x', '.local', 'bin', 'claude'));");
  assert.strictEqual(off.length, 1);
  assert.match(off[0].why, /'\/Users\/x'/);
});

test("a writer built from the real home's saved value drops the exemption", () => {
  const off = offendersOf(`fs.symlinkSync(t, path.join(JSON.parse(process.env.${REAL_NAME}).HOME, '.local', 'bin', 'claude'));`);
  assert.strictEqual(off.length, 1);
});

test('a base the scan cannot see (undeclared name, nested call) drops the exemption', () => {
  assert.strictEqual(offendersOf("fs.symlinkSync(v, path.join(home, '.local', 'bin', 'claude'));").length, 1);
  // one good join must not vouch for a second one the parser cannot read
  assert.strictEqual(offendersOf([
    "fs.symlinkSync(a, path.join(os.homedir(), '.local', 'bin', 'claude'));",
    "fs.symlinkSync(b, path.join(f(g(h)), '.local', 'bin', 'claude'));",
  ].join('\n')).length, 1);
});

test('a file that writes but never spells the path is not a writer of it', () => {
  const r = homeDerivedWriters(['/repo/libexec/w.cjs'], { ...CLAUDE_BIN, fsm: writerFsm("fs.writeFileSync('/etc/x', 'y');") });
  assert.deepStrictEqual(r, { writers: [], offenders: [] });
});

test('suiteHomeIsRedirected: only a suite home different from the saved real one counts', () => {
  const real = JSON.stringify({ HOME: '/real' });
  assert.strictEqual(suiteHomeIsRedirected({ [REAL_NAME]: real, HOME: '/suite' }, () => '/suite'), true);
  assert.strictEqual(suiteHomeIsRedirected({ [REAL_NAME]: real, HOME: '/real' }, () => '/real'), false);
  // os.homedir() is what an unredirected writer reads (Windows: USERPROFILE), so it must move too
  assert.strictEqual(suiteHomeIsRedirected({ [REAL_NAME]: real, HOME: '/suite' }, () => '/real'), false);
  assert.strictEqual(suiteHomeIsRedirected({ HOME: '/suite' }, () => '/suite'), false, 'no saved real home: nothing proves a redirect');
});

test('the claude-bin exemption, launcher era: kept only with a real link, home-derived writers and a redirected suite home', () => {
  // run.mjs's own proof (localBinClaudeProven), over a fake fs: `src` is every file's text, `links` what lstat finds.
  const { localBinClaudeProven } = require('../lib/allow-list.cjs');
  const LINK = '/real/.local/bin/claude';
  const fsmOf = (src, links) => ({
    readFileSync: () => src,
    lstatSync: (p) => { if (links.includes(p)) return {}; const e = new Error(`ENOENT: ${p}`); e.code = 'ENOENT'; throw e; },
  });
  const entry = (redirected) => [{
    pattern: 'claude', because: 'clode writes only the suite home\'s ~/.local/bin/claude',
    provenBy: (fsm) => localBinClaudeProven(fsm, { files: ['/repo/libexec/clode-launcher.cjs'], writeFns: CLAUDE_BIN.writeFns, link: LINK, redirected }),
  }];
  const homeSrc = "fs.symlinkSync(s, path.join(env.HOME || os.homedir(), '.local', 'bin', 'claude'));";
  const constSrc = "fs.symlinkSync(s, path.join('/Users/x', '.local', 'bin', 'claude'));";
  assert.deepStrictEqual(resolveAllowList(entry(true), { fsm: fsmOf(homeSrc, [LINK]) }).patterns, ['claude']);
  assert.deepStrictEqual(resolveAllowList(entry(true), { fsm: fsmOf(constSrc, [LINK]) }).patterns, []);
  assert.deepStrictEqual(resolveAllowList(entry(false), { fsm: fsmOf(homeSrc, [LINK]) }).patterns, [], 'a suite on the real home must not keep it');
  // CI: no operator install, so no updater to excuse. The exemption must drop, so the guard sees a test that
  // CREATES the real link through the real home (the review's finding: otherwise that leak goes unseen on CI).
  const ci = resolveAllowList(entry(true), { fsm: fsmOf(homeSrc, []) });
  assert.deepStrictEqual(ci.patterns, [], 'no real ~/.local/bin/claude: nothing to excuse, keep watching');
  assert.match(ci.findings.join('\n'), /not reachable/);
});
