'use strict';
require('./suite-home.cjs');   // the suite's own HOME, also for a standalone `node --test` run (ruling G33)
// The oracle's two runtime models — how each build target runs a cli.cjs.
//
//   naude-model:  node cli.cjs …                       (real Node built-ins)
//   quaude-model: tjs run node-shim/loader.cjs cli.cjs … (the shim under test)
//
// These mirror what the PACKAGED binaries do (a naude SEA re-invokes its embedded
// node on the baked cli.cjs; a blobulated quaude boots cli.qbc under tjs + the shim),
// so the parity gate can diff the two runtimes WITHOUT scripts/stage0.mjs or CLODE_ENGINE.
// Both are gone in the builder-only surface; the oracle outlives them.
//
// The caller stages cli.cjs and bun-shim.cjs into the same dir (see stageBundle):
// the extractor injects a __dirname-relative require of bun-shim.cjs into cli.cjs,
// and NODE_PATH supplies the ext-deps.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { tjsBin } = require('../../scripts/platform-tag.cjs');
const { updaterOff } = require('./updater-off.cjs');
const { spawnCollect } = require('./spawn-collect.cjs');

const REPO = path.resolve(__dirname, '../..');
const LOADER = path.join(REPO, 'libexec/node-shim/loader.cjs');
// Claude Code's ext-deps (deps/claude/package.json) — NOT clode's own; clode
// has none (test/build/clode-self-deps.test.cjs). Both models load cli.cjs, which
// requires these.
const DEPS = path.join(REPO, 'deps', 'claude', 'node_modules');

// NODE_PATH := our ext-deps, ahead of anything the caller already had. Never
// carries CLODE_ENGINE through: the models ARE the engine choice.
// The updater is off for both models (test/lib/updater-off.cjs): this env is built for the child, so it inherits nothing.
function modelEnv(opts) {
  const env = updaterOff(opts.env || {});
  env.NODE_PATH = env.NODE_PATH ? DEPS + path.delimiter + env.NODE_PATH : DEPS;
  delete env.CLODE_ENGINE;
  return env;
}

// The argv each model runs. One builder, so the sync and async dispatches can
// never drift apart on the thing the oracle is actually comparing.
function naudeCommand(cli, args, opts) {
  return { cmd: opts.node || process.execPath, argv: [cli, ...args] };
}
function quaudeCommand(cli, args, opts) {
  const tjs = opts.tjs || process.env.CLODE_TJS || tjsBin(REPO);
  return { cmd: tjs, argv: ['run', LOADER, cli, ...args] };
}

function dispatchSync({ cmd, argv }, opts) {
  const spawn = opts.spawn || require('node:child_process').spawnSync;
  const r = spawn(cmd, argv, {
    encoding: 'utf8',
    input: opts.input !== undefined ? opts.input : '',
    cwd: opts.cwd,
    env: modelEnv(opts),
    timeout: opts.timeout,
  });
  return { status: r.status, signal: r.signal ?? null, stdout: r.stdout || '', stderr: r.stderr || '' };
}

// Async dispatch. REQUIRED whenever the caller hosts the mock Anthropic server
// in-process: spawnSync blocks this event loop until the child exits, so the
// mock can never accept the child's connection and both sides wait forever.
// (Repros with a bare http server + a spawnSync'd client — it is an event-loop
// property, not a bundle bug.) stdin is 'ignore' so `-p` does not block on it, unless opts.input is given: then it
// is a pipe that carries opts.input and closes, as `echo ... | quaude -p` gives it (test/shim/node-shim-stdin-piped.test.cjs).
function dispatchAsync({ cmd, argv }, opts) {
  const t0 = Date.now();
  const piped = opts.input !== undefined;
  // spawn-collect: resolves on 'close', and a timeout kill is written into stderr (CI 45646543044 hung with none).
  return spawnCollect(cmd, argv, { cwd: opts.cwd, env: modelEnv(opts), ...(piped ? { stdio: ['pipe', 'pipe', 'pipe'] } : {}) },
    { timeoutMs: opts.timeout || 0, ...(opts.spawn ? { spawn: opts.spawn } : {}),
      ...(piped ? { onSpawn: (child) => { child.stdin.on('error', () => {}); child.stdin.end(opts.input); } } : {}) })
    .then((r) => ({ status: r.status, signal: r.signal ?? null, stdout: r.stdout, stderr: r.stderr, timedOut: r.timedOut, ms: Date.now() - t0 }));
}

// naude-model — what a naude binary does: run the baked cli.cjs under node.
function runNaudeModel(cli, args = [], opts = {}) {
  return dispatchSync(naudeCommand(cli, args, opts), opts);
}
function runNaudeModelAsync(cli, args = [], opts = {}) {
  return dispatchAsync(naudeCommand(cli, args, opts), opts);
}

// quaude-model — what a quaude binary does: run cli under tjs + the node-shim.
function runQuaudeModel(cli, args = [], opts = {}) {
  return dispatchSync(quaudeCommand(cli, args, opts), opts);
}
function runQuaudeModelAsync(cli, args = [], opts = {}) {
  return dispatchAsync(quaudeCommand(cli, args, opts), opts);
}

// A PACKAGED target (a built naude or quaude): it carries its own engine and its
// own baked cli.cjs, so it takes the user's args directly. Same async dispatch —
// the mock server lives in the caller's event loop either way.
function runBinaryAsync(bin, args = [], opts = {}) {
  return dispatchAsync({ cmd: bin, argv: args }, opts);
}

// The provider both models bake: the upstream Bun-packaged CC binary. Honors the
// tests' CLODE_PROVIDER_BIN first, else the PINNED provider (test/lib/provider-resolve.cjs
// providerBin: CLODE_CLAUDE_BIN, then UPSTREAM_PIN's version in the stores). Never
// clode-resolve's resolveClaudeBin, which this used to fall through to and which ends at
// PATH (fidelity-matrix Task 7b): PATH's claude is the operator's own install, at whatever
// version its updater fetched, not the pin -- the "NOT pin-capped" note test/lib/built-binary.cjs
// and test/shim/node-shim-wall-tripwires.test.cjs carry.
function resolveProviderBin(env = process.env) {
  const explicit = env.CLODE_PROVIDER_BIN;
  if (explicit) return fs.existsSync(explicit) ? explicit : null;
  return require('./provider-resolve.cjs').providerBin(env);
}

// Carve cli.cjs out of a provider and stage it beside bun-shim.cjs — the layout
// both models require (the extractor injects a __dirname-relative bun-shim
// require into cli.cjs). This is a naude's payload, unpackaged.
//
// THROUGH CLODE'S OWN STAGING, deliberately, and not by spawning
// libexec/extract-claude-js.cjs the way this did until 2026-08-29. The raw extractor
// emits a graph runner from the graph EXACTLY as upstream shipped it, residual cyclic
// `import.meta.require("/$bunfs/root/chunk-….js")` edges and all; only clode's staging
// (libexec/clode-extract.cjs) merges those away. So the oracle was running a cli.cjs
// that no built target ever runs — and from Claude Code 2.1.243, when the CLI became a
// code-split graph, that difference stopped being cosmetic: the mock round-trip, both
// agentic rows, the credentialed-dispatch rows and the naude reference all died on the
// first residual require, in five CI jobs at once, while `clode build` stayed green.
//
// The cache dir is clode's real layout under a TEMP root (never ~/.cache/clode: a test
// must not seed the operator's store, and a fresh runner would trip the hermeticity
// gate). It is keyed like clode's own — one merge per provider per job, not one per
// test file — and the per-test dir gets copies, because callers use it as a cwd and
// write into it.
function stageCli(bin, opts = {}) {
  const dir = opts.dir || fs.mkdtempSync(path.join(os.tmpdir(), 'oracle-stage-'));
  const cli = path.join(dir, 'cli.cjs');
  const { cacheKey } = require(path.join(REPO, 'libexec/clode-resolve.cjs'));
  const { extractIfNeeded } = require(path.join(REPO, 'libexec/clode-extract.cjs'));
  // the ORIGINAL temp dir under test/run.mjs, whose per-run root goes at exit (test/lib/run-tmp.cjs STABLE)
  const root = process.env.CLODE_ORACLE_STAGE_ROOT
    || path.join(process.env.CLODE_TEST_ORIGINAL_TMP || os.tmpdir(), 'clode-oracle-stage');
  const cacheDir = path.join(root, cacheKey(bin));
  extractIfNeeded({
    bin,
    cacheDir,
    libexec: path.join(REPO, 'libexec'),
    verbose: !!process.env.CLODE_VERBOSE,
  });
  fs.copyFileSync(path.join(cacheDir, 'cli.cjs'), cli);
  fs.copyFileSync(path.join(cacheDir, 'bun-shim.cjs'), path.join(dir, 'bun-shim.cjs'));
  // bun-shim.cjs requires its companions from its own directory; the extract cache keeps
  // them beside it (libexec/clode-extract.cjs, test/shim/shim-companions.test.cjs).
  fs.copyFileSync(path.join(cacheDir, 'unicode-text.cjs'), path.join(dir, 'unicode-text.cjs'));
  fs.copyFileSync(path.join(cacheDir, 'rg-native.cjs'), path.join(dir, 'rg-native.cjs'));
  fs.copyFileSync(path.join(cacheDir, 'rg-regex.cjs'), path.join(dir, 'rg-regex.cjs'));
  for (const c of ['rg-walk.cjs', 'rg-types.cjs', 'rg-entry.cjs', 'path-lookup.cjs', 'version-compare.cjs']) fs.copyFileSync(path.join(cacheDir, c), path.join(dir, c));
  return { dir, cli, cacheDir };
}

// Resolve + stage in one step; null when no usable provider exists AT ALL (the
// !bin case — genuine absence). When a provider WAS found but staging THREW —
// the local /usr/local/bin/claude case (not Bun-packaged — the extractor
// rightly rejects what it cannot carve) as much as a genuine break (e.g.
// upstream's 2.1.257 SCC-merge incompatibility, UPSTREAM_PIN) — that is not
// absence, and must not collapse into the same value as absence: return
// { error } instead, naming the real thrown message. A bare `catch { return
// null; }` here once made "no provider" and "provider found, and staging it
// blew up" indistinguishable — 13 tests silently went from running to skipping
// with a generic message, one of them (shim-surface.test.cjs) a red gate
// reporting real golden-map drift (BACKLOG.md).
//
// Callers SKIP on both null and .error — see providerSkipReason below — never
// fail on either, but a .error skip message must name the real error, not the
// generic "no provider" text.
function stageProviderCli(opts = {}) {
  const bin = opts.bin || resolveProviderBin(opts.env || process.env);
  if (!bin) return null;
  try {
    return stageCli(bin, opts);
  } catch (e) {
    return { error: e && e.message || String(e) };
  }
}

// Turns a stageProviderCli() result into the t.skip() reason a caller should
// use, or null when staging actually succeeded (the caller should proceed).
// Keeps every call site's skip message honest without each one re-deriving the
// null-vs-.error distinction by hand.
function providerSkipReason(staged, genericReason) {
  if (staged && staged.error) return `provider found but staging it failed: ${staged.error}`;
  if (!staged) return genericReason;
  return null;
}

module.exports = {
  REPO, LOADER, DEPS,
  runNaudeModel, runQuaudeModel,
  runNaudeModelAsync, runQuaudeModelAsync, runBinaryAsync,
  resolveProviderBin, stageCli, stageProviderCli, providerSkipReason,
};
