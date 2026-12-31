'use strict';
// forced-win32: spawn-injected: every runNaude call here injects spawn (firstPass and the guard dispatch), or stops before
// one (requireMain for the second pass, requireRg for rg); libexec/naude-entry.cjs's top-level require of node's process module is
// the only reach into the real OS, and no test calls it. So the forced-win32 pass runs this file: the win32 policy branch
// (#2087, CI 44443821699) is a branch in OUR code it can see.
const { test } = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { runNaude } = require('../../../libexec/naude-entry.cjs');

// Task 5 (naude notify-only parity): naude must expose the SAME
// globalThis.__clodeCheckUpdate global the quaude PRELUDE installs (extract-
// claude-js.cjs), and must no longer wire up a CLODE_SELF/--clode-internal-update
// spawn-back-to-the-builder callback — a naude cannot rebuild itself, and the
// notify-only autoupdater patch (Task 3) never spawns anything.
test('naude exposes __clodeCheckUpdate and does not spawn a builder on update', () => {
  const src = require('node:fs').readFileSync(require.resolve('../../../libexec/naude-entry.cjs'), 'utf8');
  assert.match(src, /__clodeCheckUpdate/);
  assert.doesNotMatch(src, /--clode-internal-update/);
});

// Task 5 review fix (round 1): the source-text test above proves naude-entry
// CAN provide __clodeCheckUpdate; it does NOT prove the baked cli.cjs's own
// PRELUDE can actually resolve `require(__dirname + '/target-update-check.cjs')`
// at runtime — that resolution succeeds only because the first pass's
// materializeAssets call requests 'target-update-check.cjs' alongside
// cli.cjs/bun-shim.cjs, so it lands on disk in the SAME workDir cli.cjs's
// __dirname points at. Nothing else in the suite pins that literal in the
// `names` array (naude-build.test.cjs covers the SEA-asset/build-time layer;
// naude-sea.test.cjs's materializeAssets test uses its own hardcoded names) —
// a silent removal here would still pass all other tests and only the
// environment-gated naude-smoke test would ever catch it.
test('first pass materializes target-update-check.cjs alongside cli.cjs (the notify-only autoupdater dependency)', () => {
  let names = null;
  runNaude({
    argv: [], execPath: '/naude', env: {}, cacheDir: os.tmpdir(), workDir: '/work',
    sea: fakeSea(),
    materializeDeps: () => '/deps',
    materializeAssets: (opts) => { names = opts.names; return opts.destDir; },
    spawn: () => ({ on() {} }),
    procOn: () => {}, procOff: () => {}, exit: () => {},
    onExit: (cb) => cb(0, null),
  });
  assert.ok(Array.isArray(names) && names.includes('target-update-check.cjs'),
    `materializeAssets must be called with 'target-update-check.cjs' in its names array, or cli.cjs's own ` +
    `PRELUDE require(__dirname + '/target-update-check.cjs') 404s the moment the notify-only autoupdater fires. ` +
    `Got: ${JSON.stringify(names)}`);
});

function fakeSea() {
  const assets = { 'cli.cjs': 'CLI', 'bun-shim.cjs': 'SHIM', 'deps.tar': '', 'deps.sig': 'sig0' };
  return { isSea: () => true, getRawAsset: (n) => { const b = Buffer.from(assets[n] || ''); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); } };
}

// The default `sea` MUST be the node:sea module — the thing whose getRawAsset the
// materializers call. Passing naude-sea.cjs (the HELPERS module) here type-checks
// and unit-passes, then dies in the real SEA with "sea.getRawAsset is not a
// function" on the very first boot. Every other test in this file injects both a
// fake sea AND stubbed materializers, so nothing else exercises this seam: assert
// on the DEFAULT, with only the materializers stubbed, or the bug hides again.
test('first pass defaults `sea` to the node:sea module, not the helpers module', () => {
  const seen = {};
  runNaude({
    argv: [], execPath: '/naude', env: {}, cacheDir: os.tmpdir(), workDir: '/work',
    // NOTE: no `sea` override — the default is what is under test.
    materializeDeps: ({ sea }) => { seen.deps = sea; return '/deps'; },
    materializeAssets: ({ sea, destDir }) => { seen.assets = sea; return destDir; },
    spawn: () => ({ on() {} }),
    procOn: () => {}, procOff: () => {}, exit: () => {},
    onExit: (cb) => cb(0, null),
  });
  for (const [who, sea] of Object.entries(seen)) {
    assert.strictEqual(typeof sea?.getRawAsset, 'function',
      `materialize${who === 'deps' ? 'Deps' : 'Assets'} was handed an object with no getRawAsset — it cannot read a single embedded asset`);
    assert.strictEqual(typeof sea?.isSea, 'function', 'the sea seam must be the node:sea module');
  }
  assert.ok(!('materializeDeps' in (seen.deps || {})),
    'the helpers module leaked in as `sea` — that is the shape of the boot-killing bug');
});

// A fake child that records the signals it is asked to kill with (mirrors the
// clode-run.test.cjs fakeChild, adapted to naude's spawn seam shape which returns
// a plain object rather than an EventEmitter — naude drives exit via the onExit seam).
function fakeChild() {
  return { killed: [], kill(sig) { this.killed.push(sig); return true; }, on() {} };
}

// Run the first pass with sensible defaults, letting the caller override seams and
// capture what happened. Returns { call, child, exited, handlers, registered, removed }.
const NO_POLICY_HOST = { platform: 'linux', procVersion: () => undefined, exists: () => false };
// The guard's private directory is `<clode cache>/guard` (update-guard.cjs guardDirPath): every first pass here names a
// scratch clode cache, so no row ever writes a real one.
const GUARD_CACHE = fs.mkdtempSync(path.join(os.tmpdir(), 'naude-guard-cache-'));
process.on('exit', () => { fs.rmSync(GUARD_CACHE, { recursive: true, force: true }); });
function firstPass(overrides = {}) {
  const captured = { call: null, exited: 'unset', handlers: {}, registered: [], removed: [] };
  const child = overrides.child || fakeChild();
  runNaude(Object.assign({
    argv: ['--version'], execPath: '/naude',
    sea: fakeSea(), env: { CLODE_CACHE: GUARD_CACHE }, cacheDir: os.tmpdir(),
    // A host with no admin policy, whatever the runner's: windows-latest is "always" (policyProbe), and a runner
    // with /etc/claude-code "may" (CI 44443821699 took 'merge' for a 'layers' test there).
    policyHost: NO_POLICY_HOST,
    materializeDeps: () => '/deps',
    materializeAssets: ({ destDir }) => destDir,
    workDir: '/work',
    spawn: (cmd, args, opts) => { captured.call = { cmd, args, opts }; return child; },
    procOn: (s, cb) => { captured.handlers[s] = cb; captured.registered.push(s); },
    procOff: (s) => { captured.removed.push(s); },
    exit: (c) => { captured.exited = c; },
  }, overrides));
  captured.child = child;
  return captured;
}

test('first pass (isSea, no sentinel) re-invokes execPath in run-as-node with cli.cjs + NODE_PATH', () => {
  let call = null; let exited = null;
  runNaude({
    argv: ['--version'], execPath: '/naude',
    sea: fakeSea(), env: {}, cacheDir: require('os').tmpdir(),
    materializeDeps: () => '/deps',
    materializeAssets: ({ destDir }) => destDir,
    workDir: '/work',
    spawn: (cmd, args, opts) => { call = { cmd, args, opts }; return { on(){}, }; },
    procOn: () => {}, procOff: () => {}, exit: (c) => { exited = c; },
    onExit: (cb) => cb(0, null),
  });
  assert.strictEqual(call.cmd, '/naude');
  // path.join/-delimiter, not POSIX literals: runNaude builds these with
  // path.join, so on Windows they come back '\work\cli.cjs' and
  // '\deps\node_modules'. Literals here asserted a POSIX-only shape and failed
  // every windows-latest run. (The test at :160 below already had this right.)
  assert.strictEqual(call.opts.env.NAUDE_RUN_AS_NODE, path.join('/work', 'cli.cjs'));
  assert.ok(call.opts.env.NODE_PATH.includes(path.join('/deps', 'node_modules')),
    `NODE_PATH lacks the materialized deps dir: ${call.opts.env.NODE_PATH}`);
  // execPath is truthy here, so guard injection (see the dedicated tests below)
  // now always appends --settings <file> after the user's own args — assert
  // the user arg survives untouched at the front rather than an exact array
  // match, and clean up the ephemeral file this run wrote.
  assert.strictEqual(call.args[0], '--version');
  const settingsIdx = call.args.indexOf('--settings');
  if (settingsIdx !== -1) fs.rmSync(call.args[settingsIdx + 1], { force: true });
  assert.strictEqual(exited, 0);
});

test('second pass (sentinel set) runs the target cli.cjs as main', () => {
  let required = null;
  const env = { NAUDE_RUN_AS_NODE: '/work/cli.cjs' };
  runNaude({
    argv: ['--version'], execPath: '/naude',
    env,
    requireMain: (p, argv) => { required = { p, argv }; },
  });
  assert.strictEqual(required.p, '/work/cli.cjs');
  assert.deepStrictEqual(required.argv, ['/naude', '/work/cli.cjs', '--version']);
  // Minor: the sentinel is stripped before the target runs, so the baked cli.cjs
  // never sees NAUDE_RUN_AS_NODE (and never mistakes itself for a first pass).
  assert.ok(!('NAUDE_RUN_AS_NODE' in env), 'sentinel deleted from the target env');
});

// --- first pass: exit-status mapping (ports of clode-run's exit semantics) ----
test('first pass: a signal death maps to 128+signum (SIGTERM -> 143)', () => {
  const { exited } = firstPass({ onExit: (cb) => cb(null, 'SIGTERM') });
  assert.strictEqual(exited, 128 + os.constants.signals.SIGTERM);
  assert.strictEqual(exited, 143);
});

test('first pass: a null exit code maps to 1', () => {
  const { exited } = firstPass({ onExit: (cb) => cb(null, null) });
  assert.strictEqual(exited, 1);
});

test('first pass: a non-zero exit code passes through', () => {
  const { exited } = firstPass({ onExit: (cb) => cb(7, null) });
  assert.strictEqual(exited, 7);
});

// --- first pass: signal model (tty vs directed) -------------------------------
test('first pass: ignores tty signals (SIGINT/SIGQUIT), forwards directed (SIGTERM/SIGHUP)', () => {
  const cap = firstPass({ onExit: () => {} });
  for (const s of ['SIGINT', 'SIGQUIT', 'SIGTERM', 'SIGHUP']) {
    assert.strictEqual(typeof cap.handlers[s], 'function', `handler registered for ${s}`);
  }
  // tty signals reach the child directly via the shared foreground group; forwarding
  // would double-deliver, so these handlers are NO-OPs.
  cap.handlers.SIGINT();
  cap.handlers.SIGQUIT();
  assert.deepStrictEqual(cap.child.killed, [], 'tty signals must not be forwarded');
  // directed signals reach only our pid, so they ARE forwarded to the child.
  cap.handlers.SIGTERM();
  cap.handlers.SIGHUP();
  assert.deepStrictEqual(cap.child.killed, ['SIGTERM', 'SIGHUP']);
});

test('first pass: every registered signal handler is torn down when the child exits', () => {
  const cap = firstPass({ onExit: (cb) => cb(0, null) });
  assert.deepStrictEqual([...cap.removed].sort(), [...cap.registered].sort(),
    'every registered signal handler is removed on exit');
});

// --- first pass: NAUDE_CACHE env plumbs the deps-materialization cache dir -----
test('first pass: NAUDE_CACHE env sets the cacheDir passed to materializeDeps', () => {
  let seenCacheDir = null;
  runNaude({
    // execPath: '' — this test isn't about guard injection, and injection
    // would try to write its ephemeral settings file under the (nonexistent)
    // '/custom' cacheDir asserted below, which is unrelated ENOENT noise.
    argv: ['--version'], execPath: '',
    sea: fakeSea(), env: { NAUDE_CACHE: '/custom' },
    materializeDeps: ({ cacheDir }) => { seenCacheDir = cacheDir; return '/deps'; },
    materializeAssets: ({ destDir }) => destDir,
    spawn: () => ({ on() {} }),
    procOn: () => {}, procOff: () => {}, exit: () => {},
    onExit: (cb) => cb(0, null),
  });
  assert.strictEqual(seenCacheDir, '/custom');
});

// --- first pass: NODE_PATH prepend preserves a prior value --------------------
test('first pass: NODE_PATH prepends the deps node_modules, preserving a prior value', () => {
  const { call } = firstPass({ env: { NODE_PATH: '/pre' }, onExit: () => {} });
  assert.strictEqual(
    call.opts.env.NODE_PATH,
    path.join('/deps', 'node_modules') + path.delimiter + '/pre');
});

// --- first pass: the target-env contract lands in the child's env ------------
test('first pass shapes the child env with the target contract', () => {
  let call = null;
  runNaude({
    argv: [], execPath: '/naude', env: { PATH: '/usr/bin' }, cacheDir: os.tmpdir(), workDir: '/work',
    sea: fakeSea(),
    materializeDeps: () => '/deps',
    materializeAssets: ({ destDir }) => destDir,
    spawn: (cmd, args, o) => { call = o; return { on() {} }; },
    procOn: () => {}, procOff: () => {}, exit: () => {},
    onExit: (cb) => cb(0, null),
  });
  // The contract the runner used to apply at launch; naude applies it to itself.
  assert.strictEqual(call.env.DISABLE_INSTALLATION_CHECKS, '1');
  assert.strictEqual(call.env.NODE_USE_ENV_PROXY, '1');
  // NODE_PATH stays naude's own business (materialized deps), not target-env's.
  // path.join, not a POSIX literal — see the note at the first-pass test above.
  assert.ok(call.env.NODE_PATH.includes(path.join('/deps', 'node_modules')),
    `NODE_PATH lacks the materialized deps dir: ${call.env.NODE_PATH}`);
  // Task 5: naude never sets CLODE_SELF at all any more (bakedBuilder/the
  // `builder` seam were removed) — the notify-only autoupdater (Task 3) never
  // spawns a builder, so there is nothing left for it to point at.
  assert.strictEqual(call.env.CLODE_SELF, undefined, 'naude must never set CLODE_SELF (Task 5: retired)');
});

// Task 5 (auto-update notify-only): a naude cannot rebuild itself, and the
// notify-only autoupdater patch never spawns a builder, so CLODE_SELF is
// GONE — not merely unset-by-default. Both a stray `builder` opt override and
// a real SEA `builder` asset (either of which used to seed CLODE_SELF) must
// have zero effect now; this guards against the wiring quietly coming back.
test('first pass never sets CLODE_SELF, even with a stray `builder` override or a real SEA `builder` asset', () => {
  let call = null;
  runNaude({
    argv: [], execPath: '/naude', env: {}, cacheDir: os.tmpdir(), workDir: '/work',
    sea: fakeSea(),
    builder: '/usr/local/bin/clode',            // a stray override — must be ignored
    materializeDeps: () => '/deps',
    materializeAssets: ({ destDir }) => destDir,
    spawn: (cmd, args, o) => { call = o; return { on() {} }; },
    procOn: () => {}, procOff: () => {}, exit: () => {},
    onExit: (cb) => cb(0, null),
  });
  assert.strictEqual(call.env.CLODE_SELF, undefined,
    'a stray `builder` override must not resurrect CLODE_SELF');

  let call2 = null;
  const sea = Object.assign(fakeSea(), {
    getAsset: (name) => (name === 'builder' ? '/usr/local/bin/clode' : (() => { throw new Error(`no such asset: ${name}`); })()),
  });
  runNaude({
    argv: [], execPath: '/naude', env: {}, cacheDir: os.tmpdir(), workDir: '/work',
    sea,
    materializeDeps: () => '/deps',
    materializeAssets: ({ destDir }) => destDir,
    spawn: (cmd, args, o) => { call2 = o; return { on() {} }; },
    procOn: () => {}, procOff: () => {}, exit: () => {},
    onExit: (cb) => cb(0, null),
  });
  assert.strictEqual(call2.env.CLODE_SELF, undefined,
    'a real SEA `builder` asset must not resurrect CLODE_SELF');
});

test('first pass never declares CLODE_TARGET_KIND / CLODE_TARGET (rebuild machinery retired)', () => {
  // These once told the rebuild callback what kind of target to rebuild and
  // where. Auto-update is notify-only now (a version check, no rebuild), so the
  // target no longer needs to declare its own identity to the env.
  let call = null;
  runNaude({
    argv: [], execPath: '/naude', env: {}, cacheDir: os.tmpdir(), workDir: '/work',
    sea: fakeSea(),
    materializeDeps: () => '/deps',
    materializeAssets: ({ destDir }) => destDir,
    spawn: (cmd, args, o) => { call = o; return { on() {} }; },
    procOn: () => {}, procOff: () => {}, exit: () => {},
    onExit: (cb) => cb(0, null),
  });
  assert.ok(!('CLODE_TARGET_KIND' in call.env), 'CLODE_TARGET_KIND is retired');
  assert.ok(!('CLODE_TARGET' in call.env), 'CLODE_TARGET is retired');
});

// --- guard dispatch: `--clode-update-guard` short-circuits everything else ----
// A fake stdin that synchronously drives the standard flowing-mode `.on('data',
// ...)` / `.on('end', ...)` pair naude-entry uses to read stdin — matches how a
// real process.stdin behaves closely enough for this seam (data emitted before
// end), without needing a real stream.
function fakeStdin(jsonStr) {
  return {
    on(event, cb) {
      if (event === 'data') cb(Buffer.from(jsonStr));
      if (event === 'end') cb();
      return this;
    },
  };
}

function fakeStdout() {
  const chunks = [];
  return { chunks, write(s) { chunks.push(s); } };
}

test('guard dispatch: --clode-update-guard reads stdin, emits the deny verdict, exits 0, never spawns', () => {
  const stdout = fakeStdout();
  let exited = 'unset';
  let spawnCalled = false;
  runNaude({
    argv: ['--clode-update-guard'],
    stdin: fakeStdin(JSON.stringify({ tool_input: { command: 'claude update' } })),
    stdout,
    exit: (c) => { exited = c; },
    spawn: () => { spawnCalled = true; return { on() {} }; },
  });
  assert.strictEqual(exited, 0);
  assert.strictEqual(spawnCalled, false, 'the bundle must never be spawned for the guard-dispatch invocation');
  assert.strictEqual(stdout.chunks.length, 1);
  const verdict = JSON.parse(stdout.chunks[0]);
  assert.strictEqual(verdict.hookSpecificOutput.permissionDecision, 'deny');
});

test('guard dispatch: allowed command -> no stdout write, exit 0, no spawn', () => {
  const stdout = fakeStdout();
  let exited = 'unset';
  let spawnCalled = false;
  runNaude({
    argv: ['--clode-update-guard'],
    stdin: fakeStdin(JSON.stringify({ tool_input: { command: 'ls -la' } })),
    stdout,
    exit: (c) => { exited = c; },
    spawn: () => { spawnCalled = true; return { on() {} }; },
  });
  assert.strictEqual(exited, 0);
  assert.strictEqual(spawnCalled, false);
  assert.strictEqual(stdout.chunks.length, 0, 'an allowed command emits nothing (bare exit 0 = allow)');
});

test('guard dispatch: unparseable stdin fails OPEN (no crash, no stdout, exit 0)', () => {
  const stdout = fakeStdout();
  let exited = 'unset';
  runNaude({
    argv: ['--clode-update-guard'],
    stdin: fakeStdin('not json'),
    stdout,
    exit: (c) => { exited = c; },
    spawn: () => { throw new Error('must not spawn'); },
  });
  assert.strictEqual(exited, 0);
  assert.strictEqual(stdout.chunks.length, 0);
});

// --- guard injection: execPath (the naude's OWN path) wires --settings into --
// --- the child argv. This is the real production data flow: shapeTargetEnv ----
// puts execPath into the CHILD's env.CLODE_TARGET during boot (see the
// `CLODE_TARGET=<the naude exe>` test above) — nothing ever sets it on the RAW
// incoming env before the process starts. So the gate MUST read execPath, not
// env.CLODE_TARGET, or the hook is permanently inert in real boots (it only
// ever passed before because unit tests injected env.CLODE_TARGET by hand).
test('first pass: execPath present (env.CLODE_TARGET NOT set) -> child argv gets --settings <inline JSON> wiring the PreToolUse guard hook from execPath', () => {
  // env stays {} -- no CLODE_TARGET anywhere -- proving injection fires from execPath alone. With no user --settings
  // the guard's settings are the one --settings, INLINE (fix round 1: nothing written to disk for it).
  const cap = firstPass({ execPath: '/opt/naude', env: {} });
  const idx = cap.call.args.indexOf('--settings');
  assert.ok(idx !== -1, '--settings must be appended to the child argv');
  const written = JSON.parse(cap.call.args[idx + 1]);
  assert.strictEqual(
    written.hooks.PreToolUse[0].hooks[0].command,
    '"/opt/naude" --clode-update-guard');
  assert.strictEqual(written.hooks.PreToolUse[0].matcher, 'Bash');
});

test('first pass: execPath falsy (no own binary to call back into) -> no --settings added to the child argv', () => {
  const cap = firstPass({ execPath: '', onExit: (cb) => cb(0, null) });
  assert.strictEqual(cap.call.args.indexOf('--settings'), -1);
});

// C1 + fix round 1 (grep-native sandbox round 3): the user's own --settings reaches the bundle UNCHANGED (the bundle
// keeps one --settings, and drops a schema-invalid file whole: anything merged into it would go too); the guard's hook
// rides a session plugin beside it. The rule is libexec/update-guard.cjs's, shared with quaude.
function pluginHooks(args) {
  const i = args.indexOf('--plugin-dir');
  assert.ok(i !== -1, `--plugin-dir carries the guard: ${JSON.stringify(args)}`);
  return { dir: args[i + 1], hooks: JSON.parse(fs.readFileSync(path.join(args[i + 1], 'hooks', 'hooks.json'), 'utf8')) };
}
test('first pass: the user\'s --settings reaches the child unchanged; the guard hook rides --plugin-dir', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naude-user-settings-'));
  const userFile = path.join(dir, 'mine.json');
  fs.writeFileSync(userFile, JSON.stringify({ permissions: 5 }));
  const cap = firstPass({ argv: ['-p', 'x', '--settings', userFile] });
  const at = cap.call.args.flatMap((a, i) => (a === '--settings' ? [i] : []));
  assert.strictEqual(at.length, 1, `exactly one --settings reaches the bundle: ${JSON.stringify(cap.call.args)}`);
  assert.strictEqual(cap.call.args[at[0] + 1], userFile, 'the user\'s own value, untouched');
  const { dir: pluginDir, hooks } = pluginHooks(cap.call.args);
  assert.deepStrictEqual(hooks.hooks.PreToolUse.map((h) => h.hooks[0].command), ['"/naude" --clode-update-guard']);
  assert.ok(JSON.parse(fs.readFileSync(path.join(pluginDir, '.claude-plugin', 'plugin.json'), 'utf8')).name);
  assert.strictEqual(cap.call.args.indexOf('--managed-settings'), -1, 'naude injects no sandbox setting');
  // A private directory. What makes it private differs, and each platform's assertion is the guarantee it has:
  //  - EVERYWHERE: it is `<clode cache>/guard` (update-guard.cjs guardDirPath), a real directory, in the user's own
  //    home (here the scratch cache this file names).
  //  - POSIX: mode 0700, ours (guardDirRefusal refuses anything else).
  //  - Windows: there are no POSIX modes (node reports 0o666 for any writable directory: CI 44460009323 saw 438), and
  //    no owner (process.getuid is absent). The directory inherits the ACL of the user's profile (the user, SYSTEM and
  //    Administrators). Unmeasured: no icacls row runs here (this file runs in the forced-win32 pass, which spawns
  //    nothing); the BACKLOG entry on the guard directory names the windows-latest row that would measure it.
  const guardDir = path.dirname(pluginDir);
  assert.strictEqual(guardDir, path.join(GUARD_CACHE, 'guard'), 'the clode cache\'s guard directory');
  assert.ok(fs.lstatSync(guardDir).isDirectory() && !fs.lstatSync(guardDir).isSymbolicLink());
  if (process.platform !== 'win32') assert.strictEqual(fs.statSync(guardDir).mode & 0o777, 0o700, 'mode 0700');
  fs.rmSync(dir, { recursive: true, force: true });
});

// Controller ruling 2026-11-19 (option (a)): one guard directory per user, reused, pruned; refused, never replaced.
test('first pass: two sessions use ONE guard directory, and it outlives the child (another session may hold it)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naude-user-settings-'));
  const userFile = path.join(dir, 'mine.json');
  fs.writeFileSync(userFile, '{}');
  const a = firstPass({ argv: ['-p', 'x', '--settings', userFile], onExit: (cb) => cb(0, null) });
  const b = firstPass({ argv: ['-p', 'y', '--settings', userFile], onExit: (cb) => cb(0, null) });
  const pa = pluginHooks(a.call.args).dir; const pb = pluginHooks(b.call.args).dir;
  assert.strictEqual(pa, pb, 'the same content-addressed plugin, in the same directory');
  assert.strictEqual(path.dirname(pa), path.join(GUARD_CACHE, 'guard'));
  assert.ok(fs.existsSync(pa), 'not removed when either child exits');
  assert.deepStrictEqual(fs.readdirSync(path.join(GUARD_CACHE, 'guard')).filter((n) => n.startsWith('plugin-')), [path.basename(pa)]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('first pass: merged settings older than a week are pruned; a fresh one stays', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naude-user-settings-'));
  const userFile = path.join(dir, 'mine.json');
  fs.writeFileSync(userFile, JSON.stringify({ env: { MINE: '1' } }));
  const guard = path.join(GUARD_CACHE, 'guard');
  fs.mkdirSync(guard, { recursive: true, mode: 0o700 });
  const stale = path.join(guard, 'settings-00000000deadbeef.json');
  fs.writeFileSync(stale, '{"secret":1}', { mode: 0o600 });
  const eightDaysAgo = (Date.now() - 8 * 24 * 60 * 60 * 1000) / 1000;
  fs.utimesSync(stale, eightDaysAgo, eightDaysAgo);
  // A quaude uid probe its session failed to remove (an empty directory), two hours old: naude prunes it too.
  const probe = path.join(guard, '.uid-probe-stale1');
  fs.mkdirSync(probe, { recursive: true });
  const twoHoursAgo = (Date.now() - 2 * 60 * 60 * 1000) / 1000;
  fs.utimesSync(probe, twoHoursAgo, twoHoursAgo);
  const cap = firstPass({ argv: ['-p', 'x', '--managed-settings', 'nope', '--settings', userFile] });
  assert.strictEqual(fs.existsSync(probe), false, 'the stale uid probe directory is gone');
  const at = cap.call.args.indexOf('--settings');
  const fresh = cap.call.args[at + 1];
  assert.strictEqual(path.dirname(fresh), guard, 'the merge is written in the guard directory');
  assert.strictEqual(fs.existsSync(stale), false, 'the week-old copy of a user\'s settings is gone');
  assert.strictEqual(fs.existsSync(fresh), true, 'this session\'s copy stays');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('first pass, POSIX: a guard directory whose parent any user can write is REFUSED (fail closed), never replaced',
  { skip: process.platform === 'win32' && 'POSIX only: Windows has no POSIX owner or mode (node reports st_uid 0 and a mode synthesized from the read-only bit, and chmod cannot grant other users anything), so there is no hostile parent to plant; the Windows rule is the real-Windows-facts row below' }, () => {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'naude-hostile-cache-'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naude-user-settings-'));
  const userFile = path.join(dir, 'mine.json');
  fs.writeFileSync(userFile, '{}');
  const stderr = [];
  try {
    fs.chmodSync(cache, 0o777);   // the parent: writable by every user, so the guard directory could be swapped
    const cap = firstPass({ argv: ['-p', 'x', '--settings', userFile], env: { CLODE_CACHE: cache },
      stderr: { write: (s) => { stderr.push(s); } } });
    assert.strictEqual(cap.call, null, 'nothing was spawned');
    assert.strictEqual(cap.exited, 1);
    assert.match(stderr.join(''), /refusing to start: the update guard's private directory is unsafe: .*parent is writable by every user/);
  } finally {
    fs.rmSync(cache, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// What real Windows reports (windows-latest, CI 44572930594): st_uid 0, mode 0o40666 whatever the ACL, and no
// process.getuid. On win32 the platform, not the uid, decides: only the type is judged, so an ordinary start runs and
// reuses the directory. The earlier row passed uid 0 with POSIX rules and read the synthesized 666 as "open to other
// users": the bug class this row pins. On every host, by injecting the platform and the facts' uid.
test('first pass, win32 with real Windows facts: an ordinary start runs and reuses the guard directory', () => {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'naude-win-cache-'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naude-user-settings-'));
  const userFile = path.join(dir, 'mine.json');
  fs.writeFileSync(userFile, '{}');
  try {
    fs.chmodSync(cache, 0o777);   // on POSIX hosts: numbers a POSIX rule would refuse, judged here by the win32 rule
    const run = () => firstPass({ argv: ['-p', 'x', '--settings', userFile], env: { CLODE_CACHE: cache }, uid: 0,
      platform: 'win32', onExit: (cb) => cb(0, null) });
    const a = run(); const b = run();
    assert.ok(a.call && b.call, 'both sessions ran');
    assert.strictEqual(pluginHooks(a.call.args).dir, pluginHooks(b.call.args).dir, 'one directory, reused');
    assert.strictEqual(path.dirname(pluginHooks(a.call.args).dir), path.join(cache, 'guard'));
  } finally {
    fs.rmSync(cache, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// naude's platform is process.platform, with NOTHING injected (no opts.platform, no opts.uid): flip it and the verdict
// on the same directory flips. As 'win32' only the type is judged, so it runs over a parent every user can write; as
// 'linux' it is refused: for that parent where the host has a getuid, as an unknown uid where it has none (Windows).
test('first pass: the platform judged is process.platform itself, uninjected', () => {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'naude-platform-cache-'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naude-user-settings-'));
  const userFile = path.join(dir, 'mine.json');
  fs.writeFileSync(userFile, '{}');
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  const as = (platform) => {
    const stderr = [];
    Object.defineProperty(process, 'platform', { ...real, value: platform });
    try {
      const cap = firstPass({ argv: ['-p', 'x', '--settings', userFile], env: { CLODE_CACHE: cache },
        stderr: { write: (t) => { stderr.push(t); } } });
      return { cap, stderr: stderr.join('') };
    } finally { Object.defineProperty(process, 'platform', real); }
  };
  try {
    fs.chmodSync(cache, 0o777);
    const win = as('win32');
    assert.ok(win.cap.call, `judged as win32 (type only): the session runs\n${win.stderr}`);
    const posix = as('linux');
    assert.strictEqual(posix.cap.call, null);
    assert.strictEqual(posix.cap.exited, 1);
    assert.match(posix.stderr, typeof process.getuid === 'function' ? /parent is writable by every user/ : /uid is unknown/);
  } finally {
    fs.rmSync(cache, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// The host decides 'layers' or 'merge' (policyProbe): Windows always may hold admin policy (the registry), WSL inherits
// it, and elsewhere a managed-policy path that exists may. Each takes 'merge': the user's value merged into a file of
// quaude's AND the plugin. Named hosts, so the verdict is the rule's on every runner (windows-latest is the first row).
test('first pass: a host where admin policy may exist merges the hook into the user\'s --settings; one where it cannot, does not', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naude-user-settings-'));
  const userFile = path.join(dir, 'mine.json');
  fs.writeFileSync(userFile, JSON.stringify({ env: { MINE: '1' } }));
  const hosts = [
    ['win32', { platform: 'win32', procVersion: () => undefined, exists: () => false }, 'merge'],
    ['WSL', { platform: 'linux', procVersion: () => 'Linux version 6.6.87.2-microsoft-standard-WSL2 (gcc)', exists: () => false }, 'merge'],
    ['linux with /etc/claude-code', { platform: 'linux', procVersion: () => undefined, exists: (p) => p === '/etc/claude-code/managed-settings.d' }, 'merge'],
    ['darwin, no policy', { platform: 'darwin', procVersion: () => undefined, exists: () => false }, 'layers'],
    ['linux, no policy', NO_POLICY_HOST, 'layers'],
  ];
  try {
    for (const [name, policyHost, want] of hosts) {
      const cap = firstPass({ argv: ['-p', 'x', '--settings', userFile], policyHost, onExit: (cb) => cb(0, null) });
      const at = cap.call.args.flatMap((a, i) => (a === '--settings' ? [i] : []));
      assert.strictEqual(at.length, 1, name);
      assert.ok(cap.call.args.includes('--plugin-dir'), `${name}: the plugin rides in both modes`);
      assert.strictEqual(cap.call.args[at[0] + 1] === userFile ? 'layers' : 'merge', want, name);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('first pass: a --settings value the bundle refuses reaches it unchanged (it prints its own error)', () => {
  const missing = path.join(os.tmpdir(), `naude-no-such-settings-${process.pid}.json`);
  const cap = firstPass({ argv: ['-p', 'x', '--settings', missing], onExit: (cb) => cb(0, null) });
  assert.deepStrictEqual(cap.call.args.slice(0, 4), ['-p', 'x', '--settings', missing]);
});

test('first pass: \'merge\' (here, a user --managed-settings the bundle ignores) merges the hook into the user\'s --settings AND adds the plugin', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naude-user-settings-'));
  const userFile = path.join(dir, 'mine.json');
  fs.writeFileSync(userFile, JSON.stringify({ env: { MINE: '1' } }));
  const cap = firstPass({ argv: ['-p', 'x', '--managed-settings', 'nope', '--settings', userFile] });
  const at = cap.call.args.flatMap((a, i) => (a === '--settings' ? [i] : []));
  assert.strictEqual(at.length, 1);
  const merged = JSON.parse(fs.readFileSync(cap.call.args[at[0] + 1], 'utf8'));
  assert.deepStrictEqual(merged.env, { MINE: '1' });
  assert.deepStrictEqual(merged.hooks.PreToolUse.map((h) => h.hooks[0].command), ['"/naude" --clode-update-guard']);
  assert.deepStrictEqual(pluginHooks(cap.call.args).hooks.hooks.PreToolUse.map((h) => h.hooks[0].command), ['"/naude" --clode-update-guard'],
    'belt and braces: the plugin too');
  fs.rmSync(path.dirname(cap.call.args[at[0] + 1]), { recursive: true, force: true });
  fs.rmSync(dir, { recursive: true, force: true });
});


// --- `--clode-attest`: the SAME flag, and the SAME verdict line, quaude prints -
// naude used to have NO attest of any kind: "is this artifact intact?" was a
// question only one of the two products could answer, in a spelling that named
// that product. These tests pin naude's half — that it answers the canonical
// flag, hashes what it claims to hash, and never boots the bundle while doing
// it (an attest that spawns Claude Code is not an attest, it's a launch).
const crypto = require('node:crypto');
const { ATTEST_VERIFIED, ATTEST_FAILED } = require('../../../libexec/clode-attest.cjs');

function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }

// A fake SEA carrying the same asset set a real naude bakes, with a manifest
// whose member shas actually match — so a test that tampers with one asset is
// the ONLY reason a FAIL can appear.
function attestableSea(tamper = {}) {
  const payload = {
    'deps.tar': Buffer.from('TARBALL'),
    'deps.sig': Buffer.from('sig0'),
    'bun-shim.cjs': Buffer.from('SHIM'),
    'cli.cjs': Buffer.from('CLI'),
    'target-update-check.cjs': Buffer.from('TUC'),
  };
  const members = {};
  for (const [n, b] of Object.entries(payload)) members[n] = { len: b.length, sha256: sha256(b) };
  const manifest = Buffer.from(JSON.stringify({
    clode: '1', role: 'naude', entry: 'cli.cjs',
    bundleVersion: 'claude-abc', providerPlatform: 'darwin', clodeVersion: '0.0.0-test',
    members,
  }, null, 2) + '\n');
  const assets = { ...payload, 'manifest.json': manifest, 'manifest.sig': Buffer.from(sha256(manifest)) };
  for (const [n, v] of Object.entries(tamper)) assets[n] = Buffer.from(v);
  return {
    isSea: () => true,
    getRawAsset: (n) => {
      const b = assets[n];
      if (!b) throw new Error(`no such asset: ${n}`);
      return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
    },
  };
}

function runAttest(argv, sea) {
  const stdout = fakeStdout();
  const stderr = fakeStdout();
  let exited = 'unset';
  runNaude({
    argv, execPath: '/naude', env: {}, cacheDir: os.tmpdir(), workDir: '/work',
    sea,
    stdout, stderr,
    materializeDeps: () => { throw new Error('attest must not materialize deps'); },
    materializeAssets: () => { throw new Error('attest must not materialize assets'); },
    spawn: () => { throw new Error('attest must never spawn the bundle'); },
    procOn: () => {}, procOff: () => {}, exit: (c) => { exited = c; },
  });
  return { exited, out: stdout.chunks.join(''), err: stderr.chunks.join('') };
}

test('--clode-attest: prints the manifest, one line per member, then the SHARED verdict; exit 0', () => {
  const r = runAttest(['--clode-attest'], attestableSea());
  assert.strictEqual(r.exited, 0, r.err);
  const lines = r.out.split('\n').filter(Boolean);
  assert.strictEqual(lines[lines.length - 1], ATTEST_VERIFIED,
    'the verdict line must be byte-identical to the one quaude prints — one gate greps both');
  for (const n of ['deps.tar', 'deps.sig', 'bun-shim.cjs', 'cli.cjs', 'target-update-check.cjs', 'manifest.json']) {
    assert.ok(lines.some((l) => new RegExp(`^ok {3}${n.replace(/\./g, '\\.')} \\(\\d+ bytes\\)$`).test(l)),
      `no verification line for ${n} in:\n${r.out}`);
  }
  // The manifest itself is printed verbatim first, so the same three facts quaude
  // reports are answerable about a naude.
  const m = JSON.parse(r.out.slice(0, r.out.indexOf('\nok   ')));
  assert.strictEqual(m.providerPlatform, 'darwin');
  assert.strictEqual(m.bundleVersion, 'claude-abc');
  assert.strictEqual(m.clodeVersion, '0.0.0-test');
});

test('--clode-attest: a tampered asset FAILS loudly and exits 1', () => {
  const r = runAttest(['--clode-attest'], attestableSea({ 'cli.cjs': 'EVIL' }));
  assert.strictEqual(r.exited, 1, 'a tampered naude must not exit 0');
  assert.ok(r.out.includes('FAIL cli.cjs'), r.out);
  assert.ok(r.out.trim().endsWith(ATTEST_FAILED), r.out);
});

// The manifest is what the ok-lines are checked AGAINST, so it needs its own root of
// trust or "verified" means "verified against whatever the attacker wrote". manifest.sig
// plays exactly the role quaude's archive index plays.
test('--clode-attest: a tampered manifest FAILS (it is checked against manifest.sig)', () => {
  const r = runAttest(['--clode-attest'], attestableSea({ 'manifest.json': '{"members":{}}' }));
  assert.strictEqual(r.exited, 1);
  assert.ok(r.out.includes('FAIL manifest.json'), r.out);
});

// The retired spelling gets no special handling at all: it is an ordinary argument, so it
// flows through to Claude Code (which rejects it) rather than quietly attesting.
test('--quaude-attest is not a naude flag: it is passed through, and nothing attests', () => {
  const cap = firstPass({ argv: ['--quaude-attest'], onExit: (cb) => cb(0, null) });
  assert.ok(cap.call, 'the child must still be spawned — the flag is not ours to handle');
  assert.ok(cap.call.args.includes('--quaude-attest'));
});

test('an unknown reserved flag is refused by naude, never handed to Claude Code', () => {
  const r = runAttest(['--clode-frobnicate', '-p', 'x'], attestableSea());
  assert.strictEqual(r.exited, 64);
  assert.match(r.err, /--clode-frobnicate/);
});

test('a bare run carves nothing: ordinary args reach the child untouched', () => {
  const cap = firstPass({ argv: ['-p', 'say PONG', '--allowedTools', 'Bash'], onExit: (cb) => cb(0, null) });
  const i = cap.call.args.indexOf('--settings');
  assert.deepStrictEqual(cap.call.args.filter((a, k) => k !== i && k !== i + 1),
    ['-p', 'say PONG', '--allowedTools', 'Bash']);
});

// RG-ARGV0 (grep-native Task 10c): a naude invoked as rg (argv[0] `rg`, or ARGV0=rg in its environment, as the
// Bash tool's shell function runs it) answers with rg-entry.cjs, every argument rg's, before anything else: only
// rg's own files are materialized, nothing is spawned, no deps are unpacked, no guard is read.
for (const [label, argv0, env] of [['argv[0] rg', '/some/dir/rg', {}], ['ARGV0=rg', '/naude', { ARGV0: 'rg' }]]) {
  test(`naude invoked as rg (${label}) runs rg-entry.cjs with every argument, and nothing else`, () => {
    const seen = { names: null, required: null, main: null };
    runNaude({
      argv: ['--clode-update-guard', '-c', 'x'], argv0, execPath: '/naude', env, workDir: '/work', sea: fakeSea(),
      materializeDeps: () => { throw new Error('deps unpacked for rg'); },
      materializeAssets: (opts) => { seen.names = opts.names; seen.dest = opts.destDir; return opts.destDir; },
      requireRg: (p) => { seen.required = p; return { main: (io) => { seen.main = io; } }; },
      spawn: () => { throw new Error('spawned for rg'); },
      exit: () => {},
    });
    // path-lookup.cjs too: rg-entry's findUgrep requires it whenever a search asks for ugrep (rg-native's opts.ugrep()).
    assert.deepStrictEqual(seen.names, ['rg-entry.cjs', 'rg-native.cjs', 'rg-regex.cjs', 'rg-walk.cjs', 'rg-types.cjs', 'path-lookup.cjs', 'version-compare.cjs']);
    assert.strictEqual(seen.dest, '/work');
    assert.strictEqual(seen.required, path.join('/work', 'rg-entry.cjs'));
    assert.deepStrictEqual(seen.main.argv, ['--clode-update-guard', '-c', 'x']);
  });
}
test('naude not invoked as rg never reaches rg-entry.cjs, and materializes it beside bun-shim.cjs (which requires it)', () => {
  let names = null;
  runNaude({
    argv: [], argv0: '/naude', execPath: '/naude', env: {}, cacheDir: os.tmpdir(), workDir: '/work', sea: fakeSea(),
    materializeDeps: () => '/deps',
    materializeAssets: (opts) => { names = opts.names; return opts.destDir; },
    requireRg: () => { throw new Error('rg-entry reached'); },
    spawn: () => ({ on() {} }), procOn: () => {}, procOff: () => {}, exit: () => {}, onExit: (cb) => cb(0, null),
  });
  assert.ok(names.includes('bun-shim.cjs') && names.includes('rg-entry.cjs'), JSON.stringify(names));
});

// Review (fix round 2): in node, merely READING process.stdin makes a piped fd 0 O_NONBLOCK, so a naude invoked as
// rg that touched it before dispatching made `(echo a; sleep 1; echo b) | rg a` fail with EAGAIN (rg's <stdin>
// error since review M-2). The rg dispatch must touch none of process.stdin, process.stdout, process.stderr.
test('naude invoked as rg reads none of process.stdin, stdout, stderr before rg-entry runs', () => {
  const touched = [];
  const saved = {};
  for (const k of ['stdin', 'stdout', 'stderr']) {
    saved[k] = Object.getOwnPropertyDescriptor(process, k);
    Object.defineProperty(process, k, { configurable: true, get() { touched.push(k); return saved[k].get ? saved[k].get.call(process) : saved[k].value; } });
  }
  try {
    runNaude({
      argv: ['needle'], argv0: 'rg', execPath: '/naude', env: {}, workDir: '/work', sea: fakeSea(),
      materializeAssets: (opts) => opts.destDir,
      requireRg: () => ({ main: () => {} }),
      exit: () => {},
    });
  } finally {
    for (const k of ['stdin', 'stdout', 'stderr']) Object.defineProperty(process, k, saved[k]);
  }
  assert.deepStrictEqual(touched, []);
});
