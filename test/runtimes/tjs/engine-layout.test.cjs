'use strict';
// The engine's live build inputs live under engine/, and nothing live names where they used to be.
//
// WHY. Until 2026-12-14 the engine's pins and patches sat in spike/quickjs/ (a directory whose own README said
// "NON-PRODUCTION ... Nothing here ships") and its three cosmo patches in a top-level patches/, so "where is the
// engine?" had two wrong-looking answers and every new patch was filed under a spike. engine/ holds PINS.md, every
// patch (engine/patches/*.patch; cosmo's under engine/patches/cosmo/), the atomic shim, the CA provenance record and
// the bytecode oracle. spike/quickjs/ is the archive of the measurements that chose this engine.
//
// THE GUARD: no tracked file a build, a test or CI reads (scripts/, libexec/, .github/, test/, build.sh,
// BACKLOG.md) names a moved path, in slash form or as path.join segments; a stale path is how a test ends up
// silently skipping on every box but the one with leftovers (test/shim/connect-refusal-wording.test.cjs read the old
// in-repo vendor checkout until this guard). History (CHANGELOG.md, docs/superpowers/**) keeps the old names.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { defineGuard, guardTests } = require('../../guard.cjs');

const REPO = path.resolve(__dirname, '../../..');
const SELF = 'test/runtimes/tjs/engine-layout.test.cjs';  // its own patterns spell every old path
const OLD = [
  /spike\/quickjs\/(?:PINS\.md|patches\b|atomic-shim\.c|tls-cacert-provenance\.json|bc-le-oracle\.mjs|vendor\b)/,
  // CI's VM-guest scripts moved to ci/guest/ the same day; the rest of qemu/ is the spike's archive
  /spike\/quickjs\/qemu\/(?:ci-guest-|ci-sparc-driver|sparc-images|CI-IMAGES)/,
  /['"]spike['"],\s*['"]quickjs['"]/,
  // and a regular expression's escaped spelling of the same paths (test/build/templates-drift.test.cjs matched one)
  /spike\\\/quickjs\\\/(?:PINS|patches|atomic|tls-cacert|bc-le|vendor|qemu\\\/(?:ci-|sparc-images|CI-IMAGES))/,
  /(?:^|[\s'"`(])patches\/(?:lib[\w-]*-cosmo\.patch|\*\.patch)/,
  // repo-rooted only: a test's own temp `path.join(root, 'patches')` is not the old location
  /join\(\s*(?:repo|REPO|repoRoot|ROOT_DIR)\s*,\s*['"]patches['"]/,
];

function scan({ files }) {
  const findings = [];
  for (const [file, text] of files) {
    text.split('\n').forEach((line, i) => {
      for (const re of OLD) if (re.test(line)) { findings.push(`${file}:${i + 1}: names a pre-engine/ path: ${line.trim().slice(0, 120)}`); break; }
    });
  }
  return { findings, examined: files.length, note: `${files.length} live file(s)` };
}

guardTests(defineGuard({
  name: 'engine-layout',
  // Measured 2026-12-14: 992 tracked files under the scanned roots; the floor catches a scan gone blind.
  floor: 300,
  read: () => {
    const list = execFileSync('git', ['ls-files', '-z', 'scripts', 'libexec', '.github', 'test', 'build.sh', 'BACKLOG.md'],
      { cwd: REPO, encoding: 'utf8' }).split('\0').filter((f) => f && f !== SELF && !/\.(?:png|gz|bin|zst|woff2?)$/.test(f));
    return { files: list.map((f) => [f, fs.readFileSync(path.join(REPO, f), 'utf8')]) };
  },
  scan,
  control: () => ({ files: [
    ['a.cjs', "const P = path.join(REPO, 'spike', 'quickjs', 'patches');"],
    ['b.yml', 'cat spike/quickjs/PINS.md'],
    ['c.cjs', "const cosmo = path.join(repo, 'patches');"],
    ['d.cjs', 'const ok = path.join(REPO, "engine", "patches");'],
  ] }),
}));

test('engine/patches holds the txiki, quickjs-ng and lws patches; engine/patches/cosmo holds exactly the cosmo three', () => {
  const top = fs.readdirSync(path.join(REPO, 'engine', 'patches')).filter((f) => f.endsWith('.patch'));
  assert.ok(top.length > 0);
  assert.deepStrictEqual(top.filter((f) => /cosmo/.test(f) && !/^(?:txiki|quickjs-ng|lws)-/.test(f)), []);
  assert.deepStrictEqual(fs.readdirSync(path.join(REPO, 'engine', 'patches', 'cosmo')).sort(),
    ['libtjs-cosmo.patch', 'libuv-cosmo.patch', 'libwebsockets-cosmo.patch']);
  assert.ok(fs.existsSync(path.join(REPO, 'engine', 'PINS.md')));
});

test('the control names four pre-engine/ spellings and passes engine/', () => {
  const r = scan({ files: [
    ['a.cjs', "path.join(REPO, 'spike', 'quickjs', 'patches')"], ['b.yml', 'cat spike/quickjs/PINS.md'],
    ['c.cjs', "path.join(repo, 'patches')"], ['d.cjs', 'path.join(REPO, "engine", "patches")'],
    ['e.cjs', 'assert.match(out, /spike\\/quickjs\\/patches\\/new\\.patch/);'],
  ] });
  assert.deepStrictEqual(r.findings.map((f) => f.split(':')[0]), ['a.cjs', 'b.yml', 'c.cjs', 'e.cjs']);
});
