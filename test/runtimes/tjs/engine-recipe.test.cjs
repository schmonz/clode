'use strict';
// Ties the engine RECIPE (scripts/engine-recipe.cjs) to the one place that
// previously owned the answer — the tjs cache key in
// .github/actions/build-leg/action.yml — and pins the properties the recipe is
// worthless without: determinism, cwd-independence, and sensitivity to the very
// files a stale engine would differ in.
//
// WHY THE SET IS FROZEN HERE. The file set was not invented for the recipe; it
// was lifted verbatim from the cache key, which is battle-tested (its comment
// records a version-blind key silently smoking the WRONG binary). Freezing it in
// a test is what makes "the action and the recipe agree" checkable now that the
// action no longer spells the list out. A narrowing edit — dropping a glob,
// typoing a directory — is exactly the change that would make every tree hash
// identically and re-blind the drift check.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { defineGuard, guardTests } = require('../../guard.cjs');

const REPO = path.resolve(__dirname, '../../..');
const ACTION = path.join(REPO, '.github/actions/build-leg/action.yml');
const SCRIPT = path.join(REPO, 'scripts/engine-recipe.cjs');

// The set the tjs cache key covered before it was moved into engine-recipe.cjs.
const EXPECTED_SET = [
  'engine/PINS.md',
  'engine/patches/*.patch',
  // ADDED 2026-08-22, deliberately WIDER than the historical cache-key list:
  // the cosmo leg's patches live here and were never covered, so editing one
  // did not move the engine identity. See scripts/engine-recipe.cjs.
  'engine/patches/cosmo/*.patch',
  'engine/patch-order.cjs',
  'engine/cosmo/libuv/include/uv/*.h',
  'engine/cosmo/libuv/src/unix/*.c',
  'scripts/build-tjs.cjs',
  // ADDED 2026-09-19: build-tjs.cjs's own require graph split into modules
  // that ARE the orchestration (source-reset, the API-floor sanity check, the
  // two halves of the hermeticity gate, the ccache launcher, and the path
  // tags); only the pre-split entry point was ever in this set. See
  // scripts/engine-recipe.cjs.
  'scripts/build/tjs-source-reset.cjs',
  'scripts/build/engine-api-floor.cjs',
  'scripts/build/build-depscan.cjs',
  'scripts/build/depscan-verdict.cjs',
  // ADDED 2026-09-19: the same rule, applied honestly — there were SIX direct requires,
  // not four. The test below derives them from build-tjs.cjs rather than counting again.
  'scripts/build/ccache-launcher.cjs',
  'scripts/platform-tag.cjs',
  // ADDED 2026-09-19: the deterministic-archive decision -- whether cmake gets `ar qcD` /
  // `ranlib -D` archive rules or rides ZERO_AR_DATE. It decides what the engine is ASSEMBLED
  // from, the way ccache-launcher.cjs decides what it is compiled with. The derived check
  // below named it the moment build-tjs.cjs required it.
  'scripts/build/ar-determinism.cjs',
  // ADDED 2026-09-20: the bundle-input verdict -- whether the source phase is allowed to
  // run at all, derived from what the JS bundle step needs (the pinned esbuild, and
  // txiki's own dep tree, which esbuild bundles INTO the engine). Widen or narrow that
  // derivation and what the engine is built from changes. The derived check below named it
  // the moment build-tjs.cjs required it, which is this list being kept honest by the
  // graph rather than by memory.
  'scripts/build/bundle-inputs-gate.cjs',
  // ADDED 2026-09-20: the sibling half of the line above. bundle-inputs-gate.cjs decides
  // whether the source phase may run; scripts/build/provision-bundle-inputs.sh decides what it
  // runs AGAINST -- it puts the pinned esbuild and txiki's own bundled dependency tree on
  // disk without npm, and esbuild links every one of those packages INTO the engine.
  // Change which tarball it fetches or how it verifies one and the engine's bytes change
  // with no .c file moving. NOT named by the derived check below, and that is the point of
  // this comment: a shell script is SPAWNED, not required, so the require-graph ratchet is
  // structurally blind to it. This is the one hand-add on the list, recorded as such.
  'scripts/build/provision-bundle-inputs.sh',
  // ADDED 2026-12-27: its caller, split out of build-tjs.cjs: what is asked for, and on Windows
  // what npm is told to install and what is accepted from it.
  'scripts/build/provision-bundle-inputs.cjs',
  // ADDED 2026-09-20: the build-path mapping decision -- whether -ffile-prefix-map (or the
  // older -fdebug-prefix-map/-fmacro-prefix-map pair, or nothing) rewrites the absolute
  // path a build ran from OUT of every object. Those are compile flags: edit this file and
  // every object the engine is assembled from changes byte-for-byte. Same argument as
  // ccache-launcher.cjs and ar-determinism.cjs, and the derived check below named it the
  // moment build-tjs.cjs required it.
  'scripts/build/file-prefix-map.cjs',
  // ADDED 2026-11-19: the cosmocc toolchain pin, split out of build-tjs.cjs (mirror list
  // + derived cache key). See scripts/engine-recipe.cjs.
  'scripts/build/cosmocc-pin.cjs',
  // ADDED 2026-11-27: the cmake-3.23 decision's comparator, moved out of build-tjs.cjs
  // by fc4025e9. See scripts/engine-recipe.cjs.
  'libexec/version-compare.cjs',
  // ADDED 2026-12-14: the ambiguous-hunk guard every patch applies through. See scripts/engine-recipe.cjs.
  'scripts/build/patch-hunks.cjs',
  // ADDED 2026-08-29: the netbsd-sparc in-guest bake recipe IS that leg's
  // compile, and editing it used to move nothing — so the cache could restore an
  // engine built by a different recipe. See scripts/engine-recipe.cjs.
  'ci/guest/ci-guest-bake.sh',
  'scripts/*.toolchain.cmake',
  'engine/atomic-shim.c',
  'ci/osxcross-darwin/Dockerfile',
];

const load = () => import(require('node:url').pathToFileURL(SCRIPT).href);
const run = (args, opts = {}) =>
  execFileSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', cwd: REPO, ...opts }).trim();

test('FILES covers the tjs cache key set, plus the cosmo patches', async () => {
  const { FILES } = await load();
  assert.deepStrictEqual([...FILES], EXPECTED_SET);
});

// DERIVED, NOT HAND-COUNTED. The four-then-six modules under 'scripts/' in EXPECTED_SET are
// there because build-tjs.cjs REQUIRES them, and twice now that hand-maintained list has
// been found short of the real require graph: 02bdee9 added four and called them "the
// modules build-tjs.cjs requires directly" when there were six, missing
// scripts/platform-tag.cjs and -- added one commit earlier on the very same branch --
// scripts/build/ccache-launcher.cjs, which decides what compiler invocation the engine is built
// with. Rather than fix the list a second time and wait for the third, this reads the graph
// out of the file and holds FILES to it. A new `require('./foo.cjs')` in build-tjs.cjs now
// goes red HERE, at the moment it is added, instead of in a review months later.
//
// DEPTH ONE, deliberately, and this is the rule the list is judged against: the DIRECT
// requires. Going transitive would pull in libexec/clode-hosttools.cjs and everything under
// it -- defensible (widening is always safe for a cache key) but a much larger blast radius
// per edit, and not the rule anyone has written down. If that changes, change it here and
// this test follows.
function directLocalRequires(src, fromDir) {
  const out = new Set();
  for (const m of src.matchAll(/require\('(\.[^']*)'\)/g)) {
    out.add(path.posix.normalize(path.posix.join(fromDir, m[1])));
  }
  return [...out].sort();
}

test("FILES covers every local module build-tjs.cjs requires (derived from the file, not a list)", async () => {
  const { FILES } = await load();
  const src = fs.readFileSync(path.join(REPO, 'scripts/build-tjs.cjs'), 'utf8');
  const required = directLocalRequires(src, 'scripts');
  assert.ok(required.length >= 6, `expected build-tjs.cjs to require several local modules, got ${required}`);
  const missing = required.filter((rel) => !FILES.includes(rel));
  assert.deepStrictEqual(missing, [],
    'scripts/build-tjs.cjs requires these modules, and editing one changes what the engine is '
    + 'built from (or what it is verified against) while moving NO recipe hash -- so the tjs '
    + 'cache would restore an engine built by a different recipe than the tree now holds:\n'
    + missing.join('\n'));
});

test('PROOF: the derived-requires check really reads the graph', () => {
  assert.deepStrictEqual(
    directLocalRequires("const a = require('./one.cjs');\nconst b = require('../libexec/two.cjs');\n"
      + "const c = require('node:fs');\nconst d = require('semver');\n", 'scripts'),
    ['libexec/two.cjs', 'scripts/one.cjs'],
    'relative requires must be resolved repo-root-relative, and bare/builtin ones ignored');
});

// PURE: `yml` is the already-read build-leg/action.yml text.
function scanCacheKeyWiring({ yml }) {
  const findings = [];
  let examined = 0;

  examined++;
  const key = yml.split('\n').find((l) => /^\s*key: tjs-/.test(l));
  if (!key) {
    findings.push('no tjs cache key line in build-leg/action.yml');
  } else {
    examined++;
    if (!/steps\.recipe\.outputs\.hash/.test(key)) {
      findings.push('the tjs cache key must consume scripts/engine-recipe.cjs, not its own file list');
    }
    examined++;
    if (/hashFiles\(/.test(key)) {
      findings.push('the engine-source list is back inline in the cache key — it must have exactly one home');
    }
  }

  examined++;
  if (!/run: echo "hash=\$\(node scripts\/engine-recipe\.cjs\)"/.test(yml)) {
    findings.push('the step that produces steps.recipe.outputs.hash is missing');
  }

  return { findings, examined };
}

const cacheKeyGuard = defineGuard({
  name: 'engine-recipe-cache-key-wiring',
  read: () => ({ yml: fs.readFileSync(ACTION, 'utf8') }),
  scan: scanCacheKeyWiring,
  // I2 (coordinator, 2026-09-04): table-driven — a fixed set of markers checked in ONE
  // named action file. Floored at the exact measured count (4).
  floor: 4,
  // Models the exact regression this pins: the cache key re-inlining the file
  // list via hashFiles(...) instead of consuming the recipe's own hash output.
  control: () => ({
    yml: '      key: tjs-${{ hashFiles(\'spike/quickjs/**\') }}\n',
  }),
});
guardTests(cacheKeyGuard);

test('the recipe is a stable sha256 and does not depend on cwd', () => {
  const a = run([]);
  const b = run([]);
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.strictEqual(a, b, 'two runs over an unchanged tree disagreed');
  assert.strictEqual(run([], { cwd: require('node:os').tmpdir() }), a, 'the recipe moved with cwd');
  assert.strictEqual(run(['--short']), a.slice(0, 12));
});

test('the expanded set is every tracked engine source, and only those', async () => {
  const { recipeDetail, worktreeSource } = await load();
  const paths = recipeDetail(worktreeSource(REPO)).files.map((f) => f.path);
  assert.deepStrictEqual([...paths].sort(), paths, 'file list is not byte-sorted');
  assert.ok(paths.includes('engine/PINS.md'));
  assert.ok(paths.includes('engine/atomic-shim.c'));
  assert.ok(paths.includes('ci/osxcross-darwin/Dockerfile'));
  assert.ok(paths.filter((p) => p.endsWith('.patch')).length >= 20, 'the patch glob matched almost nothing');
  assert.ok(paths.every((p) => !path.posix.basename(p).startsWith('._')),
    'AppleDouble sidecars leaked into the recipe — it would differ between this mount and a Linux runner');
  // Every entry's sha is the sha256 of the file's real bytes.
  for (const f of recipeDetail(worktreeSource(REPO)).files.slice(0, 3)) {
    const want = crypto.createHash('sha256').update(fs.readFileSync(path.join(REPO, f.path))).digest('hex');
    assert.strictEqual(f.sha, want, `${f.path}`);
  }
});

// A memory-backed source: the adversarial cases without touching the real tree.
function fakeSource(files) {
  return {
    label: 'fake',
    list(dir) {
      return Object.keys(files).filter((p) => p.startsWith(dir + '/') && !p.slice(dir.length + 1).includes('/'))
        .map((p) => p.slice(dir.length + 1));
    },
    has(p) { return Object.prototype.hasOwnProperty.call(files, p); },
    read(p) { return Buffer.from(files[p]); },
  };
}
const BASE = {
  'engine/PINS.md': 'txiki.js v26.6.0 1a230d3',
  'engine/patches/a.patch': 'AAA',
  'engine/patches/b.patch': 'BBB',
  'engine/patches/cosmo/libtjs-cosmo.patch': 'COSMO',
  'scripts/build-tjs.cjs': 'build',
  'engine/patch-order.cjs': 'order',
  'engine/cosmo/libuv/include/uv/cosmo.h': 'cosmo-h',
  'engine/cosmo/libuv/src/unix/cosmo.c': 'cosmo-c',
  'scripts/build/tjs-source-reset.cjs': 'reset',
  'scripts/build/engine-api-floor.cjs': 'floor',
  'scripts/build/build-depscan.cjs': 'depscan',
  'scripts/build/depscan-verdict.cjs': 'verdict',
  'scripts/build/ccache-launcher.cjs': 'ccache',
  'scripts/platform-tag.cjs': 'tag',
  'scripts/build/ar-determinism.cjs': 'ardet',
  'scripts/build/bundle-inputs-gate.cjs': 'bundleinputs',
  'scripts/build/provision-bundle-inputs.sh': 'provision',
  'scripts/build/provision-bundle-inputs.cjs': 'provisioncaller',
  'scripts/build/file-prefix-map.cjs': 'fileprefixmap',
  'scripts/build/cosmocc-pin.cjs': 'cosmoccpin',
  'libexec/version-compare.cjs': 'versioncompare',
  'scripts/build/patch-hunks.cjs': 'patchhunks',
  'ci/guest/ci-guest-bake.sh': 'bake',
  'scripts/x.toolchain.cmake': 'tc',
  'engine/atomic-shim.c': 'shim',
  'ci/osxcross-darwin/Dockerfile': 'FROM x',
};

test('one changed byte in one patch moves the recipe', async () => {
  const { recipe } = await load();
  const before = recipe(fakeSource(BASE));
  const after = recipe(fakeSource({ ...BASE, 'engine/patches/b.patch': 'BBC' }));
  assert.notStrictEqual(after, before);
  assert.strictEqual(recipe(fakeSource({ ...BASE })), before, 'recompute over identical content disagreed');
});

test('adding or removing a patch moves the recipe even with the other bytes untouched', async () => {
  const { recipe } = await load();
  const before = recipe(fakeSource(BASE));
  const added = { ...BASE, 'engine/patches/c.patch': '' };
  assert.notStrictEqual(recipe(fakeSource(added)), before, 'an EMPTY added patch did not move the hash');
  const removed = { ...BASE };
  delete removed['engine/patches/b.patch'];
  assert.notStrictEqual(recipe(fakeSource(removed)), before);
});

// The cosmo leg's patches were engine sources that the recipe did not cover.
// f8546da regenerated engine/patches/txiki-node-constants.patch, renaming
// the identifiers engine/patches/cosmo/libtjs-cosmo.patch used as diff context; the cosmo
// patch stopped applying and the leg was red for 13 commits. The recipe hash did
// not move, so no cache invalidated and nothing said the engine sources had
// changed. This is the check that would have said so.
test('a changed byte in a repo-root cosmo patch moves the recipe', async () => {
  const { recipe } = await load();
  const before = recipe(fakeSource(BASE));
  const after = recipe(fakeSource({ ...BASE, 'engine/patches/cosmo/libtjs-cosmo.patch': 'COSMOS' }));
  assert.notStrictEqual(after, before, 'editing engine/patches/cosmo/libtjs-cosmo.patch did not move the engine identity');
});

// build-tjs.cjs's engine orchestration split into six required modules
// (source-reset, the API-floor check, the two hermeticity-gate halves, the
// ccache launcher, and the path tags). Before this test, none of them were
// engine-source entries: editing scripts/build/tjs-source-reset.cjs — which decides
// what "pristine" means before a single patch applies — moved no recipe hash, so
// the tjs cache could restore an engine built from a differently-reset checkout
// with no signal at all. ccache-launcher.cjs is the same hazard one level down:
// it decides what compiler invocation the engine is built with.
test('a changed byte in any of the split-out orchestration files moves the recipe', async () => {
  const { recipe } = await load();
  const before = recipe(fakeSource(BASE));
  for (const p of ['scripts/build/tjs-source-reset.cjs', 'scripts/build/engine-api-floor.cjs',
    'scripts/build/build-depscan.cjs', 'scripts/build/depscan-verdict.cjs',
    'scripts/build/ccache-launcher.cjs', 'scripts/platform-tag.cjs',
    'scripts/build/ar-determinism.cjs', 'scripts/build/bundle-inputs-gate.cjs',
    // One is not a module: scripts/build/provision-bundle-inputs.sh is SPAWNED, and it
    // decides what the JS bundle step is built against. Covered here for the same reason
    // as the others and because the require-graph ratchet cannot see it.
    'scripts/build/provision-bundle-inputs.sh', 'scripts/build/provision-bundle-inputs.cjs',
    'scripts/build/file-prefix-map.cjs',
    // Outside scripts/: build-tjs.cjs's cmake-3.23 comparator since fc4025e9.
    'libexec/version-compare.cjs',
    // 2026-12-14: which hunks may apply at all.
    'scripts/build/patch-hunks.cjs']) {
    const after = recipe(fakeSource({ ...BASE, [p]: `${BASE[p]}-edited` }));
    assert.notStrictEqual(after, before, `editing ${p} did not move the engine identity`);
  }
});

// Demonstrates the narrowing this file exists to catch: dropping one of the
// four from the pattern set silently drops it from the recipe, exactly as
// removing it from FILES would, and exactly what the EXPECTED_SET pin above
// (a plain equality check) fails loudly on the moment FILES itself narrows.
test('dropping a split-out module from the pattern set is a silent narrowing, which is why FILES is pinned', async () => {
  const { recipeDetail } = await load();
  const full = ['scripts/build/tjs-source-reset.cjs', 'scripts/build/engine-api-floor.cjs',
    'scripts/build/build-depscan.cjs', 'scripts/build/depscan-verdict.cjs'];
  const narrowed = full.slice(1);
  const withAll = recipeDetail(fakeSource(BASE), full).files.map((f) => f.path);
  const withoutOne = recipeDetail(fakeSource(BASE), narrowed).files.map((f) => f.path);
  assert.ok(withAll.includes('scripts/build/tjs-source-reset.cjs'));
  assert.ok(!withoutOne.includes('scripts/build/tjs-source-reset.cjs'),
    'the narrowed pattern set still covered the dropped file — the demonstration is broken, not the guard');
});

test('a glob that matches nothing is fatal, never an empty set', async () => {
  const { recipe, expand } = await load();
  const empty = { ...BASE };
  delete empty['engine/patches/a.patch'];
  delete empty['engine/patches/b.patch'];
  assert.throws(() => recipe(fakeSource(empty)), /matched no files/);
  assert.throws(() => expand(fakeSource(BASE), ['no/such/file']), /matched no files/);
});

test('the git source reads a rev without touching the working tree', async () => {
  const { recipeDetail, expand, gitSource, worktreeSource } = await load();
  const gsrc = gitSource('HEAD', REPO);
  // Deliberately narrow: `git show` is one process per file and this suite runs
  // on slow mounts. Listing the patch dir + reading one file proves the source
  // adapter; the full-tree recipe is exercised by the CLI test above.
  assert.deepStrictEqual(
    expand(gsrc, ['engine/patches/*.patch']),
    expand(worktreeSource(REPO), ['engine/patches/*.patch']),
    'git and the working tree disagree about which patches exist');
  const one = recipeDetail(gsrc, ['engine/PINS.md']);
  assert.match(one.hash, /^[0-9a-f]{64}$/);
  assert.strictEqual(one.files.length, 1);
  assert.strictEqual(one.files[0].sha,
    crypto.createHash('sha256').update(fs.readFileSync(path.join(REPO, 'engine/PINS.md'))).digest('hex'),
    'committed PINS.md and the on-disk one disagree (dirty tree?), or gitSource read the wrong blob');
});

// ---- the git-free listing IS the git listing -----------------------------------------
//
// WHY THIS GATE EXISTS. worktreeSource() used to shell out to `git ls-files`, and that made
// the engine's source set unanswerable on the machines that most need an answer: the build
// graph derives engine.compile's declared INPUTS from this expansion, and the runner checks
// declared inputs before the step runs, so a compile-only machine with no usable git was
// refused a tree that was perfectly fine (the midnightbsd guest ships no git by written
// design; the cross containers install a compiler and not a git; every docker leg is root
// over a uid-1001 bind mount, which is git's dubious-ownership refusal). It is a readdir
// now, on every platform, with no `if (git)` branch.
//
// That swap is only safe while the two listings AGREE, and "they agree" is the kind of claim
// that is true when written and quietly false later — one `.gitignore` line, one untracked
// `*.patch`, and a developer's recipe hash stops matching CI's. So on any box that has git,
// both listings are computed and every path one names and the other does not is a finding.
// scripts/engine-recipe.cjs keeps the git spelling (trackedSource) beside the one the build
// uses, for this and nothing else.
//
// A DIFFERENCE IS A REAL FINDING, not gate noise: an untracked engine source moves YOUR hash
// and will never move CI's, and a tracked-but-absent one means the recipe is about to read a
// file that is not there. Both are things the person running the suite wants to hear.
//
// THE FLOOR IS DERIVED. Every pattern in FILES must match at least one file (expand() makes
// a pattern that matched nothing fatal), so the union of the two listings cannot honestly be
// smaller than the number of patterns. A hand-written floor here would be one more number to
// go stale in the file whose whole subject is numbers going stale.
const ER = require('../../../scripts/engine-recipe.cjs');

// PURE. { fromTree, fromGit, error } -> findings/examined. Both listings arrive as arrays of
// root-relative POSIX paths, so the control can hand it a disagreement without a repo.
function scanListingAgreement(inputs) {
  const fromTree = (inputs && inputs.fromTree) || [];
  const fromGit = (inputs && inputs.fromGit) || [];
  const tree = new Set(fromTree);
  const tracked = new Set(fromGit);
  const findings = [];
  if (inputs && inputs.error) findings.push(inputs.error);
  for (const p of fromTree) {
    if (!tracked.has(p)) {
      findings.push(`the filesystem listing names '${p}' and \`git ls-files\` does not — an `
        + 'untracked or ignored engine source moves the recipe hash on THIS box and cannot '
        + 'move it in CI, so the two disagree about which engine they built. Commit it, '
        + 'delete it, or (if it is a sidecar this filesystem sprays) teach worktreeSource '
        + 'to skip it.');
    }
  }
  for (const p of fromGit) {
    if (!tree.has(p)) {
      findings.push(`\`git ls-files\` names '${p}' and the filesystem listing does not — the `
        + 'recipe is defined over what is on disk, so a tracked engine source that is not '
        + 'there is a tree the build cannot honestly hash. Restore it '
        + `(git checkout -- ${p}), or fix the exclusion that hid it.`);
    }
  }
  return { findings, examined: new Set([...fromTree, ...fromGit]).size };
}

const listingAgreementGuard = defineGuard({
  name: 'engine-recipe-listing-is-gitless-but-agrees',
  read: () => {
    const tracked = ER.trackedSource(REPO);
    if (!tracked) {
      return { skip: 'git could not list this checkout (no git, not a repository, or the '
        + 'dubious-ownership refusal) — which is exactly the machine worktreeSource() was '
        + 'made git-free for. There is nothing to compare against here; a box WITH git '
        + 'runs the comparison.' };
    }
    try {
      return { fromTree: ER.expand(ER.worktreeSource(REPO)), fromGit: ER.expand(tracked) };
    } catch (e) {
      // expand() refuses a pattern that matched nothing. Reported as a finding rather than
      // thrown, so the verdict still says how much was examined instead of the suite
      // showing a bare stack where a gate's answer belongs.
      return { fromTree: [], fromGit: [], error: `one of the two listings could not be `
        + `expanded at all: ${(e && e.message) || e}` };
    }
  },
  scan: scanListingAgreement,
  floor: ER.FILES.length,
  // One path the filesystem sees and git does not: the untracked-patch case, which is the
  // way this can go wrong without anybody editing this repo.
  control: () => ({
    fromTree: ['engine/patches/cosmo/libtjs-cosmo.patch', 'patches/work-in-progress.patch'],
    fromGit: ['engine/patches/cosmo/libtjs-cosmo.patch', 'engine/PINS.md'],
  }),
});
guardTests(listingAgreementGuard);

test('the working-tree listing asks no external program — that is what makes it portable', () => {
  const src = fs.readFileSync(SCRIPT, 'utf8');
  const body = src.slice(src.indexOf('function worktreeSource('), src.indexOf('function trackedSource('));
  assert.ok(body.length > 200, 'worktreeSource() moved or was renamed — this reader is blind');
  assert.ok(!/execFileSync|spawnSync|execSync/.test(body),
    'worktreeSource() spawns a program again. The build graph derives engine.compile\'s '
    + 'declared inputs from it and the runner checks those BEFORE the step runs, so any '
    + 'external dependency here is a refusal on every machine that lacks it — the midnightbsd '
    + 'guest ships no git by design, and the cross containers install a compiler, not a git.');
});

// ---- the recipe under the SHIM, mode by mode ----------------------------------------
//
// WHY THIS IS NOT COVERED BY THE GRAPH'S PROOF. This file was ESM using `import.meta`
// until 2026-09-21, which meant libexec/node-shim/loader.cjs could not host it and a
// node-free `./build.sh` stopped dead at the first engine step (test/build/build-graph.test.cjs
// plans the whole graph under tjs, which is the proof that lifted). But that proof only
// asks for a patch COUNT. The CLI has four more answers -- the full hash, --short,
// --files, --json -- plus a usage path that must exit 2, and a --rev mode that reads
// through `git show` instead of the filesystem. A conversion that silently broke any of
// them would leave the graph green: phase 4c-1's identical conversion broke --regen-only
// while 2,085 tests said nothing, because the covering test asserted source TEXT.
//
// So: every mode, run under BOTH engines, compared byte for byte. Two engines agreeing on
// the recipe is also the property the cache key depends on, since a leg may compute it on
// either one.
const TJS = require('../../lib/node-shim-helper.cjs').tjsPath();
const LOADER = path.join(REPO, 'libexec/node-shim/loader.cjs');
const CLI_MODES = [[], ['--short'], ['--files'], ['--json'], ['--bogus']];

// --rev is NOT in that table, and this is the trade rather than an oversight: `git show`
// is one process per file, so a full-tree `--rev HEAD` measured 20s PER ENGINE on this
// mount -- 41s added to the suite to re-prove a hash the worktree rows already prove. The
// part that is genuinely engine-specific is gitSource's spawn (binary stdout through the
// shim's sync spawn, not a string), so that is probed NARROWLY below, one file, which is
// the same bargain the gitSource test above already struck for the same reason.
const probeUnder = (exe, pre, src) => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'engine-recipe-probe-'));
  const probe = path.join(dir, 'probe.cjs');
  fs.writeFileSync(probe, src);
  try {
    return require('node:child_process')
      .spawnSync(exe, [...pre, probe], { encoding: 'utf8', cwd: REPO });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
};

test('every CLI mode answers identically under node and under the node-shim loader', (t) => {
  if (!TJS || !fs.existsSync(TJS)) {
    t.skip('no engine: neither CLODE_TJS nor the platform-tagged scratch engine resolves');
    return;
  }
  const both = (exe, pre, args) => {
    const r = require('node:child_process')
      .spawnSync(exe, [...pre, ...args], { encoding: 'utf8', cwd: REPO });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  let sawUsage = false;
  for (const args of CLI_MODES) {
    const n = both(process.execPath, [SCRIPT], args);
    const s = both(TJS, ['run', LOADER, SCRIPT], args);
    assert.deepStrictEqual(s, n,
      `engine-recipe.cjs answered differently under tjs than under node for \`${args.join(' ') || '(no args)'}\`. `
      + 'This file must stay hostable by the CJS node-shim loader -- no ESM syntax, no '
      + 'import.meta, no top-level await -- because the build graph derives the engine '
      + "steps' inputs and counts from it and the developer build runs that graph under tjs.");
    if (args[0] === '--bogus') { sawUsage = true; assert.strictEqual(n.status, 2, 'usage must exit 2'); }
    else assert.strictEqual(n.status, 0, `\`${args.join(' ')}\` failed under node: ${n.stderr}`);
  }
  assert.ok(sawUsage, 'the mode table lost its refusal row — agreement on success paths only is half a proof');
});

test('gitSource reads a rev under the shim too, and agrees with node', (t) => {
  if (!TJS || !fs.existsSync(TJS)) {
    t.skip('no engine: neither CLODE_TJS nor the platform-tagged scratch engine resolves');
    return;
  }
  // ONE ls-tree and ONE show, for the sibling test's reason: `git show` is a process per
  // file, so hashing the patch stack here would cost 20s an engine to re-prove what the
  // worktree rows prove. list() covers the ls-tree parse, recipeDetail() covers the blob read.
  const src = `const R = require(${JSON.stringify(SCRIPT)});\n`
    + `const g = R.gitSource('HEAD', ${JSON.stringify(REPO)});\n`
    + "const d = R.recipeDetail(g, ['engine/PINS.md']);\n"
    + "console.log(d.hash + ' ' + g.list('engine/patches').length);\n";
  const n = probeUnder(process.execPath, [], src);
  const s = probeUnder(TJS, ['run', LOADER], src);
  assert.strictEqual(n.status, 0, `the node half of the probe failed: ${n.stderr}`);
  assert.match(n.stdout.trim(), /^[0-9a-f]{64} \d+$/, 'the probe printed nothing useful');
  assert.ok(Number(n.stdout.trim().split(' ')[1]) > 1, 'ls-tree listed no patches — the probe is measuring nothing');
  assert.strictEqual(s.stdout, n.stdout,
    'gitSource answered differently under tjs than under node. It shells out to `git show`, '
    + "whose stdout is BINARY (no encoding) -- if the shim's sync spawn ever hands that back "
    + 'as a decoded string, every blob hashes differently and the recipe silently disagrees '
    + `between engines. tjs said: ${s.stdout || s.stderr}`);
});

function exportedEngine(t, overrides = {}) {
  const { recipeDetail } = require('../../../scripts/engine-recipe.cjs');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'engine-export-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { requireClosure } = require('../../../scripts/lib/evidence-inputs.cjs');
  const tools = requireClosure(REPO, ['scripts/build-tjs.cjs', 'scripts/engine-recipe.cjs']);
  for (const rel of new Set([...recipeDetail().files.map(f => f.path), ...tools])) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.copyFileSync(path.join(REPO, rel), path.join(root, rel));
  }
  // Empty PATH keeps even a broken preflight away from git clone.
  const env = { ...process.env, ...overrides, PATH: root, CLODE_TJS_VENDOR: path.join(root, 'vendor'),
    CLODE_TJS_BUILD: path.join(root, 'build'), CLODE_TJS_OUT: path.join(root, 'out') };
  const run = (...args) => require('node:child_process').spawnSync(process.execPath, args,
    { cwd: root, env, encoding: 'utf8' });
  return { root, run };
}

for (const name of ['quickjs-ng-extra.patch', 'lws-extra.patch', 'txiki-extra.patch',
  'unknown.patch', 'cosmo/extra.patch']) {
  test(`reject ${name} before reading any recipe bytes`, t => {
    const { root } = exportedEngine(t);
    const { worktreeSource, recipe } = require('../../../scripts/engine-recipe.cjs');
    const src = worktreeSource(root);
    src.read = () => assert.fail('started hashing before validating patches');
    fs.writeFileSync(path.join(root, 'engine/patches', name), 'extra');
    assert.throws(() => recipe(src), e => e.message.includes(path.basename(name)));
  });

  test(`reject ${name} before the source phase touches vendor`, t => {
    const { root, run } = exportedEngine(t);
    fs.writeFileSync(path.join(root, 'engine/patches', name), 'extra');
    const result = run('scripts/build-tjs.cjs', '--source-only');
    assert.notStrictEqual(result.status, 0);
    assert.ok(result.stderr.includes(path.basename(name)), result.stderr);
    assert.ok(!fs.existsSync(path.join(root, 'vendor')));
  });
}

test('an exported recipe needs no git and ignores sidecars and unrelated files', t => {
  const { root, run } = exportedEngine(t);
  for (const rel of ['engine/patches/._lws-extra.patch', 'engine/patches/notes',
    'engine/cosmo/libuv/src/unix/extra.c', 'scripts/local.toolchain.cmake']) {
    fs.writeFileSync(path.join(root, rel), 'unrelated');
  }
  const result = run('scripts/engine-recipe.cjs');
  assert.strictEqual(result.status, 0, result.stderr);
  assert.strictEqual(result.stdout.trim(), require('../../../scripts/engine-recipe.cjs').recipe());
  const guest = run('scripts/build-tjs.cjs', '--build-only');
  assert.match(guest.stderr, /--build-only: no txiki.js tree/);
});

test('a missing ordered patch cannot silently drop out of the recipe', t => {
  const { root, run } = exportedEngine(t);
  fs.unlinkSync(path.join(root, 'engine/patches/txiki-default-stack-size.patch'));
  const result = run('scripts/engine-recipe.cjs');
  assert.notStrictEqual(result.status, 0);
  assert.match(result.stderr, /txiki-default-stack-size\.patch/);
});

for (const prefix of ['quickjs-ng-', 'lws-', 'txiki-']) {
  test(`patch order refuses an undocumented ${prefix} patch`, t => {
    const { root } = exportedEngine(t);
    const dir = path.join(root, 'engine/patches');
    fs.writeFileSync(path.join(dir, prefix + 'extra.patch'), 'extra');
    const { orderedPatches } = require('../../../engine/patch-order.cjs');
    assert.throws(() => orderedPatches(prefix, dir), /extra\.patch/);
  });
}

test('a missing toolchain is caught before hashing starts', t => {
  const { root } = exportedEngine(t);
  const { worktreeSource, recipe } = require('../../../scripts/engine-recipe.cjs');
  const src = worktreeSource(root);
  src.read = () => assert.fail('started hashing before validating toolchains');
  fs.unlinkSync(path.join(root, 'scripts/netbsd.toolchain.cmake'));
  assert.throws(() => recipe(src), /netbsd\.toolchain\.cmake/);
});

test('Cosmo source preparation rejects linked overlay inputs before touching vendor', t => {
  const { root, run } = exportedEngine(t, { CLODE_TJS_TARGET: 'cosmo' });
  const link = path.join(root, 'engine/cosmo/libuv/src');
  const other = path.join(root, 'outside');
  fs.renameSync(link, other);
  fs.symlinkSync(other, link, 'junction');
  const result = run('scripts/build-tjs.cjs', '--source-only');
  assert.notStrictEqual(result.status, 0);
  assert.match(result.stderr, /libuv[/\\]src/);
  assert.ok(!fs.existsSync(path.join(root, 'vendor')));
});

test('unstamped tags hash the exact flat paths and cannot fill holes in a nested revision', async () => {
  const { recipeDetail, gitSource } = await load();
  const flat = p => p.replace('scripts/build/', 'scripts/');
  const old = Object.fromEntries(Object.entries(BASE).map(([p, bytes]) => [flat(p), bytes]));
  const revision = files => ({ ...gitSource('fixture'), ...fakeSource(files) });
  const current = { ...BASE, 'scripts/build': true };
  const expected = recipeDetail(fakeSource(old), EXPECTED_SET.map(flat));
  assert.deepStrictEqual(recipeDetail(revision(old)), expected);
  assert.notStrictEqual(recipeDetail(revision(current)).hash, expected.hash);
  const incomplete = { ...old, ...current };
  delete incomplete['scripts/build/engine-api-floor.cjs'];
  assert.throws(() => recipeDetail(revision(incomplete)), /matched no files/);
});
