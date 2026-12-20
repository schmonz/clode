'use strict';
// blink-claude.online.test.cjs — the pinned, patched Blink (scripts/build-blink.sh) runs the real machine-code
// upstream Claude Code (linux-x64-musl at baudePin()) under `-m` with the musl root overlaid ahead of host `/`.
// baude-runs-claude and baude-state-on-host run the same binary blobulated into one baude file, with no overlay.
// Linux x64 only. Online: it downloads upstream (~190 MB) and, unless BLINK_BUILT names an already-built OUTDIR,
// builds Blink. Choice made here: skip whenever CLODE_OFFLINE=1, period. BLINK_BUILT only saves the rebuild; the
// upstream download needs the network either way, so it never makes an offline run viable.
// Upstream's bytes are not ours to keep: they live in temp dirs deleted in `finally` or at exit, never cached.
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

// The same claude, blobulated into one baude file (libexec/baude-blobulate.cjs) and run with no Blink flags: the
// payload code in Blink (patch 0005) unpacks it into the cache, gives the cached claude a PT_INTERP naming the cached
// musl loader, and supplies -m and `-C /` (no overlay) itself. Built once for the baude tests below. The blobulated
// file holds upstream's bytes, so it lives in a temp dir removed when the process exits; each test's unpack cache
// (XDG_CACHE_HOME) and HOME are its own temp dirs, removed in `finally`.
let baudeMade = null;
function baudeFile() {
  if (baudeMade) return baudeMade;
  baudeMade = (async () => {
    const { blobulateBaude } = require('../libexec/baude-blobulate.cjs');
    const pin = baudePin();
    const base = process.env.CLODE_RELEASES_URL || 'https://downloads.claude.ai/claude-code-releases';
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-baude-claude-'));
    process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
    let out = process.env.BLINK_BUILT;
    if (!out) {
      out = path.join(dir, 'blink-out');
      const b = spawnSync('/bin/sh', [SCRIPT, out], BUILD_OPTS);
      assert.strictEqual(b.status, 0, `build-blink.sh exited ${b.status}:\n${b.stdout}\n${b.stderr}`);
    }
    const claude = path.join(dir, 'claude');
    await fetchClaude(base, pin, claude);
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

test('baude-runs-claude', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const { pin, baude } = await baudeFile();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-baude-run-'));
  try {
    // Started in an empty directory, as in a user's project: Claude makes Blink log at once, and that log belongs in
    // the unpack dir (patch 0005 passes -L), never here.
    const proj = path.join(dir, 'proj');
    fs.mkdirSync(proj);
    const v = spawnSync(baude, ['--version'], { encoding: 'utf8', timeout: 240000, cwd: proj, env: claudeEnv(dir) });
    assert.strictEqual(v.status, 0, `--version exited ${v.status}: ${v.stdout}${v.stderr}`);
    assert.match(v.stdout, new RegExp(`^${pin.replace(/\./g, '\\.')} \\(Claude Code\\)`));
    assert.ok(!fs.existsSync(path.join(proj, 'blink.log')), 'no blink.log in the directory claude ran in');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Plan 1's blocker, on the real thing: with the overlay, `claude -p` wrote ~/.claude.json and ~/.claude/ into the
// unpack dir's root/. With none, they are on the host, and the unpack dir holds only what baude put there. -p with no
// login is the reliability gate's expected result: exit 1, "Not logged in" (stdout or stderr), within 90 s.
test('baude-state-on-host', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const { baude, sha256 } = await baudeFile();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-baude-state-'));
  try {
    const proj = path.join(dir, 'proj');
    fs.mkdirSync(proj);
    const env = claudeEnv(dir);
    // SIGKILL at the timeout: Claude under Blink outlives a SIGTERM (MEASURED: a hung -p was still running 9 minutes
    // after spawnSync's default SIGTERM at 90 s), and spawnSync waits for the exit.
    const r = spawnSync(baude, ['-p', 'hello'], { encoding: 'utf8', timeout: 90000, killSignal: 'SIGKILL', cwd: proj, env });
    assert.match(`${r.stdout}${r.stderr}`, /Not logged in/, `-p exited ${r.status} (signal ${r.signal}): ${r.stderr}`);
    // Where the state went is checked first: a run that then crashes or hangs (plan 2a's other work, the soak gate's
    // business) still shows it.
    assert.ok(fs.statSync(path.join(env.HOME, '.claude.json')).isFile(), '~/.claude.json is on the host');
    assert.ok(fs.statSync(path.join(env.HOME, '.claude')).isDirectory(), '~/.claude/ is on the host');
    const unpack = path.join(env.XDG_CACHE_HOME, 'clode', 'baude', sha256);
    assert.deepStrictEqual(fs.readdirSync(unpack).filter((n) => n !== 'blink.log').sort(), ['claude', 'complete', 'lib']);
    assert.deepStrictEqual(fs.readdirSync(path.join(unpack, 'lib')), ['ld-musl-x86_64.so.1']);
    assert.strictEqual(r.status, 1, `-p exited ${r.status} (signal ${r.signal}): ${r.stdout}${r.stderr}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
