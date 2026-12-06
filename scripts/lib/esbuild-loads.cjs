'use strict';
// Whether esbuild loads AND runs from a toolchain dir, asked of a FRESH node.
//
// WHY A CHILD. A node process that once failed to resolve a package keeps failing to resolve it,
// even after the files are back and even through a brand-new createRequire: its package.json and
// resolution caches outlive the repair. build-clode-main.mjs asked in-process, so a toolchain
// cache the macOS $TMPDIR reaper had emptied (files older than 3 days by atime) went: probe fails,
// `npm ci` repairs it, probe fails AGAIN in the same process, "esbuild does not load ... even after
// npm ci reported success" (full suite p35, 2026-12-06, after a week away; a fresh node loaded the
// repaired tree fine). Asking a child keeps the build process from ever touching esbuild until it is
// known good, so its own later require resolves against the repaired tree.
//
// The probe is a real round trip (transformSync), not a bare require: esbuild resolves its native
// child lazily, so a load proves only half of what a build needs.
const childProcess = require('node:child_process');
const path = require('node:path');

const PROBE = "require('node:module').createRequire(process.argv[1])('esbuild').transformSync('')";

// -> { ok: true } or { ok: false, why: <the child's own last stderr line> }
function esbuildLoads(dir, { execPath = process.execPath, spawnSync = childProcess.spawnSync } = {}) {
  const r = spawnSync(execPath, ['-e', PROBE, path.join(dir, 'package.json')], { encoding: 'utf8', timeout: 60000 });
  if (r.status === 0) return { ok: true };
  const lines = String(r.stderr || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const why = r.error ? String(r.error.message)
    : lines.find((l) => /^(Error|TypeError)\b|Cannot find module/.test(l)) || lines[lines.length - 1]
      || `exit ${r.status}${r.signal ? ` (${r.signal})` : ''}`;
  return { ok: false, why };
}

module.exports = { esbuildLoads, PROBE };
