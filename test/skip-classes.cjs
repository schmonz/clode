'use strict';
// WHY A TEST MAY BE SKIPPED IN EVERY CI JOB THAT RUNS IT. test/ci-gates.cjs's checkSkippedEverywhere reads every CI
// job's records (test/cell-reporter.mjs) and finds each test that no job ran: CI has never judged it, and its green
// says nothing about it. Each such test's skip reason must match a class here, or that check, skipped-everywhere, fails.
// ci.yml's gates-ran-in-ci job runs it on every push (since 2026-12-27: written 2026-12-07, it ran in no job for three
// weeks, because the job's step selected its sibling by name). A job that left no list may have run the test: then the
// check says it cannot judge, and no class is held to its date or its use.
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

const GAP_REVIEW = '2027-01-31';
const DESIGN_REVIEW = '2027-03-31';

const SKIP_CLASSES = [
  // ---- gaps -----------------------------------------------------------------------------------------------------
  {
    name: 'baude-has-no-ci-job',
    kind: 'gap',
    match: new RegExp([
      /^CLODE_OFFLINE=1 — the build fetches Blink and the musl apk;/,
      /^CLODE_OFFLINE=1: run with `node test\/run\.mjs --online` \(fetches ~190 MB of upstream and builds Blink\)$/,
      /^CLODE_OFFLINE=1: fetches ~4 MB from Alpine$/,
      /^needs a Linux x64 or arm64 host, or NetBSD x64 or arm64, or OpenBSD x64 \(this is /,   // the macOS and windows rows
      /^POSIX sh scripts; Windows is plan 3$/,
    ].map((r) => r.source).join('|')),
    why: 'baude (Blink running machine-code upstream) is tested online, on a Linux or BSD host, and no workflow builds '
      + 'Blink: its CI legs are the baude track\'s plan 3, not built yet. Fix: a Linux job that runs scripts/build-blink.sh '
      + 'once and these files with BLINK_BUILT',
    until: GAP_REVIEW,
  },
  {
    name: 'bsd-host-only',
    kind: 'gap',
    match: /^OpenBSD only: fstat text rows$|^NetBSD x64 and OpenBSD x64 only$/,
    why: 'judged only on a BSD host, and the BSD legs build and smoke an engine in their VM without running node:test '
      + 'there. Measured by hand on the BSD boxes; the baude track\'s plan 3 is where a BSD CI host would come from',
    until: GAP_REVIEW,
  },
  {
    name: 'npm-free-provisioning',
    kind: 'gap',
    match: new RegExp([
      /^DEFERRED: the pinned txiki checkout has a pnpm-lock\.yaml and no package-lock\.json/,        // ubuntu
      /^no vendor checkout at \S+ — run `node scripts\/build-tjs\.cjs --source-only` once$/,      // macOS, alpine
      /^POSIX sh$/,                                                                              // windows
    ].map((r) => r.source).join('|')),
    why: 'BROKEN since the engine moved to txiki.js v26.11.0 (2026-12-15), which locks with pnpm: '
      + 'scripts/provision-bundle-inputs.sh reads package-lock.json alone, so provisioning without npm fails and every '
      + 'build falls back to npm. Fix: read pnpm-lock.yaml (it is an engine source: every engine is rebuilt)',
    until: GAP_REVIEW,
  },
  {
    name: 'doctor-screen-gone',
    kind: 'gap',
    match: /^\/doctor drew no full-screen report|^live-render opt-in only on darwin/,
    why: 'the stale-frames row (RECIPE F3) waits for a screen upstream stopped drawing by 2.1.251, native and quaude '
      + 'alike, so no host can run it. Fix: drive it against a screen that still exists, or drop the row',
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
    name: 'upstream-archive-download',
    kind: 'by-design',
    match: /^CLODE_OFFLINE=1: run with `node test\/run\.mjs --online` \(fetches ~1\.1 GB\)$/,
    why: 'downloads four whole upstream releases (~1.1 GB) that never change, to re-check the format detector on them; '
      + 'the same file judges it on synthetic binaries of both kinds everywhere',
    until: DESIGN_REVIEW,
  },
  {
    name: 'cross-built-product',
    kind: 'by-design',
    match: /^no CLODE_QUAUDE_EXE$/,
    why: 'judges a quaude.exe assembled on another OS, and no Windows job can be handed one: a built quaude holds '
      + 'upstream\'s bytes and is never uploaded. The windows suite row builds its own and judges that (quaude-build.test.cjs)',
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
    match: /^not writing evidence \(CLODE_LOCAL_EVIDENCE_WRITE unset\)|^need two carves of ONE version|^no provider binary for 2\.1\.\d+ \(fetch with|^no template cache at /,
    why: 'a local oracle: writes evidence for a VM run, or reads old providers, carves or fetched engine templates that a '
      + 'dev box keeps and CI does not (every engine leg runs depscan on the engine it built: depscan-guard.test.cjs)',
    until: DESIGN_REVIEW,
  },
];

module.exports = { SKIP_CLASSES, GAP_REVIEW, DESIGN_REVIEW };
