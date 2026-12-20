'use strict';
// baude-online.cjs — what the online baude tests share: why they skip, fetching real upstream Claude Code at
// baudePin() (checked against the release manifest), blobulating it into one baude file, and the clean environment
// a baude run gets. Used by test/blink-claude.online.test.cjs and test/baude-soak.online.test.cjs.
// Upstream's bytes are not ours to keep: they live in temp dirs deleted at exit, never cached.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { baudePin } = require('../libexec/machine-code-policy.cjs');

const REPO = path.resolve(__dirname, '..');
const BUILD_BLINK = path.join(REPO, 'scripts', 'build-blink.sh');
const RELEASES = () => process.env.CLODE_RELEASES_URL || 'https://downloads.claude.ai/claude-code-releases';

// build-blink.sh sends the build's own output to OUTDIR/make.log, but a failure tails the logs onto stderr: room for
// them, rather than ENOBUFS at spawnSync's default 1 MiB.
const BUILD_OPTS = { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 };

// Why an online baude test cannot run here, or null. Choice made here: skip whenever CLODE_OFFLINE=1, period.
// BLINK_BUILT only saves the rebuild; the upstream download needs the network either way.
function why() {
  if (process.platform !== 'linux' || process.arch !== 'x64') {
    return `needs a Linux x64 host (this is ${process.platform}-${process.arch})`;
  }
  if (process.env.CLODE_OFFLINE === '1') {
    return 'CLODE_OFFLINE=1: run with `node test/run.mjs --online` (fetches ~190 MB of upstream and builds Blink)';
  }
  return null;
}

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

// BLINK_BUILT, or a fresh build-blink.sh OUTDIR under `dir`.
function blinkOut(dir) {
  if (process.env.BLINK_BUILT) return process.env.BLINK_BUILT;
  const out = path.join(dir, 'blink-out');
  const b = spawnSync('/bin/sh', [BUILD_BLINK, out], BUILD_OPTS);
  assert.strictEqual(b.status, 0, `build-blink.sh exited ${b.status}:\n${b.stdout}\n${b.stderr}`);
  return out;
}

// The claude at baudePin(), blobulated into one baude file (libexec/baude-blobulate.cjs). Built once per process;
// it holds upstream's bytes, so it lives in a temp dir removed when the process exits.
let baudeMade = null;
function baudeFile() {
  if (baudeMade) return baudeMade;
  baudeMade = (async () => {
    const { blobulateBaude } = require('../libexec/baude-blobulate.cjs');
    const pin = baudePin();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-baude-claude-'));
    process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
    const out = blinkOut(dir);
    const claude = path.join(dir, 'claude');
    await fetchClaude(RELEASES(), pin, claude);
    const baude = path.join(dir, 'baude');
    const { sha256 } = await blobulateBaude({
      blink: path.join(out, 'blink'), loader: path.join(out, 'musl', 'lib', 'ld-musl-x86_64.so.1'),
      claude, version: pin, out: baude,
    });
    fs.rmSync(claude);
    return { pin, baude, sha256 };
  })();
  return baudeMade;
}

// The environment a baude test runs claude in: its own HOME and XDG_CACHE_HOME under `dir`, and nothing of this
// machine's Claude login or config.
function claudeEnv(dir) {
  const env = { ...process.env, HOME: path.join(dir, 'home'), XDG_CACHE_HOME: path.join(dir, 'cache') };
  for (const k of Object.keys(env)) if (/^(ANTHROPIC_|CLAUDE_)/.test(k)) delete env[k];
  delete env.BLINK_LOG_FILENAME;
  fs.mkdirSync(env.HOME);
  return env;
}

module.exports = { REPO, BUILD_BLINK, RELEASES, BUILD_OPTS, why, fetchClaude, blinkOut, baudeFile, claudeEnv };
