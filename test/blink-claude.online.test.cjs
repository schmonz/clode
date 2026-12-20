'use strict';
// blink-claude.online.test.cjs — the pinned, patched Blink (scripts/build-blink.sh) runs the real machine-code
// upstream Claude Code (linux-x64-musl at baudePin()) under `-m` with the musl root overlaid ahead of host `/`.
// Linux x64 only. Online: it downloads upstream (~190 MB) and, unless BLINK_BUILT names an already-built OUTDIR,
// builds Blink. Choice made here: skip whenever CLODE_OFFLINE=1, period. BLINK_BUILT only saves the rebuild; the
// upstream download needs the network either way, so it never makes an offline run viable.
// Upstream's bytes are not ours to keep: they live in a per-run temp dir deleted in `finally`, never cached.
// If Claude faults on AVX here, patch 0004 is wrong; fix the patch, do not weaken this test.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { baudePin } = require('../libexec/machine-code-policy.cjs');

const REPO = path.resolve(__dirname, '..');
const SCRIPT = path.join(REPO, 'scripts', 'build-blink.sh');

// Upstream's linux-x64-musl claude at `pin`, downloaded to `dest` and checked against the release manifest's sha256
// (the check clode update makes: clode-update.cjs checksumFor), so a corrupt or substituted download fails here, by
// name, rather than as a mysterious Blink fault later.
async function fetchClaude(base, pin, dest) {
  const { downloadFile, sha256Of } = require('../libexec/clode-net.cjs');
  const { checksumFor } = require('../libexec/clode-update.cjs');
  const want = checksumFor(await downloadFile(`${base}/${pin}/manifest.json`), 'linux-x64-musl');
  assert.match(want, /^[0-9a-f]{64}$/, `the ${pin} manifest has no linux-x64-musl checksum`);
  await downloadFile(`${base}/${pin}/linux-x64-musl/claude`, dest);
  assert.strictEqual(sha256Of(dest), want, `${dest} does not match the ${pin} manifest's linux-x64-musl sha256`);
}

// build-blink.sh sends the build's own output to OUTDIR/make.log, but a failure tails the logs onto stderr: room for
// them, rather than ENOBUFS at spawnSync's default 1 MiB.
const BUILD_OPTS = { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 };

function why() {
  if (process.platform !== 'linux' || process.arch !== 'x64') {
    return `needs a Linux x64 host (this is ${process.platform}-${process.arch})`;
  }
  if (process.env.CLODE_OFFLINE === '1') {
    return 'CLODE_OFFLINE=1: run with `node test/run.mjs --online` (fetches ~190 MB of upstream and builds Blink)';
  }
  return null;
}

test('blink -m runs machine-code Claude Code: --version and --help', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const pin = baudePin();
  const base = process.env.CLODE_RELEASES_URL || 'https://downloads.claude.ai/claude-code-releases';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-blink-claude-'));
  try {
    let out = process.env.BLINK_BUILT;
    if (!out) {
      out = path.join(dir, 'blink-out');
      const b = spawnSync('/bin/sh', [SCRIPT, out], BUILD_OPTS);
      assert.strictEqual(b.status, 0, `build-blink.sh exited ${b.status}:\n${b.stdout}\n${b.stderr}`);
    }
    const claude = path.join(dir, 'claude');
    await fetchClaude(base, pin, claude);
    fs.chmodSync(claude, 0o755);
    const run = (args) => spawnSync(path.join(out, 'blink'),
      ['-m', '-C', `${path.join(out, 'musl')}:`, claude, ...args], { encoding: 'utf8', timeout: 240000, cwd: dir });  // blink drops blink.log in its cwd

    const v = run(['--version']);
    assert.strictEqual(v.status, 0, `--version exited ${v.status}: ${v.stdout}${v.stderr}`);
    assert.match(v.stdout, new RegExp(`^${pin.replace(/\./g, '\\.')} \\(Claude Code\\)`));

    const h = run(['--help']);
    assert.strictEqual(h.status, 0, `--help exited ${h.status}: ${h.stderr}`);
    assert.ok(h.stdout.includes('Usage:'), `--help stdout lacks "Usage:": ${h.stdout.slice(0, 300)}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

