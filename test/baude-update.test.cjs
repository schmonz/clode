'use strict';
// Update mode A on the baude route (baude core, task 8). MEASURED 2026-12-19 in the Linux x64 dev container with
// CLODE_FORCE_ROUTE=baude: upstream's own `claude update` under Blink reports success, but the new version lands in
// Blink's overlay root inside the baude unpack cache, never in the host's versions/ (libexec/clode-launch.cjs
// updateModeFor has the detail). So on that route clode starts Claude Code with DISABLE_UPDATES=1, and `clode update`
// fetches into clode's baude-inputs/ (never upstream's versions/: clode-launch.cjs inputsDir) through the launcher's
// own fetch and prepares (blobulates) the result.
// Every test runs under a temp HOME, with a file:// release tree and a stand-in upstream: a shell script that prints
// its argv and DISABLE_UPDATES. The entry injects the route, the format detector and the blobulator, the way
// test/clode-launcher.test.cjs does.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const { versionsDir, baudeInputsDir, inputsDir, updateModeFor } = require('../libexec/clode-launch.cjs');
const { clodeDataDir } = require('../libexec/clode-paths.cjs');

const MAIN = path.join(path.resolve(__dirname, '..'), 'libexec', 'clode-main.cjs');
const NO_POSIX = process.platform === 'win32' ? 'shell-script stubs; Windows is plan 3' : false;

const STUB = '#!/bin/sh\nprintf "stub=%s\\n" "$0"\nfor a in "$@"; do printf "arg=%s\\n" "$a"; done\n'
  + 'printf "disable_updates=%s\\n" "$DISABLE_UPDATES"\n';

function tmp() { return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clode-baude-update-'))); }
function baseEnv(home) {
  const env = { ...process.env, HOME: home, DYLD_INSERT_LIBRARIES: '', CLODE_WATCH_DIR: path.join(home, 'watch') };
  for (const k of ['XDG_DATA_HOME', 'XDG_CACHE_HOME', 'CLODE_STATE_ROOT', 'CLAUDE_CODE_PROCESS_WRAPPER',
    'DISABLE_UPDATES', 'CLODE_FORCE_ROUTE']) delete env[k];
  // The baude route's opt-in (R13; machine-code-policy.cjs baudeRefusal). The route itself is injected by mkEntry.
  env.CLODE_FORCE_ROUTE = 'baude';
  // Nowhere: a launch that finds nothing to run fails on the missing release root, never fetches the real upstream.
  env.CLODE_RELEASES_URL = 'file://' + path.join(home, 'no-releases');
  return env;
}
function mkStub(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, STUB, { mode: 0o755 });
  fs.chmodSync(file, 0o755);
}
// The routed provider is linux-x64-musl on the baude route, linux-x64 on the upstream one. Like the real
// routeMachineCode, only the baude route consults `available` (the launcher's fetch checks it for both).
function mkEntry(dir, route) {
  const entry = path.join(dir, 'entry.cjs');
  fs.writeFileSync(entry, `#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const { main } = require(${JSON.stringify(MAIN)});
main(process.argv.slice(2), {
  self: __filename, kind: 'checkout', invokedAs: process.argv[1],
  launch: {
    route: (p, a, available) => {
      const provider = ${JSON.stringify(route)} === 'baude' ? 'linux-x64-musl' : 'linux-x64';
      if (provider === 'linux-x64-musl' && !available.includes(provider)) throw new Error('clode: no ' + provider);
      return { route: ${JSON.stringify(route)}, provider };
    },
    detect: () => ({ kind: 'machine-code' }),
    blink: __filename, loader: __filename, checkInput: () => null,
    blobulate: async ({ claude, version, out }) => {
      fs.writeFileSync(out, '#!/bin/sh\\nprintf "baude=%s\\\\n" ' + JSON.stringify(version) + '\\nexec ' + JSON.stringify(claude) + ' "$@"\\n', { mode: 0o755 });
    },
  },
}).catch((e) => { process.stderr.write('entry: ' + e.stack + '\\n'); process.exit(1); });
`, { mode: 0o755 });
  fs.chmodSync(entry, 0o755);
  return entry;
}
function run(entry, args, env) { return spawnSync(process.execPath, [entry, ...args], { encoding: 'utf8', env }); }
function lines(out, key) { return out.split('\n').filter((l) => l.startsWith(key + '=')).map((l) => l.slice(key.length + 1)); }
function release(dir, ver, platforms) {
  const plats = {};
  for (const [name, body] of Object.entries(platforms)) {
    fs.mkdirSync(path.join(dir, ver, name), { recursive: true });
    fs.writeFileSync(path.join(dir, ver, name, 'claude'), body);
    plats[name] = { binary: 'claude', checksum: crypto.createHash('sha256').update(body).digest('hex'), size: body.length };
  }
  fs.writeFileSync(path.join(dir, ver, 'manifest.json'), JSON.stringify({ version: ver, platforms: plats }));
  fs.writeFileSync(path.join(dir, 'latest'), ver + '\n');
}

test('updateModeFor: the baude route is A, the upstream route stays B', () => {
  assert.strictEqual(updateModeFor('baude'), 'A');
  assert.strictEqual(updateModeFor('upstream'), 'B');
});

test('baude-update-mode-A: DISABLE_UPDATES=1 reaches claude on the baude route, not on the upstream route',
  { skip: NO_POSIX }, () => {
    for (const [route, want] of [['baude', '1'], ['upstream', '']]) {
      const home = tmp();
      const env = baseEnv(home);
      mkStub(path.join(inputsDir(route, env), '2.1.352'));
      const r = run(mkEntry(home, route), ['run', 'x'], env);
      assert.strictEqual(r.status, 0, r.stderr);
      assert.deepStrictEqual(lines(r.stdout, 'disable_updates'), [want], `${route}: ${r.stdout}`);
      assert.deepStrictEqual(lines(r.stdout, 'baude'), route === 'baude' ? ['2.1.352'] : []);
    }
  });

test('baude-update-mode-A: clode update fetches the channel\'s newest into baude-inputs/ and prepares its baude; '
  + 'the next run starts it; a second update downloads nothing', { skip: NO_POSIX }, () => {
  const home = tmp();
  const rel = tmp();
  release(rel, '2.1.353', { 'linux-x64': '#!/bin/sh\necho GLIBC\n', 'linux-x64-musl': STUB });
  const env = { ...baseEnv(home), CLODE_RELEASES_URL: 'file://' + rel };
  mkStub(path.join(baudeInputsDir(env), '2.1.352'));
  const entry = mkEntry(home, 'baude');

  const u = run(entry, ['update'], env);
  assert.strictEqual(u.status, 0, u.stderr);
  const v = path.join(baudeInputsDir(env), '2.1.353');
  assert.ok(!fs.existsSync(versionsDir(env)), 'upstream\'s versions/ is left alone');
  assert.strictEqual(fs.readFileSync(v, 'utf8'), STUB, 'the routed provider (linux-x64-musl), not linux-x64');
  const baude = path.join(clodeDataDir(env), 'baude', '2.1.353');
  assert.ok(fs.existsSync(baude), 'prepared: the baude is blobulated by update, not by the next launch');
  assert.match(u.stdout, /2\.1\.353 fetched into .*baude ready at /);
  assert.deepStrictEqual(fs.readdirSync(baudeInputsDir(env)).sort(), ['2.1.352', '2.1.353'], 'no partial left behind');

  const r = run(entry, ['run', 'hi'], env);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(lines(r.stdout, 'baude'), ['2.1.353']);
  assert.deepStrictEqual(lines(r.stdout, 'stub'), [v]);
  assert.deepStrictEqual(lines(r.stdout, 'disable_updates'), ['1']);

  // Nothing newer: the release's binary is gone, so a download would fail; update must not try one.
  fs.rmSync(path.join(rel, '2.1.353', 'linux-x64-musl', 'claude'));
  const again = run(entry, ['update'], env);
  assert.strictEqual(again.status, 0, again.stderr);
  assert.match(again.stdout, /2\.1\.353 is already in /);
});

test('baude-update-mode-A: clode update refuses a tampered download, exit 1, and leaves baude-inputs/ as it was',
  { skip: NO_POSIX }, () => {
    const home = tmp();
    const rel = tmp();
    release(rel, '2.1.353', { 'linux-x64-musl': STUB });
    fs.writeFileSync(path.join(rel, '2.1.353', 'linux-x64-musl', 'claude'), 'TAMPERED');
    const env = { ...baseEnv(home), CLODE_RELEASES_URL: 'file://' + rel };
    mkStub(path.join(baudeInputsDir(env), '2.1.352'));
    const u = run(mkEntry(home, 'baude'), ['update'], env);
    assert.strictEqual(u.status, 1);
    assert.match(u.stderr, /^clode: checksum mismatch for 2\.1\.353/m);
    assert.deepStrictEqual(fs.readdirSync(baudeInputsDir(env)), ['2.1.352']);
  });
