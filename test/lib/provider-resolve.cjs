'use strict';
require('./suite-home.cjs');   // the suite's own HOME, also for a standalone `node --test` run (ruling G33)
// ONE way for tests to find a Claude Code provider, and ONE way to say so when they
// cannot.
//
// Why this exists: provider-gated tests are the largest dark surface in this suite —
// 43 of 84 skips at the time this was written. They were dark for several DIFFERENT
// reasons wearing the same clothes ("no provider"), and at least one file
// (test/build/inspect.test.cjs) gated on a HARDCODED version, 2.1.183, that is neither
// present on any current box nor the version UPSTREAM_PIN names. A test pinned to an
// artifact nobody has has not been skipping — it has been absent.
//
// The chain below is the product's own resolution first, then the fixture stores,
// so a box that can build can prove it. Order matters: explicit env beats the
// resolver beats the fixture store, because an operator who names a provider means it.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '../..');

// DETERMINISTIC SELECTION. Everything below answers one question: which provider does
// THIS suite run use? The answer must not depend on what is on PATH, what a previous
// build happened to cache, or which env var was set moments earlier.
//
// It used to. Measured 2026-09-03: with CLODE_STATE_ROOT pointed at a fresh tmpdir --
// which test/run.mjs does, on purpose, for isolation -- the product resolver fell
// through to PATH and selected ~/.local/share/claude/versions/2.1.260, NINE versions
// past the pin, on a box whose store also held 2.1.210/215/218/251/252. Two machines
// would have tested two different products and neither would have said so.
//
// So: the clode-managed store only, capped at UPSTREAM_PIN, ordered by version. No
// PATH, no `current` pointer, no most-recently-cached. An explicit env var still wins,
// because an operator who names a provider means it.
function storeDir(env) {
  // the operator's store, handed over explicitly by test/lib/suite-home.cjs (the suite runs under its own HOME)
  if (env.CLODE_TEST_PROVIDER_STORE) return env.CLODE_TEST_PROVIDER_STORE;
  const home = env.HOME || require('node:os').homedir();
  return path.join(home, '.local', 'share', 'clode', 'providers');
}

// Memoised per env object: selection reads the filesystem, and a test file that asks
// twice should not pay twice.
const _cache = new WeakMap();

function providers(env = process.env) {
  const hit = _cache.get(env);
  if (hit) return hit;
  const list = _providers(env);
  _cache.set(env, list);
  return list;
}

// Every provider this box can see, best first, deduped, existence-checked.
function _providers(env) {
  const found = [];
  const seen = new Set();
  const add = (p) => {
    if (p && !seen.has(p) && fs.existsSync(p)) { seen.add(p); found.push(p); }
  };

  // An operator's explicit choice, first and unconditional -- not pin-capped, because
  // naming a provider is how you deliberately test an unpinned one.
  add(env.CLODE_PROVIDER_BIN);
  add(env.CLODE_CLAUDE_BIN);

  // THE PINNED VERSION, EXACTLY. Not "the newest at or below the pin" -- that still
  // varies with whatever a given box happens to have in its store, which is the wobble
  // this is here to remove. UPSTREAM_PIN names one version; every machine tests that
  // one, or says why it cannot.
  //
  // EVERY CARVE THE PIN HAS, not one path. Since spec 2026-09-14 §7.1 the store is
  // providers/<ver>/<os>-<arch>/claude, so one version legitimately holds several entries
  // and a test that wants a SPECIFIC platform's carve (providerBinFor, below) can now
  // actually find one that is not this host's. Before the key had that dimension there was
  // one path per version and nothing to enumerate.
  //
  // rekeyLegacyEntry FIRST, through the PRODUCT's own migration rather than a second copy of
  // it here: a box whose store predates the change still holds providers/<pin>/claude, and a
  // harness that quietly reached for the old path would keep the suite running against an
  // entry whose platform the path cannot state -- which is the whole defect.
  //
  // TWO STORES, the operator's and the product's, in that order. storeDir() is the HOME
  // store a box keeps its providers in. The product's own store (clode-paths providersDir:
  // CLODE_PROVIDERS, else CLODE_STATE_ROOT, else XDG/HOME) is where `clode fetch claude`
  // WRITES -- and test/run.mjs sets CLODE_STATE_ROOT to a fresh tmpdir before it fetches a
  // missing pin, so the fetch landed there and selection, reading only HOME, never saw it.
  // Found 2026-09-26 moving the pin to 2.1.283: a box without that version in its HOME store
  // would download it on every suite run and still skip every provider-gated test. When the
  // two are the same directory it is enumerated once (add() dedupes).
  const pin = pinnedVersion();
  if (pin) {
    const cpaths = require('../../libexec/clode-paths.cjs');
    try { require('../../libexec/clode-current.cjs').rekeyLegacyEntry(env, pin); } catch { /* best effort */ }
    for (const store of [storeDir(env), cpaths.providersDir(env)]) {
      let keys = [];
      try {
        keys = fs.readdirSync(path.join(store, pin), { withFileTypes: true })
          .filter((e) => e.isDirectory()).map((e) => e.name).sort();
      } catch { /* no entries for the pin */ }
      // This host's own carve first, so providerBin() (the "any provider" answer) is the one a
      // build here would actually use; the rest follow for providerBinFor's sake.
      const mine = cpaths.pickProviderEntry(keys);
      for (const k of (mine ? [mine, ...keys.filter((x) => x !== mine)] : keys)) {
        add(path.join(store, pin, k, 'claude'));
      }
      // A store the migration could not re-key (unidentifiable container, or an unwritable
      // store) still has to be USABLE -- just never mistakable for a known platform. Last in
      // its store, so it can never displace a keyed entry there.
      add(path.join(store, pin, 'claude'));
    }
  }

  return found.filter(isBunContainer);
}

// The first usable provider, or null.
function providerBin(env = process.env) {
  return providers(env)[0] || null;
}

// A skip reason that names WHERE we looked, or false when one was found. Returning a
// string (never a bare boolean) is deliberate: node:test renders `{ skip: true }` as
// "# SKIP" with no reason, and a skip that cannot say what it wanted is
// indistinguishable from one that is hiding something.
function skipReason(env = process.env) {
  if (providers(env).length) return false;
  // Names only what _providers() actually consults. It used to also list resolveClaudeBin,
  // scripts/probe/find-provider.mjs and the golden-shas store, none of which selection has read
  // since it became pin-exact -- a skip that claims to have looked somewhere it did not.
  const pin = pinnedVersion();
  const stores = [...new Set([storeDir(env), require('../../libexec/clode-paths.cjs').providersDir(env)])]
    .map((s) => `${path.join(s, pin || '<pin>')}/`).join(' and ');
  return 'no Claude provider found. Looked at: CLODE_PROVIDER_BIN, CLODE_CLAUDE_BIN, and '
    + `UPSTREAM_PIN's pinned version (${pin || 'unset'}) under ${stores}. `
    + 'Set CLODE_PROVIDER_BIN=<path to a claude binary> to run this, or run the suite through '
    + 'test/run.mjs, which fetches the pinned version once.';
}


// Is this path an actual Bun container, or just something named like one?
//
// On Windows `npm i -g @anthropic-ai/claude-code` leaves an EXTENSIONLESS shell wrapper
// at <prefix>/claude next to the real executable. Handing that to a tool that expects a
// Bun binary produces a confident, wrong diagnosis about the BINARY's format -- on
// 2026-09-03 it briefly convinced us that scripts/probe/make-min-provider.cjs could not carve
// win32 providers, which the same CI run disproved by minimising a real 217MB win32
// provider to 43MB in an earlier step.
//
// The check is the trailer, which is what actually makes a file a Bun container --
// never the filename, the extension, or the platform.
function isBunContainer(binpath) {
  try {
    const { TRAILER } = require('../../libexec/bun-graph.cjs');
    return fs.readFileSync(binpath, 'latin1').lastIndexOf(TRAILER) >= 0;
  } catch { return false; }
}


// A provider carved FOR a given platform, or null.
//
// Some tests need a provider from a SPECIFIC platform rather than any provider: the
// darwin-carve check (test/shim/node-shim-agentic.test.cjs) asserts a darwin-carved bundle takes
// the macOS managed-settings branch, which only means anything against a darwin carve. The
// platform of a PROVIDER is not the platform of this HOST -- this Mac's store holds linux
// carves at 2.1.207/210/211/215/243 -- so this asks the BYTES (providerPlatformOf) and not
// process.platform, and not the path either.
//
// WHY THE BYTES, NOW THAT THE PATH SAYS IT TOO. Since spec 2026-09-14 §7.1 the store key
// carries version x platform x arch, so `providers/<pin>/macos-arm64/claude` is a claim the
// path makes -- and a claim is not the thing. The bytes are what Bun folded the platform
// into, they are what the build's own carve gate reads (libexec/clode-build.cjs, via the same
// providerPlatformOf), and a store entry can be replaced by hand. Asking the container costs
// a 16-byte read.
//
// Never substitutes a different VERSION to satisfy the platform. Reaching for a
// nearer-matching version would trade a loud, honest "no darwin carve at the pin" for a
// quiet "tested something else", which is how the darwin check silently ran against 2.1.252
// and failed on the SCC break the pin exists to avoid.
function providerBinFor(platform, env = process.env) {
  const { providerPlatformOf } = require('../../libexec/extract-claude-js.cjs');
  for (const p of providers(env)) {
    try { if (providerPlatformOf(p) === platform) return p; } catch { /* unreadable: not a candidate */ }
  }
  return null;
}

// Why no provider carved for `platform` is available -- names the pin, what the pinned
// carve actually IS, and how to get the right one.
function platformSkipReason(platform, env = process.env) {
  if (providerBinFor(platform, env)) return false;
  const { providerPlatformOf } = require('../../libexec/extract-claude-js.cjs');
  const pin = pinnedVersion();
  const have = providers(env).map((p) => {
    let plat = 'unreadable';
    try { plat = String(providerPlatformOf(p)); } catch { /* keep 'unreadable' */ }
    return `${path.basename(path.dirname(p))}=${plat}`;
  });
  return `no ${platform}-carved provider. UPSTREAM_PIN names ${pin || '(unset)'}; `
    + `available: ${have.join(', ') || '(none)'}. The store is keyed by version x platform x `
    + `arch (providers/<ver>/<os>-<arch>/claude), so this is an honest absence and not an `
    + `entry hiding behind an ambiguous path — fetch a ${platform} carve at `
    + `${pin || 'the pin'} (CLODE_FETCH_PLATFORM=${platform}-<arch> clode fetch claude `
    + `${pin || '<version>'}) or set CLODE_${platform.toUpperCase()}_PROVIDER_BIN explicitly.`;
}

// UPSTREAM_PIN names the newest version this project supports. A provider NEWER than it
// is not "a slightly different provider" -- it is one we have deliberately not absorbed
// yet, and handing one to a test produces a failure that looks like the test's subject
// and is not.
//
// Measured: wiring the darwin-carve check to "the first darwin provider" picked 2.1.252,
// which fails with `compiling __clode-scc-2.js failed: invalid property name` -- the very
// SCC-merge break the pin exists to sequence away. The test looked broken; the input was.
// 2.1.218 is also darwin, predates the break, and is what this now selects.
//
// Version compare is numeric-by-segment, not lexicographic: '2.1.9' must not sort above
// '2.1.10'.
function newerThanPin(binPath) {
  const pin = pinnedVersion();
  if (!pin) return false;
  const m = /providers[\\/](\d+(?:\.\d+)*)[\\/]/.exec(binPath);
  if (!m) return false;              // not from the versioned store: cannot tell, do not exclude
  return cmpVersion(m[1], pin) > 0;
}

function pinnedVersion() {
  try {
    const line = fs.readFileSync(path.join(REPO, 'UPSTREAM_PIN'), 'utf8')
      .split('\n').map((l) => l.match(/^claude-code (.+)$/)).find(Boolean);
    return line ? line[1].trim() : null;
  } catch { return null; }
}

// The one version order (libexec/version-compare.cjs).
const { compareVersions: cmpVersion } = require('../../libexec/version-compare.cjs');

// THE rg ORACLE: providerBin's provider when it RUNS as rg (native's embedded rg answers `--version` under argv0
// rg), else null. CI's suite hands the tests a MINIMISED carve (scripts/probe/stage-provider.mjs: only clode reads it,
// it cannot run), and a provider for another platform cannot run here either: a test judging against native rg
// skips on null, naming rgOracleSkip, where it used to spawn the carve and fail (EACCES). A native that can run here and
// failed THROWS instead, and is asked again the next time; only an answer is kept (scripts/lib/native-oracle.cjs
// askVersion). Both answers used to be kept here: one start over the 60 s limit skipped the rest of the file (Task 8g).
//
// THE INSTALLED NATIVE: a CI job that stages a minimised carve installed the full pinned native first (`npm i -g`), and
// scripts/probe/record-provider.mjs recorded its path as CLODE_PROVIDER_RECORDED_PATH. Every native-runs row skipped in the
// suite rows while that native sat installed beside them (2026-12-07: ~19 tests no job ran). The candidates, in order:
// the provider the tests are handed, then that one.
function nativeCandidates(env = process.env) {
  return [...new Set([providerBin(env), env.CLODE_PROVIDER_RECORDED_PATH].filter((b) => b && fs.existsSync(b)))];
}
function rgNativeOf(env, opts) {
  const { nativeRgVersion } = require('../../scripts/lib/rg-probe.cjs');
  for (const bin of nativeCandidates(env)) {
    const version = nativeRgVersion(bin, opts);
    if (version) return { bin, version };
  }
  return null;
}
function rgOracle(env = process.env, opts) {
  const n = rgNativeOf(env, opts);
  return n && n.bin;
}
function rgOracleSkip(env = process.env) {
  const c = nativeCandidates(env);
  return c.length ? `the provider ${c.join(' nor ')} does not run as rg here (a minimised carve, or another platform's binary)` : skipReason(env);
}
// THE way a test gets native's embedded rg: { bin, version } of the first candidate that answers as rg, else { skip }
// in NATIVE_ABSENT_SKIP's shape. A test that resolved providerBin() and probed it itself judged the wrong binary twice
// (2026-12-08, ci 47978115857: four guards skipped "did not answer as rg here", a reason no gate read, while the
// recorded native sat installed; the darwin oracle gated on rgOracle and then ran providerBin's minimised carve, EACCES).
// test/shim/rg-native-resolution.test.cjs holds every rg test to it.
function rgNative(env = process.env) {
  return rgNativeOf(env) || { skip: rgOracleSkip(env) };
}
// The skip reasons that say "no runnable native here". test/cell-reporter.mjs stamps such a skip with the native this
// job DID have (runnableNative), and gates-ran-in-ci reports one that had it: the test resolved a native its own way
// and missed the installed one (2026-12-07: four tests did, in every suite row). Keep the reasons in this shape.
const NATIVE_ABSENT_SKIP = /does not run (as rg here|here as native)|^no provider binary resolved/;
// The first candidate that RUNS as native here (`--version` answers), else null; one that can run and failed throws.
function runnableNative(env = process.env, opts) {
  const { runsHere } = require('../../scripts/lib/native-oracle.cjs');
  return nativeCandidates(env).find((bin) => runsHere(bin, opts)) || null;
}
// Why runnableNative found none, in NATIVE_ABSENT_SKIP's shape (so gates-ran-in-ci reports a job that HAD one).
// A native named by hand that is not there is what is missing (native-oracle.cjs never falls through to the provider).
function runnableNativeSkip(env = process.env) {
  const named = ['CLODE_NATIVE_ORACLE', 'CLODE_NATIVE_CLAUDE'].find((k) => env[k] && !fs.existsSync(env[k]));
  if (named) return `${named}=${env[named]} does not run here as native: it does not exist`;
  const c = nativeCandidates(env);
  return c.length ? `the pinned provider ${c.join(' nor ')} does not run here as native (a minimised carve, or another platform's binary)`
    : `no provider binary resolved: ${skipReason(env)}`;
}

module.exports = { providers, providerBin, providerBinFor, platformSkipReason, skipReason, isBunContainer, pinnedVersion, cmpVersion, rgOracle, rgOracleSkip, rgNative, nativeCandidates, runnableNative, runnableNativeSkip, NATIVE_ABSENT_SKIP, REPO };
