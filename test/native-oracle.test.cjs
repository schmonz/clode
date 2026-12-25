'use strict';
// The instrument that every phase-3 differential stands on. It runs a JS program INSIDE
// native Claude's own Bun (BUN_OPTIONS=--preload). Its failure mode is the dangerous one:
// a preload that silently did not run looks exactly like "native had nothing to say". So
// these tests prove it REFUSES in each of those cases, and that it can tell a planted
// wrong answer from a right one when native is present.
const test = require('node:test');
const assert = require('node:assert');
const { resolveNativeClaude, resolveNativeOracle, nativeVersion, runInNative } =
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
// ~/.local/bin/claude that ignored the preload, but only when the suite was started with CLODE_PROVIDER_BIN exported.
test('unset, the resolvers answer the pinned provider that RUNS, never a claude on PATH', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-oracle-resolve-'));
  try {
    const onPath = path.join(dir, 'claude');
    fs.writeFileSync(onPath, '#!/bin/sh\necho 9.9.9\n', { mode: 0o755 });
    const carve = path.join(dir, 'minimised'), full = path.join(dir, 'full');
    fs.writeFileSync(carve, 'x'); fs.writeFileSync(full, 'x');
    const runs = (b) => b === full;
    const base = { PATH: `${dir}${path.delimiter}${process.env.PATH}` };
    assert.strictEqual(resolveNativeClaude(base, { runs: () => true }), null, 'no pinned provider: null, not the claude on PATH');
    assert.strictEqual(resolveNativeOracle(base, { runs: () => true }), null);
    const env = { ...base, CLODE_PROVIDER_BIN: carve, CLODE_PROVIDER_RECORDED_PATH: full };
    assert.strictEqual(resolveNativeClaude(env, { runs }), full, 'a provider that does not run gives way to the recorded native');
    assert.strictEqual(resolveNativeOracle(env, { runs }), full);
    assert.strictEqual(resolveNativeClaude({ ...base, CLODE_PROVIDER_BIN: full }, { runs }), full);
    assert.strictEqual(resolveNativeClaude({ ...base, CLODE_PROVIDER_BIN: carve }, { runs }), null, 'none runs: null');
    assert.strictEqual(resolveNativeClaude({ ...base, CLODE_PROVIDER_BIN: path.join(dir, 'absent') }, { runs: () => true }), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

const NATIVE = resolveNativeOracle();
const skipNoNative = NATIVE ? false : 'no native claude (set CLODE_NATIVE_ORACLE or CLODE_NATIVE_CLAUDE, or CLODE_PROVIDER_BIN to the pinned provider)';

test('runs a program inside native Bun and returns its value', { skip: skipNoNative }, () => {
  const v = runInNative(NATIVE, 'return { bun: typeof Bun.version, sum: input.a + input.b };', { input: { a: 2, b: 3 } });
  assert.deepStrictEqual(v, { bun: 'string', sum: 5 });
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

// THE RATCHET for the same defect in the differentials themselves: three interactive-* files and stale-frames
// resolved their native with their own `command -v claude` (or clode-resolve, which ends there), not through the
// resolver above. A fidelity test that judges against native, or builds the quaude it judges, gets it from
// resolveNativeClaude/resolveNativeOracle or test/provider-resolve.cjs, the pinned provider; never from PATH.
const { defineGuard, guardTests } = require('./guard.cjs');
const FROM_PATH = /\[\s*'-v'\s*,\s*'claude'\s*\]|\bwhich\s+claude\b|\bresolveClaudeBin\b/;
guardTests(defineGuard({
  name: 'fidelity-native-not-from-path',
  // measured 2026-12-25: 23 fidelity test files
  floor: 20,
  read() {
    const fs = require('node:fs');
    const path = require('node:path');
    const dir = path.join(__dirname, 'fidelity');
    return { files: fs.readdirSync(dir).filter((n) => /\.test\.cjs$/.test(n)).map((n) => ({ name: n, src: fs.readFileSync(path.join(dir, n), 'utf8') })) };
  },
  scan: ({ files }) => ({ examined: files.length,
    findings: files.filter((f) => FROM_PATH.test(f.src)).map((f) => `test/fidelity/${f.name} resolves \`claude\` from PATH; use the pinned provider`) }),
  control: () => ({ files: [{ name: 'x.test.cjs', src: "spawnSync('command', ['-v', 'claude'], { shell: true })" },
    ...Array.from({ length: 20 }, (_, i) => ({ name: `ok${i}.test.cjs`, src: "resolveNativeClaude()" }))] }),
}));
