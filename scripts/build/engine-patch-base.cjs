#!/usr/bin/env node
'use strict';
// engine-patch-base — the tree a new (or revised) engine patch is written against, made by a script.
//
//   node scripts/build/engine-patch-base.cjs base <name>.patch --out DIR
//       DIR becomes a copy of the pinned txiki.js checkout, reset to pristine, with every engine patch that applies
//       BEFORE <name> in build order applied (all of them, for a name not yet in engine/patches/), committed as
//       "base" in each tree a patch family applies to. Edit DIR, then:
//   node scripts/build/engine-patch-base.cjs diff DIR <name>.patch
//       writes engine/patches/<name>.patch: the file's leading `#` comment block (a `# TODO` block for a new one),
//       then `git diff` of the family's tree against "base", new files included.
//
// WHY. A patch is written against the tree the build has made by the time it applies, and until 2026-12-14 that tree
// was made by hand: copy a fully patched src/vm.c out of a scratch build, guess which later patches to back out, edit,
// diff -u. Two new patches in one week each took a round of "does not apply" to get right. The order this walks is
// the build's own (engine/patch-order.cjs), so a base made here is the base the build will apply the patch to.
//
// The checkout comes from scripts/platform-tag.cjs tjsVendorParentDir (CLODE_TJS_VENDOR honoured): run a build once
// to populate it. CommonJS, node or tjs.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { PATCHES, FAMILIES, orderedPatches } = require('../../engine/patch-order.cjs');

// The patches to apply, per family, for a base on which `name` is next: every family in full, except `name`'s own,
// which stops before it. A name in no family's list is new: everything applies.
function planBase(name, lists) {
  const plan = [];
  for (const f of FAMILIES) {
    const list = lists[f.prefix] || [];
    const at = list.indexOf(name);
    plan.push({ prefix: f.prefix, dir: f.dir, apply: at < 0 ? list.slice() : list.slice(0, at) });
  }
  return plan;
}

function familyOf(name) {
  // Longest prefix first: 'quickjs-ng-' is not a 'txiki-' patch, but be exact rather than lucky.
  const f = [...FAMILIES].sort((a, b) => b.prefix.length - a.prefix.length).find((x) => name.startsWith(x.prefix));
  if (!f) throw new Error(`engine-patch-base: ${name} names no patch family (${FAMILIES.map((x) => x.prefix).join(', ')})`);
  return f;
}

const git = (dir, args, opts = {}) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', ...opts });
const BASE_ENV = { GIT_AUTHOR_NAME: 'base', GIT_AUTHOR_EMAIL: 'base@invalid', GIT_COMMITTER_NAME: 'base', GIT_COMMITTER_EMAIL: 'base@invalid' };

function commitBase(dir) {
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '--no-verify', '--allow-empty', '-m', 'base'], { env: { ...process.env, ...BASE_ENV } });
}

// Copy `src` (a txiki.js checkout) to `out`, reset it, apply the plan, commit "base" in every family tree.
function makeBase({ src, out, name, patchesDir = PATCHES, lists, log = () => {} }) {
  if (fs.existsSync(out)) throw new Error(`engine-patch-base: ${out} exists; give a fresh --out`);
  fs.cpSync(src, out, { recursive: true, verbatimSymlinks: true });
  const { resetCheckoutToPristine } = require('./tjs-source-reset.cjs');
  resetCheckoutToPristine(out, { run: (cmd, args) => execFileSync(cmd, args, { stdio: 'ignore' }) });
  const plan = planBase(name, lists || Object.fromEntries(FAMILIES.map((f) => [f.prefix, orderedPatches(f.prefix, patchesDir)])));
  for (const step of plan) {
    const tree = path.join(out, step.dir);
    for (const p of step.apply) { git(tree, ['apply', path.join(patchesDir, p)]); log(`applied ${p}`); }
  }
  // Inner trees first: a submodule's commit is what the outer tree's base then records.
  for (const f of [...FAMILIES].reverse()) commitBase(path.join(out, f.dir));
  return plan;
}

// The patch text for `name` from the edited tree: the existing file's leading comment block, then the diff.
function diffPatch({ out, name, patchesDir = PATCHES }) {
  const tree = path.join(out, familyOf(name).dir);
  git(tree, ['add', '-A']);
  const diff = git(tree, ['diff', '--cached', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', 'HEAD']);
  if (!diff.trim()) throw new Error(`engine-patch-base: nothing changed in ${tree} since base`);
  const file = path.join(patchesDir, name);
  const header = fs.existsSync(file)
    ? fs.readFileSync(file, 'utf8').split('\n').filter((l, i, a) => a.slice(0, i + 1).every((x) => x.startsWith('#'))).join('\n')
    : `# ${name.replace(/\.patch$/, '').toUpperCase()}: TODO — what this changes, why, and what holds it.`;
  return `${header}\n${diff}`;
}

function main(argv) {
  const [verb, ...rest] = argv;
  const flag = (n) => { const i = rest.indexOf(n); return i < 0 ? null : rest.splice(i, 2)[1]; };
  if (verb === 'base') {
    const out = flag('--out'); const [name] = rest;
    if (!name || !out) throw new Error('usage: engine-patch-base.cjs base <name>.patch --out DIR');
    familyOf(name);
    const src = path.join(require('../platform-tag.cjs').tjsVendorParentDir(), 'txiki.js');
    if (!fs.existsSync(path.join(src, 'CMakeLists.txt'))) throw new Error(`engine-patch-base: no txiki.js checkout at ${src} (build an engine once, or set CLODE_TJS_VENDOR)`);
    makeBase({ src, out: path.resolve(out), name, log: (m) => console.log(m) });
    console.log(`base for ${name} at ${out}; edit it, then: node scripts/build/engine-patch-base.cjs diff ${out} ${name}`);
  } else if (verb === 'diff') {
    const [out, name] = rest;
    if (!out || !name) throw new Error('usage: engine-patch-base.cjs diff DIR <name>.patch');
    const text = diffPatch({ out: path.resolve(out), name });
    fs.writeFileSync(path.join(PATCHES, name), text);
    console.log(`wrote engine/patches/${name}; a new txiki- patch also needs its place in TXIKI_PATCH_ORDER (engine/patch-order.cjs)`);
  } else {
    throw new Error('usage: engine-patch-base.cjs base <name>.patch --out DIR | diff DIR <name>.patch');
  }
}

if (require.main === module) {
  try { main(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exitCode = 1; }
}

module.exports = { planBase, familyOf, makeBase, diffPatch };
