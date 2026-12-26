'use strict';
// The instrument that every phase-3 differential stands on. It runs a JS program INSIDE
// native Claude's own Bun (BUN_OPTIONS=--preload). Its failure mode is the dangerous one:
// a preload that silently did not run looks exactly like "native had nothing to say". So
// these tests prove it REFUSES in each of those cases, and that it can tell a planted
// wrong answer from a right one when native is present.
const test = require('node:test');
const assert = require('node:assert');
const { resolveNativeClaude, resolveNativeOracle, nativeVersion, runsHere, runInNative, preloadOption } =
  require('../scripts/lib/native-oracle.cjs');

test('refuses a binary that does not exist', () => {
  assert.throws(() => runInNative('/no/such/claude', 'return 1;'),
    (e) => e.name === 'NativeOracleRefusal' && /does not exist/.test(e.message));
});

test('refuses when the preload silently did not run (a binary that ignores BUN_OPTIONS)', () => {
  // node honours no BUN_OPTIONS, exits 0 from --version, and writes nothing: exactly the
  // shape of a future native build that dropped the preload hook.
  assert.throws(() => runInNative(process.execPath, 'return 1;'),
    (e) => e.name === 'NativeOracleRefusal' && /preload did not run/.test(e.message));
});

// R1 (controller ruling, phase-3 task 1): resolveNativeOracle() and resolveNativeClaude()
// read DIFFERENT env vars on purpose — the oracle answers "what does native say" (any
// build with the feature under test), the claude resolver answers "what is the SAME-VERSION
// reference" (the frame gate's job). Prove they actually differ, not just that both exist.
test('resolveNativeOracle and resolveNativeClaude read different env vars', () => {
  const oraclePath = process.execPath; // guaranteed to exist; never a real `claude`
  const claudePath = __filename; // a second, different, guaranteed-to-exist path
  const env = { CLODE_NATIVE_ORACLE: oraclePath, CLODE_NATIVE_CLAUDE: claudePath };
  assert.strictEqual(resolveNativeOracle(env), oraclePath,
    'CLODE_NATIVE_ORACLE must win for the oracle resolver');
  assert.strictEqual(resolveNativeClaude(env), claudePath,
    'resolveNativeClaude must never consult CLODE_NATIVE_ORACLE');

  const missingOracleEnv = { CLODE_NATIVE_ORACLE: '/no/such/oracle', CLODE_NATIVE_CLAUDE: claudePath };
  assert.strictEqual(resolveNativeOracle(missingOracleEnv), null,
    'a CLODE_NATIVE_ORACLE naming a missing path must return null, not fall back to resolveNativeClaude');
});

// NEVER PATH (fidelity-matrix Task 7b): unset, both resolvers answer the pinned provider the suite was handed, and only
// one that runs here; a `claude` first on PATH is never consulted. Twelve suite tests failed against an operator's
// ~/.local/bin/claude that ignored the preload, but only when the suite was started with the pinned provider exported.
test('unset, the resolvers answer the pinned provider that RUNS, never a claude on PATH', () => {
  // A synthetic box, injected: `claude` sits first on PATH and "runs"; the pinned provider is a minimised carve that
  // does not run; the recorded full native does.
  const onPath = '/box/bin/claude', carve = '/box/minimised', full = '/box/full';
  const present = new Set([onPath, carve, full]);
  const exists = (b) => present.has(b);
  const runs = (b) => b === full || b === onPath;
  const base = { PATH: '/box/bin' };
  const o = { runs, exists };
  assert.strictEqual(resolveNativeClaude(base, o), null, 'no pinned provider: null, not the claude on PATH');
  assert.strictEqual(resolveNativeOracle(base, o), null);
  const env = { ...base, CLODE_PROVIDER_BIN: carve, CLODE_PROVIDER_RECORDED_PATH: full };
  assert.strictEqual(resolveNativeClaude(env, o), full, 'a provider that does not run gives way to the recorded native');
  assert.strictEqual(resolveNativeOracle(env, o), full);
  assert.strictEqual(resolveNativeClaude({ ...base, CLODE_PROVIDER_BIN: full }, o), full);
  assert.strictEqual(resolveNativeClaude({ ...base, CLODE_PROVIDER_BIN: carve }, o), null, 'none runs: null');
  assert.strictEqual(resolveNativeClaude({ ...base, CLODE_PROVIDER_BIN: '/box/absent' }, { runs: () => true, exists }), null);
});

// nativeVersion runs `--version` under a HOME of its own and REMOVES it (it leaked one temp dir per call, and the
// resolver asks it at every load of every file that resolves a native: Task 7b review), once per binary.
test('nativeVersion leaves no temp HOME behind, and asks a binary once', () => {
  const fs = require('node:fs');
  const made = [];
  const real = fs.mkdtempSync;
  fs.mkdtempSync = (...a) => { const d = real.apply(fs, a); made.push(d); return d; };
  let v;
  try {
    v = nativeVersion(process.execPath);
    assert.strictEqual(nativeVersion(process.execPath), v);
  } finally { fs.mkdtempSync = real; }
  assert.match(v, /^v\d+\.\d+\.\d+/, 'node answers --version');
  assert.ok(made.length <= 1, `asked ${made.length} times`);
  assert.deepStrictEqual(made.filter((d) => fs.existsSync(d)), [], 'the temp HOME is removed');
});

// ONE BAD ANSWER MUST NOT OUTLIVE ITS ASK. CI 51905880864: tools-local's first `naude --version` ran into the 60 s limit,
// its "" was kept for that binary, and the file's twelve other naude tests failed on it in under 1 ms each, all of them
// saying only that naude says "". Each stand-in here fails the first time it is asked and answers the second time; its
// own size and mtime, which the memo is keyed on, do not change.
const FAILS_ONCE = {
  'prints nothing': ['exit 0', /printed nothing for --version \(exit 0\)/],
  'is killed': ['kill -9 $$', /was killed by SIGKILL/],
  'fails with words': ['echo "cannot open the bundle" >&2; exit 3', /--version exited 3, having said "cannot open the bundle"/],
  'says something else': ['echo "starting up"; exit 0', /answered --version with "starting up", which is not a version/],
  'runs into the limit': ['exec sleep 30', /did not answer --version within 1500 ms \(stopped after \d+ ms; load average [\d.]+, [\d.]+ of [\d.]+ GB of memory free\)/],
};
const UNIX_ONLY = { skip: process.platform === 'win32' && 'the stand-ins are #!/bin/sh scripts' };
function standIns(fn) {
  const fs = require('node:fs'), path = require('node:path');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'fails-once-'));
  const standIn = (name, body) => {
    const bin = path.join(root, name);
    fs.writeFileSync(bin, `#!/bin/sh\nif [ ! -f '${bin}.asked' ]; then : >'${bin}.asked'; ${body}; fi\necho '9.8.7 (Claude Code)'\n`, { mode: 0o755 });
    return bin;
  };
  try { fn(standIn, root); } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
test('a --version that failed says how, and is asked again: no failure is kept', UNIX_ONLY, () => standIns((standIn) => {
  for (const [what, [body, said]] of Object.entries(FAILS_ONCE)) {
    const bin = standIn(what.replace(/ /g, '-'), body);
    assert.throws(() => nativeVersion(bin, { timeoutMs: 1500 }), said, what);
    assert.strictEqual(nativeVersion(bin), '9.8.7 (Claude Code)', `${what}: the failure was kept`);
  }
  assert.throws(() => nativeVersion('/no/such/native'), /\/no\/such\/native could not be started: .*ENOENT/);
}));
// "This candidate does not run here" turns every native test in the file into a skip, so it is said only of a file this
// host cannot run: another OS's or processor's, another libc's, or one that is no program (a minimised carve).
test('a candidate that started and failed is an error, asked again the next time, never "does not run here"', UNIX_ONLY, () => standIns((standIn) => {
  const o = { runs: (b) => runsHere(b, { timeoutMs: 1500 }) };
  for (const [what, [body, said]] of Object.entries(FAILS_ONCE)) {
    const bin = standIn(what.replace(/ /g, '-'), body);
    assert.throws(() => resolveNativeClaude({ CLODE_PROVIDER_BIN: bin }, o), said, what);
    assert.strictEqual(resolveNativeClaude({ CLODE_PROVIDER_BIN: bin }, o), bin, what);
  }
}));
test('a file this host cannot run "does not run here": a skip, not an error', UNIX_ONLY, () => standIns((standIn, root) => {
  const fs = require('node:fs'), path = require('node:path');
  const put = (name, bytes, mode) => { const f = path.join(root, name); fs.writeFileSync(f, bytes, { mode }); return f; };
  const cannot = {
    'a minimised carve, not executable (EACCES)': put('carve', 'x', 0o644),
    // a header of another system's kind: ENOEXEC here
    'another system\'s binary': put('foreign', process.platform === 'darwin' ? Buffer.concat([Buffer.from('7f454c46020101', 'hex'), Buffer.alloc(200)])
      : Buffer.concat([Buffer.from('cffaedfe', 'hex'), Buffer.alloc(200)]), 0o755),
    // a glibc binary on musl: the file is there and its loader is not, which is ENOENT, as for a missing `#!`
    'a loader this system has not got': put('no-loader', '#!/no/such/loader\n', 0o755),
    // the loaders' own words, each then dying as that system's does
    'a Mach-O too new for this macOS (Mavericks)': standIn('dyld', 'echo "dyld: unknown required load command 0x80000034" >&2; kill -TRAP $$'),
    'the same, macOS 12 on': standIn('dyld12', 'echo "dyld[812]: Symbol not found: _x" >&2; kill -ABRT $$'),
    'a glibc too old': standIn('glibc', 'echo "$0: /lib/libc.so.6: version \\`GLIBC_2.38\' not found (required by $0)" >&2; exit 1'),
    'a musl binary short of a library': standIn('musl', 'echo "Error loading shared library libstdc++.so.6: No such file or directory (needed by $0)" >&2; exit 127'),
  };
  for (const [what, bin] of Object.entries(cannot)) {
    assert.strictEqual(runsHere(bin), false, what);
    if (!/^(a Mach|the same|a glibc|a musl)/.test(what)) assert.strictEqual(resolveNativeClaude({ CLODE_PROVIDER_BIN: bin }), null, what);
  }
  const short = standIn('short', 'echo "$0: error while loading shared libraries: libc.so.6: failed to map segment from shared object: Cannot allocate memory" >&2; exit 127');
  assert.throws(() => runsHere(short), /exited 127/, 'a host out of memory is not a wrong libc');
}));

// THE PRELOAD PATH, AS BUN READS IT. Bun splits BUN_OPTIONS itself (src/bun_core/util.rs append_options_env, read at tag
// bun-v1.4.3): a word that is not an option loses a backslash from each `\x`, ends at whitespace, and has its quotes taken
// off. A Windows path given bare lost every separator: `preload not found "D:a_tempclode-run-..."`, nine tests, CI 51849239267,
// the first run where the pinned native resolved on Windows. And `--preload "a b.js"` is ONE argument, quotes included.
// wordsOf is that reading, for the two shapes preloadOption can make.
function wordsOf(env) {
  const words = [];
  let word = null;
  for (let i = 0; i < env.length; i++) {
    const c = env[i];
    if (/\s/.test(c)) { if (word !== null) words.push(word); word = null; continue; }
    if (c === '\\') { word = (word || '') + (env[++i] || ''); continue; }
    assert.ok(!/['"]/.test(c), `an unescaped quote in ${env}`);
    word = (word || '') + c;
  }
  if (word !== null) words.push(word);
  return words;
}
const PRELOAD_PATHS = [
  'D:\\a\\_temp\\clode-run-5780-Xf3E6D\\native-oracle-OfmcVu\\prog.js',
  'C:\\Users\\Some One\\AppData\\Local\\Temp\\prog.js',
  '\\\\server\\share\\prog.js',
  '/tmp/native-oracle-x/prog.js',
  '/tmp/it\'s "quoted"\\ and spaced/prog.js',
];
test('the --preload option carries every path to Bun whole: backslashes, spaces, quotes', () => {
  assert.strictEqual(preloadOption(PRELOAD_PATHS[0]),
    '--preload D:\\\\a\\\\_temp\\\\clode-run-5780-Xf3E6D\\\\native-oracle-OfmcVu\\\\prog.js');
  assert.strictEqual(preloadOption(PRELOAD_PATHS[3]), '--preload /tmp/native-oracle-x/prog.js', 'a plain path is unchanged');
  for (const p of PRELOAD_PATHS) assert.deepStrictEqual(wordsOf(preloadOption(p)), ['--preload', p]);
  assert.deepStrictEqual(wordsOf(`--preload ${PRELOAD_PATHS[0]}`),
    ['--preload', 'D:a_tempclode-run-5780-Xf3E6Dnative-oracle-OfmcVuprog.js'], 'CONTROL: the bare path is read as CI reported it');
});

// One spelling: test/bun-shim-vm-context-global.test.cjs built its own, and on Windows that read as a provider that "does
// not run here", a skip.
test('nothing under test/ or scripts/ spells a --preload option by hand', () => {
  const path = require('node:path'), fs = require('node:fs');
  const { discoverFilesByExt, stripLineComments } = require('./source-scan.cjs');
  const repo = path.join(__dirname, '..');
  const own = [__filename, path.join(repo, 'scripts', 'lib', 'native-oracle.cjs')];
  const files = ['test', 'scripts'].flatMap((d) => discoverFilesByExt(path.join(repo, d), ['.cjs', '.mjs', '.js']))
    .map((f) => path.resolve(repo, f));
  assert.ok(files.length > 500 && own.every((f) => files.includes(f)), `the scan read ${files.length} files`);
  const byHand = files.filter((f) => !own.includes(f) && /--preload[ =]?(?:\$\{|['"`]\s*\+)/.test(stripLineComments(fs.readFileSync(f, 'utf8'))));
  assert.deepStrictEqual(byHand, [], 'use scripts/lib/native-oracle.cjs preloadOption');
});

const NATIVE = resolveNativeOracle();
// No native: the reason in NATIVE_ABSENT_SKIP's shape (test/provider-resolve.cjs), so gates-ran-in-ci reports a job that
// had one. Spelled here, not asked of provider-resolve.cjs, whose spawns would take this file out of forced-win32's pass.
const skipNoNative = NATIVE ? false : 'no native claude: the pinned provider does not run here as native, or none was '
  + 'handed to the suite (CLODE_NATIVE_ORACLE or CLODE_NATIVE_CLAUDE name one)';

test('runs a program inside native Bun and returns its value', { skip: skipNoNative }, () => {
  const v = runInNative(NATIVE, 'return { bun: typeof Bun.version, sum: input.a + input.b };', { input: { a: 2, b: 3 } });
  assert.deepStrictEqual(v, { bun: 'string', sum: 5 });
});

// The reading above, asked of Bun itself, in a directory of a given name.
function preloadsFrom(name) {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), name));
  const saved = {};
  for (const k of ['TMPDIR', 'TEMP', 'TMP']) { saved[k] = process.env[k]; process.env[k] = dir; }
  try {
    assert.strictEqual(os.tmpdir(), dir);
    return runInNative(NATIVE, 'return input + 1;', { input: 41 });
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
// (A Windows name can hold neither a double quote nor a backslash; its own temp dir has separators.)
test('native Bun preloads from a directory whose name has spaces and quotes', { skip: skipNoNative }, () => {
  assert.strictEqual(preloadsFrom(process.platform === 'win32' ? "it's a test-" : 'it\'s a "test"-'), 42);
});

// A BACKSLASH IN A NAME DEPENDS ON THE NATIVE, NOT ON THE PLATFORM. Up to 2.1.331 Bun turns it into a slash after reading
// BUN_OPTIONS, then finds no such file. CI 51876838248 failed only in linux-x64-pty because only that job hands this file
// the text oracle (2.1.330) and not the pin. Measured 2026-12-25 with the same escapes: 2.1.330 fails alike on linux-x64
// and darwin-arm64, 2.1.331 (Bun 1.4.6 86e031449) fails, 2.1.332 (Bun 1.4.6 358d8293c) to 2.1.337 preload (337 on both).
// The escape is not at fault: the module Bun looks for has every other character, and a slash exactly where the
// backslash was; an escape misread would have dropped it.
const lastToRewriteBackslash = [2, 1, 331];
function rewritesBackslash(version) {
  const v = version.match(/^(\d+)\.(\d+)\.(\d+)/).slice(1).map(Number);
  const i = v.findIndex((n, k) => n !== lastToRewriteBackslash[k]);
  return i < 0 || v[i] < lastToRewriteBackslash[i];
}
test('native Bun preloads from a directory whose name has a backslash, from 2.1.332; before, it reads a slash', {
  skip: skipNoNative || (process.platform === 'win32' && 'a Windows file name cannot hold a backslash'),
}, () => {
  if (rewritesBackslash(nativeVersion(NATIVE))) {
    assert.throws(() => preloadsFrom('it\'s a "t\\est"-'),
      (e) => e.name === 'NativeOracleRefusal' && /Cannot find module '[^\n]*\/it's a "t\/est"-[^\n]*\/prog\.js'/.test(e.message));
  } else assert.strictEqual(preloadsFrom('it\'s a "t\\est"-'), 42);
});

test('the native versions that rewrite a backslash end at 2.1.331', () => {
  assert.deepStrictEqual(['2.0.999', '2.1.330 (Claude Code)', '2.1.331', '2.1.332', '2.1.337', '2.2.0', '3.0.0'].map(rewritesBackslash),
    [true, true, true, false, false, false, false]);
});

test('refuses when the program itself throws', { skip: skipNoNative }, () => {
  assert.throws(() => runInNative(NATIVE, 'throw new Error("planted");'),
    (e) => e.name === 'NativeOracleRefusal' && /planted/.test(e.message));
});

test('a planted wrong answer is distinguishable from native\'s', { skip: skipNoNative }, () => {
  const native = runInNative(NATIVE, 'return Bun.stringWidth(input);', { input: '中' });
  assert.strictEqual(native, 2, 'native says CJK is 2 columns');
  assert.notStrictEqual(1, native, 'a width-1 implementation would be caught');
});

test('nativeVersion names the Claude version', { skip: skipNoNative }, () => {
  assert.match(nativeVersion(NATIVE), /^\d+\.\d+\.\d+/);
});
