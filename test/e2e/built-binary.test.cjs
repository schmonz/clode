'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { builtQuaude, builtNaude, naudeBeside, naudeNotHere, oncePerRun, firstRun, buildQuaude, buildProduct, exeName } = require('../lib/built-binary.cjs');
const { pinnedNode, PINNED_NODE_ABSENT } = require('../lib/pinned-node-store.cjs');
const { stripComments } = require('../lib/strip-comments.cjs');
const { defineGuard, guardTests } = require('../guard.cjs');

test('builtQuaude returns a real executable, or a reason it could not', () => {
  const r = builtQuaude();
  if (r.skip) {
    assert.ok(r.skip.length > 20, 'a skip that cannot say what it wanted hides a failure');
    return;
  }
  assert.ok(fs.existsSync(r.path), `builtQuaude said ${r.path} but nothing is there`);
  // Windows reports no execute bits (node stats every file 0o666 there): there, executable is the .exe name
  if (process.platform === 'win32') assert.match(r.path, /\.exe$/i, 'the built product must be an .exe');
  else assert.ok(fs.statSync(r.path).mode & 0o111, 'the built product must be executable');
});

test('a prebuilt binary is honoured instead of building', () => {
  const prev = process.env.CLODE_QUAUDE;
  process.env.CLODE_QUAUDE = process.execPath;   // any real executable stands in
  try {
    assert.strictEqual(builtQuaude().path, process.execPath,
      'CLODE_QUAUDE must win — CI and slow boxes supply a binary rather than pay 14s');
  } finally {
    if (prev === undefined) delete process.env.CLODE_QUAUDE; else process.env.CLODE_QUAUDE = prev;
  }
});

// A FAILED BUILD IS A FAILURE, NEVER A SKIP (built-binary.cjs's header). The build is a stand-in: `run` is spawnSync's
// place, so these hold on every platform, with or without an engine.
const HERE = { provider: '/a/provider', engine: '/an/engine' };
const FAILURES = {
  'a non-zero exit': [() => ({ status: 1, stdout: '', stderr: 'SMOKE FAILED: spawn quaude ENOENT' }), /failed \(status 1\)[^]*SMOKE FAILED/],
  'a timeout': [() => ({ status: null, signal: 'SIGTERM', stdout: 'half', stderr: '' }), /killed by SIGTERM[^]*half/],
  'a build that could not run': [() => ({ status: null, error: new Error('spawn EACCES') }), /spawn EACCES/],
  'exit 0 with no file': [() => ({ status: 0, stdout: '', stderr: '' }), /exited 0 and wrote no/],
};
test('with an engine and a provider, a build that fails THROWS, with the build\'s own output', () => {
  for (const [what, [run, said]] of Object.entries(FAILURES)) {
    assert.throws(() => buildProduct({ dir: os.tmpdir(), ...HERE, run }), said, what);
    assert.throws(() => buildQuaude({ ...HERE, run }), said, `${what}, through the memoized build`);
  }
});

test('without an engine or a provider it is a skip that says so, and nothing is built', () => {
  const run = () => { throw new Error('built'); };
  assert.match(buildQuaude({ ...HERE, engine: null, run }).skip, /no tjs engine/);
  assert.ok('skip' in buildQuaude({ ...HERE, provider: null, run }));
});

// THE NODE A NAUDE EMBEDS IS A PRECONDITION (pinned-node-store.cjs): a suite declared offline fetches nothing, and a fetch
// that failed is not a product failure.
test('pinnedNode: the first store that holds it; offline and absent is a skip naming the command, and nothing is fetched', () => {
  const { nodeBinPath } = require('../../libexec/clode-node.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pinned-node-'));
  try {
    const put = (store) => { const p = nodeBinPath({ CLODE_NODES: store }); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, 'x'); };
    const never = () => { throw new Error('fetched'); };
    const [state, mine, named] = ['state', 'mine', 'named'].map((d) => path.join(root, d));
    const env = { CLODE_STATE_ROOT: state, CLODE_TEST_NODES: mine, CLODE_OFFLINE: '1' };
    const none = pinnedNode(env, never);
    assert.match(none.skip, PINNED_NODE_ABSENT);
    assert.match(none.skip, /CLODE_OFFLINE=1; fetch it with `clode fetch node`/);
    const failed = pinnedNode({ ...env, CLODE_OFFLINE: '' }, () => ({ status: 1, stderr: 'getaddrinfo ENOTFOUND nodejs.org' }));
    assert.match(failed.skip, PINNED_NODE_ABSENT);
    assert.match(failed.skip, /fetching it failed: getaddrinfo ENOTFOUND/);
    let into = null;
    const got = pinnedNode({ ...env, CLODE_OFFLINE: '' }, (cmd, argv, o) => { into = o.env.CLODE_NODES; put(into); return { status: 0 }; });
    assert.deepStrictEqual(got, { nodes: into });
    assert.ok(into.startsWith(state), 'never into the operator\'s store');
    put(mine);
    assert.deepStrictEqual(pinnedNode(env, never), { nodes: mine });
    put(named);
    assert.deepStrictEqual(pinnedNode({ ...env, CLODE_NODES: named }, never), { nodes: named });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
test('a naude without its Node is that skip, before anything is built; a quaude does not ask', () => {
  const run = () => { throw new Error('built'); };
  assert.deepStrictEqual(buildQuaude({ ...HERE, naude: true, run, node: () => ({ skip: 'no Node here' }) }), { skip: 'no Node here' });
  assert.throws(() => buildQuaude({ ...HERE, run, node: () => ({ skip: 'no Node here' }) }), /built/);
  let env = null;
  try { buildProduct({ dir: os.tmpdir(), ...HERE, naude: true, nodes: '/a/store', run: (c, a, o) => { env = o.env; return { status: 1 }; } }); } catch { /* the stand-in builds nothing */ }
  assert.strictEqual(env.CLODE_NODES, '/a/store', 'the build is told where it is');
});

// ONE NAUDE PER SUITE RUN (fidelity-matrix Task 8d), shared between the processes test/run.mjs runs the files in.
test('oncePerRun: the first process builds, every other one gets that answer, a failure included; a dead maker says so', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'once-per-run-'));
  try {
    let made = 0;
    const mk = () => { made += 1; const p = path.join(root, 'product'); fs.writeFileSync(p, 'x'); return { path: p }; };
    const a = oncePerRun(path.join(root, 'ok'), mk), b = oncePerRun(path.join(root, 'ok'), mk);
    assert.deepStrictEqual([made, a, fs.readFileSync(a.path, 'utf8')], [1, b, 'x']);
    assert.notStrictEqual(a.path, path.join(root, 'product'), 'the maker removes its own copy at exit: the shared one is another');
    assert.deepStrictEqual(oncePerRun(path.join(root, 'skip'), () => ({ skip: 'why' })), { skip: 'why' });
    let tried = 0;
    const fail = () => { tried += 1; throw new Error('the build said no'); };
    for (let i = 0; i < 2; i++) assert.throws(() => oncePerRun(path.join(root, 'bad'), fail), /the build said no/);
    assert.strictEqual(tried, 1, 'a failed build fails everyone, and is not tried again');
    fs.mkdirSync(path.join(root, 'dead'));
    const gone = require('node:child_process').spawnSync(process.execPath, ['-e', '']).pid;
    fs.writeFileSync(path.join(root, 'dead', 'maker'), String(gone));
    assert.throws(() => oncePerRun(path.join(root, 'dead'), mk), /died before it finished/);
    fs.mkdirSync(path.join(root, 'slow'));
    assert.throws(() => oncePerRun(path.join(root, 'slow'), mk, { limitMs: 1 }), /was not built within 1 ms/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// The shared binary is run once by its maker, before anyone else may have it: macOS checks a file it has not run before, and
// a naude's start is slow (built-binary.cjs firstRun), so no test's own time pays for either.
test('oncePerRun: `ready` runs on the shared copy before it is published, and what it learned goes to everyone', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'once-ready-'));
  try {
    const dir = path.join(root, 'shared'), made = path.join(root, 'product');
    const seen = [];
    const ready = (p) => { seen.push([p, fs.existsSync(path.join(dir, 'answer.json'))]); return { version: 'v1' }; };
    const ask = () => oncePerRun(dir, () => { fs.writeFileSync(made, 'x'); return { path: made }; }, { ready });
    const a = ask();
    assert.deepStrictEqual(ask(), a);
    assert.strictEqual(a.version, 'v1');
    assert.deepStrictEqual(seen, [[a.path, false]], 'once, on the shared copy, with nothing published yet');
    assert.deepStrictEqual(oncePerRun(path.join(root, 'skip'), () => ({ skip: 'why' }), { ready }), { skip: 'why' });
    assert.strictEqual(seen.length, 1, 'a skip has nothing to run');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
test('firstRun: the version a binary answers, or nothing (and a word on stderr) when it does not answer', () => {
  assert.deepStrictEqual(firstRun(process.execPath), { version: process.version });
  const said = [];
  assert.deepStrictEqual(firstRun('/no/such/naude', (m) => said.push(m)), {});
  assert.match(said.join(), /\/no\/such\/naude could not be started/);
});

// The run's one naude, failing its first start with words and exit 3 (Task 8g review): those words were published as its
// version, and every naude test of the run would have failed on them.
test('oncePerRun with firstRun: a first start that fails publishes no version, and says why', { skip: process.platform === 'win32' && 'a #!/bin/sh stand-in' }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'first-run-fails-'));
  const err = console.error, said = [];
  console.error = (m) => said.push(m);
  try {
    const made = path.join(root, 'naude');
    fs.writeFileSync(made, `#!/bin/sh\nif [ ! -f '${root}/asked' ]; then : >'${root}/asked'; echo "cannot open the bundle" >&2; exit 3; fi\necho '9.8.7 (Claude Code)'\n`, { mode: 0o755 });
    const ask = () => oncePerRun(path.join(root, 'shared'), () => ({ path: made }), { ready: firstRun });
    const a = ask();
    assert.deepStrictEqual([a, ask()], [{ path: a.path }, { path: a.path }], 'no version in the answer anyone gets');
    assert.match(said.join(), /exited 3, having said "cannot open the bundle"/);
    assert.deepStrictEqual(firstRun(a.path), { version: '9.8.7 (Claude Code)' }, 'the next to ask gets its version');
  } finally { console.error = err; fs.rmSync(root, { recursive: true, force: true }); }
});

test('naudeBeside: no naude without a native that runs, and one of another version THROWS', () => {
  const prev = process.env.CLODE_NAUDE;
  process.env.CLODE_NAUDE = process.execPath;   // it runs, and is not Claude Code's version
  try {
    if (naudeNotHere()) { assert.deepStrictEqual(naudeBeside('/any/native'), { skip: naudeNotHere() }); return; }
    assert.deepStrictEqual(naudeBeside(null, 'no native here'), { skip: 'no native here' });
    assert.throws(() => naudeBeside('/no/such/native'), /\/no\/such\/native could not be started/);
    if (process.platform !== 'win32') {
      const native = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'another-version-')), 'native');
      fs.writeFileSync(native, "#!/bin/sh\necho '9.8.7 (Claude Code)'\n", { mode: 0o755 });
      try { assert.throws(() => naudeBeside(native), /the naude .* says "v\d.*, and native .* "9\.8\.7 \(Claude Code\)"/); } finally { fs.rmSync(path.dirname(native), { recursive: true }); }
    }
    process.env.CLODE_NAUDE = '/no/such/naude';
    assert.deepStrictEqual(naudeBeside('/any/native'), { skip: 'CLODE_NAUDE=/no/such/naude does not exist' });
  } finally { if (prev === undefined) delete process.env.CLODE_NAUDE; else process.env.CLODE_NAUDE = prev; }
});

test('naudeNotHere is the matrix\'s own answer for this platform', () => {
  const { naudeOn, pinnedEngine } = require('../fidelity/matrix/applicability.cjs');
  const { hostPlatform } = require('../fidelity/matrix/report-cell.cjs');
  assert.strictEqual(!!naudeNotHere(), naudeOn(hostPlatform(), pinnedEngine(process.env)).runs === false || /musl/.test(naudeNotHere() || ''));
  if (naudeNotHere()) assert.strictEqual(typeof builtNaude().skip, 'string', 'and nothing is built there');
});

test('buildProduct names the file as this host spawns it, and exeName adds .exe on Windows only, once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'build-product-'));
  try {
    for (const naude of [false, true]) {
      let asked = null;
      const run = (cmd, args) => { asked = args[args.indexOf('--out') + 1]; fs.writeFileSync(asked, 'x'); return { status: 0 }; };
      assert.strictEqual(buildProduct({ dir, ...HERE, naude, run }), asked);
      assert.strictEqual(asked, path.join(dir, exeName(naude ? 'naude' : 'quaude')));
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  assert.deepStrictEqual([exeName('quaude', 'win32'), exeName('q.EXE', 'win32'), exeName('quaude', 'linux')], ['quaude.exe', 'q.EXE', 'quaude']);
});

// THE CLASS, held over every test source: a build is buildProduct's to run, or its file is listed here with why it is not,
// and no test turns a failed build into a skip.
const BUILDS_ITSELF = {
  'test/lib/built-binary.cjs': 'buildProduct itself',
  'test/build/quaude-build.test.cjs': 'judges the build: asserts its status and output; names the file with exeName',
  'test/build/quaude-naude-updateguard.test.cjs': 'asserts both builds\' status; names the files with exeName',
  'test/e2e/clode-native.test.cjs': 'judges `clode bootstrap` and the builds the native clode runs; names the files with exeName',
  'test/build/quaude-cross-blobulate.test.cjs': 'judges a cross bootstrap, named .exe, which nothing spawns',
  'test/runtimes/node/naude-cross-build.test.cjs': 'judges a macos-amd64 cross-build, whatever the host',
  'test/build/clode-build.test.cjs': 'builds that must be refused',
  'test/build/stage-in-child.test.cjs': 'builds that must fail at extraction',
  'test/shim/node-shim-vfs.test.cjs': 'an argv a harness echoes; nothing is built',
};
const RUNS_A_BUILD = /['"](?:build|bootstrap)['"][^;\n]{0,60}['"]--out['"]/;
const SKIPS_A_FAILED_BUILD = /\bskip\b[^\n;]*\bbuild (?:failed|could not|was killed)/i;
function scanBuilds({ sources, allowed }) {
  const findings = [], ran = new Set();
  for (const { file, text } of sources) {
    if (RUNS_A_BUILD.test(text)) {
      ran.add(file);
      if (!allowed[file]) findings.push(`${file}: runs \`clode build --out\` itself: use built-binary.cjs buildProduct, which names the file as this host spawns it and throws when the build fails`);
    }
    if (SKIPS_A_FAILED_BUILD.test(text)) findings.push(`${file}: a failed build is a skip here: with an engine and a provider it must fail the test`);
  }
  for (const f of Object.keys(allowed)) if (!ran.has(f)) findings.push(`${f}: listed in BUILDS_ITSELF and runs no build: remove it`);
  return { findings, examined: sources.length };
}
function testSources() {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.[cm]?js$/.test(e.name) && p !== __filename) {
        out.push({ file: path.relative(path.join(__dirname, '../..'), p).split(path.sep).join('/'), text: stripComments(fs.readFileSync(p, 'utf8')) });
      }
    }
  };
  walk(path.join(__dirname, '..'));
  return out;
}
guardTests(defineGuard({
  name: 'failed-builds-fail',
  floor: 200,
  read: () => ({ sources: testSources(), allowed: BUILDS_ITSELF }),
  scan: scanBuilds,
  // the six files' own lines, as they stood until 2026-12-25
  control: () => ({ allowed: {}, sources: [{ file: 'test/x.test.cjs',
    text: "const build = spawnSync(process.execPath, [ENTRY, 'build', '--out', quaude], {});\n"
      + 'if (build.status !== 0) { SKIP = `clode build failed:\\n${build.stdout}`; return; }' }] }),
}));
test('the control is two findings: the build it runs itself, and the skip', () => {
  const r = scanBuilds({ allowed: {}, sources: [{ file: 'a', text: "[ENTRY, 'build', '--out', q]" }, { file: 'b', text: 'SKIP = `clode build failed`' }] });
  assert.deepStrictEqual(r.findings.map((f) => f.slice(0, 7)), ['a: runs', 'b: a fa']);
});
