'use strict';
// WHY A TEST MAY BE SKIPPED IN EVERY CI JOB THAT RUNS IT. test/ci-gates.cjs's checkSkippedEverywhere reads every CI
// job's records (test/cell-reporter.mjs) and finds each test that no job ran: CI has never judged it, and its green
// says nothing about it. Each such test's skip reason must match a class here, or the gates-ran-in-ci job is red.
//
// The class this exists for (2026-12-06): inspect.test.cjs's strict gate was skipped from 2026-09-02 on by a constant
// ("31 unreviewed Bun APIs") for three months after --strict went clean, and the host-module invariant beside it went
// unjudged the whole time. Measured on CI run 47773762552 (the last green one, 2026-12-07): 4524 tests, 252 of them
// skipped in every job that ran them; ~200 because the test/suite rows have no engine.
//
// A class is one of two kinds:
//   kind 'by-design'  never run in CI on purpose (spends real tokens, a multi-minute opt-in build, a local-only
//                     oracle). `why` says so; `until` is when the decision is looked at again.
//   kind 'gap'        CI SHOULD run it and does not (a missing engine, tool or platform). `until` is near: past it
//                     the job is red until the gap is fixed (and the class deleted) or the class is re-argued.
// Every class is held to its date, and a class that matches no test skipped everywhere is itself a finding (the gap
// was fixed: delete the class), so the list only shrinks by being true.
//
// `match` is tested against the skip reason node:test reported (paths in it differ per runner, so match the words).

const GAP_REVIEW = '2026-12-31';
const DESIGN_REVIEW = '2027-03-31';

const SKIP_CLASSES = [
  // ---- gaps -----------------------------------------------------------------------------------------------------
  {
    name: 'no-engine-in-suite',
    kind: 'gap',
    match: /no tjs (binary|engine)|^no engine\b|^no CLODE_TJS engine|^no real tjs|^no tjsc\b|No tjs engine is reachable|^no locally built engine|^the pinned bootstrap engine .* is not in the resolver's cache/,
    why: 'the test/suite rows (ubuntu, windows) run without an engine, so every quaude row in the suite skips there; the '
      + 'tjs legs build that engine in the same run. Fix: the suite rows take the leg\'s engine (CLODE_TJS)',
    until: GAP_REVIEW,
  },
  {
    name: 'no-vendor-checkout-in-suite',
    kind: 'gap',
    match: /^no (vendor checkout|txiki\.js checkout|warm txiki\.js vendor checkout|template cache)|vendored txiki\.js tree is not present/,
    why: 'the suite rows have no txiki.js source checkout or engine templates, which the engine legs fetch',
    until: GAP_REVIEW,
  },
  {
    name: 'provider-not-native-in-suite',
    kind: 'gap',
    match: /does not run (as rg here|here as native)|^no native `claude` on PATH|^no provider binary resolved|^no CLODE_QUAUDE_EXE/,
    why: 'the suite rows stage a MINIMISED provider (or none), which cannot run as rg or as native Bun; these rows need '
      + 'the full pinned provider of the runner\'s own platform',
    until: GAP_REVIEW,
  },
  {
    name: 'no-darwin-provider-for-agentic',
    kind: 'gap',
    match: /^no darwin-carved provider|^no CLODE_DARWIN_PROVIDER_BIN/,
    why: 'node-shim-agentic\'s darwin rows need a darwin carve; node-shim-oracle-darwin does not hand it one',
    until: GAP_REVIEW,
  },
  {
    name: 'host-tool-missing-in-suite',
    kind: 'gap',
    match: /^zsh is not installed on this host|^no ugrep on this host|^mandoc not available/,
    why: 'a host tool the row needs is not installed on that runner (zsh on ubuntu, ugrep on windows, mandoc)',
    until: GAP_REVIEW,
  },
  {
    name: 'darwin-only-no-darwin-suite',
    kind: 'gap',
    match: /^macOS only$|darwin-only|^security\(1\) is darwin-only|^the Keychain is darwin's/,
    why: 'the row is darwin-only and no CI job running its file is darwin (the suite matrix is ubuntu and windows)',
    until: GAP_REVIEW,
  },
  {
    name: 'windows-unmeasured',
    kind: 'gap',
    match: /unmeasured|POSIX-shaped|^POSIX sh$|is POSIX sh and|^POSIX-only|drives a POSIX `#!\/bin\/sh`|^the stdin kinds and the trees here are POSIX|^the Bash tool needs bash|N\/A on Windows ConPTY|a POSIX path$|^the fake targets are #!\/bin\/sh wrappers|POSIX-shell sourcing has no Windows analog/,
    why: 'skipped on windows as unmeasured or POSIX-only, AND skipped on every POSIX job for another reason (usually no '
      + 'engine), so no job runs it',
    until: GAP_REVIEW,
  },
  {
    name: 'platform-branch-not-reached',
    kind: 'gap',
    match: /^native would sandbox here/,
    why: 'the row\'s branch applies only where native does not sandbox, and the one job that runs it does',
    until: GAP_REVIEW,
  },
  {
    name: 'skip-without-reason',
    kind: 'gap',
    match: /^$/,
    why: 'a skip that states no reason (test/ccache-ci.test.cjs on ubuntu, CI run 47773762552); its comment says the '
      + 'ubuntu and macos rows run it for real',
    until: GAP_REVIEW,
  },
  {
    name: 'deferred',
    kind: 'gap',
    match: /^DEFERRED\b/,
    why: 'a decision, not an environment: exactly the shape this registry exists for. Each one names its BACKLOG entry',
    until: GAP_REVIEW,
  },

  // ---- by design --------------------------------------------------------------------------------------------------
  {
    name: 'live-online',
    kind: 'by-design',
    match: /^live ONLINE opt-in only|^set CLODE_LIVE_ROUNDTRIP=1/,
    why: 'drives a REAL model with real credentials and spends real tokens; CI holds no credentials',
    until: DESIGN_REVIEW,
  },
  {
    name: 'heavy-opt-in',
    kind: 'by-design',
    match: /^opt-in(:| only:)|^live cross-build opt-in only/,
    why: 'a real engine build or network provision of minutes; the engine legs build for real on every push',
    until: DESIGN_REVIEW,
  },
  {
    name: 'aggregator-only',
    kind: 'by-design',
    match: /not the gates-ran-in-ci job \(CLODE_GATES_RAN unset\)/,
    why: 'runs in the gates-ran-in-ci job itself, which reads every list and uploads none',
    until: DESIGN_REVIEW,
  },
  {
    name: 'local-oracle',
    kind: 'by-design',
    match: /^not writing evidence \(CLODE_LOCAL_EVIDENCE_WRITE unset\)|^need two carves of ONE version|^no provider binary for 2\.1\.\d+ \(fetch with/,
    why: 'a local oracle: writes evidence for a VM run, or compares carves/old providers a box keeps and CI does not',
    until: DESIGN_REVIEW,
  },
];

module.exports = { SKIP_CLASSES, GAP_REVIEW, DESIGN_REVIEW };
