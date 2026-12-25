#!/usr/bin/env node
'use strict';
// run.mjs — the cross-platform test runner. Replaces the sh run-all.sh with ONE node
// orchestrator that works identically on Linux/macOS/Windows. `npm test` -> this.
// Offline by default; `--online` opts in. Sets CLODE_NODE, installs+preflights the PTY
// harness, then runs the hermetic guard around `node --test test/*.test.cjs`, exiting
// nonzero on any test failure or hermeticity violation.
import { spawnSync, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url)); // .../test
const ROOT = path.dirname(HERE);                           // repo root
process.chdir(ROOT);

// The node CI runs (test/suite-node-pin.cjs says why): refused here, before anything else is made.
{
  const refusal = createRequire(import.meta.url)('./suite-node-pin.cjs').checkSuiteNode(ROOT);
  if (refusal) { console.error(refusal); process.exit(2); }
  if (process.env.CLODE_SUITE_NODE_BECAUSE) console.error(`run: on node ${process.version} because: ${process.env.CLODE_SUITE_NODE_BECAUSE}`);
}

// On a release cut (VERSION untagged) the suite judges what the release will (test/release-cut.cjs says why).
{
  const line = createRequire(import.meta.url)('./release-cut.cjs').applyReleaseCut(ROOT);
  if (line) console.error(line);
}

// THE SUITE'S OWN HOME (ruling G33): HOME, USERPROFILE and CLAUDE_CONFIG_DIR point at a throwaway dir for this runner
// and every child, the real values kept under one name (test/suite-home.cjs says why, and what the suite still takes
// from the real home as explicit paths). FIRST, before anything below resolves a path off HOME.
// It also removes, at exit, the home it made here, and nothing else: this runner deletes nothing by reading HOME.
// THE PER-RUN TEMP ROOT (test/run-tmp.cjs says why and where), asked for here and made by suite-home.cjs as its first
// act, so the suite home lives in it: TMPDIR, TMP and TEMP point at one clode-run-<pid>-XXXXXX dir, and every test
// file gets its own dir under it (test/file-tmpdir-preload.cjs, on both passes below). The durable scratch (engine,
// PTY harness, provider caches) stays in the original temp dir. The root goes at exit; what the run left in the
// ORIGINAL temp dir is judged at the end. CLODE_STATE_ROOT, the security stub and the TAP copies below were each made
// with mkdtemp and removed by nothing (CLODE_STATE_ROOT since 108bd50: ~200 MB a run, 49 of them piled up); they now
// live in the root. The original's listing is taken first, before anything here can add to it.
const ORIGINAL_TMP = os.tmpdir();
const ORIGINAL_BEFORE = new Set(fs.readdirSync(ORIGINAL_TMP));
const listOrEmpty = (d) => { try { return fs.readdirSync(d); } catch { return []; } };
process.env.CLODE_TEST_RUN_TMP_REQUEST = '1';
const { realHome, suiteHomeIsRedirected } = require('./suite-home.cjs');
// No Claude Code this suite drives updates its own install (test/updater-off.cjs): DISABLE_AUTOUPDATER for this runner
// and every child that inherits its environment; the per-file preload sets it too, for CI's `node --test` steps.
require('./updater-off.cjs').ambient(process.env);
const runTmp = require('./run-tmp.cjs');
const runTmpRuns = require('./run-tmp-runs.cjs');
const RUN_TMP = process.env[runTmp.ROOT_ENV];
// Claude Code's shared per-uid dir, listed before any test can add to it (test/run-tmp.cjs turnLeaks).
const CLAUDE_SHARED = runTmp.claudeSharedDir();
const CLAUDE_SHARED_BEFORE = new Set(CLAUDE_SHARED ? listOrEmpty(CLAUDE_SHARED) : []);
const ROOT_PARENTS = runTmp.rootCandidates(ORIGINAL_TMP);
const FILE_TMPDIR = path.join(HERE, 'file-tmpdir-preload.cjs');
let runTmpRemoved = false;
// Removes the root (the suite home with it) and points the temp-dir variables back at the original.
function removeRunTmp() {
  if (runTmpRemoved) return null;
  runTmpRemoved = true;
  runTmp.redirect(process.env, ORIGINAL_TMP);
  try { runTmp.removeRunRoot(RUN_TMP); return null; } catch (e) { return e; }
}
// PREPENDED, so it runs before the suite home's own exit hook on every earlier process.exit; the end of this file
// does it itself, and judges a refusal.
process.prependListener('exit', () => { const e = removeRunTmp(); if (e) console.error(`run: ${e.message}`); });
// The root's stamp: this runner's pid and start time as the process table reports it, which another run's sweep
// compares the pid's current owner against (test/run-tmp-runs.cjs ownsRoot). Unstamped, a root is a doubt: kept.
try { runTmpRuns.stampRoot(RUN_TMP); } catch (e) { console.error(`run: could not stamp the temp root ${RUN_TMP}: ${e.message}`); }
// A killed run's root (its pid is dead: no exit hook ran) is named and removed now.
for (const r of runTmpRuns.removeStaleRoots(ROOT_PARENTS)) {
  console.error(r.error ? `run: could not remove a killed run's temp root (pid ${r.pid}): ${r.error.message}`
    : `run: removed a killed run's temp root ${r.path} (pid ${r.pid} is gone)`);
}
// Another LIVE run in the same temp dir makes leftovers unattributable; a watcher samples for one all run long.
const OVERLAP_LOG = path.join(RUN_TMP, 'overlapping-runs');
const overlapWatch = runTmpRuns.startOverlapWatch(OVERLAP_LOG, ROOT_PARENTS);

// Offline gate: the runner is the single source of truth; an ambient CLODE_OFFLINE never leaks in.
// After the mode, test files to run INSTEAD of the whole discovered suite (`node test/run.mjs test/x.test.cjs`): the
// same per-run temp root, provider, engine and postflight gates, for one file. Anything else is a usage error.
const USAGE = 'usage: node test/run.mjs [--online|--offline] [test/<file>.test.cjs ...]';
const argv = process.argv.slice(2);
const arg = /^--/.test(argv[0] || '') ? argv.shift() : '--offline';
if (arg === '--online') delete process.env.CLODE_OFFLINE;
else if (arg === '--offline') process.env.CLODE_OFFLINE = '1';
else { console.error(USAGE); process.exit(2); }
const ONLY = argv.map((f) => path.relative(ROOT, path.resolve(f)));
for (const f of ONLY) {
  if (!f.endsWith('.test.cjs') || !fs.existsSync(f)) { console.error(`${USAGE}\nrun: ${f} is not a test file here`); process.exit(2); }
}

// CLODE_NODE = the concrete node running this runner (already the real binary; no shim canonicalization).
process.env.CLODE_NODE = process.execPath;

// Keychain gate: the macOS-keychain EMULATION is gone (BACKLOG.md, 2026-08-28), so the bundle's own `security` calls
// must never reach the real binary. The shadow (a `security` stub first on PATH, CLODE_TEST_SECURITY_STUB_DIR) is made
// by test/suite-home.cjs, required above, for this runner and for a standalone `node --test file` alike (every-tool
// Task 5 fix round 2 moved it there: a fidelity file run by hand reached the real Keychain). Refuse to run without it.
const KC_STUB_DIR = process.env.CLODE_TEST_SECURITY_STUB_DIR;
if (!KC_STUB_DIR || !(process.env.PATH || '').split(path.delimiter).includes(KC_STUB_DIR)
  || (process.platform === 'darwin' && !fs.existsSync(path.join(KC_STUB_DIR, 'security')))) {
  console.error('run: test/suite-home.cjs made no security stub first on PATH; refusing to let the suite reach the real Keychain');
  process.exit(2);
}

// THIS IS THE CONCURRENT FULL SUITE, declared to every file it runs. The live session gates
// (CellSegmenter phase 5) are minute-long timing captures placed in a serial pty run (CI's
// linux-x64-pty job, or `node --test` of the file), and they skip on this declaration:
// off darwin nothing else keeps them out of the generic suite legs. test/live-frame-gate.cjs
// owns the name and the reason.
{
  const { FULL_SUITE_ENV } = require('./live-frame-gate.cjs');
  process.env[FULL_SUITE_ENV] = '1';
}

// State-root gate: a `clode build` (this suite drives MANY, real and fake) appends
// one trace-log line per build (Task 5, build-trace.cjs) to <clodeDataDir>/
// build-trace.jsonl, which resolves off HOME/XDG when nothing overrides it. Set
// centrally, ONCE, for the same reason the `security` stub above moved from a
// per-file convention to one place here: it started as nine individual tests each
// remembering to pass CLODE_STATE_ROOT, one of them (test/clode-native.test.cjs)
// did not, and it silently appended real build timings into the OPERATOR'S OWN
// ~/.local/share/clode/build-trace.jsonl on every suite run — proven live, 84 -> 85
// lines, before this fix existed. Product code (clodeBuild) must not know it is
// running under test (the user's own correction to an earlier, rejected shape of
// this fix: teaching appendRun to detect a test harness and refuse to write). The
// test RUNNER configuring its own environment, once, for every child it spawns —
// exactly what this file already does for CLODE_NODE and the security stub above
// — is where that knowledge belongs instead. This SUPERSEDES remembering
// CLODE_STATE_ROOT per test: every spawned `clode build` (subprocess) inherits it
// through `env: {...process.env, ...}`, and every IN-PROCESS `clodeBuild()` call
// whose test constructs its own env by spreading `...process.env` inherits it the
// same way — see test/clode-target-build.test.cjs and test/clode-manifest-fetch.
// test.cjs for the two tests that build a bare env object with NO such spread, and
// therefore still carry their own explicit override; this central default cannot
// reach a test that never reads process.env at all.
//
// THE OTHER EDGE, discovered verifying this fix: clode-paths.cjs's OWN documented
// precedence is CLODE_STATE_ROOT > XDG_* > HOME — so this ONE root, shared for the
// WHOLE suite, now outranks any individual test's own XDG_DATA_HOME/XDG_CACHE_HOME
// override, where before it did (because nothing ever set CLODE_STATE_ROOT
// ambiently). A test that relies on a FRESH, per-instance XDG_DATA_HOME to isolate
// something reached via clodeDataDir (host-provision.cjs's tool-discovery cache is
// the concrete case that broke: test/clode-update.test.cjs's "fails LOUD... no
// sha256 digest tool exists" started passing when it should not, because an
// EARLIER test's real tool discovery — now cached under this shared root instead
// of that test's own fixture dir — answered its deliberately-tool-less probe) must
// set its OWN CLODE_STATE_ROOT too (see test/clode-update.test.cjs and
// test/make-min-provider.test.cjs), not rely on XDG_* alone, once this file sets
// one centrally.
process.env.CLODE_STATE_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-test-state-'));

// A provider and an engine, resolved ONCE for the whole suite, the same way the
// central CLODE_STATE_ROOT and `security` stub above are set once here rather than
// remembered per test.
//
// WHY THIS IS HERE. Provider- and engine-gated tests were the suite's largest dark
// surface: 43 of 84 skips. They were not skipping because the artifacts were absent —
// this box has both — but because each test read an environment variable that nothing
// exports. A gate keyed to an undocumented env var is dark BY DEFAULT, and it reports
// that darkness in language ("no CLODE_PROVIDER_BIN", "no engine") that reads like an
// honest unavailability. Two other tests had the identical defect and were fixed the
// same day (test/graph-runner.test.cjs, test/tjs-bytecode-regen.test.cjs); this is the
// same fix, applied where it covers everything at once.
//
// An operator's own value always wins — if you exported one, you meant it. When
// nothing resolves we say so ONCE, here, instead of every gated test repeating a
// paragraph about where it looked.
//
// SEQUENCING, deliberately: setting this was tried once before (phase-2 Task 5) and
// WITHDRAWN, because waking 44 tests surfaced 14 failures from three causes that had
// nothing to do with the provider — zstd unreachable under a deliberately minimal
// PATH, an unbuilt naude bundle, and residual /$bunfs chunk edges. Those are fixed
// now, which is what makes this safe to set. Waking tests before their failures are
// understood buys a red suite and no information.
if (!process.env.CLODE_PROVIDER_BIN) {
  const { providerBin, skipReason, pinnedVersion } = require('./provider-resolve.cjs');
  let p = providerBin();
  // FETCH IF NEEDED. Selection is the pinned version exactly (see provider-resolve.cjs),
  // so a box without it tests nothing rather than testing whatever it happens to have.
  // Fetching once, here, is what makes "exactly the pin" a usable rule instead of a
  // chore — and it is loud, because a test run that reaches the network should say so.
  if (!p && pinnedVersion()) {
    const v = pinnedVersion();
    console.error(`run: pinned provider ${v} not in the store — fetching it once (clode fetch claude ${v})`);
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'stage0.mjs'), 'fetch', 'claude', v],
      { stdio: 'inherit' });
    if (r.status !== 0) console.error(`run: fetch failed (status ${r.status}); provider-gated tests will skip`);
    p = providerBin({ ...process.env });   // fresh env object: providers() memoises per env
  }
  if (p) {
    process.env.CLODE_PROVIDER_BIN = p;
    console.error(`run: provider ${p}`);
    // The native oracle is the same pinned binary. Left to scripts/lib/native-oracle.cjs's fallback it was whatever
    // `claude` PATH found (here ~/.local/bin/claude, 2.1.332, on 2026-12-07), so every "native still answers as
    // recorded" row checked a version CI never runs.
    if (!process.env.CLODE_NATIVE_ORACLE) process.env.CLODE_NATIVE_ORACLE = p;
  } else {
    console.error(`run: no Claude provider resolved — ${skipReason()}`);
  }
}
// PRE-WARM THE ORACLE STAGE, ONCE, BEFORE ANY TEST FILE SPAWNS.
//
// test/oracle-models.cjs's stageCli extracts into a SHARED, provider-keyed cache
// (<CLODE_ORACLE_STAGE_ROOT|tmp>/clode-oracle-stage/<cacheKey>), deliberately, so a job
// pays one merge per provider instead of one per test file. But this runner spawns test
// files CONCURRENTLY, and libexec/clode-extract.cjs's extractIfNeeded is not atomic: it
// mkdirs the cache dir and writeFileSyncs straight into it, with no temp-and-rename. Its
// cache-hit guard needs a matching signature, so on a COLD cache two files both miss it
// and both write the same paths at the same time.
//
// That produced two load-only flakes, both green in isolation and both filed before the
// cause was known: node-shim-child-process's "Unexpected end of JSON input" (a read
// beating a write) and agentic-subagent-diff's "graph-meta failed (exit 1)" (a spawn over
// a tree still being written).
//
// Warming it here serialises the one write, so every concurrent reader afterwards takes
// the cache-hit path and nothing races. It also keeps the shared cache's whole point --
// one extraction per provider per run.
//
// This does NOT fix the underlying non-atomic extraction, which two concurrent
// `clode build`s would still hit. That is filed separately; this is the suite's half.
if (process.env.CLODE_PROVIDER_BIN) {
  try {
    const { stageCli } = require('./oracle-models.cjs');
    const t0 = Date.now();
    stageCli(process.env.CLODE_PROVIDER_BIN);
    console.error(`run: oracle stage warmed in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  } catch (e) {
    // Not fatal: a provider that cannot stage is a condition the gated tests report
    // themselves, with a better message than this could give.
    console.error(`run: could not pre-warm the oracle stage (${e && e.message}); `
      + 'provider-gated tests will report it');
  }
}

// A DARWIN-carved provider, for the one test that needs a specific carve rather than
// any provider (the macOS managed-settings branch check). Same reasoning as the two
// above: the artifact is on this box, and the test read an env var nothing sets. Note
// this is about the PROVIDER's carve, not this host's platform — the pinned provider in
// this store is a linux carve on a Mac, so asking process.platform would be wrong.
if (!process.env.CLODE_DARWIN_PROVIDER_BIN) {
  const { providerBinFor } = require('./provider-resolve.cjs');
  const d = providerBinFor('darwin');
  if (d) process.env.CLODE_DARWIN_PROVIDER_BIN = d;
}

if (!process.env.CLODE_TJS) {
  const { tjsPath } = require('./node-shim-helper.cjs');
  const t = tjsPath();
  if (t) process.env.CLODE_TJS = t;
  else console.error('run: no tjs engine resolved (CLODE_TJS unset and no platform-tagged '
    + 'scratch engine) — engine-gated tests will skip. Build one: node scripts/build-tjs.cjs');
}

// Platform-tagged harness dir + NODE_PATH (path.delimiter, NOT a hardcoded ':').
// Resolved through harnessDir(), not hand-joined: every OTHER caller (test/tui-screen.cjs,
// test/node-shim-tty-helper.cjs, scripts/tui-probe.mjs) already resolves node-pty through
// harnessDir(REPO), so installing anywhere else here would silently orphan the install
// this script performs from the location those callers actually look in.
const { harnessDir } = require('../scripts/platform-tag.cjs');
const HARNESS = harnessDir(ROOT);
process.env.NODE_PATH = [path.join(HARNESS, 'node_modules'), process.env.NODE_PATH]
  .filter(Boolean).join(path.delimiter);

// npm via its own npm-cli.js under THIS node (cross-platform; no npm/.cmd/shell) — same
// approach as scripts/build-clode-main.mjs.
function npmCliPath() {
  const d = path.dirname(process.execPath);
  const found = [
    path.join(d, 'node_modules', 'npm', 'bin', 'npm-cli.js'),              // Windows dist layout
    path.join(d, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'), // POSIX dist layout
  ].find((p) => fs.existsSync(p));
  if (!found) throw new Error(`run: could not locate npm-cli.js next to ${process.execPath}`);
  return found;
}

function harnessOk() {
  return spawnSync(process.execPath, [path.join('test', 'harness-preflight.cjs')], { stdio: 'ignore' }).status === 0;
}

// Install the PTY/TUI harness into the tagged dir if preflight fails, then re-check.
// The harness (node-pty, a native addon) is REQUIRED, not optional — a missing
// node-pty must never SILENTLY drop PTY/TUI coverage. node-pty doesn't ship a
// __NetBSD__ forkpty branch, so we install sources WITHOUT the native build
// (--ignore-scripts), patch deps for platforms upstream omits (test/harness-patch.cjs),
// THEN build the addons. If it still can't build, that's a LOUD hard failure to fix,
// not a skip.
if (!harnessOk()) {
  console.error(`run: installing PTY test harness deps into ${HARNESS} ...`);
  fs.mkdirSync(HARNESS, { recursive: true });
  fs.copyFileSync(path.join('test', 'package.json'), path.join(HARNESS, 'package.json'));
  const lock = path.join('test', 'package-lock.json');
  if (fs.existsSync(lock)) fs.copyFileSync(lock, path.join(HARNESS, 'package-lock.json'));
  const { patchNodePty } = require('./harness-patch.cjs');
  // HARNESS resolves off-tree (harnessDir() -> buildPath(), same as the toolchain
  // dir below) — a version-manager shim (asdf/mise/volta) resolving `node` by
  // walking up from cwd finds nothing there and exits 126 partway through npm's own
  // lifecycle/rebuild scripts. envWithRealNodeOnPath sidesteps every manager's shim
  // by putting the ALREADY-RUNNING real node's dir first on PATH — see
  // scripts/lib/npm-cli.cjs for the full rationale and the proof this reproduces on
  // this box (`cd <scratch> && sh -c "node -v"` exits 126; from inside the checkout
  // it does not). node-pty ships prebuilds, so a broken rebuild here degrades
  // silently on most hosts, but NOT everywhere: test/harness-patch.cjs exists
  // precisely because NetBSD has none, where this would be fatal instead.
  const { envWithRealNodeOnPath } = require('../scripts/lib/npm-cli.cjs');
  const harnessEnv = envWithRealNodeOnPath(process.env);
  try {
    execFileSync(process.execPath, [npmCliPath(), 'install', '--ignore-scripts'],
      { cwd: HARNESS, stdio: 'inherit', env: harnessEnv });
    patchNodePty(HARNESS);   // idempotent; adds the __NetBSD__ branch before the build
    execFileSync(process.execPath, [npmCliPath(), 'rebuild'], { cwd: HARNESS, stdio: 'inherit', env: harnessEnv });
  } catch (e) {
    console.error(`run: PTY test harness install/build failed: ${e && e.message}`);
  }
  if (!harnessOk()) {
    console.error('run: PTY test harness (node-pty) is REQUIRED but could not be built.\n' +
      '     Fix the node-pty build for this platform — do NOT skip PTY coverage.\n' +
      '     If upstream lacks a branch for this OS, extend test/harness-patch.cjs.');
    process.exit(2);
  }
}

// Pre-build the esbuilt bundles (build/bundle/{clode-main,naude-entry}.bundle.cjs) that
// test/quaude-naude-updateguard.test.cjs's naude tests require, BEFORE `node --test`
// starts. test/build-clode-main.test.cjs also exercises scripts/build-clode-main.mjs for
// real, as one of the suite's own tests, and used to be this file's only source — but
// node's test runner runs test FILES concurrently with no ordering guarantee, so
// relying on that test having already finished by the time a naude test needs the
// bundle is a race, not a guarantee. It lost that race here: naude tests failed with
// `build-naude: --bundle not found: ... Pre-build it with 'node scripts/build-clode-
// main.mjs'` — a missing prerequisite, not a product defect. Building it up front (fast:
// ~2s once the esbuild toolchain is installed) removes the race instead of hoping to
// win it; build-clode-main.test.cjs still re-derives it for real and is unaffected by
// finding it already fresh. A STALE pair is rebuilt too: `clode build naude` from a checkout
// refuses a naude-entry bundle older than libexec (clode-build's staleLibexecSource), so a tree
// edited since its last build-clode-main would otherwise fail every checkout naude test.
const NAUDE_BUNDLE = path.join('build', 'bundle', 'naude-entry.bundle.cjs');
const MAIN_BUNDLE = path.join('build', 'bundle', 'clode-main.bundle.cjs');
const { staleLibexecSource } = require('../libexec/clode-build.cjs');
if (!fs.existsSync(NAUDE_BUNDLE) || !fs.existsSync(MAIN_BUNDLE)
  || staleLibexecSource(NAUDE_BUNDLE, path.join(ROOT, 'libexec'))
  || staleLibexecSource(MAIN_BUNDLE, path.join(ROOT, 'libexec'))) {
  console.error('run: pre-building build/bundle/*.bundle.cjs (node scripts/build-clode-main.mjs) ...');
  execFileSync(process.execPath, [path.join('scripts', 'build-clode-main.mjs')], { stdio: 'inherit' });
}

// Hermetic guard (pure node; required in-process). Watch the real dirs a test must never touch.
const guard = require('./hermetic-guard.cjs');
const tree = require('./tree-guard.cjs');
const worktreesProof = require('./worktrees-proof.cjs');
const { resolveAllowList, homeDerivedWriters } = require('./allow-list.cjs');
// the REAL home's dirs: the suite runs under its own (above), and these are what it must never touch
const home = realHome().HOME;
const dataBase = process.env.XDG_DATA_HOME || path.join(home, '.local', 'share');
const cacheBase = process.env.XDG_CACHE_HOME || path.join(home, '.cache');
const REAL_STORE = path.join(dataBase, 'clode');
// The repo's OWN build/ dir used to be watched here too (ignoring only the `bundle`
// sub-corner) — it is now covered instead by the whole-checkout tree-immutability gate
// below, which allows only build/bundle and build/clode-* (the sanctioned copy-back
// targets — narrowed off a bare 'build' in Finding 3, so build/toolchain or build/tjs
// REAPPEARING there is caught, not waved through). Keeping both would just watch the
// same directory twice under two different exclusion shapes. What remains here is
// EXTERNAL real state a test must never touch, which the whole-checkout gate (rooted
// at ROOT) cannot see at all.
//
// Every exclusion below is a RECORD ({ pattern, because, provenBy }), resolved through
// allow-list.cjs, not a bare string — a bare string can only be REPORTED on, never
// independently checked, which is how REAL_STORE/build-trace.jsonl got exempted in
// phase 2's Task 3 BEFORE the writer it exempts existed: from the moment the writer
// landed, every leak into that file was pre-authorised, silently, because we had told
// the guard to be silent about it. A record that can't prove its own exemption is a
// FINDING, and resolveAllowList DROPS it rather than applying it anyway — see
// test/allow-list.test.cjs.
//
// A dropped finding is fatal ONLY when dropping it actually changes what the guard
// watches — i.e. the pattern matches something that exists on disk under `root` right
// now, so the guard newly starts watching a real path with no proven exemption behind
// it (the `docs` entry's shape: EXISTS, provable-or-not, and silencing the guard on it
// is exactly the leak this machinery exists to catch). When the pattern matches nothing
// under `root` (e.g. `.superpowers` on a CI runner, where no plan workspace has ever
// existed), dropping the exemption changes NO behaviour at all: the guard was always
// going to see nothing there either way. Failing the whole run for a wholly vacuous
// drop was the bug — this is the actual defect that shipped, not a proof being
// weakened: an entry that fails to prove itself is STILL dropped either way; only
// whether that drop is fatal now depends on whether it would have hidden anything.
function resolveOrDie(entries, label, root) {
  const { patterns, findings } = resolveAllowList(entries);
  if (!findings.length) return patterns;
  const kept = new Set(patterns);
  const fatal = [];
  const vacuous = [];
  for (const entry of entries) {
    const pattern = entry && entry.pattern;
    if (typeof pattern !== 'string' || kept.has(pattern)) continue;
    const finding = findings.find((f) => f.startsWith(`${pattern}: `));
    if (!finding) continue; // shouldn't happen — every dropped entry produced exactly one finding
    if (tree.patternExists(root, pattern)) fatal.push(finding);
    else vacuous.push(finding);
  }
  if (vacuous.length) {
    console.error(`run: ${label} allow-list entry(ies) failed to prove themselves — dropped as `
      + 'VACUOUS (the pattern matches nothing on disk, so dropping the exemption changes no '
      + 'behaviour):');
    for (const v of vacuous) console.error(`    ${v}`);
  }
  if (fatal.length) {
    console.error(`run: ${label} allow-list entry(ies) failed to prove themselves — dropped, not `
      + 'applied, and the pattern matches something that EXISTS on disk (dropping it changes what '
      + 'the guard watches):');
    for (const f of fatal) console.error(`    ${f}`);
    process.exit(2);
  }
  return patterns;
}

// Every *.cjs/*.mjs file under the given top-level dirs (recursively — libexec/ and
// scripts/ both nest subdirs, e.g. libexec/node-shim/, scripts/lib/), relative to ROOT.
// Reuses tree.walk (already required above) instead of a second hand-rolled recursive
// walker, and its `fsm` param so a provenBy can inject a fake tree for testing.
function listSourceFiles(dirs, fsm) {
  const out = [];
  for (const d of dirs) {
    const abs = path.join(ROOT, d);
    for (const rel of tree.walk(abs, { fsm }).keys()) {
      if (/\.(cjs|mjs)$/.test(rel)) out.push(path.join(abs, rel));
    }
  }
  return out;
}
const WRITE_FNS = ['writeFileSync', 'symlinkSync', 'copyFileSync', 'cpSync', 'renameSync', 'appendFileSync'];

const CACHE_CLODE_ALLOW = [
  {
    pattern: 'tjs-vendor',
    because: 'test/tjs-darwin-poll-fixup.test.cjs runs `node scripts/build-tjs.cjs '
      + '--source-only` ON PURPOSE — its own header says it "resets the shared vendor '
      + 'checkout to pristine and re-applies every patch + fixup". Rewriting '
      + 'tjs-vendor/txiki.js IS that test, not a violation of it.',
    provenBy: () => {
      const p = path.join(ROOT, 'test', 'tjs-darwin-poll-fixup.test.cjs');
      return fs.existsSync(p) && fs.readFileSync(p, 'utf8').includes('--source-only');
    },
  },
  {
    pattern: 'scratch',
    because: "build-scratch.cjs's scratchCandidates() names <cacheBase>/clode/scratch as "
      + 'the last-resort allocator candidate — the one that gets used on exactly the '
      + 'machines that need it (a hardened guest, a noexec /tmp, or no TMPDIR at all). '
      + 'Without this, a suite run on such a machine would report a HERMETICITY '
      + 'VIOLATION for the allocator doing precisely what this phase told it to do — '
      + 'silent today only because TMPDIR wins the candidate race on every box that has '
      + 'run this suite so far.',
    provenBy: () => {
      const p = path.join(ROOT, 'scripts', 'build-scratch.cjs');
      return fs.existsSync(p) && fs.readFileSync(p, 'utf8').includes("'clode', 'scratch'");
    },
  },
];
// REAL_STORE itself carries NO exclusion: phase 2's central CLODE_STATE_ROOT (set once,
// above) means nothing legitimately appends to the real store during a suite run — including
// clode-paths.cjs's traceLog(), which resolves through clodeDataDir() and therefore
// honors CLODE_STATE_ROOT like every other state path. A leak here is real and must
// fail loud, not be waved through by an exemption written before its writer existed.
const LOCAL_BIN_ALLOW = [
  {
    pattern: 'claude',
    because: 'the REAL ~/.local/bin/claude is owned by the OPERATOR\'S OWN native Claude Code '
      + 'launcher, which auto-updates on its own schedule, independent of anything this repo '
      + 'does — observed directly: this box\'s native install went 2.1.260 (2026-09-03 19:58) '
      + '-> 2.1.261 (2026-09-04 16:08:18) DURING a full suite run, re-pointing the symlink '
      + 'mid-run (mtime 16:27) and tripping a HERMETICITY VIOLATION that named no leak in this '
      + 'repo\'s code — a red carrying no information about us. Since f97265ce (2026-12-19, '
      + '"clode is the claude launcher") clode DOES write that path (`clode install`, '
      + 'libexec/clode-launcher.cjs), but it resolves it from the home it runs under, and the '
      + 'suite runs under its own (test/suite-home.cjs): a clode write during the run lands in '
      + 'the suite\'s home, so a change to the REAL one is still the operator\'s updater, not us.',
    provenBy: (fsm) => {
      // Two halves, both required. (1) Every writer of the path resolves it from the home:
      // sourceContainsWrite's literal heuristic finds the writers in libexec/ and scripts/
      // (a file calling one of WRITE_FNS and spelling '.local', 'bin', 'claude'; see its
      // header in allow-list.cjs for what it misses), and homeDerivedWriters requires each
      // to build the path on os.homedir()/HOME or clode-paths' homeDir — a writer built on
      // a constant or the real home's saved value, or one the scan cannot read, drops this
      // exemption. (2) The suite really runs under a home of its own (HOME and
      // os.homedir() both differ from the saved real home), so "from the home" means the
      // suite's. Either half false: the exemption drops and the guard watches the path.
      const files = listSourceFiles(['libexec', 'scripts'], fsm);
      const { offenders } = homeDerivedWriters(files, {
        writeFns: WRITE_FNS,
        pathLiterals: ["'.local'", "'bin'", "'claude'"],
        fsm,
      });
      return offenders.length === 0 && suiteHomeIsRedirected();
    },
  },
];
const GUARD_WATCH = [
  REAL_STORE,
  {
    path: path.join(cacheBase, 'clode'),
    ignore: resolveOrDie(CACHE_CLODE_ALLOW, 'GUARD_WATCH cache/clode', path.join(cacheBase, 'clode')),
  },
  {
    path: path.join(home, '.local', 'bin'),
    ignore: resolveOrDie(LOCAL_BIN_ALLOW, 'GUARD_WATCH .local/bin', path.join(home, '.local', 'bin')),
  },
];
if (guard.preflight(REAL_STORE).length) {
  console.error(`run: REAL store contaminated with *-clode-test deps under ${REAL_STORE}`);
  process.exit(2);
}
const before = guard.snapshot(GUARD_WATCH);

// Whole-checkout tree-immutability gate (Task 8): the property under test is "a
// build/test writes nothing into the source tree", and watching only the directory
// we happen to expect writes in (as GUARD_WATCH's old build/ entry did) is how a
// guard ends up structurally unable to fail anywhere else. This walks the ENTIRE
// checkout — libexec/, scripts/, deps/, spike/, everything — not just build/.
//
// Every TREE_ALLOW entry is an intentional, individually-justified exception; an
// unexplained entry here is exactly the exempt-by-name pattern this phase exists to
// remove, so a reviewer must be able to tell an intentional exclusion from a
// swept-under-the-rug one without archaeology (`tree` itself is required once, above,
// alongside the other guard modules):
// Every TREE_ALLOW entry is a RECORD ({ pattern, because, provenBy }) resolved through
// allow-list.cjs, not a bare string — an unexplained or unprovable entry here is exactly
// the exempt-by-name pattern this phase exists to remove, so a reviewer must be able to
// tell an intentional exclusion from a swept-under-the-rug one without archaeology, and
// resolveOrDie (defined above) refuses to run at all if one can't prove itself.
const TREE_ALLOW_ENTRIES = [
  {
    pattern: '.git',
    because: 'git refreshes its own index on plain read-only commands (status, diff, log); '
      + 'that is git doing its job, not a test/build writing into the checkout.',
    provenBy: () => fs.existsSync(path.join(ROOT, '.git')),
  },
  {
    pattern: 'build/bundle',
    because: "The sanctioned copy-back target for a FINISHED, shippable artifact — see "
      + "scripts/platform-tag.cjs's file header and artifactDir(): \"if it's in "
      + "build/clode-*, it's shippable\" is the whole contract that dir exists to serve. "
      + 'Everything else that used to live under build/ (the toolchain cache, the tjs '
      + 'engine template, the harness) is SCRATCH and has moved off through buildPath() '
      + 'as of this task — build/ now holds only artifact dirs (and build/bundle, the '
      + 'platform-independent esbuilt bundle scripts/build-clode-main.mjs declares as its '
      + 'own documented output dir).',
    provenBy: () => {
      const p = path.join(ROOT, 'scripts', 'build-clode-main.mjs');
      return fs.existsSync(p) && fs.readFileSync(p, 'utf8').includes("'build', 'bundle'");
    },
  },
  {
    pattern: 'build/clode-*',
    because: "Named ONLY the two shapes that are actually real outputs on disk (Finding 3): "
      + "build/clode-* (one dir per host/version — artifactName()'s local shape, or CI's "
      + "CLODE_ASSET_NAME override, both always prefixed 'clode-', see canonical-name.cjs's "
      + 'assetName()) and build/bundle (the unkeyed esbuilt bundle). A bare \'build\' here '
      + "was blind to build/toolchain/ or build/tjs/ REAPPEARING — a regression of THIS "
      + "PHASE'S OWN migration off of them, which is the single thing this gate most ought "
      + 'to catch. naude/quaude are NOT separate top-level build/ dirs — they are files '
      + "INSIDE a build/clode-*/ artifact dir (seaOut()), already covered by this entry.",
    provenBy: () => typeof require('../scripts/platform-tag.cjs').artifactDir === 'function',
  },
  {
    pattern: 'node_modules',
    because: 'A developer/editor-tooling install target (this project ships zero runtime '
      + 'dependencies — see the repo\'s "Zero dependencies" doctrine — so clode itself never '
      + 'populates a root node_modules/, but the directory is gitignored and excluded here '
      + 'defensively so an incidental local `npm install` for tooling never trips the gate).',
    // I4 (coordinator, whole-branch review, 2026-09-04): was `() => true` — the exact
    // property the `docs` entry was deleted as CRITICAL for, earlier in this phase
    // (see the note below), and allow-list.cjs now REJECTS a literal always-true stub
    // outright. Proves the actual claim ("zero runtime deps") against package.json
    // itself, right now: if a dependency is ever declared, this drops, and the gate
    // starts watching node_modules for real — a deliberate decision at that point, not
    // a promise nobody re-checks.
    provenBy: () => {
      const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
      const declared = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      return Object.keys(declared).length === 0;
    },
  },
  {
    pattern: '.superpowers',
    because: 'Scratch for the plan-execution machinery: reports and ledger entries under '
      + '.superpowers/sdd/. It hides from git via a self-planted .superpowers/sdd/.gitignore '
      + 'containing `*` — worth knowing, because `git check-ignore` on the top directory '
      + 'reports NOT ignored and the mechanism is otherwise unguessable. This gate walks the '
      + 'FILESYSTEM, not git, so the entry is required whenever a plan is being executed, and '
      + 'a plan can be executed at any time — it is a standing exception, not a temporary '
      + 'one. Moving the workspace out of the checkout would desync the tooling\'s own '
      + 'scripts from where they read and write it.',
    provenBy: () => fs.existsSync(path.join(ROOT, '.superpowers')),
  },
  {
    pattern: 'test/.harness',
    because: 'The PTY/TUI native-addon test-harness cache. harnessDir() itself resolves '
      + 'through buildPath() (out of the checkout), so a fresh install no longer lands here '
      + '— but this directory predates that move and may still exist on disk (gitignored) '
      + "from before it, on any box that ran the suite pre-migration. Excluded so the gate's "
      + 'verdict never depends on whether that leftover directory happens to be present.',
    // I4 (coordinator, whole-branch review, 2026-09-04): was `() => true` — same
    // rejected-elsewhere property as the node_modules entry above. Proves the actual
    // claim against CURRENT code, not a promise: harnessDir() (scripts/platform-tag.cjs)
    // must resolve OUTSIDE the checkout right now (build-scratch.cjs's
    // isInsideCheckout()) — the same fact test/build-scratch.test.cjs's own
    // "toolchainDir/tjsDir/harnessDir no longer live in the checkout" test asserts. If a
    // future change ever moves harnessDir() back into the checkout, this drops and the
    // gate starts watching test/.harness for real, instead of the claim quietly going
    // stale.
    provenBy: () => {
      const { harnessDir } = require('../scripts/platform-tag.cjs');
      const { isInsideCheckout } = require('../scripts/build-scratch.cjs');
      return !isInsideCheckout(harnessDir(ROOT));
    },
  },
  {
    pattern: '.claude/worktrees',
    because: 'Other git WORKTREES of this repository: Claude Code agents check their own '
      + 'branches out here (`git worktree add`), and an agent working there edits its own '
      + 'checkout while this suite runs. That is another checkout being written by its owner, '
      + 'not this suite writing into this one; on 2026-11-18 two live agent worktrees here '
      + 'turned a clean run into exit 2 (tool-coverage-gates.test.cjs and forced-win32 files, '
      + 'edited on their own branches). git ignores the directory (.git/info/exclude).',
    // Proves the claim, not the directory (test/worktrees-proof.cjs): EVERY entry under
    // .claude/worktrees is a real directory (not a symlink) that `git worktree list`
    // registers for THIS repository, other than the checkout itself (or the AppleDouble
    // sidecar an NFS share plants beside it). A registered worktree whose directory is gone
    // (prunable) proves nothing and is named, but does not make the run fatal. The proof is
    // checked AGAIN after the suite, against the names recorded here (WORKTREES_BEFORE
    // below): a pattern ignored by both tree walks would otherwise hide anything the suite
    // itself creates there.
    provenBy: () => {
      // Absent: the entry is vacuous and dropped (resolveOrDie), with nothing to say here.
      if (!fs.existsSync(path.join(ROOT, '.claude', 'worktrees'))) return false;
      const r = worktreesProof.proveWorktreesOnDisk(ROOT);
      for (const n of r.notes) console.error(`run: .claude/worktrees: ${n}`);
      for (const f of r.findings) console.error(`run: .claude/worktrees not excluded: ${f}`);
      return r.proven;
    },
  },
  // 'docs' was considered and DELIBERATELY NOT added here (round 1 of this task added
  // it, then reverted it — see BACKLOG.md/task-5-report.md, 2026-09-04). It has the
  // exact build-trace.jsonl shape this task exists to eliminate: no writer under
  // docs/ ever runs during a suite (grep across test/, libexec/, scripts/ turns up
  // only prose mentioning the path in comments, never a write), its `because` argued
  // from a hypothetical ("a plan might be written mid-run"), and its `provenBy` could
  // only prove the directory exists — which it always will, so it could never drop.
  // An exemption for a writer that doesn't exist, with a proof that can't fail, is an
  // exemption that's already lying before the first suite run. If a plan is ever
  // authored into docs/ while this suite is running, the resulting tree-immutability
  // violation is CORRECT — the fix is to not write there mid-run, not to re-add this.
];
const TREE_ALLOW = resolveOrDie(TREE_ALLOW_ENTRIES, 'TREE_ALLOW', ROOT);
const treeBefore = tree.walk(ROOT, { ignore: TREE_ALLOW });
// The worktree exclusion's proof, as it stood before the suite; re-proven after it.
const WORKTREES_BEFORE = TREE_ALLOW.includes('.claude/worktrees') ? worktreesProof.proveWorktreesOnDisk(ROOT) : null;

// Run the node tests: discover test/**/*.test.cjs (no shell glob) and run under THIS
// node. Recurses into subdirectories so test/fidelity/ is GATED like everything else —
// it was silently unreachable while the RECIPE audit reported its rows as guarded,
// which is precisely the "we ship it, so CI gates it" rule being violated in the dark.
// Exclude dotfiles (leading '.') to match the POSIX glob's default — e.g. gitignored
// AppleDouble `._*.test.cjs` sidecars must NOT be picked up as test modules — and
// dot-directories (test/.harness) for the same reason.
function discoverTests(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') out.push(...discoverTests(p)); }
    else if (e.name.endsWith('.test.cjs')) out.push(p);
  }
  return out;
}
const files = ONLY.length ? ONLY : discoverTests('test').sort();

// Discovery floor: zero files means the glob/path logic itself regressed (e.g. a
// `discoverTests` bug, or test/ moved) — spawning bare `node --test` with no file
// args would silently fall back to Node's OWN default test-file discovery instead
// of failing, masking exactly the kind of regression this check exists to catch.
// Distinct message from "tests failed" on purpose (see the floor check below).
if (files.length === 0) {
  console.error('run: test discovery found ZERO files under test/**/*.test.cjs — this is a '
    + 'DISCOVERY regression (a glob/path bug), not "no tests to run". Fix discoverTests() '
    + 'or the test/ layout before trusting any exit code from this runner.');
  process.exit(2);
}

// EVIDENCE floor (as opposed to every other ratchet in this repo, which checks
// SHAPE): tonight `npm test` exited 126 having run ZERO tests — an asdf Node pin
// Renovate had bumped wasn't installed locally, so `node --test ...` itself never
// executed a single test — and that superficially read as success because nothing
// downstream checked the COUNT, only glanced at "did it blow up". A suite that
// never ran must be exactly as loud as a suite that failed, and the message must
// say WHICH one happened — silently treating "nothing ran" as "nothing failed" is
// the bug. Ask Node's own test-reporter for a parseable summary (a 2nd `tap`
// reporter writing to a tmp file) alongside the SAME reporter+destination Node
// would have picked with plain `stdio:'inherit'` (spec on a TTY, tap otherwise) —
// so a human sees byte-identical output to before, and we additionally get a
// `# tests N` line to floor-check without changing what anyone sees on a healthy
// run.
const tapCopy = path.join(os.tmpdir(), `clode-test-run-${process.pid}.tap`);
// THE PER-FILE WALL-CLOCK LIMIT (test/file-watchdog.cjs): node --test hands this --require to each per-file process,
// where it arms a timer that names the file and exits 1 at its limit. A file that never finishes is a named red, never
// a silent wait (the 9h40m hang of 2026-11-19). Both passes below carry it.
const WATCHDOG = path.join(HERE, 'file-watchdog-preload.cjs');
// CRASH EVIDENCE (test/run-crashes.cjs): each test-file process writes node's diagnostic report on a fatal error into
// the run root, and a file that dies of a signal is named with what evidence exists, kept outside the root.
const runCrashes = require('./run-crashes.cjs');
const DIAG_DIR = path.join(RUN_TMP, 'diagnostics');
const DIAG_ARGS = ['--report-on-fatalerror', `--report-directory=${DIAG_DIR}`, '--report-compact'];
const keepCrashEvidence = (tap, since) => {
  let kept = [];
  try { kept = runCrashes.keepCrashes(tap, { original: ORIGINAL_TMP, diagDir: DIAG_DIR, since, home: (realHome() || {}).HOME }); }
  catch (e) { console.error(`run: a test file died of a signal, and keeping its evidence failed: ${e.message}`); return 1; }
  for (const l of runCrashes.crashLines(kept)) console.error(l);
  return kept.length ? 1 : 0;
};
// THE GATE LIST (observability plan Task 5): with CLODE_GATES_REPORT=<dir>, a third reporter
// (test/cell-reporter.mjs) writes one JSON line per finished test to <dir>/suite.jsonl. CI's suite
// job uploads that dir, and test/gates-ran-in-ci.test.cjs holds the job to the gates
// test/ci-gates.cjs says it must run: a gate that skipped here is then named, not counted.
const gatesReport = process.env.CLODE_GATES_REPORT
  ? (fs.mkdirSync(process.env.CLODE_GATES_REPORT, { recursive: true }),
  // A file URL, not a path: node imports a custom reporter, and a Windows path (D:\...) is not an
  // import specifier.
  ['--test-reporter', pathToFileURL(path.join(HERE, 'cell-reporter.mjs')).href,
    '--test-reporter-destination', path.join(process.env.CLODE_GATES_REPORT, 'suite.jsonl')])
  : [];
const mainSince = Date.now();
// GitHub Actions annotations a test raised (test/gha-annotate.cjs): the TAP reporter would bury them behind "# ", so
// they are collected here and printed raw after the run, where GitHub reads them.
const GHA_ANNOTATIONS = path.join(RUN_TMP || os.tmpdir(), `gha-annotations-${process.pid}.txt`);
process.env.CLODE_GHA_ANNOTATIONS = GHA_ANNOTATIONS;
const res = spawnSync(process.execPath, [
  ...DIAG_ARGS,
  '--require', WATCHDOG,
  '--require', FILE_TMPDIR,
  '--test',
  '--test-reporter', process.stdout.isTTY ? 'spec' : 'tap',
  '--test-reporter-destination', 'stdout',
  '--test-reporter', 'tap',
  '--test-reporter-destination', tapCopy,
  ...gatesReport,
  ...files,
], { stdio: 'inherit' });
let fails = res.status === 0 ? 0 : 1;
try { process.stdout.write(fs.readFileSync(GHA_ANNOTATIONS, 'utf8')); fs.unlinkSync(GHA_ANNOTATIONS); } catch { /* none raised */ }

let tapText = null;
try { tapText = fs.readFileSync(tapCopy, 'utf8'); } catch { /* runner never wrote it — handled below */ }
finally { try { fs.unlinkSync(tapCopy); } catch { /* best-effort cleanup */ } }
if (tapText && keepCrashEvidence(tapText, mainSince)) fails = 1;
const testsRan = tapText ? tapText.match(/^# tests (\d+)/m) : null;
if (!testsRan) {
  console.error('run: could not read a test-run summary at all (no "# tests N" from node:test) — '
    + 'the runner may not have executed ANYTHING. Treating this as a hard failure, not a pass.');
  fails = 1;
} else if (Number(testsRan[1]) === 0) {
  console.error(`run: ZERO tests executed (discovered ${files.length} file(s) to run) — this is `
    + `a "nothing ran" failure, NOT the same thing as "tests failed" and NOT a pass. Check that `
    + `\`node\` (${process.execPath}) actually runs and that node:test can load these files — `
    + `e.g. an unbuilt asdf/nvm pin bump can make the whole invocation silently no-op.`);
  fails = 1;
}
// A file that reported no tests of its own is red BY NAME: node --test stands in for it with a PASSING "ok - <file>"
// when it registers none, exits early, or dies before reporting, so neither the exit status nor "# tests N" sees it.
const { silentFiles } = require('./forced-win32.cjs');
if (tapText) {
  for (const f of silentFiles(files, tapText)) {
    console.error(`run: ${f} reported NO tests of its own (it registered none, exited early, or died before reporting)`);
    fails = 1;
  }
}

// ---------------------------------------------------------------------------
// THE FORCED-WIN32 SECOND PASS.
//
// A cheap re-run of the platform-sensitive, fixture-only test files with
// `process.platform` forced to 'win32' — real execution, nothing stubbed, no test file
// edited. It exists because four consecutive rounds of Windows-only CI failures were
// POSIX assumptions in TEST code, each costing a ~2-hour cycle to discover, and because
// a static lint for them was measured and rejected. test/forced-win32.cjs carries the
// whole argument: how the set is DERIVED (never listed), what the pass catches, and —
// read that part before quoting a green run — the things it structurally cannot catch,
// starting with path separators. It is NOT Windows coverage.
//
// WHY IT RUNS HERE, ON EVERY `npm test`, rather than as its own npm script or CI job:
// measured at 3.0s / 122 tests over the derived set against a multi-minute suite, far below
// the cost of remembering to run it. This repo has been bitten by gates that existed but
// never ran; the cheapest way for this one not to join them is to have no separate
// invocation at all. It also inherits the whole environment this runner has already
// built (CLODE_NODE, CLODE_STATE_ROOT, the offline gate, the hermeticity snapshot), so
// it is covered by the same postflight guards as the main pass.
{
  const { forcedWin32Files, PRELOAD } = require('./forced-win32.cjs');
  const forcedFiles = forcedWin32Files(files);
  if (forcedFiles.length === 0 && ONLY.length) {
    console.error('run: forced-win32 pass: none of the named file(s) is platform-sensitive and fixture-only; not run');
  } else if (forcedFiles.length === 0) {
    console.error('run: the forced-win32 pass derived ZERO files from '
      + `${files.length} discovered test file(s) — that is a derivation regression in `
      + 'test/forced-win32.cjs, not "nothing to check". A pass over no files is a gate '
      + 'that cannot fail.');
    fails = 1;
  } else {
    const winTap = path.join(os.tmpdir(), `clode-test-win32-${process.pid}.tap`);
    const winSince = Date.now();
    const res2 = spawnSync(process.execPath, [
      ...DIAG_ARGS,
      '--require', WATCHDOG,
      '--require', FILE_TMPDIR,
      '--test',
      '--test-reporter', 'tap',
      '--test-reporter-destination', winTap,
      ...forcedFiles,
    ], {
      stdio: ['ignore', 'ignore', 'inherit'],
      env: {
        ...process.env,
        NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --require ${PRELOAD}`.trim(),
      },
    });
    let winTapText = null;
    try { winTapText = fs.readFileSync(winTap, 'utf8'); } catch { /* handled below */ }
    finally { try { fs.unlinkSync(winTap); } catch { /* best-effort */ } }
    if (winTapText && keepCrashEvidence(winTapText, winSince)) fails = 1;
    const ran = winTapText ? winTapText.match(/^# tests (\d+)/m) : null;
    // A file that reported no tests of its own (it registered none, exited early, or died before reporting) is red BY
    // NAME: node --test counts its stand-in as a passing test, so '# tests N' alone cannot see it (forced-win32.cjs).
    const silent = winTapText ? silentFiles(forcedFiles, winTapText) : forcedFiles;
    for (const f of silent) {
      console.error(`run: forced-win32: ${f} reported NO tests of its own (it registered none, exited early, or died before reporting)`);
    }
    if (res2.status === 0 && ran && Number(ran[1]) > 0 && silent.length === 0) {
      console.error(`run: forced-win32 pass OK — ${ran[1]} test(s) over `
        + `${forcedFiles.length} platform-sensitive fixture-only file(s). This is a `
        + 'pre-filter, NOT Windows coverage (see test/forced-win32.cjs).');
    } else {
      console.error('run: FORCED-WIN32 PASS FAILED — one or more test files assume a POSIX '
        + 'platform. These are the failures a Windows runner would report hours from now; '
        + 'reproduce one with `node test/forced-win32.cjs --run <file>`:');
      if (winTapText) for (const line of winTapText.split(/\r?\n/)) {
        if (/^\s*(not ok|# (tests|pass|fail|skipped))/.test(line)) console.error(`    ${line}`);
      } else console.error('    (no TAP output — the second `node --test` did not run at all)');
      fails = 1;
    }
  }
}

// Postflight: no watched real dir changed, and the store still has no fake deps.
//
// DEV-BOX BLIND SPOT (cost a CI round-trip 2026-08-01, worth knowing before you
// trust a green local run): the sharpest violation this catches is
// `ABSENT -> created` on ~/.local/share/clode — and it can only catch that where
// the store does NOT already exist. On any machine that has ever run clode the
// store IS there, so a test that provisions into it (e.g. calling the real
// provision(), which caches a resolved host tool there) changes nothing
// detectable and passes locally, then fails every fresh CI runner.
// Reproduce the CI condition before blaming CI:
//     HOME=$(mktemp -d) npm test
// then check the store did not appear:
//     ls -d "$HOME/.local/share/clode"
// (Unrelated fallout to expect from a fake HOME: the poll-backend fixup tests
// need the cached txiki tree and will fail; that is the harness, not your change.)
// The durable fix in a test is to INJECT the tool (see the `gunzip` injections in
// test/clode-templates.test.cjs and test/templates-blob-pack.test.cjs), never to
// widen the guard.
const after = guard.snapshot(GUARD_WATCH);
const changed = guard.diffSnapshots(before, after);
if (changed.length) {
  console.error('HERMETICITY VIOLATION — a test changed a real dir:');
  for (const c of changed) console.error('    ' + c);
  fails = 1;
}
if (guard.preflight(REAL_STORE).length) {
  console.error('HERMETICITY VIOLATION — a test seeded *-clode-test deps into the real store');
  fails = 1;
}

// Whole-checkout tree-immutability gate, after: anything created/modified/deleted
// under ROOT outside TREE_ALLOW is a build/test writing where the phase-1 property
// says it must not. Distinct exit code (2) from a plain test failure (1) so CI and a
// human glancing at `echo $?` can tell "the checkout got dirty" apart from "a test
// assertion failed" without re-reading the log.
const treeChanged = tree.diff(treeBefore, tree.walk(ROOT, { ignore: TREE_ALLOW }));
// The .claude/worktrees exclusion stands only if its proof still holds AFTER the suite and the
// entries there are the ones proven before it: a worktree (or anything) the suite created
// there is the suite writing into the checkout.
if (WORKTREES_BEFORE) {
  const wt = worktreesProof.compareRuns(WORKTREES_BEFORE, worktreesProof.proveWorktreesOnDisk(ROOT));
  if (wt.length) {
    console.error('run: the suite WROTE INTO THE CHECKOUT under .claude/worktrees (excluded only while proven):');
    for (const f of wt) console.error(`  ${f}`);
    process.exitCode = 2;
  }
}
if (treeChanged.length) {
  console.error('run: the suite WROTE INTO THE CHECKOUT — a build/test must not:');
  for (const c of treeChanged.slice(0, 40)) console.error(`  ${c.kind} ${c.path}`);
  if (treeChanged.length > 40) console.error(`  … and ${treeChanged.length - 40} more`);
  process.exitCode = 2;
}

// Print the environment stamp WITH the verdict, on both the pass and fail paths — a
// stamp printed only at startup scrolls off before a multi-minute run's verdict prints,
// so the two are never quoted together. This is the exact defect that let two agents
// disagree about a baseline on identical commits for an afternoon (see
// test/environment-stamp.cjs's header). Best-effort fields: a value this process cannot
// determine reads as `unknown`, never omitted (environmentStamp's own contract).
{
  const { environmentStamp } = require('./environment-stamp.cjs');
  const { pinnedVersion } = require('./provider-resolve.cjs');
  let providerCarve = null;
  if (process.env.CLODE_PROVIDER_BIN) {
    try {
      providerCarve = require('../libexec/extract-claude-js.cjs')
        .providerPlatformOf(process.env.CLODE_PROVIDER_BIN);
    } catch { /* unreadable binary: stays unknown */ }
  }
  console.error(environmentStamp({
    execPath: process.execPath,
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    osRelease: os.release(),
    pin: pinnedVersion(),
    providerCarve,
    engine: process.env.CLODE_TJS || null,
    // DERIVED, not a hand-maintained list of "the gates we know about today" — every
    // `CLODE_*` variable actually set, whatever it is. A fixed list goes stale the
    // moment a new gate (CLODE_LIVE_ONLINE, CLODE_LIVE_ROUNDTRIP, CLODE_NAUDE_SMOKE, the
    // next one nobody has added yet) is introduced, and a stamp built from a stale list
    // prints IDENTICALLY for two runs that exercised different code — an offline run
    // and a real-network CLODE_LIVE_ONLINE=1 run looked the same before this. Which
    // VALUES actually print (an ALLOW-list of known-safe names, everything else as
    // NAME=<set>) is decided inside environmentStamp itself, not here, so every caller
    // of it gets the same safety default for free.
    gates: Object.fromEntries(
      Object.keys(process.env).filter((k) => k.startsWith('CLODE_') && process.env[k])
        .map((k) => [k, process.env[k]])),
  }));
}
// THE RUN LEAVES NOTHING BEHIND (test/run-tmp.cjs). The per-run root goes (the suite home with it), opened up first;
// a refusal names each entry. Then each entry that appeared in the ORIGINAL temp dir during the run is a named not ok
// by prefix and count, or, when another live run overlapped this one, an UNATTRIBUTABLE warning naming its pid.
// Its controls are test/run-tmp.test.cjs's planted leaks, judged by these same functions.
{
  const overlaps = runTmpRuns.overlapPids(OVERLAP_LOG, ROOT_PARENTS);
  try { overlapWatch.kill(); } catch { /* already gone */ }
  const e = removeRunTmp();
  if (e) { console.error(`not ok - ${e.message}`); fails = 1; }
  const found = runTmp.leaks(ORIGINAL_BEFORE, runTmp.snapshot(ORIGINAL_TMP), { prefixes: runTmp.repoPrefixes(ROOT) });
  const verdict = runTmp.leakVerdict(found, ORIGINAL_TMP, overlaps);
  for (const line of verdict.lines) console.error(line);
  if (verdict.fail) fails = 1;
  if (!found.length) console.error(`run: the suite left nothing in ${ORIGINAL_TMP} (its temp files were under ${RUN_TMP}, now removed)`);
  if (CLAUDE_SHARED) {
    const turns = runTmp.turnLeaks(CLAUDE_SHARED_BEFORE, listOrEmpty(CLAUDE_SHARED), RUN_TMP);
    const tv = runTmp.turnLeakVerdict(turns, CLAUDE_SHARED);
    for (const line of tv.lines) console.error(line);
    if (tv.fail) fails = 1;
    // judged, then removed: they are this run's, named for its root
    for (const name of turns) fs.rmSync(path.join(CLAUDE_SHARED, name), { recursive: true, force: true });
  }
  console.error(runTmp.stableLine(runTmp.stableSizes(ORIGINAL_TMP), ORIGINAL_TMP));
}
process.exit(process.exitCode === 2 ? 2 : (fails ? 1 : 0));
