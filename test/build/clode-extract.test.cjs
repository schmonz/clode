'use strict';
// Unit tests for libexec/clode-extract.cjs — the JS port of bin/clode's
// extract_if_needed (in-process extract-on-change caching). Mirrors the sh-side
// coverage in test/test_selfupdate.bats (miss/hit/provider-upgrade/shim-refresh)
// and test/test_keying.bats (extractor-sig change re-extracts an unchanged binary).
// Real "bundle" fixtures come from test/lib/mkfixture.cjs.
const { test } = require('node:test');
const { throwawayHome } = require('../lib/throwaway-home.cjs');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const { extractIfNeeded } = require('../../libexec/clode-extract.cjs');

const REPO = path.resolve(__dirname, '../..');
const NODE = process.env.CLODE_NODE || process.execPath;

// A scenario: a temp libexec (copy of the real one so extract-claude-js.cjs +
// bun-shim.cjs are present and editable without touching the shipped tree), a
// synthetic provider binary, and a per-key cache dir.
function setup(label) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-extract-'));
  const libexec = path.join(root, 'libexec');
  fs.cpSync(path.join(REPO, 'libexec'), libexec, { recursive: true });
  const bin = path.join(root, 'claude');
  execFileSync(NODE, [path.join(REPO, 'test', 'lib', 'mkfixture.cjs'), bin, label]);
  const cacheDir = path.join(root, 'cache', 'KEY');
  return { root, libexec, bin, cacheDir };
}

function cleanup(s) { fs.rmSync(s.root, { recursive: true, force: true }); }

// Capture the (verbose-gated) clode_log lines so a re-extract vs cache-hit is
// observable the way the bats suite reads clode's chatter.
function run(s, extra = {}) {
  const logs = [];
  extractIfNeeded({
    bin: s.bin, cacheDir: s.cacheDir, libexec: s.libexec, node: NODE,
    verbose: true, log: (m) => logs.push(m), ...extra,
  });
  return logs;
}

function boot(cacheDir) {
  return spawnSync(NODE, [path.join(cacheDir, 'cli.cjs')], { encoding: 'utf8', env: { ...process.env, ...throwawayHome(`${cacheDir}-home`) } });
}

test('first call: cache miss extracts cli.cjs + shim + sig, and boots the fixture', () => {
  const s = setup('v1');
  try {
    const logs = run(s);
    assert.ok(fs.existsSync(path.join(s.cacheDir, 'cli.cjs')), 'cli.cjs written');
    assert.ok(fs.existsSync(path.join(s.cacheDir, 'bun-shim.cjs')), 'shim copied');
    for (const c of ['unicode-text.cjs', 'rg-native.cjs', 'rg-regex.cjs', 'rg-walk.cjs', 'rg-types.cjs', 'rg-entry.cjs', 'path-lookup.cjs', 'version-compare.cjs']) assert.ok(fs.existsSync(path.join(s.cacheDir, c)), `${c} copied`);
    assert.ok(fs.existsSync(path.join(s.cacheDir, '.extractor-sig')), 'sig written');
    assert.ok(logs.some((l) => l.includes('extracting JS')), 'logged extract');
    assert.ok(!logs.some((l) => l.includes('re-extracting')), 'not a re-extract');
    const r = boot(s.cacheDir);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stdout, /CLODE-FIXTURE v1/);
  } finally { cleanup(s); }
});

test('second call, unchanged: cache hit, no re-extract', () => {
  const s = setup('v1');
  try {
    run(s); // warm
    const cli = path.join(s.cacheDir, 'cli.cjs');
    const mtime = fs.statSync(cli).mtimeMs;
    const logs = run(s);
    assert.ok(!logs.some((l) => l.includes('extracting JS')), 'no extract log');
    assert.strictEqual(fs.statSync(cli).mtimeMs, mtime, 'cli.cjs untouched');
  } finally { cleanup(s); }
});

test('provider upgrade (new binary sig via new key) re-extracts to the new label', () => {
  const s = setup('v1');
  try {
    run(s); // warm v1
    // A provider upgrade lands in a NEW cache key dir (the sh keys off the binary);
    // rewrite the fixture and extract into a fresh cacheDir.
    execFileSync(NODE, [path.join(REPO, 'test', 'lib', 'mkfixture.cjs'), s.bin, 'v2-updated']);
    s.cacheDir = path.join(s.root, 'cache', 'KEY2');
    run(s);
    const r = boot(s.cacheDir);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stdout, /CLODE-FIXTURE v2-updated/);
  } finally { cleanup(s); }
});

test('changed extractor-sig re-extracts even with an unchanged binary', () => {
  const s = setup('v1');
  try {
    run(s); // warm; writes .extractor-sig
    // Unchanged extractor -> cache hit, no re-extract.
    let logs = run(s);
    assert.ok(!logs.some((l) => l.includes('extracting JS')), 'cache hit');
    // Change the extractor file's size/mtime -> sig differs -> must re-extract.
    fs.appendFileSync(path.join(s.libexec, 'extract-claude-js.cjs'), '\n// clode-test touch\n');
    logs = run(s);
    assert.ok(logs.some((l) => l.includes('re-extracting JS')), 're-extract logged');
    // .extractor-sig now reflects the changed extractor — AND the provider's platform,
    // which joined the key so a linux carve of a version can never be served to a darwin
    // build of the same version (test/build/extract-cache-key.test.cjs). This fixture's "binary"
    // is not a real container, so it lands in the 'unknown' bucket.
    const { cacheSignature, extractorSigOf } = require('../../libexec/clode-extract.cjs');
    const { providerPlatformOf } = require('../../libexec/extract-claude-js.cjs');
    const newSig = cacheSignature({
      // extractorSigOf, so this asserts against the REAL composition rather than a copy of
      // it: the staged artifact is shaped by the merger (libexec/scc-merge.cjs) as well as
      // the extractor, and a copy here would keep passing while the two drifted apart.
      extractorSig: extractorSigOf(s.libexec),
      providerPlatform: providerPlatformOf(s.bin),
    });
    const stored = fs.readFileSync(path.join(s.cacheDir, '.extractor-sig'), 'utf8').trim();
    assert.strictEqual(stored, newSig);
  } finally { cleanup(s); }
});

test('changed shim: cache hit but the cached bun-shim is refreshed from source', () => {
  const s = setup('v1');
  try {
    run(s); // warm
    const cli = path.join(s.cacheDir, 'cli.cjs');
    const cliMtime = fs.statSync(cli).mtimeMs;
    // Simulate a stale cached shim.
    const cached = path.join(s.cacheDir, 'bun-shim.cjs');
    fs.writeFileSync(cached, 'STALE-SHIM\n');
    const logs = run(s);
    assert.ok(logs.some((l) => l.includes('refreshed cached bun-shim')), 'shim refreshed');
    assert.ok(!logs.some((l) => l.includes('extracting JS')), 'not re-extracted');
    // The cached shim matches source again, and cli.cjs was left alone.
    const src = fs.readFileSync(path.join(s.libexec, 'bun-shim.cjs'));
    assert.ok(fs.readFileSync(cached).equals(src), 'cached shim == source');
    assert.strictEqual(fs.statSync(cli).mtimeMs, cliMtime, 'cli.cjs untouched');
  } finally { cleanup(s); }
});

// Fix round 1 (task-5 review, Important): the cache-hit branch used to copy
// unicode-text.cjs ONLY as a side effect of the SHIM differing (nested inside
// `if (!filesEqual(srcShim, cacheShim))`). Neither companion's bytes are part of
// .extractor-sig (extractorSigOf covers only the extractor/merger), so a warm cache
// with an UNCHANGED bun-shim.cjs but a regenerated unicode-text.cjs (a routine table
// update) kept serving the STALE cached copy forever — silently mis-sizing text. This
// mirrors the "changed shim" case just above, but changes the OTHER companion alone,
// leaving the shim untouched, so it can only pass if each companion is refreshed
// independently.
// Each companion (test/shim/shim-companions.test.cjs: unicode-text.cjs, rg-native.cjs, rg-regex.cjs, rg-walk.cjs, rg-types.cjs, rg-entry.cjs), alone.
for (const companion of ['unicode-text.cjs', 'rg-native.cjs', 'rg-regex.cjs', 'rg-walk.cjs', 'rg-types.cjs', 'rg-entry.cjs', 'path-lookup.cjs', 'version-compare.cjs']) {
  const stem = companion.replace(/\.cjs$/, '');
  test(`changed ${companion} ALONE: cache hit but the cached companion is refreshed from source, shim untouched`, () => {
    const s = setup('v1');
    try {
      run(s); // warm
      const cli = path.join(s.cacheDir, 'cli.cjs');
      const cliMtime = fs.statSync(cli).mtimeMs;
      const cachedShim = path.join(s.cacheDir, 'bun-shim.cjs');
      const shimBytesBefore = fs.readFileSync(cachedShim);
      // Simulate a stale cached companion — the shim is left EXACTLY as the cache-hit
      // path last wrote it, so filesEqual(srcShim, cacheShim) stays true.
      const cached = path.join(s.cacheDir, companion);
      fs.writeFileSync(cached, `STALE-${stem}\n`);
      const logs = run(s);
      assert.ok(logs.some((l) => l.includes(`refreshed cached ${stem}`)), `${stem} refreshed`);
      assert.ok(!logs.some((l) => l.includes('extracting JS')), 'not re-extracted');
      // The cached companion matches source again, cli.cjs was left alone, and the
      // shim — never touched by this scenario — is byte-identical to what it was.
      const src = fs.readFileSync(path.join(s.libexec, companion));
      assert.ok(fs.readFileSync(cached).equals(src), `cached ${stem} == source`);
      assert.strictEqual(fs.statSync(cli).mtimeMs, cliMtime, 'cli.cjs untouched');
      assert.ok(fs.readFileSync(cachedShim).equals(shimBytesBefore), 'shim untouched');
    } finally { cleanup(s); }
  });
}

// A cache warmed before a companion existed (no rg-native.cjs beside the shim) is not a hit:
// the shim it would serve requires a file that is not there.
test('a cache missing a companion is not a hit: the companion is staged', () => {
  const s = setup('v1');
  try {
    run(s); // warm
    fs.rmSync(path.join(s.cacheDir, 'rg-native.cjs'));
    run(s);
    const src = fs.readFileSync(path.join(s.libexec, 'rg-native.cjs'));
    assert.ok(fs.readFileSync(path.join(s.cacheDir, 'rg-native.cjs')).equals(src), 'rg-native.cjs staged');
  } finally { cleanup(s); }
});

test('loud failure: a non-bundle binary throws and does not cache cli.cjs', () => {
  const s = setup('v1');
  try {
    // A file with no @bun-cjs marker: pickEntry/verify path fails.
    fs.writeFileSync(s.bin, 'not a bundle');
    assert.throws(() => run(s));
    assert.ok(!fs.existsSync(path.join(s.cacheDir, 'cli.cjs')), 'no cli.cjs cached');
  } finally { cleanup(s); }
});

// EXTRACT-TO-TEMP-THEN-RENAME (2026-11-21): a reader sharing the cache never sees a partial stage. Two concurrent
// suites served a half-written, UNMERGED graph.json from the oracle stage cache because it was written in place
// under the previous .extractor-sig. Every write of a (re-)extraction now goes to this process's own temp name, the
// stale sig is gone before the first byte, and the stage reaches its real names by rename, with the sig last.
test('a re-extraction writes nothing at the real names and keeps no sig until the stage is whole', () => {
  const s = setup('v1');
  try {
    run(s);
    const cli = path.join(s.cacheDir, 'cli.cjs'), sig = path.join(s.cacheDir, '.extractor-sig');
    fs.writeFileSync(sig, 'another-extractor\n');           // a stale entry: this extractor re-extracts
    const seen = [];
    const orig = { writeFileSync: fs.writeFileSync, openSync: fs.openSync, renameSync: fs.renameSync };
    const note = (op, p) => seen.push({ op, p: String(p), sig: fs.existsSync(sig) });
    fs.writeFileSync = function (p, ...a) { if (typeof p === 'string') note('write', p); return orig.writeFileSync.call(this, p, ...a); };
    fs.openSync = function (p, flags, ...a) { if (typeof p === 'string' && /[wa]/.test(String(flags))) note('open', p); return orig.openSync.call(this, p, flags, ...a); };
    fs.renameSync = function (a, b) { note('rename', b); return orig.renameSync.call(this, a, b); };
    try { run(s); } finally { Object.assign(fs, orig); }
    const intoCache = seen.filter((x) => x.p.startsWith(s.cacheDir));
    assert.ok(intoCache.length > 0, 'the re-extraction wrote into the cache');
    for (const x of intoCache) {
      if (x.p === sig) continue;
      assert.strictEqual(x.sig, false, `${x.op} ${x.p} happened while a sig still stood`);
      if (x.op !== 'rename') assert.notStrictEqual(x.p, cli, 'cli.cjs was written in place, not renamed into place');
    }
    assert.ok(intoCache.some((x) => x.op === 'rename' && x.p === cli), 'cli.cjs arrived by rename');
    const last = intoCache[intoCache.length - 1];
    assert.deepStrictEqual([last.op, last.p], ['write', sig], 'the sig is written last');
    assert.deepStrictEqual(fs.readdirSync(s.cacheDir).filter((n) => n.includes('.tmp-')), [], 'no temp left behind');
  } finally { cleanup(s); }
});
test('a failed extraction leaves neither its temps nor a partial cli.cjs', () => {
  const s = setup('v1');
  try {
    run(s);
    fs.writeFileSync(path.join(s.cacheDir, '.extractor-sig'), 'another-extractor\n');
    fs.writeFileSync(s.bin, 'not a bundle');
    assert.throws(() => run(s));
    const left = fs.readdirSync(s.cacheDir);
    assert.deepStrictEqual(left.filter((n) => n.includes('.tmp-') || n === 'cli.cjs' || n === '.extractor-sig'), []);
  } finally { cleanup(s); }
});
