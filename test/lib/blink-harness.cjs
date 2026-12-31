'use strict';
// Shared build and guest setup for Blink's build and lift tests.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { hostWhy, compileGuest } = require('./baude-guest.cjs');
const { fixtureArgs } = require('./baude-fixtures.cjs');
const REPO = path.resolve(__dirname, '../..');
const SCRIPT = path.join(REPO, 'scripts', 'build-blink.sh');

function why() {
  const host = hostWhy();
  if (host) return host;
  if (!process.env.BLINK_BUILT && process.env.CLODE_OFFLINE === '1') {
    return 'CLODE_OFFLINE=1 — the build fetches Blink and the musl apk; run with `node test/run.mjs --online`, '
      + 'or set BLINK_BUILT to an already-built OUTDIR';
  }
  return null;
}

let ctx = null;
// Builds the fixture `name` (test/lib/baude-fixtures.cjs) to `out`: compiled here, or taken from $BAUDE_GUESTS.
function guest(name, out) {
  compileGuest(fixtureArgs(name, out), { name });
}

function setup() {
  if (ctx) return ctx;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-blink-build-'));
  process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
  let out = process.env.BLINK_BUILT;
  if (!out) {
    out = path.join(tmp, 'b');
    // The build's own output goes to OUTDIR/make.log; what reaches here is a line per patch, but a failure tails the
    // logs, so leave room for them rather than die of ENOBUFS at the default 1 MiB.
    const r = spawnSync('/bin/sh', [SCRIPT, out], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    assert.strictEqual(r.status, 0, `build-blink.sh exited ${r.status}:\n${r.stdout}\n${r.stderr}`);
  }
  // The fixtures are built here, not committed as binaries: only their sources are tracked (test/lib/baude-fixtures.cjs).
  const hello = path.join(tmp, 'hello-x64-static');
  guest('hello-static', hello);
  ctx = { out, hello, tmp };
  return ctx;
}

// Every Blink run here logs to blink.log in the temp dir and starts there: without BLINK_LOG_FILENAME (or -L) Blink
// writes blink.log into its cwd. MEASURED 2026-12-20 on NetBSD (report-t18): a run from a scratch dir left a blink.log
// there, logging the hello and cpuid runs (one "missing syscall 0x122").
// BLINK_TEST_SLOW: on a slow host, how many times longer a run may take before it counts as hung (default 1).
function blinkOpts(c, timeout = 60000) {
  const env = { ...process.env, BLINK_LOG_FILENAME: path.join(c.tmp, 'blink.log') };
  return { encoding: 'utf8', timeout: timeout * Number(process.env.BLINK_TEST_SLOW || 1), cwd: c.tmp, env };
}

// Builds the static glibc guest `name` (test/lib/baude-fixtures.cjs), or returns null when the host has no static libc.
function buildStatic(t, c, name) {
  const bin = path.join(path.dirname(c.hello), `${name}-x64-static`);
  try { guest(`${name}-static`, bin); } catch (e) {
    if (e.staticLibcMissing) { t.skip(`no static libc to link with: ${e.message}`); return null; }
    throw e;
  }
  return bin;
}

function runGuest(c, args) {
  return spawnSync(path.join(c.out, 'blink'), args, blinkOpts(c));
}

module.exports = { why, setup, guest, blinkOpts, buildStatic, runGuest };
