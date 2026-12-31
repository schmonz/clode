'use strict';
// NO TEST RESOLVES `claude` FROM PATH (fidelity matrix Task 7b, controller ruling 2026-12-25).
//
// THE DEFECT. Twelve suite tests failed, and passed, by how the suite was STARTED: scripts/lib/native-oracle.cjs fell back
// to `command -v claude`, and graph-unserved-refs asked libexec/clode-resolve.cjs resolveClaudeBin, which ends at PATH.
// On a dev box PATH's claude is the operator's own install, at whatever version its updater last fetched (2.1.353, then
// 2.1.358 the morning this was measured): an ahead-of-time build that ignores BUN_OPTIONS' preload and has no JS graph,
// and never the pin. The same shape sat in three interactive differentials, stale-frames, both doctor parity tests,
// e2e-tui-tjs, oracle-models' provider and make-min-provider. A test gets a native or a provider from the PINNED
// resolvers: scripts/lib/native-oracle.cjs resolveNativeClaude/resolveNativeOracle, or test/lib/provider-resolve.cjs
// (providerBin, runnableNative, rgNative).
//
// WHAT IT SCANS: every .cjs/.mjs/.js file under test/, helpers and subdirectories included, with comments removed (a
// comment naming the defect is not the defect). A finding is a PATH lookup of claude (`command -v claude` as an argv or
// one shell string, `which claude`, `lookPath('claude')`), a call or import of resolveClaudeBin, or spawning a bare `claude`.
const fs = require('node:fs');
const path = require('node:path');
const { defineGuard, guardTests } = require('../guard.cjs');
// the tokenizer: a regex of this file's own took a `/*` inside a string or a glob for a comment, and hid the code after it
const { stripComments } = require('../lib/strip-comments.cjs');

const FROM_PATH = new RegExp([
  /\[\s*['"]-v['"]\s*,\s*['"]claude['"]\s*\]/.source,                                  // spawnSync('command', ['-v', 'claude'])
  /\bcommand\s+-v\s+claude\b/.source,                                                  // 'command -v claude', one shell string
  /\bwhich\s+claude\b/.source,
  /\b(?:lookPath|which(?:Sync)?|findOnPath|onPath)\(\s*['"`]claude['"`]/.source,                 // libexec/path-lookup.cjs, or a helper named for it
  /\bresolveClaudeBin\s*[(,}]/.source,                                                  // a call, or an import list
  /\b(?:spawnSync|spawn|execFileSync|execFile|execSync|exec)\(\s*['"`]claude['"`]/.source, // spawning a bare `claude`
].join('|'));

// The files whose SUBJECT is the lookup itself, each with why: they never take a reference from it.
const ALLOWED = {
  'test/launcher/clode-resolve.test.cjs': 'unit tests of the product\'s own resolver, resolveClaudeBin, every one under an injected env',
  'test/ci/autoupdater-off-gate.test.cjs': 'proves that spawning a bare `claude` is REFUSED, and that `command -v claude` is not a run of it',
  'test/launcher/native-not-from-path.test.cjs': 'this guard: its control spells the defect',
};

function scan({ files }) {
  const findings = [];
  for (const f of files) {
    if (ALLOWED[f.name]) continue;
    stripComments(f.src).split('\n').forEach((line, i) => {
      if (FROM_PATH.test(line)) {
        findings.push(`${f.name}:${i + 1} resolves \`claude\` from PATH (${line.trim().slice(0, 120)}); `
          + 'take the pinned provider: resolveNativeClaude/resolveNativeOracle or test/lib/provider-resolve.cjs');
      }
    });
  }
  return { examined: files.length, findings };
}

function testFiles(dir = path.dirname(__dirname), repo = path.dirname(dir)) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== 'node_modules' && !e.name.startsWith('.')) out.push(...testFiles(p, repo));
    } else if (/\.[cm]?js$/.test(e.name)) {
      out.push({ name: path.relative(repo, p).split(path.sep).join('/'), src: fs.readFileSync(p, 'utf8') });
    }
  }
  return out;
}

const ok = (n) => Array.from({ length: n }, (_, i) => ({ name: `test/ok${i}.cjs`, src: 'resolveNativeClaude()' }));

guardTests(defineGuard({
  name: 'native-not-from-path',
  // measured 2026-12-25: 751 files under test/
  floor: 600,
  read: () => ({ files: testFiles() }),
  scan,
  control: () => ({ files: [{ name: 'test/x.test.cjs', src: "const r = spawnSync('command', ['-v', 'claude'], { shell: true });" }, ...ok(600)] }),
}));

const test = require('node:test');
const assert = require('node:assert');

// Every SHAPE the guard exists for is a finding, and a comment or a prose string naming it is not.
test('native-not-from-path finds every PATH shape, in code only', () => {
  const found = (src) => scan({ files: [{ name: 'test/h.cjs', src }] }).findings.length;
  for (const src of [
    "spawnSync('command', ['-v', 'claude'], { shell: true })",
    "execSync('command -v claude', { encoding: 'utf8' })",
    "spawnSync('sh', ['-c', 'which claude'])",
    "const p = resolveClaudeBin({ env: process.env });",
    "const { resolveClaudeBin } = require('../libexec/clode-resolve.cjs');",
    "execFileSync('claude', ['--version'])",
    'spawn("claude", [])',
    "const onPath = require('../libexec/path-lookup.cjs').lookPath('claude', { env: process.env });",
    // a `/*` in a string or a glob opens no comment, so what follows it is still read
    "const g = 'test/*.cjs'; spawnSync('command', ['-v', 'claude'], { shell: true }); /* why */",
  ]) assert.strictEqual(found(src), 1, src);
  for (const src of [
    '// it used to run `command -v claude` here',
    '/* resolveClaudeBin( ends at PATH */',
    "because: 'the second tier of resolveClaudeBin\\'s precedence chain'",
    "spawnSync(native, ['--version'])",
  ]) assert.strictEqual(found(src), 0, src);
  assert.strictEqual(scan({ files: [{ name: 'test/launcher/clode-resolve.test.cjs', src: 'resolveClaudeBin({ env })' }] }).findings.length, 0);
});
