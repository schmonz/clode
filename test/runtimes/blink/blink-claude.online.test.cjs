'use strict';
// blink-claude.online.test.cjs — the pinned, patched Blink (scripts/build-blink.sh) runs the real machine-code
// upstream Claude Code (linux-x64-musl at baudePin()) under `-m` with the musl root overlaid ahead of host `/`.
// baude-runs-claude and baude-state-on-host run the same binary blobulated into one baude file, with no overlay.
// Linux x64 or arm64. Online: it downloads upstream (~190 MB) and, unless BLINK_BUILT names an already-built OUTDIR,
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
const { baudePin } = require('../../../libexec/machine-code-policy.cjs');
const { RELEASES, why, fetchClaude, blinkOut, baudeFile, claudeEnv } = require('../../lib/baude-online.cjs');

// A native linux-x64 run could print exactly the same version and help. Ask the emulator how
// many instructions it interpreted, as blink-build's signest control does.
function assertEmulated(stderr) {
  assert.match(stderr, /^interps\s+=\s+[1-9]\d*$/m, 'Blink -Z must report positive interps for the linux-x64-musl guest');
}

function runGuest(out, dir, claude, arg) {
  const r = spawnSync(path.join(out, 'blink'),
    ['-Z', '-m', '-C', path.join(out, 'musl') + ':', claude, arg],
    { encoding: 'utf8', timeout: 240000, cwd: dir });  // blink drops blink.log in its cwd
  if (r.error) throw r.error;
  assert.strictEqual(r.status, 0, arg + ' failed: ' + r.stderr);
  assertEmulated(r.stderr);
  return r.stdout;
}

test('a missing Blink cannot fall back to the host, and native output alone is not evidence', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-no-blink-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.throws(() => runGuest(dir, dir, process.execPath, '--version'), { code: 'ENOENT' });
  for (const stderr of ['', 'interps = 0\n']) assert.throws(() => assertEmulated(stderr), /interps/);
  assertEmulated('interps               = 1729\n');
});

test('blink -m runs machine-code Claude Code: --version and --help', async (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const pin = baudePin();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-blink-claude-'));
  try {
    const out = blinkOut(dir);
    const claude = path.join(dir, 'claude');
    await fetchClaude(RELEASES(), pin, claude);
    fs.chmodSync(claude, 0o755);
    const v = runGuest(out, dir, claude, '--version');
    assert.match(v, new RegExp(`^${pin.replace(/\./g, '\\.')} \\(Claude Code\\)`));
    const h = runGuest(out, dir, claude, '--help');
    assert.ok(h.includes('Usage:'), '--help stdout lacks "Usage:": ' + h.slice(0, 300));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// The same claude, blobulated into one baude file (test/lib/baude-online.cjs baudeFile) and run with no Blink flags: the
// payload code in Blink (patch 0005) unpacks it into the cache, gives the cached claude a PT_INTERP naming the cached
// musl loader, and supplies -m and `-C /` (no overlay) itself. Each test's unpack cache (XDG_CACHE_HOME) and HOME are
// its own temp dirs, removed in `finally`.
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
