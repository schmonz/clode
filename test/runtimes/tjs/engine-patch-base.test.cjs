'use strict';
// scripts/build/engine-patch-base.cjs: the base a new engine patch is written against is the tree the build has made by the
// time that patch applies (engine/patch-order.cjs's order), and a patch written on it applies where the build puts it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { planBase, familyOf, makeBase, diffPatch } = require('../../../scripts/build/engine-patch-base.cjs');

// Text as the tree holds it, line endings aside: a Windows runner's git (core.autocrlf=true) checks the pristine tree
// out with CRLF, and the patches still apply there, as they do in the build.
const lf = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');

const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8',
  env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });

test('planBase: the named patch\'s family stops before it; every other family applies in full; a new name applies all', () => {
  const lists = { 'txiki-': ['txiki-a.patch', 'txiki-b.patch', 'txiki-c.patch'], 'quickjs-ng-': ['quickjs-ng-x.patch'], 'lws-': [] };
  assert.deepStrictEqual(planBase('txiki-b.patch', lists).map((s) => s.apply),
    [['txiki-a.patch'], ['quickjs-ng-x.patch'], []]);
  assert.deepStrictEqual(planBase('txiki-new.patch', lists)[0].apply, lists['txiki-']);
  assert.deepStrictEqual(planBase('quickjs-ng-x.patch', lists).map((s) => s.apply), [lists['txiki-'], [], []]);
  assert.strictEqual(familyOf('quickjs-ng-x.patch').dir, 'deps/quickjs');
  assert.throws(() => familyOf('libuv-cosmo.patch'), /names no patch family/);
});

test('a patch rewritten on its base applies where the build applies it, to the same tree', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'patch-base-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // A pinned checkout: one file at the top, and the two submodule trees the other families patch.
  const src = path.join(root, 'txiki.js');
  for (const d of ['', 'deps/quickjs', 'deps/libwebsockets']) {
    fs.mkdirSync(path.join(src, d), { recursive: true });
    fs.writeFileSync(path.join(src, d, 'f.c'), 'one\ntwo\nthree\n');
    git(path.join(src, d), 'init', '-q'); git(path.join(src, d), 'add', '-A'); git(path.join(src, d), 'commit', '-qm', 'pin');
  }
  // Two txiki patches, the second editing a line the first adds: b applies only on a base that has a.
  const patches = path.join(root, 'patches'); fs.mkdirSync(patches);
  const mk = (name, from, to) => {
    const w = path.join(root, `w-${name}`); fs.mkdirSync(w); fs.writeFileSync(path.join(w, 'f.c'), from);
    git(w, 'init', '-q'); git(w, 'add', '-A'); git(w, 'commit', '-qm', 'x'); fs.writeFileSync(path.join(w, 'f.c'), to);
    fs.writeFileSync(path.join(patches, name), `# ${name}: a test patch\n${git(w, 'diff', '--src-prefix=a/', '--dst-prefix=b/')}`);
  };
  mk('txiki-a.patch', 'one\ntwo\nthree\n', 'one\ntwo\nadded by a\nthree\n');
  mk('txiki-b.patch', 'one\ntwo\nadded by a\nthree\n', 'one\ntwo\nadded by a, edited by b\nthree\n');
  const lists = { 'txiki-': ['txiki-a.patch', 'txiki-b.patch'], 'quickjs-ng-': [], 'lws-': [] };

  const out = path.join(root, 'base');
  makeBase({ src, out, name: 'txiki-b.patch', patchesDir: patches, lists });
  assert.strictEqual(lf(path.join(out, 'f.c')), 'one\ntwo\nadded by a\nthree\n', 'a applied, b not');
  // "Edit" the base as the patch's author would, and write the patch from it.
  git(out, 'apply', path.join(patches, 'txiki-b.patch'));
  const text = diffPatch({ out, name: 'txiki-b.patch', patchesDir: patches });
  assert.match(text, /^# txiki-b\.patch: a test patch\n/, 'the comment block is kept');
  // The rewritten patch applies on a fresh base and gives the tree the original did.
  fs.writeFileSync(path.join(patches, 'txiki-b.patch'), text);
  const again = path.join(root, 'again');
  makeBase({ src, out: again, name: 'txiki-b.patch', patchesDir: patches, lists });
  git(again, 'apply', path.join(patches, 'txiki-b.patch'));
  assert.strictEqual(lf(path.join(again, 'f.c')), 'one\ntwo\nadded by a, edited by b\nthree\n');
  // A fresh --out is required: never patch over an existing tree.
  assert.throws(() => makeBase({ src, out: again, name: 'txiki-b.patch', patchesDir: patches, lists }), /exists/);
});
