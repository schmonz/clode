'use strict';
// Run fail-loud shim children with module resolution ISOLATED from the repo's own
// node_modules: copy bun-shim.cjs (and unicode-text.cjs, rg-native.cjs, rg-regex.cjs, rg-walk.cjs and rg-types.cjs, the
// companions it requires from its own directory; see test/shim/shim-companions.test.cjs) into a temp dir OUTSIDE the
// repo and require it from there, with cwd in that temp dir. Then `require("ws")`
// (in the shim AND in the body) walks up a clean chain and can't reach
// <repo>/node_modules — so a stray root `npm install` can't make the deps
// spuriously resolvable and defeat the fail-loud assertions. NODE_PATH is still
// honored (appended after the clean walk) for the "fake dep" cases.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

let _dir = null;
function isoDir() {
  if (_dir && fs.existsSync(_dir)) return _dir;
  _dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-shimiso-'));
  fs.copyFileSync(path.resolve(__dirname, '../../libexec/bun-shim.cjs'), path.join(_dir, 'bun-shim.cjs'));
  fs.copyFileSync(path.resolve(__dirname, '../../libexec/unicode-text.cjs'), path.join(_dir, 'unicode-text.cjs'));
  fs.copyFileSync(path.resolve(__dirname, '../../libexec/rg-native.cjs'), path.join(_dir, 'rg-native.cjs'));
  fs.copyFileSync(path.resolve(__dirname, '../../libexec/rg-regex.cjs'), path.join(_dir, 'rg-regex.cjs'));
  for (const c of ['rg-walk.cjs', 'rg-types.cjs', 'rg-entry.cjs', 'path-lookup.cjs', 'version-compare.cjs']) fs.copyFileSync(path.resolve(__dirname, '../../libexec', c), path.join(_dir, c));
  return _dir;
}
// Run `node -e '<prelude requiring the isolated shim as Bun>; <body>'`. env overrides
// (e.g. NODE_PATH for fake-dep cases) merge over a base with NODE_PATH cleared.
// `preamble`, if given, runs BEFORE the shim is required (e.g. to inject a fake
// native WebSocket + fake `tjs` global) — backward-compatible with 1- and 2-arg calls.
function runShimChild(body, env = {}, preamble = '') {
  const dir = isoDir();
  const shim = path.join(dir, 'bun-shim.cjs');
  return spawnSync(process.execPath,
    ['-e', `${preamble ? preamble + '\n' : ''}const Bun=require(${JSON.stringify(shim)});\n${body}`],
    { encoding: 'utf8', cwd: dir, env: { ...process.env, NODE_PATH: '', ...env } });
}
module.exports = { isoDir, runShimChild, shimPath: () => path.join(isoDir(), 'bun-shim.cjs') };
