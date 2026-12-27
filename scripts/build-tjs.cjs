#!/usr/bin/env node
// Build the patched tjs binary clode's node-shim targets.
// Sources: pinned checkouts under <tjs-vendor> (scripts/platform-tag.cjs tjsVendorParentDir; cloned if absent,
// tags from engine/PINS.md; a fresh clone is sha-verified against the
// PIN). Patches: engine/patches/*.patch applied idempotently
// (git apply --check first). Output: build/tjs/tjs.
//
// Env knobs (all optional; defaults preserve the local flow exactly):
//   CLODE_TJS_VENDOR  checkout parent dir (CI uses a scratch dir so the tree is
//                     constructed from committed material alone: pinned clone +
//                     patches — vendor/ is uncommitted scratch locally)
//   CLODE_TJS_OUT     output dir for the tjs binary (default: platform-tag.cjs's
//                     tjsDir() — build-scratch.cjs's buildPath('tjs', <osToken>-<arch>),
//                     OUTSIDE the checkout entirely; no longer build/tjs, which was
//                     retired when scratch dirs moved off-tree — see build-scratch.cjs)
//   CLODE_TJS_STATIC  =1: fully-static link (musl legs) — -static plus
//                     BUILD_WITH_FFI=OFF (libffi is the ONLY external dep and
//                     tjs:ffi's dlopen is useless in a static binary; nothing
//                     shipped imports it — bun:ffi is a throw-on-use stub)
//   CLODE_TJS_REGEN   =0: SKIP regenerating src/bundles/c/** from src/js/**
//                     (default is to always regenerate — see the "bytecode
//                     regen" section below). Opt out only for a fast dev loop
//                     when src/js/** is provably untouched; never for a
//                     release or CI build, since it ships whatever bytecode
//                     happened to already be sitting in the checkout.
//   CLODE_TJS_LOCAL_ROOT  overrides the local-scratch base dir the vendor
//                     checkout and cmake build dir default under (see
//                     localScratchRoot() below) — otherwise TMPDIR, then the
//                     platform default. Avoids building over NFS.
//   CLODE_TJS_BUILD   overrides the cmake BUILD dir root directly (default:
//                     <local-scratch>/clode-tjs-build/<target-token>/build).
//                     Independent of CLODE_TJS_OUT, which is still where the
//                     FINAL built exe lands.
//   CLODE_ESBUILD     path to a pinned-0.28.1 esbuild for the SOURCE phase's js
//                     bundles, INSTEAD of `npm install`ing one into the checkout.
//                     npm is a Node program, and every other phase of this build
//                     is proven to run with no Node on PATH; this is how the
//                     source phase joins them. Not a fallback to any esbuild on
//                     PATH — the pin is load-bearing (a different minifier
//                     changes the bundles, and then the bytecode arrays).
//   CLODE_TJS_CCACHE  =0: opt OUT of the ccache compiler-launcher probe (scripts/
//                     ccache-launcher.cjs). Default is to pass -DCMAKE_C_COMPILER_LAUNCHER
//                     when a `ccache` binary is found on PATH, and to do nothing at all
//                     when it is not — which is every leg's state today.
//   CLODE_TJS_AR_DETERMINISM
//                     =0: opt OUT of the deterministic-archive probe (scripts/
//                     ar-determinism.cjs), which runs the archiver cmake will use and, if it
//                     takes the flag, sets CMAKE_C_ARCHIVE_CREATE/APPEND/FINISH to `qcD`/`qD`/
//                     `ranlib -D`. For a FRESH build dir: cmake persists those rules in
//                     CMakeCache.txt, so opting out of a dir already configured with them
//                     leaves them in place (the logged decision line still tells the truth
//                     about what this run decided).
//
// Phases (CI splits them so a qemu-user guest only pays for the C build):
//   --source-only  stop after checkout + sha-verify + patches
//   --build-only   skip checkout/patches (tree must exist), cmake + smoke only
//   --regen-only   over an EXISTING patched tree (as --build-only finds it):
//                  build a host-native tjsc and regenerate src/bundles/c/**,
//                  then stop. For the one build path in the matrix that does
//                  NOT run this script for its compile — the netbsd-sparc
//                  in-guest engine bake (ci/guest/ci-guest-bake.sh),
//                  which drives cmake by hand inside a 512MB sun4m guest with
//                  no node. Canonical-LE bytecode is target-independent (see
//                  buildHostTjsc below), so the generation can happen HERE, on
//                  the runner, and the guest compiles an already-complete tree.
//                  That keeps generation single-sourced: every leg's
//                  src/bundles/c/** comes out of the same code, and no path
//                  can quietly compile the pin's committed bytecode instead.
//   (default: both — the local flow, unchanged)
//
// Windows toolchain: the native build uses MSVC (cl.exe) by DEFAULT — the canonical
// compiler for the shipping windows-amd64 / windows-arm64 legs (scripts/tjs-legs.mjs
// msvc:true); mingw is retired. Prerequisites: Visual Studio 2022 Build Tools with
// the "Desktop development with C++" workload, which bundles cl.exe, the Windows SDK,
// cmake, AND ninja:
//   winget install --id Microsoft.VisualStudio.2022.BuildTools -e \
//     --override "--quiet --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
// Then run from a "x64 Native Tools Command Prompt for VS 2022" (or after vcvars64.bat
// / vcvarsall.bat <arch>, so cl+cmake+ninja are on PATH):
//   node scripts/build-tjs.cjs --build-only        # -> build/tjs/tjs.exe, no env flag
// CLODE_TJS_WIN_MINGW=1 opts into the retired mingw-gcc path instead.
// ESM was implicitly strict; CommonJS is not, so say it out loud rather than
// silently loosening 3,800 lines (undeclared-global assignment, block-scoped
// function declarations) as a side effect of the rename.
'use strict';
const { execFileSync, spawnSync } = require('node:child_process');
const os = require('node:os');
const { cpus } = os;
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// Phase 4c1 made this file itself CJS: the node-shim's loader.cjs hosts
// CommonJS and cannot host an ESM entry at all, so the orchestration that
// builds the engine had to stop needing Node to run. `require` is built in
// here, so the createRequire this block used to need deletes itself.
const { resetCheckoutToPristine } = require('./tjs-source-reset.cjs');
const { compareVersions } = require('../libexec/version-compare.cjs');
// The JS-bundle step's two inputs, and the refusal that names both (see the call site in
// the source phase below). A sibling, not inline, for the reason every other build decision
// in this file is one: a test can hand it a known-bad tree without a 785MB checkout.
const { bundleInputsRefusal, requiredPackages, esbuildStatus } = require('./bundle-inputs-gate.cjs');
const { engineFloorCheckJs, OK_TOKEN } = require('./engine-api-floor.cjs');
const { buildDepscan } = require('./build-depscan.cjs');
const { ccacheDecision, describeCcacheDecision, applyCcacheDecision,
  compilerFromCmakeArgs } = require('./ccache-launcher.cjs');
const { SOURCE_SENTINEL, BUILD_SENTINEL, expandMappings, resolveCompiler: resolveCcForPrefixMap,
  filePrefixMapDecision, describeFilePrefixMapDecision, applyFilePrefixMapDecision,
  osoPrefixDecision, describeOsoPrefixDecision, applyOsoPrefixDecision,
  ccCacheMismatchWarning, cmakeCacheCc } = require('./file-prefix-map.cjs');
const { resolveArchivers, arDeterminismDecision, describeArDeterminismDecision,
  applyArDeterminismDecision, arCacheMismatchWarning,
  cmakeCacheAr } = require('./ar-determinism.cjs');
const { tjsDir: platformTjsDir, tjsVendorParentDir } = require('./platform-tag.cjs'); // tjsDir aliased: this file has its own `tjsDir` (the source build dir)
// The hermeticity verdict, defined once in a CJS sibling so the build and the
// test suite run the SAME decision logic (test/guard.cjs needs a pure scan()
// it can feed a known-bad input; this file needs it on real depscan output).
const { parseDepscan, hermeticityFindings, PKG_MANAGER_ROOTS } = require('./depscan-verdict.cjs');
// __dirname is <repo>/scripts, so this is the same <repo> the URL form resolved to.
const repo = path.resolve(__dirname, '..');
const sourceOnly = process.argv.includes('--source-only');
// --regen-only operates on an ALREADY-patched tree, exactly as --build-only
// does, so it takes that flag's source-phase handling wholesale rather than
// growing a second way to find the checkout.
const regenOnly = process.argv.includes('--regen-only');
const buildOnly = process.argv.includes('--build-only') || regenOnly;
if (sourceOnly && buildOnly) throw new Error('pick one of --source-only / --build-only / --regen-only');
// CLODE_TJS_DARWIN_POLL=1: build libuv's generic poll(2) event backend instead of
// kqueue (the 10.4-floor darwin legs — Darwin 8's kqueue drops events under the
// blobulated runtime's fd load; see fixupLibuvPollBackendOldDarwin). posix-poll.c
// replaces kqueue.c, which only the Apple/BSD cmake branches compile, so asking
// for it off-darwin is a build-config bug — fail here, before any phase, rather
// than emitting an engine whose backend silently did not change.
const darwinPoll = process.env.CLODE_TJS_DARWIN_POLL === '1';
if (darwinPoll) {
  const cf = process.env.CLODE_TJS_CROSS_FILE || '';
  const targetsDarwin = cf ? /darwin/.test(path.basename(cf)) : process.platform === 'darwin';
  if (!targetsDarwin) {
    throw new Error(`CLODE_TJS_DARWIN_POLL=1 is darwin-only (target: ${cf || process.platform})`);
  }
}
// ---- NFS avoidance: build intermediates default to LOCAL disk -------------
// This repo commonly lives on an NFS-mounted tree (a shared dev-box mount —
// ap-juicer:/export/code/trees on this box). Compiling and linking thousands
// of small object files over NFS is dramatically slower than local disk, and
// NFS mounts here carry AppleDouble ._* sidecars (resetCheckoutToPristine
// actively strips them from the vendor checkout on every build — the
// "Removing lib/tls/mbedtls/._mbedtls-x509.c" noise). CI already points
// CLODE_TJS_VENDOR/CLODE_TJS_OUT at the runner's own (local) scratch dir
// explicitly (.github/actions/build-leg/action.yml) — every default changed
// here therefore only affects local dev on a box like this one, never CI.
// CLODE_TJS_LOCAL_ROOT overrides the local-scratch base directory (e.g. to
// force a specific volume); otherwise TMPDIR (respected, not just os.tmpdir()
// — TMPDIR is the standard "fast local scratch" seam on macOS/BSD, usually
// /var/folders/... on the boot volume, never the NFS mount) or the platform
// default. Stable, not a fresh mktemp per run, so incremental rebuilds still
// hit the same object files/cmake cache.
//
// NOTE the deliberate asymmetry with the VENDOR tree, which no longer lives here.
// TMPDIR is reaped on macOS, and the two cases fail differently when it happens:
// losing intermediates costs a rebuild, while losing the vendor checkout broke a
// build chain mid-flight and left a husk that passed an existsSync. Correctness
// beats speed there, so the vendor moved to ~/.cache/clode/tjs-vendor
// (tjsVendorParentDir); intermediates stay on the fast local scratch.
// A cmake build dir remembers the SOURCE dir it was configured against, and
// refuses to be reused for another one — with a message about sources not
// matching that says nothing about what to do. That happens on any legitimate
// move of the vendor tree (the ~/.cache relocation did exactly this), so drop a
// build dir whose cached source no longer points at ours instead of failing.
// Losing it costs a rebuild; keeping it costs a confusing error and a manual rm.
function dropStaleCmakeCache(buildDir, srcDir) {
  const cache = path.join(buildDir, 'CMakeCache.txt');
  if (!fs.existsSync(cache)) return;
  let home = null;
  try {
    const m = fs.readFileSync(cache, 'utf8').match(/^CMAKE_HOME_DIRECTORY:INTERNAL=(.*)$/m);
    home = m && m[1].trim();
  } catch { /* unreadable cache: treat as stale */ }
  if (home && path.resolve(home) === path.resolve(srcDir)) return;
  console.log(`cmake cache in ${buildDir} was configured for ${home || '(unreadable)'} — dropping it for ${srcDir}`);
  fs.rmSync(buildDir, { recursive: true, force: true });
}

function localScratchRoot() {
  return process.env.CLODE_TJS_LOCAL_ROOT || process.env.TMPDIR || os.tmpdir();
}
// Vendor source: reconstructed scratch (a pinned clone + engine/patches/*.patch, not
// precious — see ensureCheckout below), and the SHARED single checkout every
// target build patches/resets/re-patches from (deliberately, not per-target —
// same comment as the buildDir one below). Moving its default off NFS is
// exactly what stops the AppleDouble stripping from being needed on THIS
// box's normal path (it stays as a belt-and-braces guard for anyone who still
// points CLODE_TJS_VENDOR at an NFS/SMB/exotic filesystem). A stale local
// checkout cannot silently diverge from the committed patches: ensureCheckout
// re-verifies the pinned HEAD sha and applyPatches unconditionally re-applies
// every engine/patches/*.patch onto a freshly pristine tree on every single build —
// nothing about a persistent local path changes that contract. Computed by
// tjsVendorParentDir() (scripts/platform-tag.cjs), NOT inlined here, so
// test/tjs-darwin-poll-fixup.test.cjs and test/tls-cacert-pem.test.cjs — which
// read that SAME checkout directly — resolve the identical default instead of
// a hand-copy that silently stops matching (and silently starts skipping)
// the moment this default changes.
const vendor = tjsVendorParentDir(process.env);
const patches = path.join(repo, 'engine/patches');
// Default output is platform-unique (build/tjs/<osToken>-<arch>) so a shared
// (NFS) tree can't have one platform's build clobber another's. CI overrides the
// whole path via CLODE_TJS_OUT (per-target), so this default is local-build only.
const outDir = process.env.CLODE_TJS_OUT || platformTjsDir(repo);
const wantStatic = process.env.CLODE_TJS_STATIC === '1';
// CLODE_TJS_WASM=off: drop WASM/WAMR support. Needed on arches where WAMR's
// posix_memmap.c references MAP_32BIT, a Linux mmap flag defined ONLY for
// x86/x86_64/aarch64 — s390x/ppc64le/riscv64 fail to compile (first found on
// the s390x BE-oracle leg 2026-07-09). That leg only runs --version +
// the node-shim suite (no bundle boot, no WebAssembly), so WASM-off is free
// there. A real fix (guard MAP_32BIT to 0 when undefined, upstream WAMR) is
// queued for the Q3 batch; patches/ is frozen this phase.
// Lean-POSIX targets — the BSDs, illumos, and other non-Linux/Darwin/Windows Unix —
// default WASM/mimalloc/FFI OFF so a NATIVE `node scripts/build-tjs.cjs` on such a
// host matches the SHIPPING recipe (scripts/tjs-legs.mjs: every T2 VM leg sets
// wasm/mimalloc/ffi off) with no flags to remember: they can't build WAMR (Linux
// mremap/MAP_32BIT), hit the mimalloc 3.2.7 compile regression, and ship no tjs:ffi.
// Explicit CLODE_TJS_* still wins (CI sets them; a proven platform can re-enable).
// CLODE_TJS_TARGET=cosmo — the Cosmopolitan APE leg (spike/quickjs/results/
// cosmo-fidelity-run.md): ONE fat (x86-64 + aarch64) Actually Portable
// Executable that runs native on Linux/macOS/Windows/BSD. It is NOT keyed off
// the host platform (cosmo cross-builds from any host); it is its own target
// token that forces the lean profile, provisions cosmocc, applies the two named
// cosmo patches, drives scripts/cosmo.toolchain.cmake, and builds tjs-cli.
const cosmoTarget = (process.env.CLODE_TJS_TARGET || '').toLowerCase() === 'cosmo';
const _leanPosix = !['linux', 'darwin', 'win32'].includes(process.platform);
const _tjsKnob = (env, onByDefault) => (process.env[env] || (onByDefault ? 'on' : 'off')).toLowerCase() !== 'off';
let wantWasm = _tjsKnob('CLODE_TJS_WASM', !_leanPosix);
// CLODE_TJS_MIMALLOC=off: system malloc instead of mimalloc. mimalloc 3.2.7
// does not compile on NetBSD at all (its __NetBSD__ branch references the
// renamed mi_option_eager_commit_delay enum member — upstream regression,
// committed finding in spike/quickjs/qemu/guest-m4.sh). VM legs start with
// it off and re-enable per-platform as they prove.
let wantMimalloc = _tjsKnob('CLODE_TJS_MIMALLOC', !_leanPosix);
// CLODE_TJS_FFI=off: drop tjs:ffi (needs system libffi headers in the guest;
// nothing shipped imports it — bun:ffi is a throw-on-use stub). The STATIC
// knob already implies this; VM legs set it independently of static.
let wantFfi = _tjsKnob('CLODE_TJS_FFI', !_leanPosix);
// cosmo FORCES the lean profile regardless of host or explicit knobs: WAMR
// (Linux mremap/MAP_32BIT), mimalloc, and tjs:ffi do not build under cosmocc —
// the verified recipe builds none of them (cosmo-fidelity-run.md §1.4).
if (cosmoTarget) { wantWasm = false; wantMimalloc = false; wantFfi = false; }
if (cosmoTarget) {
  console.error('build-tjs: cosmo target — forcing wasm/mimalloc/ffi OFF (the lean profile; none build under cosmocc)');
} else if (_leanPosix && !(process.env.CLODE_TJS_WASM || process.env.CLODE_TJS_MIMALLOC || process.env.CLODE_TJS_FFI)) {
  console.error(`build-tjs: ${process.platform} is a lean-POSIX target — defaulting wasm/mimalloc/ffi OFF ` +
    `to match scripts/tjs-legs.mjs (override any with CLODE_TJS_WASM/MIMALLOC/FFI=on)`);
}
// REPRODUCIBILITY, half two (the other half is fixupMimallocBuildBanner). Apple's cctools
// `ar`/`libtool` stamp every archive member's mtime into the archive header, so the 14 static
// archives this build produces (libuv.a, libqjs.a, libmimalloc.a, ...) differ between two
// builds of byte-IDENTICAL objects -- and ld64 derives LC_UUID from what it is fed, so that
// clock propagates into the linked engine and its ad-hoc code signature. Measured here: with
// every object identical, two engines still differed by 571 bytes; with this set, they are
// byte-identical.
//
// ZERO_AR_DATE is the lever FOR CCTOOLS -- Apple's `ar`/`libtool`/`ranlib` read it, and
// nothing else does. Set UNCONDITIONALLY and at top level (not behind an `if (darwin)`, not
// per-spawn) because it is inert where it is not read and every child cmake spawns must
// inherit it.
//
// WHAT THIS COMMENT USED TO CLAIM, AND WHY IT WAS WRONG (corrected 2026-09-19). It called
// ZERO_AR_DATE "the reproducible-builds.org lever", adding that GNU binutils "wants -D
// instead, and most distributions already build it deterministic by default". The first
// clause was too broad and the second was a guess that happened to hold on the one GNU box
// anybody had checked. Measured on a live NetBSD 11.0_RC2 evbarm guest (`GNU ar (NetBSD
// Binutils nb1) 2.42`), two runs two seconds apart: plain `ar rc` DIFFERS, and `ar rc` under
// ZERO_AR_DATE=1 STILL DIFFERS. Ubuntu's binutils 2.38 came back clean only because
// Debian/Ubuntu configure it with --enable-deterministic-archives; NetBSD does not. Same GNU
// ar, different configure flag -- so twelve NetBSD legs were silently non-reproducible under
// a line that said they were covered, and the object-grain harness could not see it because
// it compares objects, not archives.
//
// So this line is now HALF of the answer, and it says which half. The other half is
// scripts/ar-determinism.cjs, applied to cmakeArgs further down: it probes the archiver the
// build will actually run and, when that archiver takes the deterministic flag, teaches cmake
// the `qcD` / `qD` / `ranlib -D` archive rules instead. One goal, one capability probe, no
// platform branch.
process.env.ZERO_AR_DATE = '1';

// WHAT A CAUGHT ERROR LOOKS LIKE, on both engines this script runs on.
//
// MEASURED, CI run 35530707866: `tjs-slow / leg (netbsd-mips64eb)` failed having printed a
// bare stack trace -- no `Error: Command failed: cmake`, nothing. V8 puts the message in
// the FIRST LINE of Error#stack; QuickJS's stack is call frames ONLY, so
// `console.error(e.stack)` is complete under node and throws the entire explanation away
// under tjs. libexec/node-shim/loader.cjs has carried a comment about exactly this since it
// was written; this file's own top-level rejection handler had not learned it.
//
// Prepending unconditionally would double the message line under node, and this script runs
// under both -- so prepend only when the stack does not already begin with it.
function errText(e) {
  const st = e && e.stack ? String(e.stack) : '';
  const head = String(e);
  return st ? (st.startsWith(head) ? st : `${head}\n${st}`) : head;
}

const run = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { stdio: 'inherit', ...opts });
const runOut = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { encoding: 'utf8', ...opts }).trim();

// EVERY cmake CONFIGURE goes through here, and every one of them ECHOES ITS ARGV FIRST.
//
// WHY (2026-09-19): a question about a shipping Windows release leg -- "is ccache being
// passed as the MSVC compiler launcher?" -- could not be answered from that leg's CI log,
// because `grep -c -- '-DCMAKE'` over its 2475 lines returns 0. This script assembles ~15
// `-D` flags (compiler, toolchain file, macOS floor, reproducibility knobs, the ccache
// launcher) and then invoked cmake without ever saying what it passed, so the single most
// consequential fact about a build was the one thing the log omitted.
//
// Bounded, not noisy: a build configures at most four times (main, the host-tjsc build, and
// the regen re-configure), so this is at most four extra lines next to thousands of compile
// lines. The BUILD steps (`cmake --build`) deliberately still go through run() -- their argv
// is three constant flags and says nothing a reader does not already know.
// A `function`, not a const arrow, ON PURPOSE: test/tjs-bytecode-e2e.test.cjs runs the REAL
// buildHostTjsc by extracting it from this file's source and eval'ing it (rather than
// reimplementing its cmake args, which is how a second copy drifts). That extractor finds
// `function <name>(`, so a helper buildHostTjsc calls has to be declared this way to be
// liftable with it.
// NO DEFAULTED-OBJECT PARAMETER (`opts = {}`), also on purpose and also for the extractor:
// it brace-counts from the first `{` it sees, which a default `{}` in the parameter list
// would be -- the extraction then stops mid-signature and eval'ing it is a SyntaxError.
// Measured, not guessed: that is exactly how this failed once. No caller passes options.
function cmakeConfigure(args) {
  console.error(`build-tjs: cmake configure argv: ${args.join(' ')}`);
  return run('cmake', args);
}

function pinFields(component) {
  const line = fs.readFileSync(path.join(repo, 'engine/PINS.md'), 'utf8')
    .split('\n').find((l) => l.split(/\s+/)[0] === component);
  if (!line) throw new Error(`no PIN for ${component}`);
  return line.split(/\s+/);
}
const pin = (component) => pinFields(component)[1];
const pinSha = (component) => pinFields(component)[2];

// ---- cosmocc toolchain provisioning (CLODE_TJS_TARGET=cosmo) --------------
// The cosmo APE is built with cosmocc, a single self-contained toolchain zip.
// Provision it the SAME shape clode-node.cjs fetches the pinned Node: download →
// sha256-verify against the pin (fail loud) → extract → cache. The download uses
// clode-net's downloadFile/sha256Of (the no-curl seam); the extract is
// libexec/unpack.cjs's in-process zip reader (no host unzip), which runs on the BOOTSTRAP engine
// here and so inflates through its DecompressionStream, not __tjs_zlib_sync (CI run 46018235655).
// Cross-build-safe: only the cosmo target reaches here, and only in the build
// phase. The pin and its ordered, sha-verified mirror list live in
// scripts/cosmocc-pin.cjs (also the source of the CI cache key).
const { COSMOCC_VERSION, COSMOCC_SHA256, COSMOCC_ZIP, COSMOCC_MIRRORS, extractDirName: cosmoccExtractDirName,
  fetchVerified: fetchCosmoccVerified } = require('./cosmocc-pin.cjs');

// cosmocc ships its OWN ar/ranlib (host ranlib can't index cosmo's fat archives —
// see scripts/cosmo.toolchain.cmake). The zip may land them non-exec on some
// hosts/unzip; force +x on the tools the toolchain file invokes. Idempotent.
function ensureCosmoToolsExec(binDir) {
  for (const t of ['cosmoranlib', 'cosmoar', 'cosmocc', 'cosmoc++']) {
    const p = path.join(binDir, t);
    if (fs.existsSync(p)) { try { fs.chmodSync(p, 0o755); } catch { /* best effort */ } }
  }
}

// Return the cosmocc bin dir (what scripts/cosmo.toolchain.cmake reads as
// CLODE_COSMOCC). Honors an explicit CLODE_COSMOCC install; otherwise fetches +
// verifies + extracts into the clode cache (CLODE_CACHE or ~/.cache/clode).
async function provisionCosmocc() {
  const { downloadFile, sha256Of } = require(path.join(repo, 'libexec/clode-net.cjs'));
  const { extractArchive } = require(path.join(repo, 'libexec/unpack.cjs'));

  const explicit = process.env.CLODE_COSMOCC;
  if (explicit && fs.existsSync(path.join(explicit, 'cosmocc'))) {
    ensureCosmoToolsExec(explicit);
    console.log(`cosmo: using CLODE_COSMOCC=${explicit}`);
    return explicit;
  }

  const cacheRoot = process.env.CLODE_CACHE || path.join(os.homedir(), '.cache', 'clode');
  // The extracted tree is keyed by the pinned SHA, not the version alone: it is never
  // re-verified on reuse, so its NAME has to say which verified zip it came from. A re-pin
  // of the same version lands in a new directory instead of reusing the old bytes.
  const dir = path.join(cacheRoot, 'cosmocc', cosmoccExtractDirName());
  const binDir = path.join(dir, 'bin');
  if (fs.existsSync(path.join(binDir, 'cosmocc'))) {
    ensureCosmoToolsExec(binDir);
    console.log(`cosmo: cosmocc ${COSMOCC_VERSION} already provisioned at ${binDir}`);
    return binDir;
  }

  const zip = path.join(cacheRoot, 'cosmocc', COSMOCC_ZIP);
  fs.mkdirSync(path.dirname(zip), { recursive: true });
  if (!fs.existsSync(zip)) {
    // 441MB. Each mirror is verified against the pin before the final name exists.
    await fetchCosmoccVerified({ mirrors: COSMOCC_MIRRORS, sha256: COSMOCC_SHA256, dest: zip, downloadFile, sha256Of });
  }
  // Re-verified even when it came from a cache: a restored zip is trusted no more than a mirror.
  const got = sha256Of(zip);
  if (got !== COSMOCC_SHA256) {
    fs.rmSync(zip, { force: true });
    throw new Error(`cosmo: ${COSMOCC_ZIP} sha mismatch (expected ${COSMOCC_SHA256}, got ${got}) — refusing to use it`);
  }
  // Extract beside, then rename: an interrupted extraction must never leave a dir whose
  // bin/cosmocc exists (the reuse test above) over a partial tree.
  const staging = `${dir}.partial`;
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true });
  await extractArchive(zip, staging);
  if (!fs.existsSync(path.join(staging, 'bin', 'cosmocc'))) {
    throw new Error(`cosmo: extraction of ${zip} did not produce bin/cosmocc (in ${staging})`);
  }
  fs.rmSync(dir, { recursive: true, force: true });
  fs.renameSync(staging, dir);
  ensureCosmoToolsExec(binDir);
  console.log(`cosmo: cosmocc ${COSMOCC_VERSION} provisioned at ${binDir}`);
  return binDir;
}

// Apply the two NAMED cosmo patches. They are deliberately NOT prefixed
// txiki-/quickjs-ng-, so orderedPatches()'s auto-apply globs skip them: they are
// cosmo-only. Both are __COSMOPOLITAN__-guarded (behavior-neutral for other
// targets) but still edit CMakeLists/source, so they must never touch the
// default legs. libuv-cosmo.patch is based at deps/libuv (a submodule) — applied
// THERE; libwebsockets-cosmo.patch is based at deps/libwebsockets (a submodule,
// fixes lws sha-1.c's BYTE_ORDER macros so the WebSocket accept-hash check works
// under cosmo — see the patch header); libtjs-cosmo.patch is based at the txiki
// root (src/*).
// libuv's cosmo platform files are SOURCE FILES the build copies in (engine/cosmo/libuv/), not new-file hunks of
// libuv-cosmo.patch: as hunks, every edit to cosmo.c meant hand-recounting the `@@ -0,0 +1,N @@` header (2026-12-13,
// three functions added, the count fixed by hand). Returns the paths it wrote, relative to the libuv tree.
const COSMO_LIBUV_OVERLAY = path.join(repo, 'engine', 'cosmo', 'libuv');
function copyCosmoOverlay(libuvDir, overlay = COSMO_LIBUV_OVERLAY) {
  const wrote = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(overlay, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.name.startsWith('._')) continue;   // AppleDouble sidecars on the NFS dev mount
      if (e.isDirectory()) { walk(r); continue; }
      fs.mkdirSync(path.dirname(path.join(libuvDir, r)), { recursive: true });
      fs.copyFileSync(path.join(overlay, r), path.join(libuvDir, r));
      wrote.push(r);
    }
  };
  walk('');
  return wrote.sort();
}

// Every patch is applied through here: its hunks are first held to scripts/patch-hunks.cjs (each must match where it
// says, or in exactly one place), so a bump that moves a file cannot slide a hunk into another function's look-alike.
const { assertHunksUnambiguous } = require('./patch-hunks.cjs');
function gitApply(tree, patchFile) {
  assertHunksUnambiguous(patchFile, tree);
  run('git', ['-C', tree, 'apply', patchFile]);
}

function applyCosmoPatches(dir) {
  // The cosmo patches: engine/patches/cosmo/ (applied by this leg alone, after the families every leg applies).
  const cosmoPatches = path.join(repo, 'engine', 'patches', 'cosmo');
  gitApply(path.join(dir, 'deps/libuv'), path.join(cosmoPatches, 'libuv-cosmo.patch'));
  console.log('patch libuv-cosmo.patch: applied (deps/libuv)');
  console.log(`cosmo libuv overlay: ${copyCosmoOverlay(path.join(dir, 'deps/libuv')).join(', ')} (deps/libuv)`);
  gitApply(path.join(dir, 'deps/libwebsockets'), path.join(cosmoPatches, 'libwebsockets-cosmo.patch'));
  console.log('patch libwebsockets-cosmo.patch: applied (deps/libwebsockets)');
  gitApply(dir, path.join(cosmoPatches, 'libtjs-cosmo.patch'));
  console.log('patch libtjs-cosmo.patch: applied');
}

// txiki.js's OWN dependency patches (its patches/: mbedtls-*.patch for deps/mbedtls, lws-*.patch for
// deps/libwebsockets), applied by US, in the source phase, instead of by txiki's CMakeLists at configure time.
//
// WHY. From v26.11.0 txiki's CMakeLists applies them itself (tjs_apply_patches: `git -C deps/<x> apply --check`, then
// `--reverse --check`, at cmake configure). A VM leg builds its source tree on the runner and rsyncs it into the guest,
// where deps/* are not git repositories, so `git -C deps/mbedtls apply --check` asks about the ENCLOSING tree, both
// checks fail, and configure dies "Patch neither applies nor is already applied: mbedtls-quic.patch" (CI run
// 49426923331: midnightbsd job 152141828221, netbsd-sparc job 152141828346). Two appliers also meant the source tree
// the source phase hands over was not the tree that was compiled.
//
// BY CONSTRUCTION. Which patches go where is read from txiki's own tjs_apply_patches(...) calls (the same calls this
// then removes), so a prefix txiki adds is applied here, not lost; a txiki.js/patches/ file that no call claims is refused.
// Order: txiki's (each call's prefix, sorted names, calls in file order), and AFTER every patch and fixup of ours and
// the cosmo leg's, which is where configure time put them, so the patched tree is byte-identical to the one the darwin
// build compiled before this moved (measured 2026-12-14: 14302 files hashed, the same sha256 for all but CMakeLists.txt,
// whose two calls this comments out).
// Their content is pinned with the checkout (engine/PINS.md's sha, and resetCheckoutToPristine), so the engine recipe
// already covers them.
const TXIKI_APPLY_PATCHES_CALL = /^tjs_apply_patches\("\$\{CMAKE_CURRENT_SOURCE_DIR\}\/([^"]+)" "([^"]+)"\)[ \t]*$/gm;
function txikiOwnPatchPlan(dir) {
  const cm = fs.readFileSync(path.join(dir, 'CMakeLists.txt'), 'utf8');
  const calls = [...cm.matchAll(TXIKI_APPLY_PATCHES_CALL)].map((m) => ({ line: m[0], dir: m[1], prefix: m[2] }));
  const all = fs.existsSync(path.join(dir, 'patches'))
    ? fs.readdirSync(path.join(dir, 'patches')).filter((n) => n.endsWith('.patch') && !n.startsWith('._')) : [];
  const plan = calls.map((c) => ({ ...c, patches: all.filter((n) => n.startsWith(c.prefix)).sort() }));
  const claimed = new Set(plan.flatMap((c) => c.patches));
  const orphans = all.filter((n) => !claimed.has(n));
  if (orphans.length) {
    throw new Error(`txiki patches: ${orphans.join(', ')} in txiki.js/patches/ named by no tjs_apply_patches(...) call in its `
      + 'CMakeLists.txt; re-derive applyTxikiOwnPatches for this pin');
  }
  return plan;
}
function applyTxikiOwnPatches(dir) {
  const plan = txikiOwnPatchPlan(dir);
  if (!plan.length) {
    console.log('txiki patches: txiki.js applies none of its own (no tjs_apply_patches call)');
    return;
  }
  let cm = fs.readFileSync(path.join(dir, 'CMakeLists.txt'), 'utf8');
  for (const c of plan) {
    for (const p of c.patches) {
      gitApply(path.join(dir, c.dir), path.join(dir, 'patches', p));
      console.log(`txiki patch ${p}: applied (${c.dir})`);
    }
    // the configure-time applier for this prefix goes: the tree already carries its patches
    cm = cm.split(c.line).join(`# clode: ${c.line} -- applied in the source phase by scripts/build-tjs.cjs `
      + '(applyTxikiOwnPatches): a guest\'s deps/* are not git repositories');
  }
  fs.writeFileSync(path.join(dir, 'CMakeLists.txt'), cm);
  console.log(`fixup txiki-configure-patches: removed ${plan.length} tjs_apply_patches call(s)`);
  assertNoConfigureTimePatching(dir);
}
// THE GUARD: a configure step that patches the tree is refused at the source phase, on every leg, darwin included,
// so the next one is a red local build and not a red VM guest.
function assertNoConfigureTimePatching(dir) {
  // the applier's own definition may stay (nothing calls it); a call, or a `git apply` anywhere else, may not
  const cm = fs.readFileSync(path.join(dir, 'CMakeLists.txt'), 'utf8')
    .replace(/^function\(tjs_apply_patches[\s\S]*?^endfunction\(\)/m, '');
  const live = cm.split('\n').filter((l) => !/^\s*#/.test(l)
    && (/^\s*tjs_apply_patches\s*\(/.test(l) || /\b(GIT_EXECUTABLE|git)\b.*\sapply\b/.test(l)));
  if (live.length) {
    throw new Error(`txiki.js's CMakeLists.txt still patches the tree at configure time:\n  ${live.join('\n  ')}\n`
      + 'every patch is applied in the source phase (applyTxikiOwnPatches), since a VM guest\'s deps/* are not git repositories');
  }
}

// Is this a real checkout, or the husk of a reaped one? A directory can survive
// while its contents do not — measured on macOS, where a /var/folders vendor tree
// came back with directories intact but CMakeLists.txt and .git GONE. An
// existsSync on the DIRECTORY passes on that husk, and the failure then surfaces
// somewhere confusing and much later (a `git rev-parse` in a non-repo, or a patch
// that will not apply). Test for load-bearing CONTENT instead.
function checkoutIsIntact(dir) {
  return fs.existsSync(path.join(dir, '.git')) && fs.existsSync(path.join(dir, 'CMakeLists.txt'));
}

function ensureCheckout(name, url) {
  const dir = path.join(vendor, name);
  if (fs.existsSync(dir) && !checkoutIsIntact(dir)) {
    // Remove the husk rather than cloning over it: git refuses a non-empty target,
    // and a partial tree is worth nothing anyway.
    console.log(`${name}: checkout at ${dir} is missing .git/CMakeLists.txt (reaped?) — re-cloning`);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(vendor, { recursive: true });
    run('git', ['clone', '--recurse-submodules', '--depth', '1', '--branch', pin(name), url, dir]);
  }
  // The tag must still mean what PINS.md recorded (a moved tag or a stale
  // local checkout fails loudly — provenance gate for the from-pins CI flow).
  const head = runOut('git', ['-C', dir, 'rev-parse', 'HEAD']);
  if (head !== pinSha(name)) {
    throw new Error(`${name}: checkout HEAD ${head} != PINS.md sha ${pinSha(name)} (tag ${pin(name)})`);
  }
  // Return PRISTINE source: applyPatches mutates the tree in place with no
  // rollback, so a killed/failed prior build leaves it partially patched and
  // poisons the next build. Reset here so every build starts clean (reentrancy).
  resetCheckoutToPristine(dir, { run });
  return dir;
}

// THE application order: engine/patch-order.cjs (TXIKI_PATCH_ORDER, orderedPatches), one copy.
const { orderedPatches } = require('../engine/patch-order.cjs');

// Apply every patch UNCONDITIONALLY: a plain `git apply` onto the (pristine, in
// TXIKI_PATCH_ORDER) tree. No reverse-check, no content-presence fallback — a
// patch that does not apply is a real error (a stale patch or a moved pin), and
// it fails loud. This assumes a FRESH checkout of the pin; do not point it at an
// already-patched tree (see BACKLOG "build-working-dir isolation": copy from
// pristine, never reset in place).
function applyPatches(dir, prefix) {
  for (const p of orderedPatches(prefix)) {
    gitApply(dir, path.join(patches, p));
    console.log(`patch ${p}: applied`);
  }
}

// ---- source fixups: known upstream portability bugs, fixed at the exact
// line with content verification. Recipe-workaround tier (like -Wno-error
// and the WASM/mimalloc knobs) — patches/ is frozen this phase; each fixup
// is an upstream candidate queued for the Q3 batch. They run in the SOURCE
// phase so every leg builds the identical tree.
function fixupLwsDragonflySoPriority(dir) {
  // libwebsockets skips SO_PRIORITY (a Linux-only sockopt) on every BSD
  // EXCEPT DragonFly: the exclusion list in unix-sockets.c names FreeBSD/
  // NetBSD/OpenBSD/sun/Haiku/... but misses __DragonFly__, so the DragonFly
  // build dies on the undeclared constant (matrix dispatch #5, 2026-07-10;
  // lws upstream candidate — their own comment says "the BSDs don't have
  // SO_PRIORITY").
  // lws treats "the BSDs" specially in FOUR compiled guard sites but its
  // lists miss __DragonFly__ everywhere: unix-sockets.c has two NEGATIVE
  // exclusion lists (SOL_TCP NODELAY branch + the SO_PRIORITY block), two
  // POSITIVE lists (the tcp_proto declaration + the keepalive skip-tuning
  // block), and dir-notify.c gates its kqueue backend on a positive
  // single-line #elif. Fix EVERY __NetBSD__ guard line lacking a DragonFly
  // sibling — the first-occurrence version of this fixup patched one block
  // and left the rest broken (dispatch #6 lesson).
  const f = path.join(dir, 'deps/libwebsockets/lib/plat/unix/unix-sockets.c');
  const lines = fs.readFileSync(f, 'utf8').split('\n');
  const isGuard = (l) => /^\s*!?defined\(__NetBSD__\) (&&|\|\|) \\$/.test(l);
  if (!lines.some(isGuard)) {
    throw new Error('fixup lws-dragonfly-guards: anchor not found (lws changed under the pin — re-derive the fixup)');
  }
  let applied = 0;
  const out = [];
  for (const l of lines) {
    if (isGuard(l) && !(out.length && out[out.length - 1].includes('__DragonFly__'))) {
      out.push(l.replace('__NetBSD__', '__DragonFly__'));
      applied++;
    }
    out.push(l);
  }
  if (applied) fs.writeFileSync(f, out.join('\n'));

  // dir-notify.c: kqueue #elif (DragonFly has kqueue like its siblings).
  const f2 = path.join(dir, 'deps/libwebsockets/lib/misc/dir-notify/dir-notify.c');
  const src2 = fs.readFileSync(f2, 'utf8');
  const kq = '#elif defined(__APPLE__) || defined(__FreeBSD__) || defined(__NetBSD__) || defined(__OpenBSD__)';
  if (src2.includes(kq)) {
    fs.writeFileSync(f2, src2.replace(kq, kq.replace('defined(__NetBSD__)', 'defined(__NetBSD__) || defined(__DragonFly__)')));
    applied++;
  } else if (!src2.includes('__DragonFly__')) {
    throw new Error('fixup lws-dragonfly-guards: dir-notify anchor not found (lws changed under the pin — re-derive the fixup)');
  }

  // libwebsockets.h: the BSD list that pulls in <sys/socket.h> +
  // <netinet/in.h> — without it every sockaddr_* in the lws headers is an
  // incomplete type on DragonFly (dispatch #8, 2026-07-10).
  const f3 = path.join(dir, 'deps/libwebsockets/include/libwebsockets.h');
  const src3 = fs.readFileSync(f3, 'utf8');
  const inc = '#if defined(__NetBSD__) || defined(__FreeBSD__) || defined(__QNX__) || defined(__OpenBSD__) || defined(__NuttX__)';
  if (src3.includes(inc)) {
    fs.writeFileSync(f3, src3.replace(inc, inc.replace('defined(__NetBSD__)', 'defined(__NetBSD__) || defined(__DragonFly__)')));
    applied++;
  } else if (!src3.includes('__DragonFly__')) {
    throw new Error('fixup lws-dragonfly-guards: libwebsockets.h anchor not found (lws changed under the pin — re-derive the fixup)');
  }

  if (applied) {
    console.log(`fixup lws-dragonfly-guards: applied (${applied} site(s))`);
  } else {
    console.log('fixup lws-dragonfly-guards: already applied');
  }
}

function fixupLwsIpv6PrefGuard(dir) {
  // lws's IPV6_PREFER_PUBLIC_ADDR block tests defined(IPV6_PREFER_SRC_PUBLIC)
  // but then CALLS setsockopt with IPV6_ADDR_PREFERENCES — illumos defines
  // the former and not the latter (it has IPV6_SRC_PREFERENCES instead), so
  // OmniOS dies on the mismatch (dispatch #6, 2026-07-10). Make the guard
  // test what the code uses; platform-neutral (a no-op wherever both macros
  // exist). lws upstream candidate.
  const f = path.join(dir, 'deps/libwebsockets/lib/plat/unix/unix-sockets.c');
  const src = fs.readFileSync(f, 'utf8');
  const bad = '#if defined(LWS_WITH_IPV6) && defined(IPV6_PREFER_SRC_PUBLIC)';
  const good = '#if defined(LWS_WITH_IPV6) && defined(IPV6_PREFER_SRC_PUBLIC) && defined(IPV6_ADDR_PREFERENCES)';
  if (src.includes(good)) {
    console.log('fixup lws-ipv6-pref-guard: already applied');
    return;
  }
  if (!src.includes(bad)) {
    throw new Error('fixup lws-ipv6-pref-guard: anchor not found (lws changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src.replace(bad, good));
  console.log('fixup lws-ipv6-pref-guard: applied');
}

function fixupQjsSunosB64(dir) {
  // Solaris system headers declare b64_encode/b64_decode with different
  // signatures; quickjs.c's file-local (static) codec of the same name is a
  // conflicting-types compile error there (dispatch #6, 2026-07-10). Rename
  // ours via macro under __sun — quickjs-ng upstream candidate.
  const f = path.join(dir, 'deps/quickjs/quickjs.c');
  const src = fs.readFileSync(f, 'utf8');
  if (src.includes('qjs__b64_encode')) {
    console.log('fixup qjs-sunos-b64: already applied');
    return;
  }
  const anchor = '#include "cutils.h"\n';
  if (!src.includes(anchor)) {
    throw new Error('fixup qjs-sunos-b64: anchor not found (quickjs changed under the pin — re-derive the fixup)');
  }
  const guard = '#if defined(__sun)\n/* Solaris headers declare b64_encode/b64_decode (other signatures);\n   rename quickjs\'s file-local codec to dodge the clash. */\n#define b64_encode qjs__b64_encode\n#define b64_decode qjs__b64_decode\n#endif\n';
  fs.writeFileSync(f, src.replace(anchor, guard + anchor));
  console.log('fixup qjs-sunos-b64: applied');
}

function fixupMemMallocHOpenbsd(dir) {
  // txiki's src/mem.c falls through to #include <malloc.h> on every platform
  // that is not mimalloc/Apple — OpenBSD removed malloc.h entirely and
  // DragonFly never ships one (dispatch #11 exposed DragonFly once its lws
  // walls fell; stdlib.h is malloc's home on both, and malloc_usable_size
  // does not exist there — the usable-size helper already returns 0 on the
  // #else branch). Matrix dispatches #5/#11, 2026-07-10; txiki upstream
  // candidate.
  const f = path.join(dir, 'src/mem.c');
  const src = fs.readFileSync(f, 'utf8');
  const good = '#elif !defined(__OpenBSD__) && !defined(__DragonFly__)\n#include <malloc.h>\n#endif';
  if (src.includes(good)) {
    console.log('fixup mem-malloc-h-openbsd: already applied');
    return;
  }
  // Upgrade path: an earlier run of this fixup wrote the OpenBSD-only guard.
  const v1 = '#elif !defined(__OpenBSD__)\n#include <malloc.h>\n#endif';
  const anchor = '#else\n#include <malloc.h>\n#endif';
  if (src.includes(v1)) {
    fs.writeFileSync(f, src.replace(v1, good));
  } else if (src.includes(anchor)) {
    fs.writeFileSync(f, src.replace(anchor, good));
  } else {
    throw new Error('fixup mem-malloc-h-openbsd: anchor not found (mem.c changed under the pin — re-derive the fixup)');
  }
  console.log('fixup mem-malloc-h-openbsd: applied');
}

function fixupMimallocBuildBanner(dir) {
  // REPRODUCIBILITY, not portability — the only fixup here that is not about making some
  // platform compile. mimalloc's verbose banner prints `(built on %s, %s)` with __DATE__
  // and __TIME__, macros the preprocessor evaluates FRESH on every invocation. That made
  // options.c.o differ between any two compiles, which made the linked engine differ, which
  // made the whole engine non-byte-reproducible on every leg. It was the SOLE cause: ld64's
  // LC_UUID is a content hash, not a per-link nonce, so once this object stops moving the
  // binary (UUID and ad-hoc code signature included) stops moving too — measured, not
  // assumed (phase 4c3 review, 2026-09-19).
  //
  // Epoch zero rather than a real timestamp: the banner is diagnostic text nothing parses,
  // and "Jan  1 1970, 00:00:00" reads unmistakably as "deliberately redacted" to whoever
  // runs `MIMALLOC_VERBOSE=1` and wonders. A compile flag (-Wno-builtin-macro-redefined
  // -D__DATE__=... -D__TIME__=...) does the same job on gcc/clang and NOT on MSVC, which
  // two Windows legs use; editing the source is one implementation for all 42 legs.
  const f = path.join(dir, 'deps/mimalloc/src/options.c');
  const src = fs.readFileSync(f, 'utf8');
  // The replacement text may NOT name the macros it replaces, not even in a comment: the
  // sweep in test/tjs-reproducible-engine.test.cjs greps the whole patched tree for them,
  // and a mention here would keep that sweep permanently red for no reason.
  const fixed = '"Jan  1 1970", "00:00:00" /* clode: epoch-zero literals, for a reproducible engine */';
  if (src.includes(fixed)) {
    console.log('fixup mimalloc-build-banner: already applied');
    return;
  }
  const anchor = '__DATE__, __TIME__';
  if (!src.includes(anchor)) {
    throw new Error('fixup mimalloc-build-banner: anchor not found (mimalloc changed under the pin — '
      + 're-derive the fixup; leaving it unapplied silently un-reproduces every engine build)');
  }
  fs.writeFileSync(f, src.split(anchor).join(fixed));
  console.log('fixup mimalloc-build-banner: applied');
}

function fixupMimallocGitDescribe(dir) {
  // REPRODUCIBILITY, the sibling of fixupMimallocBuildBanner above and a worse defect than
  // it. deps/mimalloc/CMakeLists.txt guards on `EXISTS "${CMAKE_SOURCE_DIR}/.git/index"`
  // and then runs `git describe` through execute_process with NO WORKING_DIRECTORY -- so
  // the existence check asks about the VENDORED tree while the command answers about
  // whatever directory cmake was launched from, which for every build here is the clode
  // checkout. The result is defined into the compile as MI_GIT_DESCRIBE.
  //
  // MEASURED 2026-09-20, from a path-independence double build whose two phases straddled a
  // commit: 371 of 372 objects identical, and options.c.o differing by 87 bytes, carrying
  // `git v0.20260831.1-323-g611c0ab` against `git v0.20260831.1-324-g72097c4`.
  //
  // The consequence is not "one unstable object". It is that the engine's bytes are a
  // function of the BUILDER'S CHECKOUT STATE: every commit to this repo changes them,
  // whether or not it touches an engine source. No engine hash can then be a function of
  // the recipe, the tjs cache can hand back an engine no recipe describes, and
  // rebuild-and-verify attestation is impossible by construction. The `reproducible`
  // verdicts already recorded held only because both of their builds happened to run inside
  // one un-committed window.
  //
  // DISABLING THE BLOCK, not redefining the macro: the define is only APPENDED when the git
  // call succeeds, so there is no value to override -- `-DMI_GIT_DESCRIBE=` on the command
  // line would be silently replaced by mimalloc's own list(APPEND). And a source edit is
  // one implementation for all 42 legs, which is the same argument fixupMimallocBuildBanner
  // records for choosing an edit over a compile flag MSVC does not take.
  const f = path.join(dir, 'deps/mimalloc/CMakeLists.txt');
  const src = fs.readFileSync(f, 'utf8');
  const marker = '# clode: mimalloc-git-describe';
  if (src.includes(marker)) {
    console.log('fixup mimalloc-git-describe: already applied');
    return;
  }
  const anchor = 'if(EXISTS "${CMAKE_SOURCE_DIR}/.git/index")';
  if (!src.includes(anchor)) {
    throw new Error('fixup mimalloc-git-describe: anchor not found (mimalloc changed under the '
      + 'pin — re-derive the fixup; leaving it unapplied makes every engine build a function '
      + "of the builder's git checkout instead of of its own sources)");
  }
  const disabled = [
    `if(FALSE) ${marker}: git describe here answers about cmake's working directory,`,
    "# not about this tree, so MI_GIT_DESCRIBE made the engine depend on the BUILDER's",
    '# checkout state. See fixupMimallocGitDescribe in scripts/build-tjs.cjs.',
  ].join('\n');
  fs.writeFileSync(f, src.split(anchor).join(disabled));
  console.log('fixup mimalloc-git-describe: applied');
}

function fixupLibuvBsdForkSpawn(dir) {
  // The pinned libuv (saghul's fork) uses posix_spawn on EVERY platform;
  // upstream libuv uses it only on macOS. Two BSDs object, each in its own
  // way (matrix dispatches #11/#12, 2026-07-10):
  //   OpenBSD — child-side failure: even `tjs.spawn(["/bin/sh","-c","echo
  //     ok"])` exits a bare 127 with no output.
  //   DragonFly — parent-side EINVAL from uv_spawn on the same probe; prime
  //     suspect is sigfillset()+posix_spawnattr_setsigdefault (the set
  //     includes SIGKILL/SIGSTOP, which a strict sigaction rejects).
  // Forcing posix_spawn_works=0 selects the fork/exec fallback — the
  // battle-tested path upstream libuv uses everywhere off-macOS. The deeper
  // whys are report candidates for the libuv fork.
  // txiki.js v26.11.0's libuv (1.53) sends OpenBSD to fork/exec itself (libuv#5240: its posix_spawn returns 0 for a
  // path that does not exist), so the guard here is DragonFly and Haiku only, inside upstream's non-OpenBSD branch.
  const f = path.join(dir, 'deps/libuv/src/unix/process.c');
  const src = fs.readFileSync(f, 'utf8');
  const marker = '#if defined(__DragonFly__) || defined(__HAIKU__)';
  if (src.includes(marker)) {
    console.log('fixup libuv-bsd-fork-spawn: already applied');
    return;
  }
  const anchor = '#if !defined(__linux__) && !defined(_AIX) && !defined(__PASE__)\n  posix_spawn_works = 1;';
  const guard = `${marker}\n  /* DragonFly/Haiku: the posix_spawn route fails (parent-side EINVAL x2); use the fork/exec fallback path. */\n`
    + '  posix_spawn_works = 0;\n#elif !defined(__linux__) && !defined(_AIX) && !defined(__PASE__)\n  posix_spawn_works = 1;';
  if (!src.includes(anchor)) {
    throw new Error('fixup libuv-bsd-fork-spawn: anchor not found (libuv changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src.replace(anchor, guard));
  console.log('fixup libuv-bsd-fork-spawn: applied');
}

function fixupLibuvSunosDefpath(dir) {
  // Vendored libuv's unix/process.c (execvpe emulation) uses _PATH_DEFPATH
  // and NAME_MAX bare. Solaris' paths.h (gcc fixincludes) lacks
  // _PATH_DEFPATH, and SunOS famously omits NAME_MAX from limits.h (it is
  // filesystem-dependent there). Guarded fallbacks — no-ops everywhere else
  // (musl's own execvp.c, which this code was copied from, carries the same
  // NAME_MAX fallback). Matrix dispatch #5, 2026-07-10; libuv upstream
  // report candidate.
  const f = path.join(dir, 'deps/libuv/src/unix/process.c');
  const src = fs.readFileSync(f, 'utf8');
  const guard = '#ifndef _PATH_DEFPATH\n# define _PATH_DEFPATH "/usr/bin:/bin"\n#endif\n#ifndef NAME_MAX\n# define NAME_MAX 255\n#endif\n';
  // Upstream since libuv a19958c5 "solaris: fix build and test failures, add CI" (v1.53.0, in the txiki.js v26.11.0
  // pins): process.c carries the same two guarded fallbacks itself, under "Some platforms (e.g. Solaris) do not
  // define this in <paths.h>."
  if (src.includes('#ifndef _PATH_DEFPATH\n#define _PATH_DEFPATH "/usr/bin:/bin"\n#endif\n#ifndef NAME_MAX\n#define NAME_MAX 255\n#endif\n')) {
    console.log('fixup libuv-sunos-defpath: already upstream (libuv a19958c5, src/unix/process.c)');
    return;
  }
  if (src.includes('#ifndef _PATH_DEFPATH')) {
    console.log('fixup libuv-sunos-defpath: already applied');
    return;
  }
  const anchor = '#include <paths.h>\n';
  if (!src.includes(anchor)) {
    throw new Error('fixup libuv-sunos-defpath: anchor not found (libuv changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src.replace(anchor, anchor + guard));
  console.log('fixup libuv-sunos-defpath: applied');
}

function fixupPosixSocketSunosMsghdr(dir) {
  // illumos' default headers expose the OLD SysV msghdr (no msg_control/
  // msg_controllen/msg_flags; iovec's iov_base is caddr_t) — txiki's
  // mod_posix-socket.c needs the XPG4v2 struct. The canonical SunOS recipe
  // is _XPG4_2 + __EXTENSIONS__, defined BEFORE any include; scoped to this
  // one TU under __sun (matrix omnios leg, dispatch #7 2026-07-10; txiki
  // upstream candidate). Solaris 11.4 compiled without it — watch that leg
  // for regression and scope to __illumos__ if it objects.
  const f = path.join(dir, 'src/mod_posix-socket.c');
  const src = fs.readFileSync(f, 'utf8');
  if (src.includes('_XPG4_2')) {
    console.log('fixup posix-socket-sunos-msghdr: already applied');
    return;
  }
  const anchor = '#include "private.h"\n';
  if (!src.startsWith(anchor)) {
    throw new Error('fixup posix-socket-sunos-msghdr: anchor not found (mod_posix-socket.c changed under the pin — re-derive the fixup)');
  }
  const guard = '#if defined(__sun)\n/* SunOS: select the XPG4v2 msghdr (msg_control/msg_flags) */\n#define _XPG4_2 1\n#define __EXTENSIONS__ 1\n#endif\n';
  fs.writeFileSync(f, guard + src);
  console.log('fixup posix-socket-sunos-msghdr: applied');
}

function fixupLibuvMidnightbsd(dir) {
  // libuv's CMake OS detection has no idea what "MidnightBSD" is, so it
  // builds WITHOUT the unix platform sources and every uv_* symbol is
  // undefined at link (v0.1.2 tag run, 2026-07-10). MidnightBSD is a
  // FreeBSD fork (its compiler defines __FreeBSD__ too) — teach every
  // FreeBSD-family branch the sibling name. libuv upstream candidate.
  const f = path.join(dir, 'deps/libuv/CMakeLists.txt');
  let src = fs.readFileSync(f, 'utf8');
  if (src.includes('MidnightBSD')) {
    console.log('fixup libuv-midnightbsd: already applied');
    return;
  }
  const subs = [
    ['MATCHES "DragonFly|FreeBSD")', 'MATCHES "DragonFly|FreeBSD|MidnightBSD")'],
    ['MATCHES "DragonFly|FreeBSD|NetBSD|OpenBSD")', 'MATCHES "DragonFly|FreeBSD|MidnightBSD|NetBSD|OpenBSD")'],
    ['MATCHES "FreeBSD")', 'MATCHES "FreeBSD|MidnightBSD")'],
    ['MATCHES "DragonFly|FreeBSD|Linux|NetBSD|OpenBSD")', 'MATCHES "DragonFly|FreeBSD|MidnightBSD|Linux|NetBSD|OpenBSD")'],
  ];
  let hits = 0;
  for (const [from, to] of subs) {
    while (src.includes(from)) { src = src.replace(from, to); hits++; }
  }
  if (!hits) {
    throw new Error('fixup libuv-midnightbsd: no FreeBSD-family branches found (libuv changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src);
  console.log(`fixup libuv-midnightbsd: applied (${hits} branch(es))`);
}

function fixupLwsHaikuMallocUsableSize(dir) {
  // Haiku's libroot EXPORTS malloc_usable_size (so lws's cmake feature
  // check passes and LWS_HAVE_MALLOC_USABLE_SIZE is set) but its malloc.h
  // does NOT declare it -> implicit-declaration under -Werror in
  // lws/core/alloc.c (v0.1.2 tag run, 2026-07-10). Declare it ourselves,
  // Haiku-only. lws/Haiku upstream candidate.
  const f = path.join(dir, 'deps/libwebsockets/lib/core/alloc.c');
  const src = fs.readFileSync(f, 'utf8');
  if (src.includes('__HAIKU__')) {
    console.log('fixup lws-haiku-malloc-usable-size: already applied');
    return;
  }
  const anchor = '#if defined(LWS_HAVE_MALLOC_USABLE_SIZE)\n\n#include <malloc.h>\n';
  if (!src.includes(anchor)) {
    throw new Error('fixup lws-haiku-malloc-usable-size: anchor not found (lws changed under the pin — re-derive the fixup)');
  }
  const decl = '#if defined(__HAIKU__)\n/* libroot exports it; the header does not declare it */\nextern size_t malloc_usable_size(void *ptr);\n#endif\n';
  fs.writeFileSync(f, src.replace(anchor, anchor + decl));
  console.log('fixup lws-haiku-malloc-usable-size: applied');
}

function fixupLwsHaikuDirent(dir) {
  // Haiku's dirent has NO d_type (like SunOS/QNX) and defines no DT_*
  // constants — lws's misc/dir.c already carries a stat-based fallback
  // behind #if defined(__sun) || defined(__QNX__); Haiku joins that list
  // at both guard sites (dry-run #15, 2026-07-10). lws upstream candidate.
  const f = path.join(dir, 'deps/libwebsockets/lib/misc/dir.c');
  const src = fs.readFileSync(f, 'utf8');
  if (src.includes('__HAIKU__')) {
    console.log('fixup lws-haiku-dirent: already applied');
    return;
  }
  const pos = '#if defined(__sun) || defined(__QNX__)';
  const neg = '#if !defined(__sun) && !defined(__QNX__)';
  if (!src.includes(pos) || !src.includes(neg)) {
    throw new Error('fixup lws-haiku-dirent: anchors not found (lws changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src
    .replace(pos, '#if defined(__sun) || defined(__QNX__) || defined(__HAIKU__)')
    .replace(neg, '#if !defined(__sun) && !defined(__QNX__) && !defined(__HAIKU__)'));
  console.log('fixup lws-haiku-dirent: applied');
}

function fixupLwsGetifaddrsPtrCast(dir) {
  // lws's getifaddrs FALLBACK (compiled only where the OS lacks the real
  // one — Haiku) walks ifc_buf with a char* cursor, but Haiku declares
  // ifc_buf with a different pointer type -> "comparison of distinct
  // pointer types" under -Werror (dry-run #16, 2026-07-10). Cast both
  // uses; a no-op where the types already match. lws upstream candidate.
  const f = path.join(dir, 'deps/libwebsockets/lib/misc/getifaddrs.c');
  const src = fs.readFileSync(f, 'utf8');
  const bad = 'for (p = ifconf.ifc_buf; p < ifconf.ifc_buf + ifconf.ifc_len; p += sz) {';
  const good = 'for (p = (char *)ifconf.ifc_buf; p < (char *)ifconf.ifc_buf + ifconf.ifc_len; p += sz) {';
  if (src.includes(good)) {
    console.log('fixup lws-getifaddrs-ptr-cast: already applied');
    return;
  }
  if (!src.includes(bad)) {
    throw new Error('fixup lws-getifaddrs-ptr-cast: anchor not found (lws changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src.replace(bad, good));
  console.log('fixup lws-getifaddrs-ptr-cast: applied');
}

function fixupPosixSocketSockRdm(dir) {
  // txiki's mod_posix-socket.c exposes SOCK_RDM unconditionally; Haiku
  // does not define it (dry-run #17, 2026-07-10). Guard it like the file
  // already guards SOL_PACKET/SOL_NETLINK. txiki upstream candidate.
  const f = path.join(dir, 'src/mod_posix-socket.c');
  const src = fs.readFileSync(f, 'utf8');
  const bad = '    JS_PROT_INT_DEF(SOCK_RDM),\n';
  const good = '#ifdef SOCK_RDM\n    JS_PROT_INT_DEF(SOCK_RDM),\n#endif\n';
  if (src.includes(good)) {
    console.log('fixup posix-socket-sock-rdm: already applied');
    return;
  }
  if (!src.includes(bad)) {
    throw new Error('fixup posix-socket-sock-rdm: anchor not found (mod_posix-socket.c changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src.replace(bad, good));
  console.log('fixup posix-socket-sock-rdm: applied');
}

function fixupLibuvHaikuStdioPipe(dir) {
  // saghul's libuv fork creates child stdio as a SOCK_STREAM socketpair (with
  // SO_SNDBUF/SO_RCVBUF forced to 64KB). On Haiku that socketpair's write
  // flow-control is BROKEN: a BLOCKING write past the ~64KB buffer returns EPIPE
  // ("Broken pipe") instead of blocking, and the peer read gets nothing. So a
  // spawned child that writes > 64KB to its stdout before exiting deadlocks — its
  // write EPIPEs and drops the rest, the parent hangs reading nothing. This first
  // bit when the quaude ext-dep closure grew (9e968b4) and pushed --clode-attest's
  // manifest print past 64KB (64,040 -> 85,696): every Haiku `clode build` then hung
  // in attest and clode's own timeout SIGKILLed it. Root-caused on a local Haiku box
  // (spike/quickjs/qemu/HAIKU-BOX.md): instrumented the child's fwrite (=65536,
  // ferror=1, errno=EPIPE); sh children and tjs-over-a-real-pipe both work; removing
  // just the setsockopt did NOT help — the socketpair itself is the fault. Every
  // platform uses this socketpair; only Haiku's blocks-vs-EPIPEs semantics is wrong
  // (OpenBSD/DragonFly share the fork/exec path and don't deadlock). libuv upstream
  // candidate.
  //
  // Fix: use a real pipe() for the common UNIDIRECTIONAL child stdio
  // (stdin/stdout/stderr); a single pipe cannot serve a bidirectional
  // (UV_READABLE_PIPE && UV_WRITABLE_PIPE) container, so keep the socketpair only
  // there. uv__make_pipe gives fds[0]=read / fds[1]=write, and the caller keeps
  // fds[0] (parent) while the child gets fds[1] — correct for a WRITABLE (stdout/
  // stderr) child; for a READABLE (stdin) child, swap so the child gets the read
  // end. Verified both directions on the box (85KB stdout, no deadlock; a stdin
  // child read all its input).
  const f = path.join(dir, 'deps/libuv/src/unix/process.c');
  const src = fs.readFileSync(f, 'utf8');
  if (src.includes('uv__make_pipe(fds, 0)')) {
    console.log('fixup libuv-haiku-stdio-pipe: already applied');
    return;
  }
  const anchor = '      ret = uv_socketpair(SOCK_STREAM, 0, fds, 0, 0);\n'
    + '\n'
    + '      if (ret == 0)\n'
    + '        for (i = 0; i < 2; i++) {\n'
    + '          uv__process_stdio_bufsize(fds[i], SO_RCVBUF, size);\n'
    + '          uv__process_stdio_bufsize(fds[i], SO_SNDBUF, size);\n'
    + '        }';
  if (!src.includes(anchor)) {
    throw new Error('fixup libuv-haiku-stdio-pipe: anchor not found (libuv changed under the pin — re-derive the fixup)');
  }
  const repl = '#if defined(__HAIKU__)\n'
    + '      /* Haiku SOCK_STREAM socketpair stdio deadlocks (write > 64KB EPIPEs\n'
    + '       * instead of blocking); use a real pipe() for unidirectional stdio,\n'
    + '       * keeping the socketpair only for a bidirectional container. */\n'
    + '      if ((container->flags & (UV_READABLE_PIPE | UV_WRITABLE_PIPE))\n'
    + '          != (UV_READABLE_PIPE | UV_WRITABLE_PIPE)) {\n'
    + '        ret = uv__make_pipe(fds, 0);  /* fds[0]=read, fds[1]=write; child gets fds[1] */\n'
    + '        if (ret == 0 && (container->flags & UV_READABLE_PIPE)) {\n'
    + '          int tmp = fds[0]; fds[0] = fds[1]; fds[1] = tmp;  /* stdin child needs the read end */\n'
    + '        }\n'
    + '        (void) size;\n'
    + '      } else {\n'
    + '        ret = uv_socketpair(SOCK_STREAM, 0, fds, 0, 0);\n'
    + '        if (ret == 0)\n'
    + '          for (i = 0; i < 2; i++) {\n'
    + '            uv__process_stdio_bufsize(fds[i], SO_RCVBUF, size);\n'
    + '            uv__process_stdio_bufsize(fds[i], SO_SNDBUF, size);\n'
    + '          }\n'
    + '      }\n'
    + '#else\n'
    + anchor + '\n'
    + '#endif';
  fs.writeFileSync(f, src.replace(anchor, repl));
  console.log('fixup libuv-haiku-stdio-pipe: applied');
}

function fixupTjsCmakeCxxOnlyForAda(dir) {
  // txiki declares CXX as a project language, but since the ada-ectomy
  // (TJS_USE_ADA=OFF selects the plain-C wurl) nothing C++ compiles — yet
  // cmake still sanity-links clang++, which fails against pre-libc++ SDKs
  // ("ld: library 'c++' not found", darwin floor-walk probe 2, run
  // 29165510612, 2026-07-11). Require CXX only when ada is selected.
  // txiki upstream candidate (also spares the base-gcc BSDs a g++ dep).
  const f = path.join(dir, 'CMakeLists.txt');
  const src = fs.readFileSync(f, 'utf8');
  const cOnly = 'project(tjs LANGUAGES C)';
  const adaLang = 'if(TJS_USE_ADA)\n    enable_language(CXX)\n';
  if (src.includes(cOnly) && src.includes(adaLang)) {
    console.log('fixup tjs-cmake-cxx-only-for-ada: already applied');
    return;
  }
  const projAnchor = 'project(tjs LANGUAGES C CXX)';
  const adaAnchor = 'if(TJS_USE_ADA)\n    add_subdirectory(deps/ada EXCLUDE_FROM_ALL)\n';
  if (!src.includes(projAnchor) || !src.includes(adaAnchor)) {
    throw new Error('fixup tjs-cmake-cxx-only-for-ada: anchor not found (CMakeLists.txt changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src
    .replace(projAnchor, cOnly)
    .replace(adaAnchor, 'if(TJS_USE_ADA)\n    enable_language(CXX)\n    add_subdirectory(deps/ada EXCLUDE_FROM_ALL)\n'));
  console.log('fixup tjs-cmake-cxx-only-for-ada: applied');
}

function fixupLibuvHrtimeOldDarwin(dir) {
  // libuv's uv__hrtime on macOS calls mach_continuous_time() bare — a
  // 10.12+ API, undeclared in older SDK headers (darwin floor walk,
  // 2026-07-11). Deployment floors below 10.12 fall back to
  // mach_absolute_time() (stops during sleep — upstream libuv's own
  // pre-1.45 behavior). __ENVIRONMENT_MAC_OS_X_VERSION_MIN_REQUIRED__ is
  // compiler-predefined from -mmacosx-version-min; no header needed.
  // No-op for every current leg (stock SDKs, modern floors); libuv
  // upstream candidate.
  const f = path.join(dir, 'deps/libuv/src/unix/darwin.c');
  const src = fs.readFileSync(f, 'utf8');
  const bad = '  return mach_continuous_time() * timebase.numer / timebase.denom;\n';
  const good = '#if defined(__ENVIRONMENT_MAC_OS_X_VERSION_MIN_REQUIRED__) && __ENVIRONMENT_MAC_OS_X_VERSION_MIN_REQUIRED__ < 101200\n'
    + '  /* mach_continuous_time() is 10.12+; older deployment floors use\n'
    + "   * mach_absolute_time() (libuv's own pre-1.45 behavior). */\n"
    + '  return mach_absolute_time() * timebase.numer / timebase.denom;\n'
    + '#else\n'
    + '  return mach_continuous_time() * timebase.numer / timebase.denom;\n'
    + '#endif\n';
  if (src.includes('__ENVIRONMENT_MAC_OS_X_VERSION_MIN_REQUIRED__ < 101200')) {
    console.log('fixup libuv-hrtime-old-darwin: already applied');
    return;
  }
  if (!src.includes(bad)) {
    throw new Error('fixup libuv-hrtime-old-darwin: anchor not found (libuv changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src.replace(bad, good));
  console.log('fixup libuv-hrtime-old-darwin: applied');
}

function fixupLibuvStrnlenOldDarwin(dir) {
  // strnlen() reached macOS libc/headers in 10.7; against the 10.6 SDK the
  // declaration is missing (implicit-decl is a hard error in modern clang)
  // and the libSystem stub lacks the symbol; process.c AND getaddrinfo.c
  // call it (darwin floor walk, 2026-07-11). Same shape as the sunos
  // strnlen accommodation libuv already carries in internal.h — and placed
  // right next to it, covering every unix TU. Guarded on BOTH axes: an old
  // SDK (MAX_ALLOWED — no declaration) or an old floor (MIN_REQUIRED —
  // no runtime symbol on the target box). No-op everywhere else; libuv
  // upstream candidate.
  const f = path.join(dir, 'deps/libuv/src/unix/internal.h');
  const src = fs.readFileSync(f, 'utf8');
  const anchor = '#if defined(__sun)\n'
    + '#if !defined(_POSIX_VERSION) || _POSIX_VERSION < 200809L\n'
    + 'size_t strnlen(const char* s, size_t maxlen);\n'
    + '#endif\n'
    + '#endif\n';
  const guard = '#if defined(__APPLE__)\n'
    + '# include <AvailabilityMacros.h>\n'
    + '# if MAC_OS_X_VERSION_MAX_ALLOWED < 1070 || MAC_OS_X_VERSION_MIN_REQUIRED < 1070\n'
    + '/* strnlen() reached macOS libc in 10.7; older SDKs/floors get a local\n'
    + ' * fallback (same accommodation as the __sun one above). */\n'
    + 'static inline size_t uv__strnlen_compat(const char* s, size_t maxlen) {\n'
    + '  size_t i;\n'
    + '  for (i = 0; i < maxlen; i++)\n'
    + '    if (s[i] == 0)\n'
    + '      return i;\n'
    + '  return maxlen;\n'
    + '}\n'
    + '#  define strnlen uv__strnlen_compat\n'
    + '# endif\n'
    + '#endif\n';
  if (src.includes('uv__strnlen_compat')) {
    console.log('fixup libuv-strnlen-old-darwin: already applied');
    return;
  }
  if (!src.includes(anchor)) {
    throw new Error('fixup libuv-strnlen-old-darwin: anchor not found (libuv changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src.replace(anchor, anchor + guard));
  console.log('fixup libuv-strnlen-old-darwin: applied');
}

function fixupLibuvClockGettimeOldDarwin(dir) {
  // clock_gettime()/CLOCK_MONOTONIC/CLOCK_REALTIME are macOS 10.12+; the
  // 10.6 SDK has neither declaration nor symbol (darwin floor walk,
  // 2026-07-11). uv_clock_gettime (core.c) is the one caller compiled on
  // darwin. Emulate: REALTIME via gettimeofday (µs precision), MONOTONIC
  // via Mach absolute time. Guarded on both axes like the strnlen compat;
  // no-op everywhere else; libuv upstream candidate.
  const f = path.join(dir, 'deps/libuv/src/unix/core.c');
  const src = fs.readFileSync(f, 'utf8');
  const anchor = '#include <time.h> /* clock_gettime */\n';
  const guard = '#if defined(__APPLE__)\n'
    + '# include <AvailabilityMacros.h>\n'
    + '# if MAC_OS_X_VERSION_MAX_ALLOWED < 101200 || MAC_OS_X_VERSION_MIN_REQUIRED < 101200\n'
    + '#  include <mach/mach_time.h>\n'
    + '#  include <sys/time.h>\n'
    + '#  ifndef CLOCK_REALTIME\n'
    + '#   define CLOCK_REALTIME 0\n'
    + '#  endif\n'
    + '#  ifndef CLOCK_MONOTONIC\n'
    + '#   define CLOCK_MONOTONIC 6\n'
    + '#  endif\n'
    + '/* clock_gettime() is macOS 10.12+; emulate for older SDKs/floors. */\n'
    + 'static int uv__clock_gettime_compat(int clk, struct timespec* ts) {\n'
    + '  if (clk == CLOCK_REALTIME) {\n'
    + '    struct timeval tv;\n'
    + '    if (gettimeofday(&tv, NULL))\n'
    + '      return -1;\n'
    + '    ts->tv_sec = tv.tv_sec;\n'
    + '    ts->tv_nsec = tv.tv_usec * 1000;\n'
    + '    return 0;\n'
    + '  } else {\n'
    + '    static mach_timebase_info_data_t tb;\n'
    + '    uint64_t t;\n'
    + '    if (tb.denom == 0)\n'
    + '      mach_timebase_info(&tb);\n'
    + '    t = mach_absolute_time() * tb.numer / tb.denom;\n'
    + '    ts->tv_sec = t / 1000000000ULL;\n'
    + '    ts->tv_nsec = t % 1000000000ULL;\n'
    + '    return 0;\n'
    + '  }\n'
    + '}\n'
    + '#  define clock_gettime uv__clock_gettime_compat\n'
    + '# endif\n'
    + '#endif\n';
  if (src.includes('uv__clock_gettime_compat')) {
    console.log('fixup libuv-clock-gettime-old-darwin: already applied');
    return;
  }
  if (!src.includes(anchor)) {
    throw new Error('fixup libuv-clock-gettime-old-darwin: anchor not found (libuv changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src.replace(anchor, anchor + guard));
  console.log('fixup libuv-clock-gettime-old-darwin: applied');
}

function fixupLibuvFsTimesOldDarwin(dir) {
  // The POSIX-2008 file-time APIs libuv's fs.c leans on are late-macOS:
  // utimensat/futimens/UTIME_NOW/UTIME_OMIT are 10.13+, AT_FDCWD/
  // AT_SYMLINK_NOFOLLOW are 10.10+, and pre-10.8 scandir() has the old
  // prototypes (non-const filter, void* comparator) — all hard errors
  // against the 10.6 SDK (darwin floor walk, 2026-07-11). Emulate the
  // timestamp calls on µs-precision utimes()/futimes()/lutimes() (10.5+),
  // resolving UTIME_NOW/UTIME_OMIT via gettimeofday/[lf]stat; cast the
  // scandir callbacks behind an SDK-age guard. No-op everywhere else;
  // libuv upstream candidate (upstream carried exactly these fallbacks in
  // its pre-1.30 era).
  const f = path.join(dir, 'deps/libuv/src/unix/fs.c');
  const src = fs.readFileSync(f, 'utf8');
  const anchor = '#include "internal.h"\n';
  const guard = '#if defined(__APPLE__)\n'
    + '# include <AvailabilityMacros.h>\n'
    + '# if MAC_OS_X_VERSION_MAX_ALLOWED < 101300 || MAC_OS_X_VERSION_MIN_REQUIRED < 101300\n'
    + '#  include <sys/time.h>\n'
    + '#  include <sys/stat.h>\n'
    + '#  include <string.h>\n'
    + '#  ifndef UTIME_NOW\n'
    + '#   define UTIME_NOW -1\n'
    + '#  endif\n'
    + '#  ifndef UTIME_OMIT\n'
    + '#   define UTIME_OMIT -2\n'
    + '#  endif\n'
    + '#  ifndef AT_FDCWD\n'
    + '#   define AT_FDCWD -2\n'
    + '#  endif\n'
    + '#  ifndef AT_SYMLINK_NOFOLLOW\n'
    + '#   define AT_SYMLINK_NOFOLLOW 0x0020\n'
    + '#  endif\n'
    + '/* utimensat()/futimens() are macOS 10.13+; emulate on the µs-precision\n'
    + ' * utimes() family (10.5+), resolving UTIME_NOW/UTIME_OMIT here. */\n'
    + 'static int uv__ts_to_tv_compat(const struct timespec* ts, struct timeval* tv,\n'
    + '                               const struct stat* cur, int is_mtime) {\n'
    + '  if (ts->tv_nsec == UTIME_NOW)\n'
    + '    return gettimeofday(tv, NULL);\n'
    + '  if (ts->tv_nsec == UTIME_OMIT) {\n'
    + '    tv->tv_sec = is_mtime ? cur->st_mtime : cur->st_atime;\n'
    + '    tv->tv_usec = 0;\n'
    + '    return 0;\n'
    + '  }\n'
    + '  tv->tv_sec = ts->tv_sec;\n'
    + '  tv->tv_usec = ts->tv_nsec / 1000;\n'
    + '  return 0;\n'
    + '}\n'
    + 'static int uv__utimensat_compat(int dirfd, const char* path,\n'
    + '                                const struct timespec ts[2], int flags) {\n'
    + '  struct stat cur;\n'
    + '  struct timeval tv[2];\n'
    + '  if (dirfd != AT_FDCWD) {\n'
    + '    errno = ENOSYS;\n'
    + '    return -1;\n'
    + '  }\n'
    + '  memset(&cur, 0, sizeof(cur));\n'
    + '  if (ts[0].tv_nsec == UTIME_OMIT || ts[1].tv_nsec == UTIME_OMIT) {\n'
    + '    int r = (flags & AT_SYMLINK_NOFOLLOW) ? lstat(path, &cur) : stat(path, &cur);\n'
    + '    if (r)\n'
    + '      return r;\n'
    + '  }\n'
    + '  if (uv__ts_to_tv_compat(&ts[0], &tv[0], &cur, 0) ||\n'
    + '      uv__ts_to_tv_compat(&ts[1], &tv[1], &cur, 1))\n'
    + '    return -1;\n'
    + '#if defined(MAC_OS_X_VERSION_MAX_ALLOWED) && MAC_OS_X_VERSION_MAX_ALLOWED < 1050\n'
    + '  /* No lutimes() before 10.5: honest ENOSYS for the nofollow form. */\n'
    + '  if (flags & AT_SYMLINK_NOFOLLOW) {\n'
    + '    errno = ENOSYS;\n'
    + '    return -1;\n'
    + '  }\n'
    + '  return utimes(path, tv);\n'
    + '#else\n'
    + '  return (flags & AT_SYMLINK_NOFOLLOW) ? lutimes(path, tv) : utimes(path, tv);\n'
    + '#endif\n'
    + '}\n'
    + 'static int uv__futimens_compat(int fd, const struct timespec ts[2]) {\n'
    + '  struct stat cur;\n'
    + '  struct timeval tv[2];\n'
    + '  memset(&cur, 0, sizeof(cur));\n'
    + '  if (ts[0].tv_nsec == UTIME_OMIT || ts[1].tv_nsec == UTIME_OMIT)\n'
    + '    if (fstat(fd, &cur))\n'
    + '      return -1;\n'
    + '  if (uv__ts_to_tv_compat(&ts[0], &tv[0], &cur, 0) ||\n'
    + '      uv__ts_to_tv_compat(&ts[1], &tv[1], &cur, 1))\n'
    + '    return -1;\n'
    + '  return futimes(fd, tv);\n'
    + '}\n'
    + '#  define utimensat uv__utimensat_compat\n'
    + '#  define futimens uv__futimens_compat\n'
    + '# endif\n'
    + '#endif\n';
  const scandirOld = '  n = scandir(req->path, &dents, uv__fs_scandir_filter, uv__fs_scandir_sort);\n';
  const scandirNew = '#if defined(__APPLE__) && defined(MAC_OS_X_VERSION_MAX_ALLOWED) && MAC_OS_X_VERSION_MAX_ALLOWED < 1080\n'
    + '  /* pre-10.8 scandir prototypes: non-const filter, void* comparator. */\n'
    + '  n = scandir(req->path, &dents,\n'
    + '              (int (*)(struct dirent*)) uv__fs_scandir_filter,\n'
    + '              (int (*)(const void*, const void*)) uv__fs_scandir_sort);\n'
    + '#else\n'
    + '  n = scandir(req->path, &dents, uv__fs_scandir_filter, uv__fs_scandir_sort);\n'
    + '#endif\n';
  if (src.includes('uv__utimensat_compat')) {
    console.log('fixup libuv-fs-times-old-darwin: already applied');
    return;
  }
  if (!src.includes(anchor) || !src.includes(scandirOld)) {
    throw new Error('fixup libuv-fs-times-old-darwin: anchor not found (libuv changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src.replace(anchor, anchor + guard).replace(scandirOld, scandirNew));
  console.log('fixup libuv-fs-times-old-darwin: applied');
}

function fixupLibuvSpawnCloexecOldDarwin(dir) {
  // libuv's posix_spawn path guards two 10.7+ Apple extensions with a bare
  // #ifdef __APPLE__: POSIX_SPAWN_CLOEXEC_DEFAULT and
  // posix_spawn_file_actions_addinherit_np — both undeclared in the 10.6
  // SDK (darwin floor walk, 2026-07-11). They arrived together and only
  // make sense together (addinherit_np un-cloexecs what CLOEXEC_DEFAULT
  // closed), so guard both on the macro's presence: compiled out against
  // a 10.6 SDK (adddup2 covers every fd; children may inherit stray
  // non-cloexec fds, the pre-10.7 status quo — libuv marks its own fds
  // cloexec at creation), byte-identical on every modern SDK. libuv
  // upstream candidate.
  const f = path.join(dir, 'deps/libuv/src/unix/process.c');
  const src = fs.readFileSync(f, 'utf8');
  const flagsOld = '#ifdef __APPLE__\n  flags |= POSIX_SPAWN_CLOEXEC_DEFAULT;\n#endif\n';
  const flagsNew = '#if defined(__APPLE__) && defined(POSIX_SPAWN_CLOEXEC_DEFAULT)\n  flags |= POSIX_SPAWN_CLOEXEC_DEFAULT;\n#endif\n';
  const inheritOld = '#ifdef __APPLE__\n    if (fd == use_fd)\n        err = posix_spawn_file_actions_addinherit_np(actions, fd);\n    else\n#endif\n';
  const inheritNew = '#if defined(__APPLE__) && defined(POSIX_SPAWN_CLOEXEC_DEFAULT)\n    if (fd == use_fd)\n        err = posix_spawn_file_actions_addinherit_np(actions, fd);\n    else\n#endif\n';
  if (src.includes(flagsNew) && src.includes(inheritNew)) {
    console.log('fixup libuv-spawn-cloexec-old-darwin: already applied');
    return;
  }
  if (!src.includes(flagsOld) || !src.includes(inheritOld)) {
    throw new Error('fixup libuv-spawn-cloexec-old-darwin: anchor not found (libuv changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src.replace(flagsOld, flagsNew).replace(inheritOld, inheritNew));
  console.log('fixup libuv-spawn-cloexec-old-darwin: applied');
}

function fixupLibuvOpenCloexecOldDarwin(dir) {
  // libuv 418f0720 (in since the txiki v26.11.0 bump, 2026-12-15) removed the
  // O_CLOEXEC fallbacks from uv__open_cloexec and uv__fs_mkstemp; O_CLOEXEC
  // is 10.7+, so neither compiles against the 10.6 or 10.4u SDK.
  // Restore the form libuv itself used to carry, and still carries in
  // uv__fs_open: open, then uv__cloexec (FD_CLOEXEC). NEVER define O_CLOEXEC
  // as 0 instead: that compiles, and hands every such descriptor to every
  // child. A kernel older than the flag ignores it silently too, so its
  // modern value is no better. mkostemp is only ever a way to pass the flag,
  // so without the flag uv__fs_mkstemp takes its own mkstemp + uv__cloexec
  // path. Guarded on the macro's presence: where O_CLOEXEC exists the
  // preprocessed code is upstream's. libuv upstream candidate.
  const core = path.join(dir, 'deps/libuv/src/unix/core.c');
  const fsC = path.join(dir, 'deps/libuv/src/unix/fs.c');
  const coreSrc = fs.readFileSync(core, 'utf8');
  const fsSrc = fs.readFileSync(fsC, 'utf8');
  const openOld = '  fd = open(path, flags | O_CLOEXEC);\n  if (fd == -1)\n    return UV__ERR(errno);\n\n  return fd;\n';
  const openNew = '#if defined(O_CLOEXEC)\n'
    + openOld
    + '#else  /* O_CLOEXEC */\n'
    + '  int err;\n\n'
    + '  /* pre-10.7 darwin: no O_CLOEXEC; mark the descriptor after the open. */\n'
    + '  fd = open(path, flags);\n'
    + '  if (fd == -1)\n'
    + '    return UV__ERR(errno);\n\n'
    + '  err = uv__cloexec(fd, 1);\n'
    + '  if (err) {\n'
    + '    uv__close(fd);\n'
    + '    return err;\n'
    + '  }\n\n'
    + '  return fd;\n'
    + '#endif  /* O_CLOEXEC */\n';
  const tempOld = '  if (uv__mkostemp != NULL) {\n    r = uv__mkostemp(path, O_CLOEXEC);\n    goto out;\n  }\n';
  const tempNew = '#if defined(O_CLOEXEC)  /* else: mkstemp + uv__cloexec, below */\n' + tempOld + '#endif\n';
  if (coreSrc.includes(openNew) && fsSrc.includes(tempNew)) {
    console.log('fixup libuv-open-cloexec-old-darwin: already applied');
    return;
  }
  if (!coreSrc.includes(openOld) || !fsSrc.includes(tempOld)) {
    throw new Error('fixup libuv-open-cloexec-old-darwin: anchor not found (libuv changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(core, coreSrc.replace(openOld, openNew));
  fs.writeFileSync(fsC, fsSrc.replace(tempOld, tempNew));
  console.log('fixup libuv-open-cloexec-old-darwin: applied');
}

function fixupLibuvRssOldDarwin(dir) {
  // uv_resident_set_memory reads phys_footprint through TASK_VM_INFO, whose
  // REV1 layout is 10.11+; the old SDKs declare none of it (libuv before
  // 071d26c8 asked TASK_BASIC_INFO for resident_size on every macOS).
  // Same two axes as the hrtime fixup: an SDK without the REV1 count cannot
  // compile the call, and a floor below 10.11 may run on a kernel that
  // refuses it. libuv checks the result only with an assert, which a release
  // build compiles out, so a refused call would return uninitialised stack as
  // the figure. There, the old resident_size. Its known flaw, which the new
  // call fixes, stays on those builds: pages freed with MADV_FREE_REUSABLE
  // keep counting. libuv upstream candidate.
  const f = path.join(dir, 'deps/libuv/src/unix/darwin.c');
  const src = fs.readFileSync(f, 'utf8');
  const cond = '#if !defined(TASK_VM_INFO_REV1_COUNT) || \\\n'
    + '    (defined(__ENVIRONMENT_MAC_OS_X_VERSION_MIN_REQUIRED__) && \\\n'
    + '     __ENVIRONMENT_MAC_OS_X_VERSION_MIN_REQUIRED__ < 101100)\n';
  const edits = [
    ['  task_vm_info_data_t info;\n',
      cond + '  /* TASK_VM_INFO with phys_footprint is 10.11+. */\n  task_basic_info_data_t info;\n'
      + '#else\n  task_vm_info_data_t info;\n#endif\n'],
    ['  count = TASK_VM_INFO_REV1_COUNT;\n  err = task_info(mach_task_self(),\n                  TASK_VM_INFO,\n',
      cond + '  count = TASK_BASIC_INFO_COUNT;\n  err = task_info(mach_task_self(),\n                  TASK_BASIC_INFO,\n'
      + '#else\n  count = TASK_VM_INFO_REV1_COUNT;\n  err = task_info(mach_task_self(),\n                  TASK_VM_INFO,\n#endif\n'],
    ['  *rss = info.phys_footprint;\n',
      cond + '  *rss = info.resident_size;\n#else\n  *rss = info.phys_footprint;\n#endif\n'],
  ];
  if (src.includes('task_basic_info_data_t info;')) {
    console.log('fixup libuv-rss-old-darwin: already applied');
    return;
  }
  let out = src;
  for (const [from, to] of edits) {
    if (out.split(from).length !== 2) {
      throw new Error('fixup libuv-rss-old-darwin: anchor not found (libuv changed under the pin — re-derive the fixup)');
    }
    out = out.replace(from, () => to);
  }
  fs.writeFileSync(f, out);
  console.log('fixup libuv-rss-old-darwin: applied');
}

function fixupTjsStaticAssertOldDarwin(dir) {
  // mod_tls.c (new with txiki v26.11.0) spells a compile-time check
  // static_assert, the C11 <assert.h> macro; old Apple SDKs' <assert.h>
  // predates it, so the line parses as a declaration and errors. The
  // _Static_assert keyword is the compiler's own, whatever the SDK, so the
  // check is kept, not dropped. Apple only, and only where the header left the
  // macro out. txiki upstream candidate.
  const f = path.join(dir, 'src/mod_tls.c');
  const src = fs.readFileSync(f, 'utf8');
  const anchor = '#include <mbedtls/x509_crt.h>\n#include <string.h>\n';
  const guard = '\n#if defined(__APPLE__) && !defined(static_assert)\n'
    + '/* pre-C11 SDK <assert.h>: the keyword is the compiler\'s own. */\n'
    + '#define static_assert _Static_assert\n'
    + '#endif\n';
  if (src.includes('#define static_assert _Static_assert')) {
    console.log('fixup tjs-static-assert-old-darwin: already applied');
    return;
  }
  if (!src.includes(anchor) || !src.includes('#include <assert.h>\n')) {
    throw new Error('fixup tjs-static-assert-old-darwin: anchor not found (mod_tls.c changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src.replace(anchor, anchor + guard));
  console.log('fixup tjs-static-assert-old-darwin: applied');
}

function fixupMbedtlsMsTimeOldDarwin(dir) {
  // mbedtls' mbedtls_ms_time (platform_util.c) calls clock_gettime(
  // CLOCK_MONOTONIC) bare — macOS 10.12+, hard error against the 10.6 SDK
  // (darwin floor walk, 2026-07-11). Same emulation shape as the libuv
  // core.c compat: monotonic ms via Mach absolute time. mbedtls upstream
  // candidate.
  const f = path.join(dir, 'deps/mbedtls/library/platform_util.c');
  const src = fs.readFileSync(f, 'utf8');
  const anchor = '#include "mbedtls/platform_util.h"\n';
  const guard = '#if defined(__APPLE__)\n'
    + '# include <AvailabilityMacros.h>\n'
    + '# if MAC_OS_X_VERSION_MAX_ALLOWED < 101200 || MAC_OS_X_VERSION_MIN_REQUIRED < 101200\n'
    + '#  include <mach/mach_time.h>\n'
    + '#  include <time.h>\n'
    + '#  ifndef CLOCK_MONOTONIC\n'
    + '#   define CLOCK_MONOTONIC 6\n'
    + '#  endif\n'
    + '/* clock_gettime() is macOS 10.12+; emulate the one (monotonic) use in\n'
    + ' * this file via Mach absolute time for older SDKs/floors. */\n'
    + 'static int mbedtls_clock_gettime_compat(int clk, struct timespec* ts) {\n'
    + '  static mach_timebase_info_data_t tb;\n'
    + '  uint64_t t;\n'
    + '  (void) clk;\n'
    + '  if (tb.denom == 0)\n'
    + '    mach_timebase_info(&tb);\n'
    + '  t = mach_absolute_time() * tb.numer / tb.denom;\n'
    + '  ts->tv_sec = t / 1000000000ULL;\n'
    + '  ts->tv_nsec = t % 1000000000ULL;\n'
    + '  return 0;\n'
    + '}\n'
    + '#  define clock_gettime mbedtls_clock_gettime_compat\n'
    + '# endif\n'
    + '#endif\n';
  if (src.includes('mbedtls_clock_gettime_compat')) {
    console.log('fixup mbedtls-ms-time-old-darwin: already applied');
    return;
  }
  if (!src.includes(anchor)) {
    throw new Error('fixup mbedtls-ms-time-old-darwin: anchor not found (mbedtls changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src.replace(anchor, anchor + guard));
  console.log('fixup mbedtls-ms-time-old-darwin: applied');
}

function fixupMbedtlsTls12RsaPss(dir) {
  // EVERY leg (not a portability fixup): the TLS 1.2 client rejected the very signature algorithm it offered.
  // mbedtls 3.6's hybrid ClientHello (TLS 1.2 + 1.3 both on) lists rsa_pss_rsae_sha256/384/512 in
  // signature_algorithms, because TLS 1.3 needs them. A TLS-1.2-only server that picks one for its
  // ServerKeyExchange (RFC 8446 4.2.3 allows it in 1.2) then fails ssl_parse_signature_algorithm's
  // mbedtls_ssl_sig_alg_is_supported(), whose TLS 1.2 table knows only pkcs1/ecdsa hashes, and the client
  // sends a fatal illegal_parameter alert (47). MEASURED 2026-11-20 against www.netbsd.org and cdn.netbsd.org
  // (Fastly, TLS 1.2 only, rsa_pss_rsae_sha256): every fetch and XMLHttpRequest failed with
  // "mbedtls connect -1 5 0", so quaude's WebFetch answered "Network Error" where curl and native fetched the
  // page. The verifier already has the PSS branch (ssl_parse_server_key_exchange, MBEDTLS_X509_RSASSA_PSS_SUPPORT,
  // pk_alg == MBEDTLS_PK_RSASSA_PSS), so the only change is to let an OFFERED rsa_pss_rsae_* through the
  // support check; the offered check right after it still applies. Driven by test/fidelity/webfetch.test.cjs
  // (a TLS-1.2-only local target that signs with rsa_pss_rsae_sha256). mbedtls upstream candidate.
  const f = path.join(dir, 'deps/mbedtls/library/ssl_tls12_client.c');
  const src = fs.readFileSync(f, 'utf8');
  const marker = 'clode: rsa_pss_rsae_* in TLS 1.2';
  // Upstream since mbedtls 3833db7c7 "ssl: narrow TLS 1.2 RSA-PSS handling and add interop coverage" (in the
  // mbedtls txiki.js v26.11.0 pins): ssl_parse_signature_algorithm lets an rsa_pss_rsae_sha256/384/512 that fails
  // mbedtls_ssl_sig_alg_is_supported through "via compatibility exception" (under PSA_WANT_ALG_RSA_PSS), and its
  // offered check still follows. Recognised by that switch AND the offered check before the function's `return 0;`.
  {
    const fn = src.indexOf('static int ssl_parse_signature_algorithm(');
    const fnEnd = fn < 0 ? -1 : src.indexOf('\n    return 0;\n}', fn);
    const body = fnEnd < 0 ? '' : src.slice(fn, fnEnd);
    const support = body.indexOf('    if (!mbedtls_ssl_sig_alg_is_supported(ssl, sig_alg)) {\n        switch (sig_alg) {\n');
    const pss = ['MBEDTLS_TLS1_3_SIG_RSA_PSS_RSAE_SHA256', 'MBEDTLS_TLS1_3_SIG_RSA_PSS_RSAE_SHA384',
      'MBEDTLS_TLS1_3_SIG_RSA_PSS_RSAE_SHA512'].every((c) => body.indexOf(`case ${c}:`, support) > support);
    const offeredAt = body.indexOf('    if (!mbedtls_ssl_sig_alg_is_offered(ssl, sig_alg)) {\n', support);
    if (support >= 0 && pss && offeredAt > body.indexOf('via compatibility exception', support)
        && body.indexOf('via compatibility exception', support) > support) {
      console.log('fixup mbedtls-tls12-rsa-pss: already upstream (mbedtls 3833db7c7, ssl_parse_signature_algorithm)');
      return;
    }
  }
  // The relaxation is safe ONLY because the offered check right after it still refuses a sig_alg the client did not
  // put in its ClientHello. Refuse to build if that check no longer follows (before the function's `return 0;`),
  // applied or not: a reshuffled upstream must be re-derived, never relaxed blind (security review, 2026-11-20).
  const offered = '    if (!mbedtls_ssl_sig_alg_is_offered(ssl, sig_alg)) {\n'
    + '        MBEDTLS_SSL_DEBUG_MSG(1, ("Server used SigAlg value 0x%04x that was not offered", sig_alg));\n'
    + '        return MBEDTLS_SSL_ALERT_MSG_ILLEGAL_PARAMETER;\n'
    + '    }\n';
  const anchor = '    if (!mbedtls_ssl_sig_alg_is_supported(ssl, sig_alg)) {\n';
  const at = src.includes(marker) ? src.indexOf(marker) : src.indexOf(anchor);
  const end = at < 0 ? -1 : src.indexOf('\n    return 0;\n', at);
  if (at < 0 || end < 0 || !src.slice(at, end).includes(offered)) {
    throw new Error('fixup mbedtls-tls12-rsa-pss: the sig_alg offered check no longer follows the support check '
      + '(mbedtls changed under the pin — re-derive the fixup; relaxing the support check is unsafe without it)');
  }
  if (src.includes(marker)) {
    console.log('fixup mbedtls-tls12-rsa-pss: already applied');
    return;
  }
  if (src.split(anchor).length !== 2) {
    throw new Error('fixup mbedtls-tls12-rsa-pss: anchor not found exactly once (mbedtls changed under the pin — re-derive the fixup)');
  }
  const fixed = '    if (!mbedtls_ssl_sig_alg_is_supported(ssl, sig_alg)\n'
    + '#if defined(MBEDTLS_X509_RSASSA_PSS_SUPPORT)\n'
    + `        /* ${marker} (RFC 8446 4.2.3): offered in the hybrid ClientHello,\n`
    + '         * verified by the PSS branch of ssl_parse_server_key_exchange */\n'
    + '        && *pk_alg != MBEDTLS_PK_RSASSA_PSS\n'
    + '#endif\n'
    + '        ) {\n';
  fs.writeFileSync(f, src.replace(anchor, fixed));
  console.log('fixup mbedtls-tls12-rsa-pss: applied');
}

function fixupLibuvUdpSsmOldDarwin(dir) {
  // libuv's source-specific-multicast support (struct ip_mreq_source,
  // IP_ADD_SOURCE_MEMBERSHIP, MCAST_JOIN_SOURCE_GROUP...) is guarded by a
  // platform exclusion list; macOS grew SSM in 10.7, so the 10.6 SDK needs
  // to join it (darwin floor walk, 2026-07-11). Feature-detect via the
  // IP_ADD_SOURCE_MEMBERSHIP macro (netinet/in.h arrives via uv.h before
  // both sites): old-darwin callers get the existing UV_ENOSYS branch,
  // every other platform is byte-identical. Nothing shipped uses SSM.
  // libuv upstream candidate. Applied to BOTH exclusion sites (helpers +
  // caller) via replaceAll-equivalent.
  const f = path.join(dir, 'deps/libuv/src/unix/udp.c');
  const src = fs.readFileSync(f, 'utf8');
  const old = '    !defined(QNX_IOPKT)\n';
  const neu = '    !defined(QNX_IOPKT) &&                                          \\\n'
    + '    (!defined(__APPLE__) || defined(IP_ADD_SOURCE_MEMBERSHIP))\n';
  if (src.includes('IP_ADD_SOURCE_MEMBERSHIP))')) {
    console.log('fixup libuv-udp-ssm-old-darwin: already applied');
    return;
  }
  const count = src.split(old).length - 1;
  if (count !== 2) {
    throw new Error(`fixup libuv-udp-ssm-old-darwin: expected 2 exclusion sites, found ${count} (libuv changed under the pin — re-derive the fixup)`);
  }
  fs.writeFileSync(f, src.split(old).join(neu));
  console.log('fixup libuv-udp-ssm-old-darwin: applied');
}

function fixupLibuvKqueueExceptOldDarwin(dir) {
  // libuv's POLLPRI/OOB kqueue plumbing picks EVFILT_EXCEPT+NOTE_OOB under
  // a bare #ifdef __APPLE__ (libuv/libuv#3947); the 10.6 SDK predates both
  // (darwin floor walk, 2026-07-11). Feature-detect the filter instead:
  // old darwin falls into the existing EV_OOBAND branch, which 10.6's
  // sys/event.h defines (as EV_FLAG1) — the exact path libuv used on macOS
  // before #3947. Both sites (registration + dispatch) swap identically.
  // libuv upstream candidate.
  const f = path.join(dir, 'deps/libuv/src/unix/kqueue.c');
  const src = fs.readFileSync(f, 'utf8');
  const newGuard = '#if defined(__APPLE__) && defined(EVFILT_EXCEPT)\n';
  // kqueue.c has other, unrelated #ifdef __APPLE__ sites — anchor each of
  // the two EVFILT ones on its own distinctive first comment line.
  const regOld = '#ifdef __APPLE__\n      /*\n       * Use EVFILT_EXCEPT+ NOTE_OOB';
  const regNew = newGuard + '      /*\n       * Use EVFILT_EXCEPT+ NOTE_OOB';
  const dispOld = '#ifdef __APPLE__\n      /* Match EVFILT_EXCEPT used above for macOS. */';
  const dispNew = newGuard + '      /* Match EVFILT_EXCEPT used above for macOS. */';
  if (src.includes(newGuard)) {
    console.log('fixup libuv-kqueue-except-old-darwin: already applied');
    return;
  }
  if (!src.includes(regOld) || !src.includes(dispOld)) {
    throw new Error('fixup libuv-kqueue-except-old-darwin: anchor not found (libuv changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src.replace(regOld, regNew).replace(dispOld, dispNew));
  console.log('fixup libuv-kqueue-except-old-darwin: applied');
}

function fixupLwsScandirOldDarwin(dir) {
  // lws' dir scanner passes a const-correct filter to scandir(); pre-10.8
  // macOS declares scandir with a non-const filter (and alphasort with
  // void* args), a hard error under modern clang's
  // -Wincompatible-function-pointer-types (darwin floor walk, 2026-07-11).
  // Same SDK-age cast guard as the libuv fs.c scandir compat. lws upstream
  // candidate.
  const f = path.join(dir, 'deps/libwebsockets/lib/misc/dir.c');
  const src = fs.readFileSync(f, 'utf8');
  const inclAnchor = '#include "private-lib-core.h"\n';
  const incl = '#if defined(__APPLE__)\n#include <AvailabilityMacros.h>\n#endif\n';
  const old = '\tn = scandir((char *)info->dirpath, &namelist, filter, alphasort);\n';
  const neu = '#if defined(__APPLE__) && defined(MAC_OS_X_VERSION_MAX_ALLOWED) && MAC_OS_X_VERSION_MAX_ALLOWED < 1080\n'
    + '\t/* pre-10.8 scandir prototypes: non-const filter, void* comparator. */\n'
    + '\tn = scandir((char *)info->dirpath, &namelist,\n'
    + '\t\t    (int (*)(struct dirent *))filter,\n'
    + '\t\t    (int (*)(const void *, const void *))alphasort);\n'
    + '#else\n'
    + '\tn = scandir((char *)info->dirpath, &namelist, filter, alphasort);\n'
    + '#endif\n';
  if (src.includes('(int (*)(struct dirent *))filter')) {
    console.log('fixup lws-scandir-old-darwin: already applied');
    return;
  }
  if (!src.includes(old) || !src.includes(inclAnchor)) {
    throw new Error('fixup lws-scandir-old-darwin: anchor not found (lws changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src.replace(inclAnchor, inclAnchor + incl).replace(old, neu));
  console.log('fixup lws-scandir-old-darwin: applied');
}

function fixupLibuvTtyKqueueOldDarwin(dir) {
  // On pre-10.6 Darwin (Tiger, kernel major < 10) kqueue ACCEPTS a tty fd at
  // registration (no EINVAL — so libuv's uv__stream_try_select detection decides
  // kqueue is fine) but then mis-signals it readable at runtime, so libuv issues
  // a BLOCKING read() on the tty that never returns → the interactive TUI hangs
  // before drawing a single frame. Confirmed by ktrace on 10.4.11/PPC:
  //   kevent(...) → RET 1;  read(0, ...) → (blocked; only unblocked by SIGKILL)
  // `-p` (socket I/O) is unaffected — only the TTY is broken. Force the proven
  // select() path (a select(2) helper thread) for ttys on those kernels; select
  // polls ttys correctly on old Darwin. Gated on Darwin major < 10 at runtime, so
  // modern Darwin (arm64/x64, major ≥ 10) is a strict no-op. uv__stream_try_select
  // is __APPLE__-only, so the added uname() never runs on Linux. libuv upstream
  // candidate.
  const f = path.join(dir, 'deps/libuv/src/unix/stream.c');
  const src = fs.readFileSync(f, 'utf8');
  const marker = 'CLODE tty-kqueue fixup';
  if (src.includes(marker)) {
    console.log('fixup libuv-tty-kqueue-old-darwin: already applied');
    return;
  }
  const incAnchor = '#include <unistd.h>\n';
  const gateAnchor = '  if (ret == 0 || (events[0].flags & EV_ERROR) == 0 || events[0].data != EINVAL)\n    return 0;\n';
  if (!src.includes(incAnchor) || !src.includes(gateAnchor)) {
    throw new Error('fixup libuv-tty-kqueue-old-darwin: anchor not found (libuv changed under the pin — re-derive the fixup)');
  }
  const gateNew =
    '  if (ret == 0 || (events[0].flags & EV_ERROR) == 0 || events[0].data != EINVAL) {\n' +
    '    /* ' + marker + ': pre-10.6 Darwin (Tiger) mis-signals ttys via kqueue,\n' +
    '       hanging on a blocking read(); force the select() path for ttys there. */\n' +
    '    struct utsname clode_uts;\n' +
    '    if (!(isatty(*fd) && uname(&clode_uts) == 0 && atoi(clode_uts.release) < 10))\n' +
    '      return 0;\n' +
    '  }\n';
  const out = src
    .replace(incAnchor, incAnchor + '#include <sys/utsname.h> /* CLODE tty-kqueue fixup: uname() */\n')
    .replace(gateAnchor, gateNew);
  fs.writeFileSync(f, out);
  console.log('fixup libuv-tty-kqueue-old-darwin: applied');
}

function fixupLibuvPollBackendOldDarwin(dir) {
  // Darwin 8 (Tiger) kqueue DROPS event delivery under the blobulated runtime's fd/
  // filter load: ktrace of a hung ppc quaude shows connect() returning
  // EINPROGRESS, ~12 fds registered, then kevent(nchanges=0, ...) → 0 forever —
  // the socket's write-readiness never arrives. It is systemic, not socket-
  // specific: pipes (tool stdout), child exit, async/threadpool wakeups (DNS,
  // fs, workers), signals and vnode all funnel through uv__io_poll too. So the
  // fix is ONE thing — build libuv's generic poll(2) backend (posix-poll.c,
  // already shipped for AIX/QNX/Cygwin and for our own cosmo leg) instead of
  // kqueue.c — not a per-mechanism osx_select patch, which would leave every
  // other mechanism exposed.
  //
  // Dropping UV_HAVE_KQUEUE is the load-bearing edit, not cosmetics: process.c
  // gates on it (`#ifdef UV_HAVE_KQUEUE ... #else #define UV_USE_SIGCHLD`) and
  // otherwise watches child exit with EVFILT_PROC on loop->backend_fd, which is
  // -1 under posix-poll — every spawned tool would be reaped never. Without it,
  // child exit rides SIGCHLD → signal self-pipe → poll, and async.c falls back
  // to pipe wakeups.
  //
  // TTYs are untouched: stream.c's uv__stream_osx_select select()-thread path
  // (plus fixupLibuvTtyKqueueOldDarwin, which forces it for ttys on Darwin < 10)
  // already works on Tiger, and the loop only ever watches its socketpair.
  //
  // ACCEPTED LOSS: uv_fs_event → UV_ENOSYS (no-fsevents.c). posix-poll has no
  // fs-event implementation and there is no portable POSIX primitive. Nothing in
  // the product reaches it — node-shim's fs.watch/watchFile are EventEmitter
  // stubs that never call tjs.watch (modules/fs.cjs:718-742, characterized by
  // test/node-shim-fs-watch.test.cjs), no fs.watch call exists in libexec/ or
  // scripts/stage0.mjs, and the shipping cosmo leg already builds no-fsevents.c. Engine-
  // level tjs.watch() throws on these two legs; both are no-exec, so no CI job
  // executes it. That ENOSYS is a RUNTIME behavior, separate from a LINK-time
  // hazard fixed by edit (6) below: core.c unconditionally calls the internal
  // uv__fs_event() io-callback (never invoked in practice, since uv_fs_event_init
  // always fails first — but still referenced), and internal.h's UNREACHABLE()
  // stub for it only compiles in when __APPLE__ is undefined. Dropping kqueue.c
  // (the only real definition) without widening that guard leaves the symbol
  // undefined at link time on Apple.
  //
  // These edits are UNCONDITIONAL and inert: everything is guarded on
  // CLODE_DARWIN_POLL, which only the darwin-poll legs define (build-tjs passes
  // -DCLODE_DARWIN_POLL=ON from CLODE_TJS_DARWIN_POLL=1). Every shipping leg —
  // darwin-x64 (10.6 floor, proven on real Mavericks), darwin-arm64, and all
  // non-darwin legs — compiles byte-identically. libuv upstream candidate.
  //
  // The "already applied" gate keys on edit (7)'s marker (the LAST edit this
  // function makes — see that edit, below, for what it does and why), not
  // edit (1)'s — edit (1)'s target text (the CMakeLists.txt option block)
  // starts with the very anchor it matches on, so re-running edit (1) alone
  // against an already-patched tree would silently double-apply rather than
  // no-op. Gating on the last edit means a half-applied tree (crashed
  // between edits) is NEVER reported as "already applied": either every edit's
  // anchor is still pristine (full re-apply proceeds) or an earlier edit already
  // landed and its OWN anchor is gone, which throws loudly on retry — both
  // acceptable outcomes; silently reporting success on a half-patched tree is
  // the one outcome the fixup contract forbids.
  const internalHF = path.join(dir, 'deps/libuv/src/unix/internal.h');
  const pollCF = path.join(dir, 'deps/libuv/src/unix/posix-poll.c');
  const pollSelectMarker = 'static int uv__clode_poll_select(struct pollfd* fds, nfds_t nfds, int timeout)';
  if (fs.readFileSync(pollCF, 'utf8').includes(pollSelectMarker)) {
    console.log('fixup libuv-poll-backend-old-darwin: already applied');
    return;
  }
  // (1) The option + a GLOBAL compile definition. It must be global, not a
  // uv_defines entry: it changes uv_loop_t's layout via UV_PLATFORM_LOOP_FIELDS,
  // so libuv and txiki TUs must agree or the ABI silently mismatches. Placed
  // right after project() so every target here and in deps/libuv (added at
  // :252) inherits the directory property. Anchored on the POST-fixup project()
  // line (`fixupTjsCmakeCxxOnlyForAda`, which runs earlier in the list, already
  // rewrote it from upstream's "C CXX" down to "C") since fixups run in order
  // against the tree as previously modified, not against pristine upstream.
  const tjsCmakeF = path.join(dir, 'CMakeLists.txt');
  const tjsCmake = fs.readFileSync(tjsCmakeF, 'utf8');
  const projAnchor = 'project(tjs LANGUAGES C)\n';
  if (!tjsCmake.includes(projAnchor)) {
    throw new Error('fixup libuv-poll-backend-old-darwin: project() anchor not found (txiki changed under the pin — re-derive the fixup)');
  }
  const optionBlock = projAnchor
    + '\n# CLODE: old-Darwin (10.4 floor) builds libuv\'s generic poll(2) backend —\n'
    + '# Darwin 8 kqueue drops events under load. Global by necessity: it changes\n'
    + '# uv_loop_t\'s layout, so libuv and txiki TUs must agree.\n'
    + 'option(CLODE_DARWIN_POLL "Use libuv\'s generic poll(2) event backend instead of kqueue (old Darwin)" OFF)\n'
    + 'if(CLODE_DARWIN_POLL)\n'
    + '    add_compile_definitions(CLODE_DARWIN_POLL)\n'
    + 'endif()\n';
  fs.writeFileSync(tjsCmakeF, tjsCmake.replace(projAnchor, optionBlock));

  // (2) libuv's source lists: kqueue.c out, posix-poll.c + no-fsevents.c in.
  // The BSD-family branch is anchored with "MidnightBSD|" already threaded in —
  // `fixupLibuvMidnightbsd` runs earlier in the list and already widened this
  // exact MATCHES clause, so the tree this fixup sees is post-that-edit, not
  // pristine upstream.
  const uvCmakeF = path.join(dir, 'deps/libuv/CMakeLists.txt');
  const uvCmake = fs.readFileSync(uvCmakeF, 'utf8');
  const bsdOld = 'if(APPLE OR CMAKE_SYSTEM_NAME MATCHES "DragonFly|FreeBSD|MidnightBSD|NetBSD|OpenBSD")\n'
    + '  list(APPEND uv_sources src/unix/bsd-ifaddrs.c src/unix/kqueue.c)\n'
    + 'endif()\n';
  const bsdNew = 'if(APPLE OR CMAKE_SYSTEM_NAME MATCHES "DragonFly|FreeBSD|MidnightBSD|NetBSD|OpenBSD")\n'
    + '  list(APPEND uv_sources src/unix/bsd-ifaddrs.c)\n'
    + '  if(NOT CLODE_DARWIN_POLL)\n'
    + '    list(APPEND uv_sources src/unix/kqueue.c)\n'
    + '  endif()\n'
    + 'endif()\n';
  const appleOld = 'if(APPLE)\n'
    + '  list(APPEND uv_defines _DARWIN_UNLIMITED_SELECT=1 _DARWIN_USE_64_BIT_INODE=1)\n'
    + '  list(APPEND uv_sources\n'
    + '       src/unix/darwin-proctitle.c\n'
    + '       src/unix/darwin.c\n'
    + '       src/unix/fsevents.c)\n'
    + 'endif()\n';
  const appleNew = 'if(APPLE)\n'
    + '  list(APPEND uv_defines _DARWIN_UNLIMITED_SELECT=1 _DARWIN_USE_64_BIT_INODE=1)\n'
    + '  list(APPEND uv_sources\n'
    + '       src/unix/darwin-proctitle.c\n'
    + '       src/unix/darwin.c)\n'
    + '  if(CLODE_DARWIN_POLL)\n'
    + '    list(APPEND uv_sources src/unix/posix-poll.c src/unix/no-fsevents.c)\n'
    + '  else()\n'
    + '    list(APPEND uv_sources src/unix/fsevents.c)\n'
    + '  endif()\n'
    + 'endif()\n';
  if (!uvCmake.includes(bsdOld) || !uvCmake.includes(appleOld)) {
    throw new Error('fixup libuv-poll-backend-old-darwin: source-list anchor not found (libuv changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(uvCmakeF,
    uvCmake.replace(bsdOld, bsdNew).replace(appleOld, appleNew));

  // (3) darwin.h: no UV_HAVE_KQUEUE, plus posix-poll's loop fields.
  const darwinHF = path.join(dir, 'deps/libuv/include/uv/darwin.h');
  const darwinH = fs.readFileSync(darwinHF, 'utf8');
  const kqOld = '#define UV_HAVE_KQUEUE 1\n';
  const kqNew = '#if !defined(CLODE_DARWIN_POLL)\n#define UV_HAVE_KQUEUE 1\n#endif\n';
  const fieldsOld = '  struct uv__queue cf_signals;                                                \\\n';
  const fieldsNew = fieldsOld + '  UV_CLODE_DARWIN_POLL_FIELDS\n';
  const fieldsDecl = '#if defined(CLODE_DARWIN_POLL)\n'
    + '/* posix-poll.c\'s loop state (uv/posix.h\'s fields); the cf_* fsevents fields\n'
    + '   above stay declared and unused. */\n'
    + '# include <poll.h>\n'
    + '# define UV_CLODE_DARWIN_POLL_FIELDS                                          \\\n'
    + '  struct pollfd* poll_fds;                                                    \\\n'
    + '  size_t poll_fds_used;                                                       \\\n'
    + '  size_t poll_fds_size;                                                       \\\n'
    + '  unsigned char poll_fds_iterating;\n'
    + '#else\n'
    + '# define UV_CLODE_DARWIN_POLL_FIELDS\n'
    + '#endif\n\n';
  const platAnchor = '#define UV_PLATFORM_LOOP_FIELDS                                               \\\n';
  if (!darwinH.includes(kqOld) || !darwinH.includes(fieldsOld) || !darwinH.includes(platAnchor)) {
    throw new Error('fixup libuv-poll-backend-old-darwin: darwin.h anchor not found (libuv changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(darwinHF, darwinH
    .replace(platAnchor, fieldsDecl + platAnchor)
    .replace(fieldsOld, fieldsNew)
    .replace(kqOld, kqNew));

  // (4) darwin.c: posix-poll.c supplies both platform hooks; darwin.c's call
  // uv__kqueue_init / uv__fsevents_loop_delete, neither of which is compiled.
  const darwinCF = path.join(dir, 'deps/libuv/src/unix/darwin.c');
  const darwinC = fs.readFileSync(darwinCF, 'utf8');
  const hooksOld = 'int uv__platform_loop_init(uv_loop_t* loop) {\n'
    + '  loop->cf_state = NULL;\n'
    + '\n'
    + '  if (uv__kqueue_init(loop))\n'
    + '    return UV__ERR(errno);\n'
    + '\n'
    + '  return 0;\n'
    + '}\n'
    + '\n'
    + '\n'
    + 'void uv__platform_loop_delete(uv_loop_t* loop) {\n'
    + '  uv__fsevents_loop_delete(loop);\n'
    + '}\n';
  const hooksNew = '#if !defined(CLODE_DARWIN_POLL)\n' + hooksOld + '#endif\n';
  if (!darwinC.includes(hooksOld)) {
    throw new Error('fixup libuv-poll-backend-old-darwin: darwin.c platform-hook anchor not found (libuv changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(darwinCF, darwinC.replace(hooksOld, hooksNew));

  // (5) internal.h: EVFILT_USER async wakeups kevent on loop->backend_fd, which
  // posix-poll leaves at -1. Already 0 under the 10.4 SDK (EVFILT_USER is 10.6+),
  // but a modern-SDK poll build (the arm64 validation engine) needs it forced.
  // (internalHF is declared above, by the already-applied gate.)
  const internalH = fs.readFileSync(internalHF, 'utf8');
  const evOld = '#if defined(EVFILT_USER) && defined(NOTE_TRIGGER)\n';
  const evNew = '#if defined(EVFILT_USER) && defined(NOTE_TRIGGER) && !defined(CLODE_DARWIN_POLL)\n';
  if (!internalH.includes(evOld)) {
    throw new Error('fixup libuv-poll-backend-old-darwin: internal.h EVFILT_USER anchor not found (libuv changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(internalHF, internalH.replace(evOld, evNew));

  // (6) internal.h: widen the uv__fs_event() UNREACHABLE() shim's guard so it
  // also compiles in under CLODE_DARWIN_POLL. Without this, dropping kqueue.c
  // (edit 2) removes the ONLY definition of uv__fs_event in the tree, but
  // core.c's UV__FS_EVENT case (core.o is always linked) still calls it — the
  // ON build fails at LINK time (undefined symbol uv__fs_event), not merely at
  // runtime. no-fsevents.c supplies uv_fs_event_init/start/stop and
  // uv__fs_event_close (the public API, already ENOSYS'd — see the ACCEPTED
  // LOSS note above) but NOT this internal io-callback symbol. Read fresh:
  // edit (5) just wrote this file.
  const internalH2 = fs.readFileSync(internalHF, 'utf8');
  const fsEvOld = '#if !defined(__APPLE__) &&                                                    \\\n'
    + '    !defined(__DragonFly__) &&                                                \\\n'
    + '    !defined(__FreeBSD__) &&                                                  \\\n'
    + '    !defined(__NetBSD__) &&                                                   \\\n'
    + '    !defined(__OpenBSD__)\n'
    + '#define uv__fs_event(loop, w, events) UNREACHABLE()\n'
    + '#endif\n';
  const fsEvNew = '#if (!defined(__APPLE__) || defined(CLODE_DARWIN_POLL)) &&                    \\\n'
    + '    !defined(__DragonFly__) &&                                                \\\n'
    + '    !defined(__FreeBSD__) &&                                                  \\\n'
    + '    !defined(__NetBSD__) &&                                                   \\\n'
    + '    !defined(__OpenBSD__)\n'
    + '#define uv__fs_event(loop, w, events) UNREACHABLE()\n'
    + '#endif\n';
  if (!internalH2.includes(fsEvOld)) {
    throw new Error('fixup libuv-poll-backend-old-darwin: internal.h uv__fs_event anchor not found (libuv changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(internalHF, internalH2.replace(fsEvOld, fsEvNew));

  // (7) posix-poll.c: swap poll(2) for select(2) inside uv__io_poll's wait
  // call. Edits (1)-(6) get libuv building posix-poll.c on Tiger at all, but
  // Apple's poll(2) is ITSELF documented broken from Mac OS X 10.3 through
  // 10.8 (fixed in 10.9, broken again in 10.12) — see
  // https://daniel.haxx.se/blog/2016/10/11/poll-on-mac-10-12-is-broken/,
  // which is why curl's configure probes for exactly this and falls back to
  // select(2). Tiger (10.4, our floor) sits inside that broken range: under
  // the blobulated runtime's real fd load (~31 fds — tool pipes, the TLS socket,
  // threadpool wakeups, the signal self-pipe), 28 timers were scheduled and
  // only 13 ever fired, with the process parked in poll() — no sockets in
  // flight, every threadpool worker idle, nothing pending. Sending SIGINT (a
  // signal the app handles, so it causes EINTR) released the loop and it made
  // progress; the very same engine fires timers millisecond-exact when
  // nothing else is registered. This is Apple's poll(2) losing wakeups under
  // load, not a libuv or clode bug, and select(2) is unimpaired across that
  // whole range — hence this edit, gated the same as (1)-(6).
  //
  // uv__clode_poll_select preserves poll()'s exact return contract (>0 =
  // number of pollfd entries with revents set, 0 = timed out, -1/errno on
  // error) so uv__io_poll's surrounding retry loop (its EINTR/abort() handling
  // right below the call this replaces) needs no other change. See the
  // function's own doc comment (written into posix-poll.c) for the EBADF and
  // FD_SETSIZE edge cases.
  const pollC = fs.readFileSync(pollCF, 'utf8');
  const pollIncludesOld = '#include <errno.h>\n#include <unistd.h>\n';
  const pollIncludesNew = pollIncludesOld
    + '\n#if defined(CLODE_DARWIN_POLL)\n'
    + '/* select(2) needs <sys/select.h> (fd_set/FD_SET/FD_ISSET/select) and\n'
    + '   <fcntl.h> (fcntl/F_GETFD, used only for the EBADF -> POLLNVAL\n'
    + '   translation in uv__clode_poll_select below); neither is pulled in by\n'
    + '   the includes above. */\n'
    + '# include <sys/select.h>\n'
    + '# include <fcntl.h>\n'
    + '#endif\n';
  const ioPollFnAnchor = 'void uv__io_poll(uv_loop_t* loop, int timeout) {\n';
  const pollCallOld = '    nfds = poll(loop->poll_fds, (nfds_t)loop->poll_fds_used, timeout);\n';
  const pollCallNew = '#if defined(CLODE_DARWIN_POLL)\n'
    + '    nfds = uv__clode_poll_select(loop->poll_fds, (nfds_t)loop->poll_fds_used, timeout);\n'
    + '#else\n'
    + '    nfds = poll(loop->poll_fds, (nfds_t)loop->poll_fds_used, timeout);\n'
    + '#endif\n';
  if (!pollC.includes(pollIncludesOld) || !pollC.includes(ioPollFnAnchor) || !pollC.includes(pollCallOld)) {
    throw new Error('fixup libuv-poll-backend-old-darwin: posix-poll.c anchor not found (libuv changed under the pin — re-derive the fixup)');
  }
  const pollSelectHelper = '#if defined(CLODE_DARWIN_POLL)\n'
    + '/* Apple\'s poll(2) is documented broken on Mac OS X 10.3 through 10.8\n'
    + ' * (fixed in 10.9, broken again in 10.12) -- see\n'
    + ' * https://daniel.haxx.se/blog/2016/10/11/poll-on-mac-10-12-is-broken/,\n'
    + ' * which is why curl\'s configure probes for exactly this and falls back\n'
    + ' * to select(2). Tiger (10.4, our floor) sits inside that broken range:\n'
    + ' * under the blobulated runtime\'s real fd load (~31 fds), 28 timers were\n'
    + ' * scheduled and only 13 ever fired, with the process parked in poll() --\n'
    + ' * no sockets in flight, every threadpool worker idle, nothing pending.\n'
    + ' * Sending SIGINT (a signal the app handles, so it causes EINTR) released\n'
    + ' * the loop and it made progress; the very same engine fires timers\n'
    + ' * millisecond-exact when nothing else is registered. This wraps select(2)\n'
    + ' * -- unimpaired across that whole range -- behind poll()\'s exact return\n'
    + ' * contract (>0 = number of pollfd entries with revents set, 0 = timed\n'
    + ' * out, -1/errno on error) so uv__io_poll below needs no other change.\n'
    + ' *\n'
    + ' * LATENT LIMITATION: omitting exceptfds (see the comment further down)\n'
    + ' * means a watcher requesting UV_PRIORITIZED (POLLPRI, out-of-band TCP\n'
    + ' * data) can never fire under this path -- select(2) has no equivalent\n'
    + ' * signal. Nothing in txiki requests UV_PRIORITIZED today, so this is\n'
    + ' * dormant, not a live bug; a future caller that adds it would need a\n'
    + ' * real fix here, not just a comment update.\n'
    + ' *\n'
    + ' * Two real poll(2) calls remain elsewhere in this CLODE_DARWIN_POLL\n'
    + ' * build even though uv__io_poll\'s wait now goes through select(2): the\n'
    + ' * FD_SETSIZE bailout a few lines down (falls back to poll() rather than\n'
    + ' * corrupting an fd_set it cannot represent) and uv__io_check_fd() below,\n'
    + ' * a single fd / 0-timeout probe outside the hot wait path that poll()\n'
    + ' * handles correctly regardless of the 10.3-10.8 breakage (that bug is in\n'
    + ' * poll()\'s WAIT behavior under concurrent load, not its per-call return\n'
    + ' * value on an isolated, non-blocking check).\n'
    + ' */\n'
    + 'static int uv__clode_poll_select(struct pollfd* fds, nfds_t nfds, int timeout) {\n'
    + '  fd_set readfds;\n'
    + '  fd_set writefds;\n'
    + '  struct timeval tv;\n'
    + '  struct timeval* tvp;\n'
    + '  nfds_t i;\n'
    + '  int fd;\n'
    + '  int maxfd;\n'
    + '  int rv;\n'
    + '  int bad;\n'
    + '  int count;\n'
    + '\n'
    + '  FD_ZERO(&readfds);\n'
    + '  FD_ZERO(&writefds);\n'
    + '  maxfd = -1;\n'
    + '\n'
    + '  for (i = 0; i < nfds; i++) {\n'
    + '    fds[i].revents = 0;\n'
    + '\n'
    + '    fd = fds[i].fd;\n'
    + '    if (fd < 0)\n'
    + '      continue;\n'
    + '\n'
    + '    /* select()\'s fd_set is a fixed-size bitmap indexed by fd number; an\n'
    + '     * fd >= FD_SETSIZE cannot be represented (FD_SET on it is undefined\n'
    + '     * behavior -- classically an out-of-bounds write on the bitmap). Our\n'
    + '     * loops run ~31 fds under the blobulated runtime\'s load (the measured\n'
    + '     * symptom this helper exists to fix), so this branch is unreachable\n'
    + '     * in practice; fall back to the real poll() for this one call rather\n'
    + '     * than corrupting memory or silently dropping the fd.\n'
    + '     */\n'
    + '    if (fd >= FD_SETSIZE)\n'
    + '      return poll(fds, nfds, timeout);\n'
    + '\n'
    + '    if (fds[i].events & POLLIN)\n'
    + '      FD_SET(fd, &readfds);\n'
    + '    if (fds[i].events & POLLOUT)\n'
    + '      FD_SET(fd, &writefds);\n'
    + '    if (fd > maxfd)\n'
    + '      maxfd = fd;\n'
    + '  }\n'
    + '\n'
    + '  if (timeout < 0) {\n'
    + '    tvp = NULL;\n'
    + '  } else {\n'
    + '    tv.tv_sec = timeout / 1000;\n'
    + '    tv.tv_usec = (timeout % 1000) * 1000;\n'
    + '    tvp = &tv;\n'
    + '  }\n'
    + '\n'
    + '  /* No exceptfds: select()\'s "exceptional condition" on a socket means\n'
    + '   * out-of-band (urgent) data has arrived, not an error -- mapping it to\n'
    + '   * POLLERR would make libuv treat ordinary OOB data as a connection\n'
    + '   * failure. A real socket error already surfaces as readable or\n'
    + '   * writable (the next recv()/send() returns it), so omitting exceptfds\n'
    + '   * loses nothing poll() would have reported here.\n'
    + '   */\n'
    + '  rv = select(maxfd + 1, &readfds, &writefds, NULL, tvp);\n'
    + '\n'
    + '  if (rv == -1) {\n'
    + '    /* Do not retry EINTR here: uv__io_poll\'s caller (below) explicitly\n'
    + '     * checks for EINTR -- our own SIGCHLD/wakeup self-pipe writes rely\n'
    + '     * on it to make progress -- and loops itself. Retrying inside this\n'
    + '     * helper would swallow that signal-driven wakeup.\n'
    + '     */\n'
    + '    if (errno == EINTR)\n'
    + '      return -1;\n'
    + '\n'
    + '    /* poll() reports a closed/invalid fd as POLLNVAL on that ONE entry\n'
    + '     * and still returns a normal count; select() instead fails the\n'
    + '     * WHOLE call with EBADF. uv__io_poll\'s caller abort()s on any -1\n'
    + '     * that is not EINTR, so translate: probe every fd with\n'
    + '     * fcntl(F_GETFD) and mark the bad ones POLLNVAL, matching poll()\'s\n'
    + '     * per-fd contract. Only report EBADF (poll() essentially never\n'
    + '     * does) if none actually turn out bad.\n'
    + '     */\n'
    + '    if (errno == EBADF) {\n'
    + '      bad = 0;\n'
    + '      for (i = 0; i < nfds; i++) {\n'
    + '        fd = fds[i].fd;\n'
    + '        if (fd < 0)\n'
    + '          continue;\n'
    + '        if (fcntl(fd, F_GETFD) == -1 && errno == EBADF) {\n'
    + '          fds[i].revents = POLLNVAL;\n'
    + '          bad++;\n'
    + '        }\n'
    + '      }\n'
    + '      if (bad > 0) {\n'
    + '        errno = 0;\n'
    + '        return bad;\n'
    + '      }\n'
    + '      errno = EBADF;\n'
    + '      return -1;\n'
    + '    }\n'
    + '\n'
    + '    return -1;\n'
    + '  }\n'
    + '\n'
    + '  if (rv == 0)\n'
    + '    return 0;\n'
    + '\n'
    + '  /* Translate the two fd_sets select() filled back into per-fd revents,\n'
    + '   * matching what poll() would have set. */\n'
    + '  count = 0;\n'
    + '  for (i = 0; i < nfds; i++) {\n'
    + '    fd = fds[i].fd;\n'
    + '    if (fd < 0)\n'
    + '      continue;\n'
    + '    if (FD_ISSET(fd, &readfds))\n'
    + '      fds[i].revents |= POLLIN;\n'
    + '    if (FD_ISSET(fd, &writefds))\n'
    + '      fds[i].revents |= POLLOUT;\n'
    + '    if (fds[i].revents != 0)\n'
    + '      count++;\n'
    + '  }\n'
    + '  return count;\n'
    + '}\n'
    + '#endif\n'
    + '\n';
  fs.writeFileSync(pollCF, pollC
    .replace(pollIncludesOld, pollIncludesNew)
    .replace(ioPollFnAnchor, pollSelectHelper + ioPollFnAnchor)
    .replace(pollCallOld, pollCallNew));

  console.log('fixup libuv-poll-backend-old-darwin: applied');
}

function fixupTjsHandleDump(dir) {
  // Diagnostic primitive: __tjs_dump_handles() returns a text list of every
  // live libuv handle (type, fd, active/ref/closing) via uv_walk. For
  // event-loop-idle hangs (main thread parked in kevent) it answers "which fd
  // is the loop waiting on" — the question external tools (sample/lsof) can't.
  // Injected into vm.c: bootstrap_core lives here and TJS_GetRuntime/TJS_GetLoop
  // + uv.h are already in scope, so no CMakeLists/private.h changes. Zero cost
  // unless called. libuv upstream candidate for a general handle-introspection.
  const marker = 'CLODE handle-dump';
  const f = path.join(dir, 'src/vm.c');
  const src = fs.readFileSync(f, 'utf8');
  if (src.includes(marker)) {
    console.log('fixup tjs-handle-dump: already applied');
    return;
  }
  const fnAnchor = 'static void tjs__bootstrap_core(JSContext *ctx, JSValue ns) {';
  const regAnchor = '    tjs__mod_spawn_sync_init(ctx, ns);\n';
  if (!src.includes(fnAnchor) || !src.includes(regAnchor)) {
    throw new Error('fixup tjs-handle-dump: anchor not found (txiki vm.c changed under the pin — re-derive)');
  }
  const cfns =
    '/* ' + marker + ': uv_walk-based live-handle listing for hang diagnosis. */\n' +
    'typedef struct { char *p; int off; int cap; } tjs__clode_hd;\n' +
    'static void tjs__clode_handle_walk_cb(uv_handle_t *h, void *arg) {\n' +
    '    tjs__clode_hd *d = (tjs__clode_hd *)arg;\n' +
    '    if (d->off >= d->cap - 160) return;\n' +
    '    uv_os_fd_t osfd; int fd = -1;\n' +
    '    if (uv_fileno(h, &osfd) == 0) fd = (int)(intptr_t)osfd;\n' +
    '    int n = snprintf(d->p + d->off, (size_t)(d->cap - d->off),\n' +
    '        "%s fd=%d active=%d ref=%d closing=%d\\n",\n' +
    '        uv_handle_type_name(h->type), fd,\n' +
    '        uv_is_active(h) ? 1 : 0, uv_has_ref(h) ? 1 : 0, uv_is_closing(h) ? 1 : 0);\n' +
    '    if (n > 0) d->off += n;\n' +
    '}\n' +
    'static JSValue tjs__clode_dump_handles(JSContext *ctx, JSValueConst this_val,\n' +
    '                                       int argc, JSValueConst *argv) {\n' +
    '    (void)this_val; (void)argc; (void)argv;\n' +
    '    uv_loop_t *loop = TJS_GetLoop(TJS_GetRuntime(ctx));\n' +
    '    char buf[8192]; buf[0] = 0;\n' +
    '    tjs__clode_hd d = { buf, 0, (int)sizeof(buf) };\n' +
    '    uv_walk(loop, tjs__clode_handle_walk_cb, &d);\n' +
    '    return JS_NewString(ctx, buf);\n' +
    '}\n';
  const regBlock =
    regAnchor +
    '    { /* ' + marker + ' */\n' +
    '        JSValue global = JS_GetGlobalObject(ctx);\n' +
    '        JS_DefinePropertyValueStr(ctx, global, "__tjs_dump_handles",\n' +
    '            JS_NewCFunction(ctx, tjs__clode_dump_handles, "__tjs_dump_handles", 0), JS_PROP_C_W_E);\n' +
    '        JS_FreeValue(ctx, global);\n' +
    '    }\n';
  const out = src
    .replace(fnAnchor, cfns + '\n' + fnAnchor)
    .replace(regAnchor, regBlock);
  fs.writeFileSync(f, out);
  console.log('fixup tjs-handle-dump: applied');
}

function fixupHttpclientAsyncDns(dir) {
  // Route every fetch's DNS through uv_getaddrinfo (libuv threadpool — async,
  // non-blocking, kqueue-free on every platform) instead of letting lws resolve
  // the hostname itself. lws's built-in async DNS reads /etc/resolv.conf, lacks
  // robust failover, and on Darwin its response path depends on kqueue
  // readability that is unreliable on old macOS (Tiger) — it parks the event
  // loop forever on a stale/dead nameserver (proven: Tiger login token-exchange
  // hangs, 2 UDP sockets, main thread idle in kevent). We resolve to an IP with
  // uv_getaddrinfo, then hand lws the IP (lws does no DNS). Reuses the patterns
  // already in-tree: lws-utils.c (IP -> cci.address) and mod_dns.c (async cb).
  // ws.c resolves the same way since txiki-connect-next-address.patch (LWS_WITH_SYS_ASYNC_DNS stays enabled
  // for the one name lws still resolves: an environment proxy's). Every address the resolver gives is tried, in its
  // order, while connect() fails (connect-next-address: the struct/finalizer/CONNECTION_ERROR edits below, and that
  // patch's TJSLwsAddrs + tjs__lws_connect_failed). Runs AFTER the txiki patches
  // (anchors on the post-no-origin-header, post-fetch-proxy connect fn). libuv/lws candidate.
  // Through a caller's proxy (txiki-fetch-proxy.patch) the name resolved is the PROXY's
  // (tjs_httpclient_dial_host): a proxy-only network may not resolve the URL's host at all,
  // and the CONNECT names it, so the target is never looked up here.
  //
  // Re-derived 2026-12-14 for txiki.js v26.11.0, whose tjs_httpclient_connect gained (and which every attempt here
  // now carries): the request path from tjs__lws_request_path (f5c03113/ee3f26e5 — it does the "exactly one leading
  // slash" job this fixup used to do itself), the Host header from tjs__lws_format_host, the two h2 quirk flags
  // (NOT upstream's connection pooling, LCCSCF_PIPELINE: with an IP as the address it shared one host's connection with
  // another name on the same IP),
  // and the request timeout measured from h->start_us (httpclient_arm_timer) — set here when the request starts,
  // before the resolve, so one deadline covers the resolve and every address tried. v26.11.0 also replaced the
  // client's `JSValue this_val` self-reference with a TJSHandlePin released by httpclient_teardown (which also drops
  // the lws connection reference), and abort() now closes LWS_TO_KILL_ASYNC; the edits below follow both. Teardown
  // (TJS_FreeRuntime) releases every pin and GCs while a uv_getaddrinfo may still run on the threadpool, so a
  // finalized client orphans its in-flight request (resolve_cb frees it), as ws.c's TJSWsDial does.
  //
  // Pooling with an IP in cci.address: lws keys its pool on the connection's Host (cli_hostname_copy, from cci.host —
  // lib/core-net/client/connect2.c:220-276, vhost.c lws_vhost_active_conns: Host + port + tls, per vhost), not on
  // cci.address, so requests to one origin share a warm connection whichever of its addresses each resolve answered.
  const marker = 'Async DNS: resolve uri->host via uv_getaddrinfo';
  const f = path.join(dir, 'src/httpclient.c');
  const src = fs.readFileSync(f, 'utf8');
  if (src.includes(marker)) {
    console.log('fixup httpclient-async-dns: already applied');
    return;
  }
  const anchor = `/* Parse URL and initiate an lws client connection.  Returns 0 on success. */
static int tjs_httpclient_connect(TJSHttpClient *h) {
    JSContext *ctx = h->ctx;

    lws_parse_uri_t *uri = lws_parse_uri_create(h->url_str);
    if (!uri) {
        return -1;
    }

    bool use_ssl = !strcmp(uri->scheme, "https");

    char full_path[TJS_PATH_MAX];
    tjs__lws_request_path(h->url_str, full_path, sizeof(full_path));

    /* lws emits cci.host verbatim as the Host header; include a non-default
     * port so the server sees the correct authority (RFC 7230 §5.4). */
    char host_hdr[512];
    tjs__lws_format_host(host_hdr, sizeof(host_hdr), uri->scheme, uri->host, uri->port);

    struct lws_context *lws_ctx = tjs__lws_get_context(ctx);
    if (!lws_ctx) {
        lws_parse_uri_destroy(&uri);
        return -1;
    }

    struct lws_client_connect_info cci;
    memset(&cci, 0, sizeof(cci));

    cci.context = lws_ctx;
    cci.address = uri->host;
    cci.port = uri->port;
    cci.path = full_path;
    cci.host = host_hdr;
    /* Do NOT set cci.origin for the generic HTTP client: libwebsockets turns it
     * into a real \`Origin:\` request header on EVERY fetch(), which is a
     * browser/CORS concept that has no place on a server-side HTTP request and
     * makes CORS-guarded APIs reject the call (e.g. api.anthropic.com -> 401
     * "CORS requests are not allowed for this Organization"). host node / other
     * server HTTP clients send no Origin. Leaving it NULL (already zeroed by the
     * memset above) suppresses the header. (WebSocket handshakes, which legitimately
     * use Origin, go through a different path and are unaffected.) */
    cci.origin = NULL;
    /* LCCSCF_PIPELINE opts this connection into lws's client connection pool:
     * requests to the same endpoint (address+port+tls, per vhost) reuse a warm
     * connection instead of a fresh TCP+TLS handshake each time — h1 pipelines
     * sequentially, h2 multiplexes streams. Without it lws also sends
     * "Connection: close" on every request.
     *
     * A streaming (unknown-length) request body is sent chunked, and a
     * keep-alive peer that cannot de-frame a chunked request body would fail to
     * parse the next request on a reused connection (lws itself has no such
     * server-side de-framer). Rather than pool such a connection and evict it
     * afterwards, we keep it out of the pool from the start: no LCCSCF_PIPELINE,
     * so lws gives it its own connection and sends "Connection: close". These
     * requests are rare; for h2 it only means a streaming upload does not
     * multiplex onto a shared connection, a negligible cost.
     *
     * A user "Connection: close" request gets the same treatment: the header
     * itself is never sent (see tjs_httpclient_setrequestheader), so the
     * request's own connection is how it is honored — lws sends
     * "connection: close" on h1, and on h2 the dedicated connection carries no
     * connection header at all (it would be malformed there). */
    cci.ssl_connection = (use_ssl ? LCCSCF_USE_SSL : 0) | h->ssl_flags | LCCSCF_HTTP_NO_FOLLOW_REDIRECT |
                         LCCSCF_H2_QUIRK_OVERFLOWS_TXCR | LCCSCF_H2_QUIRK_NGHTTP2_END_STREAM |
                         (h->streaming || h->conn_close ? 0 : LCCSCF_PIPELINE);
    cci.method = h->method;
    cci.local_protocol_name = TJS_LWS_HTTP_PROTOCOL_NAME;
    cci.userdata = h;
    cci.pwsi = &h->wsi;
    /* host_hdr (above) doubles as the absolute-form request's Host buffer. */
    char abs_path[TJS_PATH_MAX + 300];
    if (!tjs_httpclient_route(h, uri, use_ssl, tjs_httpclient_dial_host(h, uri), &cci, abs_path, sizeof(abs_path), host_hdr, sizeof(host_hdr))) {
        lws_parse_uri_destroy(&uri);
        return -1;
    }

    /* HTTP/3 is handled entirely inside lws: it learns an origin's h3 Alt-Svc
     * from its responses, races QUIC-first on a later cold connect, falls back
     * to TCP if QUIC does not answer, and cools down failed origins itself. We
     * offer only the normal (TCP) ALPN and never force "h3" here. */

    tjs__lws_conn_ref(ctx);

    struct lws *wsi = lws_client_connect_via_info(&cci);

    lws_parse_uri_destroy(&uri);

    if (!wsi) {
        tjs__lws_conn_unref(ctx);
        h->wsi = NULL;
        return -1;
    }

    lws_cancel_service(lws_ctx);

    h->start_us = lws_now_usecs();
    httpclient_arm_timer(h, wsi);

    return 0;
}
`;
  if (!src.includes(anchor)) {
    throw new Error('fixup httpclient-async-dns: anchor not found (txiki httpclient.c changed under the pin — re-derive)');
  }
  const replacement = `/* ${marker} (libuv threadpool — non-
 * blocking and kqueue-free on every platform), then connect lws to the resolved
 * IP.  We do NOT let lws resolve the hostname itself: its built-in async DNS
 * reads /etc/resolv.conf directly, lacks robust failover, and on Darwin its
 * response path depends on kqueue readability that is unreliable on old macOS
 * (Tiger) — it parks the event loop forever on a stale/dead nameserver.
 * Routing every fetch through the OS resolver via uv_getaddrinfo fixes this
 * uniformly.  Mirrors the proven patterns already in-tree: lws-utils.c (IP ->
 * cci.address, keep the name in cci.host for the Host header + SNI) and
 * mod_dns.c (the async uv_getaddrinfo callback form).
 *
 * No connection pooling: with an IP in cci.address, lws's pool (LCCSCF_PIPELINE) matched
 * two names on one IP as one endpoint, so one host's request rode another's TLS session.
 * Each request dials its own connection (see the cci.ssl_connection note below).
 *
 * CLODE (connect-next-address): every address the resolver gave is tried, in its
 * order, while connect() fails (tjs__lws_connect_failed: lws's reason names a
 * connect that was refused, unreachable or timed out, and the attempt had not
 * sent its request), as native Bun's fetch does. lws, handed one IP, gave up on
 * it, so a fetch to localhost (::1 first) of a server on 127.0.0.1 only failed
 * ECONNREFUSED. The request (h->dial) lives as long as the client does
 * (tjs_httpclient_dial_free in the finalizer); the next attempt starts from a
 * job, outside the lws callback. sent: this attempt's request was written
 * (LWS_CALLBACK_CLIENT_APPEND_HANDSHAKE_HEADER fired: lws raises it just before
 * it writes the request), reset as each attempt starts. On Linux a refused
 * connect() arrives as lws's "closed before established" (ci run 48003080581),
 * accepted only while nothing was sent, and reported with
 * tjs__lws_connect_reason's "conn fail: closed before established" wording, so
 * bun-shim answers it ECONNREFUSED as it does darwin's "conn fail: ECONNREFUSED".
 *
 * resolving: uv_getaddrinfo is in flight and the threadpool owns req. The
 * runtime's teardown releases every pin and GCs while a resolve may still run,
 * so a finalized client orphans the request (h = NULL) and
 * tjs_httpclient_resolve_cb frees it. */
typedef struct {
    uv_getaddrinfo_t req;
    JSRuntime *rt;
    TJSHttpClient *h;     /* NULL once orphaned (tjs_httpclient_dial_free while resolving) */
    lws_parse_uri_t *uri; /* kept alive for every attempt */
    char full_path[TJS_PATH_MAX];
    bool use_ssl;
    bool sent; /* this attempt wrote its request */
    bool resolving;
    TJSLwsAddrs addrs;
    char why[128]; /* the last attempt's connect failure */
    int rejoins;   /* times a pooled join lost its leader before this request was written (TJS_HTTP_MAX_REJOINS) */
} TJSHttpConnectReq;

/* A pooled join (LCCSCF_PIPELINE) may queue this request on another request's connection that has not connected yet:
 * lws matches it by Host, port and tls (lws_vhost_active_conns), not by the address. When that leader's connect then
 * fails (localhost: ::1 refused, the server on 127.0.0.1 only), lws closes every request queued on it
 * (close.c __lws_reset_wsi -> lws_close_trans_q_leader, "trans q leader closing"), and because a queued h1 request is
 * already in LRS_H1C_ISSUE_HANDSHAKE2 (connect2.c's ACTIVE_CONNS_QUEUED), an "established" state, it is told
 * LWS_CALLBACK_CLOSED_CLIENT_HTTP (close.c's ccb), not CLIENT_CONNECTION_ERROR, with nothing sent. Such a request dials
 * again, from the address it last tried: on its own, or queued on a connection that does connect. Bounded, so a
 * pathological run of failing leaders cannot loop. */
#define TJS_HTTP_MAX_REJOINS 4

static void tjs_httpclient_mark_sent(TJSHttpClient *h) {
    if (h->dial) {
        ((TJSHttpConnectReq *) h->dial)->sent = true;
    }
}

/* the reason a CLIENT_CONNECTION_ERROR reports: a failed connect named as one (tjs__lws_connect_reason) */
static const char *tjs_httpclient_conn_reason(TJSHttpClient *h, const char *why) {
    return h->dial ? tjs__lws_connect_reason(why, ((TJSHttpConnectReq *) h->dial)->sent) : why;
}

static void tjs_httpclient_dial_destroy(TJSHttpConnectReq *cr) {
    lws_parse_uri_destroy(&cr->uri);
    js_free_rt(cr->rt, cr);
}

static void tjs_httpclient_dial_free(JSRuntime *rt, TJSHttpClient *h) {
    TJSHttpConnectReq *cr = h->dial;
    if (!cr) {
        return;
    }
    h->dial = NULL;
    if (cr->resolving) {
        cr->h = NULL; /* tjs_httpclient_resolve_cb frees it */
        return;
    }
    tjs_httpclient_dial_destroy(cr);
}

/* Deliver a pre-connection failure to JS.  Used when we fail before lws ever
 * produces a wsi (DNS error, or lws_client_connect_via_info() returns NULL), so
 * no lws callback will fire — this mirrors the CLIENT_CONNECTION_ERROR teardown:
 * httpclient_teardown drops the tjs__lws_conn_ref() taken before the async
 * resolve and releases the client's self-pin. msg NULL: already reported
 * (aborted), only the references to drop. */
static void tjs_httpclient_conn_fail(TJSHttpClient *h, const char *msg) {
    h->wsi = NULL;

    if (!h->completed) {
        h->completed = true;
        JSValue args[2];
        args[0] = JS_NewString(h->ctx, "CONNECTION_ERROR");
        args[1] = JS_NewString(h->ctx, msg ? msg : "Connection error");
        maybe_invoke_callback(h, HC_CALLBACK_COMPLETE, 2, args);
    }

    httpclient_teardown(h, NULL);
}

/* Try the addresses left, in order, until lws takes one. lws_client_connect_via_info()
 * returns NULL when it cannot start a connection at all (a v4-only box has no route
 * to an IPv6 address): that moves on at once. A connection lws took and whose
 * connect() then fails comes back through CLIENT_CONNECTION_ERROR, which calls
 * tjs_httpclient_redial_later. AI_ADDRCONFIG is not enough to skip unreachable
 * families (NetBSD counts loopback/link-local IPv6 as "configured" and returns AAAA). */
static void tjs_httpclient_dial(TJSHttpClient *h) {
    TJSHttpConnectReq *cr = h->dial;
    JSContext *ctx = h->ctx;

    struct lws_context *lws_ctx = tjs__lws_get_context(ctx);
    if (!lws_ctx) {
        tjs_httpclient_conn_fail(h, "no lws context");
        return;
    }

    struct lws *wsi = NULL;
    while (!wsi && cr->addrs.next < cr->addrs.count) {
        const char *ip_str = cr->addrs.addr[cr->addrs.next++];

        /* lws emits cci.host verbatim as the Host header; include a non-default
         * port so the server sees the correct authority (RFC 7230 §5.4). */
        char host_hdr[512];
        tjs__lws_format_host(host_hdr, sizeof(host_hdr), cr->uri->scheme, cr->uri->host, cr->uri->port);

        struct lws_client_connect_info cci;
        memset(&cci, 0, sizeof(cci));
        cci.context = lws_ctx;
        cci.address = ip_str;      /* resolved IP — lws does no DNS.  lws copies the
                                    * connect strings into the wsi. */
        cci.port = cr->uri->port;
        cci.path = cr->full_path;
        cci.host = host_hdr;       /* Host header + SNI (lws strips ":port") + pool key keep the hostname */
        /* Do NOT set cci.origin for the generic HTTP client: libwebsockets turns it
         * into a real \`Origin:\` request header on EVERY fetch(), which is a
         * browser/CORS concept that has no place on a server-side HTTP request and
         * makes CORS-guarded APIs reject the call (e.g. api.anthropic.com -> 401
         * "CORS requests are not allowed for this Organization"). host node / other
         * server HTTP clients send no Origin. Leaving it NULL (already zeroed by the
         * memset above) suppresses the header. (WebSocket handshakes, which legitimately
         * use Origin, go through a different path and are unaffected.) */
        cci.origin = NULL;
        /* CLODE: NO LCCSCF_PIPELINE, so every request has a connection of its own (as through txiki.js v26.6.0; lws
         * sends "Connection: close" on h1). Upstream pools here, but this connect hands lws the resolved IP, and lws's
         * pool then matched on it: a fetch to platform.claude.com rode the open TLS session to api.anthropic.com (one
         * IP, a certificate for api.anthropic.com only) and was answered 403, its headers sent to the other host
         * (measured 2026-12-14; test/connect-family-pooled.test.cjs "two names for one address"). Pooling comes back
         * only with a pool keyed on the name (BACKLOG). */
        cci.ssl_connection = (cr->use_ssl ? LCCSCF_USE_SSL : 0) | h->ssl_flags | LCCSCF_HTTP_NO_FOLLOW_REDIRECT |
                             LCCSCF_H2_QUIRK_OVERFLOWS_TXCR | LCCSCF_H2_QUIRK_NGHTTP2_END_STREAM;
        cci.method = h->method;
        cci.local_protocol_name = TJS_LWS_HTTP_PROTOCOL_NAME;
        cci.userdata = h;
        cci.pwsi = &h->wsi;
        /* host_hdr (above) doubles as the absolute-form request's Host buffer. */
        char abs_path[TJS_PATH_MAX + 300];
        if (!tjs_httpclient_route(h, cr->uri, cr->use_ssl, ip_str, &cci, abs_path, sizeof(abs_path), host_hdr, sizeof(host_hdr))) {
            break;
        }

        /* HTTP/3 is handled entirely inside lws: it learns an origin's h3 Alt-Svc
         * from its responses, races QUIC-first on a later cold connect, falls back
         * to TCP if QUIC does not answer, and cools down failed origins itself. We
         * offer only the normal (TCP) ALPN and never force "h3" here. */

        cr->sent = false;
        wsi = lws_client_connect_via_info(&cci);
    }

    if (!wsi) {
        tjs_httpclient_conn_fail(h, cr->why[0] ? cr->why : "Connection failed");
    } else {
        lws_cancel_service(lws_ctx);
        /* one deadline from the request's start (tjs_httpclient_connect), across the resolve and every attempt */
        httpclient_arm_timer(h, wsi);
    }
}

static JSValue tjs_httpclient_dial_job(JSContext *ctx, int argc, JSValue *argv) {
    TJSHttpClient *h = JS_GetOpaque(argv[0], tjs__class_id(ctx, TJS_CLASS_HTTPCLIENT));
    /* pin released: the runtime is tearing down (tjs__release_pins), nothing more to start */
    if (h && h->dial && !JS_IsUndefined(h->pin.obj)) {
        if (h->completed) {
            /* aborted between attempts (tjs_httpclient_abort said so already): only the references to drop */
            tjs_httpclient_conn_fail(h, NULL);
        } else {
            tjs_httpclient_dial(h);
        }
    }
    return JS_UNDEFINED;
}

/* From CLIENT_CONNECTION_ERROR: a connect() that failed, with an address left to try,
 * goes on to it (from a job, not inside lws's callback) instead of failing the fetch.
 * From CLOSED_CLIENT_HTTP (closed): a pooled join whose leader went away before this
 * request was written dials again from the same address (TJS_HTTP_MAX_REJOINS above).
 * The connection reference and the client's self-pin carry over to the next attempt. */
static bool tjs_httpclient_redial_later(TJSHttpClient *h, struct lws *wsi, const char *why, bool closed) {
    TJSHttpConnectReq *cr = h->dial;
    if (!cr || h->completed || JS_IsUndefined(h->pin.obj) || cr->sent) {
        return false;
    }
    if (closed) {
        if (cr->rejoins >= TJS_HTTP_MAX_REJOINS || cr->addrs.next == 0) {
            return false;
        }
        cr->rejoins++;
        cr->addrs.next--;
    } else {
        if (!tjs__lws_connect_failed(why, cr->sent) || cr->addrs.next >= cr->addrs.count) {
            return false;
        }
        lws_strncpy(cr->why, tjs__lws_connect_reason(why, cr->sent), sizeof(cr->why));
    }
    /* detach h from the failed attempt's wsi (and its network wsi), as httpclient_teardown would */
    struct lws *carriers[3] = { h->wsi, wsi, wsi ? lws_get_network_wsi(wsi) : NULL };
    for (size_t i = 0; i < sizeof(carriers) / sizeof(carriers[0]); i++) {
        if (carriers[i] && lws_wsi_user(carriers[i]) == h) {
            lws_set_timer_usecs(carriers[i], LWS_SET_TIMER_USEC_CANCEL);
            lws_set_wsi_user(carriers[i], NULL);
        }
    }
    h->wsi = NULL;
    JSValue arg = JS_DupValue(h->ctx, h->pin.obj);
    CHECK_EQ(JS_EnqueueJob(h->ctx, tjs_httpclient_dial_job, 1, &arg), 0);
    JS_FreeValue(h->ctx, arg);
    return true;
}

static void tjs_httpclient_resolve_cb(uv_getaddrinfo_t *req, int status, struct addrinfo *res) {
    TJSHttpConnectReq *cr = req->data;
    TJSHttpClient *h = cr->h;
    cr->resolving = false;

    if (!h) {
        /* the client was finalized while this resolve ran (tjs_httpclient_dial_free) */
        if (status == 0) {
            uv_freeaddrinfo(res);
        }
        tjs_httpclient_dial_destroy(cr);
        return;
    }

    if (JS_IsUndefined(h->pin.obj)) {
        /* the runtime is tearing down (tjs__release_pins): the finalizer frees cr */
        if (status == 0) {
            uv_freeaddrinfo(res);
        }
        return;
    }

    if (h->completed) {
        /* aborted while resolving (tjs_httpclient_abort said so already): only the references to drop */
        if (status == 0) {
            uv_freeaddrinfo(res);
        }
        tjs_httpclient_conn_fail(h, NULL);
        return;
    }

    if (status != 0) {
        tjs_httpclient_conn_fail(h, uv_strerror(status));
        return;
    }

    tjs__lws_addrs_fill(&cr->addrs, res);
    uv_freeaddrinfo(res);
    tjs_httpclient_dial(h);
}

/* Parse the URL and kick off an async DNS resolve; the callback connects lws.
 * Returns 0 if the resolve was started (the request is now in flight — any
 * failure arrives asynchronously via the completion callback), -1 on an
 * immediate setup failure (the JS caller throws synchronously on -1). */
static int tjs_httpclient_connect(TJSHttpClient *h) {
    JSContext *ctx = h->ctx;

    lws_parse_uri_t *uri = lws_parse_uri_create(h->url_str);
    if (!uri) {
        return -1;
    }

    if (!tjs__lws_get_context(ctx)) {
        lws_parse_uri_destroy(&uri);
        return -1;
    }

    TJSHttpConnectReq *cr = js_mallocz(ctx, sizeof(*cr));
    if (!cr) {
        lws_parse_uri_destroy(&uri);
        return -1;
    }
    cr->rt = JS_GetRuntime(ctx);
    cr->h = h;
    cr->uri = uri;
    cr->use_ssl = !strcmp(uri->scheme, "https");
    /* origin-form path from the URL string itself (exactly one leading slash: "GET /" for a root URL) */
    tjs__lws_request_path(h->url_str, cr->full_path, sizeof(cr->full_path));
    cr->req.data = cr;

    struct addrinfo hints;
    memset(&hints, 0, sizeof(hints));
    hints.ai_family = AF_UNSPEC;
    hints.ai_socktype = SOCK_STREAM;

    /* Ref before the async resolve so the shared lws context stays alive across
     * it; httpclient_teardown (tjs_httpclient_conn_fail on a pre-connection failure,
     * the terminal lws callback once connected) unrefs. */
    tjs__lws_conn_ref(ctx);

    /* the request starts now: its timeout (httpclient_arm_timer) covers the resolve too */
    h->start_us = lws_now_usecs();

    cr->resolving = true;
    int r = uv_getaddrinfo(TJS_GetLoop(TJS_GetRuntime(ctx)), &cr->req, tjs_httpclient_resolve_cb, tjs_httpclient_dial_host(h, uri), NULL, &hints);
    if (r != 0) {
        tjs__lws_conn_unref(ctx);
        lws_parse_uri_destroy(&uri);
        js_free(ctx, cr);
        return -1;
    }
    h->dial = cr;

    return 0;
}`;
  // The client's own hooks for the above (connect-next-address): the request it keeps, freed with it, and
  // CLIENT_CONNECTION_ERROR's move to the next address. Anchored on txiki-fetch-proxy.patch's struct and finalizer.
  const edits = [
    ['    bool proxy_absolute;\n} TJSHttpClient;\n',
      '    bool proxy_absolute;\n'
      + '    /* CLODE (connect-next-address): the TJSHttpConnectReq of fixupHttpclientAsyncDns: the addresses left to try */\n'
      + '    void *dial;\n'
      + '} TJSHttpClient;\n\n'
      + 'static void tjs_httpclient_dial_free(JSRuntime *rt, TJSHttpClient *h);\n'
      + 'static bool tjs_httpclient_redial_later(TJSHttpClient *h, struct lws *wsi, const char *why, bool closed);\n'
      + 'static void tjs_httpclient_mark_sent(TJSHttpClient *h);\n'
      + 'static const char *tjs_httpclient_conn_reason(TJSHttpClient *h, const char *why);\n'],
    // the attempt's request is about to be written (lws raises APPEND_HANDSHAKE_HEADER from
    // lws_generate_client_handshake, just before lws_ssl_capable_write sends it): from here a close is not a failed connect
    ['        case LWS_CALLBACK_CLIENT_APPEND_HANDSHAKE_HEADER: {\n            unsigned char **p = (unsigned char **) in, *end = (*p) + len;\n',
      '        case LWS_CALLBACK_CLIENT_APPEND_HANDSHAKE_HEADER: {\n'
      + '            /* CLODE (connect-next-address): this attempt\'s request is written next; a close after it is not a failed connect */\n'
      + '            tjs_httpclient_mark_sent(h);\n'
      + '            unsigned char **p = (unsigned char **) in, *end = (*p) + len;\n'],
    // the last address's failed connect, named as one (Linux's "closed before established" -> "conn fail: ...")
    ['                    args[1] = JS_NewString(h->ctx, in ? (const char *) in : "Connection error");\n',
      '                    /* CLODE (connect-next-address): a failed connect named as one (tjs__lws_connect_reason) */\n'
      + '                    const char *why = tjs_httpclient_conn_reason(h, (const char *) in);\n'
      + '                    args[1] = JS_NewString(h->ctx, why ? why : "Connection error");\n'],
    ['        js_free_rt(rt, h->proxy_headers);\n        js_free_rt(rt, h);\n',
      '        js_free_rt(rt, h->proxy_headers);\n        tjs_httpclient_dial_free(rt, h);\n        js_free_rt(rt, h);\n'],
    // v26.11.0: the terminal case reports then calls httpclient_teardown (unref + unpin); a redial skips both, so the
    // connection reference and the self-pin carry over to the next attempt
    ['        case LWS_CALLBACK_CLOSED_CLIENT_HTTP:\n        case LWS_CALLBACK_CLIENT_CONNECTION_ERROR: {\n            if (!h->completed) {\n',
      '        case LWS_CALLBACK_CLOSED_CLIENT_HTTP:\n        case LWS_CALLBACK_CLIENT_CONNECTION_ERROR: {\n'
      + '            /* CLODE (connect-next-address): a connect() that failed goes on to the next address, if one is left;\n'
      + '             * a pooled join whose leader went away before this request was written dials again */\n'
      + '            if (tjs_httpclient_redial_later(h, wsi, (const char *) in, reason == LWS_CALLBACK_CLOSED_CLIENT_HTTP)) {\n'
      + '                break;\n'
      + '            }\n'
      + '            if (!h->completed) {\n'],
    // abort() with no connection yet (resolving, or between two addresses) is an abort too: before, it did nothing,
    // and the request went on to answer as if never aborted. (v26.11.0 closes the wsi LWS_TO_KILL_ASYNC.)
    ['        lws_set_timeout(wsi, PENDING_TIMEOUT_USER_OK, LWS_TO_KILL_ASYNC);\n    }\n\n    return JS_UNDEFINED;\n}\n',
      '        lws_set_timeout(wsi, PENDING_TIMEOUT_USER_OK, LWS_TO_KILL_ASYNC);\n'
      + '    } else if (!h->wsi && !h->completed && h->dial) {\n'
      + '        /* CLODE (connect-next-address): no connection yet (resolving, or between two addresses); the resolve\n'
      + '         * callback or the next attempt\'s job sees completed and only drops the references */\n'
      + '        h->completed = true;\n'
      + '        JSValue error = JS_NewString(ctx, "ABORTED");\n'
      + '        maybe_invoke_callback(h, HC_CALLBACK_COMPLETE, 1, &error);\n'
      + '    }\n\n    return JS_UNDEFINED;\n}\n'],
  ];
  let out = src.replace(anchor, () => replacement);
  for (const [from, to] of edits) {
    if (out.split(from).length !== 2) {
      throw new Error(`fixup httpclient-async-dns: anchor not found once: ${JSON.stringify(from.slice(0, 60))} (re-derive)`);
    }
    out = out.replace(from, () => to);
  }
  fs.writeFileSync(f, out);
  console.log('fixup httpclient-async-dns: applied');
}

function fixupLibuvMsgXOldDarwin(dir) {
  // libuv's darwin batch-UDP path calls Apple's private recvmsg_x/
  // sendmsg_x syscalls (~10.10+), declared by its own darwin-syscalls.h
  // unconditionally — the 10.6 libSystem stub lacks the symbols, so the
  // final link dies (darwin floor walk, 2026-07-11). Feature-gate the
  // declarations (UV__DARWIN_HAS_MSG_X) and add that condition to the
  // three mmsg guard sites in udp.c; old floors take the existing
  // single-message fallbacks (UV_ENOSYS branch / plain sendmsg loop /
  // using_recvmmsg=0), every other platform byte-identical. libuv
  // upstream candidate.
  const h = path.join(dir, 'deps/libuv/src/unix/darwin-syscalls.h');
  let hs = fs.readFileSync(h, 'utf8');
  const declOld = 'ssize_t recvmsg_x(int s, const struct mmsghdr* msgp, u_int cnt, int flags);\n'
    + 'ssize_t sendmsg_x(int s, const struct mmsghdr* msgp, u_int cnt, int flags);\n';
  const declNew = '#include <AvailabilityMacros.h>\n'
    + '#if MAC_OS_X_VERSION_MAX_ALLOWED >= 101000 && MAC_OS_X_VERSION_MIN_REQUIRED >= 101000\n'
    + '#define UV__DARWIN_HAS_MSG_X 1\n'
    + 'ssize_t recvmsg_x(int s, const struct mmsghdr* msgp, u_int cnt, int flags);\n'
    + 'ssize_t sendmsg_x(int s, const struct mmsghdr* msgp, u_int cnt, int flags);\n'
    + '#endif\n';
  const f = path.join(dir, 'deps/libuv/src/unix/udp.c');
  let src = fs.readFileSync(f, 'utf8');
  const applePart = 'defined(__APPLE__)';
  const applePartNew = '(defined(__APPLE__) && defined(UV__DARWIN_HAS_MSG_X))';
  const site1Old = '#if defined(__linux__) || defined(__FreeBSD__) || defined(__APPLE__)\n  struct sockaddr_in6 peers[20];';
  const site2Old = 'int uv_udp_using_recvmmsg(const uv_udp_t* handle) {\n#if defined(__linux__) || defined(__FreeBSD__) || defined(__APPLE__)\n';
  const site3Old = '#if defined(__linux__) || defined(__FreeBSD__) || defined(__APPLE__) || \\\n  (defined(__sun__) && defined(MSG_WAITFORONE)) || defined(__QNX__)\n';
  if (hs.includes('UV__DARWIN_HAS_MSG_X')) {
    console.log('fixup libuv-msg-x-old-darwin: already applied');
    return;
  }
  if (!hs.includes(declOld) || !src.includes(site1Old) || !src.includes(site2Old) || !src.includes(site3Old)) {
    throw new Error('fixup libuv-msg-x-old-darwin: anchor not found (libuv changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(h, hs.replace(declOld, declNew));
  src = src.replace(site1Old, site1Old.replace(applePart, applePartNew));
  src = src.replace(site2Old, site2Old.replace(applePart, applePartNew));
  src = src.replace(site3Old, site3Old.replace(applePart, applePartNew));
  fs.writeFileSync(f, src);
  console.log('fixup libuv-msg-x-old-darwin: applied');
}

// ---- Tiger-walk fixups (darwin floor 10.4, spec 2026-07-11-darwin-x86-
// tiger-walk): the pre-10.5 era. Same discipline as the 10.6 family —
// every guard keys on SDK age (MAC_OS_X_VERSION_MAX_ALLOWED) or floor
// (MIN_REQUIRED / __ENVIRONMENT_..._MIN_REQUIRED__), never platform names;
// modern builds compile byte-identical code. All upstream candidates.

function fixupLibuvUnsetenvOldDarwin(dir) {
  // Tiger's unsetenv() returns void — the POSIX int-returning form arrived
  // with 10.5's UNIX03 conformance. Comparing void to 0 is a hard error.
  const f = path.join(dir, 'deps/libuv/src/unix/core.c');
  const src = fs.readFileSync(f, 'utf8');
  const old = '  if (unsetenv(name) != 0)\n    return UV__ERR(errno);\n';
  const neu = '#if defined(__APPLE__) && defined(MAC_OS_X_VERSION_MAX_ALLOWED) && MAC_OS_X_VERSION_MAX_ALLOWED < 1050\n'
    + '  /* Tiger\'s unsetenv() returns void (the int form is 10.5+). */\n'
    + '  unsetenv(name);\n'
    + '#else\n'
    + '  if (unsetenv(name) != 0)\n    return UV__ERR(errno);\n'
    + '#endif\n';
  if (src.includes('unsetenv() returns void')) {
    console.log('fixup libuv-unsetenv-old-darwin: already applied');
    return;
  }
  if (!src.includes(old)) {
    throw new Error('fixup libuv-unsetenv-old-darwin: anchor not found (libuv changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src.replace(old, neu));
  console.log('fixup libuv-unsetenv-old-darwin: applied');
}

function fixupLibuvNprocsOldDarwin(dir) {
  // _SC_NPROCESSORS_ONLN reached sysconf in 10.5; Tiger asks sysctl
  // (CTL_HW/HW_AVAILCPU) instead — Core Duo Tigers are real, defaulting
  // to 1 would be wrong.
  const f = path.join(dir, 'deps/libuv/src/unix/core.c');
  const src = fs.readFileSync(f, 'utf8');
  const inclAnchor = '#include <time.h> /* clock_gettime */\n';
  const incl = '#if defined(__APPLE__)\n# include <sys/sysctl.h>\n#endif\n';
  const old = '  if (rc < 0)\n    rc = sysconf(_SC_NPROCESSORS_ONLN);\n';
  const neu = '#if defined(__APPLE__) && !defined(_SC_NPROCESSORS_ONLN)\n'
    + '  /* Tiger\'s sysconf lacks _SC_NPROCESSORS_ONLN (10.5+); ask sysctl. */\n'
    + '  if (rc < 0) {\n'
    + '    int nprocs_mib[2] = { CTL_HW, HW_AVAILCPU };\n'
    + '    int nprocs_sysctl;\n'
    + '    size_t nprocs_len = sizeof(nprocs_sysctl);\n'
    + '    if (sysctl(nprocs_mib, 2, &nprocs_sysctl, &nprocs_len, NULL, 0) == 0 &&\n'
    + '        nprocs_sysctl > 0)\n'
    + '      rc = nprocs_sysctl;\n'
    + '  }\n'
    + '#else\n'
    + '  if (rc < 0)\n    rc = sysconf(_SC_NPROCESSORS_ONLN);\n'
    + '#endif\n';
  if (src.includes('HW_AVAILCPU')) {
    console.log('fixup libuv-nprocs-old-darwin: already applied');
    return;
  }
  if (!src.includes(old) || !src.includes(inclAnchor)) {
    throw new Error('fixup libuv-nprocs-old-darwin: anchor not found (libuv changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src.replace(inclAnchor, inclAnchor + incl).replace(old, neu));
  console.log('fixup libuv-nprocs-old-darwin: applied');
}

function fixupLibuvBirthtimeOldDarwin(dir) {
  // Tiger's struct stat has no st_birthtimespec (10.5+); ctime is the
  // closest available truth for uv_stat_t's birthtim.
  const f = path.join(dir, 'deps/libuv/src/unix/fs.c');
  const src = fs.readFileSync(f, 'utf8');
  const old = '  dst->st_birthtim.tv_sec = src->st_birthtimespec.tv_sec;\n'
    + '  dst->st_birthtim.tv_nsec = src->st_birthtimespec.tv_nsec;\n';
  const neu = '#if defined(MAC_OS_X_VERSION_MAX_ALLOWED) && MAC_OS_X_VERSION_MAX_ALLOWED < 1050\n'
    + '  /* Tiger\'s struct stat has no birthtime; ctime is the closest truth. */\n'
    + '  dst->st_birthtim.tv_sec = src->st_ctimespec.tv_sec;\n'
    + '  dst->st_birthtim.tv_nsec = src->st_ctimespec.tv_nsec;\n'
    + '#else\n'
    + old
    + '#endif\n';
  if (src.includes('no birthtime; ctime')) {
    console.log('fixup libuv-birthtime-old-darwin: already applied');
    return;
  }
  if (!src.includes(old)) {
    throw new Error('fixup libuv-birthtime-old-darwin: anchor not found (libuv changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src.replace(old, neu));
  console.log('fixup libuv-birthtime-old-darwin: applied');
}

function fixupLibuvSendfileOldDarwin(dir) {
  // Darwin sendfile(2) arrived in 10.5. On Tiger, take the read/write
  // emulation path libuv already has (the EINVAL fallback below the call).
  const f = path.join(dir, 'deps/libuv/src/unix/fs.c');
  const src = fs.readFileSync(f, 'utf8');
  const old = '    len = req->bufsml[0].len;\n'
    + '    r = sendfile(in_fd, out_fd, req->off, &len, NULL, 0);\n';
  const neu = '#if defined(MAC_OS_X_VERSION_MAX_ALLOWED) && MAC_OS_X_VERSION_MAX_ALLOWED < 1050\n'
    + '    /* sendfile(2) is 10.5+; force the EINVAL branch into the\n'
    + '     * read/write emulation below. */\n'
    + '    len = 0;\n'
    + '    errno = EINVAL;\n'
    + '    r = -1;\n'
    + '#else\n'
    + old
    + '#endif\n';
  if (src.includes('sendfile(2) is 10.5+')) {
    console.log('fixup libuv-sendfile-old-darwin: already applied');
    return;
  }
  if (!src.includes(old)) {
    throw new Error('fixup libuv-sendfile-old-darwin: anchor not found (libuv changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src.replace(old, neu));
  console.log('fixup libuv-sendfile-old-darwin: applied');
}

function fixupLibuvThreadSetnameOldDarwin(dir) {
  // pthread_setname_np is 10.6+. Thread names are advisory — no-op below.
  const f = path.join(dir, 'deps/libuv/src/unix/thread.c');
  const src = fs.readFileSync(f, 'utf8');
  const old = '  int err = pthread_setname_np(namebuf);\n'
    + '  if (err)\n'
    + '    return UV__ERR(errno);\n'
    + '  return 0;\n';
  const neu = '#if defined(__ENVIRONMENT_MAC_OS_X_VERSION_MIN_REQUIRED__) && __ENVIRONMENT_MAC_OS_X_VERSION_MIN_REQUIRED__ < 1060\n'
    + '  /* pthread_setname_np is 10.6+; names are advisory — no-op below. */\n'
    + '  (void) namebuf;\n'
    + '  return 0;\n'
    + '#else\n'
    + old
    + '#endif\n';
  if (src.includes('names are advisory')) {
    console.log('fixup libuv-thread-setname-old-darwin: already applied');
    return;
  }
  if (!src.includes(old)) {
    throw new Error('fixup libuv-thread-setname-old-darwin: anchor not found (libuv changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src.replace(old, neu));
  console.log('fixup libuv-thread-setname-old-darwin: applied');
}

function fixupLibuvNoPosixSpawnOldDarwin(dir) {
  // Tiger has NO posix_spawn (it is 10.5+) — the spawn-model axis. libuv
  // already carries a complete fork/exec sibling selected at runtime; this
  // gates the entire posix_spawn machinery (types, helpers, the fast-path
  // attempt in the chooser) behind UV__HAVE_POSIX_SPAWN so pre-10.5
  // SDKs/floors compile the fork path alone. Four pure insertions/swaps;
  // byte-identical everywhere else. libuv upstream candidate — and the
  // same shape serves every no-spawn paleo-POSIX target (A/UX, IRIX).
  const f = path.join(dir, 'deps/libuv/src/unix/process.c');
  const src = fs.readFileSync(f, 'utf8');
  if (src.includes('UV__HAVE_POSIX_SPAWN')) {
    console.log('fixup libuv-no-posix-spawn-old-darwin: already applied');
    return;
  }
  const inclOld = '#include <spawn.h>\n';
  const inclNew = '#if defined(__APPLE__)\n'
    + '# include <AvailabilityMacros.h>\n'
    + '# if MAC_OS_X_VERSION_MAX_ALLOWED >= 1050 && MAC_OS_X_VERSION_MIN_REQUIRED >= 1050\n'
    + '#  define UV__HAVE_POSIX_SPAWN 1\n'
    + '# endif\n'
    + '#else\n'
    + '# define UV__HAVE_POSIX_SPAWN 1\n'
    + '#endif\n'
    + '#ifdef UV__HAVE_POSIX_SPAWN\n'
    + '#include <spawn.h>\n'
    + '#endif\n';
  const stateStart = 'static uv_once_t posix_spawn_init_once = UV_ONCE_INIT;\n';
  const stateEnd = '} posix_spawn_fncs;\n';
  const machineryStart = '#if defined(__APPLE__)\nstatic void uv__spawn_init_can_use_setsid(void) {\n';
  const forkFn = 'static int uv__spawn_and_init_child_fork(const uv_process_options_t* options,\n';
  const chooserStart = '  uv_once(&posix_spawn_init_once, uv__spawn_init_posix_spawn);\n';
  const chooserEnd = '  if (err != UV_ENOSYS)\n    return err;\n';
  for (const [name, a] of [['include', inclOld], ['state-start', stateStart], ['state-end', stateEnd],
    ['machinery-start', machineryStart], ['fork-fn', forkFn], ['chooser-start', chooserStart], ['chooser-end', chooserEnd]]) {
    if (!src.includes(a)) throw new Error(`fixup libuv-no-posix-spawn-old-darwin: anchor '${name}' not found (libuv changed under the pin — re-derive the fixup)`);
  }
  const out = src
    .replace(inclOld, inclNew)
    .replace(stateStart, '#ifdef UV__HAVE_POSIX_SPAWN\n' + stateStart)
    .replace(stateEnd, stateEnd + '#endif  /* UV__HAVE_POSIX_SPAWN */\n')
    .replace(machineryStart, '#ifdef UV__HAVE_POSIX_SPAWN\n' + machineryStart)
    .replace(forkFn, '#endif  /* UV__HAVE_POSIX_SPAWN */\n\n' + forkFn)
    .replace(chooserStart, '#ifdef UV__HAVE_POSIX_SPAWN\n' + chooserStart)
    .replace(chooserEnd, chooserEnd + '#endif  /* UV__HAVE_POSIX_SPAWN */\n');
  fs.writeFileSync(f, out);
  console.log('fixup libuv-no-posix-spawn-old-darwin: applied');
}

function fixupMbedtlsDarwinCSource(dir) {
  // mbedtls defines _POSIX_C_SOURCE to surface gmtime_r on glibc; Tiger's
  // time.h hides gmtime_r whenever _POSIX_C_SOURCE is defined AT ALL
  // (`!defined(_ANSI_SOURCE) && !defined(_POSIX_C_SOURCE)` — the
  // _DARWIN_C_SOURCE escape hatch only arrived with 10.5's UNIX03 work).
  // Apple headers expose gmtime_r by default, so simply do not request
  // strict POSIX there — the same shape as the __OpenBSD__ exclusion the
  // file already carries. mbedtls upstream candidate.
  const f = path.join(dir, 'deps/mbedtls/library/platform_util.c');
  const src = fs.readFileSync(f, 'utf8');
  const old = '#if !defined(_POSIX_C_SOURCE) && !defined(__OpenBSD__)\n';
  const neu = '#if !defined(_POSIX_C_SOURCE) && !defined(__OpenBSD__) && !defined(__APPLE__)\n';
  if (src.includes(neu)) {
    console.log('fixup mbedtls-darwin-c-source: already applied');
    return;
  }
  if (!src.includes(old)) {
    throw new Error('fixup mbedtls-darwin-c-source: anchor not found (mbedtls changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src.replace(old, neu));
  console.log('fixup mbedtls-darwin-c-source: applied');
}

function fixupLibuvThreadGetnameOldDarwin(dir) {
  // pthread_getname_np is 10.6+ (the getname sibling of the setname
  // fixup). Names are advisory: report an empty name below.
  const f = path.join(dir, 'deps/libuv/src/unix/thread.c');
  const src = fs.readFileSync(f, 'utf8');
  const old = '  char thread_name[UV_PTHREAD_MAX_NAMELEN_NP];\n'
    + '  if (pthread_getname_np(*tid, thread_name, sizeof(thread_name)) != 0)\n'
    + '    return UV__ERR(errno);\n';
  const neu = '  char thread_name[UV_PTHREAD_MAX_NAMELEN_NP];\n'
    + '#if defined(__ENVIRONMENT_MAC_OS_X_VERSION_MIN_REQUIRED__) && __ENVIRONMENT_MAC_OS_X_VERSION_MIN_REQUIRED__ < 1060\n'
    + '  /* pthread_getname_np is 10.6+; report an empty (advisory) name. */\n'
    + '  thread_name[0] = \'\\0\';\n'
    + '#else\n'
    + '  if (pthread_getname_np(*tid, thread_name, sizeof(thread_name)) != 0)\n'
    + '    return UV__ERR(errno);\n'
    + '#endif\n';
  if (src.includes('report an empty (advisory) name')) {
    console.log('fixup libuv-thread-getname-old-darwin: already applied');
    return;
  }
  if (!src.includes(old)) {
    throw new Error('fixup libuv-thread-getname-old-darwin: anchor not found (libuv changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src.replace(old, neu));
  console.log('fixup libuv-thread-getname-old-darwin: applied');
}

function fixupLibuvTtyPtyOldDarwin(dir) {
  // TIOCPTYGNAME (pty-master detection ioctl) is 10.5+; Tiger takes the
  // generic ptsname() fallback branch the function already carries (and
  // Tiger's stdlib.h declares ptsname — verified in the 10.4u SDK).
  const f = path.join(dir, 'deps/libuv/src/unix/tty.c');
  const src = fs.readFileSync(f, 'utf8');
  const old = '#elif defined(__APPLE__)\n  char dummy[256];\n\n  result = ioctl(fd, TIOCPTYGNAME, &dummy) != 0;\n';
  const neu = '#elif defined(__APPLE__) && defined(TIOCPTYGNAME)\n  char dummy[256];\n\n  result = ioctl(fd, TIOCPTYGNAME, &dummy) != 0;\n';
  if (src.includes('defined(__APPLE__) && defined(TIOCPTYGNAME)')) {
    console.log('fixup libuv-tty-pty-old-darwin: already applied');
    return;
  }
  if (!src.includes(old)) {
    throw new Error('fixup libuv-tty-pty-old-darwin: anchor not found (libuv changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src.replace(old, neu));
  console.log('fixup libuv-tty-pty-old-darwin: applied');
}

function fixupLwsDarwinCSource(dir) {
  // lws' core-net private header requests strict _POSIX_C_SOURCE; Tiger's
  // sys/dirent.h hides ALL the DT_* constants under
  // `#ifndef _POSIX_C_SOURCE` (pre-UNIX03 headers, no _DARWIN_C_SOURCE
  // escape), killing lws/misc/dir.c. Apple headers expose everything lws
  // needs by default — do not request strict POSIX there. Same shape as
  // the mbedtls fixup. lws upstream candidate.
  const f = path.join(dir, 'deps/libwebsockets/lib/core-net/private-lib-core-net.h');
  const src = fs.readFileSync(f, 'utf8');
  const old = '#if !defined(_POSIX_C_SOURCE)\n#define _POSIX_C_SOURCE 200112L\n#endif\n';
  const neu = '#if !defined(_POSIX_C_SOURCE) && !defined(__APPLE__)\n#define _POSIX_C_SOURCE 200112L\n#endif\n';
  if (src.includes(neu)) {
    console.log('fixup lws-darwin-c-source: already applied');
    return;
  }
  if (!src.includes(old)) {
    throw new Error('fixup lws-darwin-c-source: anchor not found (lws changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src.replace(old, neu));
  console.log('fixup lws-darwin-c-source: applied');
}

function fixupPosixSocketLibprocOldDarwin(dir) {
  // txiki's mod_posix-socket.c uses libproc (proc_pidfdinfo) for socket
  // info on Apple — libproc.h is 10.5+. Tiger takes the portable
  // getsockopt(SO_TYPE) branch every non-Apple platform already uses
  // (best-effort fields, like the file's own SO_DOMAIN guards). txiki
  // upstream candidate.
  const f = path.join(dir, 'src/mod_posix-socket.c');
  const src = fs.readFileSync(f, 'utf8');
  const inclOld = '#ifdef __APPLE__\n#include <libproc.h>\n#include <sys/proc_info.h>\n#endif\n';
  const inclNew = '#ifdef __APPLE__\n'
    + '#include <AvailabilityMacros.h>\n'
    + '#if MAC_OS_X_VERSION_MAX_ALLOWED >= 1050 && MAC_OS_X_VERSION_MIN_REQUIRED >= 1050\n'
    + '#define TJS__HAVE_LIBPROC 1\n'
    + '#include <libproc.h>\n#include <sys/proc_info.h>\n'
    + '#endif\n'
    + '#endif\n';
  const useOld = '#ifdef __APPLE__\n    struct socket_fdinfo sock_fd_info;';
  const useNew = '#ifdef TJS__HAVE_LIBPROC\n    struct socket_fdinfo sock_fd_info;';
  if (src.includes('TJS__HAVE_LIBPROC')) {
    console.log('fixup posix-socket-libproc-old-darwin: already applied');
    return;
  }
  if (!src.includes(inclOld) || !src.includes(useOld)) {
    throw new Error('fixup posix-socket-libproc-old-darwin: anchor not found (mod_posix-socket.c changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src.replace(inclOld, inclNew).replace(useOld, useNew));
  console.log('fixup posix-socket-libproc-old-darwin: applied');
}

function fixupLibuvCloseNocancelOldDarwin(dir) {
  // libuv's uv__close_nocancel references the close$NOCANCEL[$UNIX2003]
  // libSystem symbol variants — both 10.5 inventions (Tiger's libSystem
  // has neither, verified: zero NOCANCEL/UNIX2003 symbols in the 10.4u
  // stub). Tiger gets plain close(); the cancelable-close quirk the
  // variant dodges doesn't exist there, and nothing in tjs uses pthread
  // cancellation anyway. libuv upstream candidate.
  const f = path.join(dir, 'deps/libuv/src/unix/core.c');
  const src = fs.readFileSync(f, 'utf8');
  const old = '#if defined(__LP64__) || TARGET_OS_IPHONE\n'
    + '  extern int close$NOCANCEL(int);\n'
    + '  return close$NOCANCEL(fd);\n';
  const neu = '#if defined(MAC_OS_X_VERSION_MAX_ALLOWED) && MAC_OS_X_VERSION_MAX_ALLOWED < 1050\n'
    + '  /* The $NOCANCEL/$UNIX2003 variants are 10.5 inventions; Tiger has\n'
    + '   * only plain close() (and no cancelable-close quirk to dodge). */\n'
    + '  return close(fd);\n'
    + '#elif defined(__LP64__) || TARGET_OS_IPHONE\n'
    + '  extern int close$NOCANCEL(int);\n'
    + '  return close$NOCANCEL(fd);\n';
  if (src.includes('10.5 inventions; Tiger has')) {
    console.log('fixup libuv-close-nocancel-old-darwin: already applied');
    return;
  }
  if (!src.includes(old)) {
    throw new Error('fixup libuv-close-nocancel-old-darwin: anchor not found (libuv changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src.replace(old, neu));
  console.log('fixup libuv-close-nocancel-old-darwin: applied');
}

function fixupQjsHrtimeOldDarwin(dir) {
  // quickjs-ng's js__hrtime_ns (cutils.h) calls clock_gettime(
  // CLOCK_MONOTONIC) bare — macOS 10.12+, hard error against the 10.6 SDK
  // (darwin floor walk, 2026-07-11). Older floors branch to Mach absolute
  // time, same conversion libuv uses. quickjs-ng upstream candidate.
  const f = path.join(dir, 'deps/quickjs/cutils.h');
  const src = fs.readFileSync(f, 'utf8');
  const anchor = '#ifdef __DJGPP\n  struct timeval tv;\n';
  const guard = '#if defined(__APPLE__) && defined(__ENVIRONMENT_MAC_OS_X_VERSION_MIN_REQUIRED__) && __ENVIRONMENT_MAC_OS_X_VERSION_MIN_REQUIRED__ < 101200\n'
    + '  /* clock_gettime() is macOS 10.12+; older floors use Mach absolute\n'
    + '   * time (mach/mach_time.h is included below). */\n'
    + '  static mach_timebase_info_data_t tb;\n'
    + '  if (tb.denom == 0)\n'
    + '    mach_timebase_info(&tb);\n'
    + '  return mach_absolute_time() * tb.numer / tb.denom;\n'
    + '#elif defined(__DJGPP)\n  struct timeval tv;\n';
  const inclAnchor = '#include <sys/time.h>\n';
  const incl = '#if defined(__APPLE__)\n#include <mach/mach_time.h>\n#endif\n';
  if (src.includes('__ENVIRONMENT_MAC_OS_X_VERSION_MIN_REQUIRED__ < 101200')) {
    console.log('fixup qjs-hrtime-old-darwin: already applied');
    return;
  }
  if (!src.includes(anchor) || !src.includes(inclAnchor)) {
    throw new Error('fixup qjs-hrtime-old-darwin: anchor not found (quickjs-ng changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src.replace(inclAnchor, inclAnchor + incl).replace(anchor, guard));
  console.log('fixup qjs-hrtime-old-darwin: applied');
}

function fixupQjsX87FpcwI386Darwin(dir) {
  // cutils.h gates x87 FP-precision control on `#if defined(__i386__) &&
  // !defined(_MSC_VER)` — inline asm (fnstcw/fldcw) that the OLDER osxcross-1.1
  // clang rejects ("invalid lvalue in asm output"). osxcross-1.1 is the darwin-x86
  // i386 cross toolchain (master osxcross refuses the 10.4 SDK the Tiger floor
  // needs). The x87 dance only matters when the compiler emits x87 FP — but EVERY
  // Intel Mac has SSE2, and the darwin-x86 toolchain compiles with -mfpmath=sse
  // (64-bit doubles via SSE, no x87), so the control is a no-op there. Exclude
  // __APPLE__ from the guard so Apple i386 takes the SAME empty macros that
  // x64/arm64/ppc already use (the surrounding code never touches the var outside
  // these macros — proven by those platforms compiling it empty today). quickjs-ng
  // upstream candidate.
  const f = path.join(dir, 'deps/quickjs/cutils.h');
  const src = fs.readFileSync(f, 'utf8');
  const anchor = '#if defined(__i386__) && !defined(_MSC_VER)';
  const patched = '#if defined(__i386__) && !defined(_MSC_VER) && !defined(__APPLE__)';
  if (src.includes(patched)) {
    console.log('fixup qjs-x87-fpcw-i386-darwin: already applied');
    return;
  }
  if (!src.includes(anchor) || !src.includes('JS_X87_FPCW_SAVE_AND_ADJUST')) {
    throw new Error('fixup qjs-x87-fpcw-i386-darwin: anchor not found (quickjs-ng changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src.replace(anchor, patched));
  console.log('fixup qjs-x87-fpcw-i386-darwin: applied');
}

function fixupQjsX87FpcwLabelStmt(dir) {
  // On real 32-bit x86 (NetBSD/i386 — which keeps the x87 macro, unlike Apple
  // i386 above where it's emptied), JS_X87_FPCW_SAVE_AND_ADJUST expands to a
  // DECLARATION (`unsigned short cw;`, the x87 control-word save). quickjs.c
  // invokes it as the very first thing after the `handle_float64:` label:
  //     handle_float64:
  //         JS_X87_FPCW_SAVE_AND_ADJUST(fpcw);
  // and C before C23 forbids a declaration as the statement a label introduces —
  // "a label can only be part of a statement and a declaration is not a
  // statement" — so netbsd-i386's gcc rejects it (reported at cutils.h in the
  // macro body; run 29654544915). `fpcw` is read again by JS_X87_FPCW_RESTORE a
  // few lines down in the SAME scope, so the macro cannot be wrapped in a block
  // (the var would fall out of scope). Insert a null statement after the label
  // instead. Universally safe: on every non-i386 target the macro is empty, so
  // this is just `handle_float64: ; switch (...)`. quickjs-ng upstream candidate.
  const f = path.join(dir, 'deps/quickjs/quickjs.c');
  const src = fs.readFileSync(f, 'utf8');
  const marker = '/* i386: a label needs a statement; the x87 macro is a declaration */';
  if (src.includes(marker)) {
    console.log('fixup qjs-x87-fpcw-label-stmt: already applied');
    return;
  }
  const anchor = '    handle_float64:\n        JS_X87_FPCW_SAVE_AND_ADJUST(fpcw);';
  const patched = `    handle_float64:\n        ; ${marker}\n        JS_X87_FPCW_SAVE_AND_ADJUST(fpcw);`;
  if (!src.includes(anchor)) {
    throw new Error('fixup qjs-x87-fpcw-label-stmt: anchor not found (quickjs-ng changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src.replace(anchor, patched));
  console.log('fixup qjs-x87-fpcw-label-stmt: applied');
}

// UV_EFTYPE as the reference's libuv numbers it. libuv 1.53 (a4d2bec8, "linux: fix value of UV_EFTYPE", #5328) gave
// Linux a fixed EFTYPE of -134 (-136 sparc, -169 mips, -258 hppa: Linux 7.2 added the errno) where 1.52 said -4028
// unless the libc headers define EFTYPE. The reference, node (pinned at .tool-versions' 26.15.0, whose libuv is
// 1.52.1, and naude with it), still says -4028 on Linux, so node-shim's util.getSystemErrorMap(), which is read from
// THIS engine's uv_err_name/uv_strerror (libexec/node-shim/internal/uv-errors.cjs), differed from node's on Linux only
// (ci run 49426923331: ubuntu suite job 152147378072, alpine oracle job 152147377362; darwin defines EFTYPE, 79, and
// Windows takes -4028, under both). This puts back 1.52.1's block verbatim, so both are built the same way: from the libc
// headers, else -4028. test/node-shim-uv-errors.test.cjs holds the map to host node's on every OS; when the pinned
// node's libuv reaches 1.53 that test goes red on Linux, and this fixup goes.
function fixupLibuvEftypeAsNode(dir) {
  const f = path.join(dir, 'deps/libuv/include/uv/errno.h');
  const src = fs.readFileSync(f, 'utf8');
  const as152 = '#if defined(EFTYPE) && !defined(_WIN32)\n# define UV__EFTYPE UV__ERR(EFTYPE)\n#else\n# define UV__EFTYPE (-4028)\n#endif\n';
  const v153 = '/* Le sigh. Added in Linux 7.2. */\n#if defined(__linux__) && defined(__hppa__)\n# define UV__EFTYPE (-258)\n'
    + '#elif defined(__linux__) && defined(__mips__)\n# define UV__EFTYPE (-169)\n#elif defined(__linux__) && defined(__sparc__)\n'
    + '# define UV__EFTYPE (-136)\n#elif defined(__linux__)\n# define UV__EFTYPE (-134)\n#elif defined(EFTYPE) && !defined(_WIN32)\n'
    + '# define UV__EFTYPE UV__ERR(EFTYPE)\n#else\n# define UV__EFTYPE (-4028)\n#endif\n';
  if (src.includes(as152) && !src.includes(v153)) {
    console.log('fixup libuv-eftype-as-node: libuv numbers UV_EFTYPE as node 26.15 (libuv 1.52.1) does already; drop the fixup');
    return;
  }
  if (src.split(v153).length !== 2) {
    throw new Error('fixup libuv-eftype-as-node: libuv 1.53\'s UV__EFTYPE block not found in deps/libuv/include/uv/errno.h '
      + '(libuv moved under the pin): re-derive it against the pinned node\'s libuv (process.versions.uv)');
  }
  // 1.52.1's text exactly, no marker comment: engine/patches/cosmo/libuv-cosmo.patch's errno.h hunk has it as context
  fs.writeFileSync(f, src.replace(v153, () => as152));
  console.log('fixup libuv-eftype-as-node: applied (UV_EFTYPE from the libc headers, else -4028, as libuv 1.52.1)');
}

function fixupLibuvRiscvCpuRelax(dir) {
  // libuv's uv__cpu_relax spin-loop hint hand-encodes the RISC-V PAUSE
  // (Zihintpause) as `.insn 0x0100000f`. The netbsd-10 riscv assembler predates
  // that `.insn <imm>` form and rejects it: "unrecognized opcode '0x0100000f'"
  // (netbsd-riscv64, run 29654544915). Emit the identical four bytes with
  // `.word`, a fundamental GAS directive every assembler accepts — the machine
  // code is byte-for-byte what upstream intended (a CPU that predates Zihintpause
  // decodes 0x0100000f as a plain FENCE, the correct fallback). The hint is a
  // pure spin-loop optimization; correctness never depended on it. This line is
  // inside `#elif defined(__riscv) && __riscv_xlen == 64`, so the edit is inert
  // on every non-riscv build. libuv upstream candidate.
  // libuv ea493f19 "win: fix race condition in uv_async_send (#5079)" (libuv 1.53, txiki.js v26.11.0) moved
  // uv__cpu_relax, unchanged, from src/unix/async.c to src/uv-common.c, shared with Windows.
  const f = path.join(dir, 'deps/libuv/src/uv-common.c');
  const src = fs.readFileSync(f, 'utf8');
  const anchor = '__asm__ volatile(".insn 0x0100000f" ::: "memory");';
  const patched = '__asm__ volatile(".word 0x0100000f" ::: "memory");';
  if (src.includes(patched)) {
    console.log('fixup libuv-riscv-cpu-relax: already applied');
    return;
  }
  if (!src.includes(anchor)) {
    throw new Error('fixup libuv-riscv-cpu-relax: anchor not found (libuv changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src.replace(anchor, patched));
  console.log('fixup libuv-riscv-cpu-relax: applied');
}

function fixupAtomicShim(dir) {
  // 32-bit targets without libatomic (darwin-ppc; sparc before it) need a
  // fallback for the 8-byte __atomic_* calls quickjs-ng's Atomics builtin
  // emits — the cross toolchain has none, so the final link fails with
  // ___atomic_*_8 undefined. Add our pthread-mutex shim as a tjs source,
  // guarded by the CLODE_ATOMIC_SHIM cmake option (build-tjs sets it from
  // CLODE_TJS_ATOMIC_SHIM=1); a no-op for every native/64-bit leg.
  const shimSrc = path.join(repo, 'engine/atomic-shim.c');
  fs.copyFileSync(shimSrc, path.join(dir, 'src/tjs-atomic-shim.c'));
  const f = path.join(dir, 'CMakeLists.txt');
  const src = fs.readFileSync(f, 'utf8');
  if (src.includes('CLODE_ATOMIC_SHIM')) {
    console.log('fixup atomic-shim: already applied');
    return;
  }
  // Attach the shim to the EXECUTABLE (tjs-cli), not the `tjs` static library
  // (libtjs_core.a). The shim resolves __atomic_*_8 refs that live in a
  // DIFFERENT archive (libqjs.a / quickjs). GNU ld resolves archives in a
  // single left-to-right pass, so a shim buried in libtjs_core.a does NOT
  // back-fill libqjs.a's later refs (netbsd-m68k link wall, run 29359104009);
  // as a direct object of tjs-cli its symbols are unconditionally present and
  // resolve every archive regardless of order (darwin-ppc's Mach-O ld already
  // tolerated the library form — a direct object works for it too). Appended at
  // end-of-file so both targets are defined when target_sources runs.
  const anchor = 'add_executable(tjs-cli';
  if (!src.includes(anchor)) {
    throw new Error('fixup atomic-shim: tjs-cli target not found (CMakeLists.txt changed under the pin — re-derive)');
  }
  const inject = '\noption(CLODE_ATOMIC_SHIM "Link a pthread __atomic_*_8 shim (32-bit targets lacking libatomic)" OFF)\n'
    + 'if(CLODE_ATOMIC_SHIM)\n    target_sources(tjs-cli PRIVATE src/tjs-atomic-shim.c)\nendif()\n';
  fs.writeFileSync(f, src + inject);
  console.log('fixup atomic-shim: applied');
}

function fixupTjsCmakeBytecodeRules(dir, bundlePairs) {
  // THE DEFECT THIS FIXES (spec §4): patching any txiki JS under src/js/** had
  // NO EFFECT. cmake compiles src/bundles/c/** — pre-built bytecode arrays that
  // txiki git-tracks — and nothing regenerated them, so the esbuilt .js HAD the
  // change while the .c that compiled was pristine upstream, three minutes
  // older. No failure signal anywhere.
  //
  // txiki's own Makefile declares exactly this rule per bundle
  // (src/bundles/c/core/polyfills.c: $(TJSC) src/bundles/js/core/polyfills.js).
  // Its CMakeLists does not, because upstream regenerates through make and
  // ships the .c pre-built. We drive cmake directly, so we must supply the rule.
  //
  // HOST tjsc, not the in-tree one: add_custom_command runs its command on the
  // BUILD HOST, and a cross build's tjsc is a TARGET binary this host cannot
  // execute. buildHostTjsc() produces the host one; it arrives as
  // CLODE_HOST_TJSC. When it is unset the rules are not emitted at all and the
  // build graph is exactly what upstream ships — the committed arrays compile,
  // nothing regenerates. THERE IS NO IMPERATIVE FALLBACK: regenBytecodeArrays
  // has exactly one caller left (--regen-only), so "unset" means "no regen",
  // full stop. That is the whole mechanism behind CLODE_TJS_REGEN=0, and it is
  // why a build that MEANS to regenerate checks the marker is present first
  // (assertBytecodeRulesPresent) instead of assuming it.
  const f = path.join(dir, 'CMakeLists.txt');
  const cur = fs.readFileSync(f, 'utf8');
  if (cur.includes('CLODE_BYTECODE_RULES')) {
    console.log('fixup tjs-cmake-bytecode-rules: already applied');
    return;
  }
  const anchor = 'add_executable(tjsc';
  if (!cur.includes(anchor)) {
    throw new Error('fixup tjs-cmake-bytecode-rules: tjsc target not found '
      + '(CMakeLists.txt changed under the pin — re-derive)');
  }
  const rules = bundlePairs.map(({ outC, name, prefix, inJs }) =>
    // WORKING_DIRECTORY + a relative input is load-bearing, not style: tjsc
    // derives the C identifier from everything after the last '/' (get_c_name,
    // src/qjsc.c:191), so an absolute Windows path leaks the drive colon and
    // backslashes into the symbol name and MSVC stops at 100 errors.
    //
    // AND THIS PATH HAS NO POST-GENERATION SYMBOL ASSERTION, unlike the
    // imperative regenBytecodeArrays (which re-reads each .c and names the bad
    // declaration at the moment it is produced). cmake owns the invocation
    // here, so there is nowhere to hang that check without inventing a wrapper
    // script — which would be a second executable on the build path for every
    // leg, for a defect only a bad inJs can cause. The consequence, recorded so
    // nobody re-diagnoses it from scratch: a bad input path surfaces on this
    // path as an MSVC wall ~250 build steps later, in a file nobody wrote,
    // instead of a named error. The compensating gate is
    // test/bytecode-rule.test.cjs's relative-input scan over this EMITTED text,
    // which rejects the only shape known to produce it.
    `add_custom_command(\n`
    + `    OUTPUT \${CMAKE_CURRENT_SOURCE_DIR}/${outC}\n`
    + `    COMMAND \${CLODE_HOST_TJSC} -m -s -o \${CMAKE_CURRENT_SOURCE_DIR}/${outC}`
    + ` -n "${name}" -p ${prefix} ${inJs}\n`
    + `    DEPENDS \${CMAKE_CURRENT_SOURCE_DIR}/${inJs} \${CLODE_HOST_TJSC}\n`
    + `    WORKING_DIRECTORY \${CMAKE_CURRENT_SOURCE_DIR}\n`
    + `    COMMENT "tjsc ${outC}"\n`
    + `    VERBATIM)\n`).join('');
  const inject = '\n# CLODE_BYTECODE_RULES — regenerate src/bundles/c/** from src/bundles/js/**.\n'
    + '# Upstream does this in its Makefile; we drive cmake directly, so the rule\n'
    + '# lives here instead. Guarded on CLODE_HOST_TJSC so a configure without one\n'
    + '# behaves exactly as before.\n'
    + 'if(CLODE_HOST_TJSC)\n'
    + rules
    + `    add_custom_target(clode_bytecode DEPENDS\n`
    + bundlePairs.map(({ outC }) => `        \${CMAKE_CURRENT_SOURCE_DIR}/${outC}`).join('\n')
    + '\n    )\n'
    // Order the LIBRARY on the regeneration, not just the executable. cmake
    // auto-attaches a custom command to any target in this directory that LISTS
    // its output as a source, which covers the five src/bundles/c/core/*.c in
    // add_library(tjs ...) — but NOT the stdlib/internal arrays, which reach the
    // compiler only as `#include "bundles/c/stdlib/*.c"` inside src/builtins.c
    // (builtins.c:25-42). Those have no source-list edge at all, so without an
    // explicit target-level order builtins.c may compile in parallel with the
    // tjsc run that is rewriting the very files it is including. tjs-cli links
    // tjs (CMakeLists.txt:209), so ordering tjs covers both.
    + '    add_dependencies(tjs clode_bytecode)\n'
    + 'endif()\n';
  fs.writeFileSync(f, cur + inject);
  console.log(`fixup tjs-cmake-bytecode-rules: applied (${bundlePairs.length} rules)`);
}

function fixupTjsCmakeWinStack(dir) {
  // txiki bumps tjs-cli's stack to 8MB with the MSVC linker flag /STACK:,
  // guarded on plain WIN32 — but mingw's GNU ld rejects /STACK: (reads it as
  // a filename). Make the WIN32 branch MSVC-vs-GNU aware. Inside the WIN32
  // guard, so no effect on any non-Windows leg. txiki upstream candidate.
  const f = path.join(dir, 'CMakeLists.txt');
  const src = fs.readFileSync(f, 'utf8');
  if (src.includes('-Wl,--stack,8388608')) {
    console.log('fixup tjs-cmake-win-stack: already applied');
    return;
  }
  const old = 'if(WIN32)\n    target_link_options(tjs-cli PRIVATE "/STACK:8388608")\nendif()';
  const neu = 'if(WIN32)\n'
    + '    if(MSVC)\n'
    + '        target_link_options(tjs-cli PRIVATE "/STACK:8388608")\n'
    + '    else()\n'
    + '        target_link_options(tjs-cli PRIVATE -Wl,--stack,8388608)\n'
    + '    endif()\n'
    + 'endif()';
  if (!src.includes(old)) {
    throw new Error('fixup tjs-cmake-win-stack: anchor not found (CMakeLists changed under the pin — re-derive)');
  }
  fs.writeFileSync(f, src.replace(old, neu));
  console.log('fixup tjs-cmake-win-stack: applied');
}

function fixupLwsTxpacerPthreadWin(dir) {
  // lws core-net/txpacer.c uses raw pthread inside #if LWS_HAVE_PTHREAD_H but
  // never #include <pthread.h> — on POSIX a platform header supplies it; on
  // mingw (winpthreads, the -posix variant) it does not, so pthread_t is an
  // unknown type. winpthreads provides the symbols; just add the include.
  // __MINGW32__-guarded → zero effect on every other leg (preprocessor drops
  // it). lws upstream candidate.
  const f = path.join(dir, 'deps/libwebsockets/lib/core-net/txpacer.c');
  const src = fs.readFileSync(f, 'utf8');
  if (src.includes('winpthreads: lws win platform header')) {
    console.log('fixup lws-txpacer-pthread-win: already applied');
    return;
  }
  const anchor = '#include "private-lib-core.h"\n\n#if defined(LWS_HAVE_PTHREAD_H)\n';
  const inject = anchor + '#if defined(__MINGW32__)\n'
    + '#include <pthread.h>  /* winpthreads: lws win platform header omits it */\n'
    + '#endif\n';
  if (!src.includes(anchor)) {
    throw new Error('fixup lws-txpacer-pthread-win: anchor not found (lws changed under the pin — re-derive)');
  }
  fs.writeFileSync(f, src.replace(anchor, inject));
  console.log('fixup lws-txpacer-pthread-win: applied');
}

// MSVC has no <unistd.h> and no getopt: src/qjsc.c calls getopt/optarg/optind
// unconditionally (upstream txiki v26.6.0, unchanged since the pin was written).
// It compiled for 16 days anyway because `tjsc` is EXCLUDE_FROM_ALL upstream and
// nothing asked for it — until 0c72693 (2026-08-06) made bytecode regen the
// default and added `cmake --build --target tjsc`. The next Windows cache miss
// (d4f831c) surfaced it as `qjsc.c(315): error C2065: 'optarg': undeclared`.
// A fixup rather than a txiki-*.patch, matching every other upstream-file
// platform guard here (fixupModFsSyncMsvc and the *OldDarwin family); both
// locations are covered by the engine recipe, so either invalidates the cache.
// Short options only, which is all qjsc uses ("ho:p:n:ms"); differential-tested
// against the platform getopt by test/msvc-getopt-shim.test.cjs.
// ---- import.meta for preregistered modules -----------------------------------
// From Claude Code 2.1.243 the CLI is a code-split ESM graph. clode compiles every
// module, deserializes them all so quickjs resolves imports from its loaded-module list,
// then evaluates only the entry (libexec/node-shim/loader.cjs, evalBytecodeGraph).
//
// Upstream's own runtime helper chunk ends with `C = import.meta.require` and exports it;
// callers then do `S("stream")`. txiki has no import.meta.require, so S is undefined and
// the bundle dies with "not a function" deep inside vendored code. The alternative —
// rewriting import.meta.require in upstream's source — is the text-mangling road this
// project deliberately closed: a regex that mangles a prompt string does not crash, it
// quietly changes what Claude is told.
//
// require comes from globalThis.__quaudeRequire, which the loader installs BEFORE
// deserializing anything. When it is absent (any non-quaude use of the engine) the
// property is simply not defined, leaving stock behaviour untouched.
//
// This fixup is only the property. Getting it to a DESERIALIZED module took two more,
// both immediately below: fixupImportMetaDeserialize (set the meta at all) and
// fixupQjsImportMetaByIdentity (make the module that reads import.meta be the one we
// set it on). Change any one of the three and re-run all of
// test/import-meta-graph.test.cjs, which asserts the end state on the wire.
//
// VERIFIED: a directly-compiled module reports
// `import.meta.url|typeof import.meta.require` as `/$bunfs/root/direct.js|function`,
// and a serialize/deserialize round-trip of the same module reports the same.
function fixupImportMetaRequire(dir) {
  const mf = path.join(dir, 'src/modules.c');
  const msrc = fs.readFileSync(mf, 'utf8');
  if (msrc.includes('__quaudeRequire')) {
    console.log('fixup import-meta-require: already applied');
    return;
  }
  const anchor = '    JS_DefinePropertyValueStr(ctx, meta_obj, "main", JS_NewBool(ctx, is_main), JS_PROP_C_W_E);\n';
  if (!msrc.includes(anchor)) {
    throw new Error('fixup import-meta-require: meta "main" anchor not found in src/modules.c — '
      + 'the pin moved and this patch must be re-derived, not silently skipped');
  }
  const add = anchor + `
    /* clode: an ABSOLUTE module name must be reported as a file:// URL, because that is
       what import.meta.url means. With use_realpath=false stock txiki puts the bare path
       in import.meta.url, and the bundle does fileURLToPath(import.meta.url) -> "Invalid
       URL". Bun reports file:///$bunfs/root/... for these, so this matches the runtime
       the bundle was built for. Names that are not absolute paths (tjs:internal/...,
       http(s) URLs already in URL form) are untouched. */
    if (!use_realpath && (buf[0] == '/' || buf[0] == '\\\\'
                          || (buf[0] && buf[1] == ':'
                              && ((buf[0] >= 'A' && buf[0] <= 'Z') || (buf[0] >= 'a' && buf[0] <= 'z'))))) {
        /* Windows: tjs__normalize_pathsep has already rewritten '/' to '\\' in the
           module name, so BOTH separators mean "absolute" here, and the URL body must
           carry forward slashes whatever the platform uses. Getting this wrong is not
           subtle at runtime but is invisible on POSIX: the leg reports
           "fileURLToPath: not a file URL" only on Windows, which is exactly how this
           bug shipped once already.

           AND THE PREFIX DIFFERS BY PLATFORM. A Windows-built Claude Code names its
           modules B:/~BUN/root/chunk-*.js -- a DRIVE-LETTER path -- where POSIX builds
           use /$bunfs/root/. So "absolute" here means POSIX-absolute, backslash, or
           <letter>:, and anything that pattern-matches /$bunfs/ is POSIX-only by
           construction. Measured from a real windows-amd64 CI leg. */
        char tjs__u[TJS_PATH_MAX + 16] = { 0 };
        char *tjs__p;
        tjs__pstrcpy(tjs__u, sizeof(tjs__u), "file://");
        if (buf[0] != '/' && buf[0] != '\\\\') {
            /* Drive-letter path (Windows Bun names its modules B:/~BUN/root/...):
               node's pathToFileURL yields file:///B:/... , so the leading slash is
               ours to add. A POSIX name already starts with one. */
            tjs__pstrcat(tjs__u, sizeof(tjs__u), "/");
        }
        tjs__pstrcat(tjs__u, sizeof(tjs__u), buf);
        for (tjs__p = tjs__u + 7; *tjs__p; tjs__p++) {
            if (*tjs__p == '\\\\') {
                *tjs__p = '/';
            }
        }
        JS_DefinePropertyValueStr(ctx, meta_obj, "url", JS_NewString(ctx, tjs__u), JS_PROP_C_W_E);
    }

    /* clode: expose globalThis.__quaudeRequire as import.meta.require. Absent global =>
       property not defined => stock behaviour. */
    {
        JSValue tjs__global = JS_GetGlobalObject(ctx);
        JSValue tjs__req = JS_GetPropertyStr(ctx, tjs__global, "__quaudeRequire");
        if (JS_IsFunction(ctx, tjs__req)) {
            JS_DefinePropertyValueStr(ctx, meta_obj, "require", tjs__req, JS_PROP_C_W_E);
        } else {
            JS_FreeValue(ctx, tjs__req);
        }
        JS_FreeValue(ctx, tjs__global);
    }
`;
  fs.writeFileSync(mf, msrc.replace(anchor, add));
  console.log('fixup import-meta-require: applied to src/modules.c');
}

// Stock txiki sets import.meta in exactly one place: tjs_evalBytecode, on the single
// module handed to it. That is fine when you eval every module you load. It is wrong for
// a code-split graph, where the loader deserializes ~1382 modules to populate quickjs's
// loaded-module list and then evaluates ONLY the entry — every other module in the graph,
// including upstream's runtime helper chunk that does `C = import.meta.require`, would
// never have its meta populated at all.
//
// So: populate it at deserialize time, for any module that comes back from JS_ReadObject.
// Deliberately NO JS_ResolveModule here — resolution calls the module loader, and the
// entire point of preregistering the graph is that the loader is never reached. Stock
// callers (compile -> serialize -> deserialize -> evalBytecode of the same module) just
// get the meta set a little earlier than before, and evalBytecode then sets it again;
// JS_DefinePropertyValueStr on a C_W_E property is idempotent, so nothing observable
// changes for them.
function fixupImportMetaDeserialize(dir) {
  const f = path.join(dir, 'src/mod_engine.c');
  const src = fs.readFileSync(f, 'utf8');
  if (src.includes('tjs__deserialized_obj')) {
    console.log('fixup import-meta-deserialize: already applied');
    return;
  }
  const anchor = '    return JS_ReadObject(ctx, buf, len, flags);\n';
  if (!src.includes(anchor)) {
    throw new Error('fixup import-meta-deserialize: JS_ReadObject anchor not found in src/mod_engine.c — '
      + 'the pin moved and this fixup must be re-derived, not silently skipped');
  }
  const add = `    {
        /* clode: populate import.meta for a DESERIALIZED module. Stock txiki only does
           this for the module passed to evalBytecode, so every preregistered module in a
           code-split graph would see an empty import.meta (and no import.meta.require).
           No JS_ResolveModule here on purpose: resolution would call the module loader,
           and the whole point of preregistering is that the loader is never needed. */
        JSValue tjs__deserialized_obj = JS_ReadObject(ctx, buf, len, flags);
        if (!JS_IsException(tjs__deserialized_obj) &&
            JS_VALUE_GET_TAG(tjs__deserialized_obj) == JS_TAG_MODULE) {
            js_module_set_import_meta(ctx, tjs__deserialized_obj, false, false);
        }
        return tjs__deserialized_obj;
    }
`;
  fs.writeFileSync(f, src.replace(anchor, add));
  console.log('fixup import-meta-deserialize: applied to src/mod_engine.c');
}

// quickjs resolves `import.meta` by NAME: js_import_meta takes the current frame's
// filename atom and hands it to js_find_loaded_module, which returns the FIRST entry in
// ctx->loaded_modules with that atom. js_module_set_import_meta, meanwhile, sets the
// properties on the JSModuleDef it was handed. Those are the same object only when the
// name is unique. Register two JSModuleDefs under one name — js_new_module_def
// list_add_tail's unconditionally, it never dedupes — and the two diverge silently: the
// meta is set on the second def, and the running module reads the first def's (empty) one.
//
// That is exactly what `compile(src, "x.js")` followed by `deserialize(serialize(...))`
// of the same module does in one context, and it cost most of a day: the symptom (a
// round-tripped module sees an empty import.meta) looks exactly like "the meta object got
// baked into the bytecode", and it is not. Bytecode is innocent. Proof, at JS level,
// against the engine with only the two fixups above:
//   deserialize a name never compiled in this process -> url + require present
//   compile a DECOY under that name first, then deserialize -> undefined|undefined
//   compile the decoy under a DIFFERENT name         -> url + require present
//
// Fix it where upstream's own comment says it should be fixed ("XXX: inefficient, need to
// add a module or script pointer in JSFunctionBytecode"): try IDENTITY before name. If
// the frame's cur_func is some module's func_obj, that module is definitionally the one
// executing, no atom comparison required. Falls back to the stock name lookup otherwise
// (import.meta inside a nested function, where cur_func is not the module's top-level
// function), so this can only ever turn a wrong answer into a right one.
//
// Touches js_import_meta only — nothing in JS_WriteObject/JS_ReadObject, so
// quickjs-ng-canonical-le-bytecode.patch (lines ~37745-39674 of quickjs.c) is untouched
// and serialized bytecode stays little-endian by construction.
function fixupQjsImportMetaByIdentity(dir) {
  const f = path.join(dir, 'deps/quickjs/quickjs.c');
  const src = fs.readFileSync(f, 'utf8');
  if (src.includes('js_find_loaded_module_by_func_obj')) {
    console.log('fixup qjs-import-meta-by-identity: already applied');
    return;
  }
  const anchor = 'static JSValue js_import_meta(JSContext *ctx)\n'
    + '{\n'
    + '    JSAtom filename;\n'
    + '    JSModuleDef *m;\n'
    + '\n'
    + '    filename = JS_GetScriptOrModuleName(ctx, 0);\n';
  if (!src.includes(anchor)) {
    throw new Error('fixup qjs-import-meta-by-identity: js_import_meta anchor not found in deps/quickjs/quickjs.c — '
      + 'the pin moved and this fixup must be re-derived, not silently skipped');
  }
  const repl = `/* clode: find the module CURRENTLY EXECUTING by object identity rather than by
   filename atom. Two JSModuleDefs can share a name (js_new_module_def never dedupes),
   in which case js_find_loaded_module returns whichever was registered first and
   import.meta reads the wrong object. See build-tjs.cjs. */
static JSModuleDef *js_find_loaded_module_by_func_obj(JSContext *ctx, JSValue func_obj)
{
    struct list_head *el;
    JSModuleDef *m;

    if (JS_VALUE_GET_TAG(func_obj) != JS_TAG_OBJECT)
        return NULL;
    list_for_each(el, &ctx->loaded_modules) {
        m = list_entry(el, JSModuleDef, link);
        if (JS_VALUE_GET_TAG(m->func_obj) == JS_TAG_OBJECT &&
            JS_VALUE_GET_OBJ(m->func_obj) == JS_VALUE_GET_OBJ(func_obj))
            return m;
    }
    return NULL;
}

static JSValue js_import_meta(JSContext *ctx)
{
    JSAtom filename;
    JSModuleDef *m;
    JSStackFrame *sf;

    /* clode: identity first; the name lookup below is the fallback (import.meta inside
       a nested function, whose cur_func is not the module's top-level function). */
    sf = ctx->rt->current_stack_frame;
    if (sf) {
        m = js_find_loaded_module_by_func_obj(ctx, sf->cur_func);
        if (m)
            return JS_GetImportMeta(ctx, m);
    }

    filename = JS_GetScriptOrModuleName(ctx, 0);
`;
  fs.writeFileSync(f, src.replace(anchor, repl));
  console.log('fixup qjs-import-meta-by-identity: applied to deps/quickjs/quickjs.c');
}

function fixupQjscMsvcGetopt(dir) {
  const f = path.join(dir, 'src/qjsc.c');
  const src = fs.readFileSync(f, 'utf8');
  if (src.includes('MSVC ships no getopt')) {
    console.log('fixup qjsc-msvc-getopt: already applied');
    return;
  }
  const anchor = '#include <stdarg.h>\n'
    + '#include <stdio.h>\n'
    + '#include <stdlib.h>\n'
    + '#include <string.h>\n';
  if (!src.includes(anchor)) {
    throw new Error('fixup qjsc-msvc-getopt: include anchor not found in src/qjsc.c — '
      + 'the pin moved and this shim must be re-derived, not silently skipped');
  }
  const shim = anchor + `
/* ---- MSVC ships no getopt (Windows tjs port; see build-tjs.cjs) ---- */
#if defined(_MSC_VER)
static char *optarg;
static int optind = 1;
static int tjs_optpos = 1;
static int getopt(int argc, char *const argv[], const char *optstring) {
    const char *spec;
    char c;
    if (tjs_optpos == 1) {
        if (optind >= argc || argv[optind][0] != '-' || argv[optind][1] == '\\0')
            return -1;
        if (argv[optind][1] == '-' && argv[optind][2] == '\\0') {
            optind++;
            return -1;
        }
    }
    c = argv[optind][tjs_optpos];
    spec = strchr(optstring, c);
    if (c == ':' || spec == NULL) {
        if (argv[optind][++tjs_optpos] == '\\0') {
            optind++;
            tjs_optpos = 1;
        }
        return '?';
    }
    if (spec[1] == ':') {
        if (argv[optind][tjs_optpos + 1] != '\\0') {
            optarg = &argv[optind][tjs_optpos + 1];
            optind++;
        } else if (optind + 1 < argc) {
            optarg = argv[optind + 1];
            optind += 2;
        } else {
            optind++;
            tjs_optpos = 1;
            return '?';
        }
        tjs_optpos = 1;
        return c;
    }
    if (argv[optind][++tjs_optpos] == '\\0') {
        optind++;
        tjs_optpos = 1;
    }
    return c;
}
#endif
`;
  fs.writeFileSync(f, src.replace(anchor, shim));
  console.log('fixup qjsc-msvc-getopt: applied (src/qjsc.c)');
}

function fixupModFsSyncMsvc(dir) {
  // cl.exe (MSVC-native Windows leg, Phase A CI proving run 2026-07-13) has
  // no <unistd.h> (mingw ships one), which txiki-sync-fs.patch (our own added
  // module) includes unconditionally, and lacks mode_t/ssize_t. _MSC_VER-guarded
  // so every POSIX/darwin leg keeps the byte-identical <unistd.h> path. There
  // used to be a <dirent.h> opendir/readdir emulation here too, over
  // FindFirstFileA: it failed WITHOUT setting errno, so a missing directory
  // threw a stale code (2.1.330 then called every Edit a sensitive file). The
  // sync readdir is libuv's uv_fs_scandir now (txiki-sync-readdir.patch, which
  // also drops the include). Since txiki-sync-fs-libuv.patch (2026-12-08) the
  // file calls no C library file function at all (every op is libuv's, on
  // every platform), so nothing from <unistd.h>, <io.h> or <direct.h> is used
  // any more; the includes and the mode_t/ssize_t typedefs below stay only
  // because this fixup anchors on that header block, and they are inert.
  // Sync-fs upstream candidate (see the patch header).
  const f = path.join(dir, 'src/mod_fs_sync.c');
  const src = fs.readFileSync(f, 'utf8');
  if (src.includes('MSVC has no <unistd.h>')) {
    console.log('fixup mod-fs-sync-msvc: already applied');
    return;
  }
  const anchor = '#include "private.h"\n'
    + '#include "utils.h"\n'
    + '#include <errno.h>\n'
    + '#include <fcntl.h>\n'
    + '#include <limits.h>\n'
    + '#include <stdlib.h>\n'
    + '#include <string.h>\n'
    + '#include <sys/stat.h>\n'
    + '#include <unistd.h>\n'
    + '\n'
    + '/* ---- mingw/Win32 CRT gaps (Windows tjs port Phase 1) ---- */\n'
    + '#if defined(_WIN32)\n'
    + '#include <io.h>\n'
    + '#include <direct.h>\n'
    + '#endif';
  if (!src.includes(anchor)) {
    throw new Error('fixup mod-fs-sync-msvc: anchor not found (mod_fs_sync.c changed under the pin — re-derive the fixup)');
  }
  const msvcTypes = '#if defined(_MSC_VER)\n'
    + '/* MSVC has no <unistd.h> (mingw ships one). The sync readdir is libuv\'s\n'
    + ' * uv_fs_scandir on every platform (txiki-sync-readdir.patch), so there is\n'
    + ' * no <dirent.h> and no opendir emulation here. */\n'
    + '#include <windows.h>\n'
    + '#include <stdio.h>\n'
    + '#include <stdlib.h>\n'
    + '/* POSIX types MSVC lacks (mingw has both via its POSIX headers, so these\n'
    + ' * are _MSC_VER-only and never redefine there). Unused since every call\n'
    + ' * here is libuv\'s (txiki-sync-fs-libuv.patch); kept as the fit for any\n'
    + ' * header that names them. ssize_t is SSIZE_T in <BaseTsd.h> (pulled in\n'
    + ' * by <windows.h> above). */\n'
    + 'typedef int mode_t;\n'
    + 'typedef SSIZE_T ssize_t;\n'
    + '#endif';
  const inject = '#if defined(_MSC_VER)\n'
    + '#ifndef _CRT_NONSTDC_NO_WARNINGS\n'
    + '#define _CRT_NONSTDC_NO_WARNINGS\n'
    + '#endif\n'
    + '#ifndef _CRT_SECURE_NO_WARNINGS\n'
    + '#define _CRT_SECURE_NO_WARNINGS\n'
    + '#endif\n'
    + '#endif\n'
    + '#include "private.h"\n'
    + '#include "utils.h"\n'
    + msvcTypes + '\n'
    + '#include <errno.h>\n'
    + '#include <fcntl.h>\n'
    + '#include <limits.h>\n'
    + '#include <stdlib.h>\n'
    + '#include <string.h>\n'
    + '#include <sys/stat.h>\n'
    + '#if !defined(_MSC_VER)\n'
    + '#include <unistd.h>\n'
    + '#endif\n'
    + '\n'
    + '/* ---- mingw/Win32 CRT gaps (Windows tjs port Phase 1) ---- */\n'
    + '#if defined(_WIN32)\n'
    + '#include <io.h>\n'
    + '#include <direct.h>\n'
    + '#endif';
  // MSVC's <sys/stat.h> defines the _S_IF* bits but NOT the POSIX S_IS*
  // test macros. stat_to_js uses S_ISREG/S_ISDIR/S_ISLNK; the file already
  // supplies an S_ISLNK fallback via #ifndef — join S_ISREG/S_ISDIR to that
  // same #ifndef block (mingw/POSIX already define all three, so the guards
  // make these inert there — no _MSC_VER needed, mirroring the existing
  // S_ISLNK). Without them MSVC parses S_ISREG(m) as an implicit function
  // call and the LINK fails (LNK2019, run 2026-07-13). <sys/stat.h> is
  // already included above these guards.
  const statAnchor = '#ifndef S_ISLNK\n#define S_ISLNK(m) (0)\n#endif';
  const statInject = '#ifndef S_ISREG\n#define S_ISREG(m) (((m) & _S_IFMT) == _S_IFREG)\n#endif\n'
    + '#ifndef S_ISDIR\n#define S_ISDIR(m) (((m) & _S_IFMT) == _S_IFDIR)\n#endif\n'
    + statAnchor;
  if (!src.includes(statAnchor)) {
    throw new Error('fixup mod-fs-sync-msvc: S_ISLNK anchor not found (mod_fs_sync.c changed under the pin — re-derive the fixup)');
  }
  fs.writeFileSync(f, src.replace(anchor, inject).replace(statAnchor, statInject));
  console.log('fixup mod-fs-sync-msvc: applied');
}

// ---- the JS bundle step's two inputs, PROVISIONED (scripts/provision-bundle-inputs.sh) --
//
// The gate below names what is missing; this is what stops it from having anything to name.
// It supplies the pinned esbuild and txiki's own bundled JS dependency tree WITHOUT npm,
// reading every version, URL and sha512 out of the pinned checkout's own package-lock.json
// (see that script's header — no table lives in this repo).
//
// SYNCHRONOUS, AND THAT IS A DESIGN CONSTRAINT, NOT AN ACCIDENT. esbuildBundles() is called
// ~110 lines ABOVE this file's one async continuation (`(async () => {`), which exists only
// because provisionCosmocc's fetch needs an await that CommonJS cannot express at top level.
// Provisioning with clode-net's async downloadFile would have forced that boundary UP past
// the source/regen exits — exactly the move that produced the "buildHostTjsc is not defined"
// incident test/build-tjs-continuation-scope.test.cjs exists for. So the fetch lives in a
// POSIX sh sibling and arrives here through spawnSync: no await, the boundary does not move,
// and the transport is the one the node-free bootstrap resolver already proves on alpine
// guests and minimal VMs. (That resolver's own filename is deliberately NOT written here:
// test/bootstrap-engine.test.cjs's shape guard refuses to let this file name it, because
// this file is the program being bootstrapped.)
//
// NEVER ON A WARM TREE. The `want` list is DERIVED from the same two readers the gate uses,
// so a checkout that already satisfies both inputs — every dev box, every cache-HIT leg —
// returns before anything is spawned and nothing touches the network.
//
// NOT A GATE. A failure here is logged, not thrown: bundleInputsRefusal re-derives the
// answer from the tree immediately below, so a partial provision is reported as "these are
// still missing" by the thing whose job that is, rather than as this function's exit code.
//
// SCOPE, said plainly: POSIX only. Windows is skipped because there is no shell this can
// spawn by an absolute POSIX path, and it costs nothing — the `--source-only` call site
// runs ONCE per matrix, on a runner, and the Windows runners have Node. The same wall is
// written down in test/bootstrap-engine.test.cjs and test/provision-bundle-inputs.test.cjs.
function provisionBundleInputs(dir) {
  if (process.platform === 'win32') return;
  const sh = path.join(repo, 'scripts/provision-bundle-inputs.sh');
  // A FIXED POINT, not one pass, and the gate's own header says why: "a package that is
  // missing cannot be asked what it needs". requiredPackages closes over the declared
  // dependencies of the packages that ARE installed, so on a cold tree the first round can
  // only see the seven DIRECT imports — @jridgewell/resolve-uri, @jridgewell/sourcemap-codec
  // and @jsr/std__streams are declared by parents that are not there yet. Measured: one pass
  // left exactly those three missing and the gate refused, correctly. So provision, re-derive
  // from the tree that now exists, and repeat until the derivation stops asking for anything.
  //
  // Bounded and PROGRESS-CHECKED rather than `while (missing.length)`: a package whose
  // extraction silently produced nothing would otherwise loop forever. A round that asks for
  // the same set it just asked for has stopped making progress, and stopping there hands the
  // gate a tree to describe instead of hanging the build.
  let asked = null;
  for (let round = 1; round <= 8; round++) {
    const want = [];
    if (!esbuildStatus(dir, process.env).bin) want.push('esbuild');
    for (const m of requiredPackages(dir).missing) want.push(m.pkg);
    if (!want.length) return;
    if (process.env.CLODE_OFFLINE === '1') {
      console.log(`bundle inputs: ${want.length} missing and CLODE_OFFLINE=1, so nothing will be `
        + 'fetched — the refusal below names them');
      return;
    }
    const key = want.slice().sort().join(' ');
    if (key === asked) {
      console.log(`bundle inputs: round ${round} would ask for exactly what round ${round - 1} `
        + 'already provisioned, so provisioning has stopped making progress — leaving the '
        + 'check below to describe the tree rather than looping');
      return;
    }
    asked = key;
    console.log(`bundle inputs: provisioning ${want.length} missing input(s) without npm `
      + `(round ${round}): ${want.join(', ')}`);
    const r = spawnSync('/bin/sh', [sh, dir, ...want], { stdio: 'inherit' });
    if (r.error || r.status !== 0) {
      console.log(`bundle inputs: provisioning did not complete (${r.error ? r.error.message : `exit ${r.status}`})`
        + ' — the check below says what is still missing and how else to supply it');
      return;
    }
  }
  console.log('bundle inputs: the derivation was still naming new packages after 8 rounds of '
    + 'provisioning — stopping, so the check below can describe the tree rather than looping');
}

let tjsDir;
if (buildOnly) {
  // The patched tree was constructed by a prior --source-only run (possibly on
  // a different host — CI builds inside a chroot the host prepared for).
  tjsDir = path.join(vendor, 'txiki.js');
  if (!fs.existsSync(path.join(tjsDir, 'CMakeLists.txt'))) {
    throw new Error(`--build-only: no txiki.js tree at ${tjsDir} (run --source-only first, or set CLODE_TJS_VENDOR)`);
  }
} else {
  tjsDir = ensureCheckout('txiki.js', 'https://github.com/saghul/txiki.js.git');
  applyPatches(tjsDir, 'txiki-');
  // quickjs-ng patches apply to the submodule checkout (paths are relative
  // to deps/quickjs, matching their a/quickjs.c form). Wired into the
  // mainline 2026-07-11 (canonical-LE plan Task 1) — previously these were
  // guest-campaign patches applied by hand (sparc/M4 scripts); cpool-align
  // is pure alignment padding and js_exepath-netbsd is NetBSD-only, so
  // mainlining them is behavior-neutral for every published leg.
  applyPatches(path.join(tjsDir, 'deps/quickjs'), 'quickjs-ng-');
  // lws-* patches apply to the libwebsockets submodule checkout (paths relative to
  // deps/libwebsockets, like the cosmo leg's libwebsockets-cosmo.patch, which touches
  // only lib/misc/sha-1.c). lws-proxy-connect.patch: a vhost's CONNECT can carry a
  // header block of the client's (lws_set_proxy_connect_headers), names an IPv6 target
  // in brackets, reports a proxy's refusal with its status line, takes an absolute-form
  // request target unslashed, and lws_set_proxy reads a bracketed IPv6 proxy's port.
  // txiki-fetch-proxy.patch calls into it. Applied BEFORE the fixups, whose lws
  // anchors (fixupLws*) it leaves alone.
  applyPatches(path.join(tjsDir, 'deps/libwebsockets'), 'lws-');
  // THE JS BUNDLE STEP'S INPUTS, CHECKED UP FRONT (scripts/bundle-inputs-gate.cjs).
  //
  // Everything below this line is ~50 source fixups and then esbuildBundles, and until
  // this call existed a checkout that could not possibly bundle got all of that done to it
  // first and THEN failed from inside the bundle step — with `spawnSync npm ENOENT` before
  // CLODE_ESBUILD existed; with a refusal naming only the bundler after it; and, handed a
  // CLODE_ESBUILD but no dep tree, with `Error: Command failed: <path>/esbuild` (measured
  // 2026-09-20 under the shim, which does not even surface esbuild's own "Could not
  // resolve" on stderr). None of those name the SECOND input the step has — txiki's own JS
  // dependency tree, which esbuild bundles into the engine — so none of them tell a
  // node-free operator what to provision.
  //
  // HERE, and not earlier: the gate derives the package list from the bare imports in
  // src/js/**, and the patch stack above edits src/js/** (six txiki-*.patch files do). No
  // patch adds a bare package import today, but reading the tree AFTER they apply means
  // that stays a fact about the code rather than an assumption this gate depends on. It is
  // still before every fixup and before the bundle step itself, which is what "refuse up
  // front" has to mean for a refusal to be worth reading.
  //
  // NOT A PROVISIONING STEP. It installs nothing and changes no behavior on a host that
  // has npm with no bundler — ensureEsbuild's `npm install` supplies both halves there, so
  // the gate stays silent. What it ends is the failure being SILENT UNTIL COLD: a build
  // that works only on a warm checkout, which is the "dev-box state hides bugs" shape this
  // tree keeps rediscovering.
  provisionBundleInputs(tjsDir);
  {
    const { findTool } = require(path.join(repo, 'libexec/clode-hosttools.cjs'));
    const refusal = bundleInputsRefusal({ dir: tjsDir, env: process.env, hasNpm: Boolean(findTool('npm')) });
    if (refusal) throw new Error(refusal);
  }
  fixupLwsDragonflySoPriority(tjsDir);
  fixupLwsIpv6PrefGuard(tjsDir);
  fixupMemMallocHOpenbsd(tjsDir);
  fixupLibuvSunosDefpath(tjsDir);
  fixupQjsSunosB64(tjsDir);
  fixupPosixSocketSunosMsghdr(tjsDir);
  fixupLibuvBsdForkSpawn(tjsDir);
  fixupLibuvMidnightbsd(tjsDir);
  fixupLwsHaikuMallocUsableSize(tjsDir);
  fixupLwsHaikuDirent(tjsDir);
  fixupLwsGetifaddrsPtrCast(tjsDir);
  fixupPosixSocketSockRdm(tjsDir);
  fixupLibuvHaikuStdioPipe(tjsDir);
  fixupTjsCmakeCxxOnlyForAda(tjsDir);
  fixupLibuvHrtimeOldDarwin(tjsDir);
  fixupLibuvStrnlenOldDarwin(tjsDir);
  fixupLibuvClockGettimeOldDarwin(tjsDir);
  fixupLibuvFsTimesOldDarwin(tjsDir);
  fixupLibuvSpawnCloexecOldDarwin(tjsDir);
  fixupLibuvOpenCloexecOldDarwin(tjsDir);
  fixupLibuvRssOldDarwin(tjsDir);
  fixupTjsStaticAssertOldDarwin(tjsDir);
  fixupLibuvUdpSsmOldDarwin(tjsDir);
  fixupLibuvMsgXOldDarwin(tjsDir);
  fixupLibuvKqueueExceptOldDarwin(tjsDir);
  fixupLibuvTtyKqueueOldDarwin(tjsDir);
  fixupLibuvPollBackendOldDarwin(tjsDir);
  fixupTjsHandleDump(tjsDir);
  fixupHttpclientAsyncDns(tjsDir);
  fixupLwsScandirOldDarwin(tjsDir);
  fixupMbedtlsMsTimeOldDarwin(tjsDir);
  fixupMbedtlsTls12RsaPss(tjsDir);
  fixupQjsHrtimeOldDarwin(tjsDir);
  fixupQjsX87FpcwI386Darwin(tjsDir);
  fixupQjsX87FpcwLabelStmt(tjsDir);     // netbsd-i386: label + declaration
  fixupLibuvEftypeAsNode(tjsDir);       // UV_EFTYPE numbered as the pinned node's libuv 1.52.1 does (Linux: -4028)
  fixupLibuvRiscvCpuRelax(tjsDir);      // netbsd-riscv64: .insn -> .word
  fixupLibuvUnsetenvOldDarwin(tjsDir);
  fixupLibuvNprocsOldDarwin(tjsDir);
  fixupLibuvBirthtimeOldDarwin(tjsDir);
  fixupLibuvSendfileOldDarwin(tjsDir);
  fixupLibuvThreadSetnameOldDarwin(tjsDir);
  fixupLibuvNoPosixSpawnOldDarwin(tjsDir);
  fixupLibuvThreadGetnameOldDarwin(tjsDir);
  fixupLibuvTtyPtyOldDarwin(tjsDir);
  fixupMbedtlsDarwinCSource(tjsDir);
  fixupLwsDarwinCSource(tjsDir);
  fixupPosixSocketLibprocOldDarwin(tjsDir);
  fixupLibuvCloseNocancelOldDarwin(tjsDir);
  fixupAtomicShim(tjsDir);
  fixupMimallocBuildBanner(tjsDir);
  fixupMimallocGitDescribe(tjsDir);
  // The bytecode regen rules. Applied HERE, in the source phase, with every
  // other CMakeLists fixup, so a tree handed to a later `--build-only` (the T2
  // VM legs sync the patched tree into a guest) already carries them — the
  // build phase never edits CMakeLists.txt. The pair table is a pure function
  // of the patched tree's stdlib listing, the same one the regen below uses.
  fixupTjsCmakeBytecodeRules(tjsDir, bytecodeBundlePairs(
    fs.readdirSync(path.join(tjsDir, 'src/js/stdlib')).filter((f) => f.endsWith('.js'))));
  fixupTjsCmakeWinStack(tjsDir);
  fixupLwsTxpacerPthreadWin(tjsDir);
  fixupModFsSyncMsvc(tjsDir);
  fixupImportMetaRequire(tjsDir);
  fixupImportMetaDeserialize(tjsDir);
  fixupQjsImportMetaByIdentity(tjsDir);
  fixupQjscMsvcGetopt(tjsDir);
  // cosmo patches apply LAST: they were generated against the fully-fixed-up
  // tree (their libuv udp.c context includes the SSM guard fixupLibuvUdpSsmOld-
  // Darwin adds), so they must go on top of every source fixup, not before them.
  if (cosmoTarget) applyCosmoPatches(tjsDir);
  // txiki.js's own dependency patches, last: where its configure step used to apply them.
  applyTxikiOwnPatches(tjsDir);
}

// ---- big-endian bundle regen, part 1: esbuild the plain-JS intermediates ----
// txiki git-tracks src/bundles/c/** as pre-compiled LITTLE-ENDIAN quickjs
// bytecode arrays (18 files) and gitignores the src/bundles/js/** intermediates
// they came from. On a BIG-ENDIAN target the host-order bytecode checksum fails
// at first boot ("SyntaxError: checksum error" -> vm.c TJS_NewRuntimeInternal
// assert -> SIGABRT) — the sparc S2 Wall #4, same wall on s390x. The fix is to
// regenerate the .c natively (= target endianness) from the JS bundles.
//
// The esbuild half is endian-NEUTRAL text, so it runs here in the source phase
// on the fast native host (even for a cross-emulated guest leg) — exactly the
// txiki Makefile's esbuild rules, pinned esbuild. The tjsc half (target-native
// bytecode) runs in the build phase, gated on the target being big-endian.
// Faithfully ports spike/quickjs/qemu/guest-sparc-s2.sh's regen stage.
const JS_BUNDLES = [
  { entry: 'src/js/polyfills/index.js', out: 'src/bundles/js/core/polyfills.js', extra: [] },
  { entry: 'src/js/core/index.js', out: 'src/bundles/js/core/core.js', extra: [] },
  { entry: 'src/js/run-main/index.js', out: 'src/bundles/js/core/run-main.js', extra: [] },
  { entry: 'src/js/run-repl/repl.js', out: 'src/bundles/js/core/run-repl.js', extra: ['--log-override:direct-eval=silent'] },
];
// ONE spelling for where the input manifest lives, shared by the writer (esbuildBundles,
// below) and the reader (assertEsbuildInputsCurrent, the buildOnly branch further down) —
// two literal copies of this path is exactly how a future rename of one and not the other
// would make the reader silently check nothing.
const ESBUILD_INPUTS_MANIFEST = 'src/bundles/js/.clode-inputs.json';
function esbuildBundles(dir) {
  const esbuild = ensureEsbuild(dir);
  const stdlib = fs.readdirSync(path.join(dir, 'src/js/stdlib')).filter((f) => f.endsWith('.js'));
  const common = ['--target=esnext', '--platform=neutral', '--format=esm', '--main-fields=main,module', '--minify', '--keep-names'];
  // INPUT MANIFEST (phase 4c-2b). Phase 4c-2's DEPENDS edge only reaches the 2 of 18
  // bundles tjsc compiles straight from src/js/** (internal/path, worker-bootstrap); the
  // other 16 pass through esbuild FIRST, and esbuild is a prebuilt PLATFORM BINARY (see
  // the buildOnly branch below) — a guest leg cannot exec the host's esbuild, so there can
  // be no cmake rule regenerating these there. The only thing `--build-only` CAN do is
  // PROVE the src/js/** inputs recorded for each bundle have not moved since the source
  // phase read them (the src/bundles/js/** outputs themselves are never re-hashed, so this
  // is evidence the inputs are unchanged, not a checksum of the bundle bytes) — and this
  // manifest — one sha256 per file esbuild actually read, per bundle — is that evidence.
  //
  // Recorded from esbuild's OWN --metafile, never a glob over src/js/**: esbuild follows
  // imports, so a bundle's true input set is a small SUBSET of the ~91 files under
  // src/js/**. A glob would count every unrelated file as an input to every bundle, so an
  // edit anywhere would fail every bundle's check — a false positive, and false positives
  // are how a gate trains people to bypass it.
  //
  // WHY THIS FILE LIVES IN THE CHECKOUT (src/bundles/js/.clode-inputs.json), not a build
  // dir: `--build-only` runs on a guest the T2 VM legs sync the PATCHED CHECKOUT into —
  // never a build directory (CLODE_TJS_BUILD/CLODE_TJS_OUT are both resolved on, and stay
  // on, the host that ran --source-only). A manifest the guest must read after the sync
  // has nowhere else to live that survives that sync unchanged.
  const manifest = {};
  const one = (entry, out, extra) => {
    fs.mkdirSync(path.join(dir, path.dirname(out)), { recursive: true });
    const metaFile = path.join(os.tmpdir(), `clode-esbuild-meta-${crypto.randomBytes(8).toString('hex')}.json`);
    run(esbuild, [path.join(dir, entry), '--bundle', `--outfile=${path.join(dir, out)}`,
      `--metafile=${metaFile}`, '--external:tjs:*', ...extra, ...common], { cwd: dir, shell: process.platform === 'win32' });
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    fs.rmSync(metaFile, { force: true });
    const inputs = {};
    for (const inputPath of Object.keys(meta.inputs)) {
      // esbuild already reports these relative to `cwd` (== dir) with forward slashes
      // (verified against the pinned 0.28.1 binary, both a relative and an absolute entry
      // path); normalized again anyway so a Windows host can never make this manifest
      // diverge from what a POSIX guest computes at check time.
      const rel = inputPath.split(path.sep).join('/');
      inputs[rel] = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, inputPath))).digest('hex');
    }
    manifest[out] = inputs;
  };
  for (const b of JS_BUNDLES) one(b.entry, b.out, b.extra);
  for (const f of stdlib) {
    one(`src/js/stdlib/${f}`, `src/bundles/js/stdlib/${f}`, ['--external:tjs:*', '--external:buffer', '--external:crypto']);
  }
  fs.writeFileSync(path.join(dir, ESBUILD_INPUTS_MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`esbuilt ${JS_BUNDLES.length + stdlib.length} plain-JS bundles for the BE regen path`);
}
// esbuild @ the txiki pin, resolved from the checkout's own node_modules
// (installed on demand — no repo-root dep, no npx network guess).
// THE ONE PLACE THE SOURCE PHASE STILL NEEDS NODE, and the seam out of it.
//
// `npm install esbuild` is how this has always got its bundler, and npm is a
// Node program. Every other phase of this script is now proven to run under the
// tjs engine with no Node on PATH at all (test/build-tjs-no-node.test.cjs runs
// --source-only and --build-only that way; --regen-only takes --build-only's
// handling and was measured the same). This function is what still doesn't.
//
// It was ALSO invisible. A node-free host with a WARM checkout sails past,
// because node_modules/.bin/esbuild already exists and the existsSync below
// short-circuits — which is precisely the state the acceptance test copies. A
// cold checkout on the same host died with `Error: spawnSync npm ENOENT`: a
// message naming neither esbuild, nor the pin, nor anything to do about it.
//
// So two changes, neither of which is the provisioning answer:
//   * CLODE_ESBUILD — hand it a binary and npm is never consulted. This is the
//     seam a future host-provision entry (or a fetch-verify download of the
//     prebuilt @esbuild/<plat>-<arch> tarball, the shape provisionCosmocc
//     already uses) plugs into, and it makes the source phase Node-free TODAY
//     for anyone who has an esbuild.
//   * an honest refusal when there is no esbuild and no npm, naming the pin,
//     the path it looked in, and the override. A user WILL hit this the first
//     time a node-free leg starts cold.
// It is deliberately NOT a silent fallback to some esbuild found on PATH: the
// pin is load-bearing (a different esbuild minifies differently, so the bundles
// and therefore the bytecode arrays change), and picking up an unpinned one
// behind the operator's back is how that would ship unnoticed.
function ensureEsbuild(dir) {
  // Kept INSIDE the function rather than lifted to a module const: test/esbuild-edge.cjs
  // extracts this function's text and evaluates it standalone (extractFunction +
  // new Function), so a free name declared elsewhere in the file is a ReferenceError
  // there — which is exactly how a lifted `ESBUILD_PIN` broke that row.
  const pin = 'esbuild@0.28.1';
  const override = process.env.CLODE_ESBUILD;
  if (override) {
    if (!fs.existsSync(override)) {
      throw new Error(`CLODE_ESBUILD=${override} does not exist — point it at an `
        + `${pin} executable, or unset it to let npm install one into the checkout`);
    }
    console.log(`using CLODE_ESBUILD=${override} for the JS bundle regen (expected ${pin})`);
    return override;
  }
  const bin = path.join(dir, 'node_modules', '.bin', process.platform === 'win32' ? 'esbuild.cmd' : 'esbuild');
  if (fs.existsSync(bin)) return bin;
  const { findTool } = require(path.join(repo, 'libexec/clode-hosttools.cjs'));
  if (!findTool('npm')) {
    throw new Error(`the source phase needs ${pin} to build the js bundles, and this checkout `
      + `has none at ${bin}.\nThere is no \`npm\` on PATH to install one with — npm is a Node `
      + 'program, so a host with no Node has none.\nSet CLODE_ESBUILD to an '
      + `${pin} executable, or run this phase on a host that has Node.`);
  }
  console.log(`installing ${pin} into the txiki checkout for the JS bundle regen ...`);
  run('npm', ['install', '--no-save', '--no-audit', '--no-fund', pin], { cwd: dir, shell: process.platform === 'win32' });
  return bin;
}
// THE PREMISE, CHECKED — the same move as assertBytecodeRulesPresent, one edge over.
// The presence check just below (inherited from phase 4c-2b task 1) only proves the 16
// esbuilt bundles EXIST; it says nothing about whether they came from the src/js/** that is
// on disk NOW. A --build-only guest can receive a checkout whose src/bundles/js/** was
// esbuilt at some earlier instant — an older --source-only, or a warm tree re-synced after
// a patch changed one input — and the presence check alone would pass it: the original
// defect, moved one edge over, exit 0 and a stale engine. `--build-only` can never re-run
// esbuild here (see the header above ensureEsbuild), so the only thing left to do is PROVE
// the recorded INPUTS have not moved since the source phase read them, using esbuildBundles'
// own manifest (ESBUILD_INPUTS_MANIFEST) as the evidence: re-hash every recorded input and
// compare. NOTE what this does NOT prove: the src/bundles/js/** bytes on disk are never
// re-hashed, so a truncated or torn-synced bundle whose inputs still match would pass. That
// is a real gap (filed), not something this check's name or comments should claim to close.
//
// THE MANIFEST'S OWN ABSENCE is handled the same way assertBytecodeRulesPresent handles a
// pre-4c-2 tree: REFUSE, not warn-and-proceed. A tree from before this phase (4c-2b) has no
// manifest to check against, and "no evidence" silently read as "assume it's current" is
// the exact shape of how the original defect shipped for years with a clean exit code — an
// unverifiable premise on this edge is the failure this check exists to end, not a warm-tree
// inconvenience to be lenient about. The remedy is the one command
// assertBytecodeRulesPresent already names for the sibling premise.
function assertEsbuildInputsCurrent(tjsDir, expected) {
  const manifestPath = path.join(tjsDir, ESBUILD_INPUTS_MANIFEST);
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`--build-only: ${manifestPath} does not exist, so nothing proves the js `
      + 'bundles on disk were esbuilt from the src/js/** on disk now.\n'
      + '  CAUSE: this tree was prepared by a source phase that predates the input-manifest '
      + 'fixup (phase 4c-2b), and --build-only deliberately never re-esbuilds to check on its '
      + 'own.\n'
      + '  FIX: on the host that prepared this tree, re-run the source phase — '
      + '`node scripts/build-tjs.cjs --source-only` — or delete the checkout and let it be '
      + 're-prepared. A --build-only guest (no outbound DNS, cannot clone) cannot run this '
      + 'fix itself.');
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  // A Set so one shared helper file changing does not repeat itself once per bundle that
  // imports it — the naming below is meant for a human to read, not to count.
  const stale = new Set();
  for (const out of expected) {
    const inputs = manifest[out];
    if (!inputs) { stale.add(`${out} (bundle not recorded in the manifest)`); continue; }
    // esbuildBundles can never emit a bundle with zero recorded inputs — every bundle
    // records at least its own entry point. A `{}` value is not "nothing changed", it is
    // the manifest never having been written honestly for this bundle (e.g. a hand-rolled
    // fixture) — treat it as stale rather than letting an empty map pass for free.
    if (Object.keys(inputs).length === 0) {
      stale.add(`${out} (recorded with zero inputs, which esbuildBundles never emits)`);
      continue;
    }
    for (const inputRel of Object.keys(inputs)) {
      const inputAbs = path.join(tjsDir, inputRel);
      if (!fs.existsSync(inputAbs)) { stale.add(`${inputRel} (recorded input, now missing)`); continue; }
      const gotHash = crypto.createHash('sha256').update(fs.readFileSync(inputAbs)).digest('hex');
      if (gotHash !== inputs[inputRel]) stale.add(inputRel);
    }
  }
  if (stale.size) {
    const named = [...stale];
    // "recorded input(s)", not "src/js/** input(s)": the recorded set also includes
    // node_modules/** (an imported package like uuid) and package.json, so naming only
    // src/js/** points a reader at the wrong directory for some failures.
    throw new Error(`--build-only: ${named.length} recorded input(s) changed since the `
      + `esbuilt bundles on disk were built from them: ${named.slice(0, 5).join(', ')}`
      + `${named.length > 5 ? ' ...' : ''}\n`
      + '  CAUSE: the bundles under src/bundles/js/** were esbuilt from DIFFERENT source '
      + 'bytes than the ones on disk now — a patch landed since the last source phase, or a '
      + 'stale tree/manifest pair was reused.\n'
      + '  FIX: on the host that prepared this tree, re-run the source phase — '
      + '`node scripts/build-tjs.cjs --source-only`. A --build-only guest (no outbound DNS, '
      + 'cannot clone) cannot run this fix itself.');
  }
}
if (buildOnly) {
  // The source phase already esbuilt these, possibly on a DIFFERENT-OS host
  // (the T2 VM legs sync the tree into a BSD/Solaris guest). The checkout's
  // node_modules carries the host-platform esbuild binary, which such a guest
  // cannot exec — so the build phase never runs esbuild; it only verifies the
  // source phase delivered the bundles the BE-regen path may need.
  const stdlib = fs.readdirSync(path.join(tjsDir, 'src/js/stdlib')).filter((f) => f.endsWith('.js'));
  const expected = [
    ...JS_BUNDLES.map((b) => b.out),
    ...stdlib.map((f) => `src/bundles/js/stdlib/${f}`),
  ];
  const missing = expected.filter((p) => !fs.existsSync(path.join(tjsDir, p)));
  if (missing.length) {
    throw new Error(`--build-only: ${missing.length} js bundle(s) missing (run --source-only first): ${missing.slice(0, 3).join(', ')}${missing.length > 3 ? ' ...' : ''}`);
  }
  // Presence proven; now prove CURRENCY (see assertEsbuildInputsCurrent's header just
  // above) — two different failures, two different messages, exactly like
  // assertBytecodeRulesPresent's sibling premise on the bytecode edge.
  assertEsbuildInputsCurrent(tjsDir, expected);
  console.log(`js bundles verified present AND current (${expected.length}, esbuilt by the source phase, inputs unchanged since)`);
} else {
  esbuildBundles(tjsDir);
}

// ---- bytecode regen: pure helpers -----------------------------------------
// These live HERE, above the source/regen exits, rather than beside the regen
// that uses them: --regen-only runs the regen before this point in the file, so
// anything it needs must already be initialized here. (That mattered literally
// when a `const` lived in this block and the regen path read it from the
// temporal dead zone; only hoisted function declarations remain now, but the
// ordering constraint is the same one and is why the block stays put.)
// Pure declarations, so moving them changes nothing else.
// Extracted as standalone pure functions (no fs/process access beyond their
// arguments) so test/tjs-bytecode-regen.test.cjs can pull them out of this
// file (the extractFunction pattern test/tjs-build-hermeticity.test.cjs
// already uses) and unit-test the staleness logic without needing a real
// cmake/tjsc build.
//
// The full list of {outC, name, prefix, inJs} pairs tjsc regenerates. A pure
// function of the stdlib directory listing, so a test can drive it with a
// fake list instead of a real checkout.
function bytecodeBundlePairs(stdlibFiles) {
  return [
    { outC: 'src/bundles/c/core/polyfills.c', name: 'tjs:internal/polyfills', prefix: 'tjs__', inJs: 'src/bundles/js/core/polyfills.js' },
    { outC: 'src/bundles/c/core/core.c', name: 'tjs:internal/bootstrap', prefix: 'tjs__', inJs: 'src/bundles/js/core/core.js' },
    { outC: 'src/bundles/c/core/run-main.c', name: 'tjs:internal/run-main', prefix: 'tjs__', inJs: 'src/bundles/js/core/run-main.js' },
    { outC: 'src/bundles/c/core/run-repl.c', name: 'tjs:internal/run-repl', prefix: 'tjs__', inJs: 'src/bundles/js/core/run-repl.js' },
    { outC: 'src/bundles/c/core/worker-bootstrap.c', name: 'tjs:internal/worker-bootstrap', prefix: 'tjs__', inJs: 'src/js/worker/worker-bootstrap.js' },
    { outC: 'src/bundles/c/internal/path.c', name: 'tjs:internal/path', prefix: 'tjs__internal_', inJs: 'src/js/internal/path.js' },
    ...stdlibFiles.map((f) => {
      const n = f.replace(/\.js$/, '');
      return { outC: `src/bundles/c/stdlib/${n}.c`, name: `tjs:${n}`, prefix: 'tjs__', inJs: `src/bundles/js/stdlib/${f}` };
    }),
  ];
}
// THERE IS NO STALENESS CHECK HERE ANY MORE, AND THAT IS THE POINT (phase
// 4c-2). What stood here was a tripwire: bundleFingerprint() hashed the JS
// bundle bytes, regen stamped that hash into the generated .c, and
// assertBytecodeFresh() re-read it right before the compile to answer "is this
// .c still the one this .js produces?". It existed because regeneration was an
// IMPERATIVE step the build could skip, forget, or run in the wrong order —
// staleness was a state the build could genuinely be in, so it needed a
// detector.
//
// It is not such a state any more. src/bundles/c/** is now a cmake OUTPUT with
// a DEPENDS edge on its src/bundles/js/** input (fixupTjsCmakeBytecodeRules
// above), so an array older than its source is not a condition to detect — it
// is a condition cmake rebuilds away before anything can compile it. A detector
// for it would keep alive the idea that the build can be in a state it can no
// longer reach, and would be the SECOND mechanism claiming responsibility for
// bytecode freshness; two things doing one job is exactly how the original
// silent drop hid for as long as it did.
//
// What survives is a PROVENANCE STAMP, not a freshness check, and the
// difference is that it carries no hash to compare anything against. It exists
// solely because ci/guest/ci-guest-bake.sh:78 refuses to bake a tree
// that does not carry it: the netbsd-sparc guest compiles a tree prepared by
// --regen-only and its own cmake never gets a CLODE_HOST_TJSC, so for THAT one
// path "did anybody regenerate this tree?" is still a real, unanswerable-from-
// inside-the-guest question. (test/engine-api-floor.test.cjs:159 guards that
// the bake keeps asking it.)
function regenStampTrailer(inJs) {
  return `\n/* clode:bytecode-regen src=${inJs} */\n`;
}

// os.cpus() is EMPTY on Haiku's node (tag run 2026-07-10: cmake --build
// -j 0 → usage text) — floor at 1; node-on-Haiku report candidate.
// Declared HERE (above the source/regen exits) because --regen-only builds a
// host-native tjsc and never reaches the target compile below.
const jobs = String(Math.max(1, cpus().length));
// The cmake BUILD root. Declared here (rather than beside buildDir, ~250 lines
// down) for the same reason as `jobs`: --regen-only needs it for its
// host-native tjsc build dir and exits before the target compile.
const buildRoot = process.env.CLODE_TJS_BUILD || path.join(localScratchRoot(), 'clode-tjs-build');

// ---- everything below runs inside an async continuation ---------------------
// ONE await survives the ESM->CJS conversion: provisionCosmocc() fetches the
// 441MB cosmocc zip over the network, and clode-net's downloadFile is genuinely
// async (built-in fetch; there is no sync seam and curl/wget are deliberately
// gone). CommonJS has no top-level await, and the node-shim's loader.cjs hosts
// CommonJS only — which is the whole reason this file stopped being ESM — so the
// remaining build phases are handed to an async arrow instead.
//
// THE BODY IS DELIBERATELY NOT INDENTED. Indenting it would rewrite ~600 lines
// this conversion does not otherwise touch, destroying `git blame` on every build
// phase and breaking the source-text gates (test/msvc-getopt-shim.test.cjs,
// test/tjs-darwin-poll-fixup.test.cjs, test/tjs-build-hermeticity.test.cjs,
// test/tjs-bytecode-regen.test.cjs) that slice this file by column-0
// `function <name>` anchors.
//
// THE BOUNDARY IS HERE, ABOVE THE --regen-only EXIT, AND THAT IS THE WHOLE POINT
// (fix round 1). It opened ~55 lines lower at first, which left `if (regenOnly)`
// at module top level calling four functions that had moved INSIDE the arrow:
// `function` declarations hoist to the ARROW's scope, not the module's, so
// `node scripts/build-tjs.cjs --regen-only` died with "buildHostTjsc is not
// defined" before the catch below was even attached. The qemu guest-bake legs run
// exactly that command (.github/actions/build-leg/action.yml). A lexical check for
// const/let reads found nothing, because hoisted function declarations are the one
// category that looks fine in such a scan and breaks anyway — when a scope
// boundary moves, `function` declarations must be swept SEPARATELY, which is now
// what the build-tjs-continuation-scope guard does on every run.
//
// Opening it here rather than moving the block down keeps statement order exactly
// as it was, puts both early exits under the catch below, and leaves every line
// between here and EOF where it already sat. Nothing above this line reads a
// binding declared below it (swept for functions, const, let and destructures;
// the only hits are parameter names that shadow, e.g. dropStaleCmakeCache's
// `buildDir`).
//
// For a non-cosmo build — every shipping leg — the arrow runs to completion
// synchronously in this same tick, exactly as the top-level statements did.
(async () => {
// --regen-only: the whole point of the mode, and — since phase 4c-2 — the ONLY
// caller of regenBytecodeArrays left. Every other build path reaches `cmake
// --build`, where the injected rules regenerate as a dependency edge; this one
// never does. It builds a host-native tjsc from this same patched tree,
// regenerates imperatively, and stops, leaving a source tree whose
// src/bundles/c/** already reflects our src/js/** patches, ready to be tarred
// and compiled somewhere that cannot run this script at all (the netbsd-sparc
// guest: no node, and its hand-rolled cmake passes no CLODE_HOST_TJSC, so the
// rules stay inert there by design and it compiles what we hand it).
if (regenOnly) {
  const stdlib = fs.readdirSync(path.join(tjsDir, 'src/js/stdlib')).filter((f) => f.endsWith('.js'));
  const pairs = bytecodeBundlePairs(stdlib);
  const tjsc = buildHostTjsc(tjsDir, path.join(buildRoot, `regen-only-${targetToken(tjsDir)}`, 'build-host-tjsc'),
    'no target compile happens here — the tree is compiled elsewhere (in-guest)');
  regenBytecodeArrays(tjsDir, tjsc, pairs);
  console.log(`source tree REGENERATED and ready: ${tjsDir}`);
  process.exit(0);
}

if (sourceOnly) {
  console.log(`source tree ready: ${tjsDir}`);
  process.exit(0);
}

// -DTJS_USE_ADA=OFF: our recipe selects the plain-C wurl URL parser (the
// ada-ectomy). The upstream-facing patch keeps the option's default ON;
// only OUR build flips it. Kills the C++20 toolchain requirement and libc++.
const cmakeArgs = ['-DCMAKE_BUILD_TYPE=Release', '-DTJS_USE_ADA=OFF'];
if (wantStatic) {
  cmakeArgs.push('-DBUILD_WITH_FFI=OFF', '-DCMAKE_EXE_LINKER_FLAGS=-static');
}
if (!wantWasm) {
  cmakeArgs.push('-DBUILD_WITH_WASM=OFF');
}
if (!wantMimalloc) {
  cmakeArgs.push('-DBUILD_WITH_MIMALLOC=OFF');
}
if (!wantFfi) {
  cmakeArgs.push('-DBUILD_WITH_FFI=OFF');
}
// cosmo: provision cosmocc and point the build at the cosmo cross toolchain +
// the rest of the lean profile. Done HERE (before crossFile is read below) so
// the toolchain file and CLODE_COSMOCC are in the environment cmake sees. The
// extra OFFs match the verified recipe (cosmo-fidelity-run.md §1.4): SQLITE/LTO
// and the CLI's mimalloc are dropped so nothing pulls a dep cosmocc can't build.
if (cosmoTarget) {
  const cosmoccBin = await provisionCosmocc();
  process.env.CLODE_COSMOCC = cosmoccBin;
  // cosmocc's cosmoar/cosmoranlib wrappers `exec` their per-arch backends
  // (x86_64-linux-cosmo-ranlib, ...) by BARE name — those live in the cosmocc
  // bin dir, so it MUST be on PATH when cmake drives the archive/index step or
  // the static libs get no symbol index and the tjs-cli link fails undefined.
  if (!(process.env.PATH || '').split(path.delimiter).includes(cosmoccBin)) {
    process.env.PATH = `${cosmoccBin}${path.delimiter}${process.env.PATH || ''}`;
  }
  if (!process.env.CLODE_TJS_CROSS_FILE) {
    process.env.CLODE_TJS_CROSS_FILE = path.join(repo, 'scripts/cosmo.toolchain.cmake');
  }
  cmakeArgs.push('-DBUILD_WITH_SQLITE=OFF', '-DBUILD_WITH_LTO=OFF',
    '-DLWS_WITH_SQLITE3=OFF', '-DQJS_BUILD_CLI_WITH_MIMALLOC=OFF');
}
// macOS floor (darwin-x64 floor walk, spec 2026-07-11): release legs pin a
// deployment target and an honest OLD SDK, so every post-floor API is a
// compile error in CI — not a runtime crash on real old hardware (the
// -mmacosx-version-min-against-modern-SDK shortcut weak-links 10.12+
// symbols and dies on the box; rejected). Arch is pinned explicitly
// whenever a floor is set: never trust the runner default once targets are
// pinned. ci-tier and local builds leave these unset (stock SDK, no floor).
// Cross-compile (the darwin-ppc walk, Phase C): CLODE_TJS_CROSS_FILE points
// at a CMake toolchain file (scripts/darwin-ppc.toolchain.cmake) that owns
// ALL target config — compiler triple, deployment floor, warning demotions.
// The macOS-native OSX_* flags below assume a real macOS host (xcodebuild)
// and are skipped when cross; so is the -DCMAKE_C_FLAGS demotion push, which
// would clobber the toolchain file's -mmacosx-version-min (the demotions
// live in the toolchain file's *_FLAGS_INIT instead).
const crossFile = process.env.CLODE_TJS_CROSS_FILE || '';
if (crossFile) {
  if (!fs.existsSync(crossFile)) throw new Error(`CLODE_TJS_CROSS_FILE: no file at ${crossFile}`);
  cmakeArgs.push(`-DCMAKE_TOOLCHAIN_FILE=${path.resolve(crossFile)}`);
}
// Native Windows compiler selection. MSVC cl.exe is the canonical compiler — the
// shipping windows-amd64 / windows-arm64 publisher legs build with it (scripts/
// tjs-legs.mjs msvc:true; the VS dev env is activated in build-leg so cl + the
// Windows SDK + ninja are on PATH) — so on a native win32 build it is the DEFAULT
// and needs NO env flag. mingw is retired, kept only as an explicit opt-in:
// CLODE_TJS_WIN_MINGW=1 selects the hosted gcc-posix toolchain instead. Both force
// Ninja because cmake's default Windows generator is multi-config Visual Studio,
// which puts the binary outside build/tjs/'s expected layout. A cross toolchain
// file (crossFile) owns compiler selection and excludes both. cl needs no
// -Wno-error demotion (txiki applies -Werror only on its Unix path); mingw gcc does
// (handled by the !winMsvc branch at :~1870).
const winMingw = process.env.CLODE_TJS_WIN_MINGW === '1';
if (winMingw && crossFile) {
  throw new Error('CLODE_TJS_WIN_MINGW and CLODE_TJS_CROSS_FILE are mutually exclusive (native-hosted vs cross)');
}
// CLODE_TJS_WIN_MSVC=1 is still accepted (now redundant on win32) for back-compat;
// still loud if it conflicts with an explicit mingw/cross request.
if (process.env.CLODE_TJS_WIN_MSVC === '1' && (crossFile || winMingw)) {
  throw new Error('CLODE_TJS_WIN_MSVC is exclusive with CLODE_TJS_WIN_MINGW / CLODE_TJS_CROSS_FILE');
}
const winMsvc = !winMingw && !crossFile
  && (process.platform === 'win32' || process.env.CLODE_TJS_WIN_MSVC === '1');
if (winMingw) {
  cmakeArgs.push('-G', 'Ninja', '-DCMAKE_C_COMPILER=gcc', '-DCMAKE_CXX_COMPILER=g++');
} else if (winMsvc) {
  cmakeArgs.push('-G', 'Ninja', '-DCMAKE_C_COMPILER=cl', '-DCMAKE_CXX_COMPILER=cl');
}
// 32-bit targets lacking libatomic (ppc/sparc): link the __atomic_*_8 shim.
if (process.env.CLODE_TJS_ATOMIC_SHIM === '1') {
  cmakeArgs.push('-DCLODE_ATOMIC_SHIM=ON');
}
// The old-Darwin poll(2) backend (see the guard at the top + the fixup). OFF by
// default: kqueue stays the backend for every 10.6+/modern darwin leg.
if (darwinPoll) {
  cmakeArgs.push('-DCLODE_DARWIN_POLL=ON');
}
// ccache (spec 4c3, task 1 — "wire it, optionally"): a compiler launcher wraps whatever
// CMAKE_C_COMPILER already resolved to (gcc, cl, or a cross toolchain file's compiler), it
// does not replace it, so the probe runs on every leg, native or cross. Three outcomes, and
// the asymmetry between them is load-bearing (see scripts/ccache-launcher.cjs): found ->
// push the launcher; EXPLICIT CLODE_TJS_CCACHE=0 -> push an EMPTY value, because cmake
// persists CMAKE_C_COMPILER_LAUNCHER in CMakeCache.txt and this script reuses build dirs, so
// pushing nothing would leave yesterday's launcher in force; simply absent -> push NOTHING,
// keeping cmakeArgs byte-identical to its pre-feature self.
//
// AND IT SAYS WHICH ONE HAPPENED, on every build, in one greppable line. Not decoration: the
// old comment here asserted the tool was on "no leg today, this box included", which was
// FALSE — GitHub's windows-latest image ships one at C:\Strawberry\c\bin\ccache.EXE via
// Strawberry Perl, on the PATH of the windows-amd64 engine leg — and nobody could tell from
// a CI log, because nothing in it named ccache OR the cmake flags. Decide once, log that
// decision, apply that same object: the log and the cmake command line cannot disagree.
//
// AND IT DECLINES A COMPILER IT HAS NOT BEEN PROVEN WITH. compilerFromCmakeArgs() reads back
// the compiler THIS BUILD just selected -- `-DCMAKE_C_COMPILER=cl` on the MSVC publishers,
// `gcc` on the opt-in mingw path -- and ccache refuses cl: its MSVC support is partial and
// unverified here, and the Windows legs are exactly the ones where the object-grain
// reproducibility harness is skipped. Not "if Windows": a mingw (gcc) build on the same host
// keeps its cache.
//
// THIS BLOCK MUST STAY BELOW THE COMPILER-SELECTION PUSH ABOVE, because it reads cmakeArgs as
// they stand right now; moved up, the decline silently stops firing. Guarded
// (`ccache-declines-untrusted-compiler` in test/ccache.test.cjs), not merely commented.
const ccache = ccacheDecision({ compiler: compilerFromCmakeArgs(cmakeArgs) });
console.error(describeCcacheDecision(ccache));
applyCcacheDecision(cmakeArgs, ccache);

// Deterministic STATIC ARCHIVES (scripts/ar-determinism.cjs, whose header carries the
// measurement). Same shape as the ccache block directly above and for the same reason: decide
// ONCE, LOG that decision on every build whichever way it went, then apply the object that was
// logged. c2067a0's lesson was that an invisible build decision hides for an unknown number of
// runs; this one hid worse -- twelve NetBSD legs shipped non-reproducible archives and no log
// line anywhere was even wrong, because there was no log line.
//
// ALSO BELOW THE TOOLCHAIN-FILE PUSH, and for a sharper reason than ccache's: on the cross
// legs the archiver is the TARGET's, named inside the toolchain file, and resolveArchivers
// hands that file to `cmake -P` to find out which binary that is. Moved above the push at
// line ~3705 it would silently probe the HOST's ar and answer the wrong question.
const arDet = arDeterminismDecision(resolveArchivers({
  cmakeArgs,
  toolchainFile: crossFile ? path.resolve(crossFile) : '',
}));
console.error(describeArDeterminismDecision(arDet));
applyArDeterminismDecision(cmakeArgs, arDet);
// Build hermeticity: keep cmake's find_*() out of third-party package-manager
// prefixes. Root cause (verified twice on this dev Mac, 2026-07-31): its cmake
// is pkgsrc's (/opt/pkg/bin/cmake), and a pkgsrc-built cmake bakes ITS OWN
// prefix into CMAKE_SYSTEM_PREFIX_PATH ahead of /usr and the SDK:
//   /opt/homebrew;/opt/pkg;/usr/local;/usr;/;...;<SDK>/usr;/sw;/opt/local
// txiki's CMakeLists.txt does an UNPINNED find_library/find_path for libffi
// (BUILD_WITH_FFI is on by default), so both resolved into pkgsrc. Two
// failures came from that, both observed:
//   (a) the built engine dynamically linked /opt/pkg/lib/libffi.8.dylib
//       (`otool -L build/tjs/macos-26-arm64/tjs`) — an engine that cannot run
//       on any machine without pkgsrc installed at that exact path;
//   (b) -I/opt/pkg/include landed SECOND in the tjs target's include path,
//       ahead of every vendored path, so txiki's OWN sources compiled
//       against pkgsrc's uv.h instead of the vendored deps/libuv one. Two
//       different uv_loop_t layouts linked into one binary, and it SIGABRTed
//       before its first line of JS.
// CMAKE_IGNORE_PREFIX_PATH (cmake >= 3.23) strips these roots from EVERY
// find_*() call project-wide — the general fix (the next unpinned
// find_library() txiki adds is covered too), not a per-package workaround.
// NATIVE builds only: a cross toolchain file (CLODE_TJS_CROSS_FILE) already
// sets CMAKE_FIND_ROOT_PATH_MODE_* to ONLY and owns target config end-to-end
// (darwin-ppc, cosmo, ...) — stacking a host-side ignore-list on top would
// fight the toolchain file, not help it, and the cross legs cross-provision
// their own deps rather than reaching into a host package manager anyway.
//
// PKG_MANAGER_ROOTS is the ONE shared list for both halves of this
// protection — the cmake ignore-prefix-path push right below AND the
// post-build dependency-check denylist further down (checkHermeticDeps).
// These two used to be separate arrays (PKG_MANAGER_PREFIXES vs
// PKG_MANAGER_ROOTS) and drifted: PKG_MANAGER_PREFIXES omitted /usr/pkg,
// so on a NATIVE NetBSD build (netbsd-amd64, publish:true — NetBSD's own
// cmake platform module puts /usr/pkg in CMAKE_SYSTEM_PREFIX_PATH) cmake
// was free to link /usr/pkg/lib/libffi.so with nothing stopping it, and
// the build died on its LAST step with a message asserting
// CMAKE_IGNORE_PREFIX_PATH "should have kept cmake's find_*() from ever
// resolving into this prefix" — which was a lie for /usr/pkg specifically,
// since it was never in the ignore list to begin with. One array, used in
// both places, makes that drift structurally impossible.
//
// /usr/pkg is safe to add here: CMAKE_IGNORE_PREFIX_PATH only affects
// find_library/find_path/find_package-style searches, NOT find_program
// (which walks $PATH, unaffected by this variable) — so ignoring /usr/pkg
// as a find_*() PREFIX cannot break discovery of /usr/pkg/bin/{cmake,gmake,
// ninja,node} on NetBSD. Confirmed empirically against cmake 4.3.3 and by
// this repo's own post-fix CMakeCache.txt (task-10-report.md), which shows
// CMAKE_MAKE_PROGRAM=/opt/pkg/bin/gmake resolved via PATH search
// coexisting fine with CMAKE_IGNORE_PREFIX_PATH=/opt/pkg. Do not remove
// /usr/pkg from this list "to be safe" — that reintroduces the exact gap
// this comment documents.
//
// The list itself now lives in scripts/depscan-verdict.cjs (imported at the
// top of this file) because the post-build denylist moved there with the rest
// of the verdict logic. It stays ONE definition for the same reason it became
// one in the first place: two hand-maintained copies drifted, /usr/pkg went
// missing from the cmake half, and native NetBSD broke.
// CMAKE_IGNORE_PREFIX_PATH shipped in cmake 3.23, asked through the one version order
// (libexec/version-compare.cjs, whose table test holds the arithmetic).
const CMAKE_IGNORE_PREFIX_PATH_SINCE = '3.23';
if (!crossFile) {
  const cmakeVerOut = runOut('cmake', ['--version']);
  const cmakeVerMatch = cmakeVerOut.match(/(\d+)\.(\d+)\.(\d+)/);
  if (cmakeVerMatch && compareVersions(cmakeVerMatch[0], CMAKE_IGNORE_PREFIX_PATH_SINCE) >= 0) {
    cmakeArgs.push(`-DCMAKE_IGNORE_PREFIX_PATH=${PKG_MANAGER_ROOTS.join(';')}`);
  } else {
    // Loud, not silent: an old-cmake native leg builds WITHOUT this
    // protection. The post-build hermeticity check (below, after the smoke
    // test) is the backstop that still catches a package-manager dep landing
    // in the shipped binary — it just can't be prevented at configure time here.
    console.error(`build-tjs: cmake ${cmakeVerMatch ? cmakeVerMatch[0] : cmakeVerOut.trim()} predates ` +
      '3.23 — CMAKE_IGNORE_PREFIX_PATH is unavailable, so this configure is NOT protected ' +
      'against package-manager prefixes shadowing vendored deps (see the pkgsrc ' +
      'libffi/uv.h incident above). Relying on the post-build dependency check to fail loud instead.');
  }
}
const macosMin = process.env.CLODE_TJS_MACOS_MIN || '';
const macosSdk = process.env.CLODE_TJS_MACOS_SDK || '';
if (macosMin && !crossFile) {
  cmakeArgs.push(`-DCMAKE_OSX_DEPLOYMENT_TARGET=${macosMin}`);
  const macosArch = process.env.CLODE_TJS_MACOS_ARCH
    || (process.arch === 'arm64' ? 'arm64' : 'x86_64');
  cmakeArgs.push(`-DCMAKE_OSX_ARCHITECTURES=${macosArch}`);
}
if (macosSdk && !crossFile) {
  if (!fs.existsSync(path.join(macosSdk, 'usr/include'))) {
    throw new Error(`CLODE_TJS_MACOS_SDK: no SDK at ${macosSdk} (usr/include missing)`);
  }
  cmakeArgs.push(`-DCMAKE_OSX_SYSROOT=${macosSdk}`);
}
if (process.platform !== 'darwin' && !crossFile && !winMsvc) {
  // txiki-sync-spawn.patch declares posix_spawnattr_t attr used only inside
  // the #ifdef POSIX_SPAWN_CLOEXEC_DEFAULT (Apple) block; txiki compiles
  // -Werror on Unix, so -Wunused-variable kills every non-Apple POSIX leg
  // (Linux glibc + musl found by the first matrix dispatch 2026-07-10; the
  // T2 BSD/Solaris legs share the mechanism — the macro is Apple-only).
  // unknown-pragmas: txiki's text-coding.c/mod_ffi.c use clang/MSVC
  // `#pragma region`, which gcc warns about — fatal under -Werror on the
  // gcc BSDs (committed finding, spike/quickjs/qemu/guest-m4.sh).
  // -Wno-error= demotes JUST these warnings (gcc: beats a blanket -Werror
  // regardless of flag order). Real fix = patch v2 scoping the decl into the
  // ifdef + upstreaming the pragma cleanup — queued for the Q3 batch;
  // patches/ is frozen this phase.
  // sign-conversion: lws's dir-notify kqueue code trips it under DragonFly's
  // older base gcc (dispatch #9) — a warning-behavior delta, not a bug class
  // we own; demoted like the others (still visible as a warning).
  cmakeArgs.push('-DCMAKE_C_FLAGS=-Wno-error=unused-variable -Wno-error=unknown-pragmas -Wno-error=sign-conversion');
}
// Build OUT OF the shared txiki source: `<tjsDir>/build` was nested inside the
// SHARED checkout (the old in-repo vendor/txiki.js), so every platform's build tromped
// the same path on a shared NFS tree. It was then moved inside `outDir`, which is
// already TARGET-unique (platformTjsDir=build/tjs/<osToken>-<arch>, or CLODE_TJS_OUT
// per cross target) — no contention even for two targets cross-built from one host.
// It now moves ONE MORE TIME, off of `outDir` (which defaults inside the repo tree —
// possibly NFS, see localScratchRoot() above) onto local scratch, for the same reason
// the vendor checkout did: compiling thousands of small object files over NFS is the
// dominant cost of a from-scratch build. targetToken() reconstructs the SAME
// per-target uniqueness outDir already provided (a stable hash of outDir's own
// resolved path — not a fresh mktemp, so incremental rebuilds of the SAME target still
// hit the same object files/cmake cache) without requiring the intermediates to live
// inside outDir at all. CLODE_TJS_BUILD overrides the local build root explicitly. The
// FINAL exe still gets copied into outDir at the end, unchanged — that path is what
// test/node-shim-helper.cjs's tjsPath() and CI both depend on. Only the one-time
// source PATCH stays a shared mutation (guarded by applyPatches' idempotence); the
// compile has never touched the source tree.
function targetToken(forOutDir) {
  const abs = path.resolve(forOutDir);
  const h = crypto.createHash('sha256').update(abs).digest('hex').slice(0, 12);
  return `${path.basename(abs)}-${h}`;
}
const buildDir = path.join(buildRoot, targetToken(outDir), 'build');
fs.mkdirSync(buildDir, { recursive: true });

// BUILD-PATH INDEPENDENCE (scripts/file-prefix-map.cjs, whose header carries the
// measurement). Same shape as the ccache and ar-determinism blocks above and for the same
// reason: decide ONCE, LOG that decision on every build whichever way it went, then apply
// the object that was logged.
//
// HERE AND NOT UP THERE WITH THE OTHER TWO, for a reason those two do not have: this
// decision needs the two paths it is mapping, and `buildDir` does not exist until
// targetToken(outDir) has been computed a few lines above. Moved up beside the ccache
// block it could only map the source tree, which is half the baked-in path and therefore
// the silent partial fix.
//
// BUILD FIRST, SOURCE SECOND: see prefixMapFlags' ordering note (an overlapping pair, which
// a CLODE_TJS_BUILD inside the source tree would create, resolves most-specific-first).
//
// AND crossFile, WHICH DECLINES BOTH LEVERS. Not timidity: on a cross leg adding this flag
// SUBTRACTS others. cmake seeds the CMAKE_C_FLAGS cache entry from the toolchain file's
// CMAKE_C_FLAGS_INIT only when that entry does not already exist, so the `-DCMAKE_C_FLAGS=`
// this would CREATE (the argv has none on those legs) throws the whole _INIT away --
// netbsd's --sysroot, cosmo's -isystem, the darwin files' -mmacosx-version-min floor. Run
// 35530707866 partitioned exactly on it. See file-prefix-map.cjs's header for the measured
// cmake transcript and for what routing through the configure's CFLAGS would buy instead.
const filePrefixMap = filePrefixMapDecision({
  crossFile,
  ...resolveCcForPrefixMap({ cmakeArgs, toolchainFile: crossFile ? path.resolve(crossFile) : '' }),
  // expandMappings, not the raw pair: each root is mapped under BOTH the name this build
  // uses and the name the OS resolves it to. Handing the raw pair over is exactly the run
  // that came back 46 of 372 red with the flag on, present and doing nothing.
  mappings: expandMappings([[buildDir, BUILD_SENTINEL], [path.resolve(tjsDir), SOURCE_SENTINEL]]),
});
console.error(describeFilePrefixMapDecision(filePrefixMap));
applyFilePrefixMapDecision(cmakeArgs, filePrefixMap);

// AND THE LINKER'S OWN COPY. Mapping the compiler's paths is half the property: with -g on
// (txiki's CMakeLists adds it) ld64 writes a DEBUG MAP of every object's absolute path into
// the symbol table, so two builds with clean, byte-identical objects still link to different
// binaries. Measured: 46 N_OSO entries, +1016 bytes of string table.
// It declines on a cross leg for the same reason the compiler half does, and the darwin
// cross files make the stake concrete: they carry -mmacosx-version-min in
// CMAKE_EXE_LINKER_FLAGS_INIT as well, so a -DCMAKE_EXE_LINKER_FLAGS= created here takes
// the compat floor out of the LINK line -- and that regression builds perfectly green.
const osoPrefix = osoPrefixDecision({
  crossFile,
  ...resolveCcForPrefixMap({ cmakeArgs, toolchainFile: crossFile ? path.resolve(crossFile) : '' }),
  prefix: buildDir,
});
console.error(describeOsoPrefixDecision(osoPrefix));
applyOsoPrefixDecision(cmakeArgs, osoPrefix);

dropStaleCmakeCache(buildDir, tjsDir);
cmakeConfigure(['-S', tjsDir, '-B', buildDir, ...cmakeArgs]);

// The same assumption-check the archiver decision gets, for the same reason: on a native
// leg nothing names CMAKE_C_COMPILER, so the probe ran `cc` off PATH while cmake ran its
// own compiler search. A wrong guess here is WORSE than the archiver's, because it fails
// SILENTLY -- a compiler that would have taken the flag but was never probed just keeps
// baking the build path into every object, and nothing else would say so.
{
  const warn = ccCacheMismatchWarning({ decision: filePrefixMap, cacheCc: cmakeCacheCc(buildDir) });
  if (warn) console.error(warn);
}

// The one step of the archiver resolution that is an ASSUMPTION rather than a reading: on a
// native leg nothing names CMAKE_AR, so ar-determinism.cjs probed `ar` off PATH while cmake
// ran its own CMakeFindBinUtils search, which can land on a compiler-relative or llvm-
// prefixed archiver instead. CMakeCache.txt now records what cmake actually chose, so the
// assumption is CHECKED rather than documented -- and says so out loud when it was wrong,
// instead of leaving a future reader to discover it from a diffing artifact.
{
  const warn = arCacheMismatchWarning({ decision: arDet, cacheAr: cmakeCacheAr(buildDir) });
  if (warn) console.error(warn);
}

// The host tjsc's path, spelled the way cmake spells paths: forward slashes.
//
// On the native MSVC leg the selected tjsc is <buildDir>\tjsc.exe, so
// `-DCLODE_HOST_TJSC=D:\a\_temp\...\tjsc.exe` is the FIRST Windows-PATH-valued
// `-D` anywhere on that path (every other one build-tjs.cjs pushes is flag
// text), and the value is not merely stored: it is substituted into the
// injected rule's COMMAND *and* into its DEPENDS, where cmake has to match it
// against a file it already knows by its own normalized spelling.
//
// MEASURED, not assumed (cmake 4.3.3, Unix Makefiles, 2026-09-18) — because the
// obvious story is wrong and it would have shipped as a comment: a backslash
// `-D` value is NOT eaten as escape sequences. It reaches CMakeCache.txt
// byte-for-byte and the generated recipe quotes it correctly. What the same
// probe DID show is the quiet half: a DEPENDS naming a path cmake cannot
// resolve produces NO configure error and NO build error — the rule simply
// builds, minus that dependency edge. Applied to the shipping shape, a DEPENDS
// cmake fails to match to the tjsc it was handed is a rule that silently stops
// rebuilding when tjsc changes: no signal, which is the precise failure class
// this whole phase exists to end.
//
// So this is not a fix for a reproduced Windows break — it is the removal of an
// untested variable from a hard-publisher path, at the cost of one replace().
// AND IT HAS RUN ON ZERO WINDOWS LEGS: tjsc is EXCLUDE_FROM_ALL upstream, so no
// Windows build ever produced a host-tjsc path to hand cmake until phase 4c-2
// made regeneration a build rule. windows-amd64/arm64 are hard publishers.
// Forward slashes are what cmake canonicalizes paths to internally and are
// accepted by Win32 itself, so the conversion is total rather than a platform
// branch, and a no-op on every POSIX leg (nothing to replace).
//
// --regen-only forms no such `-D`: its guest cmake never gets a CLODE_HOST_TJSC
// (the rules stay inert there by design) and it EXECS the host tjsc directly,
// where the platform-native spelling is the correct one — so there is nothing to
// normalize on that path, and test/tjs-bytecode-regen.test.cjs keeps that claim
// true by requiring every `-DCLODE_HOST_TJSC=` in this file to come through here.
function toCmakeCachePath(p) {
  return p.replace(/\\/g, '/');
}

// ---- host-native tjsc: makes regen correct for CROSS builds too ----------
// tjsc's only dependency is the qjs library (CMakeLists.txt: add_executable
// (tjsc EXCLUDE_FROM_ALL src/qjsc.c); target_link_libraries(tjsc qjs)) — none
// of the network/tls/sqlite/mimalloc/ffi graph a full tjs-cli needs. Building
// it with the HOST's OWN native compiler (never a cross toolchain file)
// always yields a binary this process can exec, whatever target is actually
// being built. Its OUTPUT is valid for every target regardless of host vs.
// target arch: quickjs-ng-canonical-le-bytecode.patch made the serialized
// bytecode format canonically little-endian, and per spike/quickjs/
// bc-le-oracle.mjs (byte-identical serialization across hosts) plus the
// s390x/sparc-BE32/m68k-BE32 legs booting the shipped LE arrays unmodified,
// that canonical form is independent of the writing host's endianness AND
// word size — every multi-byte field is a fixed-width u16/u32/u64 scalar,
// never a raw pointer-sized dump. So ONE host build of tjsc regenerates
// correctly for every target, native or cross, and the old "must regenerate
// at the target's own endianness" requirement — the reason this was ever
// gated behind an opt-in flag — no longer applies. cosmo benefits too: it no
// longer matters that cosmocc itself cannot build tjsc (see the tjs-cli-only
// comment below) — this build never asks it to.
function buildHostTjsc(dir, hostBuildDir, why = 'target build is cross') {
  fs.mkdirSync(hostBuildDir, { recursive: true });
  console.log(`bytecode regen: ${why} — configuring a host-native tjsc at ${hostBuildDir} (its output is valid for every target; canonical-LE)`);
  dropStaleCmakeCache(hostBuildDir, dir);
  cmakeConfigure(['-S', dir, '-B', hostBuildDir, '-DCMAKE_BUILD_TYPE=Release', '-DTJS_USE_ADA=OFF',
    '-DBUILD_WITH_WASM=OFF', '-DBUILD_WITH_MIMALLOC=OFF', '-DBUILD_WITH_FFI=OFF',
    '-DBUILD_WITH_SQLITE=OFF', '-DBUILD_WITH_LTO=OFF',
    // Same -Wno-error demotions the non-Apple native path applies (:~2946) —
    // this is an independent host-native configure, so it needs its own copy
    // rather than inheriting cmakeArgs (which may carry cross-only settings).
    '-DCMAKE_C_FLAGS=-Wno-error=unused-variable -Wno-error=unknown-pragmas -Wno-error=sign-conversion']);
  run('cmake', ['--build', hostBuildDir, '--target', 'tjsc', '-j', jobs]);
  const tjsc = path.join(hostBuildDir, process.platform === 'win32' ? 'tjsc.exe' : 'tjsc');
  // Loud, not silent: if the HOST cannot build its own native tjsc, NO
  // target can be regenerated correctly — a real build failure, not a
  // condition to skip past quietly (a silent skip is the defect this whole
  // mechanism exists to fix).
  if (!fs.existsSync(tjsc)) throw new Error(`bytecode regen: host-native tjsc did not build at ${tjsc} — cannot regenerate bytecode for ANY target without it`);
  return tjsc;
}

// tjsc derives the generated C identifier from the INPUT FILE PATH, and it
// splits on '/' only (get_c_name, src/qjsc.c:191). Mirror of that, so we can
// assert the symbol we asked for is the symbol we got.
function bytecodeSymbolBase(inJs) {
  const slash = inJs.lastIndexOf('/');
  const base = slash === -1 ? inJs : inJs.slice(slash + 1);
  const dot = base.lastIndexOf('.');
  return (dot === -1 ? base : base.slice(0, dot)).replace(/-/g, '_');
}

// The regeneration itself. Since phase 4c-2 its ONE caller is --regen-only: the
// normal build regenerates through the cmake rules fixupTjsCmakeBytecodeRules
// injects, because a build rule with a real dependency edge cannot be skipped,
// forgotten, or run in the wrong order the way an imperative step can. This
// path survives for the netbsd-sparc in-guest bake alone, whose compile happens
// in a guest that cannot run this script and whose cmake therefore never gets a
// CLODE_HOST_TJSC.
//
// The two emitters (this loop and the injected COMMAND) must not drift: both
// read their argv from the SAME bytecodeBundlePairs() table, which is the
// property that matters — a second hand-maintained copy of the PAIRS is how
// that leg came to ship an engine missing its own src/js/** patches.
function regenBytecodeArrays(tjsDir, tjsc, bundlePairs) {
  // Exactly the txiki Makefile's tjsc rules (module mode -m, strip -s, module
  // name -n, C symbol prefix -p). core+stdlib come from the esbuilt bundles;
  // worker-bootstrap + internal/path are tjsc'd straight from src/js sources.
  for (const { outC, name, prefix, inJs } of bundlePairs) {
    const outAbs = path.join(tjsDir, outC);
    fs.mkdirSync(path.join(tjsDir, path.dirname(outC)), { recursive: true });
    // inJs (repo-relative, forward slashes), NOT inAbs. tjsc builds the C
    // identifier from this argument by taking everything after the last '/'
    // (get_c_name, src/qjsc.c:191) -- so an absolute WINDOWS path, which
    // contains no '/', leaks whole into the symbol name and emits
    //     const uint32_t tjs__internal_D:\a\_temp\...\path_size = 89;
    // which is one C2143 for the drive colon plus one C2017 per backslash.
    // Every one of the 18 bundles was affected; MSVC just stops at 100 errors.
    // The cwd is already tjsDir and run() is execFileSync with no shell, so a
    // relative argument resolves. This also makes the generated C
    // build-directory-independent on EVERY platform -- POSIX was only
    // accidentally fine, because get_c_name discards everything before the '/'.
    run(tjsc, ['-m', '-s', '-o', outAbs, '-n', name, '-p', prefix, inJs], { cwd: tjsDir });
    // Assert the symbol, at regen time. Getting this wrong surfaced 250 build
    // steps later as 100 confusing MSVC errors in a file nobody wrote; the
    // check that names the actual bad line belongs where the file is produced.
    const want = `${prefix}${bytecodeSymbolBase(inJs)}`;
    const got = fs.readFileSync(outAbs, 'utf8');
    if (!got.includes(`const uint32_t ${want}_size`) || !got.includes(`const uint8_t ${want}[`)) {
      const decl = got.split('\n').find((l) => l.startsWith('const uint32_t')) || '(no declaration found)';
      throw new Error(`bytecode regen: ${outC} declares the wrong symbol.\n`
        + `  expected: const uint32_t ${want}_size = ...\n`
        + `  got:      ${decl}\n`
        + '  tjsc derives the identifier from the INPUT PATH argument; a path it cannot '
        + 'reduce to a basename (a Windows path has no "/") leaks into the symbol.');
    }
    // Provenance, not freshness (see regenStampTrailer): ci-guest-bake.sh
    // refuses to bake a tree that does not carry this marker, because the
    // guest has no other way to tell a regenerated tree from a pristine one.
    fs.appendFileSync(outAbs, regenStampTrailer(inJs));
  }
  console.log(`bytecode regen: ${bundlePairs.length} bytecode arrays regenerated from the current (patched) src/js/**`);
}

// THE PREMISE, CHECKED — because deleting a check is only safe once the thing
// that makes it unnecessary is itself guaranteed.
//
// Handing cmake a -DCLODE_HOST_TJSC only regenerates anything if the vendored
// CMakeLists actually CARRIES the injected rules. cmake ignores a -D nothing
// reads, so on a tree without them the build succeeds, prints nothing, and
// ships pristine upstream bytecode: the original defect, exactly, restored on
// one path. That path is real and reachable today — a warm
// ~/.cache/clode/tjs-vendor prepared by a PRE-4c-2 --source-only (or rsynced
// from a host that predates it), then `build-tjs.cjs --build-only`, which by
// design never re-runs the fixups. CI does not hit it (build-leg/action.yml
// runs --source-only in the same job on every cache miss); a dev box does, and
// "warm dev-box state hides the defect" is a recorded incident shape here, not
// a hypothesis.
//
// Until this commit the tripwire covered it by accident: assertBytecodeFresh
// ran on that path and would have thrown. Deleting it was right — staleness is
// inexpressible WHEN THE RULES ARE PRESENT — but nothing verified the premise.
// This does, in the one place that depends on it, and says how to fix it.
function assertBytecodeRulesPresent(tjsDir) {
  const f = path.join(tjsDir, 'CMakeLists.txt');
  if (fs.readFileSync(f, 'utf8').includes('CLODE_BYTECODE_RULES')) return;
  throw new Error('bytecode regen: the vendored CMakeLists at '
    + `${f} carries no CLODE_BYTECODE_RULES block, so nothing will regenerate `
    + 'src/bundles/c/** and this build would silently ship the upstream pin\'s '
    + 'committed bytecode — every src/js/** patch dropped, exit 0, no other signal.\n'
    + '  CAUSE: this tree was prepared by a source phase that predates the '
    + 'bytecode-rule fixup (phase 4c-2), and --build-only deliberately never '
    + 're-runs the fixups.\n'
    + '  FIX: on the host that prepared this tree, re-run the source phase — '
    + '`node scripts/build-tjs.cjs --source-only` — or delete the checkout and let it be '
    + 're-prepared. A --build-only guest (no outbound DNS, cannot clone) cannot run this '
    + 'fix itself.');
}

// ---- bytecode regen: the DEFAULT, not opt-in (2026-08-06) -----------------
// cmake compiles src/bundles/c/** — quickjs bytecode arrays txiki git-tracks
// pre-compiled from ITS OWN src/js/**. esbuild's src/bundles/js/** (built
// above, from OUR patched src/js/**, endian-neutral text) never reached the
// binary unless tjsc re-ran on it. Behind a CLODE_TJS_REGEN=1 opt-in that no
// caller ever set, that meant NO build — including every shipped release, on
// every target — EVER picked up a src/js/** patch; discovered when a correct
// AbortSignal.timeout unref fix (patches/txiki-timer-unref.patch) built
// clean and changed nothing (test/node-shim-timer-unref.test.cjs). A build
// that silently drops a patch, with no failure signal, is the bug — so
// regeneration is now unconditional. CLODE_TJS_REGEN=0 is the explicit,
// LOUD opt-out for a fast dev loop when src/js/** is provably untouched; it
// must never be set for a release or CI build.
//
// PHASE 4c-2 CHANGED HOW, NOT WHETHER. Regeneration is no longer an imperative
// step this script performs between the configure and the compile; it is a
// cmake dependency edge (fixupTjsCmakeBytecodeRules, applied in the source
// phase). All this block still does is hand cmake the one thing the rule cannot
// produce for itself — a tjsc THIS HOST can execute — and re-configure so the
// guarded rules come alive. The regeneration then happens inside `cmake
// --build` below, in dependency order, only for the bundles whose .js actually
// changed, and the compile physically cannot start before it.
const regenOptOut = process.env.CLODE_TJS_REGEN === '0';
if (regenOptOut) {
  console.error('build-tjs: CLODE_TJS_REGEN=0 — bytecode regen SKIPPED. The shipped src/bundles/c/** ' +
    'will NOT reflect any patch to src/js/** (this is the silent-drop defect, opted into on purpose ' +
    'here). Use only for a fast dev loop when src/js/** is provably untouched — never for a release ' +
    'or CI build.');
  // The opt-out is now simply "do not tell cmake where tjsc is": the injected
  // rules are wrapped in if(CLODE_HOST_TJSC), so an unset one leaves the build
  // graph exactly as upstream ships it — the committed arrays compile, nothing
  // regenerates. One knob, one mechanism, no second code path to keep honest.
  //
  // UNSET, not merely "not set". cmake KEEPS cache entries across re-configures,
  // so a build dir that regenerated yesterday still holds CLODE_HOST_TJSC today
  // and the rules would stay live — the message above would be a lie in exactly
  // the warm-dev-box case the opt-out exists for (dev-box state hiding the real
  // behavior is a recurring shape here, not a hypothetical).
  cmakeConfigure(['-S', tjsDir, '-B', buildDir, ...cmakeArgs, '-UCLODE_HOST_TJSC']);
} else {
  // FIRST, before the minutes of tjsc build below: if this tree cannot
  // regenerate, say so now rather than producing a silently-pristine engine.
  // Deliberately NOT in the opt-out branch above — there the committed arrays
  // compiling IS the requested behavior, and demanding the marker would break
  // the legitimate "build the upstream pin as-is" case.
  assertBytecodeRulesPresent(tjsDir);
  // A cross build's own buildDir/tjsc would be a TARGET binary this host
  // cannot exec — build tjsc natively instead (buildHostTjsc). A native
  // build's buildDir/tjsc already runs here directly; no second build dir.
  let tjsc;
  if (crossFile) {
    tjsc = buildHostTjsc(tjsDir, path.join(buildRoot, targetToken(outDir), 'build-host-tjsc'));
  } else {
    run('cmake', ['--build', buildDir, '--target', 'tjsc', '-j', jobs]);
    // .exe, same as the host-native path above (:~3149). Without it this throws
    // "tjsc did not build" on Windows the moment the compile is fixed.
    tjsc = path.join(buildDir, process.platform === 'win32' ? 'tjsc.exe' : 'tjsc');
    if (!fs.existsSync(tjsc)) throw new Error(`bytecode regen: tjsc did not build at ${tjsc}`);
  }
  // A SECOND configure of the same build dir, deliberately. The rules need the
  // host tjsc's path at configure time, and on a native build that path does
  // not exist until the first configure has produced a build system capable of
  // building the tjsc target — the chicken-and-egg is real, so it is paid
  // explicitly and once. The cache is warm, so this is a re-run of the
  // generate step, not a fresh configure; ...cmakeArgs is repeated because a
  // cmake re-configure keeps cached values but `-D` on the command line is
  // also how several of them (toolchain file, OSX_* ) were set in the first
  // place, and re-passing them is the documented way to keep them authoritative.
  cmakeConfigure(['-S', tjsDir, '-B', buildDir, ...cmakeArgs, `-DCLODE_HOST_TJSC=${toCmakeCachePath(tjsc)}`]);
}

// cosmo builds ONLY the tjs-cli executable target (OUTPUT_NAME tjs): the default
// (all-targets) build drags in tjsc/qjs tools and demos that cosmocc can't build,
// and cosmo's engine IS the tjs-cli APE, not the `tjs` static lib (libtjs_core.a).
// (Unrelated to bytecode regen above, which never asks cosmocc to build tjsc.)
const buildArgs = ['--build', buildDir, '-j', jobs];
if (cosmoTarget) buildArgs.push('--target', 'tjs-cli');
run('cmake', buildArgs);

fs.mkdirSync(outDir, { recursive: true });
// A Windows (mingw) cross target emits build/tjs.exe; keep the .exe suffix on
// the output too (a Windows loader needs it, and clode reads its own exe by
// name). Every other target emits build/tjs.
const builtExe = fs.existsSync(path.join(buildDir, 'tjs.exe'));
const outName = builtExe ? 'tjs.exe' : 'tjs';
const installedEngine = path.join(outDir, outName);

// INSTALL BY RENAME, NEVER IN PLACE — this build may be RUNNING from the very path it is
// about to replace. outDir defaults to scripts/platform-tag.cjs's tjsDir(), and that is
// exactly where the engine resolver every caller goes through looks for "an engine this
// checkout already built". So a node-free build resolves the engine sitting at this
// destination, runs under it, and arrives HERE with the interpreter executing the file
// about to be written. The install used to be a copy onto that live path, and under the
// node-shim (the node-free build's fs) copyFileSync is writeFileSync(dst,
// readFileSync(src)) — an O_TRUNC open on the running image. The kernel then SIGKILLs the
// process mid-build: `Killed: 9`, or the exec smoke below reporting `smoke failed: engine
// did not run`. Reproduced twice by hand on macOS 27/arm64. Nothing about it is specific
// to one caller — CI resolves the same engine the same way — which is why the fix is
// here, at the one place that writes the file, rather than in any single caller.
//
// Write a fully-closed temporary file first, then rename() it over the destination.
// POSIX rename unlinks the old directory entry instead of truncating the old inode, so a
// process already executing the old image keeps running from it and finishes cleanly.
//
// SAME DIRECTORY, deliberately: rename(2) is EXDEV across filesystems, and outDir is a
// $TMPDIR scratch path here but a workspace path in CI — staging anywhere else would
// break whichever of those two does not happen to share a device with it.
//
// WINDOWS gets NO FALLBACK, on purpose. Windows locks an executing image, so a rename
// over a running .exe fails (EPERM/EBUSY/EACCES) where POSIX permits it. Falling back to
// an in-place copy there would be worse than useless: that copy fails too (sharing
// violation), and the fallback would only hide which operation was refused. The two
// Windows legs run this natively, so they get the refusal with its reason attached.
const staged = path.join(outDir, `.${outName}.new-${process.pid}`);
fs.copyFileSync(path.join(buildDir, outName), staged);
fs.chmodSync(staged, 0o755);
try {
  fs.renameSync(staged, installedEngine);
} catch (e) {
  fs.rmSync(staged, { force: true });
  throw new Error(`could not install the built engine at ${installedEngine}: ${e.message}\n`
    + 'The new engine was built and staged; only the final rename failed. On Windows that '
    + 'means something is holding the destination open (an executing engine, a virus '
    + 'scanner, an editor) — rename and in-place copy are BOTH refused there, so retrying '
    + 'as a copy would fail too and would only obscure which operation was denied. '
    + 'Close whatever holds it, or point CLODE_TJS_OUT somewhere else.');
}

// ---- build hermeticity, part 2: verify the shipped binary, don't just hope
// the configure-time flag above worked. Read the built engine's dynamic
// dependency table and fail LOUDLY if anything resolves inside a
// package-manager prefix — the regression guard for the pkgsrc libffi/uv.h
// incident (see the CMAKE_IGNORE_PREFIX_PATH comment above) that keeps it from
// coming back silently the next time someone adds an unpinned find_library()
// upstream, or builds on a host whose cmake is too old for the configure-time
// fix.
//
// READ THE FILE, DO NOT ASK A TOOL. This used to shell out to otool -L or ldd
// and parse their text, which meant it could only inspect a binary for THIS
// machine: every cross-built leg and all of Windows skipped the check
// entirely. tools/depscan parses the ELF/Mach-O/PE dependency table directly,
// so a darwin-ppc or m68k-NetBSD or Windows engine gets the same real verdict
// as a native one. It also retires a whole class of parse bug on its own: BSD
// ldd prints the INSPECTED BINARY'S OWN PATH as a header line, which a naive
// line-matcher once read as a dependency and flagged whenever the binary sat
// under /usr/local (freebsd-amd64, netbsd-amd64, dragonflybsd-amd64 — all
// publish:true). There is no tool output to mis-read now.
//
// The verdict itself — the DENYLIST of package-manager roots, and why it is a
// denylist rather than an allowlist of system prefixes — lives in
// scripts/depscan-verdict.cjs, imported at the top of this file. One
// definition, shared with the cmake ignore-list above and with the suite, so
// the two halves cannot drift apart again.
function checkHermeticDeps(enginePath) {
  // Static (musl) legs have no dynamic dependencies to inspect, by
  // construction. This is the ONE skip that survives: it is a property of the
  // artifact, not of the host looking at it. Checked FIRST so a static binary
  // never reaches the verifier at all -- the pre-depscan code let it fall into
  // a try/catch whose message ("tool unavailable or failed to run") read as a
  // tooling problem instead of the expected, correct outcome.
  if (wantStatic) {
    console.log(`hermeticity check: OK — ${enginePath} is a static link (CLODE_TJS_STATIC=1) — no dynamic dependencies by construction`);
    return;
  }
  // The other two skips are GONE. Cross-built and Windows binaries used to be
  // waved through because `otool -L` and `ldd` can only inspect a binary THIS
  // host can load — 19 of 42 release legs, 15 of them published, whose entire
  // hermeticity proof was file(1) saying "yes, that is an m68k NetBSD ELF".
  // depscan reads the dependency table out of the file itself, so the host it
  // was built on is irrelevant.
  //
  // Naming otool and ldd right here is deliberate. An earlier revision of this
  // comment said "the build host's own native dependency-listing tools" and
  // then explained that they "aren't spelled out here" because test/
  // depscan-legs.test.cjs scanned this function's RAW text for those words --
  // shipped code documenting a TEST'S limitation instead of the design. That
  // is verbatim the defect Ruling 6 rejected in Task 1 of this same branch
  // ("worse than the collision"), and the fix it prescribed was carried out
  // there: test/strip-comments.cjs is a real tokenizer that blanks comments
  // while leaving string literals (where a real `otool` argument would live)
  // intact. The gate uses it, so prose here may name what the code must not
  // call. Do not reword this back.
  // Surface this leg's verdict in the CI job summary. Done HERE rather than in
  // build-leg/action.yml because build-tjs.cjs is invoked from five different
  // steps there; a grep-the-log step would need writing five times and would
  // drift from the call sites. Env-gated, so local builds are unaffected.
  //
  // The per-leg label is derived from enginePath's own directory
  // (platformTjsDir() = build/tjs/<osToken>-<arch>), NOT a new environment
  // variable: fix round 1 caught an env-var read here that nothing in the
  // workflow ever set, whose fallback (outName, just "tjs" or "tjs.exe")
  // would have printed the SAME label on all 42 legs -- and the dead read
  // also failed test/env-verdicts.test.cjs's inventory (every name shipped
  // code reads must have a recorded verdict). enginePath is already the
  // per-leg input this function was called with; deriving the label from it
  // needs no new name and no verdict entry at all.
  // Written as a guarded block rather than an early `return` on purpose:
  // test/tjs-build-hermeticity.test.cjs counts the bare returns in this
  // function's text to prove the static one is still the ONLY skip, and a
  // reporting helper's own early exit would read as a second skip to it.
  const summarize = (verdict) => {
    if (process.env.GITHUB_STEP_SUMMARY) {
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
        `- \`${path.basename(path.dirname(enginePath))}\` — ${verdict}\n`);
    }
  };
  // A FAILING leg must contribute a RED LINE, not silence. The append used to
  // sit after every throw below, so the summary showed a bullet for each leg
  // that passed and NOTHING for a leg that failed -- which in that list reads
  // exactly like a leg that never ran. "Verdict absent" and "no verdict was
  // needed" looking the same is the confusion this entire phase exists to
  // abolish, so it must not be reintroduced by the phase's own reporting.
  // (Reviewer finding, 2026-09-17.) The try/catch, rather than a call at each
  // throw site, is what makes that structural: parseDepscan() throws too, and
  // so will the next check someone adds here.
  try {
    const depscan = buildDepscan(repo, path.join(buildRoot, targetToken(outDir), 'build-depscan'), { run, jobs });
    let out;
    try {
      out = runOut(depscan, [enginePath]);
    } catch (e) {
      // NOT a skip. If the verifier cannot read the engine we just built, we do
      // not know what it links, and shipping it would be exactly the
      // unverified-looks-verified state this check exists to prevent.
      throw new Error(`hermeticity check FAILED: depscan could not read ${enginePath} — ${e.message}`);
    }
    const parsed = parseDepscan(out);          // throws if the scan did not complete
    const findings = hermeticityFindings(parsed, PKG_MANAGER_ROOTS);
    if (findings.length) {
      throw new Error(
        `hermeticity check FAILED: ${enginePath}\n  ` + findings.join('\n  ') + '\n' +
        'A shipped engine must not depend on a third-party package manager ' +
        '(pkgsrc/Homebrew/MacPorts/Fink/...): a machine running it may not have that prefix ' +
        'at all, and when one DID, a mixed-in pkgsrc uv.h got compiled into this same binary ' +
        'alongside the vendored one and SIGABRTed before the first line of JS ran (2026-07-31 ' +
        'incident, see the CMAKE_IGNORE_PREFIX_PATH comment above). CMAKE_IGNORE_PREFIX_PATH ' +
        "should have kept cmake's find_*() from ever resolving into this prefix — if it linked " +
        "anyway, either this host's cmake predates 3.23 (see the loud warning above) or " +
        'something re-added a package-manager search path.');
    }
    const n = parsed.slices.reduce((a, s) => a + s.deps.length, 0);
    const runs = parsed.slices.reduce((a, s) => a + s.runs.length, 0);
    const verdict = `OK — ${enginePath} (${parsed.format}, ${parsed.slices.length} slice(s)) `
      + `has ${n} dynamic ${n === 1 ? 'dependency' : 'dependencies'} and ${runs} search path(s), `
      + `none from a package-manager prefix (${PKG_MANAGER_ROOTS.join(', ')})`;
    console.log(`hermeticity check: ${verdict}`);
    summarize(verdict);
  } catch (e) {
    // First line only: these messages are several paragraphs of remediation
    // advice (which belongs in the log), and a job summary is a bullet list.
    summarize(`FAILED — ${String(e.message).split('\n')[0]}`);
    throw e;
  }
}

// CLODE_TJS_SMOKE=off: skip the exec smoke — for cross-target engines the
// build host cannot execute the output (darwin-x86 i386: no runner and no
// arm64 dev box can exec it; the floor gate + the real-hardware oracle
// carry verification instead).
if ((process.env.CLODE_TJS_SMOKE || 'on').toLowerCase() !== 'off') {
  const engine = installedEngine;
  // The engine API floor, generated from scripts/engine-api-floor.cjs — the ONE
  // list of bindings a blobulated quaude cannot run without. It used to be an inline
  // `typeof __tjs_fs_sync === "object"` here, a second copy in build-leg's
  // host-exec smoke, and a third in ci-guest-bake.sh, none of which knew about
  // tjs.engine.moduleMeta; the netbsd-sparc bake shipped an engine without it
  // and only found out 927 seconds into the blobulate.
  const evalArgs = ['eval', engineFloorCheckJs()];
  // A cosmo APE is a DOS/MBR 'MZ' fat binary; on macOS (and any host that won't
  // exec the raw MZ) it runs through its own shell prologue — `/bin/sh -c '"$@"'
  // sh <ape> <args>`, exactly the isApeFile route clode-build.cjs uses. On Linux/
  // BSD the APE execs directly, but the sh wrapper is a POSIX no-op there too.
  // The floor check PRINTS the missing binding(s) and then throws, so capture
  // stdout even on a nonzero exit — otherwise the one useful line (which
  // binding, from which patch) is lost behind execFileSync's status message.
  let smoke;
  try {
    smoke = cosmoTarget
      ? runOut('/bin/sh', ['-c', '"$@"', 'sh', engine, ...evalArgs])
      : runOut(engine, evalArgs);
  } catch (e) {
    smoke = String(e.stdout || '').trim() || `engine did not run: ${e.message.split('\n')[0]}`;
  }
  if (smoke !== OK_TOKEN) throw new Error(`smoke failed: ${smoke}`);
  console.log(`built ${engine} (${smoke})`);
} else {
  console.log(`built ${installedEngine} (exec smoke SKIPPED: cross-target, CLODE_TJS_SMOKE=off)`);
}
checkHermeticDeps(installedEngine);
})().catch((e) => {
  // A top-level throw ended the process by itself; a rejected continuation does
  // not, and under tjs an unhandled rejection can be swallowed outright — so a
  // failed build would have reported success. Fail loud, exit non-zero.
  //
  // exitCode, NOT exit(1): process.exit() tears the process down immediately and
  // can truncate a pending stderr write to a pipe, which is precisely how CI reads
  // this — the failure would be reported with its explanation cut off. Setting the
  // code and letting the process end naturally flushes first.
  console.error(errText(e));
  process.exitCode = 1;
});
