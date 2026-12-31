'use strict';
// The double-build runner's ALWAYS-ON half: everything about it that can be checked
// without spending two engine builds.
//
// WHY THIS MATTERS MORE THAN IT LOOKS. The expensive half runs weekly, in a scheduled
// workflow, in a log nobody opens unless it is red. If the runner's argument handling or
// its leg-config derivation rots, that job fails with a usage error and reports nothing —
// a gate that runs and measures nothing, which this repo has already been bitten by. These
// tests are what keep the weekly job's failure mode "the engine is not reproducible"
// rather than "the script does not start".
const { test } = require('node:test');
const assert = require('node:assert');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  legBuildEnv, describeConfig, doubleBuildEngine, doubleBuildEnv,
  assessPhaseWork, WORK_FLOOR, PERTURBATIONS,
} = require('../lib/repro-double-build.cjs');
const { countObjectsWrittenSince } = require('../lib/engine-build-harness.cjs');
const { VERDICTS } = require('../lib/repro-verdicts.cjs');
// The launcher's OWN reader, so this file cannot drift into testing a spelling
// scripts/build/ccache-launcher.cjs does not recognise.
const { ccacheOptedOut } = require('../../scripts/build/ccache-launcher.cjs');

const REPO = path.resolve(__dirname, '../..');
const RUNNER = path.join(__dirname, '..', 'lib', 'repro-double-build.cjs');

function legsByName() {
  const all = new Map();
  for (const tier of ['release', 'ci']) {
    const out = execFileSync(process.execPath, [path.join(REPO, 'scripts/tjs-legs.mjs'), tier],
      { encoding: 'utf8' });
    for (const l of JSON.parse(out)) all.set(l.leg, l);
  }
  return all;
}

// ---- the precondition the whole measurement rests on ---------------------------------
//
// THE GATE THAT COULD NOT FAIL. baseEnv passes PATH and HOME straight through, so on any
// box with ccache installed scripts/build-tjs.cjs enables the compiler launcher and phase
// B is served entirely from the cache phase A warmed: neither phase re-runs the compiler,
// the whole-binary compare passes trivially, and the verdict keeps reading `reproducible`
// while checking almost nothing but the link. True on this developer box since
// scripts/build/ccache-launcher.cjs's task 2 installed a real ccache, and newly reachable in CI
// now that .github/actions/build-leg installs one on 27 of the 42 legs.

test('the double build opts OUT of ccache, or it measures the cache instead of the compiler', () => {
  const env = doubleBuildEnv({ vendorParent: '/v', outDir: '/o', buildRoot: '/b' });
  assert.strictEqual(env.CLODE_TJS_CCACHE, '0',
    'without this, phase B is served from the cache phase A warmed and the compare is vacuous');
  // The spelling has to be the one scripts/build/ccache-launcher.cjs actually reads, not a
  // plausible-looking neighbour — ccacheOptedOut() tests for exactly '0'.
  assert.strictEqual(ccacheOptedOut(env), true,
    'the opt-out must be the value the launcher itself recognises');
});

test('a leg config cannot switch ccache back on', () => {
  // legBuildEnv never sets it today; this pins that a future leg knob (or a caller
  // experimenting) cannot empty the gate by accident. The `perturb` seam remains the
  // supported way to show this gate can go red.
  const env = doubleBuildEnv({
    vendorParent: '/v', outDir: '/o', buildRoot: '/b', buildEnv: { CLODE_TJS_CCACHE: '1' },
  });
  assert.strictEqual(env.CLODE_TJS_CCACHE, '0');
  assert.strictEqual(ccacheOptedOut(env), true);
});

test('the leg knobs that ARE a caller seam still win over the defaults', () => {
  // The control for the test above: proving the override is refused only means something
  // if overrides are otherwise honoured.
  const env = doubleBuildEnv({
    vendorParent: '/v', outDir: '/o', buildRoot: '/b', buildEnv: { CLODE_TJS_WASM: 'off' },
  });
  assert.strictEqual(env.CLODE_TJS_WASM, 'off');
  assert.strictEqual(env.CLODE_TJS_OUT, '/o', 'and the fixed paths are untouched');
});

// ---- the engine config a verdict is ABOUT -------------------------------------------
//
// THE SCAR THIS SERVES. The first linux-x64-glibc proof was run with WASM OFF while the
// release leg builds it ON, so the verdict covered a config the leg does not ship. It had
// to be re-run. The runner therefore derives each leg's knobs from scripts/tjs-legs.mjs
// rather than taking the host default.

test('legBuildEnv derives a lean leg\'s knobs from the leg manifest, not the host default', () => {
  const legs = legsByName();
  const netbsd = legs.get('netbsd-amd64');
  assert.strictEqual(netbsd.wasm, 'off', 'precondition: netbsd-amd64 is a lean leg');
  assert.deepStrictEqual(legBuildEnv(netbsd), {
    CLODE_TJS_WASM: 'off', CLODE_TJS_MIMALLOC: 'off', CLODE_TJS_FFI: 'off',
  });
});

test('legBuildEnv passes the static flag for the musl publishers', () => {
  const legs = legsByName();
  assert.strictEqual(legBuildEnv(legs.get('linux-x64-musl')).CLODE_TJS_STATIC, '1');
});

test('legBuildEnv pushes NOTHING for a leg that takes the defaults', () => {
  const legs = legsByName();
  const darwin = legs.get('darwin-arm64');
  assert.strictEqual(darwin.wasm, undefined, 'precondition: darwin-arm64 declares no knobs');
  assert.deepStrictEqual(legBuildEnv(darwin), {},
    'a leg with no engine-config keys must inherit build-tjs.cjs\'s own defaults, exactly '
    + 'as that leg\'s CI job does — pushing an explicit value here would make the gate '
    + 'measure a config the leg does not build');
});

test('describeConfig records every knob, naming the defaulted ones as defaulted', () => {
  assert.strictEqual(describeConfig({ CLODE_TJS_WASM: 'off' }),
    'wasm=off mimalloc=default ffi=default static=default');
});

// ---- the CLI refuses rather than guesses ---------------------------------------------

test('the runner REFUSES to guess which leg it is on', () => {
  const r = spawnSync(process.execPath, [RUNNER], { encoding: 'utf8' });
  assert.strictEqual(r.status, 2, r.stderr);
  assert.match(r.stderr, /--leg is required/,
    'a runner that inferred "I am darwin/arm64 so this must be darwin-arm64" would happily '
    + 'label a differently-configured engine with a leg it is not');
});

test('the runner refuses an unknown leg and lists the real ones', () => {
  const r = spawnSync(process.execPath, [RUNNER, '--leg', 'linux-x64-gnu'], { encoding: 'utf8' });
  assert.strictEqual(r.status, 2, r.stderr);
  assert.match(r.stderr, /unknown leg 'linux-x64-gnu'/);
  assert.match(r.stderr, /darwin-arm64/, 'the refusal must name the legs that DO exist');
});

test('the runner rejects an unrecognised argument instead of ignoring it', () => {
  const r = spawnSync(process.execPath, [RUNNER, '--leg', 'darwin-arm64', '--fast'],
    { encoding: 'utf8' });
  assert.strictEqual(r.status, 2, r.stderr);
  assert.match(r.stderr, /unknown argument '--fast'/);
});

// ---- the runner refuses to clone, and says so ------------------------------------------

test('doubleBuildEngine refuses a missing vendor checkout rather than cloning 785MB', () => {
  assert.throws(() => doubleBuildEngine({
    legName: 'darwin-arm64', sharedCheckout: path.join(REPO, 'no-such-checkout'),
  }), /no vendor checkout/);
});

// ---- every leg the runner can be pointed at has a verdict to be judged against ---------

test('every leg the CLI accepts has a manifest entry to judge it against', () => {
  const missing = [...legsByName().keys()].filter((n) => !VERDICTS[n]);
  assert.deepStrictEqual(missing, [],
    'the CLI resolves legs from scripts/tjs-legs.mjs and judges them against '
    + 'test/lib/repro-verdicts.cjs; a leg in the first and not the second makes the runner '
    + 'throw AFTER two engine builds, which is the most expensive possible place to '
    + 'discover it');
});

test('the runner refuses a CROSS leg before spending two builds, not after', () => {
  const r = spawnSync(process.execPath, [RUNNER, '--leg', 'netbsd-m68k'], { encoding: 'utf8' });
  assert.strictEqual(r.status, 2, r.stderr);
  assert.match(r.stderr, /not built natively/,
    'pointing the runner at a cross leg must be refused in milliseconds — running it would '
    + "double-build the HOST engine and record the verdict under that leg's name, which is "
    + 'the one outcome worse than having no verdict');
  assert.match(r.stderr, /cross-file/, 'the refusal must name the FIELD that made it non-native');
});

test('the runner refuses a guest-container leg too', () => {
  const r = spawnSync(process.execPath, [RUNNER, '--leg', 'linux-x64-musl'], { encoding: 'utf8' });
  assert.strictEqual(r.status, 2, r.stderr);
  assert.match(r.stderr, /guest-platform/);
});

// ---- THE WORK-COUNT FLOOR: a verdict may not be returned for a build that did nothing ----
//
// THE RULE, from the behavioral-gate-harness design shelved in BACKLOG.md: a gate that
// measures "doing X twice gives the same result" must assert that X RAN TWICE. This gate
// was already found vacuous once — it leaked PATH/HOME and never opted out of ccache, so
// phase B was served entirely from the cache phase A warmed and NEITHER PHASE RE-RAN THE
// COMPILER. CLODE_TJS_CCACHE=0 closed that particular hole; it did not add an assertion
// that the compiler ran, so the next mechanism that empties the build (a warm build dir
// the wipe missed, a cmake configure that generates nothing, a `--target` that builds one
// file) would pass exactly as trivially.
//
// WHAT IS MEASURED, honestly: OBJECT FILES ACTUALLY WRITTEN BY THAT PHASE — the count of
// *.o under the phase's build dir whose mtime is at or after a marker file stamped
// immediately before the build was spawned. Not "compiler invocations": nothing in this
// harness sees the compiler's process table, and counting ninja's edges would mean parsing
// its log, which is a second, driftable notion of the same fact. An object file that
// exists and was written during the phase is the product of a compile, and it is the
// artifact whose bytes the comparison is actually about.

test('a phase that wrote NOTHING is not a pass and not a fail — it is insufficient work', () => {
  const why = assessPhaseWork({ label: 'b', objectCount: 372, written: 0 });
  assert.match(why, /0 of 372/,
    'forced to zero, the floor must produce a REASON, not an empty string');
  assert.match(why, /insufficient|did not/i);
});

test('a phase that wrote every object it has is enough work', () => {
  assert.strictEqual(assessPhaseWork({ label: 'a', objectCount: 372, written: 372 }), '');
});

test('a phase that INHERITED most of its objects is insufficient work', () => {
  // The exact shape of the vacuous run that was already found here: the tree is fully
  // populated, the binary links, the compare passes — and one object was compiled.
  const why = assessPhaseWork({ label: 'b', objectCount: 372, written: 1 });
  assert.notStrictEqual(why, '', 'a nearly-empty rebuild must not be allowed to vote');
});

test('an ABSOLUTE floor, so "wrote all zero of its zero objects" cannot read as complete', () => {
  // written === objectCount is satisfied trivially at 0, and a build dir the harness
  // pointed at the wrong place looks exactly like this.
  const why = assessPhaseWork({ label: 'a', objectCount: 0, written: 0 });
  assert.notStrictEqual(why, '',
    'the self-scaling rule alone is vacuous at zero; the absolute floor is what closes it');
  assert.ok(WORK_FLOOR > 1, 'a floor of 0 or 1 would be the same hole with a number on it');
});

test('the floor is reported on the observation, so a caller cannot look away', () => {
  // countObjectsWrittenSince is the measurement; this pins that it MEASURES rather than
  // estimates, against a directory whose mtimes are known.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repro-work-floor-'));
  try {
    fs.writeFileSync(path.join(dir, 'old.o'), 'x');
    const since = Date.now() + 1;
    fs.writeFileSync(path.join(dir, 'new.o'), 'y');
    fs.utimesSync(path.join(dir, 'old.o'), new Date(since - 10_000), new Date(since - 10_000));
    assert.strictEqual(countObjectsWrittenSince(dir, since - 1000), 1,
      'only the object written after the marker counts as work this phase did');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- and the judgement must REFUSE it, for every recorded verdict --------------------

test('judgeObservation FAILS an insufficient-work run even for a `reproducible` leg', () => {
  const { judgeObservation } = require('../lib/repro-verdicts.cjs');
  const r = judgeObservation(VERDICTS['darwin-arm64'],
    { identical: true, sha256: 'b'.repeat(64), bytes: 1, summary: 'identical',
      insufficientWork: 'phase b wrote 0 of 372 objects' });
  assert.strictEqual(r.ok, false, r.message);
  assert.match(r.message, /INSUFFICIENT WORK/,
    'an identical compare over a build that never ran is the vacuous verdict this gate was '
    + 'already caught producing; it must be its own loud outcome, not a pass');
});

// ---- THE PATH PERTURBATION: the experiment that was RED ---------------------------------
//
// The plain gate holds outDir and buildRoot FIXED across both phases, deliberately: two
// builds told they live in different places are not a clean test of a cache. That makes the
// verdict it earns conditional on the build directory — "reproducible AT A FIXED BUILD
// PATH", as the darwin-arm64 entry says verbatim — and a verdict conditional on the build
// directory cannot travel to a second machine, because two machines never share one.
//
// `--perturb path` is the stronger experiment: move the source tree, the output directory
// AND the build root between the two phases, and require byte-identical output anyway. It
// was measured RED (47 of 372 objects) before -ffile-prefix-map.

test('the path perturbation moves ALL THREE roots, not just the build dir', () => {
  // Mapping two of the three is the silent partial fix: the engine would stay dependent on
  // wherever the vendored sources happened to be unpacked.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perturb-unit-'));
  try {
    const tree = path.join(dir, 'vendor', 'txiki.js');
    fs.mkdirSync(tree, { recursive: true });
    const baseEnv = { CLODE_TJS_VENDOR: path.join(dir, 'vendor'),
      CLODE_TJS_OUT: path.join(dir, 'out'), CLODE_TJS_BUILD: path.join(dir, 'build-root') };
    const before = { ...baseEnv };
    const moved = PERTURBATIONS.path({ tree, baseEnv, log: () => {} });
    for (const k of ['CLODE_TJS_VENDOR', 'CLODE_TJS_OUT', 'CLODE_TJS_BUILD']) {
      assert.notStrictEqual(baseEnv[k], before[k], `${k} was not relocated`);
    }
    assert.ok(fs.existsSync(path.join(baseEnv.CLODE_TJS_VENDOR, 'txiki.js')),
      'the source tree has to actually BE at the new path, or phase b has nothing to build');
    fs.rmSync(moved, { recursive: true, force: true });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the relocated paths differ in LENGTH, not only in content', () => {
  // Measured 2026-09-20: two gate runs differing only in a same-LENGTH mkdtemp suffix
  // already produced different engines, so same-length is enough to go red. A DIFFERENT
  // length is strictly stronger — it also catches anything that pads or aligns on the
  // path's size — and costs nothing.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perturb-unit-'));
  try {
    const tree = path.join(dir, 'vendor', 'txiki.js');
    fs.mkdirSync(tree, { recursive: true });
    const baseEnv = { CLODE_TJS_VENDOR: path.join(dir, 'vendor'),
      CLODE_TJS_OUT: path.join(dir, 'out'), CLODE_TJS_BUILD: path.join(dir, 'build-root') };
    const moved = PERTURBATIONS.path({ tree, baseEnv, log: () => {} });
    assert.notStrictEqual(moved.length, dir.length);
    fs.rmSync(moved, { recursive: true, force: true });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the CLI names the perturbations it has, and refuses one it does not', () => {
  const r = spawnSync(process.execPath, [RUNNER, '--leg', 'darwin-arm64', '--perturb', 'weather'],
    { encoding: 'utf8' });
  assert.strictEqual(r.status, 2, r.stderr);
  assert.match(r.stderr, /unknown perturbation 'weather'/);
  assert.match(r.stderr, /path/, 'the refusal must name the ones that DO exist');
});
