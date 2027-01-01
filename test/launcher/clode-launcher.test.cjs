'use strict';
// libexec/clode-launcher.cjs and its dispatch in clode-main.cjs: clode as `claude`. `clode install` writes
// ~/.local/bin/claude; `clode run`, the basename `claude` and upstream's self-spawn wrapper
// (CLAUDE_CODE_PROCESS_WRAPPER) launch upstream through clode. Every test runs under a temp HOME. The launches go
// through a small entry script (the way scripts/stage0.mjs calls main) that injects the route, the format detector
// and the blobulator, because the "upstream" here is a shell script that prints its args and env, not a real binary.
// The signal-model tests restore the ones that covered runBundle before ce8903c4 deleted it: the real ones run in a
// DETACHED helper (its own session and process group) whose child signals only itself, so nothing here can signal the
// test runner's group.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { spawnSync, spawn: realSpawn } = require('node:child_process');

const L = require('../../libexec/clode-launcher.cjs');
const { versionsDir, baudeInputsDir } = require('../../libexec/clode-launch.cjs');
const { hostTag } = require('../../libexec/baude-blobulate.cjs');

const ROOT = path.resolve(__dirname, '../..');
const ENTRY = path.join(ROOT, 'scripts', 'stage0.mjs');
const MAIN = path.join(ROOT, 'libexec', 'clode-main.cjs');
const NODE = process.execPath;
const POSIX = process.platform !== 'win32';
const NO_POSIX = POSIX ? false : 'symlinks, shell-script stubs and POSIX signals; Windows is plan 3';

// Real paths: wrapper mode answers with the realpath upstream hands it (macOS's /var is a symlink to /private/var).
function tmp() { return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clode-launcher-'))); }
// CLODE_RELEASES_URL points nowhere: a launch that finds nothing to run must fail on the missing release root, never
// fetch ~324 MB of the real upstream (a test that does means to, and sets its own).
function baseEnv(home) {
  const env = { ...process.env, HOME: home, DYLD_INSERT_LIBRARIES: '', CLODE_WATCH_DIR: path.join(home, 'watch'),
    CLODE_RELEASES_URL: 'file://' + path.join(home, 'no-releases') };
  for (const k of ['XDG_DATA_HOME', 'XDG_CACHE_HOME', 'CLODE_STATE_ROOT', 'CLAUDE_CODE_PROCESS_WRAPPER',
    'CLODE_FORCE_ROUTE', 'CLAUDE_CODE_SHELL_PREFIX', 'CLODE_BAUDE_USER_PREFIX', 'CLODE_BAUDE_SHELL_SCRIPT']) delete env[k];
  return env;
}
// A stand-in upstream: prints its argv, the wrapper variable and the shell prefix, one per line, then exits with
// $STUB_EXIT (0).
const STUB = '#!/bin/sh\nprintf "stub=%s\\n" "$0"\nfor a in "$@"; do printf "arg=%s\\n" "$a"; done\n'
  + 'printf "wrapper=%s\\n" "$CLAUDE_CODE_PROCESS_WRAPPER"\nprintf "shellprefix=%s\\n" "$CLAUDE_CODE_SHELL_PREFIX"\n'
  + 'exit "${STUB_EXIT:-0}"\n';
function mkStub(file, body = STUB) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body, { mode: 0o755 });
  fs.chmodSync(file, 0o755);
}

// An entry like scripts/stage0.mjs. Supply a route or exercise real NetBSD arm64 routing. The detector says machine-code and
// the blobulator writes a runnable script that names itself "baude" and then runs the version it was given.
function mkEntry(dir, route) {
  const routing = route
    ? `route: () => ({ route: ${JSON.stringify(route)}, provider: 'linux-x64-musl' })`
    : "platform: 'netbsd', arch: 'arm64'";
  const entry = path.join(dir, 'entry.cjs');
  // Executable, with a #! line, like the real entries: SELF must be something upstream can exec as its wrapper.
  fs.writeFileSync(entry, `#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const { main } = require(${JSON.stringify(MAIN)});
main(process.argv.slice(2), {
  self: __filename, kind: 'checkout', invokedAs: process.argv[1],
  launch: {
    ${routing},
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
function run(file, args, env, argv0) {
  return spawnSync(NODE, [file, ...args], { encoding: 'utf8', env, argv0 });
}
function lines(out, key) { return out.split('\n').filter((l) => l.startsWith(key + '=')).map((l) => l.slice(key.length + 1)); }

// ---------------------------------------------------------------- install ----
test('install-creates-link: ~/.local/bin/claude becomes a symlink to clode', { skip: NO_POSIX }, () => {
  const home = tmp();
  const r = run(ENTRY, ['install'], baseEnv(home));
  assert.strictEqual(r.status, 0, r.stderr);
  const link = path.join(home, '.local', 'bin', 'claude');
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  assert.strictEqual(fs.realpathSync(link), fs.realpathSync(ENTRY));
  assert.notStrictEqual(fs.realpathSync(link), fs.realpathSync(process.execPath), 'the entry script, not node');
  assert.deepStrictEqual(fs.readdirSync(path.dirname(link)), ['claude'], 'no temp link left behind');
});

test('install-replaces-upstream-symlink: upstream\'s link into versions/ is replaced', { skip: NO_POSIX }, () => {
  const home = tmp();
  const env = baseEnv(home);
  const v = path.join(versionsDir(env), '2.1.353');
  mkStub(v);
  const link = path.join(home, '.local', 'bin', 'claude');
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(v, link);
  const r = run(ENTRY, ['install'], env);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(fs.realpathSync(link), fs.realpathSync(ENTRY));
  assert.ok(fs.existsSync(v), 'the version itself is untouched');
});

test('install replaces its own earlier link, and a dangling link into versions/', { skip: NO_POSIX }, () => {
  const home = tmp();
  const env = baseEnv(home);
  const link = path.join(home, '.local', 'bin', 'claude');
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(path.join(versionsDir(env), '2.1.300'), link); // that version was pruned
  assert.strictEqual(run(ENTRY, ['install'], env).status, 0);
  assert.strictEqual(fs.realpathSync(link), fs.realpathSync(ENTRY));
  const again = run(ENTRY, ['install'], env);
  assert.strictEqual(again.status, 0, again.stderr);
  assert.strictEqual(fs.realpathSync(link), fs.realpathSync(ENTRY));
});

test('install-refuses-foreign: a regular file is refused (exit 1, named) and left unchanged', { skip: NO_POSIX }, () => {
  const home = tmp();
  const link = path.join(home, '.local', 'bin', 'claude');
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.writeFileSync(link, '#!/bin/sh\necho mine\n', { mode: 0o755 });
  const r = run(ENTRY, ['install'], baseEnv(home));
  assert.strictEqual(r.status, 1);
  assert.ok(r.stderr.includes(link), r.stderr);
  assert.match(r.stderr, /regular file/);
  assert.strictEqual(fs.readFileSync(link, 'utf8'), '#!/bin/sh\necho mine\n');
  assert.ok(!fs.lstatSync(link).isSymbolicLink());
});

test('install refuses a symlink to something that is neither upstream nor a clode, naming its target', { skip: NO_POSIX }, () => {
  const home = tmp();
  const link = path.join(home, '.local', 'bin', 'claude');
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync('/opt/elsewhere/claude', link);
  const r = run(ENTRY, ['install'], baseEnv(home));
  assert.strictEqual(r.status, 1);
  assert.ok(r.stderr.includes(link) && r.stderr.includes('/opt/elsewhere/claude'), r.stderr);
  assert.strictEqual(fs.readlinkSync(link), '/opt/elsewhere/claude');
});

// Fix round 1 (task 7 review): "a clode" is what the link resolves to, not what its target is called.
test('install refuses a link to a foreign file merely NAMED clode or stage0.mjs', { skip: NO_POSIX }, () => {
  for (const name of ['clode', 'stage0.mjs']) {
    const home = tmp();
    const foreign = path.join(home, 'opt', 'scripts', name);
    mkStub(foreign);
    const link = path.join(home, '.local', 'bin', 'claude');
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(foreign, link);
    const r = run(ENTRY, ['install'], baseEnv(home));
    assert.strictEqual(r.status, 1, `${name}: ${r.stderr}`);
    assert.ok(r.stderr.includes(link) && r.stderr.includes(foreign), r.stderr);
    assert.strictEqual(fs.readlinkSync(link), foreign, `${name}: left alone`);
  }
});

test('install replaces a link to another checkout\'s entry (scripts/stage0.mjs beside libexec/clode-main.cjs)', { skip: NO_POSIX }, () => {
  const home = tmp();
  const other = path.join(home, 'old-checkout');
  mkStub(path.join(other, 'scripts', 'stage0.mjs'));
  mkStub(path.join(other, 'libexec', 'clode-main.cjs'));
  const link = path.join(home, '.local', 'bin', 'claude');
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(path.join(other, 'scripts', 'stage0.mjs'), link);
  const r = run(ENTRY, ['install'], baseEnv(home));
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(fs.realpathSync(link), fs.realpathSync(ENTRY));
});

// Fix round 1 (task 7 review, Important): under an interpreter, process.execPath is node, never clode.
test('install and run under `node libexec/clode-main.cjs` never use the interpreter as clode', { skip: NO_POSIX }, () => {
  const home = tmp();
  const env = baseEnv(home);
  mkStub(path.join(versionsDir(env), '2.1.353'));
  const inst = run(MAIN, ['install'], env);
  assert.strictEqual(inst.status, 1, inst.stderr);
  assert.match(inst.stderr, /not an executable file/);
  assert.ok(!fs.existsSync(path.join(home, '.local', 'bin', 'claude')), 'nothing linked, least of all node');
  const r = run(MAIN, ['run', '--version'], env);
  assert.strictEqual(r.status, 1, r.stderr);
  assert.doesNotMatch(r.stdout, /^stub=/m, 'nothing launched with node as the wrapper');
});

test('unusableSelf: the interpreter running a script is not clode; a non-executable is not usable', { skip: NO_POSIX }, () => {
  assert.match(L.unusableSelf(process.execPath), /interpreter running clode/);
  assert.match(L.unusableSelf(MAIN), /not an executable file/);
  assert.strictEqual(L.unusableSelf(fs.realpathSync(ENTRY)), null);
  assert.match(L.unusableSelf(undefined), /cannot tell which file is clode/);
});

// -------------------------------------------------------------------- run ----
test('run-uses-selected: the newest version runs with the args and CLAUDE_CODE_PROCESS_WRAPPER', { skip: NO_POSIX }, () => {
  const home = tmp();
  const env = baseEnv(home);
  mkStub(path.join(versionsDir(env), '2.1.340'));
  mkStub(path.join(versionsDir(env), '2.1.353'));
  const entry = mkEntry(home, 'upstream');
  const r = run(entry, ['run', '-p', 'hello world', '--help'], { ...env, STUB_EXIT: '7' });
  assert.strictEqual(r.status, 7, r.stderr);
  assert.deepStrictEqual(lines(r.stdout, 'stub'), [path.join(versionsDir(env), '2.1.353')]);
  assert.deepStrictEqual(lines(r.stdout, 'arg'), ['-p', 'hello world', '--help']);
  assert.deepStrictEqual(lines(r.stdout, 'wrapper'), [fs.realpathSync(entry)]);
  assert.deepStrictEqual(lines(r.stdout, 'shellprefix'), [''], 'the upstream route sets no shell prefix');
});

test('invoked-as-claude: the basename claude is the same as run, with no clode argv of its own', { skip: NO_POSIX }, () => {
  const home = tmp();
  const env = baseEnv(home);
  mkStub(path.join(versionsDir(env), '2.1.353'));
  const entry = mkEntry(home, 'upstream');
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin);
  fs.symlinkSync(entry, path.join(bin, 'claude'));
  const r = run(path.join(bin, 'claude'), ['--version'], env);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(lines(r.stdout, 'arg'), ['--version'], 'claude\'s --version, not clode\'s');
  assert.deepStrictEqual(lines(r.stdout, 'wrapper'), [fs.realpathSync(entry)]);
});

const { routeMachineCode } = require('../../libexec/machine-code-policy.cjs');
function routeHere() {
  try { return routeMachineCode(process.platform, process.arch, ['linux-x64-musl']).route; } catch { return null; }
}
test('invoked-as-claude through the real entry: scripts/stage0.mjs symlinked as claude launches, not a usage error', { skip: NO_POSIX }, () => {
  const home = tmp();
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin);
  fs.symlinkSync(ENTRY, path.join(bin, 'claude'));
  // versions/ is empty and the release root does not exist: the launch gets as far as resolving a version.
  const r = run(path.join(bin, 'claude'), ['--version'], baseEnv(home));
  assert.strictEqual(r.status, 1, r.stderr);
  // Both upstream and baude reach channel resolution. An old macOS (the
  // compat route, not in this release) is refused before any fetch, by name.
  assert.match(r.stderr, /couldn't resolve a version|the compat route is not in the first release/);
  assert.doesNotMatch(r.stderr, /unknown command/);
});

// The real checkout entry, end to end, where this host runs upstream as-is (Linux, newer macOS): the wrapper is
// stage0.mjs's realpath, never process.execPath. The stub is not a real upstream, so its format verdict is seeded
// in the per-version cache the launcher keeps (clode-launcher.cjs knownFormat).
const UPSTREAM_HERE = POSIX && routeHere() === 'upstream';
test('run through scripts/stage0.mjs: CLAUDE_CODE_PROCESS_WRAPPER is the entry script, not node',
  { skip: UPSTREAM_HERE ? false : 'needs a host that runs upstream as-is' }, () => {
  const home = tmp();
  const env = baseEnv(home);
  const v = path.join(versionsDir(env), '2.1.353');
  mkStub(v);
  const st = fs.statSync(v);
  const cache = path.join(home, '.local', 'share', 'clode', 'upstream-format', '2.1.353');
  fs.mkdirSync(path.dirname(cache), { recursive: true });
  fs.writeFileSync(cache, JSON.stringify({ size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, ino: st.ino,
    kind: 'machine-code' }));
  const r = run(ENTRY, ['run', 'x'], env);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(lines(r.stdout, 'wrapper'), [fs.realpathSync(ENTRY)]);
  assert.notStrictEqual(lines(r.stdout, 'wrapper')[0], fs.realpathSync(process.execPath));
});

test('bare clode with an argv it does not own is still a usage error (exit 2)', () => {
  const home = tmp();
  const r = run(ENTRY, ['-p', 'hi'], baseEnv(home));
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /unknown command/);
});

test('run refuses a selected version below the launcher floor, naming the floor', { skip: NO_POSIX }, () => {
  const home = tmp();
  const env = baseEnv(home);
  mkStub(path.join(versionsDir(env), '2.1.200'));
  const r = run(mkEntry(home, 'upstream'), ['run'], env);
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /2\.1\.208/);
  assert.doesNotMatch(r.stderr, /^\s+at /m, 'a refusal, not a stack');
});

test('knownFormat: detects once per version file, and again once the file changes', () => {
  const home = tmp();
  const env = { HOME: home };
  const v = { version: '2.1.353', path: path.join(home, '2.1.353') };
  fs.writeFileSync(v.path, 'A');
  let calls = 0;
  const detect = () => { calls += 1; return { kind: 'machine-code' }; };
  assert.strictEqual(L.knownFormat(v, env, detect), 'machine-code');
  assert.strictEqual(L.knownFormat(v, env, detect), 'machine-code');
  assert.strictEqual(calls, 1, 'the second launch does not re-read the binary');
  fs.writeFileSync(v.path, 'BB');
  L.knownFormat(v, env, detect);
  assert.strictEqual(calls, 2, 'a replaced file is detected again');
  fs.writeFileSync(v.path, 'CCC');
  assert.throws(() => L.knownFormat(v, env, () => { throw new Error('clode: unrecognized upstream format: x'); }),
    /unrecognized upstream format/);
});

// ---------------------------------------------------------------- wrapper ----
test('wrapper-prepares-unknown: a baude-route version not yet blobulated is blobulated, then run', { skip: NO_POSIX }, () => {
  const home = tmp();
  const env = baseEnv(home);
  const v = path.join(versionsDir(env), '2.1.353');
  mkStub(v);
  const entry = mkEntry(home, 'baude');
  // upstream's measured wrapper argv: <its own executable> daemon run --origin transient --spawned-by <json>
  const r = run(entry, [v, 'daemon', 'run', '--origin', 'transient'], env);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(lines(r.stdout, 'baude'), ['2.1.353'], 'ran through the blobulated baude');
  assert.deepStrictEqual(lines(r.stdout, 'arg'), ['daemon', 'run', '--origin', 'transient']);
  const out = path.join(home, '.local', 'share', 'clode', 'baude', '2.1.353');
  assert.ok(fs.existsSync(out), 'the baude was written where prepare keeps it');
  const prefix = path.join(home, '.local', 'share', 'clode', 'baude-shell', 'baude-shell-prefix');
  assert.deepStrictEqual(lines(r.stdout, 'shellprefix'), [prefix], 'the baude route runs the Bash tool through clode\'s '
    + 'shell prefix');
  assert.strictEqual(fs.statSync(prefix).mode & 0o777, 0o755);
});

test('wrapper: an upstream-route version path runs as-is with the remaining args', { skip: NO_POSIX }, () => {
  const home = tmp();
  const env = baseEnv(home);
  const v = path.join(versionsDir(env), '2.1.353');
  mkStub(v);
  const r = run(mkEntry(home, 'upstream'), [v, 'daemon', 'run'], env);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(lines(r.stdout, 'stub'), [v]);
  assert.deepStrictEqual(lines(r.stdout, 'arg'), ['daemon', 'run']);
});

test('wrapperTarget: only an executable in versions/, the baude dir or the baude unpack cache', { skip: NO_POSIX }, () => {
  const home = tmp();
  const env = { HOME: home };
  const v = path.join(versionsDir(env), '2.1.353');
  mkStub(v);
  assert.deepStrictEqual(L.wrapperTarget(v, env), { kind: 'version', version: '2.1.353', path: v });
  assert.strictEqual(L.wrapperTarget('2.1.353', env), null, 'relative');
  assert.strictEqual(L.wrapperTarget('/bin/sh', env), null, 'outside');
  assert.strictEqual(L.wrapperTarget(path.join(versionsDir(env), '2.1.999'), env), null, 'missing');
  fs.chmodSync(v, 0o644);
  assert.strictEqual(L.wrapperTarget(v, env), null, 'not executable');
  const baude = path.join(home, '.local', 'share', 'clode', 'baude', '2.1.353');
  mkStub(baude);
  assert.strictEqual(L.wrapperTarget(baude, env), null, 'no baude trailer');
});

async function makeBaude(out, version = path.basename(out)) {
  const { blobulateBaude } = require('../../libexec/baude-blobulate.cjs');
  const d = tmp();
  mkStub(path.join(d, 'blink'), STUB);
  for (const n of ['loader', 'claude']) fs.writeFileSync(path.join(d, n), n.toUpperCase());
  fs.mkdirSync(path.dirname(out), { recursive: true });
  return blobulateBaude({ blink: path.join(d, 'blink'), loader: path.join(d, 'loader'),
    claude: path.join(d, 'claude'), version, out });
}

test('wrapperTarget: direct and cache lookup require a final executable with a supported matching version',
  { skip: NO_POSIX }, async () => {
    for (const [name, version, mode] of [
      ['2.1.100', '2.1.100'], ['2.1.358.tmp.host.42', '2.1.358'], ['2.1.359', '2.1.358'],
      ['2.1.358', '2.1.358', 'symlink'], ['2.1.358', '2.1.358', 'noexec'],
    ]) {
      const home = tmp();
      const env = { HOME: home };
      const out = path.join(home, '.local', 'share', 'clode', 'baude', name);
      const { sha256 } = await makeBaude(out, version);
      if (mode === 'symlink') {
        const other = path.join(home, 'other');
        fs.renameSync(out, other);
        fs.symlinkSync(other, out);
      }
      if (mode === 'noexec') fs.chmodSync(out, 0o644);
      const payload = path.join(home, '.cache', 'clode', 'baude', sha256, 'claude');
      mkStub(payload);
      assert.strictEqual(L.wrapperTarget(out, env), null, name);
      assert.throws(() => L.wrapperTarget(payload, env), /no blobulated baude/, name);
    }
  });

test('wrapperTarget: a shared home resolves only this builder’s kit, even when payload hashes match',
  { skip: NO_POSIX }, async () => {
    const { BLINK_BUNDLE_FILES, baudeOutputDir } = require('../../libexec/clode-launch.cjs');
    const home = tmp();
    const env = { HOME: home };
    const kit = hex => ({
      manifest: { role: 'builder', members: Object.fromEntries(BLINK_BUNDLE_FILES.map(file =>
        ['blink/' + file, { len: 1, sha256: hex.repeat(64) }])) },
      files: new Map(),
    });
    const self = kit('a');
    const other = kit('b');
    const version = '2.1.358';
    const own = path.join(baudeOutputDir(env, self), version);
    const foreign = path.join(baudeOutputDir(env, other), version);
    const legacy = path.join(home, '.local', 'share', 'clode', 'baude', version);
    const { sha256 } = await makeBaude(foreign);
    await makeBaude(legacy);
    const payload = path.join(home, '.cache', 'clode', 'baude', sha256, 'claude');
    mkStub(payload);
    const hadVfs = Object.prototype.hasOwnProperty.call(globalThis, '__quaudeVFS');
    const saved = globalThis.__quaudeVFS;
    try {
      globalThis.__quaudeVFS = self;
      assert.strictEqual(L.wrapperTarget(legacy, env), null);
      assert.strictEqual(L.wrapperTarget(foreign, env), null);
      assert.throws(() => L.wrapperTarget(payload, env), /no blobulated baude/);
      fs.symlinkSync(path.dirname(foreign), path.dirname(own));
      assert.strictEqual(L.wrapperTarget(own, env), null);
      assert.throws(() => L.wrapperTarget(payload, env), /no blobulated baude/);
      fs.unlinkSync(path.dirname(own));
      await makeBaude(own);
      assert.deepStrictEqual(L.wrapperTarget(own, env), { kind: 'baude', path: own });
      assert.deepStrictEqual(L.wrapperTarget(payload, env), { kind: 'baude', path: own });
      globalThis.__quaudeVFS = other;
      assert.strictEqual(L.wrapperTarget(own, env), null);
      assert.deepStrictEqual(L.wrapperTarget(payload, env), { kind: 'baude', path: foreign });
    } finally {
      if (hadVfs) globalThis.__quaudeVFS = saved;
      else delete globalThis.__quaudeVFS;
    }
  });

test('wrapperTarget: a payload in the baude unpack cache maps back to the baude holding it, by sha256', { skip: NO_POSIX }, async () => {
  const home = tmp();
  const env = { HOME: home };
  const out = path.join(home, '.local', 'share', 'clode', 'baude', '2.1.353');
  const { sha256 } = await makeBaude(out);
  assert.deepStrictEqual(L.wrapperTarget(out, env), { kind: 'baude', path: out });
  const alias = path.join(path.dirname(out), '2.1.354');
  fs.symlinkSync(out, alias);
  assert.strictEqual(L.wrapperTarget(alias, env), null);
  const unpacked = path.join(home, '.cache', 'clode', 'baude', sha256, 'claude');
  mkStub(unpacked);
  assert.deepStrictEqual(L.wrapperTarget(unpacked, env), { kind: 'baude', path: out });
  const stray = path.join(home, '.cache', 'clode', 'baude', 'f'.repeat(64), 'claude');
  mkStub(stray);
  assert.throws(() => L.wrapperTarget(stray, env), /no blobulated baude/);
});

// ------------------------------------------------- first fetch into versions/ ----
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
const fetchCtx = (route, provider) => ({
  platform: 'freebsd', arch: 'x64', stderr: { write() {} },
  route: (p, a, available) => {
    if (route === 'baude' && !available.includes(provider)) throw new Error('clode: no ' + provider);
    return { route, provider };
  },
});

test('fetchIntoVersions: places the routed provider into the route\'s versions dir, verified, 0755, atomically', async () => {
  const home = tmp();
  const rel = tmp();
  release(rel, '2.1.353', { 'linux-x64': 'GLIBC', 'linux-x64-musl': 'MUSL' });
  const env = { HOME: home, CLODE_RELEASES_URL: 'file://' + rel, CLODE_FORCE_ROUTE: 'baude' };
  const got = await L.fetchIntoVersions(env, fetchCtx('baude', 'linux-x64-musl'));
  const dir = baudeInputsDir(env);
  assert.deepStrictEqual(got, { version: '2.1.353', path: path.join(dir, '2.1.353'), fetched: true });
  assert.ok(!fs.existsSync(versionsDir(env)), 'the baude route leaves upstream\'s versions/ alone');
  assert.strictEqual(fs.readFileSync(got.path, 'utf8'), 'MUSL');
  if (POSIX) assert.strictEqual(fs.statSync(got.path).mode & 0o777, 0o755);
  assert.deepStrictEqual(fs.readdirSync(dir), ['2.1.353'], 'no partial left behind');
});

// A pid that was alive a moment ago and is not now: a child that has already exited (and been reaped).
function deadPid() { return spawnSync(NODE, ['-e', '0']).pid; }

test('fetchIntoVersions sweeps a partial a killed fetch left (dead pid), and keeps a live writer\'s', async () => {
  const home = tmp();
  const rel = tmp();
  release(rel, '2.1.353', { 'linux-x64-musl': 'MUSL' });
  const env = { HOME: home, CLODE_RELEASES_URL: 'file://' + rel, CLODE_FORCE_ROUTE: 'baude' };
  const dir = baudeInputsDir(env);
  fs.mkdirSync(dir, { recursive: true });
  const host = hostTag();
  const dead = path.join(dir, `.2.1.352.clode-partial.${host}.${deadPid()}`);
  const live = path.join(dir, `.2.1.352.clode-partial.${host}.${process.ppid}`);
  // Another host's partial, sharing this directory over NFS: its pid means nothing here, dead-looking or not.
  const other = path.join(dir, `.2.1.352.clode-partial.${host}x.${deadPid()}`);
  for (const p of [dead, live, other]) fs.writeFileSync(p, 'PARTIAL');
  await L.fetchIntoVersions(env, fetchCtx('baude', 'linux-x64-musl'));
  assert.ok(!fs.existsSync(dead), 'the dead fetch\'s partial is gone');
  assert.ok(fs.existsSync(live), 'a live process\'s partial is its work in progress');
  assert.ok(fs.existsSync(other), 'another host\'s partial is left alone');
});

test('fetchIntoVersions: a checksum mismatch is refused and leaves nothing in versions/', async () => {
  const home = tmp();
  const rel = tmp();
  release(rel, '2.1.353', { 'linux-x64-musl': 'MUSL' });
  fs.writeFileSync(path.join(rel, '2.1.353', 'linux-x64-musl', 'claude'), 'TAMPERED');
  const env = { HOME: home, CLODE_RELEASES_URL: 'file://' + rel, CLODE_FORCE_ROUTE: 'baude' };
  await assert.rejects(L.fetchIntoVersions(env, fetchCtx('baude', 'linux-x64-musl')), /checksum mismatch/);
  assert.deepStrictEqual(fs.readdirSync(baudeInputsDir(env)), []);
});

test('fetchIntoVersions: a routed provider the manifest does not offer is refused by name', async () => {
  const home = tmp();
  const rel = tmp();
  release(rel, '2.1.353', { 'linux-x64': 'GLIBC' });
  const env = { HOME: home, CLODE_RELEASES_URL: 'file://' + rel };
  await assert.rejects(L.fetchIntoVersions(env, fetchCtx('upstream', 'linux-arm64-musl')),
    /2\.1\.353.*linux-arm64-musl.*linux-x64/);
  assert.ok(!fs.existsSync(path.join(versionsDir(env), '2.1.353')));
});

// The upstream routes do not consult the manifest (machine-code-policy.cjs); fetchIntoVersions does. Here with the
// REAL routing, not an injected one: a native host whose provider the manifest lacks is refused before the download.
test('fetchIntoVersions: with the real routing, a native host whose build the manifest lacks is refused by name', async () => {
  const home = tmp();
  const rel = tmp();
  release(rel, '2.1.353', { 'darwin-arm64': 'MAC' });
  const env = { HOME: home, CLODE_RELEASES_URL: 'file://' + rel };
  for (const [platform, arch, want] of [['win32', 'arm64', /no win32-arm64 build for win32-arm64.*offers only: darwin-arm64/],
    ['linux', 'x64', /no linux-x64(-musl)? build for linux-x64.*offers only: darwin-arm64/]]) {
    await assert.rejects(L.fetchIntoVersions(env, { platform, arch, stderr: { write() {} } }), want);
  }
  assert.ok(!fs.existsSync(path.join(versionsDir(env), '2.1.353')));
});

test('fetchIntoVersions: a version below the floor is refused before anything is downloaded', async () => {
  const home = tmp();
  const env = { HOME: home, CLODE_RELEASES_URL: 'file:///nonexistent' };
  let asked = [];
  const download = async (url) => { asked.push(url); throw new Error('no'); };
  await assert.rejects(L.fetchIntoVersions(env, { ...fetchCtx('upstream', 'linux-x64'), download, channel: '2.1.100' }),
    /launcher floor 2\.1\.208/);
  assert.deepStrictEqual(asked, []);
});

test('run with an empty versions/ fetches first, then launches the fetched version', { skip: NO_POSIX }, () => {
  const home = tmp();
  const rel = tmp();
  release(rel, '2.1.353', { 'linux-x64-musl': STUB, 'linux-x64': STUB, 'darwin-x64': STUB, 'darwin-arm64': STUB });
  const env = { ...baseEnv(home), CLODE_RELEASES_URL: 'file://' + rel };
  const r = run(mkEntry(home, 'upstream'), ['run', 'a'], env);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(lines(r.stdout, 'stub'), [path.join(versionsDir(env), '2.1.353')]);
  assert.deepStrictEqual(lines(r.stdout, 'arg'), ['a']);
});

// Ordinary NetBSD launches use real route selection, with stand-ins for the guest and Blink.
test('install then claude: a baude host follows the channel without a force flag and reuses the guest offline',
  { skip: NO_POSIX }, async () => {
    const home = tmp();
    const rel = tmp();
    release(rel, '2.1.358', { 'linux-x64-musl': STUB, 'linux-x64': 'GLIBC' });
    const env = { ...baseEnv(home), CLODE_RELEASES_URL: 'file://' + rel };
    const entry = mkEntry(home);
    const install = run(entry, ['install'], env);
    assert.strictEqual(install.status, 0, install.stderr);
    const link = path.join(home, '.local', 'bin', 'claude');
    const first = run(link, ['-p', 'hi'], env);
    assert.strictEqual(first.status, 0, first.stderr);
    assert.deepStrictEqual(lines(first.stdout, 'baude'), ['2.1.358']);
    assert.deepStrictEqual(lines(first.stdout, 'stub'), [path.join(baudeInputsDir(env), '2.1.358')]);
    assert.deepStrictEqual(lines(first.stdout, 'arg'), ['-p', 'hi']);
    assert.deepStrictEqual(lines(first.stdout, 'wrapper'), [entry]);
    assert.ok(!fs.existsSync(path.join(versionsDir(env), '2.1.358')));

    const offline = baseEnv(home);
    const again = run(entry, ['run', '--version'], offline);
    assert.strictEqual(again.status, 0, again.stderr);
    assert.deepStrictEqual(lines(again.stdout, 'baude'), ['2.1.358']);
    const baude = path.join(home, '.local', 'share', 'clode', 'baude', '2.1.358');
    await makeBaude(baude);  // Give the stand-in a real trailer for self-spawn.
    const wrapped = run(entry, [baude, 'daemon'], offline);
    assert.strictEqual(wrapped.status, 0, wrapped.stderr);
    assert.deepStrictEqual(lines(wrapped.stdout, 'arg'), ['daemon']);
    const invalid = run(entry, [baude, 'daemon'], { ...offline, CLODE_FORCE_ROUTE: 'invalid' });
    assert.strictEqual(invalid.status, 1);
    assert.match(invalid.stderr, /CLODE_FORCE_ROUTE=invalid/);
  });

test('automatic baude: missing musl provider refuses before fetching the binary', async () => {
  const home = tmp();
  const rel = tmp();
  release(rel, '2.1.358', { 'linux-x64': 'GLIBC' });
  const asked = [];
  const env = { HOME: home, CLODE_RELEASES_URL: 'file://' + rel };
  const download = async (url, dest) => { asked.push(url); return require('../../libexec/clode-net.cjs').downloadFile(url, dest); };
  await assert.rejects(L.fetchIntoVersions(env, { platform: 'netbsd', arch: 'arm64', download }), /needs the linux-x64-musl provider/);
  assert.ok(!asked.some((u) => u.endsWith('/claude')), asked.join(' '));
  assert.ok(!fs.existsSync(path.join(baudeInputsDir(env), '2.1.358')));
});

// ------------------------------------------- the signal model (R10, from runBundle) ----
function fakeChild() {
  const c = new EventEmitter();
  c.killed = [];
  c.kill = (sig) => { c.killed.push(sig); return true; };
  return c;
}
const quiet = { procOn: () => {}, procOff: () => {}, exit: () => {} };

test('execChild spawns the file with the args, stdio inherited, and the given env', () => {
  let call = null;
  const env = { A: '1' };
  L.execChild({ file: '/v/2.1.353', args: ['-p', 'hi'], env, ...quiet,
    spawn: (cmd, a, o) => { call = { cmd, a, o }; return fakeChild(); } });
  assert.strictEqual(call.cmd, '/v/2.1.353');
  assert.deepStrictEqual(call.a, ['-p', 'hi']);
  assert.strictEqual(call.o.stdio, 'inherit');
  assert.strictEqual(call.o.env, env);
});

test('execChild passes through the exit code, and maps a null one to 1', () => {
  for (const [code, want] of [[3, 3], [null, 1]]) {
    const child = fakeChild();
    let exited = null;
    L.execChild({ file: 'x', ...quiet, spawn: () => child, exit: (c) => { exited = c; } });
    child.emit('exit', code, null);
    assert.strictEqual(exited, want);
  }
});

test('execChild exits 128+signum when the child is killed by a signal', () => {
  const child = fakeChild();
  let exited = 'unset';
  L.execChild({ file: 'x', ...quiet, spawn: () => child, exit: (c) => { exited = c; } });
  child.emit('exit', null, 'SIGINT');
  assert.strictEqual(exited, 128 + os.constants.signals.SIGINT);
});

test('execChild ignores tty signals (SIGINT/SIGQUIT) and forwards directed ones (SIGTERM/SIGHUP)', () => {
  const child = fakeChild();
  const handlers = {};
  L.execChild({ file: 'x', ...quiet, spawn: () => child, procOn: (s, cb) => { handlers[s] = cb; } });
  for (const s of ['SIGINT', 'SIGQUIT', 'SIGTERM', 'SIGHUP']) assert.strictEqual(typeof handlers[s], 'function', s);
  // The child shares the terminal's process group, so the kernel already gave it the tty signal: forwarding would
  // deliver it twice and break the TUI's press-Ctrl-C-twice-to-exit.
  handlers.SIGINT();
  handlers.SIGQUIT();
  assert.deepStrictEqual(child.killed, []);
  handlers.SIGTERM();
  handlers.SIGHUP();
  assert.deepStrictEqual(child.killed, ['SIGTERM', 'SIGHUP']);
});

test('execChild removes its signal handlers when the child exits', () => {
  const child = fakeChild();
  const registered = new Set();
  const removed = new Set();
  L.execChild({ file: 'x', ...quiet, spawn: () => child,
    procOn: (s) => { registered.add(s); }, procOff: (s) => { removed.add(s); } });
  child.emit('exit', 0, null);
  assert.deepStrictEqual([...removed].sort(), [...registered].sort());
});

test('execChild reports a launch error and exits 1', () => {
  const child = fakeChild();
  let exited = null;
  let msg = '';
  L.execChild({ file: '/v/2.1.353', ...quiet, spawn: () => child, exit: (c) => { exited = c; },
    stderr: { write: (s) => { msg += s; } } });
  child.emit('error', new Error('boom'));
  assert.strictEqual(exited, 1);
  assert.match(msg, /clode: failed to launch \/v\/2\.1\.353: boom/);
});

// The REAL exit path, isolated: a detached helper (new session and process group) runs execChild on a child that
// signals ITSELF. The test process originates no signal, and nothing can reach its group.
function runHelper(childBody) {
  return new Promise((resolve, reject) => {
    const dir = tmp();
    const child = path.join(dir, 'child.cjs');
    fs.writeFileSync(child, childBody);
    const helper = path.join(dir, 'helper.cjs');
    fs.writeFileSync(helper, `require(${JSON.stringify(path.join(ROOT, 'libexec', 'clode-launcher.cjs'))})`
      + `.execChild({ file: process.execPath, args: [${JSON.stringify(child)}], env: process.env });\n`);
    const proc = realSpawn(NODE, [helper], { detached: true, stdio: 'ignore' });
    proc.on('error', reject);
    proc.on('exit', (code, signal) => resolve({ code, signal }));
  });
}

test('execChild (real, isolated): a self-signalled child maps to 128+signum', { skip: NO_POSIX }, async () => {
  const { code, signal } = await runHelper("process.kill(process.pid, 'SIGTERM');\n");
  assert.strictEqual(signal, null, 'the launcher itself exits normally, not by signal');
  assert.strictEqual(code, 128 + os.constants.signals.SIGTERM);
});

test('execChild (real, isolated): exit codes 7 and 0 pass through', async () => {
  assert.strictEqual((await runHelper('process.exit(7);\n')).code, 7);
  assert.strictEqual((await runHelper('process.exit(0);\n')).code, 0);
});

// ------------------------------------------------------------- minors, wave B ----
test('install refuses a directory at ~/.local/bin/claude, naming it, and leaves it alone', { skip: NO_POSIX }, () => {
  const home = tmp();
  const link = path.join(home, '.local', 'bin', 'claude');
  fs.mkdirSync(path.join(link, 'inside'), { recursive: true });
  const r = run(ENTRY, ['install'], baseEnv(home));
  assert.strictEqual(r.status, 1);
  assert.ok(r.stderr.includes(link), r.stderr);
  assert.match(r.stderr, /is a directory/);
  assert.ok(fs.statSync(path.join(link, 'inside')).isDirectory());
});

// The window between judging ~/.local/bin/claude and renaming over it: something put there meanwhile is refused, not
// replaced. The race is staged inside symlinkSync (the step between the two).
test('install: what appears at the link while installing is refused, not replaced', { skip: NO_POSIX }, (t) => {
  for (const before of ['nothing', 'upstream link']) {
    const home = tmp();
    const env = { HOME: home };
    const link = path.join(home, '.local', 'bin', 'claude');
    fs.mkdirSync(path.dirname(link), { recursive: true });
    if (before === 'upstream link') fs.symlinkSync(path.join(versionsDir(env), '2.1.353'), link);
    const real = fs.symlinkSync;
    t.mock.method(fs, 'symlinkSync', (target, p) => {
      real(target, p);
      fs.rmSync(link, { force: true });
      fs.writeFileSync(link, 'theirs\n');
    });
    const r = L.installClaudeLink({ env, self: fs.realpathSync(ENTRY) });
    t.mock.restoreAll();
    assert.strictEqual(r.status, 1, `${before}: ${r.message}`);
    assert.match(r.message, /changed while installing/);
    assert.strictEqual(fs.readFileSync(link, 'utf8'), 'theirs\n', `${before}: left as it is`);
    assert.deepStrictEqual(fs.readdirSync(path.dirname(link)), ['claude'], 'no temp link left behind');
  }
});

// A single-binary clode: process.execPath IS clode, and argv[1] is its first argument, not a script.
test('unusableSelf: a single binary is clode by execPath, whatever argv[1] is; an interpreter running a script is not', { skip: NO_POSIX }, () => {
  const exe = fs.realpathSync(ENTRY);   // stands in for the binary: an executable file
  const d = tmp();
  fs.writeFileSync(path.join(d, 'run'), 'a file that happens to be called run');
  for (const argv of [[exe, 'run', 'x'], [exe, exe, 'run'], [exe], [exe, path.join(d, 'run')]]) {
    assert.strictEqual(L.unusableSelf(exe, { execPath: exe, argv, mainFile: '/$sea/main.js' }), null, argv.join(' '));
  }
  assert.strictEqual(L.unusableSelf(exe, { execPath: exe, argv: [exe, 'run'], mainFile: undefined }), null);
  assert.match(L.unusableSelf(NODE, { execPath: NODE, argv: [NODE, MAIN, 'run'], mainFile: MAIN }), /interpreter running clode/);
  assert.match(L.unusableSelf(NODE, { execPath: NODE, argv: [NODE, MAIN, 'run'], mainFile: undefined }), /interpreter running clode/);
});

test('selfRunShape: SELF and the arguments, under an interpreter and as a single binary', () => {
  const { selfRunShape } = require('../../libexec/clode-main.cjs');
  const main = fs.realpathSync(MAIN);
  assert.deepStrictEqual(selfRunShape({ argv: [NODE, MAIN, 'run', 'x'], argv0: 'node', execPath: NODE }, MAIN),
    { self: main, args: ['run', 'x'], invokedAs: MAIN });
  const exe = fs.realpathSync(ENTRY);
  assert.deepStrictEqual(selfRunShape({ argv: [exe, 'run', 'x'], argv0: 'clode', execPath: exe }, MAIN),
    { self: exe, args: ['run', 'x'], invokedAs: 'clode' });
  assert.deepStrictEqual(selfRunShape({ argv: [exe, exe, 'run'], argv0: exe, execPath: exe }, MAIN),
    { self: exe, args: ['run'], invokedAs: exe });
  assert.deepStrictEqual(selfRunShape({ argv: [exe, '--version'], argv0: 'claude', execPath: exe }, MAIN),
    { self: exe, args: ['--version'], invokedAs: 'claude' });
});

// THE BLOBULATED clode (the shipped one): node-shim/loader.cjs presents process.argv as node would,
// [exe, <the entry member's archive path>, ARGS], and the entry's __filename is that same archive path, which is no
// file, so no realpath resolves it. MEASURED 2026-12-22 (plan 2d Task 7, NetBSD 11.1 amd64, clode blobulated from
// 0f2ad8cd by `stage0.mjs bootstrap`): the builder's own --version smoke failed, "clode: unknown command
// '/quaude/clode-main.bundle.cjs'": the archive path was taken for clode's first argument.
test('selfRunShape: a blobulated clode, whose entry is an archive member, not a file', () => {
  const { selfRunShape } = require('../../libexec/clode-main.cjs');
  const exe = fs.realpathSync(ENTRY);
  const member = '/quaude/clode-main.bundle.cjs';
  assert.deepStrictEqual(selfRunShape({ argv: [exe, member, '--version'], argv0: 'tjs', execPath: exe }, member),
    { self: exe, args: ['--version'], invokedAs: 'tjs' });
  assert.deepStrictEqual(selfRunShape({ argv: [exe, member, 'run', '-p', 'hi'], argv0: 'tjs', execPath: exe }, member),
    { self: exe, args: ['run', '-p', 'hi'], invokedAs: 'tjs' });
  assert.deepStrictEqual(selfRunShape({ argv: [exe, member], argv0: 'tjs', execPath: exe }, member),
    { self: exe, args: [], invokedAs: 'tjs' });
});

// The NAME it was run under, in the blobulated clode: the shim's process.argv0 is always 'tjs', so the name comes from
// the engine's raw argv[0] (tjs.args[0]). MEASURED 2026-12-22 (same VM and clode, CLODE_PROBE printing them): run
// through a `claude` symlink, tjs.args = ["claude","--version"] and ["./claude","--version"], process.argv0 "tjs";
// and `./claude --version` printed "clode 0.20261125.1", `claude -p hi` "clode: unknown command '-p'", where clode
// should have launched Claude Code.
test('selfRunShape: a blobulated clode run as claude takes the name from the engine\'s raw argv[0]', () => {
  const { selfRunShape } = require('../../libexec/clode-main.cjs');
  const exe = fs.realpathSync(ENTRY);
  const member = '/quaude/clode-main.bundle.cjs';
  for (const raw of ['claude', './claude', '/home/u/.local/bin/claude']) {
    assert.deepStrictEqual(selfRunShape({ argv: [exe, member, '-p', 'hi'], argv0: 'tjs', rawArgv0: raw, execPath: exe },
      member), { self: exe, args: ['-p', 'hi'], invokedAs: raw });
  }
  assert.deepStrictEqual(selfRunShape({ argv: [exe, member, 'run'], argv0: 'tjs', rawArgv0: 'clode', execPath: exe },
    member), { self: exe, args: ['run'], invokedAs: 'clode' });
});

// THE PRODUCTION WIRING of the test above: with no proc injected, selfRunShape reads this process's own argv,
// argv0 and execPath, and the engine's raw argv[0] from the global `tjs` the blobulated binary runs under. Here this
// process is made to look like one (process.argv as the loader presents it, a global tjs whose args[0] is `claude`),
// then restored. Breaking the default (tjsArgv0 answering undefined, or rawArgv0 dropped from the default proc) makes
// invokedAs 'node' here, and shipped `claude -p hi` back into "unknown command '-p'".
test('selfRunShape: by default, a blobulated clode takes its name from the global tjs.args[0]', () => {
  const { selfRunShape } = require('../../libexec/clode-main.cjs');
  const member = '/quaude/clode-main.bundle.cjs';
  const hadTjs = Object.prototype.hasOwnProperty.call(globalThis, 'tjs');
  const oldTjs = globalThis.tjs;
  const oldArgv = process.argv;
  try {
    globalThis.tjs = { args: ['claude', '-p', 'hi'] };
    process.argv = [process.execPath, member, '-p', 'hi'];
    assert.deepStrictEqual(selfRunShape(undefined, member),
      { self: process.execPath, args: ['-p', 'hi'], invokedAs: 'claude' });
  } finally {
    process.argv = oldArgv;
    if (hadTjs) globalThis.tjs = oldTjs; else delete globalThis.tjs;
  }
});

// launch() itself, in-process, with everything that acts injected: the route (recording what env it was given), the
// spawn, the prune.
function launchCtx(home, route, events, extra = {}) {
  const env = { HOME: home, CLODE_RELEASES_URL: 'file://' + path.join(home, 'no-releases'), ...(extra.env || {}) };
  const routes = [];
  const child = fakeChild();
  let exited = null;
  let said = '';
  const c = {
    env, self: fs.realpathSync(ENTRY), platform: extra.platform || 'linux', arch: 'x64',
    stdout: { write: (m) => { said += m; } }, stderr: { write: (m) => { said += m; } },
    exit: (code) => { exited = code; return code; },
    route: (p, a, available, opts) => { routes.push(opts); return { route, provider: 'linux-x64-musl' }; },
    detect: () => ({ kind: 'machine-code' }),
    blink: ENTRY, loader: ENTRY, checkInput: () => null,
    blobulate: async ({ out }) => { fs.writeFileSync(out, '#!/bin/sh\n', { mode: 0o755 }); },
    spawn: (file, args) => { events.push(['spawn', file, args]); return child; },
    procOn: () => {}, procOff: () => {},
    prune: (dir, opts) => { events.push(['prune', dir, opts]); return []; },
    ...extra.ctx,
  };
  return { c, env, routes, child, exited: () => exited, said: () => said };
}

test('a cached baude wrapper on a native host still requires the explicit route override', { skip: NO_POSIX }, async () => {
  const home = tmp();
  const baude = path.join(home, '.local', 'share', 'clode', 'baude', '2.1.358');
  await makeBaude(baude);
  const events = [];
  const ctx = { route: routeMachineCode };
  const native = launchCtx(home, null, events, { ctx });
  await L.launch([baude, 'daemon'], native.c);
  assert.strictEqual(native.exited(), 1);
  assert.match(native.said(), /requires the baude route/);
  assert.deepStrictEqual(events, []);
  const forced = launchCtx(home, null, events, { ctx, env: { CLODE_FORCE_ROUTE: 'baude' } });
  await L.launch([baude, 'daemon'], forced.c);
  assert.deepStrictEqual(events, [['spawn', baude, ['daemon']]]);
});

test('launch prunes after the spawn, keeping the selected version, with the launch env; not on a wrapper launch', { skip: NO_POSIX }, async () => {
  const home = tmp();
  const events = [];
  const k = launchCtx(home, 'upstream', events);
  const dir = versionsDir(k.env);
  for (const n of ['2.1.340', '2.1.345', '2.1.353']) mkStub(path.join(dir, n));
  await L.launch(['-p', 'hi'], k.c);
  assert.deepStrictEqual(events.map((e) => e[0]), ['spawn', 'prune']);
  assert.strictEqual(events[0][1], path.join(dir, '2.1.353'));
  const [, pdir, opts] = events[1];
  assert.strictEqual(pdir, dir);
  assert.deepStrictEqual(opts.keep, ['2.1.353', path.join(dir, '2.1.353')]);
  assert.strictEqual(opts.env, k.env, 'the launch env, not process.env');
  assert.ok(k.routes.length > 0 && k.routes.every((o) => o.env === k.env), 'every routing question gets the launch env');
  events.length = 0;
  await L.launch([path.join(dir, '2.1.340'), 'daemon'], k.c);
  assert.deepStrictEqual(events.map((e) => e[0]), ['spawn'], 'a self-spawn does not prune');
});

test('launch prunes where it can see what runs: Linux, and the baude route off Linux; not native routes elsewhere', { skip: NO_POSIX }, async () => {
  assert.strictEqual(L.prunesHere('linux', 'upstream'), true);
  assert.strictEqual(L.prunesHere('freebsd', 'baude'), true);
  assert.strictEqual(L.prunesHere('darwin', 'baude'), true);
  assert.strictEqual(L.prunesHere('darwin', 'upstream'), false, 'upstream\'s own updater keeps versions/ there');
  assert.strictEqual(L.prunesHere('win32', 'baude'), false);
  const home = tmp();
  const events = [];
  const k = launchCtx(home, 'upstream', events, { platform: 'darwin' });
  mkStub(path.join(versionsDir(k.env), '2.1.353'));
  await L.launch([], k.c);
  assert.deepStrictEqual(events.map((e) => e[0]), ['spawn']);
  const b = launchCtx(tmp(), 'baude', events.splice(0), { platform: 'freebsd', env: { CLODE_FORCE_ROUTE: 'baude' } });
  mkStub(path.join(baudeInputsDir(b.env), '2.1.353'));
  const ev = [];
  b.c.spawn = (file, args) => { ev.push(['spawn', file]); return b.child; };
  b.c.prune = (dir) => { ev.push(['prune', dir]); return []; };
  await L.launch([], b.c);
  assert.deepStrictEqual(ev.map((e) => e[0]), ['spawn', 'prune']);
  assert.strictEqual(ev[1][1], baudeInputsDir(b.env), 'the baude route prunes its own inputs');
});

// B22: the baude route's inputs never share upstream's versions/, so neither route sees the other's builds.
test('the baude route runs from baude-inputs/, the upstream route from versions/; neither sees the other', { skip: NO_POSIX }, async () => {
  const home = tmp();
  const events = [];
  const env = { CLODE_FORCE_ROUTE: 'baude' };
  const b = launchCtx(home, 'baude', events, { env });
  mkStub(path.join(versionsDir(b.env), '2.1.360'));        // upstream's (a glibc build, say): newer
  mkStub(path.join(baudeInputsDir(b.env), '2.1.353'));     // baude's musl input
  let blobulated = null;
  b.c.blobulate = async ({ claude, out }) => { blobulated = claude; fs.writeFileSync(out, '#!/bin/sh\n', { mode: 0o755 }); };
  await L.launch([], b.c);
  assert.strictEqual(blobulated, path.join(baudeInputsDir(b.env), '2.1.353'));
  const u = launchCtx(home, 'upstream', events);
  events.length = 0;
  await L.launch([], u.c);
  assert.strictEqual(events[0][1], path.join(versionsDir(u.env), '2.1.360'));
});

// B16: on a mode A route `claude update` is clode's update (upstream's own says "disabled by your administrator").
test('launch: `claude update` on the baude route runs clode update instead, saying so; on the upstream route it is claude\'s', { skip: NO_POSIX }, async () => {
  const home = tmp();
  const rel = tmp();
  release(rel, '2.1.353', { 'linux-x64-musl': 'MUSL' });
  const events = [];
  const b = launchCtx(home, 'baude', events, { env: { CLODE_FORCE_ROUTE: 'baude' } });
  b.env.CLODE_RELEASES_URL = 'file://' + rel;
  await L.launch(['update'], b.c);
  assert.strictEqual(b.exited(), 0, b.said());
  assert.deepStrictEqual(events, [], 'claude was not run');
  assert.match(b.said(), /own updater is off under baude .*running `clode update` instead/);
  assert.match(b.said(), /Claude Code 2\.1\.353 fetched into .*baude-inputs, baude ready at /);
  assert.strictEqual(fs.readFileSync(path.join(baudeInputsDir(b.env), '2.1.353'), 'utf8'), 'MUSL');
  // A host without native support gets the same update without a force flag.
  const n = launchCtx(tmp(), 'baude', events, { platform: 'netbsd', ctx: { route: routeMachineCode } });
  n.env.CLODE_RELEASES_URL = 'file://' + rel;
  await L.launch(['update'], n.c);
  assert.strictEqual(n.exited(), 0, n.said());
  assert.strictEqual(fs.readFileSync(path.join(baudeInputsDir(n.env), '2.1.353'), 'utf8'), 'MUSL');
  // The upstream route: upstream's own updater (mode B), so `update` goes to claude.
  const u = launchCtx(tmp(), 'upstream', events);
  mkStub(path.join(versionsDir(u.env), '2.1.353'));
  await L.launch(['update'], u.c);
  assert.deepStrictEqual(events.map((e) => [e[0], e[2]]).slice(0, 1), [['spawn', ['update']]]);
});

// B19: a version already there is checked against the manifest, not trusted for its name.
test('fetchIntoVersions: an existing version is checked against the manifest\'s sha256, and fetched again on a mismatch', async () => {
  const home = tmp();
  const rel = tmp();
  release(rel, '2.1.353', { 'linux-x64-musl': 'MUSL' });
  const env = { HOME: home, CLODE_RELEASES_URL: 'file://' + rel, CLODE_FORCE_ROUTE: 'baude' };
  const dest = path.join(baudeInputsDir(env), '2.1.353');
  mkStub(dest, 'MUSL');
  const asked = [];
  let said = '';
  const ctx = { ...fetchCtx('baude', 'linux-x64-musl'), stderr: { write: (m) => { said += m; } },
    download: async (url, to) => { asked.push(url); return require('../../libexec/clode-net.cjs').downloadFile(url, to); } };
  assert.deepStrictEqual(await L.fetchIntoVersions(env, ctx), { version: '2.1.353', path: dest, fetched: false });
  assert.ok(!asked.some((u) => u.endsWith('/claude')), 'a matching file is not downloaded again');
  const rec = path.join(home, '.local', 'share', 'clode', 'upstream-sha256', 'baude', '2.1.353');
  assert.strictEqual(JSON.parse(fs.readFileSync(rec, 'utf8')).sha256,
    crypto.createHash('sha256').update('MUSL').digest('hex'), 'the answer is remembered');
  fs.writeFileSync(dest, 'DAMAGED', { mode: 0o755 });
  const again = await L.fetchIntoVersions(env, ctx);
  assert.strictEqual(again.fetched, true);
  assert.strictEqual(fs.readFileSync(dest, 'utf8'), 'MUSL', 'fetched again');
  assert.match(said, /does not match the 2\.1\.353 manifest's sha256 for linux-x64-musl; fetching it again/);
});

// B15: a compat host is told so before the manifest is read, not "no build".
test('fetchIntoVersions: the compat route is refused before the manifest, even one that lacks its build', async () => {
  const home = tmp();
  const rel = tmp();
  release(rel, '2.1.353', { 'linux-x64': 'GLIBC' });
  const asked = [];
  await assert.rejects(L.fetchIntoVersions({ HOME: home, CLODE_RELEASES_URL: 'file://' + rel },
    { platform: 'darwin', arch: 'x64', stderr: { write() {} }, route: () => ({ route: 'compat', provider: 'darwin-x64' }),
      download: async (u) => { asked.push(u); throw new Error('no'); } }), /compat route is not in the first release/);
  assert.deepStrictEqual(asked, []);
});

// Review round, Minor 2: the remembered hash is keyed on ctime too. A same-size rewrite in place whose mtime is put
// back keeps size, mtime and inode; only ctime tells.
test('fetchIntoVersions: a same-size rewrite with its mtime put back is hashed again, not trusted', async () => {
  const home = tmp();
  const rel = tmp();
  release(rel, '2.1.353', { 'linux-x64-musl': 'MUSL' });
  const env = { HOME: home, CLODE_RELEASES_URL: 'file://' + rel, CLODE_FORCE_ROUTE: 'baude' };
  const dest = path.join(baudeInputsDir(env), '2.1.353');
  mkStub(dest, 'MUSL');
  const T = 1700000000;   // whole seconds, so putting the mtime back is exact on every filesystem
  fs.utimesSync(dest, T, T);
  let said = '';
  const ctx = { ...fetchCtx('baude', 'linux-x64-musl'), stderr: { write: (m) => { said += m; } } };
  assert.strictEqual((await L.fetchIntoVersions(env, ctx)).fetched, false);
  const before = fs.statSync(dest);
  // A later ctime: whole seconds on a filesystem that keeps no finer (HFS+ on the Mac), so wait out the second there.
  await new Promise((r) => setTimeout(r, before.ctimeMs % 1000 === 0 ? 1100 : 20));
  fs.writeFileSync(dest, 'EVIL');
  fs.utimesSync(dest, T, T);
  const after = fs.statSync(dest);
  assert.deepStrictEqual([after.size, after.mtimeMs, after.ino], [before.size, before.mtimeMs, before.ino], 'only ctime moved');
  const again = await L.fetchIntoVersions(env, ctx);
  assert.strictEqual(again.fetched, true);
  assert.strictEqual(fs.readFileSync(dest, 'utf8'), 'MUSL');
  assert.match(said, /does not match the 2\.1\.353 manifest's sha256/);
});

// Review round, Minor 2 (second half): where it is UNVERIFIED that upstream's updater writes the manifest's bytes
// (macOS, Windows), a mismatch tries a fresh copy but keeps upstream's file when that fails; on Linux, measured, it
// is an error.
test('fetchIntoVersions: an unmeasured upstream route keeps upstream\'s mismatching file when a fresh copy fails', async () => {
  for (const [platform, provider, soft] of [['darwin', 'darwin-arm64', true], ['win32', 'win32-x64', true],
    ['linux', 'linux-x64', false]]) {
    const home = tmp();
    const rel = tmp();
    release(rel, '2.1.353', { [provider]: 'REAL' });
    fs.rmSync(path.join(rel, '2.1.353', provider, 'claude'));   // the fresh copy fails
    const env = { HOME: home, CLODE_RELEASES_URL: 'file://' + rel };
    const dest = path.join(versionsDir(env), '2.1.353');
    mkStub(dest, 'UPSTREAM WROTE THIS');
    let said = '';
    const ctx = { platform, arch: 'arm64', stderr: { write: (m) => { said += m; } },
      route: () => ({ route: 'upstream', provider }) };
    if (soft) {
      assert.deepStrictEqual(await L.fetchIntoVersions(env, ctx), { version: '2.1.353', path: dest, fetched: false });
      assert.match(said, new RegExp(`on ${platform} writes the manifest's bytes is UNVERIFIED`));
      assert.match(said, /keeping .* as upstream's updater left it: download of Claude Code 2\.1\.353 failed/);
    } else {
      await assert.rejects(L.fetchIntoVersions(env, ctx), /download of Claude Code 2\.1\.353 failed/);
    }
    assert.strictEqual(fs.readFileSync(dest, 'utf8'), 'UPSTREAM WROTE THIS', platform);
  }
});

// Review round, Minor 5: a partial named the way clode named them before the host tag (`.<ver>.clode-partial.<pid>`)
// is swept when its pid is dead here, so one left by an earlier clode does not stay forever.
test('fetchIntoVersions sweeps an old-style partial (no host tag) whose pid is dead', async () => {
  const home = tmp();
  const rel = tmp();
  release(rel, '2.1.353', { 'linux-x64-musl': 'MUSL' });
  const env = { HOME: home, CLODE_RELEASES_URL: 'file://' + rel, CLODE_FORCE_ROUTE: 'baude' };
  const dir = baudeInputsDir(env);
  fs.mkdirSync(dir, { recursive: true });
  const old = path.join(dir, `.2.1.352.clode-partial.${deadPid()}`);
  const live = path.join(dir, `.2.1.352.clode-partial.${process.ppid}`);
  for (const p of [old, live]) fs.writeFileSync(p, 'PARTIAL');
  await L.fetchIntoVersions(env, fetchCtx('baude', 'linux-x64-musl'));
  assert.ok(!fs.existsSync(old));
  assert.ok(fs.existsSync(live));
});

test('checkout baude selection keeps the pending input and applies only to a user launch', { skip: NO_POSIX }, async () => {
  const b = launchCtx(tmp(), 'baude', [], { platform: 'netbsd', ctx: { route: routeMachineCode } });
  const dir = baudeInputsDir(b.env);
  for (const v of ['2.1.351', '2.1.352', '2.1.353', '2.1.354']) mkStub(path.join(dir, v));
  let result, keep;
  b.c.spawn = (file, args, opts) => { result = { file, env: opts.env }; return b.child; };
  b.c.prune = (_, opts) => { keep = opts.keep; };
  b.c.chooseLift = versions => ({ selected: versions[3], env: { BLINK_LIFT: '/test.so' } });
  await L.launch([], b.c);
  assert.equal(path.basename(result.file), '2.1.351');
  assert.equal(result.env.BLINK_LIFT, '/test.so');
  assert.ok(keep.includes('2.1.354') && keep.includes('2.1.351'));
  assert.ok(!keep.includes('2.1.352'));
  b.env.CLODE_LIFT_LATEST = '1';
  await L.launch([], b.c);
  assert.equal(path.basename(result.file), '2.1.354');
  assert.ok(keep.includes('2.1.351'));
  b.env.CLODE_LIFT = '0';
  await L.launch([], b.c);
  assert.equal(path.basename(result.file), '2.1.354');
  assert.equal(result.env.BLINK_LIFT, undefined);
  assert.ok(!keep.includes('2.1.351'));
  delete b.env.CLODE_LIFT;
  b.c.chooseLift = () => { throw new Error('incomplete settings'); };
  await L.launch([], b.c);
  assert.match(b.said(), /incomplete settings/);
});

test('checkout baude updates require a map before fetching unless latest was requested', { skip: NO_POSIX }, async () => {
  const b = launchCtx(tmp(), 'baude', [], { env: { CLODE_FORCE_ROUTE: 'baude' } });
  const dir = baudeInputsDir(b.env);
  const rel = tmp();
  release(rel, '2.1.354', { 'linux-x64-musl': 'MUSL' });
  b.env.CLODE_RELEASES_URL = 'file://' + rel;
  mkStub(path.join(dir, '2.1.353'));
  let scheduled;
  b.c.chooseLift = versions => { scheduled = versions[0].version; };
  b.c.ensureLiftMap = async () => { throw new Error('map unavailable'); };
  await assert.rejects(L.updateVersions(b.c), /map unavailable/);
  assert.ok(!fs.existsSync(path.join(dir, '2.1.354')));
  assert.equal(scheduled, undefined);
  b.c.ensureLiftMap = async (v, sum) => {
    assert.equal(v, '2.1.354');
    assert.match(sum, /^[0-9a-f]{64}$/);
  };
  assert.equal((await L.updateVersions(b.c)).version, '2.1.354');
  assert.equal(scheduled, '2.1.354');
  release(rel, '2.1.355', { 'linux-x64-musl': 'NEW' });
  b.c.ensureLiftMap = async () => { throw new Error('map unavailable'); };
  b.env.CLODE_LIFT_LATEST = '1';
  assert.equal((await L.updateVersions(b.c)).version, '2.1.355');
  assert.match(b.said(), /may be slow/);
  release(rel, '2.1.356', { 'linux-x64-musl': 'LAST' });
  delete b.env.CLODE_LIFT_LATEST;
  b.env.CLODE_LIFT = '0';
  assert.equal((await L.updateVersions(b.c)).version, '2.1.356');
  assert.equal(scheduled, '2.1.355');
});

test('checkout baude first use and sole input repair work without a map', { skip: NO_POSIX }, async () => {
  const rel = tmp();
  release(rel, '2.1.354', { 'linux-x64-musl': 'MUSL' });
  const b = launchCtx(tmp(), 'baude', [], { env: { CLODE_FORCE_ROUTE: 'baude', CLODE_RELEASES_URL: 'file://' + rel } });
  b.c.ensureLiftMap = async () => { throw new Error('map unavailable'); };
  const got = await L.updateVersions(b.c);
  assert.equal(got.fetched, true);
  fs.writeFileSync(got.path, 'damaged');
  assert.equal((await L.updateVersions(b.c)).fetched, true);
  assert.equal(fs.readFileSync(got.path, 'utf8'), 'MUSL');
});
