#!/usr/bin/env node
'use strict';
// Build the naude Node SEA. Unlike the retired clode SEA (which embedded the
// EXTRACTOR and pulled Claude Code at runtime), naude embeds a BAKED `cli.cjs`
// (the caller's already-built Claude Code, passed in via `--cli`) directly as
// a node:sea asset. It is a LOCAL build target — it carries Anthropic's code
// baked in, so it is NEVER shipped; only the builder (clode) ships.
//
// Task 5 (clode-fetches-naude-engine): this script no longer runs esbuild or
// npm on the user's machine. Everything it used to produce or fetch for
// itself is now a GIVEN, injectable input:
//   --node     the node to embed AND to run --experimental-sea-config with
//              (was always process.execPath; now parameterized so a fetched
//              node — Task 6 — or any other node can be used, and so the
//              embed/blob-gen steps are unit-testable without a real build).
//   --bundle   the pre-esbuilt SEA `main` (libexec/naude-entry.cjs, esbuilt by
//              scripts/build-clode-main.mjs — Task 4). This script never
//              esbuilds it.
//   --nmdir    a resolved node_modules to tar as the deps asset. This script
//              never `npm ci`s it — the caller (a checkout's deps/claude, or
//              a blobulated builder's materialized payload) already has it on disk.
//   --postject the directory carrying postject's JS API (dist/api.js) this
//              script calls to inject the SEA blob.
// All default to the checkout's own locations/running node, so a plain
// `node scripts/build-naude.mjs --cli <staged cli.cjs>` still builds a working
// naude on a host that has them (unchanged end-user experience for a dev
// checkout); the flags exist for a caller that has already resolved/fetched
// these from somewhere else.
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import url from 'node:url';

const require = createRequire(import.meta.url);
const { artifactDir, seaBin } = require('./platform-tag.cjs');
const { packTar } = require('./tar-pack.cjs');

const REPO = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..');
// Two DIFFERENT keys for two different things — see scripts/platform-tag.cjs's
// file header for the full rationale (a future reader must not re-merge them):
//   * BUNDLE_DIR (the esbuilt naude-entry.bundle.cjs, --bundle's default) —
//     platform-INDEPENDENT pure JS, keyed by NOTHING (one unkeyed location
//     shared with clode-main.bundle.cjs). This script no longer produces it
//     (scripts/build-clode-main.mjs does — Task 4); it only reads it.
//   * OUT (deps.tar/.sig, sea-config.json, sea-prep.blob, and the final naude
//     binary) — the SHIPPABLE artifact + its intermediates, keyed by the
//     artifact name (artifactDir; CLODE_ASSET_NAME overrides it — see its
//     comment). This is what buys "if it's in build/clode-*, it's shippable."
// The old TOOLCHAIN dir (esbuild+postject node_modules, native-tool-cache,
// keyed by platform+node-major) is GONE from this file: Task 5 deletes both
// the esbuild half (the bundle is now always pre-built and given via
// --bundle) and the postject half (postject is now given via --postject,
// never npm-installed by this script).
const BUNDLE_DIR = path.join(REPO, 'build', 'bundle');
const OUT = artifactDir(REPO);

// require() an absolute directory path directly (not by bare-specifier
// resolution): postject's own package.json ("main": "dist/api.js") makes this
// work regardless of whether the directory sits under any node_modules
// ancestor at all — the caller can hand this script literally any directory
// that looks like postject (deps/clode/node_modules/postject in a checkout, a
// blobulated builder's materialized payload, a CI-provisioned toolchain dir, ...).
const requireAbs = createRequire(path.join(REPO, 'package.json'));

// --node <path>: the node binary to embed (buildBinary) and to run
// `--experimental-sea-config` with (generateBlob), and whose version the
// >=24 guard checks. OPTIONAL — defaults to process.execPath, so an
// unparameterized run keeps embedding the node actually running this script,
// exactly as before this task.
export function parseNodeArg(argv) {
  const i = argv.indexOf('--node');
  return i >= 0 && argv[i + 1] ? path.resolve(argv[i + 1]) : process.execPath;
}

// The naude build uses Node in two roles that split by VERSION, not arch (the
// SEA blob is arch-neutral): blob-gen RUNS a node (--experimental-sea-config),
// embed INJECTS a node's bytes (postject). Native build: one node, both roles
// (--node). Cross-build: --blobgen-node (host arch, runs) + --embed-node (target
// arch, data). --node is the alias that sets both. A PURE reflection of argv —
// does NOT resolve/default (that's resolveBuildNodes, below): neither flag given
// here means both come back undefined, not silently process.execPath.
export function parseNodesArg(argv) {
  const get = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; };
  const both = get('--node');
  return { blobgen: get('--blobgen-node') ?? both, embed: get('--embed-node') ?? both };
}

// Resolve parseNodesArg's raw result into the pair main() actually builds with.
// Neither flag given (the file header's documented standalone contract: a plain
// `node scripts/build-naude.mjs --cli <staged cli.cjs>` still builds, no --node
// needed) -> both roles default to the RUNNING node (`running`, i.e.
// process.execPath in production — parameterized here so this is unit-testable
// without process.execPath standing in for a fixture). Exactly ONE of the split
// flags given is a genuine misuse (a cross build needs both halves, or neither) —
// throws rather than silently filling the other half in from the given one,
// which would guess an arch/version pairing nobody asked for.
export function resolveBuildNodes({ blobgen, embed }, running = process.execPath) {
  if (blobgen === undefined && embed === undefined) return { blobgen: running, embed: running };
  if (!blobgen || !embed) {
    throw new Error('build-naude: need a node — pass --node <path> (both roles) or BOTH --blobgen-node and --embed-node');
  }
  return { blobgen, embed };
}

// The OS whose signing rules apply to the OUTPUT — the TARGET, not the host.
// Defaults to the host platform (native build). Node spelling (darwin/linux/win32).
export function parseTargetOsArg(argv) {
  const i = argv.indexOf('--target-os');
  return i >= 0 ? argv[i + 1] : process.platform;
}

// --bundle <path>: the pre-esbuilt SEA `main`. OPTIONAL — defaults to the
// checkout's unkeyed bundle location (BUNDLE_DIR), matching where
// scripts/build-clode-main.mjs writes it.
export function parseBundleArg(argv) {
  const i = argv.indexOf('--bundle');
  return i >= 0 && argv[i + 1] ? path.resolve(argv[i + 1]) : path.join(BUNDLE_DIR, 'naude-entry.bundle.cjs');
}

// --nmdir <path>: the resolved node_modules to tar as the deps asset.
// OPTIONAL — defaults to deps/claude/node_modules (Claude Code's own runtime
// deps in this checkout; NOT clode's own — clode has none).
export function parseNmdirArg(argv) {
  const i = argv.indexOf('--nmdir');
  return i >= 0 && argv[i + 1] ? path.resolve(argv[i + 1]) : path.join(REPO, 'deps', 'claude', 'node_modules');
}

// --postject <dir>: postject's own package directory (contains its
// package.json + dist/api.js + dist/cli.js). OPTIONAL — defaults to
// deps/clode/node_modules/postject, the location `npm ci --prefix deps/clode`
// populates in a checkout (mirrors --nmdir's default).
export function parsePostjectArg(argv) {
  const i = argv.indexOf('--postject');
  return i >= 0 && argv[i + 1]
    ? path.resolve(argv[i + 1])
    : path.join(REPO, 'deps', 'clode', 'node_modules', 'postject');
}

// Stage the shipped runtime deps (the GIVEN --nmdir, e.g.
// deps/claude/node_modules — Claude Code's deps, baked into the built target;
// NOT clode's own, clode has none) and tar it as the embedded deps asset. A
// sha256 of the tar is the sig materializeDeps keys the extraction cache on.
//
// Task 5: this used to `npm ci` a fresh staging copy itself; it now only
// archives what the caller already resolved. Cached on a key derived from
// nmdir's sibling lockfile (deps/claude/package-lock.json in the checkout
// default) when one exists, else nmdir's own mtime — skips the tar entirely
// when the key is unchanged, which also keeps deps.sig STABLE across rebuilds
// (a fresh tar's mtimes would churn the sig and needlessly bust every
// client's runtime extraction cache).
export function stageDeps(nmdir) {
  if (!fs.existsSync(nmdir)) {
    console.error(`build-naude: --nmdir does not exist: ${nmdir}`);
    console.error('naude bakes a deps tarball from a REAL node_modules; pass --nmdir <dir>');
    console.error("or populate the checkout default (deps/claude/node_modules, e.g. via");
    console.error("'npm ci --prefix deps/claude').");
    process.exit(1);
  }
  const tar = path.join(OUT, 'deps.tar');
  const sigFile = path.join(OUT, 'deps.sig');
  const keyFile = path.join(OUT, 'deps.key');
  const parent = path.dirname(nmdir);
  const lock = path.join(parent, 'package-lock.json');
  const key = fs.existsSync(lock)
    ? `sha256:${crypto.createHash('sha256').update(fs.readFileSync(lock)).digest('hex')}`
    : `mtime:${fs.statSync(nmdir).mtimeMs}`;
  if (fs.existsSync(tar) && fs.existsSync(sigFile) && fs.existsSync(keyFile)
      && fs.readFileSync(keyFile, 'utf8') === key) {
    console.error('deps: reusing cached deps.tar (nmdir unchanged)');
    return { tar, sigFile };
  }
  // Packed in process (scripts/tar-pack.cjs: sorted, mtime 0, no owner), not by a host tar: no
  // tool to find, no Windows path for Git for Windows' GNU tar to misread, and the same tree packs
  // to the same bytes on every host. naude reads it back with libexec/unpack.cjs's tar reader.
  const archive = packTar(parent, ['node_modules']);
  fs.writeFileSync(tar, archive);
  const sig = crypto.createHash('sha256').update(archive).digest('hex');
  fs.writeFileSync(sigFile, sig);
  fs.writeFileSync(keyFile, key);
  return { tar, sigFile };
}

// PURE sea-config generator: the node:sea config object naude's SEA embeds. main = the
// esbuilt naude-entry bundle; assets = the deps tarball (+ sig), the bun-shim (staged
// beside the cli.cjs — see stagedBunShim), the BAKED cli.cjs (the caller's Claude
// Code, given via `--cli`), and target-update-check.cjs (below). Crucially there is NO
// `extract-claude-js.cjs` asset — naude bakes CC, it never extracts at runtime. Exported
// and side-effect-free so it's unit-testable without building a real SEA.
//
// target-update-check.cjs: the baked cli.cjs's own PRELUDE (extract-claude-js.cjs)
// resolves it dynamically at runtime as `require(__dirname + '/target-update-check.cjs')`
// to back globalThis.__clodeCheckUpdate — the notify-only autoupdater (Task 3) calls
// that instead of spawning a rebuild. __dirname there is naude-entry.cjs's materialized
// workDir (same dir cli.cjs itself lands in — see naude-entry.cjs's materializeAssets
// `names` list), so this member MUST ride as a real SEA asset, not merely get bundled
// into naude-entry.bundle.cjs by esbuild (which only covers naude-entry.cjs's OWN static
// requires, not cli.cjs's dynamic one). Mirrors quaude-blobulate.js's identically-named
// product-role member for the same reason. `targetUpdateCheck` defaults (in
// writeSeaConfig, below) to the checkout's own libexec/target-update-check.cjs — clode's
// own code, version-independent, not staged per-bundle like bunShim.
//
// The old `builder` asset (the path of the clode building this naude, once fed to
// the retired spawn-a-rebuild callback) is GONE: auto-update is notify-only now,
// so nothing reads a builder path and nothing writes one.
export function naudeSeaConfig({ mainBundle, cliCjs, bunShim, tar, sig, out, targetUpdateCheck, unicodeText, rgEntry, rgNative, rgRegex, rgWalk, rgTypes, pathLookup, versionCompare, manifest, manifestSig }) {
  const assets = {
    'deps.tar': tar,
    'deps.sig': sig,
    'bun-shim.cjs': bunShim,
    'cli.cjs': cliCjs,
    'target-update-check.cjs': targetUpdateCheck,
    // bun-shim.cjs's own require(__dirname + '/unicode-text.cjs') companion (Task 5 —
    // see test/shim-companions.test.cjs): materialized into the SAME workDir cli.cjs
    // and bun-shim.cjs land in (naude-entry.cjs's materializeAssets `names` list), so
    // the require resolves. Resolved the same way as targetUpdateCheck just above —
    // clode's own code, version-independent, not staged per-bundle.
    'unicode-text.cjs': unicodeText,
    // bun-shim.cjs's other companion, quaude's rg (require(__dirname + '/rg-native.cjs')),
    // materialized beside it the same way (test/shim-companions.test.cjs).
    'rg-native.cjs': rgNative,
    // ...and rg-native.cjs's own companions: rg's regex dialect (require(__dirname + '/rg-regex.cjs')),
    // its walk and its type table and version text (grep-native Task 9).
    'rg-regex.cjs': rgRegex,
    'rg-walk.cjs': rgWalk,
    'rg-types.cjs': rgTypes,
    // rg-entry.cjs (grep-native Task 10c): the rg COMMAND a naude invoked as rg runs (naude-entry.cjs), and
    // bun-shim.cjs's companion (require(__dirname + '/rg-entry.cjs'), for the Bash tool's `rg` function).
    'rg-entry.cjs': rgEntry,
    // path-lookup.cjs, the one PATH search: bun-shim.cjs's and rg-entry.cjs's companion
    // (require(__dirname + '/path-lookup.cjs')), materialized beside them the same way.
    'path-lookup.cjs': pathLookup,
    // version-compare.cjs, the one version order: rg-native.cjs's companion (require(__dirname + '/version-compare.cjs')).
    'version-compare.cjs': versionCompare,
  };
  // manifest.json: what this naude knows about itself — which clode built it, which
  // upstream bundle it bakes, which platform that bundle was CARVED for, and the sha256
  // of every other asset. `--clode-attest` prints it verbatim and then re-hashes what it
  // describes, exactly as a quaude prints its archive manifest.
  //
  // manifest.sig: the manifest's own sha256, as a separate asset. Without it "all members
  // verified" would only mean "verified against whatever the manifest says", which is not
  // a claim worth printing. It plays the role a quaude's archive INDEX plays: an
  // unverified root that makes everything under it verifiable. (Both products stop there;
  // neither re-hashes the engine image it is appended to / injected into — a quaude's tjs
  // template and a naude's embedded node are recorded as `template`, not as members.)
  if (manifest) assets['manifest.json'] = manifest;
  if (manifestSig) assets['manifest.sig'] = manifestSig;
  return {
    main: mainBundle,
    output: path.join(out, 'sea-prep.blob'),
    disableExperimentalSEAWarning: true,   // don't print node's SEA warning on every run
    assets,
  };
}

// The bun-shim to bake, from the SAME staged location quaude reads (duplication
// audit §5). `--cli` names the extracted stage dir's cli.cjs; the shim is its
// sibling there, put there by the extract stage — so both build targets are
// version-locked to the bundle they were extracted with, exactly as
// quaude-blobulate.js's "version-locked to the bundle by the cache" comment says.
export function stagedBunShim(cliCjs) {
  return path.join(path.dirname(cliCjs), 'bun-shim.cjs');
}

// --extras <path>: a JSON file of the node-side facts only the CALLER knows — which clode
// is building (clodeVersion), which upstream bundle this cli.cjs came from (bundleVersion),
// which platform that bundle was carved for (providerPlatform), the resolved name@version
// closure (bom), and the pinned Node's version (engineVersion). OPTIONAL: a plain
// `node scripts/build-naude.mjs --cli <cli.cjs>` still builds, with the honest defaults
// below. A FILE rather than flags because the BOM is unbounded in length — the same shape
// quaude's blobulate worker takes its own node-side fields in (extras.json).
export function parseExtrasArg(argv) {
  const i = argv.indexOf('--extras');
  if (i < 0 || !argv[i + 1]) return {};
  try {
    return JSON.parse(fs.readFileSync(path.resolve(argv[i + 1]), 'utf8'));
  } catch (e) {
    console.error(`build-naude: could not read --extras ${argv[i + 1]}: ${(e && e.message) || e}`);
    process.exit(1);
  }
}

// The naude's own account of itself, printed verbatim as the head of `--clode-attest`.
//
// The key set and ORDER deliberately mirror the quaude manifest (libexec/quaude-blobulate.js):
// the two products answer one question, so their answers must not read as two different
// documents. The one quaude key absent here is `idna` — that records which Unicode level
// the quickjs/wurl URL parser was built with, and a Node SEA has no such build-time knob
// to report. Inventing a value for it would be the dishonest kind of symmetry.
//
// providerPlatform defaults to 'unknown' rather than being omitted: 'we could not tell'
// must stay distinguishable from 'nobody recorded it' (same word the extract cache key
// uses for a container it cannot name).
export function naudeManifest({
  clodeVersion, bundleVersion, providerPlatform, engineNode, template, hooks, bom, members,
  // Lazy: evaluated only when no caller passed one (a checkout run with no extras). A
  // blobulated builder's payload carries no build-time.cjs and always passes extras.builtAt.
  builtAt = require('../libexec/build-time.cjs').buildTimestamp(),
}) {
  return {
    clode: '1',                // archive/manifest schema version (shared with quaude)
    role: 'naude',
    entry: 'cli.cjs',          // the baked Claude Code this SEA boots
    bundleVersion,
    providerPlatform: providerPlatform || 'unknown',
    clodeVersion,
    engine: { node: engineNode || 'unknown' },
    // The engine image this product is built ON, recorded but not re-hashed at run time —
    // a quaude records its tjs template the same way, for the same reason (neither product
    // can hash the bytes it is currently executing out of).
    template: template || null,
    hooks: hooks || {},
    bom: bom || [],
    builtAt,
    members: members || {},
  };
}

// Writes sea-config.json from naudeSeaConfig, resolving the bun-shim from the
// staged location beside --cli. `targetUpdateCheck` (auto-update notify-only,
// naude parity — Task 5) defaults to the checkout's OWN
// libexec/target-update-check.cjs: unlike the bun-shim, this member is clode's
// own code, not staged per-bundle, so there is nothing to reach back for — it
// always exists at this fixed, version-independent location (a blobulated builder's
// materializeBlobPayload restores it to the same relative spot under REPO, so
// the default resolves correctly whether this script runs from a checkout or a
// blobulated-builder's materialized payload). Exported so a test can assert the
// threading without a full build.
export function writeSeaConfig({
  bundle, cliCjs, tar, sigFile, outDir = OUT,
  targetUpdateCheck = path.join(REPO, 'libexec', 'target-update-check.cjs'),
  // unicodeText (Task 5 — bun-shim.cjs's own unicode-text.cjs companion, see
  // test/shim-companions.test.cjs): same reasoning as targetUpdateCheck just above —
  // clode's own code, version-independent, not staged per-bundle.
  unicodeText = path.join(REPO, 'libexec', 'unicode-text.cjs'),
  // rgNative (grep-native Task 4 — bun-shim.cjs's rg-native.cjs companion, quaude's rg): same
  // reasoning again — clode's own code, version-independent, not staged per-bundle.
  rgNative = path.join(REPO, 'libexec', 'rg-native.cjs'),
  // rgRegex (grep-native Task 5b — rg-native.cjs's own rg-regex.cjs companion): the same.
  rgRegex = path.join(REPO, 'libexec', 'rg-regex.cjs'),
  // rgWalk, rgTypes (grep-native Task 9 — rg-native.cjs's rg-walk.cjs and rg-types.cjs companions): the same.
  rgWalk = path.join(REPO, 'libexec', 'rg-walk.cjs'),
  rgTypes = path.join(REPO, 'libexec', 'rg-types.cjs'),
  // rgEntry (grep-native Task 10c — the rg command, bun-shim.cjs's rg-entry.cjs companion): the same.
  rgEntry = path.join(REPO, 'libexec', 'rg-entry.cjs'),
  // pathLookup (the one PATH search, bun-shim.cjs's and rg-entry.cjs's path-lookup.cjs companion): the same.
  pathLookup = path.join(REPO, 'libexec', 'path-lookup.cjs'),
  // versionCompare (the one version order, rg-native.cjs's version-compare.cjs companion): the same.
  versionCompare = path.join(REPO, 'libexec', 'version-compare.cjs'),
  extras = {}, template = null,
}) {
  // Ensure the artifact dir exists before writing into it (sea-config.json here).
  // A full build's main() already made OUT and a dev box has build/<tag>/ from a
  // prior run, so this only bit a clean checkout calling writeSeaConfig directly
  // (the unit tests, on CI) — ENOENT. `outDir`
  // (default OUT) lets those tests write into a TEMP dir instead of the real
  // repo build/, so they stay hermetic (run.mjs's guard flags a real-dir write);
  // naudeSeaConfig stays a pure config builder that takes a synthetic `out`.
  fs.mkdirSync(outDir, { recursive: true });
  const bunShim = stagedBunShim(cliCjs);
  if (!fs.existsSync(bunShim)) {
    // Fail loud rather than silently baking no shim (or reaching back to the
    // repo for one): the shim MUST come from the same stage as the cli.cjs.
    console.error(`build-naude: no bun-shim.cjs beside the staged --cli: ${bunShim}`);
    console.error('The bun-shim is version-locked to the bundle by the extract cache; pass a --cli from a');
    console.error("staged cache dir (what `clode build naude` does), not a bare cli.cjs.");
    process.exit(1);
  }
  if (!fs.existsSync(targetUpdateCheck)) {
    // Fail loud: without this asset the baked cli.cjs's own
    // `require(__dirname + '/target-update-check.cjs')` 404s the moment the
    // notify-only autoupdater fires (see naudeSeaConfig's comment).
    console.error(`build-naude: target-update-check.cjs not found at: ${targetUpdateCheck}`);
    process.exit(1);
  }
  if (!fs.existsSync(unicodeText)) {
    // Fail loud, same reason as targetUpdateCheck just above: bun-shim.cjs's own
    // `require(__dirname + '/unicode-text.cjs')` 404s at load without this asset.
    console.error(`build-naude: unicode-text.cjs not found at: ${unicodeText}`);
    process.exit(1);
  }
  if (!fs.existsSync(rgNative)) {
    // Fail loud, same reason: bun-shim.cjs's own `require(__dirname + '/rg-native.cjs')`
    // 404s at load without this asset.
    console.error(`build-naude: rg-native.cjs not found at: ${rgNative}`);
    process.exit(1);
  }
  if (!fs.existsSync(rgRegex)) {
    // Fail loud, same reason: rg-native.cjs's own `require(__dirname + '/rg-regex.cjs')`
    // 404s at load without this asset.
    console.error(`build-naude: rg-regex.cjs not found at: ${rgRegex}`);
    process.exit(1);
  }
  for (const [name, file] of [['rg-walk.cjs', rgWalk], ['rg-types.cjs', rgTypes], ['rg-entry.cjs', rgEntry], ['path-lookup.cjs', pathLookup], ['version-compare.cjs', versionCompare]]) {
    // Fail loud, same reason: rg-native.cjs's own `require(__dirname + '/<name>')` 404s on first use without it.
    if (!fs.existsSync(file)) { console.error(`build-naude: ${name} not found at: ${file}`); process.exit(1); }
  }
  // -- the manifest + its sig, written HERE (not by main) so the shas recorded are the
  // shas of the very files the SEA config is about to name as assets: no window in which
  // an asset could be re-staged between being hashed and being embedded.
  const assetFiles = {
    'deps.tar': tar,
    'deps.sig': sigFile,
    'bun-shim.cjs': bunShim,
    'cli.cjs': cliCjs,
    'target-update-check.cjs': targetUpdateCheck,
    'unicode-text.cjs': unicodeText,
    'rg-native.cjs': rgNative,
    'rg-regex.cjs': rgRegex,
    'rg-walk.cjs': rgWalk,
    'rg-types.cjs': rgTypes,
    'rg-entry.cjs': rgEntry,
    'path-lookup.cjs': pathLookup,
    'version-compare.cjs': versionCompare,
  };
  const members = {};
  for (const [name, file] of Object.entries(assetFiles)) {
    const bytes = fs.readFileSync(file);
    members[name] = { len: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
  }
  // The extractor whose PRELUDE transforms are baked into the staged cli.cjs — the same
  // field, computed the same way, as the quaude manifest's `hooks`. Omitted rather than
  // faked if this build ran from somewhere that has no libexec (nothing does today).
  const extractor = path.join(REPO, 'libexec', 'extract-claude-js.cjs');
  const hooks = fs.existsSync(extractor)
    ? { 'extract-claude-js.cjs': crypto.createHash('sha256').update(fs.readFileSync(extractor)).digest('hex') }
    : {};
  const manifestPath = path.join(outDir, 'manifest.json');
  const manifestSigPath = path.join(outDir, 'manifest.sig');
  const manifestBytes = Buffer.from(JSON.stringify(naudeManifest({
    clodeVersion: extras.clodeVersion || readVersion(),
    bundleVersion: extras.bundleVersion,
    providerPlatform: extras.providerPlatform,
    engineNode: extras.engineVersion,
    template,
    hooks,
    bom: extras.bom,
    members,
    builtAt: extras.builtAt,
  }), null, 2) + '\n');
  fs.writeFileSync(manifestPath, manifestBytes);
  fs.writeFileSync(manifestSigPath, crypto.createHash('sha256').update(manifestBytes).digest('hex') + '\n');

  const cfg = naudeSeaConfig({
    mainBundle: bundle,
    cliCjs,
    bunShim,
    tar,
    sig: sigFile,
    out: outDir,
    targetUpdateCheck,
    unicodeText,
    rgNative,
    rgRegex,
    rgWalk,
    rgTypes,
    rgEntry,
    pathLookup,
    versionCompare,
    manifest: manifestPath,
    manifestSig: manifestSigPath,
  });
  const p = path.join(outDir, 'sea-config.json');
  fs.writeFileSync(p, JSON.stringify(cfg, null, 2));
  return { cfgPath: p, blob: cfg.output };
}

// The clode version this checkout is, for a standalone run with no --extras. Tolerant:
// a blobulated builder materializes libexec/scripts/deps but no VERSION file, and in that case
// the caller ALWAYS passes --extras — so 'unknown' here is a real answer, not a papered
// over failure.
function readVersion() {
  try { return fs.readFileSync(path.join(REPO, 'VERSION'), 'utf8').trim() || 'unknown'; }
  catch { return 'unknown'; }
}

// Delegate the SEA binary's signing to scripts/sea-sign.cjs so THIS build issues one uniform
// command per phase on every OS; the codesign/signtool branching lives inside that CLI.
// phase is 'unsign' (before injection) or 'sign' (after). This is a build-time helper step
// (codesign/signtool), not part of the embedded target, so it always runs under the AUTHORING
// node (process.execPath — the node running this script), independent of --node. targetOs
// (default host process.platform) is the OS whose signing rules apply — the CROSS-BUILD
// output's OS, not necessarily the host running this script — forwarded to sea-sign.cjs as
// a third arg so it branches on the TARGET, not its own process.platform. signerBin (Task 4,
// off-Mac darwin signing) is the rcodesign path clode-build.cjs's naude branch provisioned when
// the target is darwin and this host isn't; forwarded as a 4th argv ONLY when given — sea-sign.cjs's
// CLI is the positional->opts adapter that turns it into `{ signerBin }` for `sign()`. Absent
// (native/non-darwin builds), the argv stays 3-wide, unchanged from before this task.
function seaSign(phase, bin, targetOs = process.platform, signerBin) {
  execFileSync(process.execPath,
    [path.join(REPO, 'scripts', 'sea-sign.cjs'), phase, bin, targetOs, ...(signerBin ? [signerBin] : [])],
    { stdio: 'inherit' });
}

// Run the GIVEN node with `--experimental-sea-config` to materialize the SEA
// blob. Used to always be process.execPath; nodePath is now a real parameter
// (Task 5) so a fetched/given node drives it. `execFileSync` is an injectable
// seam (matching scripts/lib/npm-cli.cjs's pattern) so a unit test can assert
// WHICH node was invoked without a real Node >= 24 SEA-config pass.
export function generateBlob(nodePath, cfgPath, { execFileSync: exec = execFileSync } = {}) {
  exec(nodePath, ['--experimental-sea-config', cfgPath], { stdio: 'inherit' });
}

// Embed the GIVEN node (nodePath) + the blob into a stand-alone binary. The steps
// are identical on every OS except the two genuinely per-format bits: the Mach-O segment name
// postject needs on macOS, and the OS signing (isolated in sea-sign.cjs).
//
// outOverride (from --out) picks WHERE the final binary lands; OUT (deps.tar, blob,
// sea-config) is unaffected either way, same convention as clode-build.cjs's quaude
// --out (an explicit path is the user's, verbatim; only the default gets the
// artifact-name treatment, here build/<artifact-name>/naude instead of a bare basename).
//
// nodePath/postjectDir are real parameters (Task 5: this used to embed
// process.execPath and require('postject') from a self-installed toolchain
// dir). readNode/requirePostject/sign are injectable seams (default to the
// real fs read / requireAbs / seaSign) so a unit test can assert "the GIVEN
// node's bytes were embedded, not process.execPath's" without a real postject
// inject or OS codesign pass.
export async function buildBinary({
  nodePath, postjectDir, blob, outOverride, targetOs = process.platform, signerBin,
  readNode = (p) => fs.readFileSync(p),
  requirePostject: reqPostject = (dir) => requireAbs(dir),
  sign = seaSign,
}) {
  const bin = outOverride || seaBin(REPO, 'naude');  // naude.exe on win32, naude elsewhere
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  // A just-run binary can stay locked briefly (Windows keeps the image section open past
  // process exit, and AV may be scanning the ~90MB file), so overwriting it in place can throw
  // EBUSY — making a rebuild-then-run test flaky. Renaming the stale binary aside is permitted
  // even while it's locked and frees the path for a clean write; the sidecar is removed
  // best-effort — immediately on POSIX, on a later build if Windows still holds it. Same code
  // on every platform (on POSIX it's simply a rename+unlink that always succeeds).
  if (fs.existsSync(bin)) {
    const dir = path.dirname(bin), base = path.basename(bin);
    for (const f of fs.readdirSync(dir)) {
      if (f.startsWith(`${base}.stale-`)) { try { fs.rmSync(path.join(dir, f), { force: true }); } catch {} }
    }
    const stale = path.join(dir, `${base}.stale-${process.pid}`);
    try { fs.renameSync(bin, stale); fs.rmSync(stale, { force: true }); } catch {}
  }
  // Robust copy: fs.copyFileSync uses copy_file_range on Linux, which returns EIO on
  // some filesystems (autofs / network mounts). A plain read+write avoids it.
  fs.writeFileSync(bin, readNode(nodePath)); // embed the GIVEN node
  fs.chmodSync(bin, 0o755);                          // no-op on Windows, harmless
  sign('unsign', bin, targetOs, signerBin);           // strip any signature so postject can rewrite
  // Inject the blob via postject's JS API (same portability reason as esbuild used to be).
  await reqPostject(postjectDir).inject(bin, 'NODE_SEA_BLOB', fs.readFileSync(blob), {
    sentinelFuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
    // Mach-O stores the blob in a named segment; irrelevant (and omitted) on PE/ELF — the one
    // unavoidable per-format detail, expressed here as an option rather than a code branch.
    // Keyed off the TARGET os (a cross-build's output may not match the host's).
    machoSegmentName: targetOs === 'darwin' ? 'NODE_SEA' : undefined,
  });
  sign('sign', bin, targetOs, signerBin);             // re-apply the OS signature (ad-hoc on macOS)
  return bin;
}

// Fail the build loudly if the produced binary doesn't actually run. The classic
// failure is a STRIPPED embedded node: postject can't inject into a stripped binary
// without corrupting the ELF, and the dynamic loader then segfaults at startup — a
// runtime-only symptom we catch here at build time.
//
// naude bakes CC, so the self-check boots the REAL baked bundle: an offline `--version`
// materializes the deps + assets, re-invokes as node, and runs the baked cli.cjs, which
// prints Claude Code's version and exits 0. A stripped-node SIGSEGV or a corrupt deps
// asset both surface here.
// The self-check's budget. A naude's FIRST boot untars ~12MB of deps and writes a ~50MB
// cli.cjs before it can print anything, so on a loaded machine this is minutes, not
// seconds. CLODE_TIMEOUT_SCALE is the same knob clode-build.cjs's SCALE reads.
const SELFCHECK_TIMEOUT_MS = 120000 * (Number(process.env.CLODE_TIMEOUT_SCALE) || 1);

function smokeCheck(bin) {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'naude-selfcheck-'));
  // the self-check boots the baked bundle: a home of its own (inside the cache dir removed below), never the user's
  // (clode-build.cjs buildSmokeHome, ruling G33)
  const home = path.join(cache, 'home');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  try {
    const r = spawnSync(bin, ['--version'], {
      encoding: 'utf8', timeout: SELFCHECK_TIMEOUT_MS,
      env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), NAUDE_CACHE: cache },
    });
    if (r.status !== 0 || /Cannot find module|MODULE_NOT_FOUND/.test(r.stderr || '')) {
      // TIMED OUT AND CRASHED ARE DIFFERENT BUGS, and spawnSync reports both as a signal:
      // a timeout kill arrives as SIGTERM with no `error`, which the old wording called
      // "crashed with SIGTERM" — sending a reader hunting for a startup crash that never
      // happened (this cost real time on 2026-08-30, on a box merely busy with another
      // build). Say which one it was.
      const timedOut = r.error && r.error.code === 'ETIMEDOUT';
      const how = timedOut
        ? ` (TIMED OUT after ${SELFCHECK_TIMEOUT_MS}ms — a slow/loaded box, not necessarily a broken binary; raise CLODE_TIMEOUT_SCALE)`
        : (r.signal ? ` (crashed with ${r.signal})` : '');
      console.error(`naude self-check FAILED${how}: `
        + `'${bin} --version' did not boot the baked bundle.`);
      if (!timedOut && r.signal === 'SIGSEGV') {
        console.error('A SIGSEGV at startup almost always means the embedded node was a STRIPPED');
        console.error('binary — postject corrupts stripped nodes and the loader crashes. Build with');
        console.error('an official, non-stripped Node (an asdf/nvm nodejs.org build), not a distro-');
        console.error('stripped /usr/bin/node.');
      }
      if (r.stderr) console.error(r.stderr);
      process.exit(1);
    }
    console.error('naude self-check: booted the baked bundle OK');
  } finally {
    fs.rmSync(cache, { recursive: true, force: true });
  }
}

// Parse `--cli <path>`: the baked Claude Code cli.cjs to embed. REQUIRED.
function parseCliArg(argv) {
  const i = argv.indexOf('--cli');
  const cli = i >= 0 ? argv[i + 1] : undefined;
  if (!cli) {
    console.error('build-naude: missing required --cli <path-to-cli.cjs> (the baked Claude Code).');
    console.error('naude bakes CC in; pass the already-built cli.cjs to embed as the cli.cjs asset.');
    process.exit(1);
  }
  const resolved = path.resolve(cli);
  if (!fs.existsSync(resolved)) {
    console.error(`build-naude: --cli path does not exist: ${resolved}`);
    process.exit(1);
  }
  return resolved;
}

// --darwin-signer <path>: the rcodesign binary to sign a darwin-target output with,
// when this build is running on a non-darwin host (clode-build.cjs's naude branch
// provisions it via ensureRcodesign and passes it here — Task 4). OPTIONAL — absent
// means either a native darwin build (system codesign) or a non-darwin target (no
// signing needed); sea-sign.cjs itself throws loud if a darwin target ever reaches
// it off-Mac with no signer given.
export function parseDarwinSignerArg(argv) {
  const i = argv.indexOf('--darwin-signer');
  return i >= 0 ? argv[i + 1] : null;
}

// Parse `--out <path>`: where the final naude binary is written. OPTIONAL —
// defaults to seaBin(REPO, 'naude') (build/<artifact-name>/naude[.exe]) when
// absent, same as every other --out consumer in this repo. Resolved to an absolute path here
// (once) so every downstream consumer (buildBinary, the log line) gets the same
// value regardless of the caller's cwd.
export function parseOutArg(argv) {
  const i = argv.indexOf('--out');
  if (i < 0) return null;
  const p = argv[i + 1];
  if (!p) {
    console.error('build-naude: --out requires a path argument.');
    process.exit(1);
  }
  return path.resolve(p);
}

async function main() {
  const argv = process.argv.slice(2);
  const cliCjs = parseCliArg(argv);
  const outOverride = parseOutArg(argv);
  let blobgen, embed;
  try {
    ({ blobgen, embed } = resolveBuildNodes(parseNodesArg(argv)));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
  const targetOs = parseTargetOsArg(argv);
  const signerBin = parseDarwinSignerArg(argv);
  const bundle = parseBundleArg(argv);
  const nmdir = parseNmdirArg(argv);
  const postjectDir = parsePostjectArg(argv);
  fs.mkdirSync(OUT, { recursive: true });

  if (!fs.existsSync(bundle)) {
    console.error(`build-naude: --bundle not found: ${bundle}`);
    console.error("Pre-build it with 'node scripts/build-clode-main.mjs' (esbuilds naude-entry.bundle.cjs");
    console.error('alongside clode-main.bundle.cjs) — this script no longer esbuilds it itself.');
    process.exit(1);
  }

  // The >=24 guard checks the BLOB-GEN node — the one that actually RUNS
  // (--experimental-sea-config). The embed node's bytes are never executed
  // here, so its version is unconstrained by this guard.
  const nodeVersion = execFileSync(blobgen, ['-p', 'process.versions.node'], { encoding: 'utf8' }).trim();
  const major = parseInt(nodeVersion.split('.')[0], 10);
  if (major < 24) {
    console.error(`SEA blob-gen node (${blobgen}) is v${nodeVersion}; need >= v24`);
    process.exit(1);
  }

  const { tar, sigFile } = stageDeps(nmdir);
  // `template` is the EMBED node — the engine image postject injects the blob into. Hashed
  // before the injection, so it names the pristine input, exactly as a quaude's manifest
  // records the sha of the pristine tjs template it was appended to.
  const embedBytes = fs.readFileSync(embed);
  const template = { sha256: crypto.createHash('sha256').update(embedBytes).digest('hex'), len: embedBytes.length };
  const { cfgPath, blob } = writeSeaConfig({
    bundle, cliCjs, tar, sigFile,
    extras: parseExtrasArg(argv),
    template,
  });
  generateBlob(blobgen, cfgPath);                                                 // host node RUNS
  const bin = await buildBinary({ nodePath: embed, postjectDir, blob, outOverride, targetOs, signerBin }); // target node EMBEDDED
  if (blobgen === embed) {
    smokeCheck(bin);                                // native only — can't exec a foreign binary
  } else {
    console.error(`naude cross-build: skipping run-smoke (foreign-target binary, attest-only)`);
  }
  console.error(`naude SEA → ${bin}`);
}

// Run the pipeline ONLY when invoked as the entry script. Importing this module (e.g. the
// pure-config unit test) must run nothing — postject/a real node embed aren't available
// or wanted everywhere.
//
// REALPATH BOTH SIDES: node resolves import.meta.url through symlinks (its ESM
// default) but leaves process.argv[1] as passed. When the two disagree only by a
// symlink — e.g. clode-native materializes this script under os.tmpdir(), which
// on macOS is /tmp -> /private/tmp — a raw URL compare is FALSE, so main() never
// runs and the build silently exits 0 with no binary. Comparing realpaths of
// both makes the is-main check hold regardless of how the path was spelled.
const argvMain = process.argv[1] ? fs.realpathSync(process.argv[1]) : null;
if (argvMain && argvMain === fs.realpathSync(url.fileURLToPath(import.meta.url))) {
  await main();
}
