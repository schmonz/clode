'use strict';
// `clode build naude` WIRING (Task 4). The naude SEA build itself
// (esbuild/postject/postject inject) only runs on a Node >= 24 host, so this
// suite does NOT build a real naude. It proves the WIRING: that the naude product
//   1. resolves + extracts the user's Claude Code cli.cjs via the SAME
//      resolve/extract machinery the quaude build uses (landing cli.cjs at
//      <cache>/<key>/cli.cjs), then
//   2. invokes scripts/build-naude.mjs with that cli.cjs passed via --cli, and
//   3. does NOT run the quaude blobulate (the blobulate worker / quaude-blobulate.js path).
//
// Both are exercised via clodeBuild's injectable subprocess seam (opts.run):
// clode-build's module-level async `run` is the ONE spawn seam every build step
// goes through (the blobulate worker AND build-naude), so overriding it lets us
// capture every command clodeBuild tries to launch without spawning anything.
// The resolve/extract path is REAL: we point CLODE_CLAUDE_BIN at a fake provider
// and pre-seed the extract cache (cli.cjs + bun-shim.cjs + matching
// .extractor-sig) so extractIfNeeded takes its cache-HIT branch — no real
// extraction, but the genuine resolve -> cacheKey -> stageDir -> extract flow.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO = path.resolve(__dirname, '../../..');
const LIBEXEC = path.join(REPO, 'libexec');
const { clodeBuild } = require('../../../libexec/clode-build.cjs');
const { cacheKey } = require('../../../libexec/clode-resolve.cjs');
const { cacheSignature, extractorSigOf } = require('../../../libexec/clode-extract.cjs');
const { providerPlatformOf } = require('../../../libexec/extract-claude-js.cjs');
const { stateRoot } = require('../../lib/state-root-helper.cjs');

// Stand up a fake provider bin + a pre-seeded extract cache so the real
// resolve/extract path is a cache HIT (no extraction). Returns { env, cliPath }.
function seedProvider(dir) {
  const provider = path.join(dir, 'claude'); // a plain file: not an exec wrapper, passes followWrapper through
  fs.writeFileSync(provider, 'BOGUS PROVIDER BYTES (not really a bundle)\n');
  const cache = path.join(dir, 'cache');
  const key = cacheKey(provider);            // basename-<sig> (no /versions/ marker)
  const stageDir = path.join(cache, key);
  fs.mkdirSync(stageDir, { recursive: true });
  const cliPath = path.join(stageDir, 'cli.cjs');
  fs.writeFileSync(cliPath, '// extracted cli.cjs stub\n');
  // extractIfNeeded's cache-hit quartet: cli.cjs + bun-shim.cjs + its unicode-text.cjs
  // companion + a matching sig (Task 5 — clode-extract.cjs now requires
  // unicode-text.cjs to be present too, or it re-extracts; see
  // test/shim/shim-companions.test.cjs). The sig is sigOf() (size+mtime), NOT a sha256 —
  // mirror extractIfNeeded.
  fs.copyFileSync(path.join(LIBEXEC, 'bun-shim.cjs'), path.join(stageDir, 'bun-shim.cjs'));
  fs.copyFileSync(path.join(LIBEXEC, 'unicode-text.cjs'), path.join(stageDir, 'unicode-text.cjs'));
  // ...and its rg-native.cjs companion (grep-native Task 4), for the same reason.
  fs.copyFileSync(path.join(LIBEXEC, 'rg-native.cjs'), path.join(stageDir, 'rg-native.cjs'));
  fs.copyFileSync(path.join(LIBEXEC, 'rg-regex.cjs'), path.join(stageDir, 'rg-regex.cjs'));
  for (const c of ['rg-walk.cjs', 'rg-types.cjs', 'rg-entry.cjs', 'path-lookup.cjs', 'version-compare.cjs']) fs.copyFileSync(path.join(LIBEXEC, c), path.join(stageDir, c));
  fs.writeFileSync(path.join(stageDir, '.extractor-sig'),
    // The stored sig is the extractor's signature COMPOSED WITH the provider's platform:
    // a version alone never determined the carve (see test/build/extract-cache-key.test.cjs).
    // Seeding the bare sigOf() here made this a cache MISS, and the fixture then tried to
    // really extract its bogus provider bytes.
    // extractorSigOf, not a hand-rolled sigOf of one file: the staged artifact is shaped
    // by the merger too (libexec/scc-merge.cjs), and a copy of that composition here goes
    // stale the moment the real one changes — which it did.
    cacheSignature({
      extractorSig: extractorSigOf(LIBEXEC),
      providerPlatform: providerPlatformOf(provider),
    }));
  const env = {
    ...process.env,
    CLODE_CLAUDE_BIN: provider,
    CLODE_CACHE: cache,
    // stateRoot(dir): respects test/run.mjs's central CLODE_STATE_ROOT when
    // present, else falls back to this fixture's own private `dir` -- needed
    // standalone (run.mjs never executes) and matters for the one test at
    // 'clode build quaude: never invokes build-naude.mjs', the only one
    // below that drives the QUAUDE/self path and so reaches clodeBuild's
    // finally / its build-trace.jsonl append (Task 5); harmless for the rest.
    CLODE_STATE_ROOT: stateRoot(dir),
    DYLD_INSERT_LIBRARIES: '',
  };
  return { env, cliPath, stageDir };
}

// A stand-in for the SMOKE spawn (`<bin> -p 'say PONG'`, clode-build's
// smokeTarget): `clode build naude` now runs the same NODE_PATH-stripped
// PONG-against-the-mock proof the quaude path always ran (duplication audit
// §2), so a stub that merely returns status 0 no longer satisfies the build —
// and rightly so: that was exactly the hole (`--version` with ambient env
// proved almost nothing). This stub behaves like a WORKING target instead: it
// POSTs the mock's /messages (so the assert-the-POST-landed check sees real
// traffic) and prints PONG. Nothing about the smoke is weakened — the honest
// end-to-end version runs against a REAL naude in test/runtimes/node/naude-smoke.test.cjs.
function fakeSmokeTarget(opts) {
  const base = (opts.env || {}).ANTHROPIC_BASE_URL;
  if (!base) return Promise.resolve({ status: 1, stdout: '', stderr: 'no ANTHROPIC_BASE_URL' });
  return new Promise((resolve) => {
    const req = require('node:http').request(`${base}/v1/messages`, { method: 'POST' }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: 0, stdout: 'PONG\n', stderr: '' }));
    });
    req.on('error', (e) => resolve({ status: 1, stdout: '', stderr: String(e) }));
    req.end('{}');
  });
}

// A stand-in for the ATTEST spawn (`<bin> --clode-attest`, clode-build's attestTarget).
// `clode build naude` now runs the same attest gate the quaude path runs, so a stub that
// merely returns status 0 no longer satisfies the build — and rightly so: a naude used to
// ship with no self-verification of any kind. This stub behaves like a WORKING target
// (exit 0 + the real verdict line); the gate's ability to REJECT is proved separately, by
// the mutation tests in test/build/clode-attest.test.cjs, by the tampered-binary test in
// test/build/quaude-build.test.cjs, and by the wiring test just below.
const { ATTEST_VERIFIED } = require('../../../libexec/clode-attest.cjs');
const fakeAttestTarget = () => Promise.resolve({ ok: true, status: 0, stdout: `${ATTEST_VERIFIED}\n`, stderr: '' });

// The pinned Node the naude branch now ALWAYS ensures (clode carries no Node;
// naude embeds a sha-verified pinned Node fetched into a versioned store). The
// wiring tests inject this via opts.ensureNode so they never touch the network:
// the naude build spawns UNDER this path and passes it down as both
// --blobgen-node and --embed-node (native: one node, both roles — Task 4).
const FAKE_NODE = path.join('/pinned', 'node', 'bin', 'node');

// Drive clodeBuild with the spawn seam captured. `runResult` is what the
// injected run() resolves to for every NON-smoke spawn (default success + no
// output); smoke spawns (`-p`) are answered by fakeSmokeTarget above.
// `ensureNode` is the injected pinned-node seam (default: resolves FAKE_NODE);
// pass a thrower to exercise the "pinned node unavailable" refusal.
// The PRODUCT is not in the argv any more (phase 3a task 6): `clode build naude` is a
// positional the CLI resolves against the surface table and hands to clodeBuild as
// opts.product. This file is the naude wiring's test, so 'naude' is the default here;
// the one test that drives the quaude path overrides it through extraOpts.
async function runBuild(args, env, runResult = { status: 0, stdout: '', stderr: '' },
  ensureNode = async () => FAKE_NODE, extraOpts = {}) {
  const calls = [];
  const run = (cmd, cmdArgs, opts) => {
    calls.push({ cmd, args: cmdArgs, opts });
    if (Array.isArray(cmdArgs) && cmdArgs[0] === '-p') return fakeSmokeTarget(opts);
    if (cmdArgs[0]?.endsWith('build-naude.mjs') && cmdArgs.includes('--out')) {
      const file = cmdArgs[cmdArgs.indexOf('--out') + 1];
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, 'assembled', { mode: 0o755 });
    }
    return Promise.resolve(runResult);
  };
  const stderrBuf = []; const stdoutBuf = [];
  const status = await clodeBuild(args, {
    here: REPO,
    version: 'clode-test',
    libexec: LIBEXEC,
    product: 'naude',
    stagePostject() {}, // fake assembler, no prebuilt bundle required
    env,
    run,
    ensureNode,
    attestTarget: fakeAttestTarget,
    stderr: { write: (s) => stderrBuf.push(s) },
    stdout: { write: (s) => stdoutBuf.push(s) },
    ...extraOpts,
  });
  return { status, calls, stderr: stderrBuf.join(''), stdout: stdoutBuf.join('') };
}

test('clode build naude: extracts cli.cjs and invokes build-naude.mjs with it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-naude-wire-'));
  try {
    const { env, cliPath } = seedProvider(dir);
    const r = await runBuild(['--out', path.join(dir, 'naude')], env);

    // Exactly the build-naude invocation ran through the spawn seam.
    const naude = r.calls.find((c) => Array.isArray(c.args)
      && c.args.some((a) => typeof a === 'string' && a.endsWith(path.join('scripts', 'build-naude.mjs'))));
    assert.ok(naude, `build-naude.mjs was not invoked; calls:\n${JSON.stringify(r.calls, null, 2)}`);

    // It runs UNDER the blob-gen node (not process.execPath — clode carries no
    // Node; naude embeds the fetched pinned Node), passes that same node in
    // BOTH split roles (Task 4: a native build is blobgen===embed, but the
    // call site always uses the split flags, never the --node alias), and
    // passes the extracted cli.cjs via --cli.
    assert.strictEqual(naude.cmd, FAKE_NODE, 'build-naude must run under the pinned (blob-gen) node');
    for (const flag of ['--blobgen-node', '--embed-node']) {
      const idx = naude.args.indexOf(flag);
      assert.ok(idx >= 0 && naude.args[idx + 1] === FAKE_NODE,
        `${flag} must be the pinned node; args: ${JSON.stringify(naude.args)}`);
    }
    assert.ok(!naude.args.includes('--node'), `native build must not use the --node alias; args: ${JSON.stringify(naude.args)}`);
    const cliIdx = naude.args.indexOf('--cli');
    assert.ok(cliIdx >= 0, `--cli not passed to build-naude; args: ${JSON.stringify(naude.args)}`);
    assert.strictEqual(naude.args[cliIdx + 1], cliPath,
      'the --cli value must be the cli.cjs the SAME extract path produced');
    assert.ok(fs.existsSync(cliPath), 'extracted cli.cjs should exist on disk');

    // The assembler inputs are passed explicitly (Task 5/6): the prebuilt
    // bundle, a resolved node_modules, and the postject dir. (--builder is
    // RETIRED — auto-update is notify-only, so no builder path is threaded.)
    for (const flag of ['--bundle', '--nmdir', '--postject']) {
      assert.ok(naude.args.includes(flag), `${flag} not passed to build-naude; args: ${JSON.stringify(naude.args)}`);
    }
    assert.strictEqual(naude.args[naude.args.indexOf('--postject') + 1],
      path.join(REPO, 'build', 'bundle', 'postject'));
    assert.ok(!naude.args.includes('--builder'), `--builder must not be passed (retired); args: ${JSON.stringify(naude.args)}`);

    assert.strictEqual(r.status, 0, `stderr:\n${r.stderr}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('clode build naude --target: cross-build resolves TWO nodes, split flags + target-os, attests (no smoke)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-naude-xbuild-'));
  try {
    const { env } = seedProvider(dir);
    // A distinct node per (platform,arch) so we can prove BOTH roles were fetched:
    // the host-arch node runs blob-gen, the TARGET-arch node is embedded (Task 4).
    const seen = [];
    const ensureNode = async ({ platform, arch }) => {
      seen.push(`${platform}-${arch}`);
      return path.join('/pinned', `${platform}-${arch}`, 'node');
    };
    const r = await runBuild(
      ['--target', 'linux-arm64', '--out', path.join(dir, 'naude-cross')],
      env, { status: 0, stdout: '', stderr: '' }, ensureNode);

    assert.strictEqual(r.status, 0, `stderr:\n${r.stderr}`);
    // blob-gen = THIS host's arch; embed = the requested target (linux-arm64).
    assert.ok(seen.includes('linux-arm64'), `target node not fetched; saw ${JSON.stringify(seen)}`);
    assert.ok(seen.some((k) => k.endsWith(process.arch)), `host blob-gen node not fetched; saw ${JSON.stringify(seen)}`);

    const naude = r.calls.find((c) => Array.isArray(c.args)
      && c.args.some((a) => typeof a === 'string' && a.endsWith(path.join('scripts', 'build-naude.mjs'))));
    assert.ok(naude, `build-naude.mjs was not invoked; calls:\n${JSON.stringify(r.calls, null, 2)}`);

    // The split flags carry the two DISTINCT nodes; --target-os drives signing for
    // the TARGET (linux -> sign nothing); the --node alias is never used for a cross build.
    const bg = naude.args[naude.args.indexOf('--blobgen-node') + 1];
    const em = naude.args[naude.args.indexOf('--embed-node') + 1];
    assert.ok(bg.endsWith(path.join(`${process.platform}-${process.arch}`, 'node')),
      `blobgen node should be the host-arch node; got ${bg}`);
    assert.strictEqual(em, path.join('/pinned', 'linux-arm64', 'node'), 'embed node should be the target node');
    assert.strictEqual(naude.args[naude.args.indexOf('--target-os') + 1], 'linux', 'target os threaded for signing');
    assert.ok(!naude.args.includes('--node'), 'cross build must not use the --node alias');

    // ATTEST, not smoke: a cross build never spawns the `-p` smoke round-trip.
    assert.ok(!r.calls.some((c) => Array.isArray(c.args) && c.args[0] === '-p'),
      'cross build must attest (return before smoke), not run the -p smoke');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('clode build naude: does NOT run the quaude blobulate', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-naude-noblobulate-'));
  try {
    const { env } = seedProvider(dir);
    const r = await runBuild(['--out', path.join(dir, 'naude')], env);

    const blobulate = r.calls.find((c) => Array.isArray(c.args)
      && c.args.some((a) => typeof a === 'string' && /quaude-blobulate\.js/.test(a)));
    assert.ok(!blobulate, `the quaude blobulate worker must NOT run under the naude product; calls:\n${JSON.stringify(r.calls, null, 2)}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('clode build quaude: never invokes build-naude.mjs (regression guard)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-naude-default-'));
  try {
    const { env } = seedProvider(dir);
    // Point CLODE_TJS at the fake provider file so the template existence gate
    // passes without a real tjs; downstream spawns go through the captured seam.
    // (On darwin the fake-Mach-O codesign step may fail before the blobulate spawn —
    // that's fine: this guard only asserts the naude branch stays untaken.)
    env.CLODE_TJS = env.CLODE_CLAUDE_BIN;
    const r = await runBuild(['--out', path.join(dir, 'quaude')], env, undefined, undefined, { product: 'quaude' });

    const naude = r.calls.find((c) => Array.isArray(c.args)
      && c.args.some((a) => typeof a === 'string' && a.endsWith(path.join('scripts', 'build-naude.mjs'))));
    assert.ok(!naude, `default build must NOT invoke build-naude.mjs; calls:\n${JSON.stringify(r.calls, null, 2)}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Bug 1: the --naude flag used to short-circuit BEFORE the shared argv validation loop,
// so an unknown flag after it was silently ignored instead of failing
// loud like the quaude path does. Argv is now parsed ONCE, before either
// branch, so both get the same unknown-arg contract. No provider/env setup
// needed — an unknown arg must fail before any resolve/extract work happens.
test('clode build naude --bogus: unknown argument fails loud (no spawn, no resolve)', async () => {
  const r = await runBuild(['--bogus'], { ...process.env, DYLD_INSERT_LIBRARIES: '' });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /unknown argument '--bogus'/);
  assert.strictEqual(r.calls.length, 0, `no subprocess should have been spawned; calls:\n${JSON.stringify(r.calls, null, 2)}`);
});

// --naude and --self used to be FLAGS naming different build targets (Node SEA vs the
// native clode builder), so they could contradict each other and had to be refused by
// hand ("different build targets — pick one"). TASK 6: the product is a parameter, so
// the contradiction cannot be expressed at all — and the flags themselves are now plain
// unknown arguments. That is what this asserts, so the removal cannot quietly come back
// as a flag that wins over the positional (which is exactly how `build quaude --naude`
// used to build a naude).
test('the retired product flags are unknown arguments now, and nothing spawns', async () => {
  for (const flag of ['--naude', '--self']) {
    const r = await runBuild([flag], { ...process.env, DYLD_INSERT_LIBRARIES: '' });
    assert.strictEqual(r.status, 1);
    assert.match(r.stderr, new RegExp(`unknown argument '${flag}'`));
    assert.strictEqual(r.calls.length, 0, `no subprocess should have been spawned; calls:\n${JSON.stringify(r.calls, null, 2)}`);
  }
});

// Bug 1 continued: the naude build's --out used to be silently swallowed by
// build-naude.mjs's parseCliArg (which only reads --cli) — the build would
// exit 0, print success, and write to build/<tag>/naude instead of the path
// the user asked for. --out must now actually be forwarded.
test('clode build naude --out PATH: publishes the assembled file at --out', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-naude-out-'));
  try {
    const { env } = seedProvider(dir);
    const wantOut = path.join(dir, 'somewhere', 'naude-out');
    const r = await runBuild(['--out', wantOut], env);

    const naude = r.calls.find((c) => Array.isArray(c.args)
      && c.args.some((a) => typeof a === 'string' && a.endsWith(path.join('scripts', 'build-naude.mjs'))));
    assert.ok(naude, `build-naude.mjs was not invoked; calls:\n${JSON.stringify(r.calls, null, 2)}`);
    const outIdx = naude.args.indexOf('--out');
    assert.ok(outIdx >= 0, `--out not forwarded to build-naude; args: ${JSON.stringify(naude.args)}`);
    assert.notStrictEqual(naude.args[outIdx + 1], wantOut);
    assert.strictEqual(fs.readFileSync(wantOut, 'utf8'), 'assembled');

    assert.strictEqual(r.status, 0, `stderr:\n${r.stderr}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Duplication audit §2: `clode build naude` used to run NO smoke of its own
// — it only checked build-naude.mjs's exit status. So it printed success for a
// naude that could not reach the API, could not resolve a dep `--version`
// never touches, or that only worked because the build machine's ambient
// NODE_PATH leaked in. (build-naude.mjs's own self-check was
// `spawnSync(bin, ['--version'])` with `{...process.env}` INHERITED, grepping
// stderr for /Cannot find module/.) The equivalent quaude bug was impossible.
// Both paths now go through the SAME shared smokeTarget.
test('clode build naude: runs the shared PONG smoke on the binary it just built', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-naude-smoke-'));
  try {
    const { env } = seedProvider(dir);
    const wantOut = path.join(dir, 'naude-out');
    const r = await runBuild(['--out', wantOut], env);
    assert.strictEqual(r.status, 0, `stderr:\n${r.stderr}`);

    const smoke = r.calls.find((c) => Array.isArray(c.args) && c.args[0] === '-p');
    assert.ok(smoke, `no smoke spawn; calls:\n${JSON.stringify(r.calls.map((c) => c.args), null, 2)}`);
    // It smokes the binary that was just BUILT, not some other path.
    const asm = r.calls.find(c => c.args[0].endsWith('build-naude.mjs'));
    assert.strictEqual(smoke.cmd, asm.args[asm.args.indexOf('--out') + 1]);
    assert.notStrictEqual(smoke.cmd, wantOut);
    assert.deepStrictEqual(smoke.args, ['-p', 'say PONG']);
    // Pointed at the canned in-process mock, with a dummy key — never the real API.
    assert.match(smoke.opts.env.ANTHROPIC_BASE_URL, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.ok(smoke.opts.env.ANTHROPIC_API_KEY, 'the smoke needs a (dummy) key set');
    // And it says PONG round-trip, not just "built".
    assert.match(r.stdout, /PONG round-trip ok/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// The self-containment proof, and the whole reason the old --version check was
// worthless: with the build host's NODE_PATH inherited, a naude missing a dep
// from its own payload can still resolve it from the ambient env and look fine.
test('clode build naude: the smoke strips NODE_PATH (self-containment proof)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-naude-nodepath-'));
  try {
    const { env } = seedProvider(dir);
    env.NODE_PATH = '/some/ambient/node_modules';   // the build host's leak
    const r = await runBuild(['--out', path.join(dir, 'naude-out')], env);
    assert.strictEqual(r.status, 0, `stderr:\n${r.stderr}`);

    const smoke = r.calls.find((c) => Array.isArray(c.args) && c.args[0] === '-p');
    assert.ok(smoke, 'no smoke spawn');
    assert.ok(!('NODE_PATH' in smoke.opts.env),
      `NODE_PATH leaked into the naude smoke — a pass would no longer prove self-containment; env had: ${smoke.opts.env.NODE_PATH}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// The failure the old wiring could not produce: a built naude that boots but
// never completes the round-trip must FAIL the build, not print success.
test('clode build naude: a naude that never POSTs fails the build loudly', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-naude-nopost-'));
  try {
    const { env } = seedProvider(dir);
    const calls = [];
    // Every spawn "succeeds" with no output — exactly what the OLD naude
    // branch accepted as proof (it checked only the child's exit status).
    const run = (cmd, cmdArgs, opts) => {
      calls.push({ cmd, args: cmdArgs, opts });
      return Promise.resolve({ status: 0, stdout: '', stderr: '' });
    };
    const stderrBuf = []; const stdoutBuf = [];
    const status = await clodeBuild(['--out', path.join(dir, 'naude-out')], {
      here: REPO, version: 'clode-test', libexec: LIBEXEC, product: 'naude', stagePostject() {}, env, run,
      // Inject the pinned-node seam — WITHOUT it the naude branch calls the real
      // ensurePinnedNode, which fetches Node from the network into the default
      // store: a hidden network hit + a hermeticity violation (it writes
      // ~/.local/share/clode/nodes). This test is about the smoke, not the node.
      ensureNode: async () => FAKE_NODE,
      stderr: { write: (s) => stderrBuf.push(s) },
      stdout: { write: (s) => stdoutBuf.push(s) },
    });
    assert.strictEqual(status, 1, 'a naude that never POSTed must fail the build');
    assert.match(stderrBuf.join(''), /SMOKE FAILED/);
    assert.match(stderrBuf.join(''), /posted=false/);
    assert.doesNotMatch(stdoutBuf.join(''), /built naude/, 'must not claim success');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// The old blobulated-builder refusal ("naude requires a Node >= 24 host") is GONE:
// clode carries no Node, and the naude branch now FETCHES a sha-verified pinned
// Node into a versioned store (Task 1). The only remaining refusal is "the
// pinned node could not be obtained" — first build, offline — and it must name
// the fix (`clode fetch node` with network), not spawn anything.
test('clode build naude: pinned node unavailable fails loud, names `clode fetch node`', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-naude-nonode-'));
  try {
    const { env } = seedProvider(dir);
    const boom = async () => { throw new Error('offline: getaddrinfo ENOTFOUND nodejs.org'); };
    const r = await runBuild([], env, undefined, boom);
    assert.strictEqual(r.status, 1);
    assert.match(r.stderr, /pinned node/i);
    assert.match(r.stderr, /clode fetch node/, 'should name the fetch fix');
    const naude = r.calls.find((c) => Array.isArray(c.args)
      && c.args.some((a) => typeof a === 'string' && a.endsWith(path.join('scripts', 'build-naude.mjs'))));
    assert.ok(!naude, `no build-naude should have been spawned; calls:\n${JSON.stringify(r.calls, null, 2)}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Task 4 (off-Mac darwin signing): a darwin-target naude cross-build on a
// non-darwin host has no `codesign` on the host — it needs rcodesign
// (apple-codesign), fetched via clode-rcodesign.cjs's ensureRcodesign and
// threaded to build-naude.mjs as --darwin-signer. hostPlatform/ensureRcodesign
// are injected here exactly like ensureNode above, so this stays hermetic (no
// real network hit, no real host-platform dependency for the test itself).
test('clode build naude --target macos-*: on a non-darwin host, provisions rcodesign + passes --darwin-signer', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-naude-signer-'));
  try {
    const { env } = seedProvider(dir);
    let rcodesignFetched = 0;
    let fetchedWith = null;
    const r = await runBuild(
      ['--target', 'macos-amd64', '--out', path.join(dir, 'out')],
      env, { status: 0, stdout: '', stderr: '' }, async () => FAKE_NODE,
      {
        hostPlatform: 'linux',
        ensureRcodesign: async (opts) => { rcodesignFetched++; fetchedWith = opts; return '/t/rcodesign'; },
      });

    assert.strictEqual(r.status, 0, `stderr:\n${r.stderr}`);
    assert.strictEqual(rcodesignFetched, 1, 'a darwin target on a linux host must fetch rcodesign');
    // Fetched for the HOST platform (the injected linux), not the darwin
    // TARGET — a process.platform slip here would fetch for the wrong host.
    assert.strictEqual(fetchedWith?.platform, 'linux', 'rcodesign must be fetched for the HOST platform (injected linux)');
    const naude = r.calls.find((c) => Array.isArray(c.args)
      && c.args.some((a) => typeof a === 'string' && a.endsWith(path.join('scripts', 'build-naude.mjs'))));
    assert.ok(naude, `build-naude.mjs was not invoked; calls:\n${JSON.stringify(r.calls, null, 2)}`);
    const i = naude.args.indexOf('--darwin-signer');
    assert.ok(i >= 0 && naude.args[i + 1] === '/t/rcodesign', 'the signer path is threaded to build-naude');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('clode build naude --target macos-*: on a DARWIN host, fetches NO rcodesign (system codesign)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-naude-signer-darwinhost-'));
  try {
    const { env } = seedProvider(dir);
    const r = await runBuild(
      ['--target', 'macos-amd64', '--out', path.join(dir, 'out')],
      env, { status: 0, stdout: '', stderr: '' }, async () => FAKE_NODE,
      {
        hostPlatform: 'darwin',
        ensureRcodesign: async () => { throw new Error('must not be called: darwin host uses system codesign'); },
      });

    assert.strictEqual(r.status, 0, `stderr:\n${r.stderr}`);
    const naude = r.calls.find((c) => Array.isArray(c.args)
      && c.args.some((a) => typeof a === 'string' && a.endsWith(path.join('scripts', 'build-naude.mjs'))));
    assert.ok(naude, `build-naude.mjs was not invoked; calls:\n${JSON.stringify(r.calls, null, 2)}`);
    assert.ok(!naude.args.includes('--darwin-signer'),
      `a darwin host must not pass --darwin-signer; args: ${JSON.stringify(naude.args)}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('clode build naude --target linux-*: non-darwin target on a non-darwin host fetches NO rcodesign', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-naude-signer-linuxtarget-'));
  try {
    const { env } = seedProvider(dir);
    const r = await runBuild(
      ['--target', 'linux-arm64', '--out', path.join(dir, 'out')],
      env, { status: 0, stdout: '', stderr: '' }, async () => FAKE_NODE,
      {
        hostPlatform: 'linux',
        ensureRcodesign: async () => { throw new Error('must not be called: target is not darwin'); },
      });

    assert.strictEqual(r.status, 0, `stderr:\n${r.stderr}`);
    const naude = r.calls.find((c) => Array.isArray(c.args)
      && c.args.some((a) => typeof a === 'string' && a.endsWith(path.join('scripts', 'build-naude.mjs'))));
    assert.ok(naude, `build-naude.mjs was not invoked; calls:\n${JSON.stringify(r.calls, null, 2)}`);
    assert.ok(!naude.args.includes('--darwin-signer'),
      `a non-darwin target must not pass --darwin-signer; args: ${JSON.stringify(naude.args)}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('clode build naude (native, no --target): fetches NO rcodesign regardless of injected hostPlatform', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-naude-signer-native-'));
  try {
    const { env } = seedProvider(dir);
    const r = await runBuild(
      ['--out', path.join(dir, 'naude')], env, { status: 0, stdout: '', stderr: '' }, async () => FAKE_NODE,
      {
        hostPlatform: 'linux',
        ensureRcodesign: async () => { throw new Error('must not be called: native build, no explicit darwin target'); },
      });

    assert.strictEqual(r.status, 0, `stderr:\n${r.stderr}`);
    const naude = r.calls.find((c) => Array.isArray(c.args)
      && c.args.some((a) => typeof a === 'string' && a.endsWith(path.join('scripts', 'build-naude.mjs'))));
    assert.ok(naude, `build-naude.mjs was not invoked; calls:\n${JSON.stringify(r.calls, null, 2)}`);
    assert.ok(!naude.args.includes('--darwin-signer'),
      `a native build must not pass --darwin-signer; args: ${JSON.stringify(naude.args)}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('clode build naude --target macos-*: rcodesign fetch failure fails loud, names `clode fetch node`', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-naude-signer-boom-'));
  try {
    const { env } = seedProvider(dir);
    const r = await runBuild(
      ['--target', 'macos-amd64'],
      env, { status: 0, stdout: '', stderr: '' }, async () => FAKE_NODE,
      {
        hostPlatform: 'linux',
        ensureRcodesign: async () => { throw new Error('offline: getaddrinfo ENOTFOUND github.com'); },
      });

    assert.strictEqual(r.status, 1);
    assert.match(r.stderr, /clode fetch node/, 'should name the fetch fix');
    const naude = r.calls.find((c) => Array.isArray(c.args)
      && c.args.some((a) => typeof a === 'string' && a.endsWith(path.join('scripts', 'build-naude.mjs'))));
    assert.ok(!naude, `no build-naude should have been spawned; calls:\n${JSON.stringify(r.calls, null, 2)}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// The BLOBULATED-builder naude path (native clode under tjs, no checkout on disk:
// materialize the carried assembler + bundle + postject + ext-deps, then spawn
// build-naude UNDER the fetched pinned node with node ABSENT from PATH) is
// proven end-to-end, for real, in test/e2e/clode-native.test.cjs "acceptance 4".
// It is NOT re-proven here as a unit test on purpose: the blobulated branch stages
// the provider through the MATERIALIZED libexec, whose extractor cache key is
// size+mtime of a freshly-written file — un-seedable from a unit test without
// reproducing the exact flake this suite exists to avoid. The wiring decisions
// (runs under the pinned node, passes --node/--bundle/--nmdir/--postject/
// --builder, no old refusal) are covered by the non-blobulated cases above; the
// blobulated materialization is covered by the acceptance.

// THE NAUDE ATTEST GATE MUST BE ABLE TO FAIL THE BUILD. Everything above injects a
// working attest so it can test other wiring; this one injects a FAILING one and requires
// `clode build naude` to refuse. Without it, every naude test in this file would pass
// just as happily against a build that never ran the gate at all.
test('clode build naude: a failing attest fails the build, loudly', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-naude-attestfail-'));
  try {
    const { env } = seedProvider(dir);
    const r = await runBuild(['--out', path.join(dir, 'naude')], env, { status: 0, stdout: '', stderr: '' },
      async () => FAKE_NODE,
      { attestTarget: () => Promise.resolve({ ok: false, status: 1, stdout: 'clode-attest: VERIFICATION FAILED\n', stderr: '' }) });
    assert.strictEqual(r.status, 1, `the build reported success despite a failed attest:\n${r.stdout}`);
    assert.match(r.stderr, /ATTEST FAILED/);
    assert.ok(!fs.existsSync(path.join(dir, 'naude')));
    assert.doesNotMatch(r.stdout, /attest ok/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ORDER, not just outcome: a host with no pinned Node must be refused BEFORE the bundle is
// staged. Observed on a cosmo .com (2026-08-31, user): `clode build naude` re-extracted
// 2.1.251 — minutes of SCC merging on a code-split bundle — and only then said
// "naude on cosmopolitan-x64 is not supported (no pinned Node for this platform)". The
// refusal is a pure lookup in deps/clode/node-pin.json; nothing about it needs the bundle.
//
// The quaude path already works this way: an unknown --target is refused at
// clode-build.cjs's resolveTarget, before any staging. naude does the same for --target
// (targetToNode, "not a Node platform") but did NOT for the HOST, because nobody types
// their host as a target. This restores the parity.
//
// The test asserts ORDER by removing the provider: with nothing to stage, the OLD code
// fails first with a staging/provider error, and only the hoisted check makes the platform
// refusal win. `ensureNode` must never be reached either — the pin table answers this.
test('clode build naude: an unsupported HOST is refused before the bundle is staged', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-naude-nohost-'));
  try {
    // Deliberately NO seedProvider: staging cannot succeed here.
    const env = { ...process.env, CLODE_CLAUDE_BIN: path.join(dir, 'nonexistent-claude'),
      CLODE_CACHE: path.join(dir, 'cache'), DYLD_INSERT_LIBRARIES: '' };
    let ensureNodeCalled = false;
    const ensureNode = async () => { ensureNodeCalled = true; return FAKE_NODE; };
    const r = await runBuild([], env, { status: 0, stdout: '', stderr: '' }, ensureNode,
      { hostPlatform: 'cosmopolitan', hostArch: 'x64' });

    assert.notStrictEqual(r.status, 0, 'an unsupported host must fail the build');
    assert.match(r.stderr, /cosmopolitan-x64/,
      'the refusal must name the platform it could not serve');
    assert.match(r.stderr, /no pinned Node/,
      'and say why — there is no pinned Node for it');
    assert.doesNotMatch(r.stderr, /does not exist|could not resolve|no provider/i,
      'the PLATFORM refusal must win over the staging error: it is knowable without the bundle, '
      + 'and staging a code-split bundle costs minutes');
    assert.strictEqual(ensureNodeCalled, false,
      'ensureNode must not be reached — the pin table already answered');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A CHECKOUT's naude is assembled from the PREBUILT build/bundle/naude-entry.bundle.cjs
// (scripts/build/build-clode-main.mjs), and nothing else rebuilds it: after a pull that changed
// libexec, `clode build naude` used to bake the OLD entry code silently (found in grep-native
// Task 10c, where a test's naude kept the pre-fix rg dispatch). The same rule `clode bootstrap`
// already enforces on its clode-main bundle refuses it here: a bundle older than any
// libexec source fails loud and names the command that rebuilds it — before any staging.
function fakeCheckout(dir, bundleTime) {
  const root = path.join(dir, 'root');
  const libexec = path.join(root, 'libexec');
  fs.mkdirSync(libexec, { recursive: true });
  fs.mkdirSync(path.join(root, 'build', 'bundle'), { recursive: true });
  fs.writeFileSync(path.join(libexec, 'naude-entry.cjs'), '// a source edited after the bundle\n');
  const bundle = path.join(root, 'build', 'bundle', 'naude-entry.bundle.cjs');
  fs.writeFileSync(bundle, '// a prebuilt naude entry\n');
  fs.utimesSync(bundle, bundleTime, bundleTime);
  return libexec;
}

test('clode build naude (checkout): a naude-entry bundle older than libexec fails loud and names the fix', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-naude-stale-'));
  try {
    const { env } = seedProvider(dir);
    const libexec = fakeCheckout(dir, new Date(1000));
    const r = await runBuild([], env, undefined, undefined, { libexec });
    assert.strictEqual(r.status, 1);
    assert.match(r.stderr, /naude-entry\.bundle\.cjs is older than libexec\/naude-entry\.cjs/);
    assert.match(r.stderr, /build-clode-main\.mjs/);
    assert.deepStrictEqual(r.calls, [], 'nothing may be spawned for a stale bundle');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('clode build naude (checkout): a fresh naude-entry bundle passes the staleness gate', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-naude-fresh-'));
  try {
    const { env } = seedProvider(dir);
    // pre-2038: NetBSD's utimes truncates to a signed 32-bit time_t (see clode-build.test.cjs)
    const libexec = fakeCheckout(dir, new Date(Math.min(Date.now() + 1000 * 60 * 60 * 24 * 365, Date.UTC(2038, 0, 1))));
    const r = await runBuild([], env, undefined, undefined, { libexec });
    // the fake checkout has no extractor, so the build fails further on — this asserts only the gate
    assert.doesNotMatch(r.stderr, /is older than libexec\//);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// The rule reads all of libexec, its subdirectories included (Task 11 review M5): an edit to
// libexec/node-shim/** is an edit to what a naude carries, so it marks the bundle stale too.
test('clode build naude (checkout): a node-shim source newer than the bundle marks it stale too', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-naude-stale-shim-'));
  try {
    const { env } = seedProvider(dir);
    const libexec = fakeCheckout(dir, new Date(Math.min(Date.now() + 1000 * 60 * 60 * 24 * 365, Date.UTC(2038, 0, 1))));
    const shim = path.join(libexec, 'node-shim', 'modules', 'fs.cjs');
    fs.mkdirSync(path.dirname(shim), { recursive: true });
    fs.writeFileSync(shim, '// a shim module edited after the bundle\n');
    const late = new Date(Date.UTC(2038, 0, 2));
    fs.utimesSync(shim, late, late);
    // AppleDouble sidecars are no sources, at any depth
    fs.writeFileSync(path.join(path.dirname(shim), '._fs.cjs'), 'sidecar');
    const r = await runBuild([], env, undefined, undefined, { libexec });
    assert.strictEqual(r.status, 1);
    assert.match(r.stderr, /naude-entry\.bundle\.cjs is older than libexec\/node-shim\/modules\/fs\.cjs/);
    assert.deepStrictEqual(r.calls, []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('clode build naude: missing or corrupt postject stops before any spawn', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-naude-postject-'));
  try {
    const { env } = seedProvider(dir);
    const libexec = fakeCheckout(dir, new Date(Date.UTC(2038, 0, 1)));
    const postject = path.join(dir, 'root', 'build', 'bundle', 'postject');
    fs.mkdirSync(postject);
    for (const corrupt of [false, true]) {
      if (corrupt) fs.writeFileSync(path.join(postject, 'package.json'), '{}');
      const r = await runBuild([], env, undefined, undefined, { libexec, stagePostject: undefined });
      assert.strictEqual(r.status, 1);
      assert.match(r.stderr, /invalid postject/);
      assert.match(r.stderr, corrupt ? /SHA-256 mismatch/ : /ENOENT/);
      assert.deepStrictEqual(r.calls, []);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

for (const failure of ['assembler', 'smoke', 'attest', null]) {
  test('clode build naude: ' + (failure ? failure + ' failure preserves output' : 'publishes only after attest'), async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naude-publish-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const { env } = seedProvider(dir);
    const dest = path.join(dir, 'dest');
    fs.mkdirSync(dest);
    const out = path.join(dest, 'naude.exe');
    fs.writeFileSync(out, 'old');
    const checks = [];
    const check = (phase, file) => {
      checks.push(phase);
      assert.strictEqual(fs.readFileSync(out, 'utf8'), 'old');
      assert.strictEqual(path.basename(file), 'naude.exe');
      assert.strictEqual(path.dirname(path.dirname(file)), dest);
      assert.strictEqual(fs.readFileSync(file, 'utf8'), 'assembled');
      return { ok: failure !== phase, status: 1, stderr: '', stdout: '' };
    };
    const r = await runBuild(['--out', out], env,
      { status: failure === 'assembler' ? 1 : 0, stdout: '', stderr: '' }, undefined, {
        smokeTarget: file => check('smoke', file),
        attestTarget: file => check('attest', file),
      });
    assert.strictEqual(r.status, failure ? 1 : 0, r.stderr);
    assert.deepStrictEqual(checks, failure === 'assembler' ? [] : failure === 'smoke' ? ['smoke'] : ['smoke', 'attest']);
    assert.strictEqual(fs.readFileSync(out, 'utf8'), failure ? 'old' : 'assembled');
    assert.deepStrictEqual(fs.readdirSync(dest), ['naude.exe']);
  });
}

test('clode build naude: a Windows cross-build preserves an explicit extensionless path', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naude-win-cross-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { env } = seedProvider(dir);
  const out = path.join(dir, 'naude-win-x64');
  fs.writeFileSync(out, 'old');
  const r = await runBuild(['--out', out, '--target', 'windows-amd64'], env, undefined, undefined, {
    smokeTarget: () => assert.fail('cannot run foreign binary'),
    attestTarget: () => assert.fail('cannot run foreign binary'),
  });
  assert.strictEqual(r.status, 0, r.stderr);
  const asm = r.calls.find(c => c.args[0].endsWith('build-naude.mjs'));
  assert.strictEqual(path.basename(asm.args[asm.args.indexOf('--out') + 1]), 'naude-win-x64.exe');
  assert.strictEqual(fs.readFileSync(out, 'utf8'), 'assembled');
  assert.ok(!fs.existsSync(out + '.exe'));
});

test('clode build naude: refuses a directory destination before fetching Node', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naude-invalid-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { env } = seedProvider(dir);
  const r = await runBuild(['--out', dir], env, undefined, async () => { throw new Error('unexpected fetch'); });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /destination|--out/);
  assert.doesNotMatch(r.stderr, /unexpected fetch/);
});

// Drive the real assembler with a tiny SEA config and foreign template. A
// failed inject must not overwrite a destination named like an intermediate,
// even when the caller only passes its own staged name to the assembler.
for (const route of ['direct', 'clode', 'invalid directory']) {
  test('naude SEA intermediates stay private: ' + route, async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naude-intermediate-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const { env, cliPath } = seedProvider(dir);
    const dest = path.join(dir, 'out');
    fs.mkdirSync(dest);
    const manifest = path.join(dest, 'manifest.json');
    fs.writeFileSync(manifest, 'old');
    env.CLODE_ASSET_NAME = path.relative(path.join(REPO, 'build'), dest);
    const postject = path.join(dir, 'postject.cjs');
    fs.writeFileSync(postject, "exports.inject = () => { throw new Error('fixture injection failed'); };");
    const nm = path.join(dir, 'node_modules');
    fs.mkdirSync(nm);
    const assemble = out => require('node:child_process').spawnSync(process.execPath, [
      path.join(REPO, 'scripts', 'build-naude.mjs'),
      '--cli', cliPath, '--bundle', cliPath, '--postject', postject, '--nmdir', nm,
      '--target-os', 'linux', '--embed-node', cliPath, '--out', out,
      '--blobgen-node', route === 'invalid directory' ? path.join(dir, 'must-not-run') : process.execPath,
    ], { env, encoding: 'utf8' });
    const result = route === 'clode'
      ? await runBuild(['--out', manifest], env, undefined, undefined, {
          spawnRun: (_cmd, args) => assemble(args[args.indexOf('--out') + 1]),
        })
      : assemble(route === 'direct' ? manifest : dest);
    assert.strictEqual(result.status, 1, result.stderr);
    assert.match(result.stderr, route === 'invalid directory' ? /invalid executable destination/ : /fixture injection failed/);
    assert.strictEqual(fs.readFileSync(manifest, 'utf8'), 'old');
    assert.deepStrictEqual(fs.readdirSync(dest), ['manifest.json']);
  });
}

test('clode build naude: cleanup failure warns separately after successful publication', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naude-cleanup-'));
  const rm = fs.rmSync;
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { env } = seedProvider(dir);
  const out = path.join(dir, 'naude');
  t.mock.method(fs, 'rmSync', (file, opts) => {
    if (path.dirname(file) === dir && path.basename(file).startsWith('.clode-')) throw new Error('fixture busy');
    return rm(file, opts);
  });
  const result = await runBuild(['--out', out], env);
  assert.strictEqual(result.status, 0, result.stderr);
  assert.strictEqual(fs.readFileSync(out, 'utf8'), 'assembled');
  assert.match(result.stderr, /warning.*fixture busy/i);
});
