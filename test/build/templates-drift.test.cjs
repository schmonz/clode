'use strict';
// The templates-drift REPORT is the product, so this tests the report: that it
// names the changed files, names the commits, and states the remedy. "Something
// drifted" is the useless answer that the old (vacuous) tjsPin check already
// gave; the reason this check exists is that it can say WHICH engine fixes are
// missing from what users download, and WHO to ask.
//
// Offline by construction: the pure functions take data. The network path
// (fetchManifest) and the git path (publishedRecipe) are exercised by running
// the CLI in CI, where a real release and real history exist.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { pathToFileURL } = require('node:url');

const SCRIPT = path.resolve(__dirname, '../../scripts/release/templates-drift.mjs');
const load = () => import(pathToFileURL(SCRIPT).href);

const PUB = { files: [
  { path: 'scripts/build-tjs.cjs', sha: 'a'.repeat(64) },
  { path: 'engine/PINS.md', sha: 'b'.repeat(64) },
  { path: 'engine/patches/gone.patch', sha: 'c'.repeat(64) },
] };
const CUR = { files: [
  { path: 'scripts/build-tjs.cjs', sha: 'a'.repeat(64) },
  { path: 'engine/PINS.md', sha: 'b'.repeat(64) },
  { path: 'engine/patches/new.patch', sha: 'd'.repeat(64) },
] };

test('diffRecipes names added / removed / modified files, sorted', async () => {
  const { diffRecipes } = await load();
  assert.deepStrictEqual(diffRecipes(PUB, CUR), [
    { path: 'engine/patches/gone.patch', status: 'removed' },
    { path: 'engine/patches/new.patch', status: 'added' },
  ]);
  const modified = diffRecipes(PUB, { files: [...PUB.files.slice(0, 2), { path: 'engine/patches/gone.patch', sha: 'e'.repeat(64) }] });
  assert.deepStrictEqual(modified, [{ path: 'engine/patches/gone.patch', status: 'modified' }]);
  assert.deepStrictEqual(diffRecipes(PUB, PUB), []);
});

const ARGS = {
  repo: 'schmonz/clode',
  tag: 'v0.20260801.2',
  asset: 'templates-26.6.0-1a230d3.json',
  publishedAt: '2026-08-02T05:25:51Z',
  pin: '26.6.0-1a230d3',
  publishedHash: '1'.repeat(64),
  currentHash: '2'.repeat(64),
  head: 'deadbee',
  derivedFrom: 'computed from v0.20260801.2',
};

test('the drift report names the files, the commits, and the remedy', async () => {
  const { renderReport, diffRecipes } = await load();
  const out = renderReport({
    ...ARGS,
    changed: diffRecipes(PUB, CUR),
    commits: ['906af8b fix(node-shim): surface real uid/gid from FSS.stat'],
  });
  assert.match(out, /ENGINE TEMPLATE DRIFT/);
  assert.match(out, /engine\/patches\/new\.patch/);
  assert.match(out, /906af8b fix\(node-shim\)/);
  assert.match(out, /v0\.20260801\.2/);
  assert.match(out, /REMEDY: cut a release/);
  // The remedy must forbid the obvious wrong fix out loud: this check is red
  // because the published engines really are stale, not because it is too strict.
  assert.match(out, /NOT to relax, skip,\s*\n?or re-baseline/);
});

test('an in-sync tree reports in sync and lists no commits', async () => {
  const { renderReport } = await load();
  const out = renderReport({ ...ARGS, currentHash: ARGS.publishedHash, changed: [], commits: [] });
  assert.match(out, /engine templates are in sync/);
  assert.doesNotMatch(out, /REMEDY/);
  assert.doesNotMatch(out, /DRIFT/);
});

test('drift with an empty commit list says so rather than implying nobody did it', async () => {
  const { renderReport, diffRecipes } = await load();
  const out = renderReport({ ...ARGS, changed: diffRecipes(PUB, CUR), commits: [] });
  assert.match(out, /should be impossible — investigate/);
});

test('a manifest carrying its own recipe field is preferred over the tag derivation', async () => {
  const { check } = await load();
  const fs = require('node:fs');
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tdrift-'));
  const file = path.join(dir, 'templates-x.json');
  // A bogus tag: if the recipe field were ignored, deriving from it would throw.
  fs.writeFileSync(file, JSON.stringify({ schema: 2, tjsPin: 'x', recipe: 'f'.repeat(64), targets: {} }));
  const res = await check({ repo: 'schmonz/clode', tag: 'no-such-tag-ever', manifestFile: file });
  assert.strictEqual(res.publishedHash, 'f'.repeat(64));
  assert.strictEqual(res.drifted, true);
  assert.match(res.report, /manifest\.recipe/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('--manifest without --tag refuses rather than guessing a baseline', async () => {
  const { check } = await load();
  // A manifest with NO recipe: the baseline can only come from the tag's tree,
  // so refusing is right. (A manifest that states its own recipe needs no tag —
  // the row below. This used to pass a nonexistent path, which worked only
  // because the tag check ran before the file was ever read.)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drift-notag-'));
  const file = path.join(dir, 'templates.json');
  fs.writeFileSync(file, JSON.stringify({ schema: 2, tjsPin: 'x', targets: {} }));
  await assert.rejects(() => check({ repo: 'schmonz/clode', manifestFile: file }), /needs --tag/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('--manifest with a stamped recipe needs no --tag', async () => {
  const { check } = await load();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drift-stamped-'));
  const file = path.join(dir, 'templates.json');
  fs.writeFileSync(file, JSON.stringify({ schema: 2, tjsPin: 'x', recipe: 'f'.repeat(64), targets: {} }));
  // Reaches the comparison (and reports drift, since f*64 is not this tree) —
  // the point is that it does NOT refuse for want of a tag.
  const res = await check({ repo: 'schmonz/clode', manifestFile: file }).catch((e) => e);
  assert.doesNotMatch(String(res && res.message || res.report || ''), /needs --tag/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an unreadable manifest says so, instead of surfacing a raw ENOENT', async () => {
  const { check } = await load();
  await assert.rejects(() => check({ repo: 'schmonz/clode', manifestFile: '/nonexistent' }),
    /cannot read the manifest/);
});

test('--manifest with a stamped recipe works with no GitHub origin and no GITHUB_REPOSITORY', () => {
  // Plan-2b regression: check() resolved the repo slug eagerly, so a checkout with
  // no github origin remote (the baude-dev container's rsync'd tree) failed with
  // "cannot determine the GitHub repo" on a path that needs no network and no slug.
  // insteadOf makes `git remote get-url origin` return a non-github URL here, whether the origin is ssh (a clone)
  // or https (GitHub Actions); a remote.origin.url override would not hide it.
  const { spawnSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drift-noorigin-'));
  const file = path.join(dir, 'templates.json');
  fs.writeFileSync(file, JSON.stringify({ schema: 2, tjsPin: 'x', recipe: 'f'.repeat(64), targets: {} }));
  const env = { ...process.env, GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: 'url.https://example.invalid/.insteadOf', GIT_CONFIG_VALUE_0: 'git@github.com:',
    GIT_CONFIG_KEY_1: 'url.https://example.invalid/.insteadOf', GIT_CONFIG_VALUE_1: 'https://github.com/' };
  delete env.GITHUB_REPOSITORY;
  const r = spawnSync(process.execPath, [SCRIPT, '--manifest', file], { encoding: 'utf8', env });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.doesNotMatch(r.stdout + r.stderr, /cannot determine the GitHub repo/);
  assert.match(r.stdout, /manifest\.recipe/);
});
