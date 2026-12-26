#!/usr/bin/env node
// THE tjs builder leg manifest — single source of truth for BOTH GHA builds
// (user decision 2026-07-11: no duplicated leg definitions between the
// per-push and release workflows). .github/workflows/tjs-legs.yml consumes
// this via `node scripts/tjs-legs.mjs <tier>` and feeds the JSON straight to
// `strategy.matrix.include`; field names ARE the matrix keys. Invariants
// locked by test/tjs-legs.test.cjs.
//
// Tiers:
//   release — the full matrix, exactly the former release.yml inline list:
//             every arch, publish/attest flags live.
//   ci      — per-push: every OS in the matrix (user decision 2026-07-11),
//             ONE arch each. The arch twins (BSD arm64 under TCG, the
//             qemu-user musl arches) stay release-only — slow, little signal
//             beyond their amd64 siblings — as does openindiana (the illumos
//             distro twin of omnios, same kernel family). publish/attest are
//             stripped; VM legs run soft-fail (house rule: new-to-CI legs
//             EARN hard status by staying green).
//
// `ci: true` marks a leg as part of the per-push tier. Engine config
// (static/wasm/mimalloc/ffi/guest-*) is shared by construction — CI smokes
// what the release will ship (test: "byte-for-byte on engine config").

const VM = (leg) => leg['guest-platform'] && !['native', 'alpine'].includes(leg['guest-platform']);

// CI latency split (measured from run 33959009299, 2026-09-05): four oracle
// jobs in ci.yml each declare `needs: [changes, tjs]` — job-level, so all 29
// `ci`-tier legs had to finish before an oracle that consumes only ONE fast
// artifact (tjs-linux-x64-musl or tjs-darwin-arm64) could start. Measured leg
// durations that run: native/alpine legs finished in 8-9 minutes; the NetBSD
// build.sh cross-toolchain fleet (tier2, builds a whole toolchain from source)
// and the VM/qemu guests ran 75-113 minutes — ~104 minutes paid for nothing an
// oracle needed. `only: 'fast'`/`'slow'` (see cli() below) splits ci.yml's tjs
// job on exactly this property, derived from the manifest — not a hardcoded
// leg-name list, so a leg that changes guest-platform/tier2 status
// re-partitions itself with no YAML edit.
export const SLOW_CI_LEG = (leg) => VM(leg) || Boolean(leg.tier2);
// A fast leg on a macOS RUNNER: GitHub's macOS arm64 pool is the one that queues (ci 47905472580, 2026-12-07: the
// darwin-arm64 leg was never acquired and cancelled after 30 min; ci 47942891875 queued it over an hour). ci.yml builds
// these in their own `tjs-macos` job, so only the jobs that download a macOS leg's artifact wait on that pool.
export const MACOS_RUNNER_LEG = (leg) => /^macos-/.test(String(leg.os));
// ci.yml's job that builds a ci-tier leg (the `needs` a consumer of its artifact names).
export const ciLegJob = (leg) => (SLOW_CI_LEG(leg) ? 'tjs-slow' : MACOS_RUNNER_LEG(leg) ? 'tjs-macos' : 'tjs');

// GUEST-VM LEG TIMEOUTS ARE DERIVED, NOT CHOSEN. Each was a flat 20 minutes, which
// ci 44718991403 (freebsd-amd64, 2026-11-20) crossed with no hang anywhere: its package
// step ran 14.4 minutes (10:27:25-10:41:50: pkg 2.7.5->2.9.2 self-upgrade, catalogue
// re-fetched, then 43 packages / 118 MiB at ~0.17 MB/s) against a measured p50 of 0.3.
//   timeout = ceil5(worst successful job + PKG_MIRROR_BUDGET_MIN)
// worstSuccessMin: the slowest SUCCESSFUL job (whole job, its normal package step
// included) over every ci.yml + release.yml run 2026-09-25..2026-11-20 (77-79 successes
// per leg; `gh api .../runs/<id>/jobs`). pkgP50Min / pkgMaxMin: the package step alone
// (guest script start -> "guest: verified on PATH and runnable"), from the 10 newest
// successful job logs per leg. Each row names the run and job its worst success came from.
// Five of the six worst successes fall on 2026-09-25/26 (cause not investigated); the
// Aug-era "2.3-5.6 minute" spans counted ~14 runs before that and are superseded. freebsd's and midnightbsd's identical 12.92 are two different jobs (checked).
// PKG_MIRROR_BUDGET_MIN is the worst package step measured
// on ANY leg — the slow-mirror window above — because a mirror stall is not leg-specific,
// and the routine package step is ~1 minute everywhere, so it cannot be the budget.
// The guest action now prints the package step's elapsed time, MB fetched and mirror
// every minute, so the next overrun names its cause. Re-measure; never just bump.
export const PKG_MIRROR_BUDGET_MIN = 14.4;   // ci 44718991403, freebsd-amd64, 2026-11-20
export const GUEST_JOB_MINUTES = {
  'netbsd-amd64':       { worstSuccessMin: 14.82, pkgP50Min: 0.61, pkgMaxMin: 0.94 },  // ci 36234851168 job 108384985815 (2026-09-26)
  'freebsd-amd64':      { worstSuccessMin: 12.92, pkgP50Min: 0.32, pkgMaxMin: 0.40 },  // ci 44597568635 job 135820354552 (2026-11-19)
  'openbsd-amd64':      { worstSuccessMin: 15.67, pkgP50Min: 0.96, pkgMaxMin: 1.19 },  // ci 36234851168 job 108384985791 (2026-09-26)
  'dragonflybsd-amd64': { worstSuccessMin: 10.82, pkgP50Min: 0.89, pkgMaxMin: 1.15 },  // ci 36253553370 job 108436593844 (2026-09-26)
  'omnios-amd64':       { worstSuccessMin: 13.98, pkgP50Min: 0.54, pkgMaxMin: 0.65 },  // ci 36172348016 job 108195810287 (2026-09-25)
  'midnightbsd-amd64':  { worstSuccessMin: 12.92, pkgP50Min: 0.31, pkgMaxMin: 0.38 },  // ci 36160689449 job 108156317949 (2026-09-25)
};
export function guestTimeout(leg) {
  const m = GUEST_JOB_MINUTES[leg];
  if (!m) throw new Error(`guestTimeout: no measurement for ${leg} in GUEST_JOB_MINUTES`);
  return Math.ceil((m.worstSuccessMin + PKG_MIRROR_BUDGET_MIN) / 5) * 5;
}

// Version policy (user decision 2026-07-11): CI builds the NEWEST available
// version of each OS (early warning on the front edge); release builds — and
// publishes from — the OLDEST version that can still build (the compat
// floor, glibc-style). The base `os`/`guest-version` fields are the RELEASE
// values; `ci-os`/`ci-guest-version` override them for the ci tier where the
// ends differ. The release floor is EMPIRICAL, not oldest-in-catalog: old
// guest images carry old package repos (OpenBSD 6.8 ships node far below the
// build floor of 20; FreeBSD 12's pkg repos vanished at EOL) — each floor is
// walked down leg-by-leg via the tjs-legs.yml workflow_dispatch knob and
// committed only once proven green. Floors still to walk (candidates from
// the 2026-07-11 catalog sweep): netbsd 9.2, openbsd ≤7.9, freebsd ≤14.4,
// omnios r151056, openindiana 202510-build, and the arm64 twins (netbsd
// 10.0 / freebsd 12.4 / openbsd 6.8 — 300-min TCG legs, walk last). The
// alpine/musl legs are exempt: output is fully static, so the image version
// is a toolchain detail, not a compat floor. Single-version catalogs
// (dragonflybsd, midnightbsd, haiku, solaris — its variants are toolchains)
// have no ends to split. Freshness: Renovate owns the EXPLICIT ci pins (the
// `// renovate:` annotations below + customDatasources in
// .github/renovate.json — its built-in datasources can't read cpa's
// release-asset catalogs, but its custom ones can); the weekly
// scripts/check-guest-versions.mjs sweep backstops implicit pins, floor
// existence, and runner labels.

import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

// NetBSD src for every build.sh leg: a COMMIT, never a branch. The toolchain cache is keyed on this text, so a
// branch name was pinned only while the cache held; the first miss built the branch's tip. Run 48241385343 is what
// that costs: the runner's gcc moved (a new cache key), netbsd-10 had pulled up xz on 2026-12-08 (ticket #1438)
// without updating tools/xz-bin, and macppc's `build.sh tools` died at nbxz (undefined tuklib_*). This is the last
// netbsd-10 commit before that pull-up (ticket #1437, 2026-12-08T19:57:50Z). Bump it on purpose, as a pin.
export const NETBSD_SRC = '69ab42292f4815d2b8cbb3e43501eba81b7e0c09';

// GUEST PACKAGES HELD AT ONE VERSION, `name@version` in a leg's guest-packages. `bad` is every newer build known not to
// work, spelled whole as the catalog does (release, OS, branch, time); `lift` is what ends the hold.
// scripts/guest-packages-check.mjs (daily, upstream-drift.yml) goes red when the catalog offers a version newer than all of
// `bad`, or another build of a bad one (a repair under the same number), and when it no longer offers the held one.
//
// ooce/library/libuv 1.51.0 (2026-12-26): OmniOS published 1.53.0 on 2026-12-19, the first libuv to use posix_spawn off
// Apple. From then on a link step of cmake's never returned: `cmake -E cmake_link_script`, over 15 minutes on a whole CPU
// in uv_spawn -> uv__nonblock_fcntl on fd 4, the event port of cmake's own loop (CI 51905880864). 1.53.0 takes the numbers
// it picked for the child's fds and changes the parent's fds of those numbers; libuv ae3860b7 stops that. Why the fcntl never ends is not known, so a new version has to be SEEN to compile here. cmake 4.5.1 asks for
// libuv 1.51.0 or newer and node-22 for none (pkg.omnios.org manifests), so neither is held.
export const GUEST_HOLDS = {
  'ooce/library/libuv@1.51.0': { bad: ['1.53.0,5.11-151058.0:20261219T104109Z'],
    lift: 'OmniOS packages a libuv that contains libuv ae3860b7 (a release after 1.53.0, or 1.53.0 rebuilt with it), and omnios-amd64 compiles with it; if the new build lacks it, add it to `bad`' },
};

const LEGS = [
  // ---- T1 native runners
  // Naming (user decision 2026-07-10): tjs builders own the CANONICAL name
  // clode-<ver>-<platform>; the transitional Node-SEA binaries carry the
  // -node engine tag instead.
  // Release builds on the OLDEST arm64 runner GitHub still hosts (the 2026-07-11
  // policy, 22bd1e3); ci rides the newest (macos-26). That was macos-14 until GitHub
  // retired it for arm64 on 2026-11-02 (release dry run 44653527211 was cancelled on
  // it), so now macos-15. The labels allowed here live in scripts/runner-labels.cjs.
  //
  // THE 11.0 FLOOR WAS A LABEL, NOT A FACT, until 2026-11-19. This leg set no
  // macos-min, so clang took the deployment target from the runner: the arm64 slice of
  // the published clode-0.20260831.1-macos carries LC_BUILD_VERSION minos 14.0 (measured
  // with otool), not 11.0. The runner OS WAS the floor, which is why retiring the
  // runner looked like it threatened the floor. 'macos-min': '11.0' now pins the
  // deployment target explicitly, so the floor no longer depends on which image builds
  // it, and the floor gate checks minos on every run.
  // publish:false: the arm64/x64 legs still build + blobulate + smoke (validation) and
  // upload their bare ENGINE slice (tjs-darwin-*), which release.yml's
  // darwin-universal job lipo's into the shipped 4-arch fat binary. The single-
  // arch builders are redundant with the universal (which contains their slices)
  // — darwin ships exactly ONE artifact, clode-<ver>-macos (user pref
  // 2026-07-15). i386/ppc were never standalone (no-exec) — universal-only.
  { leg: 'darwin-arm64', os: 'macos-15', 'ci-os': 'macos-26', publish: false, pack: true, ci: true, floor: '11.0', 'macos-min': '11.0',
    // MAINTAINER RULING 2026-08-04: tier 1 keeps its STRICT meaning — all six
    // FLOOR_ROWS (A1,B1,B4,C1,D1,G7) green, no partial credit. Not one
    // run-target in the whole ledger clears that bar today, this one
    // included, so tier 0 is correct even though its coverage is the best in
    // the ledger. floorCoverage('darwin-arm64') derives this from
    // test/fidelity/RESULTS.md (do not hand-edit the tier without adding the
    // missing rows there first — test/tjs-legs.test.cjs enforces the two stay
    // consistent). Evidence behind the green rows: spike/quickjs/results/
    // cosmo-fidelity-run.md sec.3 (2026-07-29, native-tjs CONTROL, bundle
    // 2.1.218, 7/7 scenarios) + BACKLOG.md's 2026-07-30 "at parity with
    // native tjs" entry (adds Edit). tier 2 stays unclaimed regardless: F3/F4
    // remain open per this leg's long-running daily-drive notes, so even a
    // clean floor wouldn't back the full recipe.
    // RE-DRIVEN 2026-09-22 at the PINNED bundle against a freshly built quaude: same
    // 6/6. The 2.1.278 candidate clears the five headless rows and FAILS D1 (the TUI
    // enters the alternate screen and paints nothing), which is the reason the pin
    // still has not moved — RESULTS.md carries the measurement and the localization.
    fidelity: { tier: 1, date: '2026-09-22', bundle: '2.1.251', how: 'primary-darwin',
                note: 'floor 6/6 GREEN (A1,B1,B4,C1,D1,G7) — the first run-target to clear the floor, re-driven 2026-09-22 at the pinned bundle. A1/B1/B4/C1/G7 from scripts/floor-probe.mjs against a freshly built quaude; D1 from a real node-pty session (TUI booted, mock turn answered, /quit exited code 0 in 1424ms). Tier 2 stays unclaimed, but for a different reason than before: F3 is unrunnable as written (its /doctor repro no longer exists upstream) and F4 has now passed on another run-target — see RESULTS.md. The 2.1.278 candidate FAILS D1 here' } },
  // glibc Linux: a CI-only CANARY (ciOnly:true → built in CI, filtered OUT of the
  // release tier; NB `smoke` is a different, taken field — the qemu-user smoke
  // MODE on the musl legs). The published Linux artifacts are musl-static
  // (Decision 3), so
  // glibc ships nothing today and must not gate a release. It earns its keep two
  // ways: (1) a second-libc, dynamic-link canary — a distinct compile+link
  // environment that catches non-portable code the static-musl build hides (musl's
  // tiny thread stack, getaddrinfo/NSS, symbol visibility); (2) the WARM
  // glibc-dynamic path we promote to a PUBLISHER the day we target a musl-less
  // Linux arch — musl has no port for alpha, hppa, or sparc64, so Linux on those
  // needs glibc-dynamic. The base os pins the oldest hosted ubuntu (the glibc
  // ABI floor we'd build that shipping binary against); ci rides the newest.
  { leg: 'linux-x64-glibc', os: 'ubuntu-22.04', 'ci-os': 'ubuntu-26.04', publish: false, ci: true, ciOnly: true },
  { leg: 'linux-arm64-glibc', os: 'ubuntu-22.04-arm', 'ci-os': 'ubuntu-26.04-arm', publish: false, ci: true, ciOnly: true },
  // ---- T1.5 Alpine musl-static (the published Linux artifacts)
  { leg: 'linux-x64-musl', os: 'ubuntu-latest', 'guest-platform': 'alpine', 'guest-arch': 'x86_64',
    static: true, publish: true, ci: true,   // ci: per-push twin of THE published Linux artifact
    fidelity: { tier: 0, date: '2026-08-02', how: 'ci',
                note: 'floor 1/6 green (G7 — the build-pipeline PONG smoke, run on the ubuntu runner (static musl, same kernel+arch)); A1,B1,B4,C1,D1 not driven — see RESULTS.md' } },
  { leg: 'linux-arm64-musl', os: 'ubuntu-24.04-arm', 'guest-platform': 'alpine', 'guest-arch': 'aarch64',
    static: true, publish: true,              // alpine container on the arm runner
    fidelity: { tier: 0, date: '2026-08-02', how: 'ci',
                note: 'floor 1/6 green (G7 — the build-pipeline PONG smoke, run on the ubuntu-24.04-arm runner (static musl)); A1,B1,B4,C1,D1 not driven — see RESULTS.md' } },
  { leg: 'linux-s390x-musl', os: 'ubuntu-latest', 'guest-platform': 'alpine', 'guest-arch': 's390x',
    static: true, wasm: 'off',                // WAMR's MAP_32BIT is x86/ARM-only; undefined on s390x
    // CORRECTED 2026-08-24: this said "PONG-class smoke lives in the be-oracle
    // job", which was never true — the PONG row SELF-SKIPPED there, and
    // be-oracle has since been deleted outright (release.yml now says so in as
    // many words). The comment also contradicted this leg's own fidelity block
    // three lines down, which has always correctly read `tier: 0, zero floor
    // coverage`. No PONG-class smoke runs on s390x anywhere: `smoke: 'version'`
    // is the whole story, and a --version answer is not a turn.
    publish: true, smoke: 'version',
    timeout: 300, 'soft-fail': true,          // slow qemu-user BE leg — non-blocking (plan T1.5)
    fidelity: { tier: 0,
                note: 'zero floor coverage: this leg smokes --version only (smoke: \'version\'), so the build-pipeline PONG turn NEVER runs on s390x — see RESULTS.md "What earns a row"' } },
  // ---- Phase-2 legs (plan Q2 PHASE-2 PICKUP). New legs start soft-fail and
  // EARN hard status by smoking green (house rule) — dispatches #5-#13
  // hardened everything except the slow qemu-user TCG class (non-blocking by
  // design, like s390x). publish:true only materializes an artifact when the
  // leg is green.
  // darwin-x64 floor walk (spec 2026-07-11): release builds against the
  // pinned 10.6 SDK with deployment target 10.6 — the oldest macOS with a
  // real x86_64 userland, so one honest floor covers every 64-bit Intel Mac
  // (and becomes the x86_64 SLICE of the universal fat binary later). ci
  // would ride the stock runner SDK (fields stripped) if this leg joins ci.
  // wasm/mimalloc off: the ONLY thread-local storage in the whole stack
  // lives in WAMR + mimalloc, and Darwin TLV needs a 10.7+ target — same
  // config every VM leg ships. ffi off: nothing shipped imports tjs:ffi,
  // and it spares the 10.6 sysroot a libffi question (also VM-leg parity).
  // PROVEN floor (probe run 29166443318, 2026-07-11): honest 10.6-SDK
  // build (Csu-grafted crt1.10.6.o), blobulate + full quaude smoke green on
  // macos-15-intel, floor gate LC_VERSION_MIN_MACOSX 10.6. Walk receipts:
  // probe 1 = 29165326041 (crt wall), probe 2 = 29165510612 (CXX wall),
  // then the local Rosetta bench (PINS.md "darwin floor walk fixups").
  // REAL-HARDWARE PROOF 2026-07-11: on Mavericks 10.9.5 (Darwin 13.4.0,
  // x86_64) the builder ran, fetched the provider (mbedtls TLS), blobulated a
  // quaude ON the box (29MB, bundle 2.1.179), PONG + attest green, quaude
  // answers --version. The 10.6..10.9 gap is covered by the honest SDK.
  { leg: 'darwin-x64', os: 'ubuntu-latest', publish: false, pack: true,  // slice-only builder (ships via darwin-universal); engine IS a cross-build --target
    // CROSS-BUILT on ubuntu via the osxcross image (ci/osxcross-darwin, built in
    // CI with GHA layer cache) — off the deprecating macos-15-intel runner
    // (proven end-to-end on real Mavericks). no-exec: a Mach-O can't run on the
    // Linux builder (the universal job can smoke the x64 slice under Rosetta on
    // macos-26). macos-min/arch feed the floor gate; the cross toolchain file
    // (scripts/darwin-x64.toolchain.cmake) carries the actual 10.6 floor.
    'cross-dockerfile': 'ci/osxcross-darwin', 'cross-file': 'scripts/darwin-x64.toolchain.cmake',
    'macos-min': '10.6', 'macos-arch': 'x86_64', floor: '10.6', 'no-exec': true,
    wasm: 'off', mimalloc: 'off', ffi: 'off',
    // Commit 57fb352 (2026-07-11, "darwin-x64 floor proven on real Mavericks
    // hardware"): on a real Mavericks 10.9.5 box (Darwin 13.4.0, x86_64) the
    // builder fetched the provider over mbedtls TLS and blobulated a 29MB quaude
    // ON-BOX (bundle 2.1.179), PONG + attest green, quaude answers --version.
    // `PONG` in libexec/clode-build.cjs is exactly RECIPE G7 (`-p 'say PONG'`
    // against a mock, exit 0 + response matched + POST verified) — real, not
    // asserted, evidence. That equivalence is now WRITTEN DOWN and applied to
    // every leg that executes the smoke on its own target (RESULTS.md, "What
    // earns a row" #2): it was being counted here and silently discounted on
    // ~19 other legs running the identical smoke. This leg is `no-exec` in CI,
    // so its G7 comes from the on-box Mavericks run, not from a leg job.
    // MAINTAINER RULING 2026-08-04: tier 1 requires all
    // six FLOOR_ROWS green (no partial credit); only G7 is covered here (no
    // A1/B1/B4/C1/D1 evidence for this run-target — the leg is no-exec off
    // the darwin-universal path, so the Mavericks box, not the ubuntu
    // cross-builder, is what ran). tier 0 is correct; the G7 evidence is real
    // and recorded, not discarded. floorCoverage('darwin-x64') derives this
    // from test/fidelity/RESULTS.md.
    fidelity: { tier: 0, date: '2026-07-11', bundle: '2.1.179', how: 'mavericks-vm',
                note: 'floor 1/6 green (G7); A1,B1,B4,C1,D1 not driven — see RESULTS.md' } },
  // darwin-x86 Tiger walk (spec 2026-07-11-darwin-x86-tiger-walk): the
  // i386 slice at floor 10.4 — second slice of the 4-way fat binary.
  // ENGINE-ONLY (no-exec): no GitHub runner can execute i386 (mac
  // runners are >=10.15, Rosetta 2 is x86_64-only), so the leg builds and
  // floor-gates the bare tjs and publishes nothing; the blobulate chain is
  // proven on the Mavericks box (10.9 runs i386 natively), and a
  // publishable i386 BUILDER waits on cross-blobulate prerequisite 3 (this
  // leg is its motivating consumer). Same engine knobs as darwin-x64
  // (Darwin TLV needs 10.7+; Tiger ALSO has no posix_spawn — the
  // spawn-model axis fixups ride build-tjs.cjs).
  // PROVEN floor (probe run 29168027051, 2026-07-11): honest 10.4u-SDK
  // build (the repack ships its own fat crt1.o — no Csu graft), engine
  // floor gate LC_VERSION_MIN_MACOSX 10.4 + i386 arch marker green on
  // macos-15-intel. Walk = 6 Rosetta-bench rounds (build-only), headline
  // fix = the spawn-model axis (UV__HAVE_POSIX_SPAWN + sync-spawn v3
  // fork/exec sibling — pre-10.5 has no posix_spawn at all). REAL-
  // HARDWARE PROOF 2026-07-11 on Mavericks 10.9.5 (runs i386 natively):
  // shim smoke ok, async spawn via libuv's fork/exec route ok, sync
  // spawn via the v3 fork/exec sibling ok — both new spawn paths ran
  // real children on real hardware. STRETCH PROVEN same day: an i386
  // BUILDER was blobulated ON the box (CLODE_TJS=<this engine> + the x64
  // builder + CLODE_MAIN_BUNDLE, 11.3MB, self-smoke green) — the first
  // cross-arch blobulate in the wild, cross-blobulate prereq 3's proof-of-need.
  // (True-Tiger execution awaits Tiger hardware or the qemu-ppc-era
  // oracle legs; 10.4..10.9 gap covered by the honest SDK.)
  // CROSS-BUILT on ubuntu via the osxcross image (i386-apple-darwin8, LEGACY
  // osxcross-1.1 + 10.4u SDK — see ci/osxcross-darwin/Dockerfile) — off the
  // macos-15-intel runner, proven on real Mavericks (10.9 runs i386). HARD (not
  // soft-fail): four arches or not release-ready — a missing i386 slice must
  // block the release, not ship a 3-arch fat. Deterministic cross-build, no flake.
  { leg: 'darwin-x86', os: 'ubuntu-latest', publish: false, pack: true,
    'cross-dockerfile': 'ci/osxcross-darwin', 'cross-file': 'scripts/darwin-x86.toolchain.cmake',
    'macos-min': '10.4', 'macos-arch': 'i386', floor: '10.4', 'no-exec': true,
    // Darwin 8 kqueue drops events under load (proven on ppc; ASSUMED here — no
    // Tiger/i386 box exists, and this leg is no-exec). Costs uv_fs_event (ENOSYS);
    // revisit per the BACKLOG item once an i386 target is reachable.
    'darwin-poll': true,
    wasm: 'off', mimalloc: 'off', ffi: 'off',
    // No-exec cross-build: engine-only proof (real Mavericks i386 spawn/shim
    // smoke, memory darwin-x86-tiger-walk), never driven as a standalone
    // run-target — the box that proved it ran x64/i386, not the ubuntu builder.
    fidelity: { tier: 0 } },
  // darwin-ppc Tiger walk (spec 2026-07-11-darwin-ppc-walk): the ppc/BE32
  // slice at floor 10.4 — third slice of the fat binary, first BE slice.
  // CROSS-BUILT on ubuntu inside the digest-pinned VariantXYZ image (gcc
  // 14.2 powerpc-apple-darwin8 + cctools-port ppc ld + baked 10.4u SDK) —
  // the first darwin leg that is neither a mac runner nor a guest VM. No
  // native SDK fetch (baked); no blobulate/publish (no-exec: nothing in GHA
  // execs ppc). ENGINE PROVEN on real Tiger PowerPC (run 29182716872):
  // boots the LE bundles via canonical-LE, regexps/spawn/numerics correct.
  // Walls cleared: __atomic_*_8 link (CLODE_TJS_ATOMIC_SHIM) + canonical-LE
  // v5 regexp-endian discriminator. Publishable ppc BUILDER awaits
  // cross-blobulate (this leg + darwin-x86 are its consumers).
  { leg: 'darwin-ppc', os: 'ubuntu-latest', publish: false, pack: true,
    'macos-min': '10.4', 'macos-arch': 'ppc', floor: '10.4',
    // renovate: datasource=docker depName=ghcr.io/variantxyz/gcc-powerpc-apple-darwin8
    'cross-image': 'ghcr.io/variantxyz/gcc-powerpc-apple-darwin8@sha256:a9013745ae4a696dc3a047675a85e7c43b9453cdb1e26d9a7ac9738587c1e198',
    // cross-file defaults to scripts/darwin-ppc.toolchain.cmake; the image
    // bakes its toolchain so cross-apt stays empty. atomic-shim: the 32-bit-BE
    // __atomic_*_8 link wall (formerly hardcoded in the exec=cross step, now a
    // per-leg field so the tier-2 Debian cross legs can turn it off).
    'atomic-shim': true,
    // Tiger's kqueue drops socket/pipe/SIGCHLD/async delivery under the blobulated
    // runtime's fd load (ktrace-confirmed, memory tiger-ppc-agentic-turn-deadlock):
    // build libuv's generic poll(2) backend instead of kqueue.c.
    'darwin-poll': true,
    // HARD (not soft-fail): four arches or not release-ready (see darwin-x86).
    // Cross-build via a digest-pinned image — deterministic, no flake to tolerate.
    'no-exec': true, wasm: 'off', mimalloc: 'off', ffi: 'off',
    // Driven on real Tiger PPC hardware (RESULTS.md: B1, C1, G7 pass); G6
    // (credentialed startup stall) is RECIPE-OPEN, not swept under the rug.
    // MAINTAINER RULING 2026-08-04: tier 1 requires all six FLOOR_ROWS green
    // (no partial credit); A1/B4/D1 have no rows here, so tier 0 is correct
    // even though this is real hardware evidence, not an unmeasured guess.
    // floorCoverage('darwin-ppc') derives this from test/fidelity/RESULTS.md.
    fidelity: { tier: 0, date: '2026-07-31', bundle: '2.1.218', how: 'tiger-ppc-vm',
                note: 'floor 3/6 green (B1,C1,G7); A1,B4,D1 not driven; RECIPE G6 credentialed startup stall also OPEN — see RESULTS.md' } },
  // windows-amd64 (native engine leg): compiles tjs.exe ON windows-latest with
  // MSVC cl.exe (CLODE_TJS_WIN_MSVC — the Activate-MSVC-dev-env step +
  // ilammy/msvc-dev-cmd), so build-leg's exec=host machinery does build +
  // blobulate + PONG in ONE windows job (like darwin) and PUBLISHES
  // clode-<ver>-windows-amd64 the normal exec=host way. The canonical Windows
  // leg — a hard gate (a broken publisher must fail red). Same
  // wasm/mimalloc/ffi-off config as the other floor legs. The finer shim +
  // sync-primitive signals run in ci.yml's windows-amd64-tests job against this
  // leg's tjs-windows-amd64 artifact. (Phase B: cl.exe proven on the transient
  // windows-amd64-msvc leg, then flipped in as the canonical compiler and that
  // leg deleted — mingw is retired.)
  { leg: 'windows-amd64', os: 'windows-latest', msvc: true, publish: true, ci: true,
    wasm: 'off', mimalloc: 'off', ffi: 'off',
    fidelity: { tier: 1, date: '2026-08-09', bundle: '2.1.218', how: 'cmbx-windows',
                note: 'floor 6/6 GREEN (A1,B1,B4,C1,D1,G7) — driven 2026-08-09 on REAL Windows (cmbx-windows) against a quaude cross-blobulated here from the cached PE32+ engine. A1/B1/B4/C1/G7 by scripts/floor-probe.mjs over ssh under real profile isolation (USERPROFILE, not just HOME) with the sandbox-sentinel and tmpdir guards armed; D1 by an ssh -tt pty session (/quit exited code 0 in 2398ms). Supersedes earlier same-day rows that ran against the operator profile' } },
  // windows-arm64 (the Windows finale): native MSVC ARM64 on the windows-11-arm
  // runner (msvc-arch:arm64 → the dev-env's cl targets ARM64), exec=host build +
  // blobulate + PONG like windows-amd64. PUBLISHES clode-<ver>-windows-arm64 — the asset
  // the release.yml tripwire requires (Phase 4 dropped the SEA arm64 leg). Proven
  // green first try (cl.exe de-risked the build), now a HARD publisher like
  // windows-amd64. Finer signals run in ci.yml's windows-arm64-tests job.
  { leg: 'windows-arm64', os: 'windows-11-arm', msvc: true, 'msvc-arch': 'arm64',
    publish: true, ci: true, wasm: 'off', mimalloc: 'off', ffi: 'off',
    fidelity: { tier: 0, date: '2026-08-02', how: 'ci',
                note: 'floor 1/6 green (G7 — the build-pipeline PONG smoke, run natively on the windows-11-arm runner); A1,B1,B4,C1,D1 not driven — see RESULTS.md' } },
  // ---- T1.5 extra musl arches. x86 execs natively on the x64 kernel (full
  // smoke); the rest are qemu-user with version-smoke like s390x. wasm off:
  // MAP_32BIT is x86_64/aarch64-only in musl headers — and 32-bit WAMR is
  // worthless to us anyway.
  { leg: 'linux-x86-musl', os: 'ubuntu-latest', 'guest-platform': 'alpine', 'guest-arch': 'x86',
    static: true, wasm: 'off', publish: true,  // 32-bit LE
    fidelity: { tier: 0, date: '2026-08-02', how: 'ci',
                note: 'floor 1/6 green (G7 — the build-pipeline PONG smoke, run natively by the x86_64 runner kernel (static musl)); A1,B1,B4,C1,D1 not driven — see RESULTS.md' } },
  { leg: 'linux-armv7-musl', os: 'ubuntu-latest', 'guest-platform': 'alpine', 'guest-arch': 'armv7',
    static: true, wasm: 'off', publish: true, smoke: 'version', timeout: 300, 'soft-fail': true,  // qemu-user (Cobalt runners lack aarch32 EL0)
    fidelity: { tier: 0,
                note: 'zero floor coverage: this leg smokes --version only (smoke: \'version\'), so the build-pipeline PONG turn NEVER runs on armv7 — see RESULTS.md "What earns a row"' } },
  { leg: 'linux-ppc64le-musl', os: 'ubuntu-latest', 'guest-platform': 'alpine', 'guest-arch': 'ppc64le',
    static: true, wasm: 'off', publish: true, smoke: 'version', timeout: 300, 'soft-fail': true,  // qemu-user
    fidelity: { tier: 0,
                note: 'zero floor coverage: this leg smokes --version only (smoke: \'version\'), so the build-pipeline PONG turn NEVER runs on ppc64le — see RESULTS.md "What earns a row"' } },
  { leg: 'linux-riscv64-musl', os: 'ubuntu-latest', 'guest-platform': 'alpine', 'guest-arch': 'riscv64',
    static: true, wasm: 'off', publish: true, smoke: 'version', timeout: 300, 'soft-fail': true,  // qemu-user
    fidelity: { tier: 0,
                note: 'zero floor coverage: this leg smokes --version only (smoke: \'version\'), so the build-pipeline PONG turn NEVER runs on riscv64 — see RESULTS.md "What earns a row"' } },
  { leg: 'linux-loongarch64-musl', os: 'ubuntu-latest', 'guest-platform': 'alpine', 'guest-arch': 'loongarch64',
    static: true, wasm: 'off', publish: true, smoke: 'version', timeout: 300, 'soft-fail': true,  // qemu-user (alpine >= 3.21)
    fidelity: { tier: 0,
                note: 'zero floor coverage: this leg smokes --version only (smoke: \'version\'), so the build-pipeline PONG turn NEVER runs on loongarch64 — see RESULTS.md "What earns a row"' } },
  // ---- T2 VM legs: blobulate + smoke run INSIDE the guest (exec=guest —
  // BSD/illumos binaries have no binfmt escape on a Linux host). Config:
  // wasm off (WAMR "linux"-platform mremap wall on every non-Linux POSIX),
  // mimalloc off (NetBSD compile regression; start uniform, re-enable
  // per-platform as legs prove), ffi off (spares a guest libffi dep; nothing
  // shipped imports tjs:ffi). Engine config (quickjs + wurl + libuv)
  // identical to the pinned oracle build.
  { leg: 'netbsd-amd64', os: 'ubuntu-latest', 'guest-platform': 'netbsd',
    // Floor at 10.1 to match every other NetBSD arch (user decision 2026-07-15:
    // "10.x for everything"). NetBSD 9.x goes unsupported once 11.0 leaves RC, so
    // there's no reason to keep the old 9.4 floor (9.4/10.0 both built cleanly —
    // probes 29160710037/29160710641 — but 9.x's audience is evaporating).
    // COMPAT carries a 10.1 build forward across 10.x. (Reach note: 10.0 users
    // would need a 10.0 floor; dropped as marginal vs. a tidy uniform 10.1.)
    'guest-version': '10.1',
    // renovate: datasource=custom.cpa-netbsd-x86-64 depName=netbsd-x86-64-guest versioning=loose
    'ci-guest-version': '11.1',
    'guest-packages': 'cmake gmake nodejs git-base bash', floor: '10.1',
    // MEASURED: GUEST_JOB_MINUTES (above) holds this leg's numbers and the derivation.
    // It carried the 90-minute default, and on 2026-08-26 netbsd-amd64 HUNG for 54+
    // minutes with every other job green — the second such hang that day, after
    // dragonfly. A ceiling an order of magnitude above the measured runtime does not
    // report a hang, it postpones the report, and everything `needs:`-ing the matrix
    // waits. All of these legs install guest packages from third-party repos, which
    // is the suspected common cause — see the package-pinning item in BACKLOG.
    timeout: guestTimeout('netbsd-amd64'),   // derived: see GUEST_JOB_MINUTES
    wasm: 'off', mimalloc: 'off', ffi: 'off', publish: true, ci: true,  // cpa, KVM
    // DEMOTED to tier 0 (2026-08-04 audit): the amd64 rung was explicitly
    // ABANDONED for local fidelity work on 2026-07-06 in favor of aarch64
    // (spike/quickjs/results/gate3-netbsd-aarch64.md: "This target replaced
    // the planned NetBSD/amd64 rung ... the abandoned amd64/TCG rung needed
    // ~25 minutes just to install and never got through pkg_add"). No hand
    // drive, no spike scorecard exists for netbsd-amd64.
    // What it DOES have (2026-08-04, "what earns a row" ruling): G7, from the
    // build-pipeline PONG smoke that blobulates and runs a quaude inside the NetBSD
    // 10.1/amd64 guest on every build. That earlier "no evidence beyond
    // ordinary green CI build+smoke" note was the inconsistency the ruling
    // fixed — the identical smoke was being counted for darwin-x64 and
    // discounted here. It is one row, not a tier: A1/B1/B4/C1/D1 remain undriven.
    fidelity: { tier: 0, date: '2026-08-02', how: 'ci',
                note: 'floor 1/6 green (G7 — the build-pipeline PONG smoke, run in-guest); '
                      + 'A1,B1,B4,C1,D1 not driven; the hand-driven amd64 rung was abandoned '
                      + '2026-07-06 in favor of arm64 — see RESULTS.md' } },
  { leg: 'freebsd-amd64', os: 'ubuntu-latest', 'guest-platform': 'freebsd',
    // PROVEN floor (probe run 29157832721, honest in-guest build): 14.0 is
    // the oldest whose pkg repos still exist — 12.x/13.x died with their
    // branches at EOL (probes failed before any build). FreeBSD symbol
    // versioning gives 14.0-built binaries forward-compat across 14.x/15.x.
    'guest-version': '14.0',
    // renovate: datasource=custom.cpa-freebsd-x86-64 depName=freebsd-x86-64-guest versioning=loose
    'ci-guest-version': '15.1',
    'guest-packages': 'cmake-core gmake node git bash', floor: '14.0',
    // cmake-core, not cmake: FreeBSD's 15.x quarterly dropped the `cmake` metapackage (CI 45354661143,
    // "No packages available to install matching 'cmake'"); cmake-core is the binary, in 14.x and 15.x both.
    // MEASURED: GUEST_JOB_MINUTES (above) holds this leg's numbers and the derivation.
    // It carried the 90-minute default, and on 2026-08-26 netbsd-amd64 HUNG for 54+
    // minutes with every other job green — the second such hang that day, after
    // dragonfly. A ceiling an order of magnitude above the measured runtime does not
    // report a hang, it postpones the report, and everything `needs:`-ing the matrix
    // waits. All of these legs install guest packages from third-party repos, which
    // is the suspected common cause — see the package-pinning item in BACKLOG.
    timeout: guestTimeout('freebsd-amd64'),   // derived: see GUEST_JOB_MINUTES
    wasm: 'off', mimalloc: 'off', ffi: 'off', publish: true, ci: true,  // cpa, KVM
    fidelity: { tier: 0, date: '2026-08-02', how: 'ci',
                note: 'floor 1/6 green (G7 — the build-pipeline PONG smoke, run in-guest); A1,B1,B4,C1,D1 not driven — see RESULTS.md' } },
  // OpenBSD is EXEMPT from publish-oldest: ld.so refuses on libc.so major
  // mismatch and majors bump nearly every release, in BOTH directions
  // (probe evidence: the 7.9-built tjs died on 7.6 with "can't load library
  // libc.so") — so an old-built artifact serves only that one old release
  // and breaks everyone current. Publish the newest instead; 7.6 is proven
  // to BUILD (probe run 29157832086, honest build) but a 7.6 artifact would
  // be useless to 7.9 users.
  { leg: 'openbsd-amd64', os: 'ubuntu-latest', 'guest-platform': 'openbsd', 'guest-version': '7.9',
    'guest-packages': 'cmake gmake node git bash', floor: '7.9',
    // MEASURED: GUEST_JOB_MINUTES (above) holds this leg's numbers and the derivation.
    // It carried the 90-minute default, and on 2026-08-26 netbsd-amd64 HUNG for 54+
    // minutes with every other job green — the second such hang that day, after
    // dragonfly. A ceiling an order of magnitude above the measured runtime does not
    // report a hang, it postpones the report, and everything `needs:`-ing the matrix
    // waits. All of these legs install guest packages from third-party repos, which
    // is the suspected common cause — see the package-pinning item in BACKLOG.
    timeout: guestTimeout('openbsd-amd64'),   // derived: see GUEST_JOB_MINUTES
    wasm: 'off', mimalloc: 'off', ffi: 'off', publish: true, ci: true,  // cpa, KVM
    fidelity: { tier: 0, date: '2026-08-02', how: 'ci',
                note: 'floor 1/6 green (G7 — the build-pipeline PONG smoke, run in-guest); A1,B1,B4,C1,D1 not driven — see RESULTS.md' } },
  { leg: 'dragonflybsd-amd64', os: 'ubuntu-latest', 'guest-platform': 'dragonflybsd', 'guest-version': '6.4.2',
    'guest-packages': 'cmake gmake node git bash', floor: '6.4.2',
    wasm: 'off', mimalloc: 'off', ffi: 'off', publish: true, ci: true,  // cpa, KVM
    // MEASURED: GUEST_JOB_MINUTES (above) holds this leg's numbers and the derivation. A real
    // failure lands in ~1.4 minutes (Aug measurement), so the ceiling only ever times hangs.
    //
    // It had no timeout and inherited the 90-minute default, which on 2026-08-25 meant a
    // hung `pkg` fetch held the whole release-gate run for 68+ minutes with every other
    // leg green — and because the oracle and Windows jobs are `needs: tjs`, they had not
    // even been created. A 90-minute ceiling on a 6-minute job does not report a hang, it
    // postpones the report by 84 minutes. See BACKLOG: this leg hangs talking to the
    // Avalon package repo, and the durable fix is pinning what we install.
    timeout: guestTimeout('dragonflybsd-amd64'),   // derived: see GUEST_JOB_MINUTES
    fidelity: { tier: 0, date: '2026-08-02', how: 'ci',
                note: 'floor 1/6 green (G7 — the build-pipeline PONG smoke, run in-guest); A1,B1,B4,C1,D1 not driven — see RESULTS.md' } },
  { leg: 'omnios-amd64', os: 'ubuntu-latest', 'guest-platform': 'omnios',
    'guest-version': 'r151056',        // PROVEN floor (probe run 29154489454, 2026-07-11) — oldest in cpa catalog
    // renovate: datasource=custom.cpa-omnios-x86-64 depName=omnios-x86-64-guest versioning=loose
    'ci-guest-version': 'r151058',
    // libuv first, so that cmake finds one it accepts and leaves it: GUEST_HOLDS
    'guest-packages': 'developer/gcc14 developer/build/gnu-make ooce/library/libuv@1.51.0 ooce/developer/cmake ooce/runtime/node-22 developer/versioning/git shell/bash',
    // MEASURED: GUEST_JOB_MINUTES (above) holds this leg's numbers and the derivation.
    // It carried the 90-minute default, and on 2026-08-26 netbsd-amd64 HUNG for 54+
    // minutes with every other job green — the second such hang that day, after
    // dragonfly. A ceiling an order of magnitude above the measured runtime does not
    // report a hang, it postpones the report, and everything `needs:`-ing the matrix
    // waits. All of these legs install guest packages from third-party repos, which
    // is the suspected common cause — see the package-pinning item in BACKLOG.
    timeout: guestTimeout('omnios-amd64'),   // derived: see GUEST_JOB_MINUTES
    floor: 'r151056',
    wasm: 'off', mimalloc: 'off', ffi: 'off', publish: true, ci: true,  // cpa, KVM (illumos rung)
    fidelity: { tier: 0, date: '2026-08-02', how: 'ci',
                note: 'floor 1/6 green (G7 — the build-pipeline PONG smoke, run in-guest); A1,B1,B4,C1,D1 not driven — see RESULTS.md' } },
  { leg: 'solaris-amd64', os: 'ubuntu-latest', 'guest-platform': 'solaris',
    'guest-version': '11.4-gcc',       // CBE image with gcc/g++ preinstalled
    // renovate: datasource=custom.vmactions-solaris depName=solaris-guest versioning=loose
    'ci-guest-version': '11.4-gcc-14', // same OS, newer image+toolchain (variants: renovate.json allowedVersions pins /gcc/)
    'guest-packages': 'developer/build/cmake developer/build/gnu-make developer/versioning/git runtime/nodejs shell/bash',
    floor: '11.4',
    wasm: 'off', mimalloc: 'off', ffi: 'off', publish: true, ci: true,
    timeout: 120,                 // vmactions boot is slower than cpa
    fidelity: { tier: 0, date: '2026-08-02', how: 'ci',
                note: 'floor 1/6 green (G7 — the build-pipeline PONG smoke, run in-guest); A1,B1,B4,C1,D1 not driven — see RESULTS.md' } },
  // ---- Sweep 2 (2026-07-10): the remaining easy adds on proven machinery.
  // BSD arm64 = cpa's other architecture (TCG on GitHub runners — no
  // /dev/kvm — hence the long timeouts); MidnightBSD + Haiku = cpa's
  // remaining x86-64 catalog; OpenIndiana = the third illumos flavor via
  // vmactions (the __sun fixups transfer). All soft-fail until they earn
  // hard status.
  { leg: 'netbsd-arm64', os: 'ubuntu-latest', 'guest-platform': 'netbsd', 'guest-arch': 'arm64',
    'guest-version': '10.1', 'guest-packages': 'cmake gmake nodejs git-base bash', floor: '10.1',
    wasm: 'off', mimalloc: 'off', ffi: 'off', publish: true, timeout: 300, 'soft-fail': true,  // cpa, TCG
    // CORRECTED 2026-08-04 audit: date/bundle were wrong (2.1.218 did not exist
    // on 2026-07-25 as originally claimed — first appears 2026-07-23, 4db0a21).
    // Real dated evidence is the phase-3 NetBSD/evbarm-aarch64 qemu+HVF spike,
    // 2026-07-09, bundle 2.1.204 exactly (commit b625bdb/1b6881c;
    // spike/quickjs/results/phase3-netbsd-aarch64-scorecard.md): mock PONG -p
    // round-trip PASS + agentic Bash tool round-trip PASS (tool_result stdout
    // inline, is_error false, after a real portability wall — Bash tool shell
    // discovery needs bash/zsh by name, fixed with pkgsrc bash). 'how' points at
    // its own PLATFORMS.md rig (netbsd-aarch64-spike-vm, added 2026-08-04) rather
    // than borrowing the persistent SSH-VM rig's id — this run predates that
    // runbook and used a different, ephemeral qemu+HVF guest.
    // RESOLVED 2026-08-21: 6/6, honestly this time. The 2026-08-09 confusion was
    // an engine problem, not a platform one — rows briefly showed 6/6 against a
    // binary whose engine predated 906af8b (no uid/gid from FSS.stat) and passed
    // only because /tmp/claude-1000 did not exist yet; once our own runs created
    // it, a freshly built quaude scored 0/5 at the tmpdir-ownership guard. The
    // engine was then rebuilt ON the guest from current sources (--source-only
    // here, --build-only there: the guest has cmake/gmake/node but no outbound
    // DNS, so it cannot clone) and every row re-driven with the tmpdir guard
    // armed. floorCoverage('netbsd-arm64') derives the 6/6 from
    // test/fidelity/RESULTS.md; the superseded MAINTAINER-RULING-2026-08-04
    // paragraph that used to sit here (and the "floor 2/6 green (B1,G7)" note
    // below it) had been spliced together mid-sentence and contradicted both the
    // tier-1 claim on this line and the ledger. Corrected 2026-08-24; the new
    // note is now GATED against the ledger by test/fidelity/fidelity-notes.test.cjs.
    // RE-DRIVEN 2026-09-22 on the live NetBSD 11.0_RC2 guest, engine rebuilt there
    // again (the 2026-08-21 engine is now REFUSED by `clode build` — it predates the
    // constants ABI). Same 6/6 at the PINNED bundle. The candidate bundle 2.1.278
    // clears the five headless rows here and FAILS D1; that is a finding about
    // upstream's new TUI, recorded in RESULTS.md, and it is why the pin has not moved.
    // RE-DRIVEN 2026-09-27 at the new pin with the CORRECTED floor-probe (b4ff3f2): the
    // 2026-09-22 B1/B4 were judged by a check that could not fail on missing output.
    fidelity: { tier: 1, date: '2026-09-27', bundle: '2.1.283', how: 'netbsd-aarch64-spike-vm',
                note: 'floor 6/6 GREEN (A1,B1,B4,C1,D1,G7) — re-driven 2026-09-27 at the pinned '
                      + 'bundle 2.1.283 with the corrected floor-probe (b4ff3f2: every Bash and '
                      + 'grep step judged on its tool_result), under zsh and bash, from a quaude '
                      + 'carrying the NetBSD-spike fixes (b4ff3f2, 7a9dc77, 6e34eae), onto the engine compiled on the guest by the '
                      + '2026-09-26 spike. F4 PASSED here on 2026-09-22 (real keystrokes over a pty '
                      + 'advance the trust prompt), so the iTerm2-scoped F4 is not this leg '
                      + 'tier-2 blocker; F3 is unrunnable as written — see RESULTS.md' } },
  { leg: 'freebsd-arm64', os: 'ubuntu-latest', 'guest-platform': 'freebsd', 'guest-arch': 'arm64',
    'guest-version': '14.4', 'guest-packages': 'cmake-core gmake node git bash', floor: '14.4',
    wasm: 'off', mimalloc: 'off', ffi: 'off', publish: true, timeout: 300, 'soft-fail': true,  // cpa, TCG
    fidelity: { tier: 0, date: '2026-08-02', how: 'ci',
                note: 'floor 1/6 green (G7 — the build-pipeline PONG smoke, run in-guest under TCG); A1,B1,B4,C1,D1 not driven — see RESULTS.md' } },
  { leg: 'openbsd-arm64', os: 'ubuntu-latest', 'guest-platform': 'openbsd', 'guest-arch': 'arm64',
    'guest-version': '7.9', 'guest-packages': 'cmake gmake node git bash', floor: '7.9',
    wasm: 'off', mimalloc: 'off', ffi: 'off', publish: true, timeout: 300, 'soft-fail': true,  // cpa, TCG
    fidelity: { tier: 0, date: '2026-08-02', how: 'ci',
                note: 'floor 1/6 green (G7 — the build-pipeline PONG smoke, run in-guest under TCG); A1,B1,B4,C1,D1 not driven — see RESULTS.md' } },
  { leg: 'midnightbsd-amd64', os: 'ubuntu-latest', 'guest-platform': 'midnightbsd', 'guest-version': '4.0.4',
    // no git: the 4.0.4 mport tree's git dep chain is broken (p5-Digest-HMAC
    // wants perl >= 5.40.3, image ships 5.38.5 — dispatch #14); every cmake
    // git usage is if(GIT_EXECUTABLE)-guarded, so the build does not need it.
    'guest-packages': 'cmake gmake node bash', floor: '4.0.4',
    // MEASURED: GUEST_JOB_MINUTES (above) holds this leg's numbers and the derivation.
    // It carried the 90-minute default, and on 2026-08-26 netbsd-amd64 HUNG for 54+
    // minutes with every other job green — the second such hang that day, after
    // dragonfly. A ceiling an order of magnitude above the measured runtime does not
    // report a hang, it postpones the report, and everything `needs:`-ing the matrix
    // waits. All of these legs install guest packages from third-party repos, which
    // is the suspected common cause — see the package-pinning item in BACKLOG.
    timeout: guestTimeout('midnightbsd-amd64'),   // derived: see GUEST_JOB_MINUTES
    wasm: 'off', mimalloc: 'off', ffi: 'off', publish: true, 'soft-fail': true, ci: true,  // cpa, KVM (mport packages)
    fidelity: { tier: 0, date: '2026-08-02', how: 'ci',
                note: 'floor 1/6 green (G7 — the build-pipeline PONG smoke, run in-guest); A1,B1,B4,C1,D1 not driven — see RESULTS.md' } },
  { leg: 'haiku-x64', os: 'ubuntu-latest', 'guest-platform': 'haiku', 'guest-version': 'r1beta6',
    // HaikuPorts ships exactly ONE node: nodejs20 (user-verified, 2026-07-10)
    // — named explicitly; v20 clears the build floor (lowered to 20 for
    // OpenIndiana the same day). cmd:X provides-syntax for the rest
    // ("nodejs" alone: Name not found, #14).
    // cmd:zstd, NOT `zstd` — and the difference is the whole leg. Claude Code 2.1.251+
    // embeds its text assets as zstd frames, so libexec/bun-graph.cjs must spawn a zstd to
    // carve at all; on cf45a8c this leg was the ONE of 20 that failed, at exactly that line
    // ("could not run zstd"), while 19 hosts that already ship the tool passed. Haiku's
    // `zstd` package is the LIBRARY only — its recipe (haikuports app-arch/zstd) puts the
    // executables in the `zstd_bin` SUBPACKAGE, whose PROVIDES_bin lists cmd:zstd,
    // cmd:unzstd, cmd:zstdcat. Asking for `zstd` would install libzstd, resolve green, and
    // leave the carve exactly as broken. The provides-syntax this list already uses for
    // cmake/gcc/git/make is the portable way to name a COMMAND, and it is what the
    // host-provision candidate list looks for on PATH.
    'guest-packages': 'cmd:cmake cmd:gcc nodejs20 cmd:git cmd:make cmd:zstd', floor: 'r1beta6',
    // publish:false TEMPORARILY (2026-08-24) — demoted, NOT softened. Haiku moved
    // ports to the current release when beta6 shipped, and cross-platform-actions
    // still ships only a beta5 image (haiku-builder#3 tracks the beta6 image;
    // #2 is another user hitting our exact failure), so the guest cannot install
    // packages at all. `soft-fail` alone would NOT have helped: both tiers strip it
    // from publishers (:860, :889), so this leg was a HARD gate blocking releases —
    // and a release is what fixes the ★★ cross-blobulate DOA. Dropping publish is the
    // doctrine-sanctioned demotion ("demote a chronically-flaky publisher
    // explicitly (drop publish), never silently"); the leg still builds for signal.
    // RESTORE THIS once a beta6 guest image exists or master ports install — see
    // the haiku-x64 BACKLOG entry, which records exactly where the last attempt got
    // to (pkgman add-repo is INTERACTIVE and defaults to no).
    wasm: 'off', mimalloc: 'off', ffi: 'off', publish: true, ci: true,  // vmactions, r1beta6
    // RESTORED 2026-08-27. The 2026-08-24 demotion was never about this leg being
    // flaky — it was that HaikuPorts deleted the r1beta5 ports tree while
    // cross-platform-actions shipped only a beta5 image, so there was no
    // image-plus-repo combination that could work. vmactions/haiku-vm v1.1.5
    // (2026-08-27) added r1beta6 and dropped r1beta5, which removes the blocker
    // entirely. Haiku has shipped in every release for a while; it should ship in
    // this one unless something forces otherwise, and nothing does now.
    //
    // soft-fail DROPPED with the restoration, deliberately: both tiers strip it from
    // publishers anyway, and carrying it on a publishing leg is the silent-softening
    // this repo's doctrine forbids. If Haiku turns out to be genuinely flaky on the
    // new backend, the answer is another explicit demotion, not a softened gate.
    // ci:false (2026-08-25, user). While the blocker stands this leg can only
    // re-derive an answer already written down, at the cost of a runner slot per
    // push and a red job that reads as alarming. The QUESTION WE ACTUALLY WANT
    // ANSWERED is different -- has a beta6 guest image appeared? -- and
    // scripts/haiku-image-watch.mjs asks exactly that, daily, in about a second
    // (wired into upstream-drift.yml). Restore ci:true together with publish:true
    // when that watcher goes red.
    // PLATFORMS.md documents a Haiku RIG (how to reach the box, which rows to
    // run) -- a runbook, not a result. Nobody has ever hand-driven the recipe
    // on Haiku; the other Haiku evidence on record is a >64KB uv_write deadlock
    // isolated by bare-engine probes (memory: haiku-tjs-write-deadlock) --
    // engine debugging, not a floor drive.
    //
    // BROKEN UPSTREAM, NOT BY US (2026-08-24). This leg has failed 14+ straight
    // `ci` runs, identically, at guest package install — before any build, blobulate
    // or smoke:
    //     Refreshing repository "HaikuPorts" failed
    //     *** Failed to download package c_ares: Resource not found
    // Root cause, verified by direct HTTP probe: Haiku DELETED the r1beta5
    // HaikuPorts repository. https://eu.hpkg.haiku-os.org/haikuports/ now lists
    // exactly ["master"]; the r1beta5 `repo` index serves a 2-byte `[]` (the CI
    // log's "100% repochecksum-1 [2 bytes]" is precisely that), while r1beta6/
    // master serves ~540KB. The c_ares .hpkg 404s at the r1beta5 URL. The BASE
    // `haiku` r1beta5 repo is still healthy, which is why only "HaikuPorts"
    // fails. Upstream says this was deliberate: they cannot staff two releases'
    // ports repos at once (discuss.haiku-os.org/t/19674).
    // `nodejs20` is what pulls c_ares (its recipe REQUIRES lib:libcares).
    //
    // Why the obvious fixes do not apply — each checked, none speculative:
    //   - bump guest-version: there is NO newer image. cross-platform-actions
    //     offers exactly one Haiku (r1beta5) at our pinned v1.3.0 AND at its
    //     HEAD, and Haiku has not released beta6 (haiku-builder#3 tracks it).
    //   - name c_ares in guest-packages: the .hpkg itself 404s; naming it
    //     changes nothing about where pkgman fetches from.
    //   - pin/cache a package snapshot: Haiku publishes no dated or archived
    //     repo snapshots (only `current`), so there is nothing to pin and the
    //     beta5 packages are not retrievable from anywhere to self-host.
    //   - a retry: 14 identical failures is not a transient. It would only turn
    //     a fast red into a slow one.
    // Nothing in THIS repo can make this leg green. It is a wait on
    // haiku-builder#3, or an explicit decision to stop shipping Haiku.
    //
    // NOTE THE GATE: `soft-fail: true` above is INERT — both tiers delete it
    // from publishers ("if we publish it, CI gates it"), so this leg is a HARD
    // gate that reddens main and blocks a release. Demoting it is the
    // doctrine-sanctioned move (see legsFor: "demote a chronically-flaky
    // publisher by dropping `publish`, never by quietly softening its gate"),
    // and we genuinely cannot produce the artifact at all. That edit is left to
    // the maintainer ON PURPOSE: dropping `publish` removes haiku-x64 from
    // publishedRunTargets(), which requires matching edits to the golden lists
    // in test/tjs-legs.test.cjs and test/asset-name-parity.test.cjs.
    //
    // The fidelity row below WAS 'floor 1/6 green (G7 ... on every build)'. That
    // sentence had been false for ~3 weeks: G7 cannot be running in-guest on a
    // leg that dies at package install. RESULTS.md now carries the dated
    // withdrawal row, so floorCoverage() derives 0/6 here on its own.
    fidelity: { tier: 0, date: '2026-08-24', how: 'ci',
                note: 'zero floor coverage: the build-pipeline PONG smoke has not run since '
                      + '~2026-08-02 — the leg dies at guest package install (HaikuPorts r1beta5 '
                      + 'deleted upstream), so the G7 it used to earn is WITHDRAWN rather than '
                      + 'merely stale. The other five floor rows have never been driven on Haiku '
                      + 'at all — see RESULTS.md' } },
  { leg: 'openindiana-amd64', os: 'ubuntu-latest', 'guest-platform': 'openindiana',
    // PROVEN floor (probe run 29154489921, 2026-07-11) — oldest vmactions
    // conf; build-essential image. Release-only leg (illumos distro twin):
    // no ci newest-end, so no split and no Renovate pin — the weekly watcher
    // guards this floor's existence.
    'guest-version': '202510-build',
    'guest-packages': 'developer/build/cmake developer/build/gnu-make developer/versioning/git shell/bash runtime/nodejs',
    floor: '202510',
    wasm: 'off', mimalloc: 'off', ffi: 'off', publish: true, ci: true, timeout: 120,  // vmactions (3rd illumos flavor)
    // ci:true ADDED 2026-08-27, and soft-fail DROPPED with it. This leg PUBLISHES, so
    // under this repo's own rule — if we ship it, CI gates it — it must be exercised on
    // push. It was not: release-only meant nothing touched it between tags, so an image
    // or package-repo drift would surface DURING a release. On 2026-08-27 three
    // third-party package repos misbehaved in one day, which is exactly how that goes
    // wrong. test/tjs-legs.test.cjs had already written the finding down and exempted
    // openindiana BY NAME; the rule is now a property with no exemptions.
    //
    // soft-fail was inert (both tiers strip it from publishers) but would have become
    // real the moment `publish` came off — the same latent softening removed from haiku.
    fidelity: { tier: 0, date: '2026-08-02', how: 'ci',
                note: 'floor 1/6 green (G7 — the build-pipeline PONG smoke, run in-guest); A1,B1,B4,C1,D1 not driven — see RESULTS.md' } },
  // netbsd-sparc (the first truly-weird platform; cross-blobulate A+B1+C): the sparc
  // tjs ENGINE is built once via the source-hash tjs-cache (TCG bake on miss);
  // per-run cross-blobulates the bootstrap builder on the x64 runner (Layer A,
  // CLODE_TARGET_TEMPLATE=sparc engine), then boots the pristine sparc image and
  // runs clode-on-sparc to BLOBULATE a quaude + PONG (Layer C). Publishes
  // clode-<ver>-netbsd10.1-sparc. soft-fail (TCG flake non-blocking); the release
  // required-assets tripwire gates on the sparc asset. First user of the own-qemu
  // guest backend.
  { leg: 'netbsd-sparc', os: 'ubuntu-latest', 'guest-platform': 'qemu-netbsd-sparc', 'guest-arch': 'sparc',
    floor: '10.1', 'guest-version': '10.1', publish: true, ci: true, 'soft-fail': true, timeout: 3600,
    wasm: 'off', mimalloc: 'off', ffi: 'off',
    // CORRECTED 2026-08-04 audit: bundle was wrong (2.1.218 did not exist on
    // 2026-07-09 as originally claimed — first appears 2026-07-23, 4db0a21;
    // also the original note claimed "canonical-LE bytecode proof", but
    // canonical-LE didn't land until 2026-07-11/12, AFTER this run — this
    // evidence predates it and used a different bytecode-checksum workaround
    // (host-esbuild + in-guest native tjsc regen). Real dated evidence: commit
    // 75bbf1c "S2/S4/S5 ALL GREEN" — bundle 2.1.204 exactly, mock PONG -p
    // round-trip (real POST /v1/messages + literal PONG on the sun4m guest
    // console, 66s e2e under TCG). See test/fidelity/RESULTS.md row G7.
    // MAINTAINER RULING 2026-08-04: tier 1 requires all six FLOOR_ROWS green
    // (no partial credit); A1/B1/B4/C1/D1 have no rows here, so tier 0 is
    // correct. floorCoverage('netbsd-sparc') derives this from RESULTS.md.
    fidelity: { tier: 0, date: '2026-07-09', bundle: '2.1.204', how: 'sparc-vm',
                note: 'floor 1/6 green (G7); A1,B1,B4,C1,D1 not driven; predates canonical-LE — see RESULTS.md' } },
  // ---- cross-toolchain tier-2 (2026-07-14): cross-compiled on the x64 runner
  // inside a stock Debian image (cross-apt names the gcc-<triple>), then the
  // shared cross-blobulate (tier2:true) emits a clode BUILDER against the foreign
  // engine — no runner can exec the target, so no-exec:true and the tier2 block
  // owns the upload. atomic-shim off: s390x/riscv64 have native 64-bit atomics.
  // Engine knobs match the VM legs (wasm/mimalloc/ffi off). soft-fail until they
  // earn hard status (house rule). Not in the ci tier — release-only, like the
  // arch twins. cross-image is a rolling Debian tag (Renovate-tracked).
  //
  // linux-riscv64 (64-bit LE): the easy LE cross proof — no canonical-LE
  // special-casing needed. verify=qemu-user (level-2 self-load required,
  // level-2.5 full blobulate attempted+logged).
  { leg: 'linux-riscv64', os: 'ubuntu-latest', 'guest-arch': 'riscv64',
    // renovate: datasource=docker depName=debian
    'cross-image': 'debian:trixie',
    'cross-file': 'scripts/linux-riscv64.toolchain.cmake',
    'cross-apt': 'cmake make gcc-riscv64-linux-gnu g++-riscv64-linux-gnu',
    'atomic-shim': false, tier2: true, verify: 'qemu-user', 'no-exec': true,
    // publish:false — glibc-dynamic with no ABI floor (Decision 3: glibc Linux
    // artifacts are smoke-only; the PUBLISHED riscv64/s390x Linux artifacts are
    // the musl-static twins). This leg stays as canonical-LE + qemu-user proof.
    publish: false, 'soft-fail': true, timeout: 1800,
    wasm: 'off', mimalloc: 'off', ffi: 'off' },
  // linux-s390x (64-bit BIG-endian): the canonical-LE-on-64-bit-BE witness.
  // Its qemu-user level-2 self-load proves the canonical-LE reader deserializes
  // the shipped LE core bytecode on a 64-bit BE arch (sparc proved 32-bit BE) —
  // the runtime half of the canonical-LE story. Same Debian-cross tier-2 shape
  // as riscv64; atomic-shim off (s390x has native 64-bit atomics).
  { leg: 'linux-s390x', os: 'ubuntu-latest', 'guest-arch': 's390x',
    // renovate: datasource=docker depName=debian
    'cross-image': 'debian:trixie',
    'cross-file': 'scripts/linux-s390x.toolchain.cmake',
    'cross-apt': 'cmake make gcc-s390x-linux-gnu g++-s390x-linux-gnu',
    'atomic-shim': false, tier2: true, verify: 'qemu-user', 'no-exec': true,
    // publish:false — glibc-dynamic with no ABI floor (Decision 3: glibc Linux
    // artifacts are smoke-only; the PUBLISHED riscv64/s390x Linux artifacts are
    // the musl-static twins). This leg stays as canonical-LE + qemu-user proof.
    publish: false, 'soft-fail': true, timeout: 1800,
    wasm: 'off', mimalloc: 'off', ffi: 'off' },
  // netbsd-m68k (TIER-2, built-not-run): 32-bit BIG-endian NetBSD userland,
  // cross-built via a NetBSD `build.sh -m <port> tools`+`distribution`
  // toolchain (the showcase — any NetBSD arch is one command; no per-arch
  // cross-gcc packaging). No cross-image; netbsd-src routes build-leg through
  // ./.github/actions/netbsd-crossbuild. m68k has no MACHINE of its own, so a
  // port carries the shared m68k--netbsdelf toolchain (atari — classic, stable,
  // in every branch; the userland ELF is arch-based, runs on any m68k NetBSD).
  // verify=none: NetBSD has no qemu-user, so it is built-not-run (the file is an
  // m68k NetBSD ELF; qemu-system-m68k virt full-smoke is the level-3 upgrade,
  // out of scope). atomic-shim on (m68k lacks 8-byte libatomic, like sparc/ppc).
  { leg: 'netbsd-m68k', os: 'ubuntu-latest', 'guest-arch': 'm68k',
    'netbsd-src': NETBSD_SRC, 'netbsd-machine': 'atari',
    'cross-file': 'scripts/netbsd.toolchain.cmake',
    'atomic-shim': true, tier2: true, verify: 'none', 'no-exec': true,
    floor: '10.1', 'guest-version': '10.1',
    publish: true, ci: true, 'soft-fail': true, timeout: 3600,
    wasm: 'off', mimalloc: 'off', ffi: 'off',
    fidelity: { tier: 0 } },
  // ---- NetBSD arch fleet (v0.1.4). The build.sh cross path proven generic:
  // scripts/netbsd.toolchain.cmake DISCOVERS the cross triple from the build.sh
  // tooldir, so a fleet arch is just {netbsd-machine (a port), guest-arch,
  // atomic-shim}. All tier-2 built-not-run (verify=none, no qemu-user for
  // NetBSD); the arch gate (file(1)) is the proof. atomic-shim only on 32-bit
  // arches lacking 8-byte libatomic.
  //
  // netbsd-sparc64 (64-bit BE): distinct from the 32-bit netbsd-sparc (own-qemu).
  // Proven locally 2026-07-14 (docker-loop netbsd-fleet.sh): sparc64--netbsd
  // toolchain, ELF 64-bit MSB SPARC V9 NetBSD, no shim (64-bit inlines atomics).
  { leg: 'netbsd-sparc64', os: 'ubuntu-latest', 'guest-arch': 'sparc64',
    'netbsd-src': NETBSD_SRC, 'netbsd-machine': 'sparc64',
    'cross-file': 'scripts/netbsd.toolchain.cmake',
    'atomic-shim': false, tier2: true, verify: 'none', 'no-exec': true,
    floor: '10.1', 'guest-version': '10.1',
    // publish:false + soft-fail: fleet legs ONBOARD as proving legs (built +
    // arch-gated in CI, non-blocking) and flip to publish:true only once CI-green
    // — a new build.sh arch must not gate a release before it is proven.
    publish: true, ci: true, 'soft-fail': true, timeout: 3600,
    wasm: 'off', mimalloc: 'off', ffi: 'off',
    fidelity: { tier: 0 } },
  // ---- Fleet batch 2 (2026-07-15): the next 5 build.sh cross arches, all
  // ONBOARDING (publish:false + soft-fail — built + arch-gated in CI, non-blocking,
  // no-exec since NetBSD has no qemu-user). Each is just {netbsd-machine (a port),
  // guest-arch (drives the file(1) arch gate), atomic-shim}. atomic-shim on the
  // 32-bit arches lacking 8-byte libatomic (all but alpha). Proven-locally status
  // varies (alpha proven; hppa/macppc/pmax/sgimips grinding) — CI is the wall-walk.
  // netbsd-alpha (64-bit LE): 64-bit ll/sc inlines 8-byte atomics, no shim.
  { leg: 'netbsd-alpha', os: 'ubuntu-latest', 'guest-arch': 'alpha',
    'netbsd-src': NETBSD_SRC, 'netbsd-machine': 'alpha',
    'cross-file': 'scripts/netbsd.toolchain.cmake',
    'atomic-shim': false, tier2: true, verify: 'none', 'no-exec': true,
    floor: '10.1', 'guest-version': '10.1',
    publish: true, ci: true, 'soft-fail': true, timeout: 3600,
    wasm: 'off', mimalloc: 'off', ffi: 'off',
    fidelity: { tier: 0 } },
  // netbsd-hppa (32-bit BE PA-RISC): weak atomics (ldcw only) — shim on.
  { leg: 'netbsd-hppa', os: 'ubuntu-latest', 'guest-arch': 'hppa',
    'netbsd-src': NETBSD_SRC, 'netbsd-machine': 'hppa',
    'cross-file': 'scripts/netbsd.toolchain.cmake',
    'atomic-shim': true, tier2: true, verify: 'none', 'no-exec': true,
    floor: '10.1', 'guest-version': '10.1',
    publish: true, ci: true, 'soft-fail': true, timeout: 3600,
    wasm: 'off', mimalloc: 'off', ffi: 'off',
    fidelity: { tier: 0 } },
  // netbsd-macppc (32-bit BE PowerPC): 32-bit lwarx/stwcx — 8-byte needs shim.
  { leg: 'netbsd-macppc', os: 'ubuntu-latest', 'guest-arch': 'powerpc',
    'netbsd-src': NETBSD_SRC, 'netbsd-machine': 'macppc',
    'cross-file': 'scripts/netbsd.toolchain.cmake',
    'atomic-shim': true, tier2: true, verify: 'none', 'no-exec': true,
    floor: '10.1', 'guest-version': '10.1',
    publish: true, ci: true, 'soft-fail': true, timeout: 3600,
    wasm: 'off', mimalloc: 'off', ffi: 'off',
    fidelity: { tier: 0 } },
  // netbsd-pmax (32-bit LE MIPS, DECstation): MIPS32 ll/sc is 32-bit — shim on.
  { leg: 'netbsd-pmax', os: 'ubuntu-latest', 'guest-arch': 'mipsel',
    'netbsd-src': NETBSD_SRC, 'netbsd-machine': 'pmax',
    'cross-file': 'scripts/netbsd.toolchain.cmake',
    'atomic-shim': true, tier2: true, verify: 'none', 'no-exec': true,
    floor: '10.1', 'guest-version': '10.1',
    publish: true, ci: true, 'soft-fail': true, timeout: 3600,
    wasm: 'off', mimalloc: 'off', ffi: 'off',
    fidelity: { tier: 0 } },
  // netbsd-sgimips (32-bit BE MIPS, SGI): the mipseb twin of pmax — shim on.
  { leg: 'netbsd-sgimips', os: 'ubuntu-latest', 'guest-arch': 'mipseb',
    'netbsd-src': NETBSD_SRC, 'netbsd-machine': 'sgimips',
    'cross-file': 'scripts/netbsd.toolchain.cmake',
    'atomic-shim': true, tier2: true, verify: 'none', 'no-exec': true,
    floor: '10.1', 'guest-version': '10.1',
    publish: true, ci: true, 'soft-fail': true, timeout: 3600,
    wasm: 'off', mimalloc: 'off', ffi: 'off',
    fidelity: { tier: 0 } },
  // ---- Fleet batch 3 (v0.1.4): 5 more build.sh cross arches, extending the fleet
  // toward the ~20-24 buildable of NetBSD's 43 MACHINE_ARCH. Pattern:
  // {netbsd-machine (a PORT), guest-arch (drives the file(1) gate), atomic-shim}.
  // Single-arch ports (i386) take build.sh -m alone; MULTI-arch ports (evbarm,
  // sbmips, evbsh3) have no default and abort "No MACHINE_ARCH provided" without an
  // explicit netbsd-arch (build.sh -a), added to the crossbuild composite in this batch.
  // Onboarded as no-exec probes (soft-fail, non-blocking — NetBSD has no qemu-user).
  // Those that earned a green cross-build were promoted to publish:true and SHIPPED in
  // 0.20260718.1 (earmv7hf, and batch-2 sgimips/sh3el/etc). Those that have NEVER built
  // (i386, riscv64, mips64eb) are held ciOnly:true — built in CI to see if they compile,
  // but filtered OUT of the release matrix (legsFor('release')): a never-built arch must
  // not ride — let alone gate — a release. Drop ciOnly + set publish:true once green.
  // atomic-shim on the 32-bit arches lacking inlined 8-byte atomics
  // (i386 has cmpxchg8b, ARMv7 has ldrexd → no shim; vax/sh3 → shim). canonical-LE
  // carries the shipped LE bytecode onto the BE target (mips64eb — new 64-bit-BE
  // engine coverage beyond s390x/sparc64). Confidence varies (i386 high; the
  // port-default arch for evbarm/riscv/sbmips/evbsh3 is CI-adjudicated; vax is a
  // KNOWN hard-arch — see BACKLOG "NetBSD hard-arch tier" — onboarded as a wall).
  //
  // netbsd-i386 (x86-32 LE): the 32-bit x86 port. atomic-shim ON — the netbsd-10
  // i386 toolchain targets the i486 baseline (i486--netbsdelf-gcc), which has NO
  // cmpxchg8b (that is i586/Pentium), so gcc emits __atomic_*_8 LIBCALLS for the
  // 8-byte atomics quickjs's Atomics builtin needs, and there is no libatomic in
  // the sysroot → link fails on __atomic_compare_exchange_8 et al (run
  // 30071235373). Same wall as m68k/ppc/sparc; our pthread-mutex shim resolves it.
  // (The earlier "cmpxchg8b → no shim" note was wrong: i486 predates cmpxchg8b.)
  { leg: 'netbsd-i386', os: 'ubuntu-latest', 'guest-arch': 'i386',
    'netbsd-src': NETBSD_SRC, 'netbsd-machine': 'i386',
    'cross-file': 'scripts/netbsd.toolchain.cmake',
    'atomic-shim': true, tier2: true, verify: 'none', 'no-exec': true,
    floor: '10.1', 'guest-version': '10.1',
    // REVIVED 2026-07-24 (ci:true, soft-fail): the wall was diagnosed and fixed.
    // quickjs compiled fail on 32-bit x86 — JS_X87_FPCW_SAVE_AND_ADJUST expands
    // to a declaration right after the `handle_float64:` label (illegal pre-C23);
    // build-tjs's fixupQjsX87FpcwLabelStmt inserts a null statement there. Both
    // fixes proven green (run 30079326329). SHIPPED 2026-07-24: a deterministic
    // cross-build earns a hard release gate like earmv7hf/riscv64. Ships as
    // clode-<ver>-netbsd10.1-i386. soft-fail stripped from publishers on the
    // release tier; stays soft on the CI on-ramp. no-exec: green = it built.
    publish: true, ci: true, 'soft-fail': true, timeout: 3600,
    wasm: 'off', mimalloc: 'off', ffi: 'off',
    fidelity: { tier: 0 } },
  // netbsd-earmv7hf (ARM32 LE hardfloat): evbarm's default arch; ARMv7 ldrexd
  // inlines 8-byte atomics → no shim.
  { leg: 'netbsd-earmv7hf', os: 'ubuntu-latest', 'guest-arch': 'earmv7hf',
    'netbsd-src': NETBSD_SRC, 'netbsd-machine': 'evbarm', 'netbsd-arch': 'earmv7hf',
    'cross-file': 'scripts/netbsd.toolchain.cmake',
    'atomic-shim': false, tier2: true, verify: 'none', 'no-exec': true,
    floor: '10.1', 'guest-version': '10.1',
    publish: true, ci: true, 'soft-fail': true, timeout: 3600,
    wasm: 'off', mimalloc: 'off', ffi: 'off',
    fidelity: { tier: 0 } },
  // netbsd-riscv64 (RV64 LE): the riscv port's 64-bit default; 64-bit inlines atomics.
  { leg: 'netbsd-riscv64', os: 'ubuntu-latest', 'guest-arch': 'riscv64',
    'netbsd-src': NETBSD_SRC, 'netbsd-machine': 'riscv',
    'cross-file': 'scripts/netbsd.toolchain.cmake',
    'atomic-shim': false, tier2: true, verify: 'none', 'no-exec': true,
    floor: '10.1', 'guest-version': '10.1',
    // SHIPPED 2026-07-24 (publish:true): revived and proven green (twice) after
    // fixupLibuvRiscvCpuRelax — uv__cpu_relax hand-encoded the RISC-V PAUSE as
    // `.insn 0x0100000f`, which the netbsd-10 riscv assembler predates; the fixup
    // emits the identical bytes via `.word`. A deterministic cross-build (no flaky
    // qemu), so it earns a hard release gate like earmv7hf. Ships as
    // clode-<ver>-netbsd10.1-riscv64. soft-fail is stripped from publishers on the
    // release tier (so the release requires it green); it stays soft on the CI
    // on-ramp. no-exec: a green cross leg means it compiled + linked.
    publish: true, ci: true, 'soft-fail': true, timeout: 3600,
    wasm: 'off', mimalloc: 'off', ffi: 'off',
    fidelity: { tier: 0 } },
  // netbsd-mips64eb (MIPS64 BIG-endian): the sbmips port; 64-bit inlines atomics,
  // no shim. canonical-LE bytecode proof on a 3rd 64-bit-BE target.
  { leg: 'netbsd-mips64eb', os: 'ubuntu-latest', 'guest-arch': 'mips64eb',
    'netbsd-src': NETBSD_SRC, 'netbsd-machine': 'sbmips', 'netbsd-arch': 'mips64eb',
    'cross-file': 'scripts/netbsd.toolchain.cmake',
    'atomic-shim': false, tier2: true, verify: 'none', 'no-exec': true,
    floor: '10.1', 'guest-version': '10.1',
    // REVIVED 2026-07-24 (ci:true, soft-fail) via OPTION 1: the blessed full
    // `build.sh distribution`, with a one-line NetBSD-src fixup for the sbmips
    // wall. mips64eb's failure was never our engine — distribution died building
    // usr.sbin/crash ("unknown type name 'bool'" in sys/arch/mips/include/
    // systemsw.h, which isn't self-contained). netbsd-crossbuild patches that
    // header (sbmips-scoped) before distribution, so the known-complete sysroot
    // path builds unchanged. The lighter compose-your-own sysroot path was
    // explored (it got METALOG + includes working; csu was the next wall) and
    // DEFERRED to the backlog as its own project — see BACKLOG.md. Cross-built +
    // no-exec: green = it compiled and linked. SHIPPED 2026-07-27: proven green
    // (run 30258990845) alongside i386/riscv64 — a deterministic cross-build (no
    // flaky qemu) earns a hard release gate like them. Ships as
    // clode-<ver>-netbsd10.1-mips64eb; soft-fail is stripped from publishers on the
    // release tier (release requires it green), stays soft on the CI on-ramp.
    publish: true, ci: true, 'soft-fail': true, timeout: 3600,
    wasm: 'off', mimalloc: 'off', ffi: 'off',
    fidelity: { tier: 0 } },
  // NOTE: netbsd-vax was dropped 2026-07-18 — a confirmed ENGINE wall, not just a
  // toolchain risk: build.sh produces a working vax toolchain but quickjs fails to
  // compile (deps/quickjs/dtoa.c, VAX's non-IEEE-754 float format). Not worth a
  // soft-fail leg; revisit only if the engine gains VAX float support.
  // netbsd-sh3el (Renesas SuperH SH-3, LE 32-bit): the evbsh3 port; 32-bit → shim.
  { leg: 'netbsd-sh3el', os: 'ubuntu-latest', 'guest-arch': 'sh3el',
    'netbsd-src': NETBSD_SRC, 'netbsd-machine': 'evbsh3', 'netbsd-arch': 'sh3el',
    'cross-file': 'scripts/netbsd.toolchain.cmake',
    'atomic-shim': true, tier2: true, verify: 'none', 'no-exec': true,
    floor: '10.1', 'guest-version': '10.1',
    publish: true, ci: true, 'soft-fail': true, timeout: 3600,
    wasm: 'off', mimalloc: 'off', ffi: 'off',
    fidelity: { tier: 0 } },
  // ---- Cosmopolitan APE leg (Task 4b, spike/quickjs/results/cosmo-fidelity-run.md):
  // ONE fat (x86-64 + aarch64) Actually Portable Executable that runs native on
  // Linux/macOS/Windows/BSD — ADDED beside the tjs legs, never a replacement.
  // build-tjs.cjs's CLODE_TJS_TARGET=cosmo provisions cosmocc 4.0.2, forces the
  // lean profile, applies engine/patches/cosmo/libuv-cosmo.patch + engine/patches/cosmo/libtjs-cosmo.patch,
  // and builds the tjs-cli APE via scripts/cosmo.toolchain.cmake (the `cosmo: true`
  // marker routes build-leg down that path). The cross "toolchain" is cosmocc,
  // self-provisioned by build-tjs (NOT a Docker cross-image), so no cross-image/
  // cross-apt; wasm/mimalloc/ffi off (none build under cosmocc). Built on ubuntu:
  // Linux execs the APE, so the builder blobulates + PONGs on the runner, and the SAME
  // .com is then exercised on macOS/Windows/BSD runners (PONG + attest each — the
  // multi-OS fan-out; see BACKLOG "Cosmopolitan APE leg" → PHASE E CI note).
  // SHIPPING (2026-07-31, maintainer call: "release worthy as is, we'll improve it
  // over time as needed"). Graduated from the publish:false + soft-fail onboarding
  // after the full agentic fidelity suite came back green on the APE at parity with
  // native tjs (mcp-ws, tools 5/5, node-shim-agentic, workflow, subagent-diff) plus
  // interactive render/resize/live-turn. Dropping `soft-fail` is REQUIRED, not
  // incidental: the ci-tier invariant in test/tjs-legs.test.cjs enforces "if we ship
  // it, CI gates it", so a published leg may not be soft-fail. Consequence, accepted:
  // a cosmo regression now turns main RED instead of being tolerated. Ships UNSIGNED
  // as clode-<ver>-cosmo.com (canonical-name.cjs); the Gatekeeper/quarantine note is
  // a release-notes item. Large timeout: the first build downloads cosmocc (441MB) +
  // compiles the full lean tree; the tjs-cache keys on recipe so repeat builds are cheap.
  { leg: 'cosmo', os: 'ubuntu-latest', cosmo: true,
    'cross-file': 'scripts/cosmo.toolchain.cmake',
    publish: true, ci: true, timeout: 3600,
    wasm: 'off', mimalloc: 'off', ffi: 'off',
    // ONE .com, many hosts. Built on ubuntu-latest and driven interactively on
    // darwin-arm64 -- which means the platform we BUILD it on is one we have
    // never driven it on. Declared explicitly so each host earns its own tier.
    // Documentation-derived (no build/tjs/cosmo artifact and no local cosmocc
    // toolchain to inspect as of this commit) — see commit message.
    // WHERE CI RUNS IT besides the build host (2026-12-13): ci.yml's tjs-fast-smoke takes the .com the leg uploaded
    // and runs the same full smoke (blobulate a quaude, PONG, MCP transports, rg inventory) on each runner named here,
    // so these run-targets are executed on every push rather than never. cli()'s 'fast-smoke' expands them.
    smokeOn: [
      { runTarget: 'cosmo-macos-aarch64', os: 'macos-latest' },
      { runTarget: 'cosmo-windows-x86-64', os: 'windows-latest' },
    ],
    runTargets: [
      'cosmo-linux-x86-64', 'cosmo-linux-aarch64',
      'cosmo-macos-x86-64', 'cosmo-macos-aarch64',
      'cosmo-windows-x86-64',
      'cosmo-freebsd-x86-64', 'cosmo-openbsd-x86-64', 'cosmo-netbsd-x86-64',
    ],
    // Per-run-target map (fidelityFor reads l.fidelity[runTarget]): the leg
    // BUILDS on ubuntu-latest, but the only place the .com has actually been
    // DRIVEN is darwin-arm64 -- tier 0 everywhere else, including
    // cosmo-linux-x86-64, the build host itself. "Likely works off-mac" is not
    // evidence.
    fidelity: {
      // MAINTAINER RULING 2026-08-04: tier 1 requires all six FLOOR_ROWS
      // green (no partial credit), so tier 0 is correct at 4/6.
      // CORRECTED 2026-08-04 (understated): the cited source
      // (spike/quickjs/results/cosmo-fidelity-run.md sec.3) has TWO arms, and
      // only the native CONTROL arm had been mined — for darwin-arm64's rows.
      // The cosmo SUBJECT arm passed the SAME 7/7 scenarios (Write, Grep,
      // Bash-inline, 2-tool loop, PreToolUse hook, --continue, Workflow), plus
      // a Bash round-trip against the actual blobulated quaude.com. Reading a
      // document's control arm and ignoring its subject arm understated the
      // very platform the run was ABOUT. B1/C1/G7 backfilled from it (B4 was
      // already recorded), so the floor now reads 4/6 — identical to
      // darwin-arm64, from the same run, as it should be.
      // floorCoverage('cosmo-macos-aarch64') derives this from RESULTS.md.
      'cosmo-macos-aarch64': { tier: 0, date: '2026-07-30', bundle: '2.1.218', how: 'primary-darwin',
                               note: 'floor 4/6 green (B1,B4,C1,G7); A1,D1 not driven; H1/H3/H4/H7 + F6/D6/G2 also pass (not floor rows) — see RESULTS.md' },
      // Was: "BUILD host. Never driven." — false under the 2026-08-04 ruling.
      // The build host is the ONE place the .com is actually executed: the leg
      // blobulates it and runs the PONG smoke there. That earns G7 here and nowhere
      // else in this map — the other seven hosts inherit nothing.
      'cosmo-linux-x86-64':  { tier: 0, date: '2026-08-02', how: 'ci',
                               note: 'floor 1/6 green (G7 — the build-pipeline PONG smoke, run on the ubuntu build host); A1,B1,B4,C1,D1 not driven — see RESULTS.md' },
      'cosmo-linux-aarch64':  { tier: 0 },
      'cosmo-macos-x86-64':   { tier: 0 },
      'cosmo-windows-x86-64': { tier: 0 },
      'cosmo-freebsd-x86-64': { tier: 0 },
      'cosmo-openbsd-x86-64': { tier: 0 },
      'cosmo-netbsd-x86-64':  { tier: 0 },
    } },
];

export function legsFor(tier) {
  if (tier === 'release') {
    // DETERMINISTIC RELEASE CONTENTS (user doctrine 2026-07-14: slow releases
    // over non-deterministic contents). A release publishes a FIXED manifest —
    // every publishing leg. soft-fail is a CI concept (a flaky new leg must not
    // block per-push CI); on the release tier it would let a TCG/qemu flake
    // silently DROP a declared asset, so two runs of the same commit could ship
    // different sets. Strip it from PUBLISHERS: the release job's `needs: [leg]`
    // then requires the whole matrix green (rerun-failed the flakes), and
    // if-no-files-found:error guarantees a green leg produced its asset. Legs
    // that publish nothing (engine-only darwin-x86/ppc) KEEP soft-fail — they add
    // no asset, so a flake there must not block the release. Demote a
    // chronically-flaky publisher explicitly (drop publish), never silently.
    // ciOnly legs (the glibc canary) are CI-only: they ship nothing today, so they
    // must not appear in — let alone gate — a release. Filter them out here; they
    // stay in the ci tier below. (When a musl-less Linux arch makes glibc a real
    // publisher, drop its `ciOnly` and give it `publish:true`.)
    return LEGS.filter((l) => !l.ciOnly).map(({ ci, ciOnly, 'ci-os': _o, 'ci-guest-version': _v, ...leg }) => {
      if (leg.publish) delete leg['soft-fail'];
      return leg;
    });
  }
  if (tier === 'ci') {
    return LEGS.filter((l) => l.ci).map(({ ci, publish, ciOnly, 'ci-os': ciOs, 'ci-guest-version': ciVer,
      'macos-min': mm, 'macos-sdk': ms, 'macos-arch': _ma, 'cross-image': ci_, ...leg }) => {
      if (ciOs) leg.os = ciOs;                          // ci rides the newest runner/guest
      // The floor fields are stripped (29685d8) only for the old floors that need a pinned
      // SDK or cross toolchain (ppc/i386/x64). A floor that is a plain CMake deployment
      // target (darwin-arm64's 11.0) stays, so a floor regression goes red on push, not
      // at the release dry run.
      if (mm && !ms && !ci_ && !leg['cross-dockerfile']) leg['macos-min'] = mm;
      if (ciVer) leg['guest-version'] = ciVer;
      // House rule: new-to-CI VM legs earn hard status. But a leg we SHIP has
      // already earned it — IF WE PUBLISH IT, CI GATES IT (user, 2026-07-17).
      // This used to soft-fail every VM leg regardless of publish, so ten shipped
      // platforms (netbsd/freebsd/openbsd/dragonfly/omnios/solaris/midnightbsd/
      // haiku/netbsd-sparc/netbsd-m68k) could regress on main in total silence and
      // only bite at release, where the SAME leg is hard (the release tier strips
      // soft-fail from publishers — see its comment above; this is that doctrine,
      // applied one tier earlier). That is not hypothetical: haiku-x64 broke at
      // 9e968b4 and CI shrugged for three commits (BACKLOG "Known shipped-artifact
      // bugs"). A silent regression is indistinguishable from working code.
      // The cost is real and accepted: a qemu/cpa infra flake on a shipped leg now
      // reddens CI. That is the cheaper failure — rerun a flake; you cannot rerun
      // a regression you were never told about. Demote a chronically-flaky
      // publisher by dropping `publish` (an explicit decision to stop shipping it),
      // never by quietly softening its gate.
      // DELETE, not just "don't add": four publishers (midnightbsd, haiku,
      // netbsd-sparc, netbsd-m68k) carry an explicit `soft-fail: true` in their
      // LEGS entry from when they were new, so merely skipping the VM default
      // would leave them soft. Same shape as the release tier's
      // `if (leg.publish) delete leg['soft-fail']`.
      if (publish) delete leg['soft-fail'];
      else if (VM(leg)) leg['soft-fail'] = true;
      return leg;
    });
  }
  throw new Error(`unknown tier '${tier}' (release | ci)`);
}

// CLI: tjs-legs.mjs <tier> [only] [guest-version-override] [macos-min-override]
// `only` filters the tier: a bare leg name (the workflow_dispatch version-floor
// probe — pick ONE leg, optionally at an overridden guest version, or for the
// darwin floor walk an overridden deployment target; probes never publish), or
// one of two fixed partitions:
//   darwin / notdarwin — release.yml runs the four darwin slices as a SEPARATE
//     job so the darwin-universal lipo waits ONLY on them, not the whole matrix
//     (incl. the slow NetBSD fleet). Keep in sync with the universal's
//     four-arch contract.
//   fast / slow — ci.yml splits the `ci` tier the same way (see SLOW_CI_LEG
//     above): `fast` is native/alpine/cross-blobulate legs that finish in minutes,
//     `slow` is VM guests + the from-source cross-toolchain fleet that can run
//     hours. The four oracle jobs (and the Windows jobs) consume only fast
//     legs' artifacts, so they depend on the fast job alone instead of the
//     whole ci-tier matrix.
//   fast-smoke — `fast` plus each leg's smokeOn hosts (ci.yml's tjs-fast-smoke matrix).
//   fast-macos / fast-notmacos — `fast` split again by RUNNER (MACOS_RUNNER_LEG): ci.yml's
//     `tjs-macos` and `tjs`, so a macOS capacity stall holds only the jobs that need a
//     macOS leg's artifact (2026-12-07).
export const DARWIN_SLICES = ['darwin-arm64', 'darwin-x64', 'darwin-x86', 'darwin-ppc'];

// A published ARTIFACT's run-targets, not a build leg's name. These differ for
// exactly two artifacts, and both differences have already misled us:
//   - darwin-universal lipo's four publish:false slices into ONE shipped binary
//   - cosmo is one .com, built on ubuntu-latest, that claims many host OSes
// Keying coverage on `publish: true` omits the darwin slices entirely — including
// darwin-arm64, the only platform we drive daily.
export function runTargetsFor(leg) {
  return leg.runTargets ? [...leg.runTargets] : [leg.leg];
}

export function publishedRunTargets() {
  const out = new Set(DARWIN_SLICES); // shipped inside darwin-universal
  for (const l of legsFor('release')) {
    if (l.publish) for (const rt of runTargetsFor(l)) out.add(rt);
  }
  return [...out].sort();
}

// A run-target's fidelity lives on the leg that PRODUCES it. Darwin slices are
// publish:false legs whose run-targets ship inside darwin-universal, so they
// declare here like any other. This is a RECORDING of what has actually been
// driven (test/fidelity/RESULTS.md is the evidence) -- tier 0 is the honest
// default and a legitimate answer; a leg with no `fidelity` at all is silence,
// not a claim, and returns null (the tests below treat that as a defect).
export function fidelityFor(runTarget) {
  for (const l of legsFor('release')) {
    if (!l.fidelity) continue;
    if (runTargetsFor(l).includes(runTarget)) {
      return l.fidelity[runTarget] || (l.fidelity.tier !== undefined ? l.fidelity : null);
    }
  }
  return null;
}

// The floor: the six RECIPE rows a run-target must clear GREEN, ALL SIX, to
// earn fidelity tier 1 (maintainer ruling 2026-08-04: tier 1 keeps its strict
// meaning, no partial credit). Defined in exactly one place; floorCoverage
// below and the fidelity notes both read from here, not a second declared list.
export const FLOOR_ROWS = ['A1', 'B1', 'B4', 'C1', 'D1', 'G7'];

// SECTION-AWARE parse of test/fidelity/RESULTS.md. Rows are read ONLY from the
// results table: collection starts at that table's `| --- |` separator and
// STOPS at the next `##` heading. RESULTS.md has an `## Attempted, not
// evidence` section (a quarantined, contaminated run), and a "starts with | 2"
// test would have silently counted any table row parked there — the ledger
// would grade itself on evidence it had already disqualified. Exported so a
// test can feed it synthetic text; floorCoverage() below is its only caller in
// this file.
export function parseResultsRows(text) {
  const rows = [];
  let started = false;
  for (const line of text.split('\n')) {
    if (/^\s*##/.test(line)) {
      if (started) break;    // the results table ended at this heading
      continue;
    }
    const t = line.trim();
    if (!t.startsWith('|')) continue;
    const cells = t.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length !== 7) continue;
    if (cells.every((c) => /^-+$/.test(c))) { started = true; continue; } // the separator opens the table
    if (!started) continue;                                               // header (or stray prose pipe)
    const [date, rt, row, engine, bundle, verdict, note] = cells;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    rows.push({ date, rt, row, engine, bundle, verdict, note, idx: rows.length });
  }
  return rows;
}

// Derived, not declared (repo doctrine — memory: "dep closure: derived, not
// declared"): floor coverage for a run-target is computed by reading
// test/fidelity/RESULTS.md directly, not by a second hand-maintained list in
// this file that could drift from the evidence.
//
// LATEST WINS. For a given (run-target, floor row) the row with the newest
// DATE decides (file order breaks a tie), and it counts as green only on an
// exact `pass`. The old "any pass anywhere wins" rule made a recorded
// REGRESSION inert: append a `fail` for a row that once passed and coverage
// would not budge, so the ledger could only ever look better than reality. A
// later fail now takes the coverage away, which is the whole point of writing
// failures down.
export function floorCoverage(runTarget) {
  const resultsPath = fileURLToPath(new URL('../test/fidelity/RESULTS.md', import.meta.url));
  const latest = new Map();
  for (const r of parseResultsRows(readFileSync(resultsPath, 'utf8'))) {
    if (r.rt !== runTarget || !FLOOR_ROWS.includes(r.row)) continue;
    const prev = latest.get(r.row);
    if (!prev || r.date > prev.date || (r.date === prev.date && r.idx > prev.idx)) latest.set(r.row, r);
  }
  const green = new Set([...latest.values()].filter((r) => r.verdict === 'pass').map((r) => r.row));
  return {
    green: FLOOR_ROWS.filter((r) => green.has(r)),
    missing: FLOOR_ROWS.filter((r) => !green.has(r)),
  };
}

// ---------------------------------------------------------------------------
// KEEPING THE HAND-WRITTEN NOTES HONEST
//
// floorCoverage() above is derived. The `note` strings in the LEGS entries are
// not — they are prose a human types, summarizing the very thing the derivation
// already knows. That is a standing invitation to drift, and it has drifted
// twice that we know of: netbsd-arm64 still said "floor 2/6 green (B1,G7)"
// after it had been re-driven to a clean 6/6, and haiku-x64 asserted a G7 the
// leg had stopped delivering three weeks earlier.
//
// The fix is not "write better notes", it is to make a drifted note FAIL A
// TEST. Every note must state exactly the coverage floorCoverage() derives;
// test/fidelity/fidelity-notes.test.cjs enforces it, and coverageSentence()
// below emits the canonical prefix so a maintainer can paste the right answer
// instead of guessing at it. The prose after the coverage prefix stays free —
// that is where the evidence actually gets described — but the CLAIM part is
// now checked against the ledger on every `npm test`.
export function coverageSentence(runTarget) {
  const { green } = floorCoverage(runTarget);
  if (!green.length) return 'zero floor coverage';
  const all = green.length === FLOOR_ROWS.length;
  return `floor ${green.length}/${FLOOR_ROWS.length} ${all ? 'GREEN' : 'green'} (${green.join(',')})`;
}

// The inverse: pull the machine-checkable assertions back out of a note.
// Returns null for a note that makes no coverage claim at all (silence is
// allowed — a bare `{ tier: 0 }` says nothing and is not a lie).
//   { rows }    — the rows the note claims are green ([] for "zero floor coverage")
//   { count }   — the N in "N/6", so a miscounted note is caught too
//   { missing } — the "A1,B1 not driven" list, when the note bothers to give one
export function coverageClaim(note) {
  if (typeof note !== 'string' || !note) return null;
  const ROWS = '[A-Z][0-9]';
  if (/zero floor coverage/i.test(note)) {
    return { rows: [], count: 0, missing: parseRowList(note, /\b((?:[A-Z][0-9])(?:\s*,\s*[A-Z][0-9])*)\s+(?:never|not)\s+driven/) };
  }
  const m = note.match(new RegExp(`floor\\s+(\\d+)\\/(\\d+)\\s+(?:green|GREEN)\\s*\\((${ROWS}(?:\\s*,\\s*${ROWS})*)`));
  if (!m) return null;
  return {
    count: Number(m[1]),
    rows: m[3].split(',').map((s) => s.trim()),
    missing: parseRowList(note, /\b((?:[A-Z][0-9])(?:\s*,\s*[A-Z][0-9])*)\s+(?:never|not)\s+driven/),
  };
}

function parseRowList(note, re) {
  const m = note.match(re);
  return m ? m[1].split(',').map((s) => s.trim()) : null;
}

// ---------------------------------------------------------------------------
// CI-RECURRENCE CLAIMS
//
// A `how: 'ci'` fidelity block is the only kind whose truth can change with no
// commit: it asserts a RECURRING process ("the smoke runs on every build"), not
// a dated historical fact. See test/fidelity/RESULTS.md, "A `how: ci` row is a
// claim about the PRESENT, and decays". Such a row must cite the workflow run
// that produced it, so the claim can be re-checked against the leg's real
// current state instead of being taken on trust.
export const CI_RUN_CITATION = /\brun\s+(\d{6,})\b/;

export function ciClaimingRunTargets() {
  return publishedRunTargets().filter((rt) => (fidelityFor(rt) || {}).how === 'ci');
}

// run-target -> the build leg whose CI job would produce it. Only differs from
// the identity for the multi-run-target artifacts (cosmo, the darwin slices).
export function legNameForRunTarget(runTarget) {
  for (const l of legsFor('release')) {
    if (runTargetsFor(l).includes(runTarget)) return l.leg;
  }
  return null;
}

// The CI-run ids this run-target's floor coverage actually rests on, newest
// first — i.e. the runs a checker should look up to see whether the recurring
// claim still holds. Only rows that are BOTH currently-green-and-decisive
// (latest wins, per floorCoverage) and CI-cited are returned.
export function ciEvidenceRuns(runTarget) {
  const resultsPath = fileURLToPath(new URL('../test/fidelity/RESULTS.md', import.meta.url));
  const latest = new Map();
  for (const r of parseResultsRows(readFileSync(resultsPath, 'utf8'))) {
    if (r.rt !== runTarget || !FLOOR_ROWS.includes(r.row)) continue;
    const prev = latest.get(r.row);
    if (!prev || r.date > prev.date || (r.date === prev.date && r.idx > prev.idx)) latest.set(r.row, r);
  }
  const out = [];
  for (const r of latest.values()) {
    if (r.verdict !== 'pass') continue;
    const m = r.note.match(CI_RUN_CITATION);
    if (m) out.push({ row: r.row, date: r.date, runId: m[1] });
  }
  return out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

export function cli(tier, only, versionOverride, macosMinOverride) {
  let legs = legsFor(tier);
  if (only === 'darwin') {
    legs = legs.filter((l) => DARWIN_SLICES.includes(l.leg));       // the universal's ingredients
  } else if (only === 'notdarwin') {
    legs = legs.filter((l) => !DARWIN_SLICES.includes(l.leg));      // everything else
  } else if (only === 'fast') {
    legs = legs.filter((l) => !SLOW_CI_LEG(l));    // native/alpine/cross-blobulate legs — oracles' input
  } else if (only === 'slow') {
    legs = legs.filter((l) => SLOW_CI_LEG(l));     // VM guests + the from-source cross-toolchain fleet
  } else if (only === 'fast-macos') {
    legs = legs.filter((l) => !SLOW_CI_LEG(l) && MACOS_RUNNER_LEG(l));   // ci.yml's tjs-macos
  } else if (only === 'fast-notmacos') {
    legs = legs.filter((l) => !SLOW_CI_LEG(l) && !MACOS_RUNNER_LEG(l));  // ci.yml's tjs
  } else if (only === 'fast-smoke') {
    // ci.yml's tjs-fast-smoke: every fast leg's smoke on its own runner, and again on each runner its smokeOn names
    // (the cosmo .com on macOS and Windows), each copy carrying the run-target it executes as `smoke-host`
    legs = legs.filter((l) => !SLOW_CI_LEG(l));
    legs = legs.flatMap((l) => [l, ...(l.smokeOn || []).map((h) => ({ ...l, os: h.os, 'smoke-host': h.runTarget }))]);
  } else if (only) {
    legs = legs.filter((l) => l.leg === only);                     // single-leg probe (floor walk)
    if (!legs.length) throw new Error(`no such leg in tier '${tier}': ${only}`);
    legs = legs.map((l) => ({ ...l, publish: false }));            // probes never publish
  }
  if (versionOverride) legs = legs.map((l) => ({ ...l, 'guest-version': versionOverride }));
  if (macosMinOverride) legs = legs.map((l) => ({ ...l, 'macos-min': macosMinOverride }));
  // The emitted JSON goes straight to strategy.matrix.include, and every field
  // name IS a matrix key. `fidelity` (an object) and `runTargets` (an array)
  // are the first NON-SCALAR values in the manifest, and tjs-legs.yml's `leg`
  // job has no `name:` — so GHA composes each job's display name from the
  // matrix values, and those display names are exactly what branch-protection
  // rules match. A serialized object landing in a required check's name would
  // rename the check (and break the protection rule) on every ledger edit.
  // Both fields are LEDGER metadata, not build inputs: strip them here, the
  // same way legsFor() strips ci-os / ci-guest-version. fidelityFor() and the
  // tests read them via a direct import, never from this JSON.
  return legs.map(({ fidelity, runTargets, smokeOn, ...leg }) => leg);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(cli(process.argv[2], process.argv[3], process.argv[4], process.argv[5])));
}
