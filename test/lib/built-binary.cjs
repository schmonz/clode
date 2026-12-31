'use strict';
// builtQuaude() -> { path } | { skip: reason }, and it THROWS when the build fails
//
// A SKIP IS A MISSING PRECONDITION, NEVER A FAILED BUILD (fidelity-matrix Task 8c, 2026-12-25). With an engine and a
// provider here, `clode build` failing is the product failing, so buildProduct throws and the test that asked is red.
// It used to be a skip, and eight Windows tests were green for weeks saying "clode build failed" (CI 51849239267):
// each named its output `quaude`, a file Windows cannot spawn, so the build's own smoke died. Every test that builds a
// quaude or a naude to drive goes through buildProduct, which names it; test/e2e/built-binary.test.cjs holds them to both.
//
// The umbrella's phase 3 rule: the suite drives the BUILT product, not the source
// tree. This is the ONE seam every gated-on-a-built-quaude test calls through.
//
// Measured on this box 2026-09-13, exact numbers in task-3-report.md: with engine
// + provider already resolvable and deps/claude/node_modules already installed
// in-tree (so this never touches the network), a build here lands in the same
// ballpark as the phase's own 14s finding once the extraction cache below is
// warm. That is nowhere near "every test file pays it" — memoization is what
// keeps one process's whole run of consumers from paying it more than once, and
// the stable cache dir is what keeps successive PROCESSES from each paying the
// upstream-extraction cost that memoization alone can't share across them.
//
// CLODE_QUAUDE wins, unconditionally, on every call — never folded into the memo.
// This is not a convenience: it is how CI (which already builds artifacts it
// could hand over) and the slowest box this project supports (Mavericks, per the
// umbrella) keep this rule from taxing them. A caller that reads process.env
// AFTER an earlier no-override build must still see the override honoured on its
// own call, so the check runs first, every time, ahead of the memo. Its value is
// still EXISTENCE-CHECKED: a stale path must skip with a reason naming the
// variable, never hand a consumer a spawnSync on a file that isn't there.
//
// NO CONTENT KEY, NO STALENESS HASH — deliberate. "Build once per process,
// memoize the path" is the whole cache-invalidation story here. A second
// hand-rolled key (a source hash, a version string) would repeat the exact
// mistake phase 2 already caught in MERGER_VERSION: a hand-maintained '12'
// standing in for a hash of the merger's own source, because keys here are
// NEVER hand-written. Phase 4 owns derived content keys; until it lands, a
// process that wants a fresh build starts a fresh process (every test-runner
// invocation already does).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '../..');
const ENTRY = path.join(REPO, 'scripts', 'stage0.mjs');

// provider-resolve.cjs, NOT oracle-models.cjs's resolveProviderBin. The latter WAS
// filed (BACKLOG.md) as NOT pin-capped (fixed 2026-12-25, fidelity-matrix Task 7b: it now
// falls back to provider-resolve's providerBin, never resolveClaudeBin), and was: under an ambient CLODE_STATE_ROOT pointed
// at a fresh tmpdir -- which ordinary standalone use of this file can produce, even
// though test/run.mjs itself never does (it sets CLODE_PROVIDER_BIN centrally,
// via THIS SAME resolver, before any test file spawns; resolveProviderBin then
// short-circuits on it and never falls through) -- it falls through
// resolveClaudeBin's `current` step to whatever plain `claude` sits on PATH,
// which can be many versions past UPSTREAM_PIN and incompatible with this repo's
// SCC merge. provider-resolve.cjs's providerBin()/skipReason() never consult
// CLODE_STATE_ROOT at all (storeDir() reads env.HOME directly) and cap selection
// at UPSTREAM_PIN by construction, so there is no strip-the-env workaround to
// maintain here — the resolver itself cannot produce the wrong answer.
const { providerBin, skipReason: providerSkipReason } = require('./provider-resolve.cjs');
const { tjsPath } = require('./node-shim-helper.cjs');
const { stateRoot } = require('./state-root-helper.cjs');
const { pinnedNode } = require('./pinned-node-store.cjs');
const { isMuslRuntime } = require('../../libexec/provider-policy.cjs');

// One build per process, its failure included: a failed one is thrown again, never built again.
function once(f) {
  let r = null;
  return () => {
    if (!r) { try { r = { value: f() }; } catch (error) { r = { error }; } }
    if (r.error) throw r.error;
    return r.value;
  };
}

// The STABLE extraction cache every build here shares (see CLODE_CACHE in build() below).
// Kept in the ORIGINAL temp dir under test/run.mjs (its per-run root is removed at exit; test/lib/run-tmp.cjs STABLE), so a
// run reuses the last run's extraction.
const STABLE_CACHE = path.join(process.env.CLODE_TEST_ORIGINAL_TMP || os.tmpdir(), 'clode-built-binary-cache');

// Every build's private scratch dir, so exit-cleanup can remove exactly what THIS
// process created and nothing another concurrent process is still using.
const builtDirs = [];
let cleanupRegistered = false;
function registerCleanup() {
  if (cleanupRegistered) return;
  cleanupRegistered = true;
  process.on('exit', () => {
    for (const d of builtDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* best effort on exit */ } }
  });
}

// The file name a built binary has on this host. `clode build` on Windows writes an explicit --out exactly as given
// (libexec/clode-build.cjs resolveBuildOut; only --target windows-* gains .exe there), and Windows cannot spawn a file
// with no extension, so the .exe is the caller's to say (ci 47978115857: ~20 Windows rows, spawn ... ENOENT).
const exeName = (name, platform = process.platform) => (platform === 'win32' && !/\.exe$/i.test(name) ? `${name}.exe` : name);

// buildProduct({ dir, provider, engine, cache }) -> the path of the quaude (or naude) built into `dir`; THROWS, with
// the build's own output, when it fails. The caller has established its provider and engine (or skipped for want of them).
function buildProduct({ dir, provider, engine, cache = path.join(dir, 'cache'), naude = false, nodes, timeout = 300000, run = spawnSync }) {
  const name = naude ? 'naude' : 'quaude';
  const out = path.join(dir, exeName(name));
  const r = run(process.execPath, [ENTRY, 'build', ...(naude ? ['naude'] : []), '--out', out], {
    encoding: 'utf8',
    timeout,
    env: {
      ...process.env,
      CLODE_CLAUDE_BIN: provider,
      CLODE_TJS: engine,
      CLODE_CACHE: cache,
      // Never the real ~/.local/share/clode: run.mjs's central CLODE_STATE_ROOT when the suite set one, else `dir`.
      CLODE_STATE_ROOT: stateRoot(dir),
      ...(nodes ? { CLODE_NODES: nodes } : {}),   // where the Node a naude embeds already is (pinned-node-store.cjs)
      DYLD_INSERT_LIBRARIES: '',
    },
  });
  if (!r.error && r.status === 0 && fs.existsSync(out)) return out;
  const how = r.error ? `could not run to its end: ${r.error.message}`
    : r.status === null ? `was killed by ${r.signal} (its timeout is ${timeout} ms)`
      : r.status !== 0 ? `failed (status ${r.status})` : `exited 0 and wrote no ${out}`;
  throw new Error(`clode build ${name} ${how}. An engine and a provider are here, so this is a failure, not a skip:\n${r.stdout || ''}\n${r.stderr || ''}`);
}

// build({ cache }) -> { path } | { skip }, or throws (buildProduct). `cache` is the CLODE_CACHE the build stages the
// provider in: STABLE_CACHE unless a caller hands it a scratch copy it has changed (the
// reset-invisibility gate builds from a carve whose reset thresholds it lowered, and must never
// write that carve where an ordinary build would pick it up).
function build({ cache = STABLE_CACHE, naude = false, provider = providerBin(process.env), engine = tjsPath(), run = spawnSync, node = pinnedNode } = {}) {
  if (!provider) {
    return { skip: providerSkipReason(process.env) };
  }

  if (!engine) {
    return { skip: 'no tjs engine binary (CLODE_TJS, or build one with scripts/build-tjs.cjs) to build a quaude with' };
  }

  // Its Node is a precondition too: absent, a skip; never a download inside the build, whose failure would be the build's.
  const store = naude ? node() : {};
  if (store.skip) return store;

  // A naude is assembled from the PREBUILT build/bundle/naude-entry.bundle.cjs (scripts/build/build-clode-main.mjs), which
  // nothing rebuilds when libexec/naude-entry.cjs changes: a naude built from a stale one is not this tree's (it
  // hid a naude regression in grep-native Task 10c's fix round 2). So it is rebuilt first, as CI's build does; on a
  // clean checkout the build/ it creates is removed again at exit (run.mjs's hermeticity guard).
  if (naude) {
    const buildDir = path.join(REPO, 'build');
    const preexisted = fs.existsSync(buildDir);
    const pre = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'build', 'build-clode-main.mjs')], { cwd: REPO, encoding: 'utf8', timeout: 300000 });
    if (!preexisted) process.on('exit', () => { try { fs.rmSync(buildDir, { recursive: true, force: true }); } catch { /* best effort */ } });
    if (pre.status !== 0) throw new Error(`scripts/build/build-clode-main.mjs could not rebuild the naude entry bundle: ${(pre.stderr || pre.error || '').toString().slice(0, 400)}`);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'built-binary-'));
  // `cache` (STABLE_CACHE unless the caller passed its own, see above). The default is
  // A STABLE, shared-across-processes cache dir, off-tree and off the real
  // operator store (~/.cache/clode is never touched) -- same shape as
  // oracle-models.cjs's CLODE_ORACLE_STAGE_ROOT and node-shim-helper.cjs's
  // tjsPath() scratch dir, both of which already persist under TMPDIR across
  // test processes on purpose. This is NOT a second content key: the cache
  // it warms (libexec/clode-extract.cjs, keyed by clode-resolve.cjs's own
  // cacheKey(providerBin)) already exists and is already keyed correctly by
  // the PROVIDER's own version/signature, not by anything this file
  // computes. Pointing CLODE_CACHE at a stable path only lets that
  // pre-existing cache survive across the separate OS processes each
  // `node --test` file runs in -- measured 2026-09-13: ~30s cold, ~9s once
  // this directory is warm (see task-3-report.md). It cannot go stale
  // against a change to clode's OWN build code: the merge/blobulate steps
  // read the current template and extractor fresh every call regardless;
  // only the upstream-provider extraction is skipped when unchanged.
  let out;
  try { out = buildProduct({ dir, provider, engine, cache, naude, nodes: store.nodes, run }); } catch (e) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
    throw e;
  }
  builtDirs.push(dir);
  registerCleanup();
  return { path: out };
}

// builtNaude() -> { path } | { skip: reason }: the same, for a naude (`clode build naude`: Claude Code baked into a
// Node SEA; ~33 s here). CLODE_NAUDE wins the same way CLODE_QUAUDE does. Under test/run.mjs it is built ONCE PER SUITE
// RUN, not once per file: some ten files drive one, and a naude costs three times a quaude.
const naudeOnce = once(() => (process.env.CLODE_TEST_RUN_TMP
  ? oncePerRun(path.join(process.env.CLODE_TEST_RUN_TMP, 'shared-naude'), () => build({ naude: true }), { ready: firstRun }) : build({ naude: true })));

// firstRun(bin): { version }, or {} (and why, on stderr) when it did not answer: then each file asks for itself, and its own
// test says so. Run by the maker, on the file everyone will use, so that no test's time pays for it, and the version it
// gave is handed out with the path, so that ten files do not each start a naude to ask again. A start is not cheap: V8
// compiles naude's 94.5 MB cli.cjs, which took 5 s and 7.7-10 GB of resident memory at its peak on an idle 16 GB Mac
// (2026-12-26), 7-9 s the first time a new copy runs, and over 60 s once in CI (51905880864).
function firstRun(bin, say = (m) => console.error(`built-binary: ${m}`)) {
  const { nativeVersion } = require('../../scripts/lib/native-oracle.cjs');
  try { return { version: nativeVersion(bin) }; } catch (e) { say(e.message); return {}; }
}

// oncePerRun(dir, make): make() -> { path } | { skip }, made by the first process to ask and shared through `dir` (in
// the run's temp root, which test/run.mjs removes). Everyone else waits for its answer, a failure included: a failed
// build fails every test that asked, and is not tried again. The maker's own copy goes with it (registerCleanup), so the
// shared one is a copy, and `ready(copy)` runs on it before it is published; what it returns is published too. A maker
// that died without answering is found by its pid and says so, rather than being waited for.
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
function oncePerRun(dir, make, { limitMs = 900000, ready = () => ({}) } = {}) {
  const answer = path.join(dir, 'answer.json'), maker = path.join(dir, 'maker'), infoPath = path.join(dir, 'maker.json');
  let published = false;
  const setPhase = (phase) => {
    try {
      fs.writeFileSync(`${infoPath}.part`, JSON.stringify({ pid: process.pid, file: process.argv[1] || null, phase, at: Date.now() }));
      fs.renameSync(`${infoPath}.part`, infoPath);
    } catch { /* best effort diagnostic */ }
  };
  const readInfo = () => {
    try {
      const i = JSON.parse(fs.readFileSync(infoPath, 'utf8'));
      return `${i.file ? `file ${i.file}, ` : ''}phase ${i.phase || 'unknown'}, ${Math.round((Date.now() - (i.at || Date.now())) / 1000)}s`;
    } catch { return ''; }
  };
  const publish = (a) => { published = true; fs.writeFileSync(`${answer}.part`, JSON.stringify(a)); fs.renameSync(`${answer}.part`, answer); };
  const read = () => {
    const a = JSON.parse(fs.readFileSync(answer, 'utf8'));
    if (a.error) throw new Error(a.error);
    return a;
  };
  let mine = true;
  try { fs.mkdirSync(dir); } catch (e) { if (e.code !== 'EEXIST') throw e; mine = false; }
  if (mine) {
    fs.writeFileSync(maker, String(process.pid));
    setPhase('make');
    const onExit = (code) => {
      if (!published) process.stderr.write(`built-binary: maker pid ${process.pid} (${process.argv[1] || 'unknown'}) exited with code ${code} before publishing ${answer} (${readInfo()})\n`);
    };
    process.on('exit', onExit);
    try {
      const r = make();
      if (r.path) {
        setPhase('copy');
        const shared = path.join(dir, path.basename(r.path));
        fs.copyFileSync(r.path, shared);
        fs.chmodSync(shared, 0o755);
        setPhase('ready');
        publish({ ...ready(shared), path: shared });
      } else publish(r);
    } catch (e) { publish({ error: e.message }); }
    finally { process.removeListener('exit', onExit); }
    return read();
  }
  for (const until = Date.now() + limitMs; !fs.existsSync(answer); nap(200)) {
    const pid = fs.existsSync(maker) ? Number(fs.readFileSync(maker, 'utf8')) : 0;
    if (pid && !alive(pid) && !fs.existsSync(answer)) {
      const extra = readInfo();
      throw new Error(`the process building this run's shared binary in ${dir} (pid ${pid}${extra ? `; ${extra}` : ''}) died before it finished`);
    }
    if (Date.now() >= until) {
      const extra = readInfo();
      throw new Error(`the shared binary in ${dir} was not built within ${limitMs} ms${extra ? ` (${extra})` : ''}`);
    }
  }
  return read();
}
const quaudeOnce = once(() => build());
// Why no naude can run here, or null: the matrix's own answer (test/fidelity/matrix/applicability.cjs naudeOn: the pin
// carries no Node for this OS, or that Node asks for another libc or a newer macOS). It reads the pinned Node's own
// binary, so where that is not on the box yet it is undecided, and only musl is settled here without it: naude embeds
// nodejs.org's Node, whose Linux builds ask for glibc's loader.
function naudeNotHere() {
  if (process.platform === 'linux' && isMuslRuntime()) return 'naude does not run on musl: the Node it embeds is a glibc build';
  const { naudeOn, pinnedEngine } = require('../fidelity/matrix/applicability.cjs');
  const here = require('../fidelity/matrix/report-cell.cjs').hostPlatform();
  return naudeOn(here, pinnedEngine(process.env)).runs === false ? `naude does not run on ${here}` : null;
}
function builtNaude() {
  if (process.env.CLODE_NAUDE) {
    if (!fs.existsSync(process.env.CLODE_NAUDE)) return { skip: `CLODE_NAUDE=${process.env.CLODE_NAUDE} does not exist` };
    return { path: process.env.CLODE_NAUDE };
  }
  if (naudeNotHere()) return { skip: naudeNotHere() };
  return naudeOnce();
}

// naudeBeside(native) -> { path } | { skip }: the naude a fidelity test judges against `native`, the native it judges
// quaude against. Only where naude is a target AND that native runs (null: it does not), or nothing here is judged and
// nothing is built: with no reference there is no cell, and that keeps it off a box neither runs on (Mavericks). A naude
// of another version is the build's failure, never a skip: it is built from this very provider.
function naudeBeside(native, nativeSkip = 'no native runs here to judge naude against') {
  if (naudeNotHere()) return { skip: naudeNotHere() };
  if (!native) return { skip: nativeSkip };
  const b = builtNaude();
  if (b.skip) return b;
  const { nativeVersion } = require('../../scripts/lib/native-oracle.cjs');
  const want = nativeVersion(native), have = b.version || nativeVersion(b.path);
  if (have !== want) throw new Error(`the naude ${b.path} says ${JSON.stringify(have)}, and native ${native} ${JSON.stringify(want)}`);
  return b;
}

function builtQuaude() {
  if (process.env.CLODE_QUAUDE) {
    if (!fs.existsSync(process.env.CLODE_QUAUDE)) {
      return { skip: `CLODE_QUAUDE=${process.env.CLODE_QUAUDE} does not exist` };
    }
    return { path: process.env.CLODE_QUAUDE };
  }
  return quaudeOnce();
}

module.exports = { builtQuaude, builtNaude, naudeBeside, naudeNotHere, oncePerRun, firstRun, buildQuaude: build, buildProduct, STABLE_CACHE, exeName };
