'use strict';
// clode-build — the `clode build` subcommand (clode's own namespace, NOT a
// passthrough): blobulate a standalone quaude binary on THIS machine. quaude is the
// product users make/use/update; it is derived work and is NEVER distributed —
// blobulating always happens locally (canon; CI may blobulate in ephemeral runners for
// tests only).
//
// Pipeline (Q1a design memo, cited below by section number — the file itself is not
// in spike/quickjs/results/ under any name; the pointer predates this task and is
// left removed rather than guessed at):
//   1. resolve + extract + hook the upstream bundle (existing cache machinery);
//   2. ensure the ext-dep closure (existing deps machinery);
//   3. copy the pinned tjs template and ad-hoc re-sign the COPY while it is
//      still a valid Mach-O (sign-THEN-append: appending tail data breaks
//      strict codesign validation, and --remove-signature dies outright, so
//      signing after assembly is impossible — but the kernel only validates
//      mapped code pages, so the blobulated binary executes fine on the template's
//      signature; memo §6.1);
//   4. spawn the blobulate worker (libexec/quaude-blobulate.js) UNDER THE TEMPLATE
//      ITSELF — bytecode writer == runtime, BC_VERSION lockstep automatic —
//      which compiles cli.cjs to bytecode, assembles the member archive +
//      manifest + bootstrap, and appends;
//   5. smoke the result LOUDLY: `quaude -p 'say PONG'` against an in-process
//      canned Messages mock (no network, no key), then `quaude
//      --clode-attest` — any failure exits nonzero and says why.
//
// Usage: clode build [--out PATH]        (default ./quaude-<bundle-id>)
//        clode bootstrap [--out PATH] (default ./clode-native)
// Env:   CLODE_TJS         — the tjs template binary (default embedded template or platform-specific build scratch)
//        CLODE_MAIN_BUNDLE — the esbuilt clode-main bundle for bootstrap (default:
//                            build/bundle/clode-main.bundle.cjs)
//
// bootstrap blobulates the BUILDER itself: the same trailer format with role "builder"
// — the esbuilt clode-main bundle as a SOURCE entry (65KB; bytecode would force
// strict mode on the esbuild output for no parse win — measured 0.24s boot),
// plus everything `clode build` needs as blobulate INPUTS on a machine with no
// checkout and no node: the node-shim tree, the libexec support files
// (extractor, bun-shim, worker, bootstrap), and the ext-dep closure (quaude
// member inputs — clode-main itself imports node builtins only). When `build`
// later RUNS under that blobulated builder, the payload is materialized back to
// disk first (subprocesses — the template-tjs worker — need real files).

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const os = require('node:os');
const { spawn, spawnSync } = require('node:child_process');

const resolve = require('./clode-resolve.cjs');
const extract = require('./clode-extract.cjs');
const deps = require('./clode-deps.cjs');
const { clodeCacheDir, depsStore, traceLog } = require('./clode-paths.cjs');
const { ensurePinnedNode } = require('./clode-node.cjs');
const { ATTEST_VERIFIED } = require('./clode-attest.cjs');
const { stageExecutable } = require('../scripts/build-scratch.cjs');
const { seaBin, tjsBin } = require('../scripts/platform-tag.cjs');
// The step-reporting protocol (phase-2 design): the builder gets its OWN
// Reporter, feeding the SAME Composer the worker's lines land in over the
// spawn seam below — in-process and spawned components speak one wire
// format, which is the entire point (see build-compose.cjs's header).
const { Composer, failOnMismatch } = require('./build-compose.cjs');
const { Reporter } = require('./build-report.cjs');
const { appendRun } = require('./build-trace.cjs');
// The one step in the middle of this pipeline that this file does NOT own: attaching
// a payload to an engine image, in either of its two mechanisms (a canonical-LE
// trailer appended by the tjs worker, or postject injecting a SEA blob). Everything
// else here — resolve, extract, closure, gates, signing, smoke, attest — is the
// orchestration around it. See clode-blobulate.cjs's header.
const { blobulate, materializeBlobPayload, stagePostject } = require('./clode-blobulate.cjs');
// The SURFACE, only for HOW EACH VERB IS TYPED (see parseBuildArgs). This module owns
// build's/bootstrap's argv contract and prints its own usage line, so it must spell the
// command the same way --help does; reading the table is how those two cannot drift.
// cli-surface.cjs has zero imports of its own, so this costs nothing and cannot cycle.
const { SURFACE, CHECKOUT_ONLY_VERBS } = require('./cli-surface.cjs');

// A FILE's sha256 through clode-net.cjs sha256Of, which streams it into the engine's native hash. The shim's old
// pure-JS hash took 3.6s for the 5.4MB engine template under tjs and froze the "Signing" phase for 6.3s in every
// native build (found by the per-phase stall gate, test/e2e/clode-native.test.cjs acceptance 2, 2026-11-26).
function sha256File(p) {
  return require('./clode-net.cjs').sha256Of(p);
}

// Read package.json's declared `dependencies` — the SOURCE OF TRUTH for the
// ext-dep closure (duplication audit §1). Throws (not a silent []) when the
// manifest is missing/unparseable: the whole closure hinges on this, so a bad
// read must fail the build loudly rather than silently embed nothing.
function readDirectDeps(pkgJsonPath) {
  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
  } catch (e) {
    throw new Error(`cannot read '${pkgJsonPath}' to compute the ext-dep closure (${(e && e.message) || e})`);
  }
  return Object.keys(pkg.dependencies || {});
}

// Walk the runtime ext-dep closure from package.json's direct `dependencies`,
// resolving each package's OWN dependencies from ITS manifest under nmDir (a
// flat node_modules — every package here is a direct child, matching how
// ensureDeps/npm install lays this closure out today: no version conflicts).
// This is the ONE place that decides which packages quaude embeds — it must
// never be hand-listed a second time (that drifted silently: duplication
// audit §1, the failure this replaces). Fails loud (throws), not a silent
// skip, when a declared dependency is missing under nmDir — the whole point
// of computing this at BUILD time is to catch that before it becomes a
// runtime "Cannot find module" deep in a session.
//
// opts.versions: an optional Map the walk fills as a side effect, name ->
// the version each package's OWN package.json declares (i.e. what is
// actually on disk, about to be embedded). Callers use this to render the
// manifest BOM (name@version) and to gate node_modules against
// package-lock.json (assertClosureMatchesLockfile, below) without a second
// read pass over the same files.
function computeDepClosure(nmDir, directDeps, opts = {}) {
  const versions = opts.versions;
  const seen = new Set();
  const queue = directDeps.map((name) => ({ name, via: 'package.json' }));
  while (queue.length) {
    const { name, via } = queue.shift();
    if (seen.has(name)) continue;
    seen.add(name);
    const pkgPath = path.join(nmDir, name, 'package.json');
    let pkg;
    try {
      pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    } catch (e) {
      throw new Error(`ext-dep closure: '${name}' (required by ${via}) not found under ${nmDir} (run clode once, or npm install) [${(e && e.message) || e}]`);
    }
    if (versions) versions.set(name, pkg.version);
    // Only `dependencies` are followed. `optionalDependencies` are
    // deliberately NOT walked: quaude runs under tjs (no native addon
    // support) and a SEA cannot carry .node binaries either, so an optional
    // dep that happens to be a native addon could never load in either
    // target even if embedded — and "optional" already means the package
    // works without it. (Today's closure declares none; this is the general
    // rule, not a reaction to a specific package.)
    for (const dep of Object.keys(pkg.dependencies || {})) queue.push({ name: dep, via: name });

    // Peer dependencies are NOT walked either — same reasoning as
    // optionalDependencies above, confirmed concretely by the one package
    // that has any: `ws`'s peers (bufferutil, utf-8-validate) are both native
    // addons, both marked optional in peerDependenciesMeta, and neither is
    // installed. Silently skipping an OPTIONAL peer is fine (it is optional
    // by the package's own declaration). But silently skipping a REQUIRED
    // (non-optional) peer would be the exact duplication-audit-§1 bug through
    // a new door: a future dep bump could add a real, load-bearing peer that
    // this walk never follows, quaude would still build+PONG+attest clean,
    // and it would fail "Cannot find module" the moment Claude Code actually
    // exercised that code path. So: fail loud instead, naming the package and
    // the peer, so a human decides (embed it as a real dependency, or mark it
    // optional upstream) rather than shipping a silently-broken binary.
    // Nothing triggers this today — that is the point; it is a tripwire.
    const peerMeta = pkg.peerDependenciesMeta || {};
    for (const peer of Object.keys(pkg.peerDependencies || {})) {
      const optional = !!(peerMeta[peer] && peerMeta[peer].optional);
      if (!optional) {
        throw new Error(`ext-dep closure: '${name}' declares a REQUIRED peer dependency '${peer}' that computeDepClosure does not follow (only optional peers are skipped, by design — see the comment above) — either add '${peer}' to package.json's dependencies so it is embedded, or mark it optional in '${name}'s peerDependenciesMeta, then rebuild`);
      }
    }
  }
  return [...seen].sort();
}

// npm ci guarantees node_modules matches package-lock.json bit-for-bit; a
// dev's plain `npm install` does not — it can leave node_modules AHEAD of (or
// behind) the lockfile, same package name, different resolved version.
// computeDepClosure above embeds whatever bytes are ACTUALLY on disk, so
// without this gate a stale/dirty node_modules would silently ship a quaude
// with an unpinned dependency version, and nothing would ever say so.
//
// Deliberately targeted, not `npm ci` shelled out: this only reads (never
// mutates) node_modules and package-lock.json, checking EXACTLY the closure
// we are about to embed (closureVersions, filled by computeDepClosure's
// walk — no second directory read). Fails loud, naming the package, both
// versions, and the fix.
function assertClosureMatchesLockfile(closureVersions, lockfilePath) {
  let lock;
  try {
    lock = JSON.parse(fs.readFileSync(lockfilePath, 'utf8'));
  } catch (e) {
    throw new Error(`cannot read '${lockfilePath}' to verify the ext-dep closure matches the lockfile (${(e && e.message) || e})`);
  }
  const packages = lock.packages || {};
  for (const [name, diskVersion] of closureVersions) {
    const entry = packages[`node_modules/${name}`];
    if (!entry || !entry.version) {
      throw new Error(`ext-dep closure: '${name}' (resolved ${diskVersion} under node_modules) has no entry in '${lockfilePath}' — node_modules is out of sync with the lockfile; run 'npm ci'`);
    }
    if (entry.version !== diskVersion) {
      throw new Error(`ext-dep closure: '${name}' is ${diskVersion} under node_modules but package-lock.json pins ${entry.version} — node_modules is out of sync with the lockfile; run 'npm ci'`);
    }
  }
}

// ---- dep-closure DRIFT gate --------------------------------------------------
// Every gate above (readDirectDeps, computeDepClosure, assertClosureMatchesLockfile)
// computes flawlessly from ONE unverified premise: deps/claude/package.json's
// direct dependencies are a human's transcription of what Claude Code's bundle
// actually requires, written once and never checked against the bundle itself.
// If upstream adds a require() the seed list doesn't know about, every layer
// below still builds green and PONGs clean — the gap only shows up as a runtime
// "Cannot find module" deep in a user's session, long after 'clode build'
// printed success. This closes that gap: scan the EXTRACTED cli.cjs +
// bun-shim.cjs for every bare (non-builtin, non-relative) package specifier they
// reference, and fail the build loud if one isn't accounted for — by the
// computed closure, by bun-shim.cjs's own runtime module resolution (bun:
// pseudo-modules, host-module stubs like undici), or by the justified
// KNOWN_UNREACHABLE allowlist below. Measured against the real 2.1.210 bundle;
// full analysis in .superpowers/sdd/seed-drift-report.md — that measurement is
// what found node-fetch missing (now in deps/claude/package.json) and is what
// justifies every KNOWN_UNREACHABLE entry.
//
// Deliberately regex, not an AST parse (cli.cjs is ~19MB; a full parse of every
// build is not worth the cost for a presence scan). Two forms, applied to
// EVERY text chunk scannableTexts() decides is real source, sources+prelude
// AND assets alike:
//   require("x") / __require("x")  — Bun's/esbuild's CJS require, the ONLY form
//     that actually resolves a module at runtime in this bundle.
//   import("x")                    — dynamic import, also a real runtime call. NOT a MEMBER call
//     `o.import("x")`: there `import` is a property name, never the keyword. Each of 2.1.330 and 2.1.332 carried a
//     JXA script as text, `ObjC.import('Cocoa')`, `ObjC.import('ApplicationServices')` (macOS frameworks named to
//     osascript's bridge, in another process), and the old `\bimport\(` read each framework as a package the
//     closure lacked, so every `clode build` refused 2.1.332 until a hand allowlist entry. The lookbehind ends the
//     class: no framework name needs an entry again.
const SPECIFIER_PATTERNS = [
  /(?:require|__require)\(["']([a-zA-Z0-9_/:@.-]+)["']\)/g,
  /(?<![.\w$])import\(["']([a-zA-Z0-9_/:@.-]+)["']\)/g,
];

// Static `import x from "y"` / `export {x} from "y"` — TASK-11 FIX ROUND 1
// (coordinator review, 2026-09-05): this was DELIBERATELY excluded, because
// scanning it against the OLD flat cli.cjs (pre-2.1.243, one 19MB CJS blob
// mixing real code and embedded skill/reference doc TEXT in the same string)
// turned up a dozen "bare names" that were 100% prose/doc noise (down to
// literal English words like 'now'/'wide' caught by "...from 'now'"). That
// reasoning does not carry over unchanged to graph.json's `sources`: each
// entry there is one MODULE's real code, not a blob interleaving code and doc
// strings — so the SAME noise risk does not automatically reapply. It was
// re-measured, not assumed: applied to sources+prelude alone (2.1.251), this
// pattern surfaces exactly ONE new name, `@modelcontextprotocol/sdk` — itself
// confirmed dead scaffolding-template TEXT (see KNOWN_UNREACHABLE below), the
// same shape as every existing entry. Applied to `assets` too (the embedded
// SKILL/reference .md doc files graph.json ALSO carries), the old prose-noise
// failure mode returns exactly as before — six-plus further "findings"
// (`@anthropic-ai/sdk`, `@anthropic-ai/aws-sdk`, `@anthropic-ai/bedrock-sdk`,
// `@anthropic-ai/foundry-sdk`, `@anthropic-ai/vertex-sdk`, `zod`, and a
// synthetic `__ds_raw__` virtual-module placeholder invented by esbuild's own
// design-system shim generator, not a package at all) that are 100% doc prose,
// not live code. So this pattern is scoped to CODE chunks only (sources +
// prelude); `assets` stay covered by SPECIFIER_PATTERNS alone, same as before.
const DECLARATIVE_PATTERNS = [
  /\bimport\s+[^'"()]*?\bfrom\s+["']([a-zA-Z0-9_/:@.-]+)["']/g,
  /\bexport\s+[^'"()]*?\bfrom\s+["']([a-zA-Z0-9_/:@.-]+)["']/g,
  // PHASE 5B, TASK 2 FIX: a side-effect-only import — `import "pkg";`, no
  // binding, no `from` clause — is valid ESM and was invisible to both
  // patterns above (both require `\bfrom\b`). Found live-blind, not assumed:
  // measured against the real pinned carve, `scanBareSpecifiers` returned
  // nothing for `import "side-effect-pkg";` before this line existed (task-2
  // guard control).
  //
  // FIX ROUND 1 (self-review before landing): the first cut of this pattern
  // was bare `\bimport\s+["']([...])["']`, unanchored. Measured against the
  // REAL pinned carve it produced a false positive — `@aws-sdk/credential-
  // providers` — from the ENGLISH SENTENCE `` `Failed to import
  // '@aws-sdk/credential-providers'.` `` inside a real error-message template
  // literal (chunk-rs7rt8dj.js and others): ordinary prose reads exactly like
  // this shape ("import 'X'"), the same prose-noise failure class
  // DECLARATIVE_PATTERNS's own comment above already documents for `assets`.
  // Anchored to a statement boundary (start of chunk, or immediately after
  // `;`/`{`/`}`) and a trailing `;` to require REAL statement position on
  // both sides — a sentence fragment mid-string satisfies neither. Verified:
  // rejects the exact false-positive text above, still matches the genuine
  // `import "pkg";` case, and the real carve's specifier set is unchanged
  // (still 12) with this anchoring in place. Known scope limit, same
  // pragmatic regex-not-a-parser tradeoff as every pattern in this file: a
  // side-effect import relying on ASI (no trailing `;`, e.g. as the final
  // statement in a chunk) would still be missed; not observed on the real
  // corpus, and esbuild's own CJS/ESM chunk output always terminates
  // statements with `;`.
  /(?:^|[;{}])\s*\bimport\s+["']([a-zA-Z0-9_/:@.-]+)["']\s*;/gm,
];

const NODE_BUILTINS = new Set(require('node:module').builtinModules);

// A specifier is a node builtin if EITHER the literal spec or its node:-prefix-
// stripped form is builtin: some builtins are only requireable bare ('fs'), a
// few only with the prefix ('node:sqlite', 'node:test' — Module.builtinModules
// lists those WITH the prefix and does not also list the bare form), so a
// single-form check misses one direction or the other.
function isBuiltinSpecifier(spec) {
  const bare = spec.startsWith('node:') ? spec.slice(5) : spec;
  return NODE_BUILTINS.has(spec) || NODE_BUILTINS.has(bare);
}

// '@scope/name/sub/path' -> '@scope/name'; 'pkg/sub/path' -> 'pkg'. Same
// granularity as the closure (readDirectDeps/computeDepClosure operate on
// package names, not import subpaths).
function specifierPackageName(spec) {
  if (spec.startsWith('@')) return spec.split('/').slice(0, 2).join('/');
  return spec.split('/')[0];
}

// ESCAPE-BLIND CLASS (BACKLOG item 8, task-11): from Claude Code 2.1.243 the
// staged `cli.cjs` is a GRAPH RUNNER — every module's source rides escaped
// inside a JS string literal, so a real `require("pkg")` in the original
// module text appears in cli.cjs as `require(\"pkg\")`. The bare `["']` quote
// class in SPECIFIER_PATTERNS never matches a backslash, so a direct scan of
// cli.cjs text is escape-blind to every DOUBLE-quoted require()/import().
//
// MEASURED against the pinned 2.1.251 carve (task-11-report.md): scanning
// cli.cjs directly finds {esbuild, playwright, playwright-core, ts-morph} —
// string TEXT the original source happens to single-quote inside a
// double-quoted string (JSON.stringify never escapes a single quote, so those
// four survive the runner's escaping by pure coincidence, and all four are
// already KNOWN_UNREACHABLE doc/example text, not live requires) — while
// MISSING {ajv, ajv-formats, bun:jsc, node-fetch}, the real double-quoted
// require()/import() calls graph.json's own `sources` carry (ajv/ajv-formats/
// bun:jsc are also KNOWN_UNREACHABLE; node-fetch is the ext-dep this exact
// gate was built to have caught, and only fails to appear here because it is
// already in deps/claude/package.json from an EARLIER measurement). Two
// entirely DISJOINT 4-name sets — proof this was measuring the wrong text
// altogether, not merely being conservative: a NEW double-quoted require of an
// unlisted package would pass this gate silently, green, exactly the failure
// this gate exists to prevent.
//
// Fixed the same way as test/shim/node-shim-wall-tripwires.test.cjs and
// test/ci/guard-subcommands-gate.test.cjs: read graph.json's `sources` map
// directly when it rides beside `file` — real strings, no escape level to
// track — instead of grepping the runner. Falls back to a raw latin1 read (1
// char == 1 byte, same convention as extract-claude-js.cjs) for bun-shim.cjs
// (clode's own source, never escaped) and for a pre-2.1.243 flat carve with no
// graph.json at all.
//
// FIX ROUND 1 (coordinator review, 2026-09-05) — the escaping was fixed, the
// SYNTAX was not: graph.json's `sources` are ESM chunks since 2.1.243, and
// SPECIFIER_PATTERNS only ever matched require()/__require()/dynamic
// import() — never the declarative `import X from "y"` shape a NEW upstream
// dependency is just as likely to arrive as. Measured: 4 declarative
// `import…from"ws"` sites across the real 2.1.251 sources, invisible to the
// fixed scanner before this round. Also: `scannableTexts` returned ONLY
// `sources`, silently skipping graph.json's own `prelude` (1,512 bytes of
// real bootstrap code) and `assets` (173 embedded SKILL/reference files) —
// no live gap measured, but "read the graph" should mean the whole graph, so
// both now feed the scan too (assets via SPECIFIER_PATTERNS only — see
// DECLARATIVE_PATTERNS's comment for why the declarative form is scoped away
// from them). And graph.json hands over its own `externals` list — the
// module specifiers Bun's bundler itself determined the graph references but
// did not inline — for free, already unescaped; unioned in below rather than
// re-derived by regex.
//
// Returns { chunks, externals }: `chunks` is `{ text, declarative }[]` (only
// `declarative: true` chunks get DECLARATIVE_PATTERNS applied — see that
// pattern list's comment for why); `externals` is the raw non-builtin
// specifier list graph.json names (empty for a non-graph carve, where no such
// list exists).
function scannableTexts(file) {
  const graphPath = path.join(path.dirname(file), 'graph.json');
  if (path.basename(file) === 'cli.cjs' && fs.existsSync(graphPath)) {
    let doc;
    try {
      doc = JSON.parse(fs.readFileSync(graphPath, 'utf8'));
    } catch (e) {
      throw new Error(`dep-closure gate: '${graphPath}' rides beside '${file}' but could not be parsed as JSON [${(e && e.message) || e}]`);
    }
    if (!doc || !doc.sources || typeof doc.sources !== 'object') {
      throw new Error(`dep-closure gate: '${graphPath}' has no \`sources\` map — not a code-split graph doc; this gate can no longer tell what '${file}' really references`);
    }
    const chunks = [];
    if (typeof doc.prelude === 'string') chunks.push({ text: doc.prelude, declarative: true });
    for (const src of Object.values(doc.sources)) {
      if (typeof src === 'string') chunks.push({ text: src, declarative: true });
    }
    if (doc.assets && typeof doc.assets === 'object') {
      for (const src of Object.values(doc.assets)) {
        if (typeof src === 'string') chunks.push({ text: src, declarative: false });
      }
    }
    const externals = Array.isArray(doc.externals) ? doc.externals.filter((s) => typeof s === 'string') : [];
    return { chunks, externals };
  }
  return { chunks: [{ text: fs.readFileSync(file, 'latin1'), declarative: false }], externals: [] };
}

// Every bare (non-builtin, non-relative/absolute) package NAME `file`
// references via require()/__require()/dynamic import() (every chunk) or a
// declarative ESM import/export (code chunks only), plus graph.json's own
// `externals` list — see scannableTexts()'s comment for what each of those
// is and why.
function scanBareSpecifiers(file) {
  const names = new Set();
  const collect = (spec) => {
    if (!spec || spec.startsWith('.') || spec.startsWith('/')) return;
    if (isBuiltinSpecifier(spec)) return;
    names.add(specifierPackageName(spec));
  };
  const { chunks, externals } = scannableTexts(file);
  for (const { text, declarative } of chunks) {
    const patterns = declarative ? [...SPECIFIER_PATTERNS, ...DECLARATIVE_PATTERNS] : SPECIFIER_PATTERNS;
    for (const re of patterns) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(text))) collect(m[1]);
    }
  }
  for (const spec of externals) collect(spec);
  return names;
}

// Modules libexec/bun-shim.cjs answers itself before Node's/tjs's own resolver
// ever sees them: `bun:*` pseudo-modules (bun:ffi, bun:sqlite — a Module._load
// hook intercepts these) and HOST_MODULES stubs (undici — real proxying is
// delegated to Node's NODE_USE_ENV_PROXY instead of reimplementing it). These
// are NOT npm packages quaude/naude embed, so the dep-closure gate must not
// demand them from the closure.
//
// Read straight out of bun-shim.cjs's SOURCE TEXT — its `const PROVIDES = {...}`
// declaration, kept JSON-shaped expressly so this parse is a JSON.parse and not a
// guess. Both ways of EXECUTING the shim to ask it are closed to us:
//   - SPAWNING a host — what this did, via `process.execPath -e` — assumes
//     process.execPath is a Node. Under a blobulated native builder it is the blobulated
//     clode binary itself: there is no node on the box (that is the entire point
//     of that artifact), it has no `-e`, and it exited 2 with its own usage. That
//     broke EVERY `clode build` under clode-native while CI stayed green.
//   - REQUIRING it in-process installs bun-shim's process-wide Module._load hook
//     and globals (globalThis.Bun/WebSocket, an fs.readSync patch) — machinery
//     meant for a RUNNING quaude/naude, not clode's own builder.
// Reading the text has neither problem, and it makes the gate host-free: nothing
// in `clode build`'s dep-closure path now needs an interpreter (scanBareSpecifiers
// is already a regex over these same bytes; the closure walk is fs + JSON).
//
// bun-shim.cjs remains the ONE place these names live — this reads its actual
// source, not a generated mirror of it, so there is no second copy to rot and no
// refresh step to forget. (A mirror + a drift test was the first cut of this fix;
// one truth beats two truths plus a policeman.) The shim's own exports come from
// that same literal, so a running shim and this gate cannot disagree about what
// is shim-provided.
function shimProvidedModules(libexecDir, opts = {}) {
  const readFile = opts.readFileSync || fs.readFileSync;
  const shimPath = path.join(libexecDir, 'bun-shim.cjs');
  let src;
  try {
    src = readFile(shimPath, 'utf8');
  } catch (e) {
    throw new Error(`dep-closure gate: cannot read '${shimPath}' for shim-provided modules [${(e && e.message) || e}]`);
  }
  // Anchored to the declaration, non-greedy to its first `};` — PROVIDES is
  // JSON-shaped by contract (bun-shim.cjs says so where it is defined), so this
  // is a parse, not a heuristic. Every failure below is LOUD: a gate that
  // silently found no shim-provided modules would demand bun:ffi/bun:sqlite from
  // the ext-dep closure and fail the build for a nonsense reason.
  const m = /const PROVIDES = (\{[\s\S]*?\});/.exec(src);
  if (!m) {
    throw new Error(`dep-closure gate: no 'const PROVIDES = {...}' declaration in '${shimPath}' — it is the single source of truth for shim-provided modules; restore it (and keep it JSON-shaped) rather than routing around this`);
  }
  let data;
  try {
    data = JSON.parse(m[1]);
  } catch (e) {
    throw new Error(`dep-closure gate: '${shimPath}'s PROVIDES is not JSON-shaped (single quotes? a comment? a trailing comma? an expression?) — it must stay literal JSON so this gate can read it without an interpreter [${(e && e.message) || e}]`);
  }
  if (!Array.isArray(data.bunBuiltins) || !Array.isArray(data.hostModules)) {
    throw new Error(`dep-closure gate: '${shimPath}'s PROVIDES is malformed (want {"bunBuiltins":[], "hostModules":[]})`);
  }
  return new Set([...data.bunBuiltins, ...data.hostModules]);
}

// Specifiers the real 2.1.210 bundle references that are demonstrably NEVER
// reached by anything clode builds or tests — each verified BY HAND against the
// extracted bundle (full analysis: .superpowers/sdd/seed-drift-report.md), not
// assumed. An entry without a concrete reason is a bug, not a convenience: this
// list is a decision record, not a dumping ground.
const KNOWN_UNREACHABLE = {
  // ajv is fully vendored INTO cli.cjs (its own `Ajv` class ships in the
  // bundle) and IS instantiated: `new V9c.Ajv({allErrors:!0,validateFormats:!1})`.
  // The 'ajv/dist/runtime/...' requires only appear inside ajv's OWN
  // standalone code-generation feature (a tagged-template string ajv emits
  // when asked to produce a SEPARATELY-requirable validator file) — a feature
  // that only activates with an explicit `code:{source:true}}` option, which
  // CC's one `new Ajv(...)` call site does not pass. Dead text inside a
  // vendored package's unused feature, not a live require.
  ajv: "vendored + instantiated without standalone codegen (`code:{source:true}}`); the require() text is inert inside ajv's own unused codegen template",
  // Same codegen feature, and doubly dead here: CC's one Ajv instance also
  // passes `validateFormats:!1` (false), so the format-validation feature
  // ajv-formats provides is switched off outright.
  'ajv-formats': 'same dead ajv codegen path as `ajv` above, and CC disables format validation (`validateFormats:false`) so this would never even be reached if codegen were live',
  // (bun:jsc left this list 2026-12-06: 2.1.337's Workflow runner calls it unguarded, so bun-shim.cjs provides it.)
  // esbuild/playwright/playwright-core/react/react-dom/typescript/ts-morph all
  // come from the SAME embedded region (~16.7-17.0MB into the 19.8MB bundle):
  // a "design system self-check" skill/reference script CC ships as example
  // source TEXT (for the model to write out and run, or to show the user), not
  // code that runs inside cli.cjs's own process. Proven inert, not assumed:
  // that region contains literal ESM `import x from 'y'` declarative-import
  // syntax, which cannot appear in cli.cjs's own live code (cli.cjs is Bun's
  // CJS output and demonstrably loads+runs — a real `import` statement there
  // would be a SyntaxError). A doc block quoting real package names is not a
  // dependency.
  esbuild: 'embedded design-system self-check skill/doc TEXT (the region contains literal ESM `import` syntax, proving it is a string, not live cli.cjs code) — same region as ts-morph/typescript/react/playwright below',
  playwright: 'embedded design-system self-check skill/doc TEXT, same region as esbuild above — guarded there by try/catch + a NO_RENDER_CHECK flag in the doc text itself',
  'playwright-core': "appears inside a shell-command EXAMPLE string (\"xvfb-run -a node -e '...require(\\'playwright-core\\')...'\"), not a require() cli.cjs itself executes",
  react: 'appears inside a string literal fed to esbuild as virtual entry CONTENTS ("window.__dsReact=require(\\"react\\");"), building some OTHER bundle — not a require() cli.cjs itself executes',
  'react-dom': 'same virtual-esbuild-entry string as react above, same reasoning',
  typescript: 'embedded design-system self-check skill/doc TEXT, same region as esbuild above',
  'ts-morph': 'embedded design-system self-check skill/doc TEXT, same region as esbuild above',
  // TASK-11 FIX ROUND 1 (2026-09-05): the FIRST real finding the newly-added
  // DECLARATIVE_PATTERNS scan surfaced (measured against 2.1.251). Traced to
  // module /$bunfs/root/chunk-g461tywa.js: a `claude channel create`-shaped
  // scaffolding feature, whose `Ig(S)`/`Dg(S)` functions build a
  // JSON.stringify'd package.json string (`dependencies:{"@modelcontextprotocol/
  // sdk":"^1.0.0"}`) and a `server.ts` FILE-CONTENTS template literal (real
  // `import { Server } from '@modelcontextprotocol/sdk/server/index.js'` etc.)
  // meant to be WRITTEN TO DISK as a separate project the user later runs with
  // `bun server.ts` — never a require()/import() cli.cjs's own process
  // executes. Same shape as react/react-dom above (a string fed to some OTHER
  // tool as file/entry contents), not the design-system-doc shape of the rest
  // of this block.
  '@modelcontextprotocol/sdk': "scaffolding-template TEXT for a generated stdio MCP `channel` server project (package.json + server.ts file CONTENTS a `claude channel create`-shaped feature writes to disk for the user to run separately with `bun`), not a require()/import() cli.cjs itself executes",
  // TASK-11 FIX ROUND 1 (2026-09-05), found scanning a NEWER live-installed 2.1.261
  // during the CLODE_STATE_ROOT cross-check (not the pinned 2.1.251 — this box's
  // global `claude` had auto-updated mid-session). Traced to module
  // /$bunfs/root/chunk-89h2dbe4.js: a `.d.ts`-generation feature
  // (`claude-code-mcp.d.ts`) builds an error/help STRING that tells a developer to
  // write `` `import type { Register } from "claude-code"` `` in THEIR OWN separate
  // TypeScript project's generated type file. It is guidance TEXT quoting Claude
  // Code's own package name back at the reader, never a require()/import() cli.cjs's
  // own process executes (a package cannot resolve its own name as a dependency of
  // itself). Same doc/guidance-text shape as every other entry in this block.
  'claude-code': 'guidance TEXT (a `.d.ts`-generation help string) telling a developer to `import type {...} from "claude-code"` in their OWN generated TypeScript file — quoting the package\'s own name back at the reader, never a require()/import() cli.cjs itself executes',
  // 2.1.330 (2026-11-21), inside a string literal: /$bunfs/root/chunk-mk44m07h.js is vendored TypeScript's
  // diagnostic table, whose message 1202 reads "Consider using 'import * as ns from \"mod\"'": an example module
  // name in an error string. (2.1.330's two JXA framework names, Cocoa and CoreGraphics, had entries here too; a
  // member call `ObjC.import(...)` is no longer read as a dynamic import at all: SPECIFIER_PATTERNS.)
  mod: "an example module name inside vendored TypeScript's diagnostic 1202 STRING (\"Consider using 'import * as ns from \\\"mod\\\"'...\"); message text, never a require()/import() cli.cjs runs",
};

// THE GATE: every bare package specifier `files` reference must be explained —
// by the computed ext-dep closure, by bun-shim.cjs's own runtime module
// resolution, or by the justified KNOWN_UNREACHABLE allowlist above. Anything
// else fails the build LOUD, naming the package and the fix, rather than
// shipping a quaude/naude that PONGs clean today and throws "Cannot find
// module" the first time a user's session reaches the untested code path.
function assertNoUnknownBareSpecifiers(files, closure, libexecDir, opts = {}) {
  const known = new Set(closure);
  const shimProvided = shimProvidedModules(libexecDir, opts);
  const unknown = new Map(); // name -> first file it was seen in
  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    // opts.scanned: what the staging child already scanned ({ [file]: { names } | { error } }),
    // so the builder judges names without parsing the staged graph itself (runStageRequest).
    const pre = opts.scanned && opts.scanned[file];
    if (pre && pre.error) throw new Error(pre.error);
    for (const name of (pre ? pre.names : scanBareSpecifiers(file))) {
      if (known.has(name) || shimProvided.has(name) || KNOWN_UNREACHABLE[name]) continue;
      if (!unknown.has(name)) unknown.set(name, file);
    }
  }
  if (unknown.size) {
    const lines = [...unknown.entries()]
      .map(([name, file]) => `  - '${name}' (seen in ${path.basename(file)})`);
    throw new Error(
      `dep-closure gate: the bundle references package(s) not covered by the ext-dep `
      + `closure, bun-shim's own module resolution, or the KNOWN_UNREACHABLE allowlist:\n`
      + `${lines.join('\n')}\n`
      + `  Fix: if it's genuinely needed, add it to deps/claude/package.json's `
      + `dependencies (then npm install); if it's dead/optional code, add it to `
      + `KNOWN_UNREACHABLE in libexec/clode-build.cjs with a concrete reason.`);
  }
}

// Resolve node_modules for the ext-dep closure the same way in both build
// targets that embed Claude Code (the quaude/bootstrap shared block below, and
// `clode build naude` above it): ensureDeps (installs into the deps store
// unless deps ship beside this checkout), then the two candidate locations an
// npm/repo layout can leave it in. Throws (never a silent null) — the whole
// ext-dep closure hinges on finding this directory. Factored out so this
// resolution logic lives in exactly one place (the reason this whole file
// exists — see computeDepClosure's comment on duplication audit §1).
function resolveClaudeNmDir({ libexec, here, verbose, env, ROOT }) {
  deps.ensureDeps({ libexec, here, verbose, env });
  const nmCandidates = [path.join(ROOT, 'deps', 'claude', 'node_modules'), path.join(depsStore(env), 'node_modules')];
  const nmDir = nmCandidates.find((d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } });
  if (!nmDir) throw new Error(`no node_modules with the runtime deps (looked in: ${nmCandidates.join(', ')})`);
  return nmDir;
}

// Land the user's upstream Claude Code bundle on disk, extracted and ready to
// blobulate (quaude) or bake into a SEA (naude). BOTH `clode build` targets need the
// identical five-step sequence — resolve the binary, follow a wrapper, key a
// cache dir by its identity, extract if that dir is cold — and they ran it
// twice, in parallel copies, for long enough that the naude copy grew a comment
// claiming it reused the quaude one ("no duplication"). It did not.
//
// `prefix` names the failing target ('build' / 'build naude') so the caller's
// errors still say WHICH build died — the only real difference between the two
// former copies. `libexec` is a parameter rather than a closure read because the
// quaude caller may hand us the MATERIALIZED libexec (a blobulated builder unpacks
// its VFS to a temp dir and rebinds it), while naude always passes the on-disk
// one. Errors come back as { error } for the caller to route through its own
// fail() — this helper never writes to stderr or picks an exit code.
// STAGING RUNS IN A CHILD PROCESS (STAGE-IN-CHILD), and the builder waits for it. Measured
// 2026-11-22 under tjs on darwin, real 2.1.330 provider, cold cache: an in-process stage took
// the builder from 58MB to a 1.58GB peak and it still held 889MB RSS through the whole
// blobulate step that follows, beside the worker and the merge — on netbsd-sparc's
// 480MB+1114MB-swap guest that held memory is what ran it out of swap (runs 44991586139,
// 45005386065). Dropping the references does not give it back: a tjs probe that parses the
// 80MB staged graph and drops it, then runs the GC (MIMALLOC_PURGE_DELAY=0 too), stays at
// 475MB, and parse-drop three times climbs 471 -> 660 -> 734MB. The allocator keeps what
// a process once held; only the process ending returns it. So the stage is a process.
// Same run after (this plus the scan below): builder peak 1538MB -> 56MB, builder during
// blobulate 869MB -> 28MB; family peak 1607MB -> 1354MB (the stage child alone, 1298MB).
//
// The child is THIS clode, relaunched: the blobulated builder is its own executable; under
// node it is the same script. It is told what to do by CLODE_STAGE_REQUEST (a request file,
// read by clode-main.cjs before argv is parsed — an internal channel, not a verb on the
// surface), and answers in <request>.result.json. Its stderr is the builder's, so its
// verbose lines read exactly as an in-process stage's did.
const STAGE_REQUEST_ENV = 'CLODE_STAGE_REQUEST';
// THE CLODE ENTRY, launched the way this process was. The target is ALWAYS clode's own entry
// (clode-main.cjs records its path as globalThis.__clodeEntry when it loads; otherwise the
// clode-main.cjs beside this file), NEVER process.argv[1]: clode-build also runs in-process
// inside node:test files and the naude path, and relaunching argv[1] there re-ran the TEST
// FILE, recursively (suite 4,216 -> 111,898 tests, 2026-11-22). The launcher: a blobulated
// builder is its own entry; under tjs, the loader's record (`tjs run loader.cjs`, which
// process.argv no longer shows); under node, node and its execArgv minus the test runner's
// and watcher's own flags. Injectable for the test: `g` / `proc` default to the real globals.
function stageRelaunchArgv(g = globalThis, proc = process) {
  if (g.__quaudeVFS) return [proc.execPath];
  const entry = (typeof g.__clodeEntry === 'string' && g.__clodeEntry) || path.join(__dirname, 'clode-main.cjs');
  if (Array.isArray(g.__clodeLauncherArgv) && g.__clodeLauncherArgv.length) return [...g.__clodeLauncherArgv, entry];
  const execArgv = (proc.execArgv || []).filter((a) => !/^--(test|watch)(\b|-|=)/.test(a));
  return [proc.execPath, ...execArgv, entry];
}
// RECURSION STOP: a staging child is told to stage, never to build, so it must never start a
// staging child of its own; clode-main.cjs marks the process (globalThis.__clodeStageChild)
// before it runs the request, and stageInChild refuses by name if it is ever reached there.
const STAGE_CHILD_REFUSAL = 'a staging child (CLODE_STAGE_REQUEST) was asked to start another staging child — '
  + 'refused: staging is one level deep by design (libexec/clode-build.cjs stageInChild)';
// A CLODE_STAGE_REQUEST clode-main.cjs will act on: request.json directly inside a
// clode-stage-* dir in the temp dir (what stageInChild makes). Anything else is a stray
// variable, refused by name rather than quietly answered.
function isStageRequestPath(p) {
  if (typeof p !== 'string' || path.basename(p) !== 'request.json') return false;
  const dir = path.dirname(p);
  if (!/^clode-stage-/.test(path.basename(dir))) return false;
  const real = (x) => { try { return fs.realpathSync(x); } catch { return null; } };
  const tmp = real(os.tmpdir());
  return tmp !== null && real(path.dirname(dir)) === tmp && fs.existsSync(p);
}
// ASYNC, so the builder's own loop keeps running while the child stages: the spinner is drawn by a
// timer here, and a spawnSync froze it at "Extracting bundle… (0.0s)" for the whole extraction --
// minutes on a slow box, where a NetBSD user (2026-11-25) could not tell working from wedged.
async function stageInChild(request, env) {
  if (globalThis.__clodeStageChild || (env && env.CLODE_STAGE_REQUEST)) return { error: STAGE_CHILD_REFUSAL };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-stage-'));
  const reqPath = path.join(dir, 'request.json');
  const resPath = `${reqPath}.result.json`;
  try {
    fs.writeFileSync(reqPath, JSON.stringify(request));
    const [cmd, ...args] = stageRelaunchArgv();
    const r = await new Promise((resolve) => {
      let child;
      try {
        child = require('node:child_process').spawn(cmd, args, {
          env: { ...env, [STAGE_REQUEST_ENV]: reqPath },
          stdio: ['ignore', 'inherit', 'inherit'],
        });
      } catch (error) { resolve({ status: null, signal: null, error }); return; }
      child.on('error', (error) => resolve({ status: null, signal: null, error }));
      child.on('close', (status, signal) => resolve({ status, signal }));
    });
    let res = null;
    try { res = JSON.parse(fs.readFileSync(resPath, 'utf8')); } catch { res = null; }
    if (res && res.error) return { error: res.error };
    if (res && res.ok && r.status === 0) return { scanned: res.scanned || null };
    return { error: `the staging child (${cmd}) ended without an answer (${r.error ? `could not start: ${r.error.message}` : describeExit(r)})` };
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}
// The child's side, called by clode-main.cjs when CLODE_STAGE_REQUEST is set: one extraction,
// its outcome written where the parent reads it, then the process ends.
//
// It also runs the dep-closure gate's SCAN (scanBareSpecifiers) over what it staged and hands
// back only the package names, per file. That scan parses the whole staged graph, and in the
// builder it was the second holder: with staging moved out, the same darwin run still took the
// builder from 3MB to 460MB at the verify step, just before blobulate. The JUDGEMENT stays in
// the builder (assertNoUnknownBareSpecifiers, opts.scanned); a scan failure travels back as
// that file's error and is thrown there, so it names the gate exactly as before.
function runStageRequest(reqPath, stderr = process.stderr) {
  if (!isStageRequestPath(reqPath)) {
    stderr.write(`clode: refusing ${STAGE_REQUEST_ENV}=${reqPath}: it is the builder's private channel to the `
      + `staging child it starts, and only names request.json inside a clode-stage-* dir in ${os.tmpdir()}. `
      + `Unset it.\n`);
    return 2;
  }
  const resPath = `${reqPath}.result.json`;
  let res;
  try {
    const request = JSON.parse(fs.readFileSync(reqPath, 'utf8'));
    extract.extractIfNeeded(request);
    const scanned = {};
    for (const name of ['cli.cjs', 'bun-shim.cjs']) {
      const file = path.join(request.cacheDir, name);
      if (!fs.existsSync(file)) continue;
      try { scanned[file] = { names: [...scanBareSpecifiers(file)] }; }
      catch (e) { scanned[file] = { error: String((e && e.message) || e) }; }
    }
    res = { ok: true, scanned };
  } catch (e) {
    res = { error: String((e && e.message) || e) };
  }
  fs.writeFileSync(resPath, JSON.stringify(res));
  return res.ok ? 0 : 1;
}

function resolveProvider(env, prefix) {
  const bin = resolve.resolveClaudeBin({ env });
  if (bin == null || !resolve.pathExists(bin)) {
    return {
      error: bin == null
        ? `${prefix}: no Claude Code binary found — run 'clode fetch claude' to fetch one, or install the provider package, or set CLODE_CLAUDE_BIN`
        : `${prefix}: claude binary not found at '${bin}'`,
    };
  }
  return { bin };
}

async function stageUpstreamCli({ env, libexec, verbose, prefix, log, notice, provider = resolveProvider(env, prefix) }) {
  if (provider.error) return provider;
  const bin = resolve.followWrapper(provider.bin);
  const key = resolve.cacheKey(bin);
  const stageDir = path.join(clodeCacheDir(env), key);
  if (log) log(`clode: ${prefix}: staging bundle ${key} ...`);
  // said BEFORE the long extraction, unconditionally (not verbose-only): the reader should know now, not in 5 minutes
  const skew = versionSkew(builtForUpstream(libexec), key);
  if (skew && notice) notice(`clode: ${prefix}: ${skew}`);
  const staged = await stageInChild({ bin, cacheDir: stageDir, libexec, verbose, key }, env);
  if (staged.error) return { error: `${prefix}: extraction failed: ${staged.error}${skew ? `\nclode: ${prefix}: ${skew}` : ''}` };
  // WHICH PLATFORM THIS CARVE IS FOR, read from the provider's container bytes. Bun folds
  // process.platform at carve time, so a graph is per-platform: a darwin target blobulated from a
  // linux carve is missing upstream's whole macOS credential store, which is how the
  // 2026-08-27 quaude shipped unable to read the login Keychain. It already keys the extract
  // cache (extract.cacheSignature), so a cache HIT here is by construction a carve for this
  // same platform — the two cannot disagree. Carried out so it can reach the built artifact's
  // manifest, where it is the only way to ask a BINARY what it was carved from: a quaude
  // stores its bundle as bytecode, so `strings` answers nothing, and a cross-built target
  // cannot be run to ask it.
  return { stageDir, key, providerPlatform: extract.providerPlatformOf(bin),
           cliPath: path.join(stageDir, 'cli.cjs'), scanned: staged.scanned, skew };
}

// A minimal in-process stand-in for the Anthropic Messages API, answering every
// POST .../messages with the canonical streaming-SSE single-turn "PONG". A
// product-side mirror of test/lib/mock-anthropic-helper.cjs (which is not shipped);
// keep the SSE sequence in step with it.
function cannedSSE(text) {
  const ev = (type, data) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  return (
    ev('message_start', { type: 'message_start', message: { id: 'msg_clode_build_smoke', type: 'message', role: 'assistant', model: 'claude-opus-4-8', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 8, output_tokens: 0 } } }) +
    ev('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }) +
    ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }) +
    ev('content_block_stop', { type: 'content_block_stop', index: 0 }) +
    ev('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } }) +
    ev('message_stop', { type: 'message_stop' })
  );
}
function startPongMock() {
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url });
      if (req.method === 'POST' && /\/messages$/.test(req.url.split('?')[0])) {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
        res.end(cannedSSE('PONG'));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
  });
  return new Promise((ok) => {
    server.listen(0, '127.0.0.1', () => ok({
      url: `http://127.0.0.1:${server.address().port}`,
      requests,
      close: () => new Promise((r) => server.close(r)),
    }));
  });
}

// The shared build-target smoke (duplication audit §2): run `<bin> -p 'say
// PONG'` against the in-process canned Messages mock, with NODE_PATH
// deliberately stripped (a pass PROVES the binary resolves every module from
// its own payload, not the build host's ambient NODE_PATH), and assert the
// mock actually RECEIVED the POST (a hang or a silently-broken client would
// otherwise exit clean without ever calling out). Before this was factored
// out, only quaude ran this proof; `clode build naude` checked nothing
// beyond the child's exit status, so a naude that booted but couldn't reach
// the API — or only "worked" because the build host's NODE_PATH leaked in —
// still printed success. Per-target bits (naude's build-time stripped-node/
// SIGSEGV diagnostic) stay OUT of this function and live with their own target.
// Attestation is NOT one of them any more — see attestTarget, below.
// The attest gate, shared by BOTH build targets. `clode build` refuses to report success
// unless the binary it just produced re-hashes its own payload and says so.
//
// It greps ONE string, ATTEST_VERIFIED, imported from libexec/clode-attest.cjs — the same
// constant the products print. Spelling it here as a literal is how a gate silently stops
// gating: rename the verdict in the product and the regex here can never match again,
// while every build still reports success. That is this repo's most expensive recurring
// bug, and renaming the flag created a fresh opportunity for it.
//
// Exit status ALONE is not enough (a target that never implemented the flag can exit 0
// having printed nothing), and the string alone is not enough (a target can print the
// verdict and then die). Both are required. test/build/clode-attest.test.cjs mutation-tests
// exactly those three ways of being wrong.
async function attestTarget(bin, { spawnRun, env, cwd, timeout }) {
  const r = await spawnRun(bin, ['--clode-attest'], { env, cwd, timeout });
  return { ok: r.status === 0 && String(r.stdout).includes(ATTEST_VERIFIED), ...r };
}

// THE SMOKE'S OWN HOME (grep-native Task 10b fix round 3, ruling G33). The smoke BOOTS the bundle it just built, and the
// bundle reads HOME: it runs ~/.claude/settings.json's hooks and writes ~/.claude.json, ~/.tjs/localStorage.db and
// ~/.tjs/cookies.txt. Handing it clode's inherited environment ran the user's hooks and wrote into the user's home on
// every build (measured). A build must never touch the user's home, so the smoke gets a HOME, USERPROFILE and
// CLAUDE_CONFIG_DIR of its own, in a temp dir created here and removed after. And a CLAUDE_CODE_TMPDIR of its own
// there too: without it the booted bundle made Claude Code's per-uid temp dir (and its fs.watch probe) in the system
// temp on every build, which outlives the build (ci 48124761540: /tmp/claude-1001 left by the suite's builds).
function buildSmokeHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-build-smoke-home-'));
  const cfg = path.join(home, '.claude');
  const tmp = path.join(home, 'tmp');
  fs.mkdirSync(cfg);
  fs.mkdirSync(tmp);
  return { env: { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: cfg, CLAUDE_CODE_TMPDIR: tmp },
    remove: () => fs.rmSync(home, { recursive: true, force: true }) };
}

async function smokeTarget(bin, { spawnRun, env, cwd, timeout }) {
  const mock = await startPongMock();
  const home = buildSmokeHome();
  let result;
  try {
    const smokeEnv = { ...env, ...home.env, ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: 'sk-ant-clode-build-smoke' };
    delete smokeEnv.NODE_PATH;
    result = await spawnRun(bin, ['-p', 'say PONG'], { env: smokeEnv, cwd, timeout });
  } finally { await mock.close(); home.remove(); }
  const posted = mock.requests.some((q) => q.method === 'POST' && /\/messages/.test(q.url));
  if (result.status !== 0 || !/PONG/.test(result.stdout) || !posted) {
    // `how` carries run()'s verdict verbatim (timed out / killed / exit N). A smoke
    // that HUNG and one that exited nonzero are different bugs; reporting only a
    // status makes them look identical to whoever reads the failure.
    return { ok: false, status: result.status, how: describeExit(result), posted, stdout: result.stdout, stderr: result.stderr };
  }
  return { ok: true };
}

// CLODE_TIMEOUT_SCALE: integer multiplier for every subprocess timeout in
// the build pipeline (default 1). The timeouts are HANG guards, not pacing —
// but a TCG-emulated guest runs 10-20x slower than metal, and the blobulate
// worker's 5-minute guard killed a healthy bytecode compile on the matrix's
// freebsd-arm64 leg (dispatch #14, 2026-07-10). CI's VM legs set 10.
function timeoutScale(env) {
  const n = parseInt((env || {}).CLODE_TIMEOUT_SCALE, 10);
  return Number.isFinite(n) && n >= 1 ? n : 1;
}

// Keep the spinner live even when macOS takes seconds to start a tool. execFile
// waits for both pipes and preserves ENOENT for the old-Darwin fallback below.
function runSigningTool(cmd, args, options) {
  return new Promise((resolve) => {
    require('node:child_process').execFile(cmd, args, options, (error, stdout, stderr) => {
      resolve({ status: error ? error.code : 0, error, stdout, stderr });
    });
  });
}

// Ad-hoc codesign a Mach-O template so it can exec / be appended to. On old
// macOS (Mavericks) the bundled codesign_allocate cannot sign a FAT binary that
// carries an arm64 slice — it dies "malformed object (unknown load command 5)".
// When signing a fat template fails and the host arch is one of its slices, thin
// to the host slice IN PLACE and retry: the worker only needs the host slice,
// and the blobulated output degrades to a host-arch quaude (honest — a box whose
// tooling can't sign the arm64 slice can neither run nor verify a universal one).
// Modern hosts sign the fat template unchanged, so universal output is preserved.
// Injectable runTool/platform/arch keep it unit-testable. Returns
// { ok: true } | { ok: false, error }.
// Thin a fat (universal) Mach-O to the host arch slice, IN PLACE. `lipo -thin`
// succeeds iff the file is fat AND contains the slice; on an already-thin binary
// (or one missing the slice) it errors harmlessly and we report thinned:false.
// Old `lipo` has no `-archs` flag, so probe by attempting the thin directly.
// node arch 'x64' -> Mach-O arch 'x86_64'. Injectable runTool/arch for tests.
async function thinToHostSlice(file, opts = {}) {
  const sp = opts.runTool || runSigningTool;
  const arch = opts.arch || process.arch;
  const slice = arch === 'x64' ? 'x86_64' : arch;
  const r = await sp('lipo', [file, '-thin', slice, '-output', file], { encoding: 'utf8' });
  return { thinned: r.status === 0, slice };
}

async function codesignAdHoc(file, opts = {}) {
  const sp = opts.runTool || runSigningTool;
  const platform = opts.platform || process.platform;
  const arch = opts.arch || process.arch;
  const log = opts.log || (() => {});
  if (platform !== 'darwin') return { ok: true };
  const sign = () => sp('codesign', ['-s', '-', '--force', file], { encoding: 'utf8' });
  let cs = await sign();
  if (cs.status === 0) return { ok: true };
  // Pre-10.5 Darwin (Tiger 10.4, PowerPC, verified 8.11.0) ships NO codesign at
  // all — it arrived in 10.5 Leopard — and requires no signatures: unsigned
  // Mach-O execs fine there. Launching a missing binary yields ENOENT with no
  // stderr (hence the empty "codesign ... failed:" the bring-up hit). Treat
  // codesign-absent as a no-op success, not a hard failure. NB this is distinct
  // from the fat-template thin path below — that is a codesign that RAN and
  // refused; this is a codesign that does not exist.
  if (cs.error && cs.error.code === 'ENOENT') {
    log('clode: build: no codesign on this Darwin (pre-10.5) — leaving the template unsigned');
    return { ok: true };
  }
  // Signing failed. On old macOS (Mavericks, verified 10.9.5) codesign_allocate
  // cannot sign a fat Mach-O carrying an arm64 slice. Thin to the host slice IN
  // PLACE and retry — the blobulated BUILDER (bootstrap) degrades to host-arch, which is
  // honest (a box that can't sign the arm64 slice can neither run nor verify a
  // universal one). Quaude output is thinned proactively before it ever reaches
  // here, so this reactive path is now only the bootstrap fat-builder fallback.
  const t = await thinToHostSlice(file, { runTool: sp, arch });
  if (t.thinned) {
    log(`clode: build: thinned fat template to ${t.slice} (host codesign cannot sign the fat binary)`);
    cs = await sign();
    if (cs.status === 0) return { ok: true };
  }
  return { ok: false, error: cs.stderr || cs.stdout || String(cs.error) };
}

// Async spawn with capture + timeout (spawnSync would starve the in-process
// mock server — the same reason the test harnesses spawn async).
//
// Reports HOW a child ended, not just a number. `run` fires the timeout, so it is
// the only place that knows a kill was ours; throwing that away and handing the
// caller a bare status turned "we SIGKILLed this after 20 minutes" into "exit
// null", or — before the node-shim reported signal kills correctly — into the
// actively false "exit 0". Both sent a real investigation after a phantom
// (haiku-x64, 2026-07-17). timedOut/signal cost nothing and are the difference
// between a diagnosis and a hunt.
// A Cosmopolitan APE template/quaude begins with the DOS 'MZ' header, not a
// Mach-O/ELF magic, so on a non-Windows host execve rejects it (ENOEXEC) — an
// APE runs only via a shell, whose ENOEXEC fallback interprets the APE's own
// shell header and re-execs it properly. Detect and route those through /bin/sh.
const { apeCmd } = require('./ape-exec.cjs');

function run(cmd, args, opts = {}) {
  return new Promise((ok) => {
    // `sh -c '"$@"' sh <ape> <args...>` runs the APE (execve->ENOEXEC->script).
    const [spawnCmd, ...spawnArgs] = apeCmd([cmd, ...args]);
    const child = spawn(spawnCmd, spawnArgs, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: opts.env, cwd: opts.cwd,
    });
    let stdout = '', stderr = '';
    let timedOut = false;
    const timeoutMs = opts.timeout || 120000;
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const to = setTimeout(() => { timedOut = true; try { child.kill('SIGKILL'); } catch { /* */ } }, timeoutMs);
    child.on('exit', (status, signal) => {
      clearTimeout(to);
      ok({ status, signal: signal || null, timedOut, timeoutMs, stdout, stderr });
    });
    child.on('error', (e) => {
      clearTimeout(to);
      ok({ status: null, signal: null, timedOut, timeoutMs, stdout, stderr: stderr + String(e) });
    });
  });
}

// How a child ended, in words a human can act on. "exit 0" for a process we
// killed is a lie; "exit null" is a riddle. Used by every LOUD failure path below
// so the reader learns whether the thing crashed, was killed, or simply said no.
function hostLoad() {
  try {
    const os = require('node:os');
    const l = os.loadavg();
    return l.some((x) => x > 0) ? ` (host load ${l.map((x) => x.toFixed(1)).join(' ')} on ${os.cpus().length} CPUs)` : '';
  } catch (_) { return ''; }
}
function describeExit(r) {
  // a timeout names the host's load: the naude smoke ran out its 120 s at load 110 in suite p146 (2026-12-13) and passed
  // alone at 16, so a reader must be able to tell a starved box from a hung child
  if (r && r.timedOut) return `TIMED OUT after ${Math.round((r.timeoutMs || 0) / 1000)}s and was SIGKILLed${hostLoad()}`;
  if (r && r.signal) return `killed by ${r.signal}`;
  return `exit ${r ? r.status : '?'}`;
}

// Shared argv contract for `clode build <product> [--out PATH]` and `clode bootstrap
// [--out PATH]`.
//
// THE PRODUCT IS NOT IN THE ARGV (phase 3a task 6). It is the second parameter —
// 'quaude' (default), 'naude', or 'clode' for the bootstrap builder — because the CLI
// takes it as a POSITIONAL that dispatch has already resolved against the table.
// What this buys, beyond vocabulary: `clode build quaude --naude` used to build a
// NAUDE (dispatch kept the explicit positional, then the flag it had also left in the
// argv won), and `--naude --self` had to be refused by hand as "different build
// targets". With one product parameter and no product flags, both are gone by
// construction — one is an unknown argument, the other cannot be expressed.
//
// Exported so clode-main.cjs can validate BEFORE deciding whether to fire
// the watch trigger: a build that will not happen (bad/unknown argv) must
// not phone home or write <cache>/clode/last-watch — see clode-main.cjs's
// build branch. Returns { naude, self, out } on success or { error } on a
// bad argv; never throws, never writes anywhere (pure parse).
// A TTY-only, in-place phase spinner for `clode build` — the build is discrete
// phases with no known total (extract → blobulate → smoke), so unlike `clode fetch claude`'s
// byte bar this is an animated phase LABEL, not a percentage. Mirrors
// clode-update's download progress: redraw with `\r … \x1b[K`, clear with the
// same. `active` should be `stderr.isTTY && !CLODE_VERBOSE` — piped/CI builds and
// the verbose firehose (which prints its own phase lines) render nothing. The
// interval is unref'd so it can never keep the process alive on an unexpected
// throw; every normal exit path calls done().
//
// `getTotals` (optional) is a live `() => composer.totals()` getter — the
// composed build's cumulative done/total across every step ANY component has
// declared a total for, so far. Most builder/worker steps have no natural
// denominator (fetch a template, sign, smoke) and never contribute one; when
// nothing has, `total` stays 0 and the spinner renders the bare label exactly
// as before. Once something has, the prefix is real work counted, not a fake
// percentage invented for the phase currently on screen.
function makePhaseSpinner(stderr, active, getTotals) {
  const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
  let iv = null, label = '', start = 0, frame = 0;
  // HOW LONG THE LOOP WAS STALLED IN EACH PHASE, measured whether or not anything is drawn: a stall is a frozen
  // spinner on a terminal ("Extracting bundle… (0.0s)" for minutes, NetBSD 2026-11-25), so it is measured where every
  // build runs, tests and CI included, and lands in the build trace beside the step timings.
  const TICK = 100;
  const stalls = [];
  let mon = null, last = 0, current = null;
  const watch = () => { const now = Date.now(); const gap = now - last - TICK; if (current && gap > current.maxStallMs) current.maxStallMs = gap; last = now; };
  const enter = (name) => {
    if (current && current.phase === name) return;
    // settle the OUTGOING phase first: a blocking call returns and the build moves straight to the next phase before
    // the timer can fire, so without this the stall belongs to no phase at all (the control run, 2026-11-26: a 14s
    // spawnSync extraction recorded 0ms)
    if (mon) watch();
    current = { phase: name, maxStallMs: 0 }; stalls.push(current);
    last = Date.now();
    if (!mon) { mon = setInterval(watch, TICK); if (mon.unref) mon.unref(); }
  };
  const draw = () => {
    const s = ((Date.now() - start) / 1000).toFixed(1);
    const t = getTotals && getTotals();
    const prefix = t && t.total > 0 ? `${t.done}/${t.total} ` : '';
    stderr.write(`\r${FRAMES[frame]} ${prefix}${label}… (${s}s)\x1b[K`);
    frame = (frame + 1) % FRAMES.length;
  };
  return {
    phase(next) {
      enter(next);
      if (!active) return;
      label = next; start = Date.now(); frame = 0;
      if (!iv) { iv = setInterval(draw, 100); if (iv && iv.unref) iv.unref(); }
      draw();
    },
    done() {
      if (mon) { watch(); clearInterval(mon); mon = null; }
      current = null;
      if (iv) { clearInterval(iv); iv = null; }
      if (active && label) stderr.write('\r\x1b[K');
      label = '';
    },
    // [{ phase, maxStallMs }]: the longest the loop went unserviced in each phase, in order
    stalls() { return stalls.map((s) => ({ ...s, maxStallMs: Math.max(0, Math.round(s.maxStallMs)) })); },
    // a whole line ABOVE the spinner, which then redraws under it (a bare write would be painted over)
    say(line) { this.above(`${line}\n`); },
    // any text, written above the spinner: its line is cleared first, and it is redrawn once a whole line is out
    above(text) {
      if (!(active && label)) return stderr.write(text);
      stderr.write(`\r\x1b[K${text}`);
      if (text.endsWith('\n')) draw();
      return true;
    },
  };
}

function parseBuildArgs(args, product) {
  // 'quaude' | 'naude' | 'clode' (the bootstrap builder). Defaulted so the many
  // in-process callers that only ever meant a quaude keep reading as they did.
  const kind = product || 'quaude';
  if (kind !== 'quaude' && kind !== 'naude' && kind !== 'clode') {
    return { error: `build: internal error: unknown product '${kind}'` };
  }
  const naude = kind === 'naude';
  const self = kind === 'clode';
  let out = null;
  let target = null;
  let listTargets = false;
  let keepGoing = false;
  // Every message names THIS command: `clode bootstrap` and `clode build` are
  // different verbs with different argv, and a message that named the wrong one
  // would be the very drift this phase is removing. ONE prefix, computed once, used by
  // EVERY message below — because the messages used to disagree: the usage line
  // branched on `self` while the --target no-value error hardcoded "build:" and
  // "clode build --list-targets", so `bootstrap --target` named the wrong verb two
  // lines under the comment forbidding exactly that.
  const verb = self ? 'bootstrap' : 'build';
  // HOW THE VERB IS TYPED comes from the surface table, not from a string here: `build`
  // is `clode build`, but `bootstrap` is `node scripts/stage0.mjs bootstrap` — there is
  // no `clode` that accepts it. A usage line naming an invocation nobody can run is the
  // same defect as one naming the wrong verb, and the table already had to answer this
  // question for --help, so it answers it once for both.
  const def = self ? CHECKOUT_ONLY_VERBS[verb] : SURFACE.verbs[verb];
  const cmd = `${(def && def.invocation) || 'clode'} ${verb}`;
  // The usage line names THIS command's WHOLE argv, --list-targets and --keep-going
  // included: bootstrap accepts both (they are parsed by this same loop, for every
  // product), and a flag that is accepted but undocumented is the same lie as a flag
  // that is documented but ignored. `bootstrap --list-targets` really does print the
  // target list; it now says so.
  const usage = self
    ? `usage: ${cmd} [--target Y|--list-targets|--keep-going] [--out PATH]`
    : `usage: ${cmd} [quaude|naude] [--target Y|--list-targets|--keep-going] [--out PATH]`;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--list-targets') { listTargets = true; }
    else if (args[i] === '--keep-going' || args[i] === '-k') { keepGoing = true; }
    else if (args[i] === '--out') {
      // A VALUE CHECK, not an `args[i] === '--out' && args[i + 1]` guard: without a
      // value that guard fell through to the unknown-argument branch and reported
      // `unknown argument '--out'` for a flag this parser plainly knows, while
      // --target right below it said the useful thing. Both now say it.
      if (!args[i + 1]) return { error: `${verb}: --out needs a path (${usage})` };
      out = args[++i];
    }
    else if (args[i] === '--target') {
      if (!args[i + 1]) return { error: `${verb}: --target needs a platform (see: ${cmd} --list-targets)` };
      target = args[++i];
    }
    else return { error: `${verb}: unknown argument '${args[i]}' (${usage})` };
  }
  // NO EXCLUSIVITY CHECK any more, and that is the point: "--self and --naude are
  // different build targets — pick one" existed because two flags could each name a
  // product. One product parameter cannot contradict itself. --target still composes
  // with every product: a naude cross-build resolves pinned NODEs for the target, and
  // quaude/clode cross-blobulate onto the target's engine template.
  return { naude, self, out, target, listTargets, keepGoing };
}

// Resolve the output basename for a quaude/bootstrap build (the naude branch names
// its own).
//   - Explicit --out is respected VERBATIM, with ONE exception: a `--target
//     windows-*` cross-build appends .exe IF MISSING (`--out quaude-windows-amd64`
//     → `quaude-windows-amd64.exe`) so the produced binary runs on Windows. The CI
//     builder legs now pass a windows asset name that ALREADY ends in .exe
//     (canonical-name.assetName appends it for windows), so: the cross path's
//     "if missing" guard leaves it alone (no double .exe), and a native windows
//     build's explicit --out is returned verbatim (preserving that .exe). Either
//     way the produced file, the upload, and attest/publish all agree on the one
//     `clode-<ver>-windows-<arch>.exe` name.
//   - The DEFAULT name (no --out) is quaude/clode-native, with .exe iff the build
//     is for windows — the TARGET when cross-building, else the host. A default
//     quaude name also carries the staged upstream bundle's version (bundleVersion),
//     so two builds made from two different Claude Code bundles are distinguishable
//     on disk (`quaude-2.1.251`, never bare `quaude` for two different bundles).
//     bootstrap has no bundleVersion by nature (no upstream bundle is staged) and
//     its name is unaffected. The suffix goes BEFORE .exe, never after — composing
//     the other way (`quaude.exe-2.1.251`) would produce a file Windows can't exec.
function resolveBuildOut({ out, target, self, hostPlatform, bundleVersion }) {
  if (out) {
    if (target && /^windows-/.test(target) && !/\.exe$/i.test(out)) return out + '.exe';
    return out;
  }
  const isWin = target ? /^windows-/.test(target) : hostPlatform === 'win32';
  const base = self ? 'clode-native' : 'quaude';
  const versioned = (!self && bundleVersion) ? `${base}-${bundleVersion}` : base;
  return versioned + (isWin ? '.exe' : '');
}

// The default GitHub release download root. Overridable via CLODE_RELEASE_BASE
// (forks / mirrors). No trailing slash.
const CLODE_RELEASE_BASE_DEFAULT = 'https://github.com/schmonz/clode/releases/download';

// The release download base for THIS clode's pack: the templates manifest and its
// engines are published as assets of this clode version's release (release.yml's
// templates-pack job). Ends with a slash so `<base><asset>` composes. Precedence:
// CLODE_TEMPLATES_BASEURL (an explicit base — offline mirror / a pinned release),
// else <CLODE_RELEASE_BASE>/v<version>/. Null when there is no version to key on.
function releaseBaseUrl(env, opts) {
  const explicit = env.CLODE_TEMPLATES_BASEURL;
  if (explicit) return explicit.endsWith('/') ? explicit : explicit + '/';
  const version = String(opts.version || '').replace(/^v/, '');
  if (!version) return null;
  const root = (env.CLODE_RELEASE_BASE || CLODE_RELEASE_BASE_DEFAULT).replace(/\/$/, '');
  return `${root}/v${version}/`;
}

// Default manifest fetch: WHATWG fetch -> text (a small JSON). Injectable via
// opts.fetchManifest.
async function defaultManifestFetch(url) {
  const r = await fetch(url);
  if (!r || !r.ok) throw new Error(`fetch ${url}: HTTP ${r ? r.status : '?'}`);
  return await r.text();
}

// Resolve the templates manifest AND the base URL its engines live under, for
// --list-targets / --target. Precedence:
//   1. CLODE_TEMPLATES_MANIFEST — a LOCAL manifest path (offline + tests); engines
//      come from CLODE_TEMPLATES_BASEURL (or a dir the caller pre-populated).
//   2. Otherwise fetch templates-<pin>.json from THIS clode version's release
//      (no env vars needed); engines come from that same release base.
// Returns { manifest, baseUrl }. Fails loud when it can neither read nor derive.
async function resolveManifest(opts) {
  const env = opts.env || process.env;
  const tpl = require('./clode-templates.cjs');
  const local = env.CLODE_TEMPLATES_MANIFEST;
  if (local) {
    return {
      manifest: tpl.parseManifest(require('node:fs').readFileSync(local, 'utf8')),
      baseUrl: env.CLODE_TEMPLATES_BASEURL || '',
    };
  }
  const pin = thisTjsPin(env, opts);
  if (!pin) throw new tpl.TemplatesError("cannot derive this clode's tjs pin — set CLODE_TJS_PIN, or CLODE_TEMPLATES_MANIFEST for an offline manifest");
  const base = releaseBaseUrl(env, opts);
  if (!base) throw new tpl.TemplatesError('cannot derive the release URL (no clode version) — set CLODE_TEMPLATES_MANIFEST or CLODE_TEMPLATES_BASEURL');
  const fetchManifest = opts.fetchManifest || defaultManifestFetch;
  let text;
  try { text = await fetchManifest(`${base}templates-${pin}.json`); }
  catch (e) { throw new tpl.TemplatesError(`fetch templates manifest for ${pin}: ${e.message}`); }
  return { manifest: tpl.parseManifest(text), baseUrl: base };
}

// Default engine fetch: WHATWG fetch (present under both host node and tjs) to a
// Buffer. An engine is ~7 MB, so buffering is fine here (unlike the ~240 MB
// provider, which streams). Injectable via opts.fetchEngine.
async function defaultEngineFetch(url) {
  const r = await fetch(url);
  if (!r || !r.ok) throw new Error(`fetch ${url}: HTTP ${r ? r.status : '?'}`);
  return Buffer.from(await r.arrayBuffer());
}

// This clode's own tjs pin, to gate an engine/manifest against a version mismatch.
// A blobulated clode bakes CLODE_TJS_PIN at build time; a dev checkout derives it from
// PINS.md (same "<ver>-<sha7>" shape the manifest uses, no leading v).
// The engine recipe THIS clode was built from, baked by scripts/build/build-clode-main.mjs
// exactly as the tjs pin is. Mirrors thisTjsPin's shape deliberately: env override
// first (for tests and for a dev checkout), then the baked constant, then compute
// it from the tree if one is present. Null when it genuinely cannot be known —
// callers must treat null as "cannot check", never as "matches".
function thisEngineRecipe(env, opts) {
  if (env.CLODE_ENGINE_RECIPE) return env.CLODE_ENGINE_RECIPE;
  if (typeof __CLODE_BAKED_ENGINE_RECIPE__ !== 'undefined' && __CLODE_BAKED_ENGINE_RECIPE__) {
    return __CLODE_BAKED_ENGINE_RECIPE__;
  }
  try {
    const root = path.resolve(opts.libexec || '.', '..');
    const script = path.join(root, 'scripts/engine-recipe.cjs');
    if (!require('node:fs').existsSync(script)) return null;
    return require('node:child_process')
      .execFileSync(process.execPath, [script], { encoding: 'utf8' }).trim() || null;
  } catch { return null; }
}

// THE UPSTREAM VERSION THIS CLODE WAS RELEASED WITH (UPSTREAM_PIN), baked into a built clode at build time
// (scripts/build/build-clode-main.mjs), read from the checkout otherwise. null when neither knows.
function builtForUpstream(libexecDir) {
  if (typeof __CLODE_BAKED_UPSTREAM_PIN__ !== 'undefined' && __CLODE_BAKED_UPSTREAM_PIN__) return __CLODE_BAKED_UPSTREAM_PIN__;
  return require('./upstream-pin.cjs').upstreamPin(path.resolve(libexecDir || __dirname, '..'));
}

// A BUILDER MEETING AN UPSTREAM NEWER THAN IT WAS RELEASED WITH says so, before the long extraction and again
// beside any failure. 2026-11-25: a NetBSD user's clode 0.20261125.1 (released with 2.1.330) met the 2.1.332 that
// `clode fetch claude` had just fetched, ran five minutes, and died on an internal dep-closure message with no hint
// that the cause was the version gap. PURE: two version strings in, one sentence or null out (null when either is
// unknown or not x.y.z, or when building is not newer).
function versionSkew(builtFor, building) {
  const parse = (v) => (/^(\d+)\.(\d+)\.(\d+)$/.exec(String(v || '')) || []).slice(1).map(Number);
  const a = parse(builtFor), b = parse(building);
  if (a.length !== 3 || b.length !== 3) return null;
  const newer = b[0] - a[0] || b[1] - a[1] || b[2] - a[2];
  if (newer <= 0) return null;
  return `this clode was released with Claude Code ${builtFor}; ${building} is newer than it has been tested with. `
    + `If the build fails, a newer clode may build it, or 'clode fetch claude ${builtFor}' gets the version this one knows.`;
}

function thisTjsPin(env, opts) {
  if (env.CLODE_TJS_PIN) return env.CLODE_TJS_PIN;
  // Baked into the bundle from PINS.md at build time (esbuild define), so a blobulated
  // clode with no PINS.md still knows its pin. Undefined in a raw dev checkout
  // (same guard shape as __CLODE_BUNDLE_VERSION__) -> fall through to PINS.md.
  if (typeof __CLODE_BAKED_TJS_PIN__ !== 'undefined' && __CLODE_BAKED_TJS_PIN__) return __CLODE_BAKED_TJS_PIN__;
  try {
    const root = path.resolve(opts.libexec || '.', '..');
    const pins = require('node:fs').readFileSync(path.join(root, 'engine/PINS.md'), 'utf8');
    const m = pins.match(/txiki\.js\s+v?([0-9.]+)\s+([0-9a-f]{7,})/i);
    if (m) return `${m[1]}-${m[2].slice(0, 7)}`;
  } catch { /* blobulated clode with no PINS.md must bake CLODE_TJS_PIN */ }
  return null;
}

// TARGET-MATCHED ASSEMBLY, ENFORCED. Bun constant-folds process.platform/arch into
// the bundle at CARVE time, so a quaude assembled from a foreign-carved provider
// believes it runs on that other OS -- and tells the user so. Found 2026-09-04 on
// darwin-arm64: `quaude doctor` reported `Platform: linux-x64`, because this box's
// pinned provider is a LINUX carve (the store was keyed by version alone, so a foreign
// carve sat happily at the pinned path -- fixed 2026-09-20) and the build accepted it
// without a word.
//
// Every other acceptance check passes on such a binary: --version matches, the PONG
// round-trip works, attest is ok, the smoke is green. Nothing else can see it, which
// is exactly why this belongs at the input rather than in a later gate.
//
// Compared in ONE vocabulary. providerPlatformOf answers in node's ('darwin'), targets
// speak canonical ('macos'), and comparing those raw is a guaranteed false negative --
// the failure mode this check exists to prevent, reintroduced in the check itself.
// canonOsFromNode is scripts/canonical-name.cjs's job, not a private map here. This
// WAS a private map (`CARVE_TO_CANON`), i.e. a third spelling of the one vocabulary
// living in the very check whose failure mode is a vocabulary mismatch.
//
// BUT A MISMATCH IS ONLY A DEFECT WHERE A MATCH IS POSSIBLE. Upstream carves for three
// OSes; clode targets twenty. On freebsd/openbsd/netbsd/dragonflybsd/haiku/illumos there
// is no same-OS carve to be had, so `wantOs !== gotOs` is not a mistake anyone made -- it
// is the documented output of clode's OWN fetch policy (clode-update's providerFor: "OSes
// upstream does not build fall back to linux-x64 (Unix-closest branches)"). Refusing it
// made the fetcher and the builder disagree about the same provider and made nine
// platforms unbuildable, with a remedy line ("Fetch a freebsd provider") naming something
// that cannot exist. So the gate asks providerFor itself, through upstreamCarvesOs -- one
// policy restated, never a second list of Bun's OSes free to drift from the first.
//
// Returns null when there is nothing to say, { refuse } when the build must stop, or
// { note } when the mismatch is unavoidable and the user should still hear about it.
//
// CLODE_ALLOW_FOREIGN_CARVE=1 is documented on the 'build' verb in cli-surface.cjs, NOT
// given a --flag (phase 3b, task 2): it disables a safety check rather than selecting a
// build input, and a discoverable flag would invite reaching for it to get past a build
// failure instead of fetching a matching provider. See cli-surface.cjs's comment on this
// entry for the full reasoning.
function carveVerdict({ naude, self, providerPlatform, target, hostPlatform, env }) {
  if (naude || self) return null;
  if (!providerPlatform || providerPlatform === 'unknown') return null;
  const { splitLeg, canonOsFromNode, nodeOsFromCanon } = require('../scripts/canonical-name.cjs');
  const wantOs = target ? (splitLeg(target) || {}).os : canonOsFromNode(hostPlatform);
  const gotOs = canonOsFromNode(providerPlatform);
  if (!wantOs || !gotOs || wantOs === gotOs) return null;
  const where = target ? ` (--target ${target})` : ' (this host)';
  if (!require('./clode-update.cjs').upstreamCarvesOs(nodeOsFromCanon(wantOs))) {
    return { note: `clode: build: upstream carves no ${wantOs} provider, so this build uses the `
      + `${gotOs} carve (Unix-closest branches) -- the same fallback clode fetch claude makes. `
      + `The quaude will report itself as ${gotOs} and take ${gotOs} platform branches at runtime.` };
  }
  // The env override is read only HERE, past the unavoidable case: a build that was never
  // going to be refused must not depend on it, or the nine platforms above would "pass"
  // for the wrong reason the day someone dropped the variable from CI.
  if (env.CLODE_ALLOW_FOREIGN_CARVE === '1') return null;
  return { refuse: `build: the provider is carved for ${gotOs}, but this build targets `
    + `${wantOs}${where}. `
    + 'Bun folds the platform into the bundle at carve time, so the result would '
    + 'report the wrong OS and take the wrong platform branches at runtime. Fetch a '
    + `${wantOs} provider (clode fetch claude), point CLODE_CLAUDE_BIN at one, or set `
    + 'CLODE_ALLOW_FOREIGN_CARVE=1 if you are deliberately testing this.' };
}

// clode build [--out PATH]. Returns the exit status (0 on success). Injectable
// bits (env/stderr/stdout) keep the unit-testable surface consistent with the
// sibling subcommand modules.
// Only checkout builds can consume a loose bundle. Load their graph
// dynamically so the shipped builder has no dependency on the source tree.
function verifyBundlePair(root, dir, main) {
  const graph = require(path.join(root, 'scripts', 'build', 'build-graph.cjs'));
  const saved = fs.readFileSync(path.join(dir, graph.BUNDLE_RECEIPT), 'utf8');
  if (saved !== graph.bundleReceipt(root, dir, { main })) throw new Error('bundle or input bytes changed');
}

function bootstrapBundle(root, libexec, override) {
  const declared = path.join(root, 'build', 'bundle', 'clode-main.bundle.cjs');
  const bundle = override || declared;
  const dir = path.dirname(bundle);
  const fix = 'run ./build.sh --only bundle.clode-main (scripts/build/build-clode-main.mjs)';
  if (!fs.existsSync(bundle)) throw new Error(`no esbuilt clode-main bundle at '${bundle}' (CLODE_MAIN_BUNDLE) — ${fix}`);
  // Operator-built pairs predate receipts. Preserve their explicit opt-in
  // and freshness gate. A missing receipt in the default tree is a miss.
  if (override && path.resolve(bundle) !== declared && !fs.existsSync(path.join(dir, 'bundle-inputs.json'))) {
    const stale = staleLibexecSource(bundle, libexec);
    if (stale) throw new Error(`${bundle} is older than libexec/${stale} — ${fix}`);
    const built = fs.statSync(bundle).mtimeMs;
    for (const pin of ['VERSION', 'UPSTREAM_PIN', 'engine/PINS.md']) {
      const input = path.join(root, pin);
      if (fs.existsSync(input) && fs.statSync(input).mtimeMs > built) {
        throw new Error(`stale bundle at ${bundle}: older than ${pin} — ${fix}`);
      }
    }
  } else {
    try { verifyBundlePair(root, dir, bundle); }
    catch (e) { throw new Error(`stale bundle at ${bundle}: ${e.message} — ${fix}`); }
  }
  return bundle;
}

// Legacy and operator-supplied bundles must postdate every libexec source.
// AppleDouble sidecars (this mount litters libexec/._*.cjs — see git-gc-fails-appledouble)
// are not sources, and their mtimes drift independently of the file they shadow, so they
// would make the gate cry wolf on a genuinely fresh bundle. Subdirectories count (libexec/node-shim/**: an edit to
// a shim module is an edit to what the bundle's product carries). Returns the first newer source's path relative
// to libexec, `/`-separated, or null.
function staleLibexecSource(bundle, libexec) {
  const bm = fs.statSync(bundle).mtimeMs;
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('._')) continue;
      const p = path.join(dir, e.name), r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { const hit = walk(p, r); if (hit) return hit; continue; }
      if (/\.(cjs|mjs|js)$/.test(e.name) && fs.statSync(p).mtimeMs > bm) return r;
    }
    return null;
  };
  return walk(libexec, '');
}

// THE BUILD'S OWN TJS HOME (ruling G33). Every tjs process the build starts (the blobulate worker, the attest, the
// product's smoke) creates its "home", $TJS_HOME or else ~/.tjs, before anything else runs (txiki's run-main), and the
// smoke's bundle writes localStorage.db and cookies.txt there. A build must not leave that in the user's home, so
// unless the caller chose a TJS_HOME the build hands its children one of its own, removed when the build ends.
async function clodeBuild(args, opts) {
  const base = opts.env || process.env;
  if (base.TJS_HOME) return clodeBuildIn(args, opts);
  const tjsHome = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-build-tjs-home-'));
  // set on the build's own env object, as the build already records CLODE_TARGET_TEMPLATE there: every step reads it,
  // including those that spawn with process.env directly (the CLI's env IS process.env)
  base.TJS_HOME = tjsHome;
  try { return await clodeBuildIn(args, opts); }
  finally {
    delete base.TJS_HOME;
    try { fs.rmSync(tjsHome, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

async function clodeBuildIn(args, opts) {
  const { here, version } = opts;
  const env = opts.env || process.env;
  // THE BUILD'S STDERR IS THE SPINNER'S: every line this build writes goes ABOVE a live spinner (spin.above), never
  // onto its line. A bare write glued itself to the spinner: "⠏ Extracting bundle… (292.7s)clode: build: upstream
  // carves no netbsd provider…", one 268-column line (scripts/probe/first-run.mjs on NetBSD, 2026-11-26), and there were 18
  // such writes. Only the spinner itself holds the raw stream.
  const rawStderr = opts.stderr || process.stderr;
  let spin = null;
  const stderr = { write: (s) => (spin ? spin.above(String(s)) : rawStderr.write(s)) };
  const stdout = opts.stdout || process.stdout;
  // The one spawn seam every build step goes through (the blobulate worker, the
  // smokes, and the naude build). Injectable so the naude wiring (and any
  // future step) is testable without spawning a real subprocess; defaults to
  // the module-level async `run`.
  const spawnRun = opts.run || run;
  const verbose = !!env.CLODE_VERBOSE;
  const clodeLog = (m) => { if (verbose) stderr.write(m + '\n'); };
  // ONE Composer for this build. The worker's lines land in it over the spawn
  // seam (composer.ingest('worker', line), below); the builder's OWN steps land
  // in it through `report`, its own Reporter — in-process and spawned
  // components go through the identical wire format, which is the whole point
  // (phase-2 design principle: a build system that composes needs components
  // that know their own steps). `report` is deliberately named steps only at
  // the point their total (if any) is actually known — see each call site.
  const composer = new Composer();
  const report = new Reporter({ emit: (line) => { composer.ingest('builder', line); } });
  // Progress spinner: TTY-only, and off under CLODE_VERBOSE (which prints its own
  // phase lines). phase()/done() are no-ops otherwise, so piped/CI builds are
  // byte-for-byte unchanged. done() is called before every terminal write. Its
  // data source is composer.totals(): once ANY step (builder or worker) has
  // declared a real total, the spinner shows real counts, not a fake percentage
  // for whatever label happens to be on screen.
  spin = makePhaseSpinner(rawStderr, !!rawStderr.isTTY && !verbose, () => composer.totals());
  // a failure after staging an upstream newer than this clode was released with repeats that, beside the failure
  let skewHint = null;
  const fail = (m) => {
    spin.done();
    stderr.write('clode: ' + m + '\n');
    if (skewHint && !String(m).includes(skewHint)) stderr.write(`clode: build: ${skewHint}\n`);
    return 1;
  };
  const notice = (m) => spin.say(m);
  const SCALE = timeoutScale(env);

  // -- argv: parsed ONCE for the whole subcommand, before either branch below
  // consumes it (parseBuildArgs below — the same function clode-main.cjs
  // calls to gate the watch trigger, so there is exactly one unknown-arg
  // contract, not two). The PRODUCT arrives as opts.product ('quaude' | 'naude' |
  // 'clode'), never in `args`: the CLI resolved the positional against the surface
  // table before calling. --naude used to short-circuit BEFORE this validation
  // existed, which meant an unknown flag after --naude was silently ignored,
  // --naude + --self silently picked one target and dropped the other, and
  // --out was forwarded to a stub that quietly dropped it too (build wrote to
  // build/<tag>/naude and exited 0 regardless of what the user asked for).
  const parsed = parseBuildArgs(args, opts.product);
  if (parsed.error) return fail(parsed.error);
  const { naude, self, out: parsedOut } = parsed;
  let out = parsedOut;

  // --list-targets / --target Y: the template-pack surface (spec:
  // 2026-07-25-universal-cross-build). The manifest is the source of truth for
  // which platforms clode can cross-build a quaude for. v1 reads a local manifest
  // via CLODE_TEMPLATES_MANIFEST (offline + tests); the fetch path lands next.
  const tpl = require('./clode-templates.cjs');
  if (parsed.listTargets) {
    let manifest;
    try { ({ manifest } = await resolveManifest(opts)); } catch (e) { return fail(e.message); }
    spin.done();
    for (const t of tpl.listTargets(manifest)) stdout.write(`${t.name}\t${t.tag}\n`);
    return 0;
  }
  if (parsed.target && !naude && env.CLODE_TARGET_TEMPLATE) {
    // An operator-supplied engine WINS over the published template. This branch
    // used to be unconditional and ended in `env.CLODE_TARGET_TEMPLATE = <the
    // downloaded one>`, silently discarding an explicitly-exported value — so
    // someone who built a correct engine for the target and pointed us at it got
    // the stale published one anyway, with no indication.
    //
    // That is not hypothetical: the shipped templates are all pinned
    // 26.6.0-1a230d3 (built 2026-07-27) and predate 906af8b, which made
    // FSS.stat surface uid/gid. Blobulating with one yields a Linux quaude that
    // cannot boot at all — the bundle's tmpdir-ownership guard is told uid 0 for
    // a directory owned by the user and refuses. With no way to override, there
    // was no way to build a working one from this host either.
    clodeLog(`clode: build --target ${parsed.target}: using operator engine ${path.basename(env.CLODE_TARGET_TEMPLATE)} (CLODE_TARGET_TEMPLATE set — not fetching the published template)`);
  } else if (parsed.target && !naude) {
    // Resolve the target's prebuilt engine (pin-checked, sha-verified, cached),
    // then hand it to the EXISTING compile-free cross-blobulate path as the foreign
    // base (CLODE_TARGET_TEMPLATE). No compiler on this host — the engine is data.
    // (naude + --target skips this entirely: a naude cross-build resolves pinned
    // NODEs, not a tjs engine template — see the naude branch below.)
    //
    // A REAL step this label was hiding entirely: today's build shows nothing
    // while this fetch runs. No natural denominator (a manifest lookup + one
    // Range-fetch, not N items), so it stays a label like sign/smoke below.
    spin.phase('Fetching template');
    report.plan([{ name: 'fetch-template' }]);
    report.start('fetch-template');
    let manifest, baseUrl;
    try { ({ manifest, baseUrl } = await resolveManifest(opts)); } catch (e) { return fail(e.message); }
    const entry = tpl.resolveTarget(manifest, parsed.target);
    if (!entry) return fail(`build: unknown target '${parsed.target}' (see: clode build --list-targets)`);
    let enginePath;
    try {
      enginePath = await tpl.obtainEngine(entry, {
        cacheDir: opts.templateCacheDir || path.join(clodeCacheDir(env), 'templates'),
        baseUrl,
        fetch: opts.fetchEngine || defaultEngineFetch,
        thisPin: thisTjsPin(env, opts),
        thisRecipe: thisEngineRecipe(env, opts),
        manifestPin: manifest.tjsPin,
        manifestRecipe: manifest.recipe,
        compression: manifest.compression,
        // schema 2: one published blob, this target is a byte slice of it.
        blob: manifest.blob,
        // CLODE_TEMPLATES_BLOB points at an already-downloaded blob, which turns
        // every engine into an fs.read() — the "clode dials out for nothing"
        // mode that pairs with CLODE_TEMPLATES_MANIFEST. Absent = Range-fetch.
        blobPath: opts.templatesBlob || env.CLODE_TEMPLATES_BLOB || null,
      });
    } catch (e) { return fail(e.message); }
    report.finish('fetch-template');
    env.CLODE_TARGET_TEMPLATE = enginePath;
    clodeLog(`clode: build --target ${parsed.target}: engine ${path.basename(enginePath)} -> cross-blobulate`);
    // fall through to the normal build+blobulate flow, which honors CLODE_TARGET_TEMPLATE.
  }

  // -- naude branch (Task 4): `clode build naude` bakes Claude Code into a
  // Node SEA instead of blobulating a quaude. It reuses the SAME resolve + extract
  // machinery as the quaude path to land the user's cli.cjs, then hands that
  // cli.cjs to scripts/build-naude.mjs (which runs the esbuild/postject SEA
  // pipeline — Node >= 24 hosts only) and RETURNS, never touching the blobulate.
  if (naude) {
    const vfs = globalThis.__quaudeVFS;
    const blobulatedBuilder = !!(vfs && vfs.manifest && vfs.manifest.role === 'builder');
    const ROOT = path.resolve(opts.libexec, '..');

    // -- blobulated-builder payload: a native clode ships NO checkout on disk, so
    // every real file a naude build touches is carried as an archive member —
    // the extractor + bun-shim (provider extraction), the ext-dep
    // node_modules/manifests (closure), the naude assembler (build-naude.mjs +
    // its platform-tag.cjs sibling), the prebuilt SEA bundle, and postject.
    // Materialize them FIRST, before anything reads from disk, and thread the
    // materialized libexec (`effLibexec`) through extraction + the gate.
    // Non-blobulated (a checkout) uses everything in place.
    let payloadDir = null;
    let stagedOutput;
    let extrasDir = null;   // the naude extras' private temp dir (below), removed with payloadDir
    if (blobulatedBuilder) {
      payloadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-naude-payload-'));
      materializeBlobPayload(vfs, payloadDir);
      clodeLog(`clode: build naude: materialized the blobulated payload -> ${payloadDir}`);
    }
    const assembleRoot = blobulatedBuilder ? payloadDir : ROOT;
    const effLibexec = blobulatedBuilder ? path.join(payloadDir, 'libexec') : opts.libexec;
    // A checkout must validate the prebuilt pair before staging. A native
    // builder carries the pair in its payload and needs no source tree.
    if (!blobulatedBuilder) {
      const naudeBundle = path.join(ROOT, 'build', 'bundle', 'naude-entry.bundle.cjs');
      if (fs.existsSync(path.join(ROOT, 'scripts', 'build', 'build-graph.cjs')) && fs.existsSync(naudeBundle)) {
        try { verifyBundlePair(ROOT, path.dirname(naudeBundle)); }
        catch (e) { return fail(`build naude: stale bundle at ${naudeBundle}: ${e.message} — run ./build.sh --only bundle.clode-main`); }
      } else {
        // Legacy layouts without the graph retain the source freshness check.
        const staleSrc = fs.existsSync(naudeBundle) && staleLibexecSource(naudeBundle, opts.libexec);
        if (staleSrc) return fail(`build naude: ${naudeBundle} is older than libexec/${staleSrc} — re-run node scripts/build/build-clode-main.mjs`);
      }
    }

    try {
      // -- CAN THIS BUILD HAPPEN AT ALL? Asked FIRST, because it is a pure lookup in
      // deps/clode/node-pin.json and the next step is not: staging a code-split bundle
      // means extracting and SCC-merging it, which is minutes of work (observed on a
      // cosmo .com, 2026-08-31 — a full re-extract of 2.1.251 followed by
      // "naude on cosmopolitan-x64 is not supported"). Nothing about "is there a pinned
      // Node for this platform" needs the bundle.
      //
      // This mirrors the quaude path, which refuses an unknown --target at resolveTarget
      // before any staging. naude already refused a non-Node --target, but only AFTER
      // staging, and never checked the HOST at all — because nobody types their host as a
      // target, so the one platform that can surprise you is your own. Both now happen here.
      const { targetToNode } = require('../scripts/canonical-name.cjs');
      const { pinnedNodeRefusal } = require('./clode-node.cjs');
      let nt = null, targetOs = opts.hostPlatform || process.platform;
      if (parsed.target) {
        nt = targetToNode(parsed.target);
        if (!nt) return fail(`build naude: '${parsed.target}' is not a Node platform — naude cannot target it; cross-build a quaude instead (clode build quaude --target ${parsed.target})`);
        targetOs = nt.platform;
      }
      // blob-gen runs on THIS host whatever the target is, so an unservable host is fatal
      // even for a cross-build; the target's own pin is checked right after.
      for (const [platform, arch] of [
        [opts.hostPlatform || process.platform, opts.hostArch || process.arch],
        ...(nt ? [[nt.platform, nt.arch]] : []),
      ]) {
        const refusal = pinnedNodeRefusal(platform, arch);
        if (refusal) return fail(`build naude: ${refusal}`);
      }

      // Resolve the local input before probing host tools for a default name
      // or creating the output directory. Extraction still waits for validation.
      const provider = resolveProvider(env, 'build naude');
      if (provider.error) return fail(provider.error);

      const naudeOut = out ? path.resolve(out) : seaBin(ROOT, 'naude', { version, target: parsed.target });
      stagedOutput = stageExecutable(naudeOut, targetOs);

      const postjectDir = blobulatedBuilder
        ? path.join(payloadDir, 'deps', 'clode', 'node_modules', 'postject')
        : path.join(ROOT, 'build', 'bundle', 'postject');
      try { (opts.stagePostject || stagePostject)(postjectDir); }
      catch (e) { return fail(`build naude: invalid postject, rebuild the builder: ${e.message}`); }

      // The same resolve+extract the quaude path runs (stageUpstreamCli). Done before
      // reaching OUT for a node (the provider is the cheap, local, primary input — a
      // missing one must fail before any network), but AFTER the pin-table check above,
      // which is cheaper still and can rule the whole build out.
      const staged = await stageUpstreamCli({
        env, libexec: effLibexec, verbose, provider, prefix: 'build naude', log: clodeLog, notice,
      });
      if (staged.error) return fail(staged.error);
      skewHint = staged.skew;
      const { stageDir, cliPath } = staged;

      // -- the pinned Node naude embeds. clode carries NO Node, ever (not baked,
      // not a fallback): the naude engine is a sha-verified pinned Node fetched
      // on demand into a versioned store (idempotent — cached after first
      // fetch), which is exactly what lets the SHIPPED clode-native (running
      // under tjs, with no host node on disk) assemble a naude. Injectable
      // (opts.ensureNode) so the wiring is testable without network — see below
      // for the native-vs-cross role split.
      const ensureNode = opts.ensureNode || ensurePinnedNode;
      // nt / targetOs were resolved above, before staging — see the CAN THIS BUILD HAPPEN
      // AT ALL block. Both platforms are known-servable by the time we get here, so a
      // throw from ensureNode below is a FETCH failure (network, checksum), never an
      // unsupported platform.
      let blobgenNode, embedNode;
      try {
        // blob-gen always runs on THIS host's arch (it executes
        // --experimental-sea-config); embed must be the TARGET's node
        // (postject injects its bytes into the output) — native build (no
        // --target): one node, both roles, unchanged from before this task.
        blobgenNode = await ensureNode({ env, log: clodeLog, platform: process.platform, arch: process.arch });
        embedNode = nt ? await ensureNode({ env, log: clodeLog, platform: nt.platform, arch: nt.arch }) : blobgenNode;
      } catch (e) {
        return fail(`build naude: could not get the pinned node(s) — the first cross-build needs network; run \`clode fetch node\` while online, then retry: ${(e && e.message) || e}`);
      }

      // -- off-Mac darwin signing (Task 4): a darwin-target build has no
      // `codesign` on a non-darwin HOST, so it needs rcodesign (apple-codesign)
      // instead. `hostPlatform` is injectable (opts.hostPlatform) so this stays
      // testable without the test process's own process.platform standing in
      // for a fixture — same shape as opts.ensureNode. Fetched keyed by the
      // HOST's platform/arch (rcodesign RUNS where the build runs, signing an
      // output for elsewhere), via `nt` (already resolved above, and already
      // null for a native build/non-Node target) rather than re-deriving
      // targetToNode(parsed.target) — parsed.target may be undefined here, and
      // targetToNode(undefined) throws. A darwin host or a non-darwin target
      // needs no signer at all: system `codesign` handles the former, nothing
      // needs signing for the latter.
      const hostPlatform = opts.hostPlatform || process.platform;
      let signerBin = null;
      if (nt && nt.platform === 'darwin' && hostPlatform !== 'darwin') {
        const ensureRcodesign = opts.ensureRcodesign || require('./clode-rcodesign.cjs').ensureRcodesign;
        try {
          signerBin = await ensureRcodesign({ env, log: clodeLog, platform: hostPlatform, arch: process.arch });
        } catch (e) {
          return fail(`build naude: could not get rcodesign — first off-Mac sign needs network — run \`clode fetch node\` while online, then retry: ${(e && e.message) || e}`);
        }
      }

      const bundlePath = blobulatedBuilder
        ? path.join(payloadDir, 'naude-entry.bundle.cjs')
        : path.join(ROOT, 'build', 'bundle', 'naude-entry.bundle.cjs');
      const nmDir = blobulatedBuilder
        ? path.join(payloadDir, 'node_modules')
        : resolveClaudeNmDir({ libexec: effLibexec, here, verbose, env, ROOT });

      // -- dep-closure DRIFT gate (see the full rationale on assertNoUnknownBareSpecifiers,
      // above): naude embeds the same Claude Code bundle and the same ext-dep
      // closure as quaude, so it needs the same protection against a package the
      // bundle references but the seed list never learned about. Computed fresh
      // here — this branch returns before reaching the quaude/bootstrap shared
      // block's own closure computation. Sources of truth follow assembleRoot/
      // effLibexec (the materialized payload under a blobulated builder, the checkout
      // otherwise).
      // `closureVersions` is filled as a side effect of the walk — it is what turns the
      // bare names into the name@version BOM the naude manifest carries, exactly as the
      // quaude path does. Without it a naude's manifest could say WHICH bundle it baked
      // but not WHAT was embedded alongside it.
      let naudeBom = [];
      try {
        const pkgJsonPath = path.join(assembleRoot, 'deps', 'claude', 'package.json');
        const closureVersions = new Map();
        const extDeps = computeDepClosure(nmDir, readDirectDeps(pkgJsonPath), { versions: closureVersions });
        assertNoUnknownBareSpecifiers(
          [cliPath, path.join(stageDir, 'bun-shim.cjs')], extDeps, effLibexec, { env, scanned: staged.scanned });
        naudeBom = extDeps.map((name) => `${name}@${closureVersions.get(name)}`);
      } catch (e) {
        return fail(`build naude: ${(e && e.message) || e}`);
      }

      // -- what a naude must be able to say about ITSELF (--clode-attest). These are the
      // same facts the quaude manifest records, and every one of them is already resolved
      // here: which clode built it, which upstream bundle it bakes, and — the one with no
      // structural excuse for being absent — WHICH PLATFORM'S Claude Code is inside it.
      // Bun constant-folds process.platform at carve time, so a darwin target built from a
      // linux carve has upstream's whole macOS credential store dead-coded away; that is
      // the artifact that shipped on 2026-08-27 unable to read the login Keychain, and
      // until now a naude could not be asked at all. 'unknown' (never absent) when the
      // container cannot be named — the same word the extract cache key uses, so "we could
      // not tell" stays distinguishable from "nobody recorded it".
      // Passed as a FILE, not argv: the BOM is unbounded in length, and a temp JSON is the
      // same shape quaude's blobulate worker already takes its node-side fields in.
      const naudeExtras = {
        clodeVersion: version,
        bundleVersion: staged.key,
        providerPlatform: staged.providerPlatform || 'unknown',
        bom: naudeBom,
        engineVersion: require('./clode-node.cjs').PINNED_VERSION,
        // Decided here for the same reason as quaude's: build-time.cjs is not in a blobulated
        // builder's naude payload, so build-naude.mjs takes the answer rather than asking.
        builtAt: require('./build-time.cjs').buildTimestamp(),
      };
      // In a directory of its own (mkdtemp: not a predictable name in a shared /tmp), removed in the finally below.
      // It was clode-naude-extras-<pid>.json in os.tmpdir(), never removed: one left behind per naude build.
      extrasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-naude-extras-'));
      const extrasPath = path.join(extrasDir, 'extras.json');
      fs.writeFileSync(extrasPath, JSON.stringify(naudeExtras));

      clodeLog(`clode: build naude: building the Node SEA from ${cliPath} under ${blobgenNode} (embed: ${embedNode}) ...`);
      // -- BLOBULATE, the postject mechanism (clode-blobulate.cjs): the payload is
      // injected into the pinned Node's SEA section rather than appended as a
      // trailer, by scripts/build-naude.mjs under the blob-gen node. A separate
      // spawn seam (opts.spawnRun) from this function's shared spawnRun: the naude
      // wiring tests need to capture the assembler's argv without also stubbing
      // every OTHER spawn in the build (the smoke below keeps using the shared
      // seam). 10 minutes — esbuild + blob-gen + inject + sign, no bytecode
      // compile, so nothing here approaches the trailer path's budget.
      const b = await blobulate({
        mechanism: 'postject',
        spawnRun: opts.spawnRun || spawnRun,
        assembleRoot,
        postjectDir,
        blobgenNode,
        embedNode,
        targetOs,
        cli: cliPath,
        bundle: bundlePath,
        nmDir,
        extrasPath,
        signerBin,
        out: stagedOutput.file,
        env,
        timeout: 600000 * SCALE,
      });
      if (!b.ok) {
        return fail(`build naude: build-naude failed (${describeExit(b.result)}):\n${b.result.stdout}${b.result.stderr}`);
      }
      if (b.result.stdout) clodeLog(b.result.stdout.trimEnd());

      // The assembler already booted native candidates with --version.
      // Keep them private through the PONG and member-verification gates.
      // A foreign executable can only be exercised on its target.
      if (!parsed.target) {
        const smokeTargetFn = opts.smokeTarget || smokeTarget;
        const naudeWork = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-naude-smoke-'));
        try {
          clodeLog('clode: build naude: smoke -p against the canned Messages mock ...');
          const smoke = await smokeTargetFn(stagedOutput.file, {
            spawnRun,
            env: { ...env, NAUDE_CACHE: path.join(naudeWork, 'cache') },
            cwd: naudeWork,
            timeout: 120000 * SCALE,
          });
          if (!smoke.ok) {
            stderr.write('clode: build naude: SMOKE FAILED — the built naude did not complete the mock round-trip\n');
            stderr.write(`clode: build naude: ${smoke.how} posted=${smoke.posted} stdout:\n${smoke.stdout}\nstderr:\n${smoke.stderr}\n`);
            return 1;
          }
          // -- attest: the SAME gate, the SAME flag, the SAME verdict string the quaude path
          // greps (attestTarget). A naude used to ship with no self-verification of any kind:
          // its only per-target check was build-naude.mjs's stripped-node/SIGSEGV diagnostic,
          // which proves the binary BOOTS and nothing about whether its payload is intact.
          const attestFn = opts.attestTarget || attestTarget;
          const naudeAttest = await attestFn(stagedOutput.file, {
            spawnRun,
            env: { ...env, NAUDE_CACHE: path.join(naudeWork, 'cache') },
            cwd: naudeWork,
            timeout: 120000 * SCALE,
          });
          if (!naudeAttest.ok) {
            stderr.write(`clode: build naude: ATTEST FAILED (${describeExit(naudeAttest)}):\n${naudeAttest.stdout}\n${naudeAttest.stderr}\n`);
            return 1;
          }
        } finally {
          try { fs.rmSync(naudeWork, { recursive: true, force: true }); } catch { /* best effort */ }
        }
      }
      await stagedOutput.publish();
      if (parsed.target) {
        stdout.write(`clode: cross-built naude for ${parsed.target} (attest-only — run it on the target)\n`);
        stdout.write(`clode: naude -> ${naudeOut}\n`);
        return 0;
      }
      stdout.write('clode: built naude (Node SEA with Claude Code baked in)\n');
      stdout.write(`clode: smoke: PONG round-trip ok, attest ok — run '${naudeOut}' to use it\n`);
      return 0;
    } catch (e) {
      return fail(`build naude: ${e.message}`);
    } finally {
      if (payloadDir) { try { fs.rmSync(payloadDir, { recursive: true, force: true }); } catch { /* best effort */ } }
      if (extrasDir) { try { fs.rmSync(extrasDir, { recursive: true, force: true }); } catch { /* best effort */ } }
      stagedOutput?.cleanup(message => stderr.write(`clode: ${message}\n`));
    }
  }

  // naude/self/out were already parsed + validated above (shared with the
  // naude branch, which returned before reaching here). A windows target's
  // output always ends in .exe — default OR explicit --out (see resolveBuildOut).
  // The FINAL resolveBuildOut call (which needs bundleVersion) is deferred to just
  // after staging, below — `out` stays the raw --out string (or null) until then.

  const ROOT = path.resolve(opts.libexec, '..');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-build-'));
  // Hoisted out of the try block below (not `let`-declared inside it) so the
  // trace-log append in `finally` can read the bundle version this build
  // actually staged — undefined for bootstrap, exactly like the manifest's own
  // bundleVersion field.
  let bundleVersion;
  try {
    // -- blobulated-builder payload: when `build` runs under a blobulated NATIVE clode
    // (the bootstrap mounted the builder-role VFS), the blobulate inputs are archive
    // members, but the worker is a template-tjs SUBPROCESS that needs real
    // files — materialize libexec + node-shim + node_modules to disk once.
    let libexec = opts.libexec;
    let nmDir = null;
    const vfs = globalThis.__quaudeVFS;
    if (vfs && vfs.manifest && vfs.manifest.role === 'builder') {
      // Materialize the builder-role members to disk (the blobulate WORKER is a
      // template-tjs subprocess that needs real files). Shared with the naude
      // branch's own materialization above — one member-name -> on-disk-home
      // map (materializeBlobPayload); this target uses libexec + node_modules +
      // deps/claude (the naude-only members it also lands are unused here).
      const mat = path.join(work, 'payload');
      materializeBlobPayload(vfs, mat);
      libexec = path.join(mat, 'libexec');
      nmDir = path.join(mat, 'node_modules');
      clodeLog(`clode: build: materialized the blobulated payload -> ${mat}`);
    }
    // ROOT/deps/claude/package.json is the ext-dep closure's source of truth
    // (readDirectDeps below) — Claude Code's runtime deps (buffer, ws, yaml,
    // ...), not clode's own (clode has none; see deps/claude/package.json's
    // description). `libexec` is the local var above — REASSIGNED to
    // mat/libexec under a blobulated builder — so this always points at the tree
    // that actually has the manifest on disk (mat under a blobulated builder, the
    // real checkout otherwise), unlike the `ROOT` const above (which is fixed
    // to opts.libexec's parent and stays virtual under a blobulated builder).
    const pkgJsonPath = path.join(path.dirname(libexec), 'deps', 'claude', 'package.json');
    // Same tree as pkgJsonPath, same reasoning: the lockfile gate's source of
    // truth (assertClosureMatchesLockfile below) — mat/deps/claude/package-lock.json
    // under a blobulated builder (materialized above), the real checkout otherwise.
    const lockfilePath = path.join(path.dirname(libexec), 'deps', 'claude', 'package-lock.json');

    // -- template resolution: an explicit CLODE_TJS wins (and must exist —
    // fail loud, never fall through a typo); then the EMBEDDED pristine
    // template a builder-role blobulate carries (Q2 Decision 2 — the shipped
    // builder needs nothing on disk); then the pinned tjs this repo builds
    // (scripts/build-tjs.cjs).
    let template = env.CLODE_TJS || null;
    // WHICH resolution produced it. The capability gate below has to be able to say
    // "this engine, chosen this way" — a refusal that names only a path leaves the
    // reader guessing whether they set CLODE_TJS, inherited an embedded one, or got
    // the default. Default resolution is the case that cost two agents a chase.
    let templateWhy = template ? 'CLODE_TJS' : null;
    if (!template && vfs && vfs.manifest && vfs.manifest.role === 'builder' && vfs.files.get('template/tjs')) {
      // The embedded template is materialized to disk and spawned as the blobulate
      // WORKER. On Windows name it .exe so CreateProcess execs the PE
      // unambiguously (a bare extension-less name is fragile). POSIX unchanged.
      template = path.join(work, process.platform === 'win32' ? 'template-tjs.exe' : 'template-tjs');
      fs.writeFileSync(template, Buffer.from(vfs.files.get('template/tjs')));
      fs.chmodSync(template, 0o755);
      // Verify the materialized bytes against the manifest BEFORE exec'ing
      // them: a truncated or corrupted write shows up as a bare exit-127
      // spawn failure with no output (matrix openbsd leg, dispatch #8
      // 2026-07-10) — this converts that into a precise loud error.
      const want = vfs.manifest.template || {};
      const got = fs.statSync(template).size;
      if (want.len && got !== want.len) {
        return fail(`build: embedded template materialized ${got} bytes; manifest says ${want.len} (shim fs write fault?)`);
      }
      if (want.sha256 && sha256File(template) !== want.sha256) {
        return fail('build: embedded template sha256 mismatch after materialization (shim fs write fault?)');
      }
      if (process.platform === 'darwin') {
        // Same discipline as the blobulate copy below: a materialized Mach-O may
        // need its ad-hoc signature refreshed before it can exec. On old macOS
        // a fat template can't be signed — thin-to-host-and-retry (see helper).
        const r = await codesignAdHoc(template, { log: clodeLog });
        if (!r.ok) return fail(`build: codesign of the embedded template failed:\n${r.error}`);
      }
      clodeLog(`clode: build: using the embedded tjs template -> ${template}`);
      templateWhy = 'the embedded builder template';
    }
    if (!template) { template = tjsBin(ROOT); templateWhy = 'default resolution (the checkout engine)'; }
    if (!fs.existsSync(template)) {
      return fail(`build: no tjs template at '${template}' (run scripts/build-tjs.cjs, or set CLODE_TJS)`);
    }
    // CROSS-BLOBULATE (cross-blobulate design, prereq 3): CLODE_TARGET_TEMPLATE names a
    // FOREIGN-platform tjs to receive the trailer, while the worker still runs
    // under the host `template` (CLODE_TJS). Sound because canonical-LE makes
    // the compiled bytecode endian-portable and the pinned quickjs-ng gives
    // both engines the same BC_VERSION/fingerprint (attest records both). The
    // host cannot exec the foreign output, so codesign + the PONG/attest smoke
    // are skipped — the target's own oracle (its VM/hardware) proves it.
    const crossTarget = env.CLODE_TARGET_TEMPLATE || null;
    if (crossTarget && !fs.existsSync(crossTarget)) {
      return fail(`build: no CLODE_TARGET_TEMPLATE at '${crossTarget}'`);
    }
    const baseTemplate = crossTarget || template;

    // ENGINE ABI GATE. The shim reads fs/os constants from the engine and refuses
    // to guess (libexec/node-shim/internal/engine-constants.cjs). An engine that
    // predates that patch cannot supply them, so blobulating one produces a quaude that
    // dies on first require('fs') — on the TARGET, long after this host called the
    // build a success. Check here instead, at the one point every blobulate passes
    // through, host and cross alike.
    //
    // This is also the tripwire the stale-template problem always needed: the
    // published templates shipped a Linux quaude that was DOA, and nothing objected
    // at build time. Sniffing the binary was rejected before because probing for
    // "uid"/"gid" gave false confidence (libc contains those strings anyway) — so
    // the engine now carries a token that CANNOT appear by accident, which is what
    // makes reading it honest for a foreign binary this host cannot execute.
    {
      const required = (() => {
        // One source of truth: the number the shim itself enforces.
        //
        // Read it through `libexec`, NOT __dirname. Under a blobulated NATIVE clode this
        // file is esbuilt into the clode-main bundle, so __dirname is the archive
        // root and the join lands on '/quaude/node-shim/internal/engine-constants.cjs'
        // — which is a member NAME, not a path the bundle's fs can open, so the very
        // first `clode build` under a blobulated builder died with ENOENT on it. `libexec`
        // already points at the materialized payload in that case (set above, from
        // materializeBlobPayload, which lands node-shim/ under <mat>/libexec/), and
        // at the repo's libexec/ otherwise — the same two-case path every other blobulate
        // input here is read through.
        const shimSrc = fs.readFileSync(
          path.join(libexec, 'node-shim/internal/engine-constants.cjs'), 'utf8');
        const m = shimSrc.match(/const REQUIRED_ABI = (\d+);/);
        if (!m) throw new Error('cannot read REQUIRED_ABI from node-shim/internal/engine-constants.cjs');
        return Number(m[1]);
      })();
      const buf = fs.readFileSync(baseTemplate);
      const found = [];
      const needle = Buffer.from('clode-constants-abi:');
      for (let i = buf.indexOf(needle); i !== -1; i = buf.indexOf(needle, i + 1)) {
        const n = parseInt(buf.subarray(i + needle.length, i + needle.length + 8).toString('latin1'), 10);
        if (Number.isFinite(n)) found.push(n);
      }
      const abi = found.length ? Math.max(...found) : null;
      if (abi === null) {
        return fail(
          `build: engine '${path.basename(baseTemplate)}' predates the constants ABI and cannot report its own `
          + `fs/os constants. A quaude blobulated from it dies on first require('fs') ON THE TARGET. `
          + `Rebuild it (node scripts/build-tjs.cjs) or point CLODE_TARGET_TEMPLATE at a current engine. `
          + `Published templates built before 2026-08-21 are all in this state.`);
      }
      if (abi < required) {
        return fail(
          `build: engine '${path.basename(baseTemplate)}' reports constants ABI ${abi}, but this clode requires `
          + `${required}. Rebuild the engine from current sources.`);
      }
    }

    // ENGINE CAPABILITY GATE. The ABI gate above asks the TARGET engine one question
    // ("can you report your own fs/os constants?"); this asks the HOST engine the rest of
    // them. They are two halves of one door, and a door that validates one input and not
    // the others is a door with a hole in it (spec 2026-09-14 phase 4, §7.2).
    //
    // WHAT WENT WRONG WITHOUT IT. Default template resolution can land on an engine built
    // before a binding the build now requires — `tjs.engine.moduleMeta`, 2026-08-29. The
    // build then ran for minutes and died inside extraction, either as
    // `graph-meta: this engine does not report moduleMeta` (the symptom, not the cause) or,
    // when the stale engine merely exits 0 without writing anything, as a bare
    // `ENOENT: ... .graph-meta.json`. TWO SEPARATE AGENTS chased it as an upstream bug.
    //
    // WHY `template` AND NOT `baseTemplate`. baseTemplate is the engine the output RUNS on,
    // which on a cross-blobulate this host cannot execute — that is the ABI gate's job, and
    // why it reads a token out of the bytes. `template` is the engine that COMPILES: it runs
    // the blobulate worker and (under node) answers graph-meta. It is a host binary, so it
    // can simply be ASKED, which is honest in a way sniffing never is — the moduleMeta C
    // half is present in the binary even on engines that lack the JS binding onto it, so a
    // string scan for it would report a confident false PASS. Exactly the "uid/gid in libc"
    // trap the ABI gate's comment records rejecting.
    //
    // ONE LIST. The bindings come from scripts/build/engine-api-floor.cjs, the same list
    // build-tjs.cjs's post-build smoke, build-leg's host-exec smoke, the guest bake and
    // scripts/build/bootstrap-engine.sh's acceptance all generate their check from. A second
    // notion of "capable enough" here is the disease that produced the first one.
    {
      const { engineFloorCheckJs, OK_TOKEN } = require('../scripts/build/engine-api-floor.cjs');
      const probe = spawnSync(template, ['eval', engineFloorCheckJs()], { encoding: 'utf8', maxBuffer: 1 << 20 });
      const said = `${probe.stdout || ''}${probe.stderr || ''}`;
      if (probe.error) {
        // NEVER LAUNCHED — a permission bit, ENOEXEC, a Windows stand-in. That says nothing
        // about the engine's CAPABILITIES, which is the only thing this gate is competent to
        // judge, and the build hits the same wall a few steps later with its own message.
        // So it defers — LOUDLY, on stderr, not by silently doing nothing (the shape of the
        // ~15 gates in this repo that turned out unable to fail). Same posture as
        // scripts/build/bootstrap-engine.sh's DEFERRED note on a cross slice.
        stderr.write(`clode: build: NOT probing the engine API floor — could not launch `
          + `${template} (${probe.error.code || probe.error.message}). Deferred to the first `
          + `step that actually runs it.\n`);
      } else {
        const ok = probe.status === 0 && said.includes(OK_TOKEN);
        if (!ok) {
          const missing = (said.match(/MISSING-ENGINE-API: (.*)/) || [])[1]
            || said.trim().split('\n').pop() || `(the probe printed nothing; exit ${probe.status})`;
          return fail(
            `build: engine '${path.basename(template)}' does not meet this clode's engine API floor.\n`
            + `  missing: ${missing}\n`
            + `  engine:  ${template}\n`
            + `  chosen:  ${templateWhy}\n`
            + `  This engine COMPILES the bundle. Without those bindings the build proceeds and `
            + `dies minutes later inside extraction, naming the symptom instead of this.\n`
            + `  Rebuild it from this tree (node scripts/build-tjs.cjs), or point CLODE_TJS at an `
            + `engine that was.`);
        }
      }
    }

    // -- payload staging: the upstream Claude Code bundle (default), or the
    // esbuilt clode-main bundle (bootstrap). No natural denominator (one bundle
    // staged, not N items) — a label, like fetch-template/sign/smoke.
    spin.phase('Extracting bundle');
    report.plan([{ name: 'extract' }]);
    report.start('extract');
    let stageDir, key, providerPlatform, scanned = null;
    if (self) {
      let bundle;
      try { bundle = bootstrapBundle(ROOT, libexec, env.CLODE_MAIN_BUNDLE); }
      catch (e) { return fail('bootstrap: ' + e.message); }
      stageDir = path.join(work, 'stage');
      fs.mkdirSync(stageDir, { recursive: true });
      fs.copyFileSync(bundle, path.join(stageDir, 'clode-main.bundle.cjs'));
      // Sibling bundle from the same build-clode-main.mjs run: the naude entry
      // point, pre-esbuilt off the user path (Task 4). Carried alongside
      // clode-main.bundle.cjs so the blobulate worker (quaude-blobulate.js) can ship it
      // as a builder-role member too. The stale-bundle gate above already
      // guarantees clode-main.bundle.cjs's freshness; since both bundles come
      // from the same script run, no separate freshness gate is needed here.
      fs.copyFileSync(path.join(path.dirname(bundle), 'naude-entry.bundle.cjs'), path.join(stageDir, 'naude-entry.bundle.cjs'));
      stagePostject(path.join(path.dirname(bundle), 'postject'), path.join(stageDir, 'postject'));
      clodeLog(`clode: build: staging builder bundle ${bundle} ...`);
    } else {
      // Upstream bundle: resolve + extract + hook via the existing machinery —
      // `libexec` here is the possibly-materialized one (a blobulated builder rebinds
      // it above), which is why stageUpstreamCli takes it as an argument.
      const staged = await stageUpstreamCli({ env, libexec, verbose, prefix: 'build', log: clodeLog, notice });
      if (staged.error) return fail(staged.error);
      skewHint = staged.skew;
      key = staged.key;
      bundleVersion = key;
      stageDir = staged.stageDir;
      providerPlatform = staged.providerPlatform;
      scanned = staged.scanned;
    }

    // Resolve the FINAL output path now, not at the top of this function: a
    // default quaude name needs bundleVersion (just staged, above), which isn't
    // known until here — the manifest's own bundleVersion field is assigned in
    // the very same branch. Deferring costs nothing: nothing between the old
    // resolution point and here ever read `out` as a path (template resolution,
    // the ABI gate, and the staging above all leave it untouched), so this is a
    // straight move, not a rename-after-write. self/bootstrap never reaches the
    // `else` above, so its bundleVersion stays undefined — resolveBuildOut only
    // appends a version for a quaude (self: false), never for bootstrap.
    out = path.resolve(resolveBuildOut({ out, target: parsed.target, self, hostPlatform: process.platform, bundleVersion }));

    // TARGET-MATCHED ASSEMBLY, ENFORCED — see carveVerdict() at module scope for the
    // whole argument. Two outcomes reach the user: a refusal, and a NOTE for the case
    // where a foreign carve is the only carve this OS can have.
    {
      const v = carveVerdict({
        naude, self, providerPlatform, target: parsed.target,
        hostPlatform: process.platform, env,
      });
      if (v && v.refuse) return fail(v.refuse);
      // Unconditional, not clodeLog: providerFor logs the same fact when it CHOOSES the
      // linux carve ("LOGGED, never silently"), and a build that silently disagreed with
      // the gate's own premise is what shipped the 2026-08-27 defect.
      if (v && v.note) stderr.write(v.note + '\n');
    }
    report.finish('extract');

    // -- ext-dep closure (both roles: quaude requires them at runtime; the
    // builder ships them as the member INPUTS for the quaude it will blobulate).
    // Already materialized from the payload under a blobulated builder; otherwise
    // ensureDeps installs into the deps store unless the deps ship beside
    // this checkout (deps/claude/node_modules — Claude Code's deps, not
    // clode's own; repo/npm layout).
    //
    // A REAL step 'Extracting bundle' was hiding: resolving + walking the
    // ext-dep closure is separate work from staging the bundle above, and
    // unlike that step it DOES have a natural denominator — the package
    // count — known only once the walk (computeDepClosure) actually
    // finishes, same "declare once truly known" rule quaude-blobulate.js's own
    // 'compile'/'assets' steps follow (see its comment on why 'merge' alone
    // is planned up front and the rest waits).
    spin.phase('Resolving dependencies');
    if (!nmDir) {
      try {
        nmDir = resolveClaudeNmDir({ libexec, here, verbose, env, ROOT });
      } catch (e) {
        return fail(`build: ${(e && e.message) || e}`);
      }
    }

    // The closure travels to the blobulate worker as DATA (extras.json below), not
    // code: quaude-blobulate.js runs under tjs and cannot require() a shared node
    // module to recompute this itself. Computed HONESTLY from package.json's
    // `dependencies` + their transitive closure (readDirectDeps/
    // computeDepClosure, above) — this used to be a second, independently
    // hand-maintained list living in quaude-blobulate.js that silently rotted
    // whenever package.json's dependencies changed without a matching edit
    // there (duplication audit §1).
    // closureVersions is filled as a side effect of the walk (name -> the
    // version each package's OWN package.json declares) — it feeds BOTH the
    // lockfile gate and the manifest BOM below, off one read pass.
    let extDeps;
    const closureVersions = new Map();
    try {
      extDeps = computeDepClosure(nmDir, readDirectDeps(pkgJsonPath), { versions: closureVersions });
    } catch (e) {
      return fail(`build: ${(e && e.message) || e}`);
    }
    // Declared+finished together, immediately after the count is known: the
    // walk itself is one synchronous call, not an iterative loop this file
    // could report progress() through — same shape as quaude-blobulate.js's
    // 'assets' step (a count with no live increments in between).
    report.plan([{ name: 'resolve-deps', total: extDeps.length }]);
    report.start('resolve-deps');
    report.finish('resolve-deps', extDeps.length);

    // Another REAL step 'Extracting bundle' was hiding: two closure-trust gates
    // that run AFTER resolve-deps, BEFORE anything gets signed. No natural
    // denominator (pass/fail checks, not N items) — a label.
    spin.phase('Verifying dependencies');
    report.plan([{ name: 'verify' }]);
    report.start('verify');
    // -- dep-closure DRIFT gate (see assertNoUnknownBareSpecifiers's comment,
    // above, for the full rationale): quaude only — bootstrap ships clode's OWN
    // esbuilt bundle, not Claude Code's, so there is nothing to scan for that
    // role (stageDir holds clode-main.bundle.cjs, not cli.cjs/bun-shim.cjs).
    if (!self) {
      try {
        assertNoUnknownBareSpecifiers(
          [path.join(stageDir, 'cli.cjs'), path.join(stageDir, 'bun-shim.cjs')],
          extDeps, libexec, { env, scanned });
      } catch (e) {
        return fail(`build: ${(e && e.message) || e}`);
      }
    }

    // -- lockfile gate: node_modules must match package-lock.json (Task b).
    // `npm ci` guarantees this; a dev's `npm install` does not — a
    // stale/dirty node_modules would otherwise silently embed an unpinned
    // dependency version. See assertClosureMatchesLockfile's comment for why
    // this reads targeted files rather than shelling out to `npm ci`.
    try {
      assertClosureMatchesLockfile(closureVersions, lockfilePath);
    } catch (e) {
      return fail(`build: ${(e && e.message) || e}`);
    }
    report.finish('verify');

    // The sign step, below: assembling the manifest fields + re-signing the
    // template copy. No natural denominator (one manifest, one signature) —
    // a label, same as fetch-template/smoke.
    spin.phase('Signing');
    report.plan([{ name: 'sign' }]);
    report.start('sign');

    // -- manifest BOM (Task a): the resolved closure as name@version, so "what
    // is in this quaude?" is answerable at a glance from manifest.json alone,
    // without cross-referencing package.json + node_modules by hand. Sorted
    // the same as extDeps (deterministic, diffable across builds).
    const depsBom = extDeps.map((name) => `${name}@${closureVersions.get(name)}`);

    // -- node-side manifest fields (the worker adds engine/idna/members).
    const { buildTimestamp, builderEnvironment } = require('./build-time.cjs');
    const extras = {
      clode: '1', // archive/manifest schema version (shared by both roles)
      role: self ? 'builder' : 'quaude',
      blinkBundle: blinkBundleInputs(env, self),
      bundleVersion: key, // undefined for bootstrap (no upstream bundle) — dropped by JSON
      // The platform the upstream provider was CARVED FOR (never the host, never the target).
      // ALWAYS PRESENT on a quaude, 'unknown' included — the same word cacheSignature uses for
      // a container it cannot name, so the manifest and the cache key speak one vocabulary and
      // "we could not tell" stays distinguishable from "nobody recorded it". Absent for bootstrap,
      // like bundleVersion (dropped by JSON): a builder carves no upstream bundle, so it has no
      // answer to give rather than a wrong one.
      providerPlatform: self ? undefined : (providerPlatform || 'unknown'),
      clodeVersion: version,
      template: { sha256: sha256File(baseTemplate), len: fs.statSync(baseTemplate).size },
      // The transforms baked into the blobulated artifact beyond the members
      // themselves: the extractor that hooked cli.cjs (memo §6.9 — staleness of
      // the frozen entry transforms is detectable via these + bundleVersion).
      hooks: { 'extract-claude-js.cjs': sha256File(path.join(libexec, 'extract-claude-js.cjs')) },
      // The ext-dep closure quaude-blobulate.js must embed as members (duplication
      // audit §1) — package.json's dependencies + their transitive closure,
      // walked from nmDir just above. NOT part of the quaude manifest (the
      // worker consumes this from extras.json but never re-emits it).
      deps: extDeps,
      // The declared bill of materials — name@version for every package in
      // the closure just above — carried through to manifest.json verbatim
      // (Task a). Distinct from `deps` (bare names, the worker's own member-
      // collection input, never re-emitted): `bom` IS re-emitted, into the
      // shipped manifest, so a built quaude states its own closure without
      // needing extras.json (which does not ship).
      bom: depsBom,
      // Direct stage0 bootstrap gets the same source default as the graph.
      // A user building quaude retains the ordinary buildTimestamp contract.
      builtAt: buildTimestamp(self ? builderEnvironment(ROOT, env) : undefined),
    };

    // -- sign-then-append (memo §6.1): copy template -> re-sign the copy while
    // it is still a plain Mach-O -> the worker appends. Never sign after
    // appending.
    const signedBase = path.join(work, 'template-signed');
    const extrasPath = path.join(work, 'extras.json');
    fs.copyFileSync(baseTemplate, signedBase);
    fs.chmodSync(signedBase, 0o755);
    if (process.platform === 'darwin' && !crossTarget && !self) {
      // A quaude is built to run on THIS machine, so it needs only the host slice.
      // Thin a fat/universal template down to the host arch: no point blobulating a
      // 4-arch quaude carrying ppc/i386/other slices this box will never exec, and
      // it sidesteps the Mavericks fat-sign problem for free (the sign below then
      // always operates on a thin binary). The BUILDER (bootstrap) is deliberately
      // NOT thinned here — the shipped universal clode must run on any Mac, and
      // its embedded template's sha is verified on materialization. A no-op on an
      // already-thin template (the common native case).
      const t = await thinToHostSlice(signedBase, {});
      if (t.thinned) clodeLog(`clode: build: thinned quaude template to ${t.slice} (host-arch only)`);
    }
    if (process.platform === 'darwin' && !crossTarget) {
      // signedBase is a copy of `template` — thinned to the host slice just above
      // for a quaude, or still fat for the bootstrap builder (codesignAdHoc's reactive
      // thin covers the Mavericks fat-builder case). Sign the plain Mach-O before
      // the worker appends (never sign after appending).
      const r = await codesignAdHoc(signedBase, { log: clodeLog });
      if (!r.ok) return fail(`build: codesign of the template copy failed:\n${r.error}`);
      clodeLog('clode: build: template copy re-signed (ad-hoc)');
    }
    fs.writeFileSync(extrasPath, JSON.stringify(extras));
    report.finish('sign');

    // -- BLOBULATE, the trailer mechanism (clode-blobulate.cjs): the worker appends
    // the payload to the signed engine copy, running under the template itself.
    // The step declares/starts/finishes its own `blobulate` step in there, and
    // routes the worker's protocol lines into THIS composer over the spawn seam —
    // the phase label and the log lines stay here, with every other phase's.
    spin.phase('Blobulating');
    clodeLog(`clode: build: blobulating ${out} ...`);
    const b = await blobulate({
      mechanism: 'trailer',
      spawnRun,
      engine: template,
      libexec,
      signedBase,
      stageDir,
      nmDir,
      extrasPath,
      out,
      // bootstrap embeds the PRISTINE base template as a member (Decision 2) so a
      // blobulated builder can materialize+exec it as its own blobulate worker with
      // nothing else on disk. This MUST be baseTemplate (the target-platform base,
      // = crossTarget for a cross-blobulate), NOT `template` (the HOST engine that
      // runs THIS worker) — else a cross-blobulated builder ships a host-arch
      // template it cannot exec on the target. Native bootstrap: baseTemplate ===
      // template, so this is unchanged there. The quaude role embeds nothing
      // (its base IS the signed copy).
      embedTemplate: self ? baseTemplate : null,
      env,
      // 30 minutes, not 5. A COLD blobulate of a bundle with cyclic requires (upstream 2.1.248+)
      // merges the graph's strongly connected groups inside the worker, and the real 95-module
      // group costs ~380s under tjs on a fast arm64 Mac (measured in situ: 398s of a 6:52 build)
      // — the old 300s budget killed the build mid-merge, before the worker could cache the
      // result, so every retry died exactly the same way.
      // The merge is cached once per provider (quaude-blobulate.js's graph-merged.json), so only the
      // first build of a given upstream version on a given machine gets anywhere near this.
      timeout: 1800000 * SCALE,
      report,
      ingest: (line) => composer.ingest('worker', line),
    });
    if (!b.ok) {
      // b.passthrough, not the raw worker stdout: a worker that reported real
      // progress (compile got partway through) before dying must not dump
      // raw @clode-step {...} JSON into the build's own error message — the
      // exact place a clean, human-readable failure matters most. b.diagnosis is
      // the "the child never even ran" note, when there was no output at all.
      return fail(`build: blobulate worker failed (${describeExit(b.result)}):\n${b.passthrough}${b.result.stderr}${b.diagnosis}`);
    }
    clodeLog(b.passthrough.trimEnd());

    // Enforce the mismatch (phase-2 Task 6): both real components — this
    // process (the builder's OWN Reporter, above) and the worker just ingested
    // — have now reported everything they will before any of the three success
    // branches below (crossTarget/self/quaude) can return 0. Checked HERE,
    // not once at the very end of each branch, so a build that already went
    // wrong (the worker under-counted `compile`) fails before spending minutes
    // on smoke/attest against a binary already known to be suspect — and so
    // there is exactly one enforcement point for all three branches, not three.
    // A step declared by a LATER builder-only phase (smoke/attest/smoke-version/
    // smoke-help) is not covered by this check — those always report a fixed,
    // no-total single unit and finish unconditionally on every return path, so
    // there is nothing for mismatches() to catch there; if that ever changes,
    // this comment is the marker for where a second check would need to go.
    //
    // `clode build naude` does NOT pass through here, and more to the point
    // declares no steps at all — neither scripts/build-naude.mjs nor the naude
    // branch above calls report.plan/start/finish. So naude is not merely
    // unchecked, it is structurally unmeasurable: nothing is declared, so nothing
    // can mismatch. Harmless today, and deliberately left alone rather than
    // half-wired; whoever brings naude into the step protocol must add its
    // enforcement point too, or it will look covered from here and not be.
    const mismatches = composer.mismatches();
    if (mismatches.length) {
      for (const m of mismatches) stderr.write(`clode: build: MISMATCH: ${m.reason}\n`);
      if (failOnMismatch(composer, { keepGoing: parsed.keepGoing })) {
        spin.done();
        return 1;
      }
      stderr.write(`clode: build: --keep-going set — continuing despite ${mismatches.length} mismatch(es)\n`);
    }

    // Cross-blobulate: the trailer is written to a foreign-platform base the host
    // cannot exec, so stop here — no PONG/attest/version smoke. The output is
    // proven on the target's own oracle (its VM/hardware). attest still runs
    // THERE (it verifies member shas from the trailer, arch-independent).
    if (crossTarget) {
      spin.done();
      stdout.write(`clode: cross-blobulated ${out} (${fs.statSync(out).size} bytes, target ${path.basename(crossTarget)}) — smoke on the target\n`);
      return 0;
    }

    if (self) {
      // -- builder smoke: its own flags must answer, with NODE_PATH stripped
      // (self-containment proof at the same strength as the quaude smoke).
      // TWO real checks, not one: --version and --help are separate spawnRuns
      // against separate assertions — the OLD single 'Smoking' phase cleared
      // its spinner (spin.done()) right after --version, so --help actually
      // ran with no indicator at all. Naming both keeps that from recurring.
      clodeLog('clode: build: smoke --version/--help ...');
      const smokeEnv = { ...env };
      delete smokeEnv.NODE_PATH;
      spin.phase('Smoke --version');
      report.plan([{ name: 'smoke-version' }]);
      report.start('smoke-version');
      const v = await spawnRun(out, ['--version'], { env: smokeEnv, cwd: work, timeout: 120000 * SCALE });
      report.finish('smoke-version');
      spin.done();
      if (v.status !== 0 || !/^clode /.test(v.stdout)) {
        stderr.write(`clode: bootstrap: SMOKE FAILED — the blobulated builder did not answer --version\n`);
        stderr.write(`clode: bootstrap: ${describeExit(v)} stdout:\n${v.stdout}\nstderr:\n${v.stderr}\n`);
        return 1;
      }
      spin.phase('Smoke --help');
      report.plan([{ name: 'smoke-help' }]);
      report.start('smoke-help');
      const h = await spawnRun(out, ['--help'], { env: smokeEnv, cwd: work, timeout: 120000 * SCALE });
      report.finish('smoke-help');
      spin.done();
      if (h.status !== 0 || !/clode build/.test(h.stdout)) {
        stderr.write(`clode: bootstrap: SMOKE FAILED — the blobulated builder did not answer --help\n`);
        stderr.write(`clode: bootstrap: ${describeExit(h)} stdout:\n${h.stdout}\nstderr:\n${h.stderr}\n`);
        return 1;
      }
      stdout.write(`clode: blobulated ${out} (${fs.statSync(out).size} bytes, native clode builder)\n`);
      stdout.write(`clode: smoke: --version + --help ok — run '${out} build' to blobulate a quaude\n`);
      return 0;
    }

    // -- smoke 1: the shared contract (smokeTarget, duplication audit §2) —
    // mock + NODE_PATH-stripped -p PONG + assert-the-POST-landed. NODE_PATH is
    // stripped so a pass PROVES the binary is self-contained.
    clodeLog('clode: build: smoke -p against the canned Messages mock ...');
    spin.phase('Smoking');
    report.plan([{ name: 'smoke' }]);
    report.start('smoke');
    const smoke = await smokeTarget(out, { spawnRun, env, cwd: work, timeout: 120000 * SCALE });
    report.finish('smoke');
    spin.done();
    if (!smoke.ok) {
      stderr.write(`clode: build: SMOKE FAILED — the blobulated quaude did not complete the mock round-trip\n`);
      stderr.write(`clode: build: ${smoke.how} posted=${smoke.posted} stdout:\n${smoke.stdout}\nstderr:\n${smoke.stderr}\n`);
      return 1;
    }

    // -- smoke 2: attest must verify every member from the trailer just written. The
    // naude branch runs this SAME helper against its own product (attestTarget) — one
    // flag, one verdict string, one gate. A REAL step 'Smoking' was hiding: this ran
    // with NO spinner at all before (spin.done() above cleared it right after smoke 1).
    spin.phase('Attesting');
    report.plan([{ name: 'attest' }]);
    report.start('attest');
    const attest = await attestTarget(out, { spawnRun, env, cwd: work, timeout: 120000 * SCALE });
    report.finish('attest');
    spin.done();
    if (!attest.ok) {
      stderr.write(`clode: build: ATTEST FAILED (${describeExit(attest)}):\n${attest.stdout}\n${attest.stderr}\n`);
      return 1;
    }

    stdout.write(`clode: blobulated ${out} (${fs.statSync(out).size} bytes, bundle ${key})\n`);
    stdout.write(`clode: smoke: PONG round-trip ok, attest ok — run '${out}' to use it\n`);
    return 0;
  } finally {
    spin.done(); // safety net: stop the animation on any exit path (throws, early returns)
    // One durable trace-log line per build (Task 3's build-trace.cjs), win or
    // lose — a failed build's partial step timings are real data too, and this
    // `finally` is the one place every exit path from the try above (success,
    // a `fail()` early return, or a thrown error) runs. `composer.steps()` may
    // be `[]` if the build died before the try's first plan() call (the
    // fetch-template branch runs before it) — that is still a run worth a
    // line: an empty-steps entry says "a build was attempted here" as
    // honestly as a full one says how long each part took. Best-effort: a
    // trace-log write failure (disk full, permissions) must never turn a
    // build's own outcome into a lie.
    try {
      appendRun(traceLog(env), {
        steps: composer.steps(),
        stalls: spin.stalls(),
        meta: {
          clodeVersion: version,
          bundleVersion,
          target: parsed.target,
          host: `${process.platform}-${process.arch}`,
          interpreter: `${(process.release && process.release.name) || 'node'} ${process.version}`,
        },
      });
    } catch (e) { clodeLog(`clode: build: could not append to the trace log: ${(e && e.message) || e}`); }
    try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

// A native builder can carry a complete Blink runtime. A cross build
// must never carry the host's executable into a foreign template.
function blinkBundleInputs(env, self) {
  const root = env.CLODE_BLINK_BUNDLE;
  if (!self || env.CLODE_TARGET_TEMPLATE || !root) return undefined;
  if (!path.isAbsolute(root)) throw new Error('CLODE_BLINK_BUNDLE must be an absolute directory');
  return require('./clode-launch.cjs').BLINK_BUNDLE_FILES.map(rel => {
    const file = path.join(root, rel);
    const st = fs.lstatSync(file);
    if (!st.isFile() || !st.size) throw new Error('invalid Blink bundle input ' + file);
    return { name: 'blink/' + rel, file };
  });
}

module.exports = {
  blinkBundleInputs,
  clodeBuild, carveVerdict, versionSkew, builtForUpstream, parseBuildArgs, resolveBuildOut, makePhaseSpinner, startPongMock, cannedSSE, smokeTarget, buildSmokeHome, attestTarget, timeoutScale, codesignAdHoc, thinToHostSlice, describeExit,
  readDirectDeps, computeDepClosure, assertClosureMatchesLockfile,
  scanBareSpecifiers, scannableTexts, specifierPackageName, isBuiltinSpecifier, shimProvidedModules,
  assertNoUnknownBareSpecifiers, KNOWN_UNREACHABLE, resolveClaudeNmDir,
  resolveManifest, releaseBaseUrl, thisTjsPin, staleLibexecSource, bootstrapBundle, verifyBundlePair,
  STAGE_REQUEST_ENV, runStageRequest, stageRelaunchArgv, isStageRequestPath, stageInChild, STAGE_CHILD_REFUSAL,
};
