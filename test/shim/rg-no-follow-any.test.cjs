'use strict';
// RG-NO-FOLLOW-ANY and RG-NO-IGNORE-EXCLUDE (the 2.1.337 pin): quaude's rg answers both as native's rg does.
// 2.1.337's Glob builder appends `--no-follow-any` whenever the rg resolution is "embedded" and the target is `.`
// (k_i), which quaude's resolution is, so without it every Glob of the working directory was refused; for a cloud
// session's folder it appends `--no-ignore-exclude` too (A_i). `--no-follow-any` is upstream's own rg flag, not
// ripgrep's. Every row below is native's answer, VERBATIM, measured 2026-12-06 against the pinned 2.1.337
// darwin-arm64 provider's embedded rg over the tree built here; the last test re-measures them against native
// wherever the oracle resolves, so a row that stops being native's fails there. What they pin
// (libexec/rg-native.cjs and rg-walk.cjs state each rule):
//   RG-NO-FOLLOW-ANY      the walk is --no-follow's (a link it finds is neither followed nor searched), but an ignore
//                         file reached through a symlink is passed over without a message: its rules do not apply;
//                         any path but the one `.` is a usage error, and so are --follow and a sort by path.
//   RG-NO-IGNORE-EXCLUDE  .git/info/exclude is not read; --ignore-exclude undoes it.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const rgn = require('../../libexec/rg-native.cjs');
const { rgOracle, rgOracleSkip } = require('../lib/provider-resolve.cjs');
const { asRecorded } = require('../lib/rg-recorded-spelling.cjs');

// [rule, argv, rc, stdout, stderr when rc 2]
const NATIVE = [
  ['RG-NO-FOLLOW-ANY', ['--files', '--no-follow-any'], 0, 'b.txt\nreal.ignore\nreal/a.txt\nrepo/kept.txt\n'],
  ['RG-NO-FOLLOW-ANY', ['--files', '--no-follow-any', '.'], 0, './b.txt\n./real.ignore\n./real/a.txt\n./repo/kept.txt\n'],
  ['RG-NO-FOLLOW-ANY', ['--files', '--no-follow-any', '--sort=modified', '.'], 0, './b.txt\n./real.ignore\n./real/a.txt\n./repo/kept.txt\n'],
  ['RG-NO-FOLLOW-ANY', ['--files', '--no-follow-any', '--follow', '--no-follow', '.'], 0, './b.txt\n./real.ignore\n./real/a.txt\n./repo/kept.txt\n'],
  ['RG-NO-FOLLOW-ANY', ['hit', '--no-follow-any', '.'], 0, './real/a.txt:hit\n'],
  ['RG-NO-FOLLOW-ANY', ['--files', '--no-follow-any', 'real'], 2, '', 'rg: --no-follow-any searches the current directory alone: give . as the one path to search\n'],
  ['RG-NO-FOLLOW-ANY', ['hit', '--no-follow-any', 'linkfile'], 2, '', 'rg: --no-follow-any searches the current directory alone: give . as the one path to search\n'],
  ['RG-NO-FOLLOW-ANY', ['--files', '--no-follow-any', '-L', '.'], 2, '', 'rg: --no-follow-any cannot be used with --follow, --pre, --search-zip, --hyperlink-format or a sort by path\n'],
  ['RG-NO-FOLLOW-ANY', ['--files', '--no-follow-any', '--sort', 'path', '.'], 2, '', 'rg: --no-follow-any cannot be used with --follow, --pre, --search-zip, --hyperlink-format or a sort by path\n'],
  // without the flag, the symlinked .ignore's rule hides real/a.txt
  ['RG-NO-FOLLOW-ANY', ['--files', '.'], 0, './b.txt\n./real.ignore\n./repo/kept.txt\n'],
  ['RG-NO-IGNORE-EXCLUDE', ['--files', '--no-ignore-exclude', 'repo'], 0, 'repo/excluded.txt\nrepo/kept.txt\n'],
  ['RG-NO-IGNORE-EXCLUDE', ['--files', '--no-ignore-exclude', '--ignore-exclude', 'repo'], 0, 'repo/kept.txt\n'],
  ['RG-NO-IGNORE-EXCLUDE', ['--files', 'repo'], 0, 'repo/kept.txt\n'],
];

// real/a.txt; links to it (a dir, a file, one out of the tree); a `.ignore` that is a LINK to a file naming
// real/a.txt; a git repo whose .git/info/exclude names excluded.txt.
function withTree(fn) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rg-nfa-')));
  const root = path.join(base, 't');
  try {
    for (const d of ['t/real', 'outside', 't/repo/.git/info']) fs.mkdirSync(path.join(base, d), { recursive: true });
    fs.writeFileSync(path.join(root, 'real/a.txt'), 'hit\n');
    fs.writeFileSync(path.join(base, 'outside/o.txt'), 'hit\n');
    fs.writeFileSync(path.join(root, 'b.txt'), 'x\n');
    fs.writeFileSync(path.join(root, 'real.ignore'), 'real/a.txt\n');
    fs.writeFileSync(path.join(root, 'repo/kept.txt'), 'k\n');
    fs.writeFileSync(path.join(root, 'repo/excluded.txt'), 'e\n');
    fs.writeFileSync(path.join(root, 'repo/.git/HEAD'), 'ref: refs/heads/main\n');
    fs.writeFileSync(path.join(root, 'repo/.git/info/exclude'), 'excluded.txt\n');
    fs.symlinkSync('real', path.join(root, 'linkdir'));
    fs.symlinkSync('real/a.txt', path.join(root, 'linkfile'));
    fs.symlinkSync('../outside', path.join(root, 'outlink'));
    fs.symlinkSync('real.ignore', path.join(root, '.ignore'));
    return fn(root);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
}
const l1 = (b) => Buffer.from(b || '').toString('latin1');
// rg's order across a walk is its threads': lines compare as a set (--sort=modified's order is RG-SORT-MODIFIED's).
const sorted = (s) => s.split('\n').sort().join('\n');
// On Windows native refuses every --no-follow-any row above that names no absolute path (measured on Windows CI for
// b17dada1, 2.1.337's win32 rg: these 7, the two conflict rows still answered as above); rg-native.cjs noFollowAnyUsage.
const WIN32_NFA = 'rg: --no-follow-any searches one absolute path on Windows: give it in full from its drive letter, '
  + 'without .. and without a colon in a name\n';
const WIN32_REFUSED = new Set(['--files --no-follow-any', '--files --no-follow-any .', '--files --no-follow-any --sort=modified .',
  '--files --no-follow-any --follow --no-follow .', 'hit --no-follow-any .', '--files --no-follow-any real', 'hit --no-follow-any linkfile']);
const onPlatform = (row, platform = process.platform) =>
  (platform === 'win32' && WIN32_REFUSED.has(row[1].join(' ')) ? [row[0], row[1], 2, '', WIN32_NFA] : row);
function check(row0, got, how) {
  const row = onPlatform(row0);
  const [rule, argv, rc, out, err] = row;
  const what = `${rule} (${how}): rg ${argv.join(' ')} => ${JSON.stringify(got).slice(0, 600)}`;
  assert.strictEqual(got.status, rc, what);
  assert.strictEqual(sorted(asRecorded(got.stdout, out)), sorted(out), what);
  if (err !== undefined) assert.strictEqual(asRecorded(got.stderr, err), err, what);
  assert.strictEqual(rgn.parseRgRefusal(got.stderr), null, `${what}: native answers this, so ours must not refuse it`);
}

test('RG-NO-FOLLOW-ANY and RG-NO-IGNORE-EXCLUDE: quaude\'s rg prints what native prints', () => withTree((root) => {
  for (const row of NATIVE) {
    const r = rgn.runRg(row[1], { cwd: root, matchFiles: rgn.matchFilesAlone, implicit: 'cwd' });
    check(row, { status: r.status, stdout: l1(r.stdout), stderr: l1(r.stderr) }, 'quaude');
  }
}));

const NATIVE_BIN = rgOracle(process.env);
test('RG-NO-FOLLOW-ANY and RG-NO-IGNORE-EXCLUDE: every row is still native\'s answer (native)', { skip: !NATIVE_BIN ? rgOracleSkip(process.env) : false }, () => withTree((root) => {
    // every row, then one failure naming each that differs with native's whole answer: a platform whose native answers
    // differently (Windows CI 49043372161, the first native rg rows ever run there) is measured whole in one run
  const misses = [];
  for (const row of NATIVE) {
    const r = cp.spawnSync(NATIVE_BIN, ['--no-config', ...row[1]], { cwd: root, argv0: 'rg', input: '', env: { HOME: root }, maxBuffer: 1 << 24 });
    try { check(row, { status: r.status, stdout: l1(r.stdout), stderr: l1(r.stderr) }, 'native'); } catch (e) { misses.push(e.message.split('\n')[0]); }
  }
  assert.deepStrictEqual(misses, [], `native on ${process.platform} answers ${misses.length} of ${NATIVE.length} rows differently:\n${misses.join('\n')}`);
}));

test('RG-NO-FOLLOW-ANY on Windows: one absolute path from a drive letter, no .., no colon in a name; conflicts first', () => {
  const s = (o) => ({ noFollowAny: true, follow: false, sort: null, mode: 'list', patterns: [], ...o });
  const usage = (pos, o, platform = 'win32') => (rgn.noFollowAnyUsage(s(o), pos, platform) || {}).usage || null;
  for (const ok of [['D:\\a\\t'], ['c:/x/y'], ['D:\\']]) assert.strictEqual(usage(ok), null, ok[0]);
  for (const no of [[], ['.'], ['real'], ['D:\\a\\..\\t'], ['D:\\a\\b:c'], ['\\\\server\\share'], ['D:\\a', 'D:\\b']]) {
    assert.strictEqual(usage(no), WIN32_NFA, JSON.stringify(no));
  }
  assert.match(usage(['.'], { follow: true }), /cannot be used with --follow/);
  assert.strictEqual(usage(['.'], {}, 'linux'), null);
  assert.match(usage(['real'], {}, 'linux'), /current directory alone/);
});
