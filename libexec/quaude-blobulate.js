// quaude-blobulate.js — BLOBULATE: attach a payload blob to an engine image, producing one
// self-contained executable. This is the canonical definition of the word; everything else
// (comments, log lines, other files) points HERE rather than restating it — including
// libexec/clode-blobulate.cjs, the module named for the step, whose header opens by sending
// the reader to this one. Two files declaring themselves the home of one coined word is the
// exact failure this sentence exists to prevent, so if you add a definition somewhere else,
// delete this one instead of keeping both.
//
// WHY NOT "fuse", the word this replaces: `fuse` is Node SEA's name for a sentinel MARKER,
// not an operation — scripts/build-naude.mjs passes `sentinelFuse: 'NODE_SEA_FUSE_<hash>'`
// to postject.inject(). We had promoted a flag's name to the name of the whole step, which
// is why it never explained itself.
//
// The two products do not share a MECHANISM, and those words stay true where they are used:
//   naude   postject INJECTS a blob into a copy of the node binary (Node's own vocabulary)
//   quaude  the payload is APPENDED to the engine image as a canonical-LE trailer (below)
// "Blobulate" is the general act, because what the two share is a payload blob — this file
// is quaude's half of it; scripts/build-naude.mjs is naude's.
//
// quaude blobulate worker — the tjs-side half of `clode build` (driven by
// libexec/clode-build.cjs). Runs under the SAME tjs binary that becomes the
// quaude template: the runtime-compiles-for-itself rule makes the quickjs
// BC_VERSION/config lockstep automatic (bytecode written by any OTHER build is
// undefined behavior — design memo §6.2).
//
// Usage (spawned by clode-build.cjs, not by hand):
//   tjs run quaude-blobulate.js <signed-base> <stage-dir> <node-shim-dir> \
//     <node_modules-dir> <bootstrap.mjs> <extras.json> <out>
//
//   signed-base: a COPY of the running tjs template, ALREADY ad-hoc re-signed
//     (sign-then-append discipline: appending invalidates strict Mach-O
//     validation, so signing must happen while the copy is still a plain
//     binary; the kernel only validates mapped code pages, so the blobulated
//     result executes fine — memo §6.1).
//   stage-dir:   quaude role — the extracted+hooked cache entry (cli.cjs +
//     bun-shim.cjs); builder role — a staging dir with clode-main.bundle.cjs.
//   extras.json: node-side fields (role, bundleVersion, clodeVersion, hooks,
//     template sha, manifest schema) PLUS `deps` — the ext-dep closure to embed.
//     The closure travels as DATA precisely because this worker runs under tjs
//     and cannot require() the node-side module that derives it.
//
// Output layout (memo §2):
//   [signed-base][members...][index JSON][quaude footer 32B][bootstrap bc][tx1k1.js 12B]
//
// The cyclic-group merge a code-split (2.1.243+) graph may need is a SEPARATE component,
// scripts/merge-step.mjs, with its own argv contract modeled on this one — this worker
// spawns it rather than doing the merge itself (Task 7).
import path from 'tjs:path';

const [signedBase, stageDir, shimDir, nmDir, bootstrapPath, extrasPath, out, templatePath] = tjs.args.slice(3);
if (!out) {
  console.error('usage: tjs run quaude-blobulate.js <signed-base> <stage-dir> <node-shim-dir> <node_modules-dir> <bootstrap.mjs> <extras.json> <out> [pristine-template]');
  tjs.exit(64);
}

const enc = new TextEncoder();
const dec = new TextDecoder();

async function sha256hex(bytes) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).toHex(); // native (engine-api-floor)
}

// Every filesystem call here that is not expected to fail goes through fsOp, so a failure says WHICH call on WHICH
// path. tjs raises an async fs error from C with no JavaScript frames, so an unnamed one reads only "Error: EINVAL:
// invalid argument": that is all the cosmo windows-latest smoke printed on a8976d29 (CI 49227264243), with five
// unnamed calls it could have been. test/blobulate-fs-ops-named.test.cjs holds this file to it.
async function fsOp(op, file, fn) {
  try { return await fn(); }
  catch (e) { throw new Error(`quaude-blobulate: ${op} ${file}: ${e.message ?? e}`); }
}

async function mustRead(file, what) {
  try { return await tjs.readFile(file); }
  catch (e) { console.error(`quaude-blobulate: cannot read ${what}: ${file} (${e.message ?? e})`); tjs.exit(1); }
}

// ---- residual cyclic requires (upstream 2.1.248+): merge each SCC ----------
// Upstream emits CJS `require()` of its own graph modules. The extractor converts every one it
// safely can into a static import; the rest (33 on 2.1.250) cannot become imports because the
// target statically imports its way back, and an import cycle has no valid compile order. The
// engine cannot drive module evaluation to completion synchronously from inside a require
// either, so a runtime bridge is not available (six approaches measured dead — see
// docs/superpowers/specs/2026-08-28-cyclic-scc-merge-design.md).
//
// The fix is to make the cycle stop crossing a module boundary at all: every strongly connected
// group of the post-conversion graph is MERGED into one module (libexec/scc-merge.cjs), and each
// former member becomes a re-export shim onto it. On 2.1.250 that is 3 groups of 95, 7 and 5.
//
// WHY THE RESULT IS CACHED. This worker runs ONCE PER TARGET, and merging the 95-module group
// costs ~345s under tjs (11s under node — pure interpreter cost, not an algorithmic problem).
// Extraction is already cached once per provider in ~/.cache/clode/<key>/ (cli.cjs, bun-shim.cjs),
// so the merged graph belongs beside them: every later build of the same provider, for any
// target, reuses it. The entry records the merger's OWN version as well as the provider key —
// without that, editing scc-merge.cjs would silently have no effect on any machine that had
// already built once.
//
// TASK 7: the merge itself (the cache read/compute/write above, and everything it needs to do
// them — scc-merge.cjs, graph-scc-merge.cjs, the moduleMeta guard) moved OUT of this file and
// into scripts/merge-step.mjs, a protocol-only component with its own argv contract (in the
// style this file's own header models). This worker no longer knows HOW the merge happens, only
// that it does: it spawns merge-step.mjs (below) and reads back what it wrote. MERGED_CACHE_FILE
// stays here only because this worker is the one that reads the result back — the filename is
// the two processes' sole shared contract; merge-step.mjs owns the format/version fields inside
// it.
const MERGED_CACHE_FILE = 'graph-merged.json';

// libexec/*.cjs, loaded by a worker that runs under tjs with no CJS resolver of its own. NOT the
// node-shim loader: that rewrites the text it evaluates, and these two files are consumed here
// verbatim. Both are deliberately dependency-free, so require() is a loud stub rather than a
// resolver.
function loadLibexecCjs(src, file) {
  const mod = { exports: {} };
  // eslint-disable-next-line no-new-func
  new Function('module', 'exports', 'require', '__filename', src)(
    mod, mod.exports,
    (spec) => {
      throw new Error(`quaude-blobulate: ${file} tried to require(${spec}) — the blobulate worker loads it `
        + 'with no module resolver. Keep the libexec .cjs files it loads dependency-free.');
    },
    file,
  );
  return mod.exports;
}

async function collect(dir, prefix, outArr) {
  for await (const item of await fsOp('readDir', dir, () => tjs.readDir(dir))) {
    const full = path.join(dir, item.name);
    const rel = `${prefix}/${item.name}`;
    let { isDirectory, isFile } = item;
    if (!isDirectory && !isFile) {
      // SunOS dirents carry no d_type — libuv reports every entry UNKNOWN
      // there, so both flags are false and the walk would silently collect
      // NOTHING (matrix solaris leg, dispatch #7 2026-07-10). stat() the
      // entry instead; on d_type platforms this branch never runs.
      const st = await fsOp('stat', full, () => tjs.stat(full));
      isDirectory = st.isDirectory;
      isFile = st.isFile;
    }
    if (isDirectory) {
      if (item.name === 'node_modules' || item.name === '.bin') continue;
      await collect(full, rel, outArr);
    } else if (isFile && !item.name.startsWith('._') && !item.name.startsWith('.DS_')) {
      outArr.push({ name: rel, data: await fsOp('readFile', full, () => tjs.readFile(full)) });
    }
  }
}

// Derived IDNA level of THIS build's URL host mapping (manifest field; the
// spike hardcoded it). Full UTS-46 (the pinned ada build) maps fullwidth
// compatibility characters; an ASCII+punycode-passthrough implementation
// (wurl L1') does not.
function deriveIdnaLevel() {
  try { if (new URL('http://ＡＢＣ.example/').hostname === 'abc.example') return 'uts46'; } catch { /* fall through */ }
  try { if (new URL('http://xn--nxasmq6b.example/').hostname === 'xn--nxasmq6b.example') return 'l1'; } catch { /* fall through */ }
  return 'unknown';
}

// The worker knows its own steps. It declares them here rather than having the
// builder declare them on its behalf: a component whose steps are named by its
// parent is only usable inside that parent (phase-2 design §2). Loaded via
// loadLibexecCjs (above) — NOT require(), which in this worker is a loud stub
// that throws. There is no module resolver here. (scripts/merge-step.mjs, the
// merge's own component, loads its copy of build-report.cjs the same way — it is
// a separate process with no module system between it and this one.)
const libexecDir = path.dirname(shimDir);
const { Reporter } = loadLibexecCjs(
  dec.decode(await mustRead(path.join(libexecDir, 'build-report.cjs'), 'the step reporter')),
  'build-report.cjs');
const report = new Reporter({ emit: (line) => { console.log(line); } });
// Each carved module's import.meta.dirname and .dir, derived from its graph name exactly as the runner derives them
// (libexec/module-meta.cjs). The engine derives only the url from the name, so a compiled module had no dirname.
const { moduleMetaAssignments } = loadLibexecCjs(
  dec.decode(await mustRead(path.join(libexecDir, 'module-meta.cjs'), 'the module-meta derivation')),
  'module-meta.cjs');

// ---- 1) members ------------------------------------------------------------
// The extras file (written by clode-build.cjs) names the payload ROLE:
//   quaude (default): the product — compiled Claude Code bundle + its runtime.
//   builder: a native clode — the esbuilt clode-main bundle as a SOURCE entry
//     (measured: 65KB, 0.24s boot under tjs — bytecode would force strict mode
//     on the whole esbuild output for no meaningful parse win), plus the
//     libexec support files `clode build` must materialize at blobulate time
//     (extractor, bun-shim, this worker, the bootstrap).
// Both roles ship the node-shim tree and the ext-dep closure: the builder needs
// the deps NOT for itself (clode-main imports node builtins only) but as the
// member INPUTS for the quaude it blobulates.
const extras = JSON.parse(dec.decode(await mustRead(extrasPath, 'manifest extras')));
const role = extras.role ?? 'quaude';
// `let`, not `const`: the quaude role has TWO shapes and only the staging artifact
// knows which. A code-split bundle (2.1.243+) compiles to graph.qbc + graph.idx and the
// manifest must name graph.qbc, or the loader would look for a cli.qbc that is not there.
let entryName = role === 'builder' ? 'clode-main.bundle.cjs' : 'cli.qbc';
const members = [];

// The ext-dep closure: package.json's `dependencies` plus their transitive
// closure, computed by clode-build.cjs (node side) and handed here as DATA —
// this worker runs UNDER TJS and cannot require() a shared node module to
// recompute it itself. This used to be a hardcoded list living right here,
// which silently drifted from package.json whenever a dependency was added
// without a matching edit to this file (duplication audit §1: a transitive
// bump or a new direct dep rotted the list identically, with no signal until
// a user hit "Cannot find module" deep in a session). A missing/empty deps
// array means an old clode-build.cjs blobulated this worker — fail loud rather than
// silently ship a quaude with an empty ext-dep closure.
const DEPS = extras.deps;
if (!Array.isArray(DEPS) || DEPS.length === 0) {
  console.error('quaude-blobulate: extras.json has no non-empty "deps" array (the ext-dep closure) — built by a stale clode-build.cjs?');
  tjs.exit(1);
}

if (role === 'builder') {
  // No `report` calls in this branch, deliberately: assembling a BUILDER copies
  // pre-esbuilt bundle files and libexec/scripts members verbatim — there is no
  // merge/compile/assets work here to name a step for. Not an oversight.
  members.push({ name: entryName, data: await mustRead(path.join(stageDir, 'clode-main.bundle.cjs'), 'esbuilt clode-main bundle') });
  // The naude entry point: pre-esbuilt off the user path (Task 4), staged
  // alongside clode-main.bundle.cjs by clode-build.cjs's bootstrap staging step.
  // Carried here (not built at naude-assembly time) so a later task can build
  // a naude without esbuild present on the user side.
  members.push({ name: 'naude-entry.bundle.cjs', data: await mustRead(path.join(stageDir, 'naude-entry.bundle.cjs'), 'esbuilt naude-entry bundle') });
  // libexecDir is declared once, at module scope (:236) — this block used to shadow it
  // with an identical `path.dirname(shimDir)`; collapsed to the single declaration.
  // The naude ASSEMBLER: scripts/build-naude.mjs (spawned under the fetched
  // pinned node), its repo-local requires scripts/platform-tag.cjs AND that
  // module's own sibling requires scripts/canonical-name.cjs (the artifact-name
  // source of truth) and scripts/build-scratch.cjs (the out-of-checkout scratch
  // allocator every build-dir helper in platform-tag.cjs now resolves through —
  // Task 8), and scripts/sea-sign.cjs (which build-naude execs to unsign/re-sign
  // the SEA — on macOS the ad-hoc re-sign after postject is MANDATORY or the
  // binary won't run), and scripts/tar-pack.cjs (which packs deps.tar in
  // process). A blobulated builder ships no scripts/ dir, so `clode build
  // naude` under clode-native materializes these (clode-blobulate.cjs's
  // materializeBlobPayload) and spawns the copy. Member names keep their scripts/
  // path (re-joined onto the payload dir verbatim). Committed files that always
  // exist → mustRead. (Miss one require in this list → "Cannot find module" only
  // under clode-native, invisible to a dev-checkout build — the acceptance-4 gate.)
  //
  // merge-step.mjs rides in the SAME list for a different reason (Task 7): it is not a
  // naude-assembler dependency, it is what THIS worker (below, in the quaude-product role)
  // spawns under tjs to do the cyclic-group merge. A self-blobulated builder that materializes
  // scripts/build-naude.mjs but omits scripts/merge-step.mjs would build fine and then die
  // the first time it re-blobulates a provider with residual cyclic requires — same failure
  // shape the acceptance-4 gate exists to catch for the naude assembler's own chain.
  for (const f of ['build-naude.mjs', 'platform-tag.cjs', 'canonical-name.cjs', 'build-scratch.cjs', 'sea-sign.cjs', 'merge-step.mjs', 'tar-pack.cjs']) {
    members.push({ name: `scripts/${f}`, data: await mustRead(path.join(path.dirname(libexecDir), 'scripts', f), `naude assembler member scripts/${f}`) });
  }
  // host-provision.cjs rides here as forwarded bytes, same as its loop-siblings
  // above — never require()'d from this materialized dir, only carried so a
  // self-blobulated clode-native can re-blobulate targets. The quaude-product role below
  // deliberately omits it: no runtime provision() consumer on that side.
  for (const f of ['bun-shim.cjs', 'extract-claude-js.cjs', 'module-meta.cjs', 'quaude-blobulate.js', 'quaude-bootstrap.mjs', 'host-provision.cjs', 'target-update-check.cjs', 'bun-graph-plan.cjs', 'scc-merge.cjs', 'build-report.cjs', 'graph-scc-merge.cjs', 'graph-meta.js']) {
    members.push({ name: `libexec/${f}`, data: await mustRead(path.join(libexecDir, f), `libexec member ${f}`) });
  }
  // target-env.cjs member name is BARE (no libexec/ prefix), matching how
  // node-shim/* is stored below: the node-shim loader (SHIM_DIR =
  // '/quaude/node-shim/modules' when blobulated) requires it via a relative
  // '../../target-env.cjs' from modules/, which only lands on the archive
  // root — a 'libexec/' prefix here would 404 that require. clode-blobulate.cjs's
  // materialization step special-cases this bare name back onto disk at
  // libexec/target-env.cjs (sibling to node-shim/, matching this repo's own
  // layout) for the self-blobulate path.
  members.push({ name: 'target-env.cjs', data: await mustRead(path.join(libexecDir, 'target-env.cjs'), 'target-env.cjs member') });
  // deps/claude/package.json, member name matches its real repo path (unlike
  // target-env.cjs, no bare-root special-casing needed — clode-blobulate.cjs's
  // materialization step just re-joins `mat` + this name verbatim): the ext-dep
  // closure's SOURCE OF TRUTH — Claude Code's runtime deps, NOT clode's own
  // (clode has none). A blobulated builder ships no repo checkout, so when IT later
  // runs `clode build`, its clode-build.cjs needs this manifest on disk to walk
  // `dependencies` from (duplication audit §1 — the closure is derived, never
  // hand-listed).
  members.push({ name: 'deps/claude/package.json', data: await mustRead(path.join(path.dirname(libexecDir), 'deps', 'claude', 'package.json'), 'deps/claude/package.json member') });
  // deps/claude/package-lock.json, same reasoning as package.json just above:
  // the lockfile gate's (assertClosureMatchesLockfile, clode-build.cjs) SOURCE
  // OF TRUTH. A blobulated builder ships no repo checkout, so when it later runs
  // `clode build`, its clode-build.cjs needs this on disk to verify
  // node_modules matches the lockfile before embedding.
  members.push({ name: 'deps/claude/package-lock.json', data: await mustRead(path.join(path.dirname(libexecDir), 'deps', 'claude', 'package-lock.json'), 'deps/claude/package-lock.json member') });
  // postject's pure-JS pieces (dist/api.js does the actual SEA-blob inject;
  // dist/cli.js + package.json ride along for completeness) — so a blobulated
  // builder can eventually assemble a naude without a host esbuild/postject
  // toolchain (mirrors how clode-main.bundle.cjs / naude-entry.bundle.cjs,
  // above, are carried as our-source-only members). Resolved from the
  // checkout's deps/clode/node_modules/postject — the SAME tree
  // `npm ci --prefix deps/clode` populates and scripts/build-naude.mjs's
  // --postject default reads (one code path, two resolutions — checkout vs a
  // future blobulated-payload materialization — exactly like the deps/claude/
  // package.json member above, which resolves the same way in both cases
  // because libexecDir itself is already rebound upstream).
  //
  // Deliberately NOT a hard requirement yet (unlike deps/claude/package.json,
  // a committed file that must always exist): no CI job runs
  // `npm ci --prefix deps/clode` today — that lands with the fetch/materialize
  // wiring (a later task). A missing directory here just means this blobulated
  // builder was minted on a host that hasn't provisioned postject, and won't
  // be able to assemble a naude until it is (or until a later task teaches it
  // to fetch one) — skip with a loud warning instead of failing the whole
  // blobulate over a capability nothing yet exercises end-to-end.
  const postjectDir = path.join(path.dirname(libexecDir), 'deps', 'clode', 'node_modules', 'postject');
  let postjectPresent = false;
  try { postjectPresent = (await tjs.stat(postjectDir)).isDirectory; } catch { /* not provisioned on this host */ }
  if (postjectPresent) {
    for (const f of ['package.json', 'dist/cli.js', 'dist/api.js']) {
      members.push({
        name: `deps/clode/node_modules/postject/${f}`,
        data: await mustRead(path.join(postjectDir, f), `postject member ${f}`),
      });
    }
  } else {
    console.log(`quaude-blobulate: ${postjectDir} not provisioned — carrying no postject (this builder cannot assemble a naude until 'npm ci --prefix deps/clode' has been run somewhere in its lineage)`);
  }
  // The PRISTINE tjs template rides along (Q2 Decision 2): a shipped builder
  // must be able to blobulate with NOTHING on disk — `clode build` materializes this
  // member when no CLODE_TJS/build-tree template exists. Pristine = the
  // pre-signing bytes, so it matches the manifest's template identity exactly.
  members.push({ name: 'template/tjs', data: await mustRead(templatePath, 'pristine tjs template') });
} else {
  // TWO SHAPES OF BUNDLE. Through 2.1.241 the CLI is ONE @bun-cjs module and the
  // staging step wrote cli.cjs. From 2.1.243 it is a code-split ESM GRAPH and the
  // staging step wrote graph.json instead. Branch on which artifact is present rather
  // than on a version number: the stage already decided, using Bun's own module_format
  // field, and re-deciding here from a version string would be a second source of truth.
  const graphPath = path.join(stageDir, 'graph.json');
  let stagedGraph = null;
  try { stagedGraph = await tjs.readFile(graphPath); } catch (e) { stagedGraph = null; }

  if (stagedGraph) {
    const doc = JSON.parse(dec.decode(stagedGraph));
    if (doc.format !== 'clode-bun-graph-v1') {
      throw new Error(`quaude-blobulate: staged graph has format ${doc.format}, expected clode-bun-graph-v1`);
    }

    // `|| []` on purpose: absent and empty are the same thing, and both must be an exact no-op.
    // 2.1.247 and earlier have no cyclic requires at all and must take precisely today's path —
    // no merge, no cache read, no cache write, no diagnostics.
    const cyclicRequires = doc.cyclicRequires || [];
    const alreadyMerged = Boolean(doc.sccMerge);

    // RESIDUAL CYCLIC REQUIRES (upstream 2.1.248+). The extractor converted every require() of a
    // graph module it could turn into a static import; these could not, because the target
    // statically imports its way back. They are real: leave them and the target dies at runtime
    // with `cannot resolve '/$bunfs/root/chunk-….js'`. Merge each strongly connected group into a
    // single module instead.
    //
    // TASK 7: 'merge' is now declared, started and finished by scripts/merge-step.mjs itself —
    // NOT by this worker's `report`. It is spawned with stdout/stderr INHERITED, so its
    // MARK-prefixed protocol lines (and its plain log lines) land directly in this worker's own
    // stdout/stderr — the same fds clode-build.cjs already captures at the spawn seam — with no
    // relay code here. This worker only decides there IS a graph to hand it (always, when a
    // graph.json was staged at all) and, once it returns, whether there is a result to read back.
    const scriptsDir = path.join(path.dirname(libexecDir), 'scripts');
    const mergeStepPath = path.join(scriptsDir, 'merge-step.mjs');
    const mergeProc = tjs.spawn(
      [tjs.args[0], 'run', mergeStepPath, graphPath, libexecDir, stageDir],
      { stdin: 'ignore', stdout: 'inherit', stderr: 'inherit' });
    const mergeStatus = await mergeProc.wait();
    // A killed child is not exit 0 (build-report design's own lesson, repeated here): tjs
    // reports term_signal as a STRING, not a number, so a falsy/`!== null` check would miss a
    // SIGKILL. Check both fields explicitly.
    if (mergeStatus.term_signal || mergeStatus.exit_status !== 0) {
      throw new Error(`quaude-blobulate: the cyclic-group merge (${mergeStepPath}) exited abnormally `
        + `(status ${mergeStatus.exit_status}, signal ${mergeStatus.term_signal ?? 'none'})`);
    }
    if (cyclicRequires.length && !alreadyMerged) {
      // The merge computed fresh work (or reused ITS OWN cache) and wrote
      // <stage-dir>/graph-merged.json — see scripts/merge-step.mjs for the cache format. Apply
      // it onto doc exactly as a staging-time merge would have left it: doc.order is LONGER
      // after this (one synthetic module per merged group), so 'compile'/'assets' below MUST be
      // planned from doc.order AFTER this point, not before — build-compose.cjs's mismatch
      // check treats any over-report as a hard failure, unconditionally, even for a step that
      // would have been allowed to under-report.
      const mergedRaw = await mustRead(path.join(stageDir, MERGED_CACHE_FILE), 'the merged graph');
      const merged = JSON.parse(dec.decode(mergedRaw));
      for (const n of Object.keys(merged.sources)) doc.sources[n] = merged.sources[n];
      doc.order = merged.order;
    }
    // else: either there was nothing to merge, or the staged graph was ALREADY MERGED, AT
    // STAGING (libexec/clode-extract.cjs) — the staged graph is the input to BOTH targets, and
    // doing the merge there means a graph-runner naude embeds — and every node-shim oracle
    // stages — from an already-merged doc instead of dying on the first residual require. Either
    // way doc is already correct and there is nothing on disk to read back.

    // 'compile' and 'assets' declared HERE, not at parse time: doc.order has reached its
    // FINAL shape now (the merge, if it ran, already grew it) — the plan-timing rule (design §6)
    // applied literally: a denominator attaches once truly known, not at the first moment it is
    // convenient to write down. doc.assets is never touched by the merge, so its total was
    // always safe, but declaring both together keeps one plan() call per "what's now known"
    // instant rather than splitting for no reason.
    report.plan([
      { name: 'compile', total: doc.order.length },
      { name: 'assets', total: doc.assets ? Object.keys(doc.assets).length : 0 },
    ]);

    // Compile every unit IN THE STAGED ORDER. Order is not cosmetic: compile()
    // resolves imports as it compiles, so a module whose dependency has not been
    // compiled yet fails with "could not load" naming a module that is perfectly
    // fine. The stage produced a topological order; trust it and fail loudly if it
    // is wrong rather than half-building.
    report.start('compile');
    const t0 = performance.now();
    const index = [];
    const parts = [];
    let off = 0;
    for (const name of doc.order) {
      const src = doc.sources[name];
      if (typeof src !== 'string') throw new Error(`quaude-blobulate: staged graph has no source for ${name}`);
      let bc;
      try {
        // the assignments go on the source's FIRST line (no newline), so every stack line number stays the graph's
        bc = tjs.engine.serialize(tjs.engine.compile(enc.encode(moduleMetaAssignments(name, { url: false }) + src), name));
      } catch (e) {
        throw new Error(`quaude-blobulate: compiling ${name} failed: ${e.message}\n`
          + '  A "could not load" here usually means the staged order is not topological.');
      }
      index.push({ name, off, len: bc.length });
      parts.push(bc);
      off += bc.length;
      report.progress('compile', index.length);
    }
    report.finish('compile', index.length);
    const all = new Uint8Array(off);
    let p = 0;
    for (const b of parts) { all.set(b, p); p += b.length; }
    // ONE blob plus an index, not 1459 archive members: the archive index is read and
    // verified eagerly at boot, and 1459 entries would put that cost on every start.
    members.push({ name: 'graph.qbc', data: all });
    // The prelude runs BEFORE the graph: it installs globalThis.Bun (which upstream's
    // modules reference directly) and __clodeCheckUpdate (which the autoupdater hooks
    // call). The CJS path gets it by prepending to cli.cjs; a graph has no single text
    // to prepend to, so it rides as its own member.
    if (typeof doc.prelude === 'string' && doc.prelude.length) {
      members.push({ name: 'graph-prelude.cjs', data: enc.encode(doc.prelude) });
    } else {
      throw new Error('quaude-blobulate: staged graph has no prelude — a built target would '
        + 'have no globalThis.Bun and a broken update path');
    }
    // TEXT ASSETS the bundle require()s by name (2.1.246+: 164 of them, 118 .md — prompt
    // preambles and quickrefs upstream moved out of JS). They are not modules and must not
    // be compiled; they ride as one member and the loader answers require() from it.
    // Without them the target boots and dies on its first turn with "cannot resolve
    // /$bunfs/root/loopAutonomousPreamble-*.md" — a file that exists only inside the
    // provider, so no host path can satisfy it.
    report.start('assets');
    if (doc.assets && Object.keys(doc.assets).length) {
      const a = enc.encode(JSON.stringify(doc.assets));
      members.push({ name: 'graph-assets.json', data: a });
      console.log(`quaude-blobulate: ${Object.keys(doc.assets).length} text assets -> `
        + `graph-assets.json (${(a.length / 1048576).toFixed(1)}MB)`);
    }
    report.finish('assets', doc.assets ? Object.keys(doc.assets).length : 0);
    entryName = 'graph.qbc';
    members.push({ name: 'graph.idx', data: enc.encode(JSON.stringify({ entry: doc.entry, modules: index })) });
    console.log(`quaude-blobulate: compiled ${index.length} modules -> graph.qbc `
      + `(${(all.length / 1048576).toFixed(1)}MB, ${(performance.now() - t0).toFixed(0)}ms)`);
  } else {
  // LEGACY SINGLE-BUNDLE PATH (pre-2.1.243, no code-split graph). No `report` calls in
  // this branch, deliberately: it has no 'merge'/'compile'/'assets' equivalent — one
  // module, compiled once, no cyclic-group merge, no asset pack — so there is nothing
  // honest to declare a denominator for. Not an oversight.
  // cli.cjs -> cli.qbc: replicate the loader's ENTRY transforms (shebang strip +
  // dynamic-import rewrite; fixVFlagPropertyEscapes self-gates off for >1MB
  // entries), wrap in the CJS wrapper as a module (=> strict), compile+serialize
  // under this very runtime. Keep the transform set in lockstep with
  // libexec/node-shim/loader.cjs — the transforms are frozen into the bytecode.
  let src = dec.decode(await mustRead(path.join(stageDir, 'cli.cjs'), 'staged bundle'));
  if (src.startsWith('#!')) src = src.slice(src.indexOf('\n') + 1);
  src = src.replace(/(^|[^\w$.])import(\s*\()/g, '$1__tjsDynImport$2');
  const wrapped = 'globalThis.__quaude_entry = function (exports, require, module, __filename, __dirname) {\n' + src + '\n};\n';
  const t0 = performance.now();
  const bc = tjs.engine.serialize(tjs.engine.compile(enc.encode(wrapped), '/quaude/cli.cjs'));
  console.log(`quaude-blobulate: compiled cli.cjs -> cli.qbc (${bc.length} bytes, ${(performance.now() - t0).toFixed(0)}ms)`);
  members.push({ name: 'cli.qbc', data: bc });
  }

  // bun-shim from the extracted stage (version-locked to the bundle by the
  // cache). scripts/build-naude.mjs reads it from this same staged location
  // (stagedBunShim) for the same reason — both build targets bake the shim the
  // bundle was extracted with, never one reached back for from the repo
  // (duplication audit §5: naude used to read REPO/libexec/bun-shim.cjs and
  // agreed with this only by accident, because clode-extract.cjs re-copies the
  // shim over the cached one on every cache hit).
  members.push({ name: 'bun-shim.cjs', data: await mustRead(path.join(stageDir, 'bun-shim.cjs'), 'staged bun-shim') });

  // The env contract the bootstrap applies before booting the bundle.
  // BARE member name (no libexec/ prefix) — see the builder branch's comment
  // above for why: the node-shim loader's blobulated SHIM_DIR has no 'libexec'
  // ancestor in the archive namespace, so process.cjs's relative require must
  // find this at the archive root.
  members.push({ name: 'target-env.cjs', data: await mustRead(path.join(path.dirname(shimDir), 'target-env.cjs'), 'target-env.cjs member') });

  // The PRELUDE's __clodeCheckUpdate does `require(__dirname + '/target-update-check.cjs')`
  // from inside cli.qbc, whose __dirname is the archive root ('/quaude') — same
  // resolution rule as bun-shim.cjs/target-env.cjs above (BARE member name, no
  // libexec/ prefix, so qvfsRead's '/quaude/'-stripping finds it). Without this
  // member the notify-only autoupdater path would 404 the moment it's invoked.
  members.push({ name: 'target-update-check.cjs', data: await mustRead(path.join(path.dirname(shimDir), 'target-update-check.cjs'), 'target-update-check.cjs member') });
}

// node-shim tree: THE committed loader + modules + internal (the loader's VFS
// seam activates when the bootstrap mounts the archive).
members.push({ name: 'node-shim/loader.cjs', data: await mustRead(path.join(shimDir, 'loader.cjs'), 'node-shim loader') });
await collect(path.join(shimDir, 'modules'), 'node-shim/modules', members);
await collect(path.join(shimDir, 'internal'), 'node-shim/internal', members);

// unicode-text.cjs, the ONE clustering/width implementation, at the archive ROOT in BOTH
// roles. Two requirers find it there: bun-shim.cjs (quaude role) as its own sibling,
// `require(__dirname + '/unicode-text.cjs')` from '/quaude/'; and node-shim's Intl
// polyfill (modules/intl.cjs, installed eagerly whenever the engine has no Intl — the
// builder too — and requiring this at its first Intl.Segmenter segment()) as
// `require('../../unicode-text.cjs')` from '/quaude/node-shim/modules', the same relative
// climb process.cjs makes to target-env.cjs. A builder that carried it only as
// `libexec/unicode-text.cjs` would throw at its first segmented string (before 18f74c8
// made that require lazy, at boot). clode-blobulate.cjs's materialization puts the bare name back at
// libexec/unicode-text.cjs, beside node-shim/ (again like target-env.cjs), where a
// self-blobulated builder's extract cache and quaude blobulate read it. Read from
// libexecDir, NOT stageDir: it is clode's own code, not version-locked to the bundle
// (see test/shim-companions.test.cjs).
members.push({ name: 'unicode-text.cjs', data: await mustRead(path.join(libexecDir, 'unicode-text.cjs'), 'unicode-text.cjs member') });

// rg-native.cjs, quaude's rg (every rg the bundle spawns is answered by it, never a host
// ripgrep), at the archive ROOT in BOTH roles for the same reasons as unicode-text.cjs just
// above: bun-shim.cjs (quaude role) requires it as its own sibling,
// `require(__dirname + '/rg-native.cjs')` from '/quaude/', and a self-blobulated builder
// needs it on disk at libexec/rg-native.cjs to stage it into the quaudes it builds
// (clode-blobulate.cjs's materialization puts it there). Read from libexecDir: clode's own
// code, not version-locked to the bundle (test/shim-companions.test.cjs).
members.push({ name: 'rg-native.cjs', data: await mustRead(path.join(libexecDir, 'rg-native.cjs'), 'rg-native.cjs member') });
// rg-regex.cjs, rg's regex dialect, which rg-native.cjs requires as ITS sibling
// (`require(__dirname + '/rg-regex.cjs')`): at the archive ROOT beside it, for the same reasons.
members.push({ name: 'rg-regex.cjs', data: await mustRead(path.join(libexecDir, 'rg-regex.cjs'), 'rg-regex.cjs member') });
// rg-walk.cjs (rg's walk) and rg-types.cjs (rg's type table and version text, generated from native), which
// rg-native.cjs requires as its siblings too (grep-native Task 9): at the archive ROOT beside it, the same way.
members.push({ name: 'rg-walk.cjs', data: await mustRead(path.join(libexecDir, 'rg-walk.cjs'), 'rg-walk.cjs member') });
members.push({ name: 'rg-types.cjs', data: await mustRead(path.join(libexecDir, 'rg-types.cjs'), 'rg-types.cjs member') });
// rg-entry.cjs, the rg COMMAND (grep-native Task 10c): what a quaude invoked as rg runs (the bootstrap names it the
// entry, libexec/quaude-bootstrap.mjs), and what bun-shim.cjs requires as its sibling for the shell function the Bash
// tool's `rg` is. At the archive ROOT beside rg-native.cjs, which it requires, for the same reasons.
members.push({ name: 'rg-entry.cjs', data: await mustRead(path.join(libexecDir, 'rg-entry.cjs'), 'rg-entry.cjs member') });
// path-lookup.cjs, the one PATH search: bun-shim.cjs and rg-entry.cjs require it as their sibling
// (`require(__dirname + '/path-lookup.cjs')`), node-shim's child_process climbs '../../path-lookup.cjs' to it, and the
// bootstrap hands it to target-env.cjs. At the archive ROOT in BOTH roles, for the same reasons as unicode-text.cjs.
members.push({ name: 'path-lookup.cjs', data: await mustRead(path.join(libexecDir, 'path-lookup.cjs'), 'path-lookup.cjs member') });
// version-compare.cjs, the one version order: rg-native.cjs requires it as its sibling (the ugrep floor), and the
// PRELUDE's update check falls back to it beside cli.cjs. At the archive ROOT in BOTH roles, beside rg-native.cjs.
members.push({ name: 'version-compare.cjs', data: await mustRead(path.join(libexecDir, 'version-compare.cjs'), 'version-compare.cjs member') });

// ext-dep closure (DEPS = extras.deps, derived node-side — see above). The
// node side already fails the build if a listed package is missing from
// node_modules, so this guard is the belt to that braces: it catches a package
// whose dir exists but is EMPTY (nothing collected), which the manifest-only
// check up there cannot see.
for (const dep of DEPS) {
  const before = members.length;
  try { await collect(path.join(nmDir, dep), `node_modules/${dep}`, members); }
  catch { /* missing dir caught below */ }
  if (members.length === before) {
    console.error(`quaude-blobulate: dependency '${dep}' not found under ${nmDir} (run clode once, or npm install)`);
    tjs.exit(1);
  }
}

// ---- 2) manifest (single hashing pass: these shas feed BOTH the manifest and
// the index; the index stays authoritative for offsets, the manifest is the
// attestation identity) --------------------------------------------------------
const memberShas = {};
for (const m of members) {
  m.sha256 = await sha256hex(m.data);
  memberShas[m.name] = { len: m.data.length, sha256: m.sha256 };
}
const manifest = {
  clode: extras.clode,
  role,
  entry: entryName,
  bundleVersion: extras.bundleVersion,
  // WHICH PLATFORM'S UPSTREAM BUNDLE IS IN HERE. Bun constant-folds process.platform at carve
  // time, so a graph is per-platform: a darwin target blobulated from a linux carve has upstream's
  // whole macOS credential store dead-coded away, and that is exactly the quaude that shipped
  // on 2026-08-27 unable to read the login Keychain. Until now a BLOBULATED TARGET COULD NOT BE
  // ASKED: the bundle is stored as bytecode, so `strings` on a quaude answers nothing (an hour
  // was spent on precisely that mistake, and it produced a false conclusion), and a
  // cross-built target cannot be run to ask it. Recording it here makes the question
  // answerable about the BINARY — printed verbatim by --clode-attest on a target you can run,
  // and readable straight out of the archive (manifest.json is a plain JSON member) on one you
  // cannot. Absent on the builder role, which carves no upstream bundle.
  providerPlatform: extras.providerPlatform,
  clodeVersion: extras.clodeVersion,
  engine: { ...tjs.engine.versions },
  idna: deriveIdnaLevel(),
  template: extras.template,
  hooks: extras.hooks,
  // The declared bill of materials, name@version, computed node-side
  // (clode-build.cjs's computeDepClosure) and carried verbatim — answers "what
  // is in this quaude?" from manifest.json alone, without cross-referencing
  // package.json + node_modules. Distinct from DEPS (bare names, above,
  // consumed only to collect members) — never itself re-emitted.
  bom: extras.bom,
  // node-side, from build-time.cjs: SOURCE_DATE_EPOCH when set, so a rebuild matches bit for bit.
  builtAt: extras.builtAt,
  members: memberShas,
};
const manifestData = enc.encode(JSON.stringify(manifest, null, 2) + '\n');
members.push({ name: 'manifest.json', data: manifestData, sha256: await sha256hex(manifestData) });

// ---- 3) assemble -------------------------------------------------------------
const exe = await mustRead(signedBase, 'signed template copy');
let off = exe.length;
const chunks = [exe];
const index = { version: 0, members: [] };
for (const m of members) {
  index.members.push({ name: m.name, offset: off, len: m.data.length, sha256: m.sha256 });
  chunks.push(m.data);
  off += m.data.length;
}
const indexBytes = enc.encode(JSON.stringify(index));
const indexOff = off;
chunks.push(indexBytes); off += indexBytes.length;

const footer = new Uint8Array(32);
footer.set(enc.encode('QAUDEv0\0'), 0);
const fdv = new DataView(footer.buffer);
fdv.setBigUint64(8, BigInt(indexOff), true);
fdv.setBigUint64(16, BigInt(indexBytes.length), true);
chunks.push(footer); off += 32;

// Bootstrap bytecode, compiled by THIS runtime (same lockstep rule as cli.qbc).
const bootBc = tjs.engine.serialize(tjs.engine.compile(await mustRead(bootstrapPath, 'bootstrap'), '<quaude-boot>'));
const bcOffset = off;
if (bcOffset > 0xFFFFFFFF) { console.error('quaude-blobulate: bootstrap offset exceeds the tx1k1 u32 trailer limit (4GiB)'); tjs.exit(1); }
chunks.push(bootBc); off += bootBc.length;

const tx = new Uint8Array(12);
tx.set(enc.encode('tx1k1.js'), 0);
new DataView(tx.buffer).setUint32(8, bcOffset, true);
chunks.push(tx); off += 12;

const total = new Uint8Array(off);
{ let o = 0; for (const c of chunks) { total.set(c, o); o += c.length; } }
await fsOp('writeFile', out, () => tjs.writeFile(out, total, { mode: 0o755 }));
console.log(`quaude-blobulate: wrote ${out} (${total.length} bytes, ${members.length} members, index ${indexBytes.length}B, bootstrap ${bootBc.length}B)`);
