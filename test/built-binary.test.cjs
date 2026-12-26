'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { builtQuaude, buildQuaude, buildProduct, exeName } = require('./built-binary.cjs');
const { stripComments } = require('./strip-comments.cjs');
const { defineGuard, guardTests } = require('./guard.cjs');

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
  'test/built-binary.cjs': 'buildProduct itself',
  'test/quaude-build.test.cjs': 'judges the build: asserts its status and output; names the file with exeName',
  'test/quaude-naude-updateguard.test.cjs': 'asserts both builds\' status; names the files with exeName',
  'test/clode-native.test.cjs': 'judges `clode bootstrap` and the builds the native clode runs; names the files with exeName',
  'test/quaude-cross-blobulate.test.cjs': 'judges a cross bootstrap, named .exe, which nothing spawns',
  'test/naude-cross-build.test.cjs': 'judges a macos-amd64 cross-build, whatever the host',
  'test/clode-build.test.cjs': 'builds that must be refused',
  'test/stage-in-child.test.cjs': 'builds that must fail at extraction',
  'test/node-shim-vfs.test.cjs': 'an argv a harness echoes; nothing is built',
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
        out.push({ file: path.relative(path.join(__dirname, '..'), p).split(path.sep).join('/'), text: stripComments(fs.readFileSync(p, 'utf8')) });
      }
    }
  };
  walk(__dirname);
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
