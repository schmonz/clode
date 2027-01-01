'use strict';
// Unit tests for the `clode build` subcommand surface (libexec/clode-build.cjs
// + the clode-main dispatch). Cheap paths only — no tjs, no provider, no blobulate:
// argv validation, template/provider fail-loud ordering, help text. The real
// blobulate (compile + assemble + smoke) is exercised end-to-end in
// test/build/quaude-build.test.cjs, gated on tjs + CLODE_PROVIDER_BIN.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { stateRoot } = require('../lib/state-root-helper.cjs');

const ROOT = path.resolve(__dirname, '../..');
const ENTRY = path.join(ROOT, 'scripts', 'stage0.mjs');
const NODE = process.execPath;

// Every spawn here defaults CLODE_WATCH_DIR to a fresh, private temp dir —
// NOT the real ~/.cache/clode (this file's tests inherit process.env, so
// without this override a `clode build` that fires the watch trigger would
// write the real machine's <cache>/clode/last-watch, which is exactly the
// hermeticity violation the repo's guard (test/run.mjs) polices on a clean
// CI runner). Tests that need to inspect the watch dir pass their own
// CLODE_WATCH_DIR via extraEnv, which wins (Object.assign, later key wins).
//
// CLODE_STATE_ROOT: `clodeBuild`'s `finally` appends one trace-log line per
// build (Task 5) to a path that resolves off HOME/XDG when nothing overrides
// it. stateRoot() respects test/run.mjs's central root when this file runs
// under the whole suite, and otherwise mints a private one per call -- needed
// for a standalone `node --test test/build/clode-build.test.cjs` run (proven live:
// 21/21 pass while still writing 4 lines into the real
// ~/.local/share/clode/build-trace.jsonl without this). A test that wants its
// OWN state root passes CLODE_STATE_ROOT via extraEnv, which still wins
// (Object.assign, later key wins).
function runEntry(args, extraEnv) {
  const watchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-build-test-watch-'));
  return spawnSync(NODE, [ENTRY, ...args], {
    encoding: 'utf8',
    env: Object.assign({}, process.env,
      { DYLD_INSERT_LIBRARIES: '', CLODE_WATCH_DIR: watchDir, CLODE_STATE_ROOT: stateRoot() },
      extraEnv || {}),
  });
}

// A stand-in engine must look like an engine. clode's build refuses a template
// that cannot report its own fs/os constants, because blobulating one yields a quaude
// that dies on first require('fs') on the target — so these fixtures carry the
// same ABI marker a real engine does. Each test below is about a DIFFERENT
// failure; without this they would all just trip the engine gate first, which
// would say nothing about the thing each one is checking.
// It must also ANSWER THE ENGINE API FLOOR PROBE (the capability gate added for spec
// §7.2 asks the host engine, by running it, for the bindings scripts/build/engine-api-floor.cjs
// lists), and be executable, or every test below would meet that gate's deferral branch
// instead of the engine path a real build takes. The token is imported, never spelled
// here: a fixture with its own copy of the success token is a fixture that can drift
// away from the thing it stands in for.
const { OK_TOKEN } = require('../../scripts/build/engine-api-floor.cjs');
const FAKE_TJS = `#!/bin/sh\n# clode-constants-abi:1\n`
  + `if [ "$1" = eval ]; then echo ${OK_TOKEN}; exit 0; fi\nexit 0\n`;
const EXE = { mode: 0o755 };

test('clode build: unknown argument fails loudly before any work', () => {
  const r = runEntry(['build', '--frobnicate']);
  // A usage error, like every other rejected argv (task 6 made the exit code one
  // thing: the table's rejections and a verb module's rejections are the same kind
  // of mistake).
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /build: unknown argument '--frobnicate'/);
  assert.match(r.stderr, /usage: clode build \[quaude\|naude\] \[--target Y\|--list-targets\|--keep-going\] \[--out PATH\]/);
});

// Regression: an invalid `clode build` used to fire the watch trigger — spawning
// a detached network check and writing <cache>/clode/last-watch — BEFORE argv
// validation ever ran, so a build that was about to be REJECTED phoned home and
// mutated the user's cache anyway (the "before any work" contract the test
// above pins by name). clode-main.cjs now calls clode-build's parseBuildArgs and
// gates the watch trigger on it succeeding FIRST. This test asserts the
// watch dir stays untouched — no last-watch, and the dir itself never gets
// created — when the build is invalid.
test('clode build <bad arg>: does not fire the watch trigger (a rejected build must not phone home)', () => {
  const watchDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'clode-watch-')), 'nested');
  const r = runEntry(['build', '--frobnicate'], { CLODE_WATCH_DIR: watchDir });
  assert.strictEqual(r.status, 2, 'a rejected argv is a usage error (task 6)');
  assert.ok(!fs.existsSync(watchDir), 'watch dir must not even be created for a rejected build');
});

// The flip side: a VALID build must still fire the watch (that is the feature
// clode-watch.cjs's header describes — upstream drift is checked at the one
// place it matters). This build fails further downstream (no resolvable
// provider), but argv itself is valid, so the watch trigger must have already
// fired by the time it gets there.
// The gate that turns a silent target-side death into a build-time refusal.
//
// Published engine templates built before 2026-08-21 cannot report their own
// fs/os constants, and the shim refuses to guess them (it used to, and the
// guesses were wrong on every BSD leg). Blobulating such an engine yields a quaude
// that dies on first require('fs') — on the TARGET, long after the build host
// declared success. That is exactly how a DOA Linux binary shipped.
test('clode build: an engine predating the constants ABI is refused, with the remedy', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-build-abi-'));
  const oldTjs = path.join(home, 'tjs');
  // Byte-identical to FAKE_TJS except for the marker — so this pins the GATE,
  // not some incidental difference between the two fixtures.
  fs.writeFileSync(oldTjs, `#!/bin/sh\nif [ "$1" = eval ]; then echo ${OK_TOKEN}; exit 0; fi\nexit 0\n`, EXE);
  const out = path.join(home, 'quaude-out');
  const r = runEntry(['build', '--out', out], {
    HOME: home,
    CLODE_STATE_ROOT: home,
    CLODE_TJS: oldTjs,
  });
  assert.notStrictEqual(r.status, 0, 'a stale engine must not build');
  assert.match(r.stderr, /predates the constants ABI/);
  assert.match(r.stderr, /scripts\/build-tjs\.cjs|CLODE_TARGET_TEMPLATE/,
    'the refusal must name the remedy, not just the problem');
  assert.ok(!fs.existsSync(out), 'no binary may be produced from a refused engine');
});

test('clode build: a valid build still fires the watch trigger', () => {
  const watchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-watch-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-build-validwatch-'));
  const fakeTjs = path.join(home, 'tjs');
  fs.writeFileSync(fakeTjs, FAKE_TJS, EXE);
  const r = runEntry(['build'], {
    HOME: home,
    CLODE_STATE_ROOT: home,
    CLODE_TJS: fakeTjs,
    CLODE_CLAUDE_BIN: '',
    CLODE_VERSION_DIR: '',
    PATH: '/nonexistent',
    CLODE_WATCH_DIR: watchDir,
    CLODE_OFFLINE: '1',
  });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /build: no Claude Code binary found/);
  assert.ok(fs.existsSync(path.join(watchDir, 'last-watch')),
    'a valid build must still fire the watch trigger — do not regress the feature');
});

// The naude branch resolves + extracts the upstream cli.cjs through the SAME
// helper as the quaude branch (stageUpstreamCli), differing only in the error
// prefix it injects. This pins that prefix: a shared helper must not flatten
// `build naude:` into a bare `build:` — the user has to learn WHICH build
// failed. Paired with the `clode build:` case above; together they are the
// regression guard for the extraction.
test('clode build naude: no binary fails loudly, prefixed for the naude target', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-build-naude-nobin-'));
  const r = runEntry(['build', 'naude'], {
    HOME: home,
    CLODE_STATE_ROOT: home,
    CLODE_CLAUDE_BIN: '',
    CLODE_VERSION_DIR: '',
    PATH: '/nonexistent',
    CLODE_OFFLINE: '1',
  });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /build naude: no Claude Code binary found/);
  assert.match(r.stderr, /clode fetch/);
});

test('a missing naude provider is reported before creating the output directory', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-no-provider-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dest = path.join(home, 'dest');
  const r = runEntry(['build', 'naude', '--out', path.join(dest, 'naude')], {
    HOME: home, CLODE_STATE_ROOT: home, CLODE_CLAUDE_BIN: '', CLODE_VERSION_DIR: '',
    PATH: '/nonexistent', CLODE_OFFLINE: '1',
  });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /build naude: no Claude Code binary found/);
  assert.ok(!fs.existsSync(dest));
});

test('clode bootstrap: missing esbuilt bundle fails loudly and names the fix', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-build-self-'));
  const fakeTjs = path.join(home, 'tjs');
  fs.writeFileSync(fakeTjs, FAKE_TJS, EXE);
  const r = runEntry(['bootstrap'], {
    CLODE_TJS: fakeTjs,
    CLODE_MAIN_BUNDLE: '/nonexistent/clode-main.bundle.cjs',
  });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /bootstrap: no esbuilt clode-main bundle at '\/nonexistent\/clode-main\.bundle\.cjs'/);
  assert.match(r.stderr, /build-clode-main\.mjs|CLODE_MAIN_BUNDLE/);
});

// Regression coverage for the bootstrap↔clode-main skew (sparc cross-blobulate
// campaign hit an 8-day-stale bundle that crashed inside the blobulated builder's
// extractIfNeeded): a bundle older than libexec sources must fail loud
// instead of silently blobulating a WRONG builder, and a fresh one must not be
// blocked by the same gate.
test('clode bootstrap: stale esbuilt bundle fails loud and names the fix', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-build-stale-'));
  const fakeTjs = path.join(home, 'tjs');
  fs.writeFileSync(fakeTjs, FAKE_TJS, EXE);
  const bundle = path.join(home, 'clode-main.bundle.cjs');
  fs.writeFileSync(bundle, '// stale stand-in\n');
  // Pin the bundle's mtime to well before any real libexec source, so the
  // gate fires deterministically no matter when this test runs.
  const old = new Date(1000);
  fs.utimesSync(bundle, old, old);
  const r = runEntry(['bootstrap'], {
    CLODE_TJS: fakeTjs,
    CLODE_MAIN_BUNDLE: bundle,
  });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /is older than libexec\//);
  assert.match(r.stderr, /build-clode-main\.mjs/);
});

test('clode bootstrap: fresh esbuilt bundle passes the staleness gate', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-build-fresh-'));
  const fakeTjs = path.join(home, 'tjs');
  fs.writeFileSync(fakeTjs, FAKE_TJS, EXE);
  const bundle = path.join(home, 'clode-main.bundle.cjs');
  fs.writeFileSync(bundle, '// fresh stand-in\n');
  // Pin the bundle's mtime into the future so it postdates every real libexec
  // source. Cap at 2038-01-01: NetBSD's fs.utimes truncates to a signed 32-bit
  // time_t (a node/libuv Y2038 bug, observed on netbsd11-arm64 2026-07), so a
  // 50-year date (2076) WRAPS to 1940 and would read as OLDER than libexec,
  // spuriously firing the staleness gate. A pre-2038 date still postdates any
  // real source and is representable on every platform. The dummy CLODE_TJS is
  // not a real tjs binary, so the run still fails further down the pipeline
  // (e.g. at codesign) — expected; this test only asserts the staleness gate
  // itself did not block a fresh bundle.
  const future = new Date(Math.min(Date.now() + 1000 * 60 * 60 * 24 * 365 * 50, Date.UTC(2038, 0, 1)));
  fs.utimesSync(bundle, future, future);
  const r = runEntry(['bootstrap'], {
    CLODE_TJS: fakeTjs,
    CLODE_MAIN_BUNDLE: bundle,
  });
  assert.doesNotMatch(r.stderr, /is older than libexec\//);
  assert.doesNotMatch(r.stderr, /no esbuilt clode-main bundle/);
});

test('clode build: missing tjs template fails loudly and names the fix', () => {
  const r = runEntry(['build'], { CLODE_TJS: '/nonexistent/tjs' });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /build: no tjs template at '\/nonexistent\/tjs'/);
  assert.match(r.stderr, /build-tjs|CLODE_TJS/);
});

test('clode build: no resolvable provider fails loudly (after the template gate)', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-build-nohome-'));
  // A real file suffices for the template existence gate; resolution then fails.
  const fakeTjs = path.join(home, 'tjs');
  fs.writeFileSync(fakeTjs, FAKE_TJS, EXE);
  const r = runEntry(['build'], {
    HOME: home,
    CLODE_TJS: fakeTjs,
    CLODE_CLAUDE_BIN: '',
    CLODE_VERSION_DIR: '',
    CLODE_STATE_ROOT: home,
    PATH: '/nonexistent',
  });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /build: no Claude Code binary found/);
});

test('--help documents clode build from the table — and bootstrap only where it exists', () => {
  const r = runEntry(['--help']);
  assert.strictEqual(r.status, 0);
  // Phase 3a task 5: help is RENDERED from libexec/cli-surface.cjs's SURFACE literal,
  // so this reads the table instead of pinning its output — `clode build [--out PATH]`
  // and the CLODE_TJS line are both strings the table now owns.
  //
  // FIX ROUND 1 (coordinator, Important 1): the first version of this asserted
  // `stdout.includes('CLODE_TJS') === envNames.includes('CLODE_TJS')` while env was
  // empty, which is an iff requiring help NOT to document CLODE_TJS — it pinned the
  // ABSENCE and nothing would have gone red if phase 3b forgot the name. Same species of
  // never-fails assertion as the one this task deleted elsewhere. The table carries the
  // seven CLODE_* lines now, so the requirement is stated in the direction that bites:
  // build DECLARES CLODE_TJS and help DOCUMENTS it.
  const { SURFACE } = require('../../libexec/cli-surface.cjs');
  const build = SURFACE.verbs.build;
  assert.match(r.stdout, /clode build/);
  for (const flag of Object.keys(build.flags)) {
    assert.ok(r.stdout.includes(flag), `help must document build's ${flag}`);
  }
  for (const product of Object.keys(build.subjects)) {
    assert.ok(r.stdout.includes(product), `help must name the product ${product}`);
  }
  const envNames = Object.values(SURFACE.verbs).flatMap((v) => v.env.map((e) => e.name))
    .concat(SURFACE.env.map((e) => e.name));
  for (const name of envNames) {
    assert.ok(r.stdout.includes(name), `help must document the declared env name ${name}`);
  }
  assert.ok(build.env.some((e) => e.name === 'CLODE_TJS'),
    "build must DECLARE CLODE_TJS — it is the tjs template override 'clode build' reads");
  assert.match(r.stdout, /CLODE_TJS/, 'help must document CLODE_TJS');
  // --help is the ONLY documentation inside a released clode binary (package.json ships
  // no man page), so every name the old hand-written help block carried must still be
  // there. Named explicitly, not derived, so that DROPPING one from the table goes red
  // here instead of quietly agreeing with itself.
  for (const name of ['CLODE_VERBOSE', 'CLODE_NO_WATCH', 'CLODE_CLAUDE_BIN', 'CLODE_NODE',
    'CLODE_CACHE', 'CLODE_TJS', 'CLODE_CHANGELOG_URL']) {
    assert.ok(r.stdout.includes(name), `help must still document ${name}`);
    assert.ok(envNames.some((n) => n.startsWith(name)), `the table must declare ${name}`);
  }
  // TASK 6. `--self` left the surface entirely: the thing it did is `clode bootstrap`,
  // a verb on the CHECKOUT table — which is the table this entry point (scripts/
  // stage0.mjs) composes, so its help documents it, CLODE_MAIN_BUNDLE and all. The
  // SHIPPED table has no such verb, so the same renderer over that table says nothing
  // about it. One renderer, two tables, no conditional: that is the whole mechanism by
  // which a shipped clode cannot bootstrap.
  assert.doesNotMatch(r.stdout, /--self/, 'the flag is gone, not renamed');
  // FINAL FIX WAVE: this used to assert `clode bootstrap`, and that spelling does not
  // exist — bin/ is empty and a shipped binary refuses the verb, which is the whole point
  // of the checkout-only table. renderHelp hardcoded a `clode ` prefix for every verb, so
  // help was advertising an invocation nobody can type while dispatch's own refusal and
  // man/clode.1 both said `node scripts/stage0.mjs bootstrap`. The table now carries an
  // optional `invocation` per verb (default 'clode'); this assertion is what pins it.
  assert.match(r.stdout, /node scripts\/stage0\.mjs bootstrap/,
    'the checkout entry point documents its own verb, spelled the way it is actually run');
  assert.doesNotMatch(r.stdout, /^\s*clode bootstrap\b/m,
    'and never as `clode bootstrap`, which no entry point accepts');
  assert.ok(r.stdout.includes('CLODE_MAIN_BUNDLE'));
  const { renderHelp, surfaceFor } = require('../../libexec/cli-surface.cjs');
  const shippedHelp = renderHelp('1.2.3', surfaceFor('shipped'));
  assert.doesNotMatch(shippedHelp, /bootstrap/, 'a shipped clode does not carry the verb');
  assert.doesNotMatch(shippedHelp, /CLODE_MAIN_BUNDLE/, 'nor the env name only it reads');
});

// codesignAdHoc: ad-hoc sign a Mach-O template; on old macOS (Mavericks) whose
// codesign_allocate cannot sign a fat binary's arm64 slice ("unknown load
// command 5"), thin to the host arch and retry. Modern hosts sign the fat binary
// unchanged (universal output preserved). Injected runTool drives each path.
function scriptSpawn(handler) {
  const calls = [];
  const fn = (cmd, args, _o) => { calls.push([cmd, ...(args || [])].join(' ')); return handler(cmd, args || [], calls); };
  fn.calls = calls;
  return fn;
}

test('codesignAdHoc: non-darwin is a no-op (no spawn at all)', async () => {
  const { codesignAdHoc } = require('../../libexec/clode-build.cjs');
  const sp = scriptSpawn(() => { throw new Error('should not spawn'); });
  assert.deepStrictEqual(await codesignAdHoc('/t', { platform: 'linux', runTool: sp }), { ok: true });
  assert.strictEqual(sp.calls.length, 0);
});

test('codesignAdHoc: one-shot when codesign succeeds (no lipo, universal preserved)', async () => {
  const { codesignAdHoc } = require('../../libexec/clode-build.cjs');
  const sp = scriptSpawn((cmd) => (cmd === 'codesign' ? { status: 0 } : { status: 1 }));
  assert.deepStrictEqual(await codesignAdHoc('/t', { platform: 'darwin', arch: 'arm64', runTool: sp }), { ok: true });
  assert.deepStrictEqual(sp.calls, ['codesign -s - --force /t']);
});

test('codesignAdHoc: fat-template sign failure thins IN PLACE to host arch and retries (Mavericks)', async () => {
  const { codesignAdHoc } = require('../../libexec/clode-build.cjs');
  let signs = 0;
  const sp = scriptSpawn((cmd) => {
    if (cmd === 'codesign') { signs += 1; return signs === 1 ? { status: 1, stderr: 'malformed object (unknown load command 5)' } : { status: 0 }; }
    if (cmd === 'lipo') return { status: 0 }; // fat with the host slice -> thin succeeds
    return { status: 1 };
  });
  const logged = [];
  const r = await codesignAdHoc('/tmp/template-tjs', { platform: 'darwin', arch: 'x64', runTool: sp, log: (m) => logged.push(m) });
  assert.deepStrictEqual(r, { ok: true });
  assert.strictEqual(signs, 2);
  // in-place thin: -output == input, no `-archs` probe (old lipo lacks it)
  assert.ok(sp.calls.includes('lipo /tmp/template-tjs -thin x86_64 -output /tmp/template-tjs'), sp.calls.join('\n'));
  assert.ok(!sp.calls.some((c) => /-archs/.test(c)), 'must not use the -archs flag (absent on old lipo)');
  assert.ok(logged.some((m) => /thinned fat template to x86_64/.test(m)), logged.join('\n'));
});

test('codesignAdHoc: sign fails and thin fails (single-arch / no host slice) — stays failed, no false success', async () => {
  const { codesignAdHoc } = require('../../libexec/clode-build.cjs');
  let signs = 0;
  const sp = scriptSpawn((cmd) => {
    if (cmd === 'codesign') { signs += 1; return { status: 1, stderr: 'boom' }; }
    if (cmd === 'lipo') return { status: 1, stderr: 'must be a fat file' }; // already thin / missing slice
    return { status: 1 };
  });
  const r = await codesignAdHoc('/t', { platform: 'darwin', arch: 'x64', runTool: sp });
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /boom/);
  assert.strictEqual(signs, 1); // no second sign after the failed thin
  assert.ok(sp.calls.some((c) => /-thin x86_64/.test(c)), 'attempts the thin directly');
});

test('codesignAdHoc: no codesign on the box (pre-10.5 Darwin/Tiger) is a no-op success', async () => {
  const { codesignAdHoc } = require('../../libexec/clode-build.cjs');
  // runTool of a missing binary: ENOENT error, null status, no stderr.
  const sp = scriptSpawn(() => ({ error: { code: 'ENOENT' }, status: null }));
  const logged = [];
  const r = await codesignAdHoc('/t', { platform: 'darwin', arch: 'ppc', runTool: sp, log: (m) => logged.push(m) });
  assert.deepStrictEqual(r, { ok: true }, 'codesign-absent must not fail the build');
  assert.deepStrictEqual(sp.calls, ['codesign -s - --force /t'], 'one attempt, no lipo (thin path never reached)');
  assert.ok(logged.some((m) => /no codesign/.test(m)), logged.join('\n'));
});

// thinToHostSlice: quaude is built to run where it is built, so its (possibly
// universal) template is thinned to the host slice — a lean single-arch quaude,
// not a 4-arch one. The BUILDER (bootstrap) is exempt (must stay fat to run on any
// Mac). Injected runTool drives each path.
test('thinToHostSlice: fat template thins in place to the host slice (x64 -> x86_64)', async () => {
  const { thinToHostSlice } = require('../../libexec/clode-build.cjs');
  const sp = scriptSpawn(() => ({ status: 0 })); // fat + has the slice -> thin succeeds
  const r = await thinToHostSlice('/tmp/tjs', { arch: 'x64', runTool: sp });
  assert.deepStrictEqual(r, { thinned: true, slice: 'x86_64' });
  assert.deepStrictEqual(sp.calls, ['lipo /tmp/tjs -thin x86_64 -output /tmp/tjs']);
  assert.ok(!sp.calls.some((c) => /-archs/.test(c)), 'old lipo has no -archs flag');
});

test('thinToHostSlice: arm64 maps straight through (no x86_64 rename)', async () => {
  const { thinToHostSlice } = require('../../libexec/clode-build.cjs');
  const sp = scriptSpawn(() => ({ status: 0 }));
  const r = await thinToHostSlice('/tmp/tjs', { arch: 'arm64', runTool: sp });
  assert.deepStrictEqual(r, { thinned: true, slice: 'arm64' });
  assert.deepStrictEqual(sp.calls, ['lipo /tmp/tjs -thin arm64 -output /tmp/tjs']);
});

test('thinToHostSlice: already-thin template is a harmless no-op (thinned:false)', async () => {
  const { thinToHostSlice } = require('../../libexec/clode-build.cjs');
  const sp = scriptSpawn(() => ({ status: 1, stderr: 'must be a fat file' }));
  const r = await thinToHostSlice('/tmp/tjs', { arch: 'arm64', runTool: sp });
  assert.strictEqual(r.thinned, false);
  assert.strictEqual(r.slice, 'arm64');
});

test('codesignAdHoc waits for a delayed signer while the event loop advances', async () => {
  const { codesignAdHoc } = require('../../libexec/clode-build.cjs');
  const calls = [];
  const result = await codesignAdHoc('/t', {
    platform: 'darwin',
    runTool: async (cmd) => {
      calls.push(cmd);
      await new Promise((resolve) => setImmediate(resolve));
      calls.push('finished');
      return { status: 0 };
    },
  });
  assert.deepStrictEqual(calls, ['codesign', 'finished']);
  assert.deepStrictEqual(result, { ok: true });
});

// The build's failure messages are read by someone who was not watching. "exit 0"
// for a process we SIGKILLed is a lie; "exit null" is a riddle. Both happened for
// real: haiku-x64's attest hung on a 64KB pipe write, clode's own 20-minute guard
// killed it, the node-shim reported the kill as exit 0, and `clode build` announced
// "ATTEST FAILED (exit 0)" — which cost a day chasing a process that had supposedly
// exited cleanly while printing nothing (2026-07-17). This pins the three verdicts
// so no failure path can go back to printing a bare number.
test('describeExit: says timed out / killed / exited, never a bare misleading number', () => {
  const { describeExit } = require('../../libexec/clode-build.cjs');
  // The one that mattered: OUR timeout fired, so say so, with the budget it blew.
  assert.match(describeExit({ timedOut: true, timeoutMs: 1200000, status: null, signal: 'SIGKILL' }),
    /TIMED OUT after 1200s and was SIGKILLed/);
  // Killed by someone else (OOM killer, a user, a supervisor): name the signal.
  assert.strictEqual(describeExit({ timedOut: false, status: null, signal: 'SIGSEGV' }), 'killed by SIGSEGV');
  // Ordinary refusal: the code is the whole story.
  assert.strictEqual(describeExit({ timedOut: false, status: 7, signal: null }), 'exit 7');
  assert.strictEqual(describeExit({ timedOut: false, status: 0, signal: null }), 'exit 0');
  // A timeout wins over the signal it sent — the signal is our own doing and
  // "killed by SIGKILL" would hide WHY.
  assert.match(describeExit({ timedOut: true, timeoutMs: 5000, status: null, signal: 'SIGKILL' }), /TIMED OUT after 5s/);
  // the host's load rides a timeout wherever the platform reports one (Windows answers zeros, and says nothing)
  if (require('node:os').loadavg().some((x) => x > 0)) {
    assert.match(describeExit({ timedOut: true, timeoutMs: 5000 }), /TIMED OUT after 5s and was SIGKILLed \(host load [\d.]+ [\d.]+ [\d.]+ on \d+ CPUs\)$/);
  }
});

test('timeoutScale: default 1, integer >= 1 honored, junk rejected', () => {
  // TCG-emulated guests run 10-20x slower than metal; CI's VM legs scale
  // every build-pipeline hang guard via CLODE_TIMEOUT_SCALE (dispatch #14:
  // the 5-min blobulate-worker guard killed a healthy freebsd-arm64 compile).
  const { timeoutScale } = require('../../libexec/clode-build.cjs');
  assert.strictEqual(timeoutScale({}), 1);
  assert.strictEqual(timeoutScale(undefined), 1);
  assert.strictEqual(timeoutScale({ CLODE_TIMEOUT_SCALE: '10' }), 10);
  assert.strictEqual(timeoutScale({ CLODE_TIMEOUT_SCALE: '0' }), 1);
  assert.strictEqual(timeoutScale({ CLODE_TIMEOUT_SCALE: '-3' }), 1);
  assert.strictEqual(timeoutScale({ CLODE_TIMEOUT_SCALE: 'lots' }), 1);
});

// ---- the ENGINE CAPABILITY gate (spec 2026-09-14 phase 4, §7.2) -------------
//
// The constants-ABI gate above asks one question of the engine ("can you report
// your own fs/os constants?"). It is not the only question the build depends on.
// Default template resolution can land on an engine built before a binding the
// build now requires -- `tjs.engine.moduleMeta`, added 2026-08-29 -- and that
// failure surfaced ~900 seconds later, inside extraction, as
// `graph-meta: this engine does not report moduleMeta`. It names the symptom.
// TWO SEPARATE AGENTS chased it as an upstream bug.
//
// So the same door asks the rest of the questions too, from the ONE list
// (scripts/build/engine-api-floor.cjs) every other consumer already generates its
// check from.
// An engine that RUNS, carries the constants ABI, and is missing moduleMeta --
// i.e. exactly the shape that produced the 927-second failure.
const FAKE_TJS_NO_MODULE_META = '#!/bin/sh\n# clode-constants-abi:1\n'
  + 'if [ "$1" = eval ]; then echo "MISSING-ENGINE-API: tjs.engine.moduleMeta (function)"; exit 1; fi\nexit 0\n';

test('clode build: an engine missing a required binding is refused, naming the binding', (t) => {
  if (process.platform === 'win32') {
    // The fixture is a /bin/sh stand-in; Windows cannot launch it, so the probe
    // DEFERS there by design (see the gate's own comment). Skipped loudly rather
    // than passing vacuously.
    t.skip('POSIX-only fixture: a #!/bin/sh stand-in engine cannot be launched on Windows');
    return;
  }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-build-floor-'));
  const badTjs = path.join(home, 'tjs');
  fs.writeFileSync(badTjs, FAKE_TJS_NO_MODULE_META, { mode: 0o755 });
  const out = path.join(home, 'quaude-out');
  const r = runEntry(['build', '--out', out], {
    HOME: home,
    CLODE_STATE_ROOT: home,
    CLODE_TJS: badTjs,
  });
  assert.notStrictEqual(r.status, 0, 'an incapable engine must not build');
  assert.match(r.stderr, /moduleMeta/,
    'the refusal must name the MISSING CAPABILITY, not just say "engine"');
  assert.ok(r.stderr.includes(badTjs),
    'and it must name WHICH engine was resolved, so the reader knows what to replace');
  assert.match(r.stderr, /scripts\/build-tjs\.cjs|CLODE_TJS/,
    'and what to do about it');
  assert.ok(!fs.existsSync(out), 'no binary may be produced from a refused engine');
});

test('clode build: a capable engine passes the floor gate', (t) => {
  if (process.platform === 'win32') {
    t.skip('POSIX-only fixture: a #!/bin/sh stand-in engine cannot be launched on Windows');
    return;
  }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-build-floor-ok-'));
  const okTjs = path.join(home, 'tjs');
  fs.writeFileSync(okTjs,
    `#!/bin/sh\n# clode-constants-abi:1\nif [ "$1" = eval ]; then echo ${OK_TOKEN}; exit 0; fi\nexit 0\n`,
    { mode: 0o755 });
  const r = runEntry(['build'], {
    HOME: home,
    CLODE_STATE_ROOT: home,
    CLODE_TJS: okTjs,
    CLODE_CLAUDE_BIN: '',
    CLODE_VERSION_DIR: '',
    PATH: '/nonexistent',
    CLODE_OFFLINE: '1',
  });
  // It gets PAST the engine gate and dies on the next input instead. A gate that
  // cannot be passed is as useless as one that cannot fail.
  assert.match(r.stderr, /build: no Claude Code binary found/);
  assert.doesNotMatch(r.stderr, /engine API floor|MISSING-ENGINE-API/);
});

// THE CARVE GATE, AND THE NINE PLATFORMS IT MADE UNBUILDABLE.
//
// `clode build` refuses a provider carved for another OS, because Bun folds
// process.platform into the bundle at carve time (the 2026-08-27 quaude shipped unable to
// read the login Keychain for exactly this reason). Correct — where a matching carve can
// be had. Upstream carves three OSes; clode targets twenty, and on the other seventeen
// there is nothing to fetch. clode's OWN fetch policy says so out loud (clode-update's
// providerFor: "OSes upstream does not build (netbsd/freebsd/...) fall back to linux-x64").
//
// THE REGRESSION THIS PINS (CI run 35554516795, nine exec=guest legs red at once —
// freebsd/openbsd/dragonflybsd/netbsd-amd64/netbsd-sparc64/haiku/solaris/omnios/
// openindiana — where run 35546045465 on the preceding commit was 49/49 green): the gate
// used to compute its wanted OS through a private three-entry map (CARVE_TO_CANON =
// darwin/linux/win32), so on any other host it got `undefined` and the whole check
// silently did not run. Replacing that map with the shared canonOsFromNode (456fe10) was
// right, and it woke the check up on seventeen OSes where its refusal is unsatisfiable:
// the remedy it printed, "Fetch a freebsd provider (clode fetch claude)", names something
// that does not exist.
//
// So the question is not which OS but whether a matching carve is OBTAINABLE, asked of
// providerFor itself (upstreamCarvesOs) so the fetcher and the builder cannot disagree
// about the same provider.
const { carveVerdict } = require('../../libexec/clode-build.cjs');
const CARVE = (over) => Object.assign(
  { naude: false, self: false, providerPlatform: 'linux', target: null, hostPlatform: 'darwin', env: {} },
  over);

test('carve gate: a foreign carve is REFUSED where a matching one can be fetched', () => {
  for (const [hostPlatform, wantOs] of [['darwin', 'macos'], ['win32', 'windows']]) {
    const v = carveVerdict(CARVE({ hostPlatform }));
    assert.ok(v && v.refuse, `${hostPlatform} host + linux carve must refuse`);
    assert.match(v.refuse, /carved for linux/);
    assert.match(v.refuse, new RegExp(`targets ${wantOs} \\(this host\\)`));
  }
  // ... and through --target, which is how a cross-build reaches the same mistake.
  const t = carveVerdict(CARVE({ hostPlatform: 'linux', target: 'macos-arm64' }));
  assert.ok(t && t.refuse, 'cross-building macos from a linux carve must refuse');
  assert.match(t.refuse, /--target macos-arm64/);
});

test('carve gate: an OS upstream does not carve for is NOT refused — there is nothing to fetch', () => {
  // Every OS the nine red legs run on, spelled as its host reports it (node's vocabulary:
  // the three illumos legs all say sunos, dragonflybsd says dragonfly).
  for (const hostPlatform of ['freebsd', 'openbsd', 'netbsd', 'dragonfly', 'haiku', 'sunos']) {
    const v = carveVerdict(CARVE({ hostPlatform }));
    assert.ok(!(v && v.refuse),
      `${hostPlatform}: refused a linux carve, but upstream publishes no ${hostPlatform} carve to fetch instead`
      + ` -- ${v && v.refuse}`);
  }
  // Same answer through --target: a cross-build for such an OS is no different.
  const t = carveVerdict(CARVE({ hostPlatform: 'linux', target: 'freebsd-amd64' }));
  assert.ok(!(t && t.refuse), `cross-building freebsd from a linux carve must not refuse -- ${t && t.refuse}`);
});

test('carve gate: the unavoidable case is NOTED, never silent', () => {
  const v = carveVerdict(CARVE({ hostPlatform: 'freebsd' }));
  assert.ok(v && v.note, 'an unavoidable foreign carve must still say so');
  assert.match(v.note, /upstream carves no freebsd provider/);
  assert.match(v.note, /linux carve/);
  // The note must NOT be reachable where a fetch would fix it: that would be the refusal
  // downgraded to a shrug.
  assert.ok(!carveVerdict(CARVE({ hostPlatform: 'darwin' })).note);
});

test('carve gate: the exemptions it already had still hold, and nothing else is exempt', () => {
  assert.equal(carveVerdict(CARVE({ naude: true })), null, 'naude builds no quaude from the carve');
  assert.equal(carveVerdict(CARVE({ self: true })), null, 'bootstrap builds no quaude from the carve');
  assert.equal(carveVerdict(CARVE({ providerPlatform: 'unknown' })), null);
  assert.equal(carveVerdict(CARVE({ providerPlatform: null })), null);
  assert.equal(carveVerdict(CARVE({ env: { CLODE_ALLOW_FOREIGN_CARVE: '1' } })), null);
  // The override is NOT what saves the unavoidable case -- if CI dropped the variable the
  // nine legs must still pass, and for the right reason.
  assert.ok(!carveVerdict(CARVE({ hostPlatform: 'freebsd', env: {} })).refuse);
  // A matching carve is a match on every host, exempt from nothing.
  assert.equal(carveVerdict(CARVE({ hostPlatform: 'linux', providerPlatform: 'linux' })), null);
  assert.equal(carveVerdict(CARVE({ hostPlatform: 'darwin', providerPlatform: 'darwin' })), null);
});
