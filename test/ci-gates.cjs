'use strict';
// THE CI GATE MANIFEST: which CI job must RUN which gate (observability plan Task 5).
//
// WHY. A gate that skips is indistinguishable from a gate that passed unless something says, by
// NAME, that it had to run. Each CI job used to say that with a skip COUNT at most (node-shim-oracle
// "exactly 2", linux-x64-pty "0" per step): a count names nothing, so a skip that replaced another
// skip, or a gate that quietly moved out of every job, read the same as a pass. This file is the one
// place that names it, and test/ci/gates-ran-in-ci.test.cjs holds CI to it:
//
//   ci-gate-placement (every suite run)   this manifest agrees with the tree and the workflows:
//                                          every name is a registered gate, every job exists and
//                                          uploads its gate list, every placed file is one its job
//                                          runs, and every CI job that runs a gate file is declared.
//   gates-ran-in-ci   (CI's gates-ran-in-ci job, over every job's uploaded gate list)
//                                          every gate a job must run PASSED there, by name; a skip,
//                                          a failure, a gate that never appeared, or a job that
//                                          uploaded no gate list at all, is a finding.
//   skipped-everywhere (the same job and lists) every test that NO job ran is skipped for a reason registered in
//                                          test/skip-classes.cjs.
//
// A GATE is a guard registered through test/guard.cjs's defineGuard (its node:test case is
// `guard gate: <name>`), the registry being the source of truth for the universe; plus the named
// gate FILES below, whose every test the job accounts for (the files linux-x64-pty and its siblings
// used to account for by skip count).
//
// THE DEFAULT IS THE SUITE. test/run.mjs runs every test file, so every suite row (scripts/ci/suite-rows.cjs: ubuntu,
// windows, macOS, and musl in an Alpine container) must run, and pass, EVERY registered gate, except:
//   PLACED  a gate a suite row cannot run, and the job(s) that must run it instead (with why);
//   EXEMPT  a gate no CI job runs, by name, with the measured reason (or the BACKLOG entry).
// A new gate is therefore declared the moment it is registered: if it skips in the suite it is
// named there until someone places it where it can run, or exempts it.
//
// Records are what test/cell-reporter.mjs writes ({ type, file, name, skip, todo }), one dir per job:
// the aggregator downloads every `gates-ran-<job id>` artifact into CLODE_GATES_RAN.
const fs = require('node:fs');
const path = require('node:path');

const { PINNED_NODE_ABSENT } = require('./lib/pinned-node-store.cjs');

const REPO = path.resolve(__dirname, '..');

// ==========================================================================
// THE JOBS that run gates. `id` is the artifact suffix (`gates-ran-<id>`); `workflow` and `job`
// locate the text that runs the job (job null: the whole file, a composite action); `carries` are
// strings that text must hold beyond the upload (for a suite row, that its matrix is scripts/ci/suite-rows.cjs's). `engine` is
// the leg whose engine the job downloads (tjs-<leg>) and runs: without it, the job's skips for want of one are that leg's.
// ==========================================================================
const CI = '.github/workflows/ci.yml';
const RELEASE = '.github/workflows/release.yml';
const SUITE = '.github/workflows/suite.yml';
const LEG = '.github/actions/build-leg/action.yml';
// THE ENGINE LEGS, from scripts/tjs-legs.mjs itself (require of an ES module: node >= 22.12). Every leg runs the
// build-leg action's hermeticity step and uploads gates-ran-leg-<leg>; every one is judged (measured, CI run
// 44597568635: engine-hermeticity passed in all 29 ci-tier legs). A soft-fail leg is not: it may stop before the
// step with its job still green, and it ships nothing (ci tier: none; release tier: the engine-only darwin slices).
const TJS_LEGS = require('../scripts/tjs-legs.mjs');
const judgedLegs = (tier) => TJS_LEGS.legsFor(tier).filter((l) => !l['soft-fail']).map((l) => l.leg);
const legJob = (leg) => ({ id: `leg-${leg}`, workflow: LEG, job: null, leg });
const { suiteRows } = require('../scripts/ci/suite-rows.cjs');
const MACOS_ROWS = new Set(suiteRows('macos').map((r) => `test-${r.row}`));
const BSD_JOBS = ['netbsd', 'openbsd'].map((platform) => ({
  id: `${platform}-x64-blink`, workflow: CI, job: 'bsd-x64-blink', platform, arch: 'x64',
}));
const JOBS = [
  ...suiteRows().map((r) => ({ id: `test-${r.row}`, workflow: SUITE, job: 'suite', carries: ['fromJSON(needs.plan.outputs.rows)'], suite: true, engine: r.engine })),
  { id: 'node-shim-oracle', workflow: CI, job: 'node-shim-oracle', engine: 'linux-x64-musl' },
  { id: 'node-shim-oracle-darwin', workflow: CI, job: 'node-shim-oracle-darwin', engine: 'darwin-arm64' },
  { id: 'native-builder-oracle', workflow: CI, job: 'native-builder-oracle', engine: 'linux-x64-musl' },
  { id: 'linux-x64-pty', workflow: CI, job: 'linux-x64-pty', engine: 'linux-x64-musl' },
  { id: 'linux-x64-blink', workflow: CI, job: 'linux-x64-blink', allSuiteNames: true },
  { id: 'linux-x64-lift', workflow: CI, job: 'linux-x64-lift', engine: 'linux-x64-musl', allSuiteNames: true },
  ...BSD_JOBS,
  { id: 'windows-amd64-tests', workflow: CI, job: 'windows-amd64-tests', engine: 'windows-amd64' },
  { id: 'windows-arm64-tests', workflow: CI, job: 'windows-arm64-tests', engine: 'windows-arm64' },
  { id: 'windows-amd64-tui', workflow: CI, job: 'windows-amd64-tui', engine: 'windows-amd64' },
  { id: 'fidelity-matrix', workflow: CI, job: 'fidelity-matrix' },
  // The engine legs (tjs-legs.yml's `leg`, which every tier calls) run the suite-side hermeticity
  // check through the build-leg action, and each uploads its own list (gates-ran-<github.job>-<leg>).
  ...judgedLegs('ci').map(legJob),
];
// The job that judges the others: it downloads every gates-ran-* artifact and runs the checks over them (`guards`, both
// in test/ci/gates-ran-in-ci.test.cjs), which its step must select by name.
const AGGREGATOR = { workflow: CI, job: 'gates-ran-in-ci', guards: ['gates-ran-in-ci', 'skipped-everywhere'] };
// ci.yml's `needs` key for a job: a suite row is `test` or, on macOS, `test-macos` (which both call suite.yml); an engine leg is `tjs`, `tjs-macos` or
// `tjs-slow`, split by scripts/tjs-legs.mjs's own ciLegJob exactly as those jobs' `only:` are; a job is itself.
const CI_LEGS = new Map(TJS_LEGS.legsFor('ci').map((l) => [l.leg, l]));
const ciNeed = (j) => (j.suite ? (MACOS_ROWS.has(j.id) ? 'test-macos' : 'test') : j.leg ? TJS_LEGS.ciLegJob(CI_LEGS.get(j.leg)) : j.job);
const SUITE_ROWS = JOBS.filter((j) => j.suite).map((j) => j.id);

// ==========================================================================
// PLACED: gates a suite row cannot run. `jobs` must each run it and see it pass; `why` says what
// the suite lacks. Measured from CI run 44572930594 (666fb91, 2026-11-19): every gate below
// skipped in the suite row(s) it is not placed in, with the reason quoted.
// ==========================================================================
const NO_ENGINE = 'the suite has no tjs engine (CLODE_TJS): "no tjs engine"';
const NO_CARVE = 'the suite never seeds the pinned carve (~/.cache/clode/<pin>/graph.json): "pinned carve not found"';
const NO_STAGE = 'the suite cannot stage the provider without an engine: "provider found but staging it failed: '
  + '... residual cyclic require(s), which need the engine\'s own report"';
const MINIMISED = 'the suite\'s provider is stage-provider\'s minimised carve, which does not run as rg: '
  + '"the provider .../provider-min did not answer as rg here"';
const LIVE_SESSION = 'a live session gate skips inside the concurrent full suite by design (test/lib/live-frame-gate.cjs): '
  + '"does not run inside the concurrent full suite (test/run.mjs)"';
const TEXT_ORACLE = 'needs the text-oracle native (CLODE_NATIVE_ORACLE) and the warm UCD cache, which only '
  + 'linux-x64-pty installs: "no tjs engine" / "offline and the UCD cache is cold"';
const PLACED = {
  // node-shim-oracle: CLODE_TJS + the staged provider + the seeded pinned carve.
  'shim-surface': { jobs: ['node-shim-oracle'], why: `${NO_ENGINE}; it measures the shim under the engine quaude ships` },
  'node-shim-differential': { jobs: ['node-shim-oracle', 'node-shim-oracle-darwin'], why: NO_ENGINE },
  // The Intl members the carve names, judged on the engine's Intl (test/shim/node-shim-intl.test.cjs, 4be962a); both
  // oracle jobs run it through their test/shim/node-shim-*.test.cjs glob and passed it in run 44991586139.
  'intl-members-the-bundle-names': { jobs: ['node-shim-oracle', 'node-shim-oracle-darwin'], why: NO_ENGINE },
  'node-shim-wall-tripwires': { jobs: ['node-shim-oracle', 'node-shim-oracle-darwin'], why: NO_STAGE },
  'zstd-gap-carved-walls': { jobs: ['node-shim-oracle'], why: NO_STAGE },
  'regexp-capture-census': { jobs: ['node-shim-oracle'], why: NO_STAGE },
  'guard-subcommands-gate': { jobs: ['node-shim-oracle'], why: NO_CARVE },
  'guard-option-table-gate': { jobs: ['node-shim-oracle'], why: NO_CARVE },
  'dep-closure-unterminated-side-effect-import': { jobs: ['node-shim-oracle'], why: NO_CARVE },
  'dep-closure-unknown-bare-specifiers': { jobs: ['node-shim-oracle'], why: NO_CARVE },
  'lexical-code-mask-phantom-comment': { jobs: ['node-shim-oracle'], why: NO_CARVE },
  'merger-renameable-escape': { jobs: ['node-shim-oracle'], why: NO_CARVE },
  'merger-renameable-modifier': { jobs: ['node-shim-oracle'], why: NO_CARVE },
  'merger-renameable-computed-member': { jobs: ['node-shim-oracle'], why: NO_CARVE },
  'merger-renameable-generator-star': { jobs: ['node-shim-oracle'], why: NO_CARVE },
  'merger-renameable-static-block': { jobs: ['node-shim-oracle'], why: NO_CARVE },
  // node-shim-oracle-darwin: the only macOS job.
  // security(1)'s capability probe, judged against the real staged graph (d0b6cf05); skipped in both suite rows on
  // 55753da4 with NO_STAGE's reason.
  'keychain-probe-covers-security-calls': { jobs: ['node-shim-oracle-darwin'], why: NO_STAGE },
  'credential-store-attempted': { jobs: ['node-shim-oracle-darwin'],
    why: 'security(1) is darwin-only: "this guard has no other platform\'s credential-store call modeled yet"' },
  // Every CI cell job checks its cells with this guard (test/build-gates/tool-coverage-gates.test.cjs).
  'cells-ran-in-ci-job': { jobs: ['node-shim-oracle', 'node-shim-oracle-darwin', 'native-builder-oracle', 'linux-x64-pty'],
    why: 'it judges a cell job\'s own reporter output: "not a CI cell job (CLODE_CELL_JOB unset)"' },
  // linux-x64-pty: the PTY harness, the pinned native that runs as rg, the text oracle.
  'tui-initial-frame-cells': { jobs: ['linux-x64-pty'], why: NO_ENGINE },
  'tui-prompt-wide-glyphs': { jobs: ['linux-x64-pty'], why: NO_ENGINE },
  'tui-reply-hyperlinks': { jobs: ['linux-x64-pty'], why: NO_ENGINE },
  'tui-reply-wraps': { jobs: ['linux-x64-pty'], why: NO_ENGINE },
  'session-determinism': { jobs: ['linux-x64-pty'], why: LIVE_SESSION },
  'session-type-edit': { jobs: ['linux-x64-pty'], why: LIVE_SESSION },
  'session-resize': { jobs: ['linux-x64-pty'], why: LIVE_SESSION },
  'session-scroll': { jobs: ['linux-x64-pty'], why: LIVE_SESSION },
  'session-slash-menu': { jobs: ['linux-x64-pty'], why: LIVE_SESSION },
  'reset-patch-landed': { jobs: ['linux-x64-pty'], why: LIVE_SESSION },
  'reset-invisibility': { jobs: ['linux-x64-pty'], why: LIVE_SESSION },
  'rg-differential': { jobs: ['linux-x64-pty'], why: NO_ENGINE },
  'rg-every-surface-tjs': { jobs: ['linux-x64-pty'],
    why: `${NO_ENGINE}; and not node-shim-oracle, whose container runs as root (rg-spawn's unreadable-file row skips there)` },
  'rg-regex-data-fresh': { jobs: ['linux-x64-pty'], why: MINIMISED },
  'rg-regex-oracle-fresh': { jobs: ['linux-x64-pty'], why: MINIMISED },
  'rg-bundle-line-fresh': { jobs: ['linux-x64-pty'], why: MINIMISED },
  'rg-types-fresh': { jobs: ['linux-x64-pty'], why: MINIMISED },
  'paint-differential': { jobs: ['linux-x64-pty'], why: TEXT_ORACLE },
  'unicode-data-fresh': { jobs: ['linux-x64-pty'], why: TEXT_ORACLE },
  'text-diff-segmenter': { jobs: ['linux-x64-pty'], why: TEXT_ORACLE },
  'text-diff-stringwidth': { jobs: ['linux-x64-pty'], why: TEXT_ORACLE },
  'text-diff-intl': { jobs: ['linux-x64-pty'], why: TEXT_ORACLE },
  'text-diff-sliceansi': { jobs: ['linux-x64-pty'], why: TEXT_ORACLE },
  'text-diff-wrapansi': { jobs: ['linux-x64-pty'], why: TEXT_ORACLE },
  'text-diff-wrapansi-cases': { jobs: ['linux-x64-pty'], why: TEXT_ORACLE },
  // fidelity-matrix: every reporting job's cells, the five first-ring carves, and the whole git history.
  'fidelity-matrix': { jobs: ['fidelity-matrix'],
    why: 'its rows are the union over five provider carves (2 GB), which only that job fetches: "are not on hand"' },
  'fidelity-matrix-only-grows': { jobs: ['fidelity-matrix'],
    why: 'it holds two files to their committed predecessor, and the suite checks out one commit: "fetch-depth: 0"' },
  // The engine legs: the engine this leg just built.
  'engine-hermeticity': { jobs: JOBS.filter((j) => j.leg).map((j) => j.id),
    why: 'needs a built engine (CLODE_DEPSCAN_ENGINE), which only an engine leg has: "CLODE_DEPSCAN_ENGINE is unset"' },
  // Gates one or more suite rows cannot run, placed in the rows that can. The macOS and Alpine rows were measured before
  // they first ran in CI (2026-12-25), on a macOS arm64 host and in node:26.15.0-alpine set up as suite.yml does.
  'depscan-agrees-with-native-tool': { jobs: ['test-ubuntu-latest', 'test-macos-latest', 'test-alpine'],
    why: 'the windows runner has no dumpbin outside a VS developer prompt: "no dumpbin"' },
  'rg-every-surface-node': { jobs: ['test-ubuntu-latest', 'test-macos-latest', 'test-alpine'], why: 'windows has no /bin/sh for its ugrep stub' },
  'rg-regex-prefilter-superset': { jobs: ['test-ubuntu-latest', 'test-macos-latest', 'test-alpine'],
    why: 'suite.yml installs ugrep on Linux only (no Windows package): "no ugrep on this host"' },
  // It reads the engine's vendor checkout (tjsVendorParentDir) since 2026-12-07, which suite.yml fetches on Linux only.
  'vendored-archive-rule-overrides': { jobs: ['test-ubuntu-latest'],
    why: 'suite.yml fetches the vendor checkout on Linux only (the rows read files, so one platform judges them)' },
  // It reads libuv's linux.c and txiki's sources from the same vendor checkout (ci 49043372161 skipped it on Windows).
  'cosmo-libuv-coverage': { jobs: ['test-ubuntu-latest'],
    why: 'suite.yml fetches the vendor checkout on Linux only: "no vendor checkout at ...tjs-vendor\\\\txiki.js"' },
  // It judges the packages a source phase left in the vendor checkout (2026-12-27).
  'txiki-esbuild-pin': { jobs: ['test-ubuntu-latest'],
    why: 'suite.yml provisions the platform-independent txiki.js pnpm-lock.yaml only in the Ubuntu source phase' },
  'bundle-inputs-as-pinned': { jobs: ['test-ubuntu-latest'],
    why: 'suite.yml fetches the vendor checkout on Linux only: "no vendor checkout at ...tjs-vendor/txiki.js"' },
};

// ==========================================================================
// EXEMPT: gates no CI job runs, by name. Each reason is measured, never "unknown".
// ==========================================================================
const EXEMPT = {
  // The verdict of the gates-ran-in-ci job itself: its own record would be judged by nobody.
  'gates-ran-in-ci': 'it IS the aggregator job\'s verdict (gates-ran-in-ci in ci.yml); a record of it could only be '
    + 'judged by itself, and that job\'s own success is what reports it',
  // Its sibling, over the same lists: which tests no job ran (test/skip-classes.cjs).
  'skipped-everywhere': 'the gates-ran-in-ci job\'s second verdict, over the lists only that job has; a record of it could only be judged by '
    + 'that job itself, whose own success is what reports it',
};

// ==========================================================================
// FILES: named gate files a job accounts for test by test. A job must report every test in required[job]
// plus every name select takes from the suite (with allSuiteNames, the entire file). Every reported test must pass.
// A skip is accepted only by its exact test name, with why: in every job that runs the file
// (`skips`), or in one job alone (`jobSkips: { <job id>: { <test name>: why } }`), for a skip that is a fact of that
// job's host and must stay red everywhere else. (NetBSD's native tests, which skipped in the emulated netbsd-arm64-cells
// job, now skip only in the local VM run, judged by test/build-gates/tool-coverage-gates.test.cjs: USER RULING 2026-11-21.)
// ==========================================================================
// All three hosts build default and forced DONTNEED. Linux alone has vm.max_map_count and the
// LD_PRELOAD shim, and builds the three additional configurations. Send the same
// selector to the guests and apply it to the suite's inventory here.
const BSD_BLINK_EXCLUDE = new RegExp('^(' + [
  'patch 0043: the guest sees denormals though the host process started with them flushed to zero',
  'patch 0003: a shared mapping larger than vm.max_map_count pages works under -m',
  'patch 0031: a host field that does not fit whole, or is empty, is left out with its separator; a failed uname gives the old release',
  'patch 0024: a build with the eventfd emulation forced on passes the eventfd and epoll fixtures',
  'with a quarter-size JIT, which retires blocks all the time, the JIT fixtures still pass (patch 0014)',
  'paths that jump into each other, installed while blocks retire, run right under a quarter-size JIT (patch 0015)',
  "a JIT that gets no memory within reach of Blink's code says so once and runs the guest as -j does (patch 0025)",
].map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')$');
const OPENBSD_FSTAT = /^runningProcs (on OpenBSD: |with the real ps and fstat )|^prune-unpack-cache: an old baude run by /;
const DIRECT_MAP = 'patches 0036, 0038: direct memory maps, faults and execs as Linux does';
const FORCED_DONTNEED = 'patches 0037, 0039: the forced DONTNEED path restores private pages';
const HOST_TOOLS = 'patch 0022: host tools run natively (NetBSD x64, OpenBSD x64)';
const FILES = {
  // The suite registers these offline. Linux runs every one online, including the four special
  // Blink builds and the unpack tests that need chroot. The existing BSD-only probe stays on BSD.
  'test/runtimes/blink/blink-build.test.cjs': {
    jobs: ['linux-x64-blink', ...BSD_JOBS.map((j) => j.id)],
    jobSkips: {
      'linux-x64-blink': { [HOST_TOOLS]: 'requires a BSD kernel and its native tools' },
      'netbsd-x64-blink': {
        [DIRECT_MAP]:
          'NetBSD amd64 cannot place the fixed direct map. Linux and OpenBSD must run this test.',
      },
    },
    required: {
      'netbsd-x64-blink': ['blink-builds-and-runs', HOST_TOOLS, FORCED_DONTNEED],
      'openbsd-x64-blink': ['blink-builds-and-runs', HOST_TOOLS, FORCED_DONTNEED, DIRECT_MAP],
    },
    select: (name) => !BSD_BLINK_EXCLUDE.test(name),
  },
  'test/launcher/clode-launch.test.cjs': {
    jobs: ['openbsd-x64-blink'],
    required: { 'openbsd-x64-blink': [
      'runningProcs with the real ps and fstat sees a copy of sleep started as ./name and by bare name',
      'prune-unpack-cache: an old baude run by ./name, bare name or symlink keeps its file and payload (real scan)',
    ] },
    select: (name) => OPENBSD_FSTAT.test(name),
  },
  'test/runtimes/blink/lift-map.test.cjs': { jobs: ['linux-x64-lift'] },
  'test/runtimes/blink/lift-tool.test.cjs': { jobs: ['linux-x64-lift'] },
  'test/runtimes/blink/lift-checkout.test.cjs': { jobs: ['linux-x64-lift'] },
  'test/runtimes/blink/baude-unpack.test.cjs': { jobs: ['linux-x64-blink'] },
  'test/runtimes/blink/baude-soak.online.test.cjs': { jobs: ['linux-x64-blink'], required: { 'linux-x64-blink': ['baude-soak-p-hello'] } },
  'test/runtimes/blink/blink-claude.online.test.cjs': { jobs: ['linux-x64-blink'], required: {
    'linux-x64-blink': ['blink -m runs machine-code Claude Code: --version and --help', 'baude-runs-claude', 'baude-state-on-host'],
  } },
  'test/runtimes/blink/build-blink-script.test.cjs': { jobs: ['linux-x64-blink'], required: {
    'linux-x64-blink': ['the real PIN: every fallback musl-loader source yields the pinned loader'],
  } },
  // node-shim-oracle: added there (task-8, observability Task 5) because the suite cannot run them.
  'test/shim/shim-surface.test.cjs': { jobs: ['node-shim-oracle'] },
  'test/ci/guard-subcommands-gate.test.cjs': { jobs: ['node-shim-oracle'] },
  'test/runtimes/tjs/engine-regexp-reuse.test.cjs': { jobs: ['node-shim-oracle'] },
  'test/runtimes/tjs/engine-regexp-captures.test.cjs': { jobs: ['node-shim-oracle'] },
  'test/build-gates/dep-closure-gates.test.cjs': { jobs: ['node-shim-oracle'] },
  'test/build-gates/lexical-code-mask.test.cjs': { jobs: ['node-shim-oracle'] },
  'test/build-gates/renameable-positions.test.cjs': { jobs: ['node-shim-oracle'] },
  'test/shim/zlib-zstd-stream-gap.test.cjs': { jobs: ['node-shim-oracle'] },
  'test/fidelity/regexp-capture-census.test.cjs': { jobs: ['node-shim-oracle'] },
  // quaude's --debug log read beside naude's (2026-11-23): needs the engine and the staged provider.
  'test/fidelity/debug-log-errors.test.cjs': { jobs: ['node-shim-oracle'] },
  // quaude's --debug log of an interactive session (boot, a turn, /tui, /quit) beside native's: a pty, a built quaude
  // and a native that runs, which these two jobs have.
  'test/fidelity/debug-log-interactive.test.cjs': { jobs: ['linux-x64-pty', 'node-shim-oracle-darwin'] },
  'test/ci/keychain-capability.test.cjs': { jobs: ['node-shim-oracle-darwin'] },
  // axios through node-shim's http client vs host node (the 2026-11-22 /login failure); needs an engine and the
  // test harness's axios, which node-shim-oracle-darwin installs before its oracle step.
  'test/shim/zlib-axios-oracle.test.cjs': { jobs: ['node-shim-oracle-darwin'] },
  // The node-shim oracles' two accepted skips, by name (each job's "skipped 2").
  // The macOS-branch row runs in node-shim-oracle-darwin, on the darwin provider it installs (2026-12-07); the others
  // stage a linux or windows carve.
  'test/shim/node-shim-agentic.test.cjs': { jobs: ['node-shim-oracle', 'node-shim-oracle-darwin', 'windows-amd64-tests',
    'windows-arm64-tests'], jobSkips: Object.fromEntries(['node-shim-oracle', 'windows-amd64-tests', 'windows-arm64-tests'].map((j) => [j, {
    'a darwin-carved quaude takes the macOS branch (managed-settings under /Library)':
      'needs a darwin-carved provider (CLODE_DARWIN_PROVIDER_BIN): this job stages its own platform\'s carve',
  }])) },
  'test/shim/node-shim-roundtrip.test.cjs': { jobs: ['node-shim-oracle', 'node-shim-oracle-darwin', 'windows-amd64-tests',
    'windows-arm64-tests'], skips: {
    'LIVE finale: -p against api.anthropic.com (opt-in)': 'opt-in (CLODE_LIVE_ROUNDTRIP): real tokens, never in CI',
  } },
  // The Windows jobs: the node-shim oracles on the real Windows kernels, and the ConPTY TUI.
  'test/shim/node-shim-fs-stat-identity.test.cjs': { jobs: ['windows-amd64-tests', 'windows-arm64-tests'] },
  'test/shim/node-shim-os-devnull.test.cjs': { jobs: ['windows-amd64-tests', 'windows-arm64-tests'] },
  // readlinkSync (EINVAL for a plain directory, a junction's target) and process.resourceUsage() on the real Windows
  // kernels: their engine bindings were ENOSYS / absent there, and 2.1.330's Edit permission check reads the first.
  'test/shim/node-shim-fs-readlink.test.cjs': { jobs: ['windows-amd64-tests', 'windows-arm64-tests'] },
  'test/shim/node-shim-fs-noinherit.test.cjs': { jobs: ['windows-amd64-tests', 'windows-arm64-tests'] },
  'test/shim/node-shim-fs-readdir.test.cjs': { jobs: ['windows-amd64-tests', 'windows-arm64-tests'] },
  'test/shim/node-shim-fs-exclusive-win32.test.cjs': { jobs: ['windows-amd64-tests', 'windows-arm64-tests'] },
  'test/shim/node-shim-resource-usage.test.cjs': { jobs: ['windows-amd64-tests', 'windows-arm64-tests'] },
  // os.getPriority/setPriority through real PowerShell on the real Windows kernel; the POSIX nice(1) row skips there.
  'test/shim/node-shim-os-priority.test.cjs': { jobs: ['windows-amd64-tests'], skips: {
    'os.getPriority/setPriority under quaude answer as host node does, both under nice -n 5':
      'nice(1) is POSIX; the real-PowerShell row in the same file judges Windows',
  } },
  // node-shim's pty rows for process.execve and spawnSync stdio:'inherit' (the /tui relaunch): out of the oracles'
  // glob with node-shim-tty (ORACLE_EXCLUDE), run by name where node-pty is installed and preflighted.
  'test/shim/node-shim-tty-execve.test.cjs': { jobs: ['linux-x64-pty', 'node-shim-oracle-darwin'] },
  'test/shim/node-shim-tty.test.cjs': { jobs: ['windows-amd64-tui'], skips: {
    'process.stdout emits resize with updated columns on SIGWINCH': 'SIGWINCH/resize N/A on Windows ConPTY (node emits none either)',
  } },
  // fidelity-matrix: the matrix's own tests, whose live halves need the five carves or the Nodes naude embeds.
  'test/fidelity/matrix/gate.test.cjs': { jobs: ['fidelity-matrix'] },
  'test/fidelity/matrix/applicability.test.cjs': { jobs: ['fidelity-matrix'] },
  'test/fidelity/matrix/binary-requirements.test.cjs': { jobs: ['fidelity-matrix'] },
  // native-builder-oracle: the native builder's acceptances, `skipped 0` in the job.
  'test/e2e/clode-native.test.cjs': { jobs: ['native-builder-oracle'] },
  'test/ci/oracle-binaries.test.cjs': { jobs: ['native-builder-oracle'] },
  'test/runtimes/node/naude-shim-boundary.test.cjs': { jobs: ['native-builder-oracle'] },
  // linux-x64-pty: every file its steps run, with the skips its steps accept by name.
  'test/build/quaude-build.test.cjs': { jobs: ['linux-x64-pty'] },
  'test/e2e/e2e-tui-tjs.test.cjs': { jobs: ['linux-x64-pty', 'windows-amd64-tui'] },
  'test/e2e/e2e-ctrlz-tui.test.cjs': { jobs: ['linux-x64-pty'] },
  'test/fidelity/interactive-render-diff.test.cjs': { jobs: ['linux-x64-pty'] },
  'test/fidelity/interactive-frame-diff.test.cjs': { jobs: ['linux-x64-pty'] },
  'test/fidelity/interactive-resize-diff.test.cjs': { jobs: ['linux-x64-pty'] },
  'test/fidelity/update-notify.pty.test.cjs': { jobs: ['linux-x64-pty'] },
  'test/fidelity/session-determinism.test.cjs': { jobs: ['linux-x64-pty'] },
  'test/fidelity/interactive-session-diff.test.cjs': { jobs: ['linux-x64-pty'] },
  'test/fidelity/stale-frames.pty.test.cjs': { jobs: ['linux-x64-pty'], required: {
    'linux-x64-pty': ['F3 erases the slash menu on Esc like native, including after filtering'],
  } },
  'test/fidelity/reset-invisibility.test.cjs': { jobs: ['linux-x64-pty'] },
  'test/ci/native-oracle.test.cjs': { jobs: ['linux-x64-pty'] },
  'test/shim/unicode-data-fresh.test.cjs': { jobs: ['linux-x64-pty'] },
  'test/shim/unicode-text.test.cjs': { jobs: ['linux-x64-pty'] },
  'test/fidelity/text-differential.test.cjs': { jobs: ['linux-x64-pty'] },
  'test/fidelity/paint-differential.test.cjs': { jobs: ['linux-x64-pty'] },
  'test/build-gates/text-probe-gates.test.cjs': { jobs: ['linux-x64-pty'] },
  'test/build-gates/paint-probe-gates.test.cjs': { jobs: ['linux-x64-pty'] },
  'test/build-gates/reset-patch-gates.test.cjs': { jobs: ['linux-x64-pty'] },
  'test/shim/bun-slice-ansi-arity.test.cjs': { jobs: ['linux-x64-pty'] },
  // node-shim-oracle-darwin runs it too, for its macOS-only row (2026-12-07): every other job skipped that one.
  'test/fidelity/rg-differential.test.cjs': { jobs: ['linux-x64-pty', 'node-shim-oracle-darwin'], jobSkips: { 'linux-x64-pty': {
    'RG-MMAP-EVERYWHERE: macOS native in a tree with a quote and a non-ASCII letter prints its record as inTree spells it (native, macOS)':
      'macOS only: it judges the macOS native\'s own record of the RG-MMAP-EVERYWHERE divergence (node-shim-oracle-darwin runs it)',
  } } },
  // (every onlyOn('darwin') file is node-shim-oracle-darwin's, derived below FILES; this entry adds its accepted skips)
  'test/shim/rg-native.test.cjs': { jobs: ['node-shim-oracle-darwin'], jobSkips: { 'node-shim-oracle-darwin': {
    'RG-SPAWN-CWD: rg spawned with cwd /proc/self/fd/N searches that directory, as the 2.1.283 bundle on Linux spawns it (both twins)':
      'darwin has no /proc: the bundle passes such a cwd on Linux only (linux-x64-pty\'s rg rows are Linux\'s)',
    'RG-PID-FD: a file named /proc/<our pid>/fd/N is searched as the file it is, both twins (Linux)':
      'darwin has no /proc: the bundle names files that way on Linux only',
  } } },
  // (their netbsd-arm64 cells: the local VM run, LOCAL_CELL_RUNS in test/build-gates/tool-coverage-gates.test.cjs)
  'test/fidelity/agentic-grep-glob.test.cjs': { jobs: ['linux-x64-pty', 'node-shim-oracle-darwin'] },
  'test/fidelity/tools-local.test.cjs': { jobs: ['linux-x64-pty', 'node-shim-oracle-darwin'] },
  // tjs-tls-trust: its built-quaude test (CA globals gone, an Ed25519 extra cert dropped end to end) skips without a
  // built quaude, which the suite rows lack; these jobs build one, so a skip there is a finding.
  'test/runtimes/tjs/tjs-tls-trust.test.cjs': { jobs: ['linux-x64-pty', 'node-shim-oracle-darwin'] },
  'test/fidelity/webfetch.test.cjs': { jobs: ['linux-x64-pty', 'node-shim-oracle-darwin'] },
  'test/build-gates/rg-regex-gates.test.cjs': { jobs: ['linux-x64-pty'] },
  'test/build-gates/rg-types-gates.test.cjs': { jobs: ['linux-x64-pty'] },
  'test/shim/rg-spawn.test.cjs': { jobs: ['linux-x64-pty'] },
  // Both branches run here: the D2 row hides bubblewrap and socat from its turns' PATH (2026-12-07).
  'test/fidelity/agentic-sandbox-fail-closed.test.cjs': { jobs: ['linux-x64-pty'] },
};
// Every file with a darwin-only row (test/lib/platform-only.cjs onlyOn('darwin')) is node-shim-oracle-darwin's, judged test
// by test there: ci.yml runs exactly this derived list, so the two cannot drift.
for (const f of require('./lib/platform-only.cjs').filesOnlyOn('darwin')) {
  const e = FILES[f] || (FILES[f] = { jobs: [] });
  if (!e.jobs.includes('node-shim-oracle-darwin')) e.jobs = [...e.jobs, 'node-shim-oracle-darwin'];
}

// EVERY FILE A DECLARED JOB RUNS IS JUDGED BY NAME (final review, M7). The node-shim oracles run a glob,
// test/shim/node-shim-*.test.cjs minus their EXCLUDE (node-shim-tty), and used to hold the files only by an anonymous
// `skipped N` count: a third legitimate skip (a Windows-only row) turned it red (CI run 44629240081), and a renamed
// skip could have kept it green. Each globbed file is now in FILES for both oracles, derived from the same glob the
// steps run; ci-gate-placement refuses a file any declared job runs that FILES does not judge (UNJUDGED below is the
// only way out, with a reason). The skips the oracles accept are named, measured from that run's logs.
const ORACLES = ['node-shim-oracle', 'node-shim-oracle-darwin'];
const ORACLE_EXCLUDE = /node-shim-tty/;
function shimOracleFiles(repo) {
  return require('./lib/discover-tests.cjs')(path.join(repo, 'test'))
    .map((p) => path.relative(repo, p).split(path.sep).join('/'))
    .filter((f) => /^test\/(?:shim\/)?node-shim-[^/]*\.test\.cjs$/.test(f) && !ORACLE_EXCLUDE.test(f)).sort();
}
for (const rel of shimOracleFiles(REPO)) {
  const e = FILES[rel] || (FILES[rel] = { jobs: [] });
  for (const id of ORACLES) if (!e.jobs.includes(id)) e.jobs.push(id);
}
// Off Windows the real-PowerShell row skips (and on windows-amd64-tests the POSIX nice(1) row does).
FILES['test/shim/node-shim-os-priority.test.cjs'].skips['os.getPriority/setPriority under quaude answer as host node does on the real Windows kernel (PowerShell, no fakes)'] =
  'Windows only: the POSIX nice(1) row in the same file judges the oracles\' platforms';
// node-shim-oracle's online step (it runs under the reporter for exactly this).
FILES['test/build/bootstrap-engine-online.test.cjs'] = { jobs: ['node-shim-oracle'] };
// ...and the step after it, which puts that same released engine in the cache this file reads it from.
FILES['test/build/unpack-build-host.test.cjs'] = { jobs: ['node-shim-oracle'] };
// Every cell job runs this file under --test-name-pattern=cells-ran-in-ci-job: only that guard's rows are reported.
FILES['test/build-gates/tool-coverage-gates.test.cjs'] = { jobs: ['node-shim-oracle', 'node-shim-oracle-darwin', 'native-builder-oracle', 'linux-x64-pty'] };

// The engine legs' hermeticity step runs the whole file (CI run 44597568635: 17 pass, 0 skipped, in all 29 legs).
FILES['test/build/depscan-guard.test.cjs'] = { jobs: JOBS.filter((j) => j.leg).map((j) => j.id) };

// Files a declared job runs that are deliberately NOT judged test by test: { file: { 'job id': why } }. Empty: every
// file every declared job runs is judged.
const UNJUDGED = {};

// ==========================================================================
// Pure helpers
// ==========================================================================
const GATE_PREFIX = 'guard gate: ';
const gateOf = (name) => (typeof name === 'string' && name.startsWith(GATE_PREFIX) ? name.slice(GATE_PREFIX.length) : null);
// A record's file, repo-relative: the path from the checkout's first `test/` on, whatever the runner's
// root and separator (/home/runner/work/clode/clode/test/x, D:\a\clode\clode\test\x).
function repoFile(file) {
  if (typeof file !== 'string') return null;
  const p = file.replace(/^file:\/\//, '').split('\\').join('/');
  const i = p.indexOf('/test/');
  return i < 0 ? (p.startsWith('test/') ? p : null) : p.slice(i + 1);
}

// Which gates each job must run, given the universe of gate names. -> Map(job id -> Set(name))
function declaredGates(universe, manifest) {
  const { jobs, placed, exempt } = manifest;
  const out = new Map(jobs.map((j) => [j.id, new Set()]));
  const suiteRows = jobs.filter((j) => j.suite).map((j) => j.id);
  for (const name of universe) {
    if (name in exempt) continue;
    const where = placed[name] ? placed[name].jobs : suiteRows;
    for (const id of where) if (out.has(id)) out.get(id).add(name);
  }
  return out;
}

// The outcome of one test across every report of it in one job: passed only if every report passed.
function outcomeOf(reports) {
  if (!reports.length) return 'never reported';
  for (const r of reports) {
    if (r.type === 'test:fail') return 'failed';
    if (r.type !== 'test:pass') return `no pass reported (${r.type})`;
    if (r.skip !== undefined) return `skipped (${r.skip || 'no reason given'})`;
    if (r.todo !== undefined) return `todo (${r.todo || 'no reason given'})`;
  }
  return 'passed';
}

// In VM jobs the action runs on Linux. Only the guest process can supply evidence.
function hostMatches(job, row) {
  return !job?.platform || (row.platform === job.platform && row.arch === job.arch);
}

// ==========================================================================
// THE STATIC CHECK: the manifest agrees with the registry, the tree and the workflows.
// registry: [{ name, file }]; texts: { [repo path]: text }; files: Set of repo paths.
// ==========================================================================
const stripComments = (yaml) => yaml.replace(/(^|[ \t])#.*$/gm, '$1');
function jobBlocks(yaml) {
  const out = new Map();
  const y = stripComments(yaml);
  const at = [...y.matchAll(/^ {2}([\w-]+):[ \t]*$/gm)];
  at.forEach((h, k) => out.set(h[1], y.slice(h.index, k + 1 < at.length ? at[k + 1].index : y.length)));
  return out;
}
// Does a job's text run `file`? Named outright, or by a glob token (test/shim/node-shim-*.test.cjs).
// A run line may name its files through a DERIVING command; these are the ones, with what each yields (computed once,
// at load, like FILES's own derived entries).
const DERIVED_LISTS = { darwin: require('./lib/platform-only.cjs').filesOnlyOn('darwin') };
function names(block, file) {
  if (block.includes(file)) return true;
  for (const m of block.matchAll(/\$\(node test\/lib\/platform-only\.cjs (\w+)\)/g)) {
    if ((DERIVED_LISTS[m[1]] || []).includes(file)) return true;
  }
  // a glob the step filters with `grep -vE "$EXCLUDE"` (EXCLUDE='a|b') does not run what EXCLUDE matches
  const ex = /\bEXCLUDE='([^']+)'/.exec(block);
  if (ex && /grep -vE "\$EXCLUDE"/.test(block) && new RegExp(ex[1]).test(file)) return false;
  for (const tok of block.match(/test\/[\w./*-]*\*[\w./*-]*\.test\.cjs/g) || []) {
    const re = new RegExp(`^${tok.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\/]/g, '\\$&')).join('[^/]*')}$`);
    if (re.test(file)) return true;
  }
  return false;
}
function blockOf(texts, workflow, job) {
  const text = texts[workflow];
  if (typeof text !== 'string') return { error: `${workflow} is not in the tree` };
  if (job === null) return { block: stripComments(text) };
  const b = jobBlocks(text).get(job);
  return b ? { block: b } : { error: `${workflow} has no job ${job}` };
}

// The BSD include matrix uses literal platform rows. Inspect the commands with
// each row's inputs so a file run on OpenBSD cannot count as run on NetBSD.
function platformBlock(block, platform) {
  const [head, steps] = block.split(/^    steps:$/m);
  const row = head.split(/^          - platform: /m).slice(1).find((s) => s.startsWith(platform + '\n'));
  if (!row || !steps) return '';
  const values = { platform, ...Object.fromEntries([...row.matchAll(/^            (\w+): (.+)$/gm)].map((m) => [m[1], m[2]])) };
  return steps.replace(/\$\{\{ matrix\.(\w+) \}\}/g, (_, key) => values[key] || '');
}

// Every gates-ran-* upload step in a job's text: its artifact name, and whether it overwrites.
function gateUploads(block) {
  const out = [];
  for (const step of block.split(/^\s*- /m)) {
    if (!/actions\/upload-artifact@/.test(step)) continue;
    const m = /\bname:\s*['"]?(gates-ran-[^\s,'"}]+)/.exec(step);
    if (m) out.push({ name: m[1], overwrite: /\boverwrite:\s*true\b/.test(step), multiPath: /\bpath:\s*[|>]/.test(step) });
  }
  return out;
}

// The jobs of one workflow that call tjs-legs.yml, with the `tier`/`only` they pass (the legs each builds are
// computed by the caller, from scripts/tjs-legs.mjs itself: legsOf).
function legCallersIn(workflow, text) {
  const out = [];
  for (const [job, block] of jobBlocks(text)) {
    if (!/uses:\s*\.\/\.github\/workflows\/tjs-legs\.yml/.test(block)) continue;
    const arg = (k) => ((new RegExp(`^\\s+${k}:\\s*['"]?([\\w.-]+)`, 'm')).exec(block) || [])[1] || '';
    out.push({ workflow, job, tier: arg('tier'), only: arg('only') });
  }
  return out;
}

function checkPlacement({ manifest, registry, texts, files, legCallers = [] }) {
  const { jobs, placed, exempt, files: gateFiles, aggregator } = manifest;
  const findings = [];
  const known = new Map();
  for (const g of registry) {
    if (known.has(g.name) && known.get(g.name) !== g.file) {
      findings.push(`gate ${g.name} is registered twice (${known.get(g.name)} and ${g.file}): a gate list names gates, so a name must be one gate`);
    }
    known.set(g.name, g.file);
  }
  const ids = new Set();
  const blocks = new Map();
  for (const j of jobs) {
    if (ids.has(j.id)) { findings.push(`job ${j.id} is declared twice`); continue; }
    ids.add(j.id);
    const { block: source, error } = blockOf(texts, j.workflow, j.job);
    if (error) { findings.push(`job ${j.id}: ${error}`); continue; }
    const block = j.platform ? platformBlock(source, j.platform) : source;
    blocks.set(j.id, block);
    const why = [];
    if (!/actions\/upload-artifact@/.test(block) || !block.includes('gates-ran-')) why.push('uploads no gates-ran-* artifact');
    if (j.platform && !gateUploads(block).some((u) => u.name === `gates-ran-${j.id}`)) why.push('missing guest artifact');
    if (!block.includes(j.suite ? 'CLODE_GATES_REPORT' : 'cell-reporter.mjs')) {
      why.push(j.suite ? 'never sets CLODE_GATES_REPORT for test/run.mjs' : 'runs no test under test/cell-reporter.mjs');
    }
    for (const c of j.carries || []) if (!block.includes(c)) why.push(`does not carry "${c}"`);
    // The engine it runs (a suite row's is its matrix row's, scripts/ci/suite-rows.cjs; a second download may be bytes only).
    if (!j.suite && !j.leg) {
      const got = [...block.matchAll(/\bname:\s*tjs-([\w-]+)/g)].map((m) => m[1]);
      if (got.length && !j.engine) findings.push(`job ${j.id} downloads the engine of ${got.join(', ')} and declares no \`engine\`, so a skip for want of it would read as the job's own`);
      else if (j.engine && !got.includes(j.engine)) findings.push(`job ${j.id} declares the engine of ${j.engine}, but downloads ${got.join(', ') || 'none'}`);
    }
    if (why.length) findings.push(`job ${j.id} (${j.workflow}${j.job ? ` ${j.job}` : ''}) cannot report its gates: ${why.join('; ')}`);
  }
  // RE-RUNS AND COLLISIONS. v4 artifacts are run-scoped and immutable: every gates-ran-* upload overwrites, so a
  // re-run attempt replaces its OWN list instead of colliding with it. That is only safe if no two jobs of one run
  // can produce the same name: every name is unique across the declared jobs' texts (one text per workflow job, so
  // the suite rows, which share suite.yml's job, count once and differ by matrix.row), and the engine legs'
  // name (gates-ran-leg-<leg>, shared by every caller of tjs-legs.yml) is kept unique by the leg-set check below.
  {
    const textKey = (j) => `${j.workflow}:${j.job}${j.platform ? ':' + j.platform : ''}`;
    const seen = new Map();
    for (const j of jobs) {
      const key = textKey(j);
      if (!blocks.has(j.id) || seen.has(key)) { seen.set(key, true); continue; }
      seen.set(key, true);
      for (const u of gateUploads(blocks.get(j.id))) {
        if (!u.overwrite) findings.push(`job ${j.id} uploads ${u.name} without overwrite: true, so a re-run of it collides with its own earlier list`);
        // in a container job the runner maps only the FIRST line of a multi-line path into the container
        // (run 44597568635: node-shim-oracle's gates/ was silently left out), so a gate list is one directory
        if (u.multiPath) findings.push(`job ${j.id} uploads ${u.name} from a multi-line path: in a container job only the first line reaches the upload; stage one directory`);
      }
    }
    const owners = new Map();
    const textKeys = new Set();
    for (const j of jobs) {
      const key = textKey(j);
      if (!blocks.has(j.id) || textKeys.has(key)) continue;
      textKeys.add(key);
      for (const u of gateUploads(blocks.get(j.id))) owners.set(u.name, [...(owners.get(u.name) || []), key]);
    }
    for (const [name, keys] of owners) {
      if (keys.length > 1) findings.push(`artifact ${name} is uploaded by ${keys.join(' and ')}: with overwrite, one would silently replace the other's gate list`);
    }
  }
  // Two callers of tjs-legs.yml in one workflow run must build disjoint legs, or both upload gates-ran-leg-<leg>.
  {
    const byWf = new Map();
    for (const c of legCallers) byWf.set(c.workflow, [...(byWf.get(c.workflow) || []), c]);
    for (const [wf, cs] of byWf) {
      for (let a = 0; a < cs.length; a++) for (let b = a + 1; b < cs.length; b++) {
        const both = cs[a].legs.filter((l) => cs[b].legs.includes(l));
        if (both.length) {
          findings.push(`${wf}: jobs ${cs[a].job} (only: ${cs[a].only || '(all)'}) and ${cs[b].job} (only: ${cs[b].only || '(all)'}) `
            + `both build ${both.join(', ')}, so both upload gates-ran-leg-<leg> for it and one list replaces the other`);
        }
      }
    }
  }
  // The aggregator: it must download every list and run the runtime check, after every job it judges.
  {
    const { block, error } = blockOf(texts, aggregator.workflow, aggregator.job);
    if (error) findings.push(`the aggregator: ${error}; nothing judges the gate lists`);
    else {
      if (!/actions\/download-artifact@/.test(block) || !block.includes('gates-ran-')) findings.push('the aggregator downloads no gates-ran-* artifact');
      if (!block.includes('CLODE_GATES_RAN') || !block.includes('test/ci/gates-ran-in-ci.test.cjs')) {
        findings.push('the aggregator never runs test/ci/gates-ran-in-ci.test.cjs with CLODE_GATES_RAN');
      }
      if (!/NEEDS:\s*\$\{\{\s*toJSON\(needs\)\s*\}\}/.test(block)) {
        findings.push('the aggregator never passes NEEDS: ${{ toJSON(needs) }}, so a list missing because its job was '
          + 'cancelled reads exactly like a job hiding its gates');
      }
      // Each check over the lists is one test of that file: a name pattern that leaves one out turns it off in silence
      // (skipped-everywhere, from the day it was written, 2026-12-07, to 2026-12-27).
      const patterns = [...block.matchAll(/--test-name-pattern=(\S+)/g)].map((m) => m[1]);
      for (const g of patterns.length ? aggregator.guards || [] : []) {
        const name = `${GATE_PREFIX}${g}`;
        if (!patterns.some((p) => new RegExp(p).test(name))) {
          findings.push(`the aggregator's --test-name-pattern (${patterns.join(', ')}) never selects "${name}", so that check runs in no job`);
        }
      }
      const needs = (/needs:\s*\[([^\]]*)\]/.exec(block) || [, ''])[1].split(',').map((s) => s.trim());
      // A judge that gates something (release.yml's `release`): that job must wait for the verdict.
      if (manifest.gates) {
        const { block: gated, error: gErr } = blockOf(texts, aggregator.workflow, manifest.gates);
        const gNeeds = gErr ? [] : (/needs:\s*\[([^\]]*)\]/.exec(gated) || [, ''])[1].split(',').map((s) => s.trim());
        if (!gNeeds.includes(aggregator.job)) findings.push(`${manifest.gates} does not need ${aggregator.job}, so it can be cut whatever the gate lists say`);
      }
      for (const j of jobs) {
        const need = needKey(j, manifest);
        if (!needs.includes(need)) findings.push(`the aggregator does not wait for ${need} (job ${j.id}), so it can judge a list before it exists`);
      }
    }
  }
  for (const [name, p] of Object.entries(placed)) {
    if (!known.has(name)) { findings.push(`PLACED names ${name}, which is not a registered gate`); continue; }
    if (name in exempt) findings.push(`${name} is both PLACED and EXEMPT`);
    if (typeof p.why !== 'string' || !p.why.trim()) findings.push(`PLACED ${name} gives no why`);
    if (!Array.isArray(p.jobs) || !p.jobs.length) { findings.push(`PLACED ${name} names no job`); continue; }
    for (const id of p.jobs) {
      if (!ids.has(id)) { findings.push(`PLACED ${name} names job ${id}, which JOBS does not declare`); continue; }
      const j = jobs.find((x) => x.id === id);
      if (!j.suite && blocks.has(id) && !names(blocks.get(id), known.get(name))) {
        findings.push(`PLACED ${name} in ${id}, which never runs ${known.get(name)}`);
      }
    }
  }
  for (const [name, why] of Object.entries(exempt)) {
    if (!known.has(name)) findings.push(`EXEMPT names ${name}, which is not a registered gate`);
    if (typeof why !== 'string' || !why.trim()) findings.push(`EXEMPT ${name} gives no reason; "unknown" is not one`);
  }
  for (const [file, f] of Object.entries(gateFiles)) {
    if (!files.has(file)) { findings.push(`FILES names ${file}, which is not in the tree`); continue; }
    for (const id of f.jobs || []) {
      if (!ids.has(id)) findings.push(`FILES ${file} names job ${id}, which JOBS does not declare`);
      else if (blocks.has(id) && !names(blocks.get(id), file)) findings.push(`FILES ${file} in ${id}, which never runs it`);
    }
    for (const [t, why] of Object.entries(f.skips || {})) {
      if (typeof why !== 'string' || !why.trim()) findings.push(`FILES ${file}: the accepted skip "${t}" gives no why`);
    }
    for (const [id, required] of Object.entries(f.required || {})) {
      if (!(f.jobs || []).includes(id)) findings.push(`FILES ${file}: required names ${id}, which is not among its jobs`);
      for (const name of required) {
        if (f.skips?.[name] || f.jobSkips?.[id]?.[name]) findings.push(`FILES ${file}: "${name}" is required and may skip in ${id}`);
      }
    }
    for (const [id, sk] of Object.entries(f.jobSkips || {})) {
      if (!(f.jobs || []).includes(id)) findings.push(`FILES ${file}: jobSkips names ${id}, which is not among its jobs`);
      for (const [t, why] of Object.entries(sk || {})) {
        if (typeof why !== 'string' || !why.trim()) findings.push(`FILES ${file}: the accepted skip "${t}" in ${id} gives no why`);
      }
    }
  }
  // EVERY FILE A DECLARED JOB RUNS IS JUDGED: in FILES for that job, or in UNJUDGED with why. A job outside the suite
  // used to hold the rest by an anonymous `skipped N` count, which a legitimate new skip turned red and a renamed
  // skip could keep green (M7).
  const unjudged = manifest.unjudged || {};
  for (const j of jobs) {
    if (j.suite || !blocks.has(j.id)) continue;
    for (const f of files) {
      if (!/^test\/.*\.test\.cjs$/.test(f) || !names(blocks.get(j.id), f)) continue;
      if ((gateFiles[f] && (gateFiles[f].jobs || []).includes(j.id)) || (unjudged[f] && unjudged[f][j.id])) continue;
      findings.push(`job ${j.id} runs ${f}, which FILES does not judge for it (and UNJUDGED does not excuse): its skips would go uncounted`);
    }
  }
  // Every job in the per-push CI that runs a gate file must be declared, or its gates go unaccounted.
  const gateFileSet = new Set([...known.values(), ...Object.keys(gateFiles)]);
  const WF = aggregator.workflow;
  const declaredBlocks = new Set(jobs.filter((j) => j.workflow === WF).map((j) => j.job));
  if (typeof texts[WF] === 'string') {
    for (const [job, block] of jobBlocks(texts[WF])) {
      if (declaredBlocks.has(job) || job === aggregator.job) continue;
      const ran = [...gateFileSet].filter((f) => names(block, f));
      if (ran.length) findings.push(`${path.basename(WF)} job ${job} runs gate file(s) ${ran.join(', ')} but is not in JOBS, so nothing holds it to them`);
    }
  }
  return { findings, examined: jobs.length + Object.keys(placed).length + Object.keys(exempt).length + Object.keys(gateFiles).length,
    note: `${jobs.length} job(s), ${known.size} registered gate(s), ${Object.keys(placed).length} placed, `
      + `${Object.keys(exempt).length} exempt, ${Object.keys(gateFiles).length} gate file(s)` };
}

// ==========================================================================
// THE RUNTIME CHECK: what each job's uploaded gate list says it ran.
// records: Map(job id -> [record] | null); registry: [{ name }] (may be empty: the suite rows'
// records are the registry as CI loaded it, since test/run.mjs loads every test file).
// ==========================================================================
// The aggregator's `needs` key for a job: MANIFEST's own (ciNeed); by default a suite row is `test`, an engine
// leg is `tjs` (which calls the leg workflow), a ci.yml job is itself.
function needKey(j, manifest = MANIFEST) {
  return manifest.need ? manifest.need(j) : j.suite ? 'test' : j.job;
}

// Every finding is one of two kinds, and both stay red:
//   UNOBSERVED  something is ABSENT (no list, or a gate or file never reported) from a job that did not conclude
//               `success` (cancelled, skipped, failure: needs.<job>.result, from NEEDS): the job may have stopped
//               before reaching it. Infra (a runner-capacity cancel, as in run 44572930594) lands here; re-run it.
//   DARK        everything else: a gate that REPORTED skipped or failed (it was reached, whatever the job's
//               result), or anything absent from a job that succeeded (or whose result is unknown). The gate is
//               hidden, which is the failure this guard exists for.
// One evidence limit: every suite row but the macOS one is ci.yml's one `test` job (a matrix inside suite.yml), and
// needs.test.result is the matrix's combined result, so one red row makes the OTHER rows' absences UNOBSERVED too. Per-row results are
// not in `needs`; a row's own list, when it exists, is the per-row evidence, and its reported skips stay DARK.
function checkRan({ manifest, records, registry = [], needs = null }) {
  const { jobs, placed, exempt, files: gateFiles } = manifest;
  // node's reporter names the file where test() was CALLED, and guardTests() calls it inside test/guard.cjs: so
  // "guard gate: X" and "guard control: X can fail" carry test/guard.cjs, never the file that registered X. A file
  // whose only tests are guards then looked unrun (CI run 44597568635: guard-subcommands-gate, paint-differential,
  // lead-scrub-equivalence). They are attributed to the file the registry says registered X.
  const registeredIn = new Map(registry.map((g) => [g.name, g.file]));
  const fileOf = (r) => {
    const f = repoFile(r.file);
    if (f !== 'test/guard.cjs') return f;
    const m = /^guard (?:gate|control): (.+?)(?: can fail)?$/.exec(r.name || '');
    return (m && registeredIn.get(m[1])) || f;
  };
  const raw = [];
  const findings = { push: (msg, j, absent = false) => raw.push({ msg, j, absent }) };
  const universe = new Set([...registry.map((g) => g.name), ...Object.keys(placed), ...Object.keys(exempt)]);
  for (const rs of records.values()) for (const r of rs || []) { const g = gateOf(r.name); if (g) universe.add(g); }
  const declared = declaredGates(universe, manifest);
  // Some jobs run whole files which the suite also registers. A filtered or truncated report
  // must not earn a pass just because another test of the file ran. Use each suite's real names.
  const suiteNames = new Map();
  for (const j of jobs.filter((job) => job.suite)) {
    for (const r of records.get(j.id) || []) {
      const file = fileOf(r);
      if (!gateFiles[file] || repoFile(r.name) === file) continue;
      if (!suiteNames.has(file)) suiteNames.set(file, new Set());
      suiteNames.get(file).add(r.name);
    }
  }
  let examined = 0;
  const passedIn = new Map();
  for (const j of jobs) {
    const rs = records.get(j.id);
    if (!rs || !rs.length) {
      const files = Object.values(gateFiles).filter((f) => f.jobs?.includes(j.id));
      findings.push(`${j.id} uploaded no gate list (artifact gates-ran-${j.id}): no evidence for `
        + `${declared.get(j.id).size} gate(s) and ${files.length} gate file(s)`, j, true);
      continue;
    }
    const byGate = new Map();
    const byFile = new Map();
    for (const r of rs) {
      if (!hostMatches(j, r)) {
        findings.push(`${j.id}: "${r.name}" reported ${r.platform}-${r.arch}, expected ${j.platform}-${j.arch}`, j);
        continue;
      }
      const g = gateOf(r.name);
      if (g) byGate.set(g, [...(byGate.get(g) || []), r]);
      const f = fileOf(r);
      if (f) byFile.set(f, [...(byFile.get(f) || []), r]);
    }
    // The naude the suite builds needs its Node fetched first (suite.yml's own step): a test that skipped for want of it
    // judged no naude, whichever job it was in.
    const noNode = rs.filter((r) => r.skip && PINNED_NODE_ABSENT.test(r.skip));
    if (noNode.length) findings.push(`${j.id}: no naude was built, so ${noNode.length} test(s) that judge one skipped, ${repoFile(noNode[0].file) || noNode[0].file}: "${noNode[0].name}" first: ${noNode[0].skip}`, j);
    for (const [g, reps] of byGate) if (outcomeOf(reps) === 'passed') passedIn.set(g, [...(passedIn.get(g) || []), j.id]);
    for (const g of declared.get(j.id)) {
      examined++;
      const o = outcomeOf(byGate.get(g) || []);
      if (o !== 'passed') findings.push(`${j.id}: gate ${g} ${o}; ${j.id} must run it${placed[g] ? '' : ' (every registered gate runs in the suite unless test/ci-gates.cjs places or exempts it)'}`, j, o === 'never reported');
    }
    for (const [file, f] of Object.entries(gateFiles)) {
      if (!(f.jobs || []).includes(j.id)) continue;
      examined++;
      const reps = byFile.get(file) || [];
      if (!reps.length) { findings.push(`${j.id}: no test of ${file} reported; ${j.id} must run it`, j, true); continue; }
      const tests = new Map();
      for (const r of reps) tests.set(r.name, [...(tests.get(r.name) || []), r]);
      const required = new Set((f.required || {})[j.id]);
      for (const name of suiteNames.get(file) || []) {
        if (j.allSuiteNames || f.select?.(name)) required.add(name);
      }
      for (const name of required) {
        if (!tests.has(name)) findings.push(`${j.id}: ${file}: test "${name}" never reported`, j, true);
      }
      for (const [t, trs] of tests) {
        const o = outcomeOf(trs);
        if (o === 'passed') continue;
        if (o.startsWith('skipped') && f.skips && t in f.skips) continue;
        if (o.startsWith('skipped') && f.jobSkips && f.jobSkips[j.id] && t in f.jobSkips[j.id]) continue;
        findings.push(`${j.id}: ${file}: test "${t}" ${o}`, j);
      }
      for (const t of [...Object.keys(f.skips || {}), ...Object.keys((f.jobSkips || {})[j.id] || {})]) {
        if (!tests.has(t)) findings.push(`${j.id}: ${file}: the accepted skip "${t}" was never reported (renamed or gone?): re-measure it`, j, true);
      }
    }
  }
  // An exemption that is no longer true: the gate passed somewhere, so place it there instead.
  for (const name of Object.keys(exempt)) {
    if (passedIn.has(name)) findings.push(`gate ${name} is EXEMPT but passed in ${passedIn.get(name).join(', ')}: place it there instead`);
  }
  const ran = [...passedIn.keys()].length;
  const resultOf = (j) => (needs && needs[needKey(j, manifest)] && needs[needKey(j, manifest)].result) || null;
  const out = raw.map(({ msg, j, absent }) => {
    const r = absent && j && resultOf(j);
    return r && r !== 'success' ? `UNOBSERVED (${j.id} concluded ${r}): ${msg}` : `DARK: ${msg}`;
  });
  const unobserved = out.filter((m) => m.startsWith('UNOBSERVED')).length;
  return { findings: out, examined, note: `${jobs.length} job(s), ${universe.size} gate(s) in the universe, ${ran} passed in at least one job`
    + `${needs ? '' : '; NEEDS unset, so no job\'s result is known and every finding counts as DARK'}`
    + `\n  DARK: ${out.length - unobserved} finding(s): a gate reported skipped or failed, or was absent from a job that succeeded`
    + `\n  UNOBSERVED: ${unobserved} finding(s): absent from a job that concluded cancelled, skipped or failure, so maybe never reached` };
}

// SKIPPED IN EVERY JOB THAT RAN IT (test/skip-classes.cjs says why this exists): a test no CI job ran has never been
// judged by CI. Each such test's skip reason, in every job that reported it, must match a class; a class past its
// `until` date, or matching nothing, is a finding too, so the registry only shrinks by being true.
// A JOB THAT IS NOT THERE HAS NOT SKIPPED ANYTHING. A job cancelled, or never given a runner (GitHub often has no Mac),
// leaves no list, and one that stopped part way leaves a short one: either may have run what every other job skips, so
// such a test is UNOBSERVED ("cannot judge"), never "skipped everywhere", and no class is called unused or overdue on
// those lists. Still red, as checkRan's UNOBSERVED is: re-run the job. A job that concluded success ran all it runs; so did
// a suite row whose list holds run:end (test/lib/run-end.cjs), whatever needs.test says of its neighbours.
// NOR HAS A FILE THAT DIED: node --test stands in for a file whose process ended early (or that registered no test) with
// one record under the file's own name, and goes on. That job is unseen for that file, whatever its result or run:end say.
// NOR HAS A JOB THAT HAD NO ENGINE: when the leg that builds it did not succeed, a skip for want of it is that leg's
// silence (ci 52085926940: tjs-macos cancelled, node-shim-oracle-darwin ran on and skipped 59 tests), whatever the job's result.
const NO_ENGINE_SKIP = /(?:^|: (?:skipped — )?|\()(?:no (?:\w+ ){0,3}(?:engine|tjs)\b|needs an engine and )|need the engine's own report/;
// records: Map(job id -> [record] | null); manifest and needs as checkRan's. -> { findings, examined, note }
function checkSkippedEverywhere({ records, manifest = null, needs = null, registry = [], classes = require('./skip-classes.cjs').SKIP_CLASSES, today = new Date().toISOString().slice(0, 10) }) {
  const jobOf = new Map(((manifest && manifest.jobs) || []).map((j) => [j.id, j]));
  const guardOf = (name) => String(name).replace(/^guard (gate|control): | can fail$/g, '');
  const unseen = new Map();   // job id -> why its silence about a test says nothing
  for (const [job, rs] of records) {
    const need = jobOf.has(job) && needs && needs[needKey(jobOf.get(job), manifest)];
    const result = (need && need.result) || null;
    if (!rs || !rs.length) unseen.set(job, `${result || 'result unknown'}, no gate list`);
    else if (result && result !== 'success' && !(jobOf.has(job) && jobOf.get(job).suite && rs.some((r) => r.type === 'run:end'))) unseen.set(job, `${result}, ${rs.length} test(s) reported`);
  }
  const tests = new Map();
  const died = new Map();   // job id -> the files node stood in for there
  const findings = [];
  for (const [job, rs] of records) {
    for (const r of rs || []) {
      if (r.type !== 'test:pass' && r.type !== 'test:fail') continue;
      if (repoFile(r.file) && repoFile(r.name) === repoFile(r.file)) {
        died.set(job, (died.get(job) || new Set()).add(repoFile(r.file)));
        // A failing one is red in its job. A passing one is red nowhere but in a suite row (test/run.mjs's silentFiles).
        if (r.type === 'test:pass') findings.push(`EMPTY: ${repoFile(r.file)} reported no test of its own in ${job}, and node calls that a pass: it registered none there, or exited early. Register its tests, skipped with a reason`);
        continue;
      }
      const key = `${repoFile(r.file) || r.file}\u0000${r.name}`;
      const t = tests.get(key) || { file: repoFile(r.file) || r.file, name: r.name, ran: false, skips: new Map() };
      if (r.type === 'test:pass' && r.skip === undefined && r.todo === undefined) t.ran = true;
      else if (r.type === 'test:fail') t.ran = true;   // a failure is judged (red) where it happened
      else t.skips.set(job, r.skip !== undefined ? r.skip : r.todo);
      tests.set(key, t);
    }
  }
  // A suite row runs every file; any other declared job runs the files FILES (or UNJUDGED) lists for it, which
  // ci-gate-placement holds to the workflows' text. A guard's records name test/guard.cjs, not its own file: any job may
  // have run one, but an engine leg, which runs one file, only the guards placed in it.
  const runsFile = (job, file, name) => {
    const j = jobOf.get(job);
    if (!j || j.suite || !manifest.files) return true;
    if (file === 'test/guard.cjs') {
      const at = (manifest.placed || {})[guardOf(name)];
      return !j.leg || !!(at && at.jobs.includes(job));
    }
    return ((manifest.files[file] || {}).jobs || []).includes(job) || !!((manifest.unjudged || {})[file] || {})[job];
  };
  // Did the file that holds T die in JOB? A guard's file is the registry's word; one it does not know may be any that died.
  const guardFile = new Map(registry.map((g) => [g.name, g.file]));
  const diedIn = (job, t) => {
    if (!died.has(job)) return false;
    const file = t.file === 'test/guard.cjs' ? guardFile.get(guardOf(t.name)) : t.file;
    return !file || died.get(job).has(file);
  };
  // The unseen leg whose engine JOB lacked, if that is why it skipped.
  const legMissing = (job, reason) => {
    const leg = jobOf.has(job) && jobOf.get(job).engine && `leg-${jobOf.get(job).engine}`;
    return leg && unseen.has(leg) && NO_ENGINE_SKIP.test(String(reason)) ? leg : null;
  };
  // A skip that states no reason (`skip: true`, or a boolean precondition) is a finding in ANY job, not only where it
  // skips everywhere: the job's log says "# SKIP" and nothing else, so nobody reading it can tell an absent tool from a
  // forgotten decision (test/ci/ccache-ci.test.cjs's seven and clode-hosttools' two on windows, until 2026-12-07). Pass the reason as a string.
  for (const t of tests.values()) {
    for (const [job, reason] of t.skips) {
      if (reason === '') findings.push(`REASONLESS: ${t.file}: test "${t.name}" skipped in ${job} with no reason: pass skip a string`);
    }
  }
  // A skip that says "no runnable native" in a job that HAD one (test/cell-reporter.mjs's nativeAt): the test found its
  // native its own way and missed the one the job installed. Route it through test/lib/provider-resolve.cjs runnableNative.
  for (const [job, rs] of records) {
    for (const r of rs || []) {
      if (r.nativeAt) findings.push(`NATIVE-MISSED: ${repoFile(r.file) || r.file}: test "${r.name}" skipped in ${job} (${JSON.stringify(String(r.skip).slice(0, 120))}) though ${job} could run ${r.nativeAt}: resolve it through test/lib/provider-resolve.cjs runnableNative`);
    }
  }
  const hits = new Map(classes.map((c) => [c.name, 0]));
  let everywhere = 0;
  const cannotJudge = { tests: [], jobs: new Map(), rerun: new Set() };   // jobs: id -> why it may have run them
  for (const t of tests.values()) {
    if (t.ran) continue;
    everywhere++;
    const classOf = (reason) => classes.find((k) => k.match.test(String(reason)));
    const mayHaveRun = [...unseen.keys()].filter((job) => !t.skips.has(job) && runsFile(job, t.file, t.name));
    const noEngine = [...t.skips].map(([job, reason]) => [job, legMissing(job, reason)]).filter(([, leg]) => leg);
    const dead = [...died.keys()].filter((job) => !unseen.has(job) && !t.skips.has(job) && diedIn(job, t));
    if ((mayHaveRun.length || noEngine.length || dead.length) && ![...t.skips.values()].every(classOf)) {
      cannotJudge.tests.push(`${t.file}: test "${t.name}"`);
      for (const [job, leg] of noEngine) {
        cannotJudge.jobs.set(job, `it had no engine: ${leg} ${unseen.get(leg)}`);
        cannotJudge.rerun.add(leg);
      }
      for (const job of dead) {
        if (!cannotJudge.jobs.has(job)) cannotJudge.jobs.set(job, `${died.get(job).size} file(s) ended there before reporting every test: ${[...died.get(job)].join(', ')}`);
      }
      for (const job of mayHaveRun) if (!cannotJudge.jobs.has(job)) cannotJudge.jobs.set(job, unseen.get(job));
      continue;
    }
    for (const [job, reason] of t.skips) {
      const c = classOf(reason);
      if (c) { hits.set(c.name, hits.get(c.name) + 1); continue; }
      findings.push(`DARK: ${t.file}: test "${t.name}" is skipped in every job that ran it (${[...t.skips.keys()].join(', ')}), `
        + `and ${job}'s reason matches no class in test/skip-classes.cjs: ${JSON.stringify(String(reason).slice(0, 200))}`);
    }
  }
  if (cannotJudge.tests.length) {
    const rerun = [...new Set([...cannotJudge.rerun, ...cannotJudge.jobs.keys()])];
    const shown = cannotJudge.tests.slice(0, 20);
    findings.push(`UNOBSERVED: cannot judge ${cannotJudge.tests.length} test(s) skipped in every list there is, because `
      + `${[...cannotJudge.jobs].map(([j, why]) => `${j} (${why})`).join(', ')} may have run them: ${shown.join('; ')}`
      + `${cannotJudge.tests.length > shown.length ? `; and ${cannotJudge.tests.length - shown.length} more` : ''}. Re-run ${rerun.join(', ')}.`);
  }
  // Keep a gap until the first observed online run. Zero hits alone is still a stale class:
  // the named job must actually pass the rows (also required by checkRan), before review is due.
  const covered = [];
  for (const c of unseen.size || died.size ? [] : classes) {
    if (!hits.get(c.name) && c.coveredBy && today <= c.until) {
      const observed = c.coveredBy.every(({ job, file }) => {
        const names = manifest?.files?.[file]?.required?.[job];
        const rows = records.get(job) || [];
        return names?.length && rows.every((r) => hostMatches(jobOf.get(job), r))
          && names.every((name) => outcomeOf(rows.filter((r) => repoFile(r.file) === file && r.name === name)) === 'passed');
      });
      if (c.coveredBy.length && observed) {
        covered.push(c.name);
        continue;
      }
    }
    if (hits.get(c.name) === 0) findings.push(`skip class ${c.name} matches no test skipped everywhere: its gap is closed, delete it`);
    else if (c.until < today) {
      findings.push(`skip class ${c.name} (${c.kind}, ${hits.get(c.name)} skip(s)) was due for review on ${c.until}: `
        + `${c.kind === 'gap' ? 'fix the gap and delete the class, or re-argue it' : 're-read why and move the date'}. ${c.why}`);
    }
  }
  const byClass = classes.map((c) => `${c.name}=${hits.get(c.name)}`).join(' ');
  return { findings, examined: tests.size, note: `${tests.size} test(s) across ${records.size} job(s); ${everywhere} skipped in `
    + `every job that ran them. By class: ${byClass}`
    + (covered.length ? `; coverage observed, remove the temporary classes: ${covered.join(', ')}` : '')
    + `${unseen.size ? `; not observed: ${[...unseen].map(([j, why]) => `${j} (${why})`).join(', ')}, so no skip class was judged unused or overdue` : ''}`
    + `${died.size ? `; ended before reporting every test: ${[...died].map(([j, fsOf]) => `${j}: ${[...fsOf].join(', ')}`).join('; ')}` : ''}` };
}

// Read every job's gate list from `root` (one dir per artifact, gates-ran-<id>, *.jsonl at any
// depth). A missing dir is `null`: the job uploaded nothing.
function readRecords(root, jobs) {
  const out = new Map();
  for (const j of jobs) {
    const dir = path.join(root, `gates-ran-${j.id}`);
    if (!fs.existsSync(dir)) { out.set(j.id, null); continue; }
    const recs = [];
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith('.jsonl')) {
          for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
            if (!line.trim()) continue;
            try { recs.push(JSON.parse(line)); } catch { recs.push({ type: 'test:fail', name: `unparseable record in ${path.relative(root, p)}: ${line.slice(0, 80)}` }); }
          }
        }
      }
    };
    walk(dir);
    out.set(j.id, recs);
  }
  return out;
}

// THE REGISTRY, loaded: every test file that calls defineGuard, required in ONE child process that
// exits before node:test runs a single test (the same move guards-population's registry-size test
// makes), so registered() is the real universe, dynamic names (interactive-session-diff's
// sessionGuard) included. -> [{ name, file }] or throws naming what failed to load.
function loadRegistry({ repo = REPO, env = process.env } = {}) {
  const { execFileSync } = require('node:child_process');
  // Tracked AND untracked-but-not-ignored, as test/run.mjs discovers them: a gate in a file not yet
  // committed is still a gate the suite runs.
  const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', 'test'],
    { cwd: repo, encoding: 'utf8' });
  // Every test file that loads the guard module at all, not only those that spell a bare defineGuard( call: the
  // registry is what defineGuard REGISTERED when the file loaded, so a guard defined through an alias (or a helper)
  // counts. (It used to reuse guards-population's bare-call regex, and a guard registered through an alias was
  // invisible to both checks.)
  const candidates = out.split('\0').filter((f) => /\.test\.c?js$/.test(f) && !/\/(?:\.|fixtures\/|node_modules\/)/.test(f) && f !== 'test/ci/guard.test.cjs')
    .filter((f) => /guard\.cjs['"]/.test(fs.readFileSync(path.join(repo, f), 'utf8')));
  const script = [
    // Counting/listing guard registrations needs no engine, provider or before() hook (guards-population.test.cjs:203):
    // node:test runs top-level before() as soon as it is registered, which can build shared-naude inside this
    // 120s child and leave a dead maker behind in CLODE_TEST_RUN_TMP when the timeout kills it.
    `const _nt = require('node:test'); for (const k of ['before', 'after', 'beforeEach', 'afterEach']) _nt[k] = () => {};`,
    `const { registered } = require(${JSON.stringify(path.join(repo, 'test', 'guard.cjs'))});`,
    'const out = []; const errors = [];',
    `for (const f of ${JSON.stringify(candidates)}) {`,
    '  const before = new Set(registered().map((g) => g.name));',
    `  try { require(require('node:path').join(${JSON.stringify(repo)}, f)); } catch (e) { errors.push(f + ': ' + (e && e.message)); continue; }`,
    '  for (const g of registered()) if (!before.has(g.name)) out.push({ name: g.name, file: f });',
    '}',
    'process.stdout.write(JSON.stringify({ out, errors }));',
    'process.exit(0);',
  ].join('\n');
  const childEnv = { ...env };
  for (const k of ['CLODE_TJS', 'CLODE_PROVIDER_BIN', 'CLODE_PROVIDER_RECORDED_PATH', 'CLODE_CLAUDE_BIN',
    'CLODE_TEST_RUN_TMP', 'NODE_TEST_CONTEXT']) delete childEnv[k];
  const r = execFileSync(process.execPath, ['-e', script], { cwd: path.join(repo, 'test'), encoding: 'utf8', env: childEnv,
    timeout: 120000, maxBuffer: 16 * 1024 * 1024 });
  const { out: reg, errors } = JSON.parse(r);
  if (errors.length) throw new Error(`loading the gate registry failed: ${errors.join('; ')}`);
  return reg;
}

const MANIFEST = Object.freeze({ name: 'ci', jobs: JOBS, placed: PLACED, exempt: EXEMPT, files: FILES, unjudged: UNJUDGED,
  aggregator: AGGREGATOR, need: ciNeed });

// ==========================================================================
// RELEASE.YML, judged the same way before a release is cut (final review, observability plan): its jobs that run
// tests are the suite rows (release.yml's `suite` calls the same suite.yml), be-bytecode-oracle (the BE-sensitive
// rows), and every non-soft-fail release-tier engine leg (`leg` and `darwin-slices`). Its aggregator,
// gates-ran-in-release, must pass before the `release` job. Publish steps run no tests and are not judged.
// A gate PLACED only in ci.yml jobs has no release job to run it: it is EXEMPT here, naming where CI runs it.
// ==========================================================================
const BE_ORACLE = 'be-bytecode-oracle';
const RELEASE_JOBS = [
  ...JOBS.filter((j) => j.suite),
  { id: BE_ORACLE, workflow: RELEASE, job: BE_ORACLE, engine: 'linux-s390x-musl' },
  ...judgedLegs('release').map(legJob),
];
const RELEASE_IDS = new Set(RELEASE_JOBS.map((j) => j.id));
const RELEASE_PLACED = {};
const RELEASE_EXEMPT = { ...EXEMPT };
for (const [name, p] of Object.entries(PLACED)) {
  if (name === 'engine-hermeticity') { RELEASE_PLACED[name] = { ...p, jobs: RELEASE_JOBS.filter((j) => j.leg).map((j) => j.id) }; continue; }
  const here = p.jobs.filter((id) => RELEASE_IDS.has(id));
  if (here.length) RELEASE_PLACED[name] = { ...p, jobs: here };
  else RELEASE_EXEMPT[name] = `placed in ci.yml's ${p.jobs.join(', ')} (${p.why}); release.yml has no such job`;
}
const RELEASE_FILES = {
  'test/shim/node-shim-crypto.test.cjs': { jobs: [BE_ORACLE] },
  'test/shim/url-characterization.test.cjs': { jobs: [BE_ORACLE] },
};
for (const [file, f] of Object.entries(FILES)) {
  const here = (f.jobs || []).filter((id) => RELEASE_IDS.has(id));
  if (here.length) RELEASE_FILES[file] = { ...f, jobs: here };
}
RELEASE_FILES['test/build/depscan-guard.test.cjs'] = { jobs: RELEASE_JOBS.filter((j) => j.leg).map((j) => j.id) };
// (not skipped-everywhere: the release jobs run a few files each, so which tests no job ran is ci.yml's question)
const RELEASE_AGGREGATOR = { workflow: RELEASE, job: 'gates-ran-in-release', guards: ['gates-ran-in-ci'] };
const releaseNeed = (j) => (j.suite ? 'suite' : j.leg ? (TJS_LEGS.DARWIN_SLICES.includes(j.leg) ? 'darwin-slices' : 'leg') : j.job);
const RELEASE_MANIFEST = Object.freeze({ name: 'release', jobs: RELEASE_JOBS, placed: RELEASE_PLACED, exempt: RELEASE_EXEMPT,
  files: RELEASE_FILES, aggregator: RELEASE_AGGREGATOR, need: releaseNeed, gates: 'release' });
const MANIFESTS = { ci: MANIFEST, release: RELEASE_MANIFEST };

module.exports = {
  BSD_BLINK_EXCLUDE, OPENBSD_FSTAT, shimOracleFiles, platformBlock,
  needKey, gateUploads, legCallersIn,
  MANIFEST, RELEASE_MANIFEST, MANIFESTS, RELEASE, JOBS, PLACED, EXEMPT, FILES, AGGREGATOR, SUITE_ROWS, CI, SUITE, LEG,
  NO_ENGINE_SKIP, declaredGates, outcomeOf, repoFile, gateOf, names, jobBlocks,
  checkPlacement, checkRan, checkSkippedEverywhere, readRecords, loadRegistry,
};
