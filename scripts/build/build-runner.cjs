'use strict';
// build-runner — runs the build FROM scripts/build/build-graph.cjs, checking every step's
// declared boundary.
//
// WHY THIS EXISTS. The graph is a declaration, and a declaration nothing executes is prose
// with a syntax highlighter: it drifts the moment the build changes, in exactly the silent
// way BACKLOG.md's "name the steps, show how done we are" names it ("a fourth
// hand-maintained list of what the build does"). The only thing that keeps a declaration
// TRUE is a build that fails when it is false. So this
// file is the one place `./build.sh` and CI turn the graph into a sequence of commands, and it
// treats every step's `inputs` and `outputs` as an assertion rather than as documentation.
//
// THE TWO BOUNDARY GATES, and the incidents behind them:
//
//   * A DECLARED INPUT THAT IS MISSING stops the step BEFORE it runs, naming the path. A
//     step launched against an absent input does not fail cleanly -- it fails minutes later
//     inside cmake, or worse, succeeds against a stale tree (build-tjs.cjs's own
//     --build-only carries three separate refusals learned this way: a missing manifest, a
//     changed recorded input, a missing js bundle).
//   * A DECLARED OUTPUT THAT DID NOT APPEAR fails the run, naming the path. This is the
//     silent-producer failure the naude work paid for the hard way: a producer stopped
//     emitting cli.cjs, every step exited 0, and only a two-minute runtime path check
//     noticed. An exit status is a claim about a process; an output check is a claim about
//     the artifact, and only the second one is what the next step actually consumes.
//
// The checks are UNCONDITIONAL, not a --verify mode. A boundary check that has to be asked
// for is a boundary check nobody runs.
//
// COMMONJS, NO ESM SYNTAX, NO TOP-LEVEL await, NO import.meta — same Global Constraint, and
// the same cautionary case (scripts/stage0.mjs), as build-graph.cjs's own header states:
// the developer build resolves a tjs through scripts/build/bootstrap-engine.sh and runs THIS FILE
// under it on machines with no node at all, and `import.meta` outside Module goal is an
// EARLY parse error, so an ESM runner could not load far enough to report its own failure.
// Pinned by actually booting it under the shim (test/build/build-graph.test.cjs), not by linting
// for `import`: a parse-only probe never reaches the lazy requires below.
//
// scripts/build-tjs.cjs MUST NOT require this file, for build-graph.cjs's reason exactly: a
// require would pull it into engine-recipe.cjs's derived FILES, move the recipe hash, and
// rebuild all 42 legs on every edit to a file that compiles nothing.

const fs = require('node:fs');
const path = require('node:path');

const G = require('./build-graph.cjs');

// ---- the durable timing record ----------------------------------------------------------
//
// BACKLOG.md's "name the steps, show how done we are" asks for "every step's elapsed time
// written where a piped/CI build keeps it, so a regression is a diff and not a feeling".
// That record ALREADY EXISTS:
// libexec/build-trace.cjs, one JSON line per build in Chrome-trace step shape, which
// `clode build` has appended to since Task 3 of the build-report work. So this composes it
// instead of emitting a second timing format — two formats would disagree within a release,
// and "how long did the engine take" would once again have two answers. The step shape
// (component/name/total/done/elapsedMs/state) is build-trace's, so a graph run and a
// `clode build` run land in ONE history a single viewer can read.
//
// Lazily required, like build-graph.cjs's ESM sources: merely loading this module must stay
// cheap and node-free.
function traceLogPath(env) {
  return require('../../libexec/clode-paths.cjs').traceLog(env);
}

// WHICH ENGINE PRODUCED THIS NUMBER. build-trace.cjs refuses a run with no interpreter
// recorded, for a good reason (two agents once disagreed about a verdict because neither had
// asked which `node` produced it) — and under libexec/node-shim/loader.cjs `process.version`
// is a Node version this engine is IMITATING, not the engine. A graph run timed under tjs
// and one timed under node are not comparable, so the label says which it was.
function interpreterLabel() {
  const t = globalThis.tjs;
  if (t && typeof t.version === 'string') return `tjs ${t.version}`;
  return `${(process.release && process.release.name) || 'node'} ${process.version}`;
}

// ---- the greppable verdict ----------------------------------------------------------------
//
// House style, the shape `build-tjs: ccache:` / `build-tjs: ar-determinism:` /
// `build-tjs-engine: engine=` already use: one flat key=value line per step, so a piped or
// CI log can be grepped for what ran, where, and how long it took without a parser.
//
//   build-graph: step=<id> phase=<phase> runsOn=<where> ms=<elapsed> count=<total|->
//
// `count` is the step's DERIVED denominator (the second ask of BACKLOG.md's "name the
// steps, show how done we are") — patches applied, bundles emitted — and `-` where a step
// has none.
//
// A BARE TOTAL, NOT A FRACTION, and this is a correction (review round 1). The first cut
// rendered `count=<n>/<n>`, which is a ratio that is ALWAYS 1: this line is printed once,
// after the step has finished, and the graph stops at STEP granularity by design (cmake owns
// the within-step compile graph), so there is no moment at which the runner knows a partial
// numerator. `28/28` is a fake percentage wearing a fraction's clothes — it looks like
// progress and can never report any. That backlog item's own words are that an honest mixed
// display beats a fake percentage, so the denominator ships alone and means exactly what it
// says: how many units this step covered. A real numerator needs progress reported from
// INSIDE a step, which is a different mechanism (the backlog item's first ask) and not
// something a step-granularity runner can fake its way to.
function stepLine(step, ms, count) {
  return `build-graph: step=${step.id} phase=${step.phase} runsOn=${step.runsOn}`
    + ` ms=${ms} count=${count === undefined ? '-' : count}`;
}

// ---- the boundary checks, as one refusal each ---------------------------------------------

// A DERIVATION THAT CANNOT ANSWER, named at the step it belongs to. The graph's answers are
// compositions of other single sources of truth, and a source of truth that refuses is the
// failure mode this wrapping exists for: what escapes otherwise is whatever that file threw,
// with no hint which step asked or why. That is a true statement about some other file and a
// useless one about a build. Wrapped, never swallowed: the cause is quoted verbatim, and the
// step and the derivation are named.
//
// THE CASE THIS WAS WRITTEN FOR, now closed. scripts/engine-recipe.cjs was ESM using
// `import.meta` until 2026-09-21, so under tjs `engine.source`'s inputs and count and
// `engine.compile`'s inputs were UNANSWERABLE and a node-free `./build.sh` stopped at the first
// engine step. It is CommonJS now and the whole graph plans under the shim
// (test/build/build-graph.test.cjs compares the tjs plan to the node plan, count for count). The
// wrapping stays: it is about ANY derivation refusing, not about that one file, and the
// import.meta hint below is what makes a relapse -- here or in anything the graph reaches --
// name itself instead of arriving as a bare parser complaint.
function derive(step, what, fn) {
  try {
    return fn();
  } catch (e) {
    const err = new Error(`build-runner: ${step.id} could not resolve its declared ${what}: `
      + `${(e && e.message) || e}. The graph DERIVES that answer from another source of truth `
      + '(see scripts/build/build-graph.cjs) rather than listing it, so this is that source refusing '
      + 'or unreachable — not a missing file. If the message names `import.meta`, the engine '
      + 'running this build cannot host scripts/engine-recipe.cjs (ESM) through the CJS '
      + 'node-shim loader: run the graph under node, or name a step outside the engine phase.');
    err.cause = e;
    throw err;
  }
}

// SAME REFUSAL UNDER BOTH MODES, and the same message SHAPE — the greppable
// `build-runner: <id> declared input is missing: <path>` prefix does not move, because
// `--needs assume` is exactly the mode in which this check is load-bearing rather than
// belt-and-braces. Only the closing advice differs, and it has to: under 'assume' the
// machine reading this cannot "run the step that produces it" (that is the whole reason it
// was told to assume), so sending it there would be a true sentence and useless counsel.
function checkInputs(step, paths, existsFn, needs) {
  const missing = paths.filter((p) => !existsFn(p));
  if (!missing.length) return;
  throw new Error(`build-runner: ${step.id} declared input is missing: ${missing[0]}`
    + (missing.length > 1 ? ` (and ${missing.length - 1} more)` : '')
    + ' — the step was NOT run. A step launched against an absent input either dies minutes '
    + 'later inside the tool it shells out to, or succeeds against a stale tree; either way '
    + 'the failure is reported somewhere other than where it happened. '
    + (needs === 'assume'
      ? 'This run was told `--needs assume`: another machine was supposed to have run '
        + `\`${step.needs.join(', ') || '(nothing)'}\` and delivered that path here. It did `
        + 'not arrive, so fix the sync (or drop --needs assume and let this machine build '
        + 'it), rather than assuming harder.'
      : `Run the step that produces it (see \`needs\` for ${step.id} in `
        + 'scripts/build/build-graph.cjs), or fix the declaration if that path is no longer an '
        + 'input.'));
}

function checkOutputs(step, paths, existsFn) {
  const absent = paths.filter((p) => !existsFn(p));
  if (!absent.length) return;
  throw new Error(`build-runner: ${step.id} declared output did not appear: ${absent[0]}`
    + (absent.length > 1 ? ` (and ${absent.length - 1} more)` : '')
    + ' — the step exited without error and did not produce what it promises. An exit status '
    + 'is a claim about a process; this is a claim about the artifact the NEXT step consumes, '
    + 'and only the second one caught a producer that had quietly stopped emitting a file. '
    + 'Fix the step, or fix its `outputs` in scripts/build/build-graph.cjs if it no longer writes that.');
}

// Content receipts for a complete local build. Persist hashes, epoch and scratch basename.
// Never accept a partial/failed build, never infer currency from mtimes, and never
// rely on the receipt for the existence checks at each step boundary.
function snapshot(paths, env = process.env) {
  const { createHash } = require('node:crypto');
  const { findTool } = require('../../libexec/clode-hosttools.cjs');
  const { execFileSync } = require('node:child_process');
  const os = require('node:os');
  const hash = (value) => createHash('sha256').update(value).digest('hex');
  const key = (...values) => hash(JSON.stringify(values));
  const seen = new Map();
  function fingerprint(file, root = file) {
    if (seen.has(file)) return seen.get(file);
    const stat = fs.lstatSync(file);
    let content;
    if (stat.isFile()) content = hash(fs.readFileSync(file));
    else if (stat.isDirectory()) {
      content = fs.readdirSync(file).sort().filter((name) => name !== '.git')
        .map((name) => fingerprint(path.join(file, name), root));
    } else if (stat.isSymbolicLink() && file !== root) {
      // Vendor examples contain links back to their parent directory. Include
      // the link text and require its target to be covered by this same walk.
      const rel = path.relative(fs.realpathSync(root), fs.realpathSync(file));
      if (path.isAbsolute(rel) || rel.split(path.sep).some((p) => p === '..' || p === '.git')) {
        throw new Error('external link at ' + file);
      }
      content = fs.readlinkSync(file);
    } else throw new Error('unsupported file at ' + file);
    const digest = key(file, stat.mode, content);
    seen.set(file, digest);
    return digest;
  }
  const files = (list) => list.map((file) => fingerprint(file));
  function outputs(list) {
    try { return key(files(list)); }
    catch (err) { if (err.code === 'ENOENT') return null; throw err; }
  }
  function tool(name) {
    const file = findTool(name, { env });
    return file ? [file, fingerprint(fs.realpathSync(file))] : null;
  }
  const settings = Object.entries(env)
    .filter(([k]) => /^(CLODE_|CMAKE_|CCACHE_|ASDF_|NODE_|ESBUILD_|npm_config_|MACOSX_|LC_)/i.test(k)
      || /^(PATH|HOME|TMPDIR|SOURCE_DATE_EPOCH|CC|CXX|AS|AR|LD|RANLIB|.*FLAGS|.*_PATH|CPATH|SDKROOT|DEVELOPER_DIR|ARCHS|LANG)$/.test(k))
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const common = key(paths.repo, paths.target, process.platform, process.arch, os.release(),
    process.version, fingerprint(process.execPath), files(paths.common), files(paths.recipe),
    settings, ['node', 'npm', 'git'].map(tool));
  const compiler = tool(env.CC || 'cc');
  if (!compiler || (env.CXX && !tool(env.CXX))) throw new Error('unresolved compiler');
  const version = execFileSync(compiler[0], ['--version'],
    { encoding: 'utf8', env, stdio: 'pipe' });
  const tools = ['cmake', 'ccache', 'make', 'gmake', 'ninja', 'ar', 'ranlib', 'ld',
    'as', 'strip', 'codesign', 'xcrun', env.CXX || 'c++'].map(tool);
  if (process.platform === 'darwin' && compiler[0] === '/usr/bin/cc') {
    // /usr/bin/cc is a dispatcher. Follow the active developer directory too.
    const actual = execFileSync('/usr/bin/xcrun', ['--find', 'cc'], { env, encoding: 'utf8' }).trim();
    tools.push(fingerprint(fs.realpathSync(actual)));
  }
  const overrides = [env.CLODE_ESBUILD, env.ESBUILD_BINARY_PATH, env.CLODE_BOOTSTRAP_MANIFEST,
    env.CLODE_TJS].filter((p) => p && path.resolve(p) !== paths.compiled[0])
    .map((p) => fingerprint(fs.realpathSync(p)));
  const engineKey = key(common, paths.checkout, paths.compiled, files(paths.engine),
    compiler, version, tools, overrides);
  const bundleKey = key(common, files(paths.bundle),
    env.ESBUILD_BINARY_PATH && fingerprint(fs.realpathSync(env.ESBUILD_BINARY_PATH)));
  const assemblyKey = key(files(paths.sources));
  const { cmakeRoot } = paths;
  // Validate the two pinned checkouts too, without hashing Git object databases.
  const git = path.join(paths.checkout, '.git');
  const revisions = [git, path.join(git, 'clode-vendor', 'c-ares', '.git')]
    .flatMap((dir) => ['HEAD', 'refs', 'packed-refs'].map((name) => path.join(dir, name)))
    .filter((file) => fs.existsSync(file));
  const configured = [];
  if (cmakeRoot) {
    for (const dir of fs.readdirSync(cmakeRoot).sort()) {
      for (const name of ['build', 'build-host-tjsc', 'build-depscan']) {
        const root = path.join(cmakeRoot, dir, name);
        const cache = path.join(root, 'CMakeCache.txt');
        if (!fs.existsSync(cache)) continue;
        configured.push(cache);
        const text = fs.readFileSync(cache, 'utf8');
        for (const line of text.split(/\r?\n/)) {
          const m = /^CMAKE_(?:COMMAND|C_COMPILER|CXX_COMPILER|C_COMPILER_LAUNCHER|AR|LINKER|MAKE_PROGRAM|RANLIB):[^=]+=(.+)$/.exec(line);
          if (m && path.isAbsolute(m[1])) configured.push(fs.realpathSync(m[1]));
        }
        const simde = path.join(root, '_deps', 'clode-simde');
        if (fs.existsSync(simde)) configured.push(simde);
      }
    }
  }
  // Resolve THIS under the actual bundle Node. The tjs shim reports an emulated
  // Node version, which can name a different toolchain directory.
  const toolchain = paths.toolchain || require('../platform-tag.cjs').toolchainDir(paths.repo);
  return {
    engineKey, bundleKey, assemblyKey,
    engine: cmakeRoot && outputs([paths.checkout, ...revisions, ...paths.compiled, ...configured]),
    bundle: outputs([toolchain, ...paths.bundles]),
    assembly: outputs([...paths.assembly, paths.modules,
      ...(fs.existsSync(paths.signature) ? [paths.signature] : [])]),
    builder: outputs(paths.builder),
  };
}

// One receipt per checkout. Only the digest of its path goes into the cache.
function receiptPath(repo, env) {
  const id = require('node:crypto').createHash('sha256').update(path.resolve(repo)).digest('hex');
  return require('../build-scratch.cjs').buildPath('graph-' + id, 'receipt.json', { env });
}

function reuseFor(o, ctx, plan, log) {
  const env = ctx.env;
  // Never impose Node on an engine-only machine. Foreign toolchains, injected
  // graphs and explicit handoffs retain their existing execution semantics.
  if ((!o.reuse && ctx.execFileSync) || o.dryRun || o.graph || o.existsFn || o.only || o.runsOn
      || process.platform === 'win32'
      || env.CLODE_TJS_CROSS_FILE || env.CLODE_TJS_TARGET || env.CLODE_TJS_MACOS_SDK
      || env.CLODE_COSMOCC || env.CMAKE_TOOLCHAIN_FILE
      || env.CLODE_TJS_WIN_MINGW || env.CLODE_TJS_WIN_MSVC || plan.length !== 5) return null;

  // A persistent CMake option can survive even a successful reconfigure.
  // Consult the previous directory only during validation. On every miss
  // all three engine steps share a NEW directory, including on probe errors.
  const buildRoot = require('../build-scratch.cjs').cmakeBuildRoot(env);
  function freshRoot() {
    fs.mkdirSync(buildRoot, { recursive: true, mode: 0o700 });
    return fs.mkdtempSync(path.join(buildRoot, 'graph-'));
  }
  const uncached = () => ({ cmakeRoot: freshRoot(), hit: () => false });
  // Flags may name headers, linker scripts, plugins or response files, even
  // without an absolute path. Only cache plain defines and optimization levels.
  const externalFlags = Object.entries(env).some(([name, value]) =>
    /^(?:C|CPP|CXX|LD|AS|ASM|AR|OBJC|OBJCXX|RC|MAKE|CMAKE_.*)FLAGS(?:_|$)/i.test(name)
      && value.trim().split(/\s+/).some((flag) =>
        flag && !/^-(D[A-Za-z_]\w*(?:=\d+)?|O[0123sgz])$/.test(flag)));
  if (externalFlags || env.SDKROOT || env.CLODE_MAIN_BUNDLE
      || env.CLODE_LIBEXEC || env.NODE_OPTIONS || env.NODE_PATH || env.CPATH
      || env.C_INCLUDE_PATH || env.CPLUS_INCLUDE_PATH || env.LIBRARY_PATH) return uncached();
  const stamp = receiptPath(ctx.repo, env);
  function capture(cmakeRoot) {
    const paths = G.reusePaths(ctx);
    paths.cmakeRoot = cmakeRoot;
    if (!globalThis.tjs) {
      paths.toolchain = ctx.toolchain;
      return snapshot(paths, env);
    }
    // Hash the large checkout in one call using the Node already required
    // for the bundle. No application environment or paths in shell code.
    const script = 'const runner = require("./scripts/build/build-runner.cjs");'
      + 'process.stdout.write(JSON.stringify(runner.snapshot(JSON.parse(process.argv[1]))))';
    return JSON.parse(require('node:child_process').execFileSync('node',
      ['-e', script, JSON.stringify(paths)], { cwd: ctx.repo, env, encoding: 'utf8' }));
  }
  let saved, previous, before;
  try { saved = JSON.parse(fs.readFileSync(stamp, 'utf8')); } catch { /* cold or torn */ }
  try {
    if (saved && typeof saved.cmakeName === 'string' && /^graph-[a-zA-Z0-9]{6}$/.test(saved.cmakeName)) {
      const dir = path.join(buildRoot, saved.cmakeName);
      if (fs.existsSync(dir) && fs.lstatSync(dir).isDirectory()) {
        // A removed tool in the old CMake cache must not prevent recording
        // a new successful configuration for the next run.
        try { before = capture(dir); previous = dir; }
        catch { /* retry without inspecting the old build tree */ }
      }
    }
    if (!before) before = capture();
  } catch (err) {
    log('build-graph: reuse unavailable: ' + err.message.slice(0, 240));
    return uncached();
  }
  const same = (...keys) => keys.every((k) => saved && before[k] && before[k] === saved[k]);
  const engine = !!previous && same('engineKey', 'engine');
  const cmakeRoot = engine ? previous : freshRoot();
  const bundle = same('bundleKey', 'bundle');
  function hit(step, current) {
    if (step.id === G.ROOT_ID) return engine && bundle && same('assemblyKey', 'assembly', 'builder')
      && !!current.env.SOURCE_DATE_EPOCH && current.env.SOURCE_DATE_EPOCH === saved.epoch;
    return step.phase === 'engine' ? engine : bundle;
  }
  function publish(epoch) {
    const after = capture(cmakeRoot);
    if (before.engineKey !== after.engineKey || before.bundleKey !== after.bundleKey
        || before.assemblyKey !== after.assemblyKey
        || (engine && before.engine !== after.engine) || (bundle && before.bundle !== after.bundle)) {
      log('build-graph: inputs changed during build, not recording reuse');
      return;
    }
    after.cmakeName = path.basename(cmakeRoot);
    fs.mkdirSync(path.dirname(stamp), { recursive: true, mode: 0o700 });
    const tmp = fs.mkdtempSync(path.join(path.dirname(stamp), '.graph-'));
    try {
      const file = path.join(tmp, 'receipt');
      fs.writeFileSync(file, JSON.stringify({ ...after, epoch }), { mode: 0o600 });
      fs.renameSync(file, stamp);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }
  return { hit, publish, cmakeRoot };
}

// ---- the run --------------------------------------------------------------------------------

// runGraph({ target, runsOn, only, dryRun, execFileSyncFn, nowFn, graph, existsFn, logFn,
//            traceLog, env, repo })
//   -> { ran: string[], timings: [{ id, phase, runsOn, ms, count }] }
//
// `only` is a step id. `needs` says WHO satisfies that step's `needs`:
//
//   'build'  (the default) this run does — asking for the engine builds what the engine
//            needs. A developer on one machine means this.
//   'assume' something else already did, and the step's declared INPUTS are the assertion
//            that it really happened. CI needs this and a developer almost never does: an
//            alpine container, a cross-toolchain image and a VM guest are HANDED the
//            earlier phases' outputs by a sync and cannot run a source phase at all, so
//            `--only engine.compile` under 'build' drags engine.bytecode and engine.source
//            onto a machine that has no business running them.
//
// NOT A SECOND SELECTION VERB. `--only` still means the same thing under both; what moves
// is who is responsible for the subgraph, which is the property that actually differs.
//
// AND IT IS NOT A FOURTH DOOR INTO THE BLIND PASS the three refusals below exist against.
// The reason 'assume' is safe is precisely that checkInputs is UNCHANGED: a step whose
// declared input did not arrive is refused before it runs, naming the path. A mode that ran
// a step with missing inputs and exited 0 would be strictly worse than the blocker it
// removes — it would be the stale-tree failure the input gate was built for, granted its
// own flag.
//
// `graph` lets a caller drive a synthetic step list, which is the whole reason the two
// refusals above can be shown to fire: a control built out of the REAL graph could only be
// made bad by corrupting the real graph (the same argument test/guard.cjs makes for its
// control()). Selection goes through build-graph.cjs's own `select`, so the controls
// exercise the same selector a real build does.
function runGraph(opts) {
  const o = opts || {};
  const existsFn = o.existsFn || ((p) => fs.existsSync(p));
  const nowFn = o.nowFn || Date.now;
  const logFn = o.logFn || ((line) => console.log(line));
  const declared = o.graph || G.steps({ target: o.target, tier: o.tier });

  // FIRST, before anything is resolved or run: an `only` the graph does not declare is a
  // typo, and a typo must stop the build. The alternative — selecting nothing and reporting
  // a successful run of zero steps — is the blind-pass shape this repo has found ~18 times:
  // green, fast, and about nothing.
  if (o.only && !declared.some((s) => s.id === o.only)) {
    throw new Error(`build-runner: '${o.only}' is not a declared step. `
      + `The graph declares: ${declared.map((s) => s.id).join(', ')}. `
      + 'Running zero steps and reporting success would be worse than this refusal.');
  }

  // THE SECOND DOOR INTO THE SAME BLIND PASS (review round 1, Important). `--only` was
  // validated and `--runs-on` was not, so `runGraph({ runsOn: 'nonsense-machine' })` selected
  // nothing and exited 0 — precisely the "select nothing, report success" failure the refusal
  // above exists to prevent, reached through the other argument. RUNS_ON is a closed set the
  // graph already declares (and USAGE already prints), so a name outside it is a typo, not a
  // machine nobody has legs on.
  if (o.runsOn && !G.RUNS_ON.includes(o.runsOn)) {
    throw new Error(`build-runner: '${o.runsOn}' is not a declared machine. A step runs on one `
      + `of: ${G.RUNS_ON.join(', ')}. Selecting nothing and reporting a successful build of `
      + 'zero steps is how a typo becomes a green run about nothing.');
  }

  // THE THIRD NAME-CHECK, for the same reason as the two above. `--needs` is a closed set
  // the graph declares, and an unrecognised value must not fall through to the default:
  // `--needs asume` silently running the transitive subgraph is how a cross container
  // acquires a source phase again, with a green log and a typo nobody sees.
  const needs = o.needs === undefined ? 'build' : o.needs;
  if (!G.NEEDS.includes(needs)) {
    throw new Error(`build-runner: '${needs}' is not a way for a step's needs to be `
      + `satisfied. They are: ${G.NEEDS.join(', ')} — 'build' (this run builds them) or `
      + "'assume' (another machine already did, and the step's declared inputs are the "
      + 'assertion that it really happened). Defaulting an unrecognised value to `build` '
      + 'would put a source phase back on a machine that cannot run one.');
  }

  // 'assume' WITHOUT A NAMED STEP IS A USAGE ERROR, not a whole-graph run. There is no step
  // whose needs could have been satisfied elsewhere, so the word describes nothing — and
  // the reading it would otherwise fall into (run the whole graph, assume everything) is
  // the "select nothing meaningful, report success" shape again, in a new costume.
  if (needs === 'assume' && !o.only) {
    throw new Error('build-runner: --needs assume needs --only <step-id>. It means "run THAT '
      + 'step alone, because another machine already ran what it needs and synced the '
      + 'outputs here" — with no step named there is nothing for the word to be about, and '
      + 'running the whole graph while assuming its needs is not a thing a build can do.');
  }

  const plan = G.select(G.topoOrder(declared), { id: o.only, runsOn: o.runsOn, needs });

  // AND THE COMBINATION, which neither name-check can see. `--only engine.compile --runs-on
  // guest` names a real step and a real machine and still selects nothing, because that
  // step's subgraph runs nowhere near a guest on this target. Task 1's own orderedSteps test
  // already guards this shape (`order.length > 0`: "a filter that matches no step is a blind
  // pass, not an ordering proof"); the same rule belongs where a build acts on it.
  if (!plan.length) {
    throw new Error('build-runner: that selection matched no step'
      + (o.only ? ` (only=${o.only})` : '') + (o.runsOn ? ` (runsOn=${o.runsOn})` : '')
      + (needs === 'assume' ? ' (needs=assume)' : '')
      + `. The graph declares ${declared.length} step(s): ${declared.map((s) => s.id).join(', ')}`
      + ' — with the machines each one resolves to for this target. An empty plan that exits 0 '
      + 'is indistinguishable from a build that worked, which is the whole failure this runner '
      + 'is a reaction to.');
  }

  // DEFINED KEYS ONLY. defaultContext falls back per field on falsiness, so writing
  // `target: undefined` over a `context: { target }` a caller supplied would silently
  // re-resolve to THIS HOST — the resolving-for-the-wrong-machine shape `runsOn` exists to
  // express, reintroduced by a merge. `execFileSync` rides the same context every step's
  // run() already receives, so the DECLARED steps honour the injection too
  // (build-graph.cjs's sh()), not only synthetic fixtures.
  const over = Object.assign({}, o.context);
  for (const [k, v] of [['target', o.target], ['repo', o.repo], ['env', o.env], ['out', o.out],
    ['execFileSync', o.execFileSyncFn]]) {
    if (v !== undefined) over[k] = v;
  }
  // Only the selected plan knows whether assembly consumes a fresh native build.
  over.buildsEngine = plan.some((step) => step.id === 'engine.compile');
  const ctx = G.defaultContext(over);

  let epoch;
  const reuse = reuseFor(o, ctx, plan, logFn);
  const ran = [];
  const timings = [];
  const traceSteps = [];
  try {
    for (const step of plan) {
      const count = step.count ? derive(step, 'count', () => step.count()) : undefined;
      if (o.dryRun) {
        // A dry run must not execute and must not JUDGE: the outputs of a build that has not
        // run are absent by construction, so checking them would make `--plan` red on every
        // clean checkout — a gate that fires on the correct state is worse than none.
        ran.push(step.id);
        timings.push({ id: step.id, phase: step.phase, runsOn: step.runsOn, ms: null, count });
        logFn(stepLine(step, '-', count) + (step.id === G.ROOT_ID && o.out ? ' out=' + ctx.out : ''));
        continue;
      }
      checkInputs(step, derive(step, 'inputs', () => step.inputs(ctx)), existsFn, needs);

      // THE VERDICT COMES BEFORE THE RECORD (review round 1, Important). The first cut
      // pushed `state: 'finished'`, the green log line and the timing from inside a
      // `finally` that ran BEFORE checkOutputs — so a step that exited 0 and wrote nothing
      // printed a normal green line and landed in build-trace.jsonl as `finished`, and only
      // then was refused. That is the silent-producer shape this gate cites as its whole
      // reason for existing, reintroduced one layer over: the gate refuses correctly and the
      // durable record says it succeeded. A history that disagrees with the build's own
      // verdict is worse than no history, because the next person diffs it and believes it.
      // So nothing is recorded until the step has BOTH run and produced what it declared.
      const started = nowFn();
      let ms = 0;
      let reused = false;
      try {
        let current = ctx;
        if (step.id === G.ROOT_ID) {
          const { builderEnvironment } = require('../../libexec/build-time.cjs');
          // Preserve lazy context fields and keep the source epoch local to bootstrap.
          const assembly = Object.create(ctx);
          assembly.env = builderEnvironment(ctx.repo, ctx.env, o.reproducible);
          epoch = assembly.env.SOURCE_DATE_EPOCH;
          current = assembly;
        }
        reused = !!reuse && reuse.hit(step, current);
        if (!reused && !o.graph && step.phase === 'engine' && (reuse || !ctx.env.CLODE_TJS_BUILD)) {
          current = Object.create(ctx);
          current.env = { ...ctx.env, CLODE_TJS_BUILD: reuse ? reuse.cmakeRoot
            : require('../build-scratch.cjs').cmakeBuildRoot(ctx.env) };
        }
        if (!reused) step.run(current);
        ms = nowFn() - started;
        checkOutputs(step, derive(step, 'outputs', () => step.outputs(ctx)), existsFn);
      } catch (e) {
        traceSteps.push({
          component: step.phase,
          name: step.id,
          total: count === undefined ? null : count,
          done: 0,
          // `run` may have thrown before ms was taken; the output check may have thrown
          // after. Either way the elapsed recorded is real time this step consumed.
          elapsedMs: ms || (nowFn() - started),
          state: 'failed',
        });
        throw e;
      }
      traceSteps.push({
        component: step.phase,
        name: step.id,
        total: count === undefined ? null : count,
        // A step that FINISHED covered every unit it declared, so done === total is a fact
        // about a completed step rather than a progress claim — build-trace's shape wants
        // both fields, and a viewer reading this line is reading history, not a spinner.
        done: count === undefined ? 0 : count,
        elapsedMs: ms,
        state: reused ? 'reused' : 'finished',
      });
      if (!reused) ran.push(step.id);
      timings.push({ id: step.id, phase: step.phase, runsOn: step.runsOn, ms, count });
      logFn(stepLine(step, ms, count) + (reused ? ' reused=true' : ''));
    }
    if (reuse && reuse.publish && ran.length) {
      try { reuse.publish(epoch); }
      catch (err) { logFn('build-graph: reuse unavailable: ' + err.message.slice(0, 240)); }
    }
  } finally {
    // WIN OR LOSE, for the same reason libexec/clode-build.cjs records one: a failed build's
    // partial step timings are real data, and "it got slower, then it broke" is only a diff
    // if the broken run left a line too. Best-effort — a trace-log write failure must never
    // turn a build's own outcome into a lie.
    if (!o.dryRun) {
      try {
        require('../../libexec/build-trace.cjs').appendRun(o.traceLog || traceLogPath(ctx.env), {
          steps: traceSteps,
          meta: {
            target: ctx.target,
            host: `${process.platform}-${process.arch}`,
            interpreter: interpreterLabel(),
            graph: G.ROOT_ID,
          },
        });
      } catch (e) {
        logFn(`build-graph: could not append to the trace log: ${(e && e.message) || e}`);
      }
    }
  }

  return { ran, timings };
}

// ---- the command line ------------------------------------------------------------------------

const USAGE = [
  'usage: build-runner.cjs [--plan] [--only <step-id>] [--needs build|assume]',
  '                        [--target <name>] [--runs-on <where>] [--reproducible] [--out PATH]',
  '',
  '  Runs the build declared by scripts/build/build-graph.cjs, checking each step\'s declared',
  '  inputs before it runs and its declared outputs after.',
  '',
  '  build.sh resolves and probes the host engine first, even for --help or --plan.',
  '  On a cache miss it may fetch the pinned release slice. Set CLODE_TJS to use a local engine.',
  '  --plan            print the selected steps without running them',
  '  --out PATH        builder destination, relative to the repo or absolute (.exe for Windows)',
  '  --reproducible    require SOURCE_DATE_EPOCH or the source commit time for the builder',
  '                    (without either, ordinary Git-free builds use the current time)',
  '  --only <step-id>  the step to run',
  `  --needs <who>     who satisfies that step's \`needs\`: ${G.NEEDS.join('|')}`,
  '                      build   (default) this run builds them first',
  '                      assume  another machine already did and synced the outputs',
  '                              here; run the named step ALONE. Its declared inputs',
  '                              are still checked, and a missing one still refuses.',
  '                              Requires --only.',
  '  --target <name>   a leg token or canonical target name (requires Node for the fleet manifest)\n                    Default is this host',
  `  --runs-on <where> only the steps that run on ${G.RUNS_ON.join('|')}`,
  '  --help            this text',
].join('\n');

// THE FOURTH DOOR INTO THE BLIND PASS, and the only one the three name-checks in runGraph
// cannot see (review, F2). Every `--flag <value>` here used to take argv[i + 1] unexamined,
// so a trailing `--needs` set `o.needs = undefined` — and undefined is exactly the value
// runGraph reads as "not supplied" and maps to the DEFAULT. `--needs asume` is refused;
// `--needs` with the word dropped ran the whole transitive subgraph and exited 0, which is
// verbatim what that refusal's own comment forbids ("Defaulting an unrecognised value to
// `build` would put a source phase back on a machine that cannot run one"). In a YAML `run:`
// block a dropped argument is at least as likely as a misspelling, and it was the one typo
// the name-check is structurally blind to: a name-check cannot check a name that is not there.
// `--only`, `--target` and `--runs-on` had the identical hole — a bare `--only` ran the whole
// graph and exited 0, the same shape from the other side.
//
// A VALUE THAT IS ITSELF A FLAG IS THE SAME MISTAKE, one word earlier: `--only --needs assume`
// is a dropped step id, not a step named `--needs`. Both readings are refused here rather than
// downstream, because downstream only knows that some step id is undeclared — it cannot say
// that an argument went missing, which is the thing the author needs to be told.
function flagValue(argv, i, flag) {
  const v = argv[i];
  if (!v || /^-/.test(v)) {
    throw new Error(`build-runner: '${flag}' needs a value and `
      + (v === undefined ? 'the command line ended' : `the next argument is '${v}', another flag`)
      + `. A missing value is NOT the same as an omitted flag: '${flag}' with nothing after it `
      + 'would otherwise read as "not supplied" and fall through to the default, which for '
      + '`--needs` means building a source phase on a machine that was told to assume one, and '
      + `for \`--only\` means running the WHOLE graph. Refusing here instead.\n${USAGE}`);
  }
  return v;
}

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--plan' || a === '--dry-run') o.dryRun = true;
    else if (a === '--reproducible') o.reproducible = true;
    else if (a === '--out') { i += 1; o.out = flagValue(argv, i, a); }
    else if (a === '--only') { i += 1; o.only = flagValue(argv, i, a); }
    else if (a === '--needs') { i += 1; o.needs = flagValue(argv, i, a); }
    else if (a === '--target') { i += 1; o.target = flagValue(argv, i, a); }
    else if (a === '--runs-on') { i += 1; o.runsOn = flagValue(argv, i, a); }
    else throw new Error(`build-runner: unknown argument '${a}'\n${USAGE}`);
  }
  return o;
}

function main(argv) {
  const o = parseArgs(argv);
  if (o.help) { console.log(USAGE); return 0; }
  runGraph(o);
  return 0;
}

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    console.error((e && e.message) || String(e));
    if (e && (e.status !== undefined || e.signal !== undefined || e.code !== undefined || e.error !== undefined)) {
      console.error(`DIAG build-runner err: status=${JSON.stringify(e.status)} signal=${JSON.stringify(e.signal)} code=${JSON.stringify(e.code)} errno=${JSON.stringify(e.errno)} pid=${JSON.stringify(e.pid)} timedOut=${JSON.stringify(e.timedOut)} err=${e.error && e.error.message}`);
    }
    process.exitCode = 1;
  }
}

module.exports = { receiptPath, snapshot, runGraph, parseArgs, main, stepLine, checkInputs, checkOutputs, derive, USAGE };
