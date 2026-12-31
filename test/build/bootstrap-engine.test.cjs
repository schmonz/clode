'use strict';
// scripts/build/bootstrap-engine.sh — the OFFLINE half of its gate.
//
// WHAT THE RESOLVER IS FOR. `scripts/build-tjs.cjs` is about to stop being run by
// node, which means the machine that builds an engine needs an engine already. On a
// tjs-cache MISS a leg has none. The mechanism to fix that already ships: release.yml's
// `templates-pack` job publishes ONE blob of gzip'd bare tjs engines plus a manifest
// giving {offset,length,sha256} per target, covering every leg — because the set of
// machines that build an engine IS the set of legs. The resolver range-fetches one
// slice out of that blob and hands back a path.
//
// THE RULE THAT MUST NOT EROTE: the resolver may NOT live inside build-tjs.cjs. That
// is the program being bootstrapped; a bootstrap that imports its own target is not a
// bootstrap. Pinned below.
//
// THE TRAP THIS FILE EXISTS TO AVOID. The obvious acceptance check for "is this
// downloaded engine good enough for HEAD?" is `manifest.tjsPin == our pin`. It is
// VACUOUS: scripts/release/templates-drift.mjs:15-20 records that the txiki pin has not moved
// since 2026-07-06 while the patch stack moves weekly, so that comparison passes on a
// three-week-old engine that is missing every fix since. Acceptance here is
// scripts/build/engine-api-floor.cjs's real probe reporting `tjs-shim-ok` instead, and the
// token is read FROM that module rather than spelled twice (pinned below).
//
// AND THE SECOND ONE. The base case — a brand-new alpine arch or VM guest OS with no
// published slice — must be DERIVED from the pinned manifest ("is <target> in the
// pack?"), never declared. This repo has been bitten three times by a hand-maintained
// list going stale; engine-recipe.cjs's FILES is derived for exactly that reason. The
// fallback-set test below pins the derived set against the manifest so a hand-added
// `bootstrap: node` flag, reached for to dodge a real failure, goes red.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { defineGuard, guardTests } = require('../guard.cjs');
const { shTest, committedExecBit } = require('../lib/posix-host.cjs');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const REPO = path.join(__dirname, '../..');
const SH = path.join(REPO, 'scripts', 'build', 'bootstrap-engine.sh');
const MANIFEST = path.join(REPO, 'scripts', 'build', 'bootstrap-engine.manifest.json');
const { OK_TOKEN } = require('../../scripts/build/engine-api-floor.cjs');
const canon = require('../../scripts/canonical-name.cjs');
const { clodeCacheDir } = require('../../libexec/clode-paths.cjs');

// Every run gets a HERMETIC environment: no ambient CLODE_TJS (run.mjs sets one for the
// whole suite), no ambient cache, no ambient release base. A resolver test that
// accidentally inherits the box's real engine proves nothing about resolution ORDER.
function sh(args, env = {}, shell = '/bin/sh') {
  const base = { ...process.env };
  for (const k of ['CLODE_TJS', 'CLODE_TJS_OUT', 'CLODE_CACHE', 'CLODE_STATE_ROOT',
    'CLODE_RELEASE_BASE', 'CLODE_SHA256', 'CLODE_BOOTSTRAP_TARGET',
    'CLODE_BOOTSTRAP_HOST_TARGET',
    'CLODE_BOOTSTRAP_MANIFEST']) delete base[k];
  // Step 2 asks scripts/platform-tag.cjs where a LOCALLY BUILT engine would be, and on
  // this box one really is there (run.mjs resolved the suite's CLODE_TJS from it). A
  // resolution-order test that inherits it proves nothing, so every run gets its own
  // empty build scratch — the same override CI uses — unless the case sets one.
  base.CLODE_BUILD_SCRATCH = mkdtemp();
  const r = spawnSync(shell, [SH, ...args], { env: { ...base, ...env }, encoding: 'utf8' });
  return { status: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}

// The win32 skip and its sugar live in test/lib/posix-host.cjs, with the reason and the
// anti-spread gate that keeps them from spreading — test/runtimes/tjs/build-tjs-boot.test.cjs needs
// exactly the same predicate for exactly the same cause, and a second copy is how this
// arrived twice. (Found before its CI logs were readable by running this file under
// `node test/lib/forced-win32.cjs --run`, which flags it for the adjacent reason:
// hostTarget() answers `windows-<arch>` while the resolver's own uname does not.)
const mkdtemp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'clode-bootstrap-'));
// A stand-in for an executable engine. Resolution ORDER is about which PATH wins, so
// these never need to be a real tjs — the tests that need a real one say so.
function fakeExe(p, body = '#!/bin/sh\nexit 0\n') {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body);
  fs.chmodSync(p, 0o755);
  return p;
}

const manifest = () => JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
const hostTarget = () => `${canon.canonOs(process.platform === 'win32' ? 'windows' : process.platform)}-${canon.canonArch(process.arch)}`;

// ---------------------------------------------------------------------------
// The structural rules.
// ---------------------------------------------------------------------------

// These four rules are what make the resolver the thing it claims to be, and all four
// are read off an artifact this file did not write — so they are a GUARD, with a control
// that proves each one can actually fire (test/guard.cjs). A structural rule nobody has
// watched fail is a rule that might already be blind.
const BASHISMS = [
  [/^\s*\[\[/m, '[[ ]] test'], [/^\s*local\s/m, '`local`'], [/^\s*declare\s/m, '`declare`'],
  [/^\s*function\s+[A-Za-z_]/m, '`function` keyword'],
  [/\$\{[A-Za-z_][A-Za-z0-9_]*\[/, 'array subscript'], [/\[\s[^\]\n]*\s==\s/, '`==` inside a test(1)'],
];

const SHAPE_GUARD = defineGuard({
  name: 'bootstrap-resolver-shape',
  floor: 8,
  read: () => ({
    sh: fs.readFileSync(SH, 'utf8'),
    // The SHIPPED bit, from git's index — not the checkout's. On win32 every file's
    // mode reads 0o666 (NTFS has no POSIX mode), so the fs answer turned this
    // structural rule into a platform report and the guard fired on Windows over a
    // file that is 100755 in the index. See test/lib/posix-host.cjs.
    executable: committedExecBit('scripts/build/bootstrap-engine.sh'),
    buildTjs: fs.readFileSync(path.join(REPO, 'scripts', 'build-tjs.cjs'), 'utf8'),
    okToken: OK_TOKEN,
  }),
  scan: (i) => {
    const f = [];
    let examined = 0;
    const rule = (ok, finding) => { examined += 1; if (!ok) f.push(finding); };
    rule(/^#!\/bin\/sh$/.test(i.sh.split('\n')[0]),
      'the resolver is not #!/bin/sh — it runs in alpine and in minimal VM guests where '
      + 'bash may be absent');
    rule(i.executable, 'the resolver is not executable');
    // dash/ash are the real floor, and /bin/sh behaviours vary; bash-only syntax here is
    // a failure that only shows up on the guest that has no bash. ONE rule with six
    // spellings — counting each spelling would inflate `examined` with variants of the
    // same question, which is the opposite of what an examined count is for.
    const bashisms = BASHISMS.filter(([re]) => re.test(i.sh)).map(([, what]) => what);
    rule(bashisms.length === 0,
      `bash-only syntax (${bashisms.join(', ')}) in a file that must run under dash/ash`);
    rule(!/bootstrap-engine\.sh/.test(i.buildTjs),
      'scripts/build-tjs.cjs names the resolver. It is the program being bootstrapped: a '
      + 'bootstrap that its own target invokes cannot run on the cache miss it exists for. '
      + 'The resolver belongs in the CALLER.');
    rule(/`?build-tjs\.cjs`? must never call this/.test(i.sh),
      "the rule is not written where the next reader is: in the resolver's own header");
    rule(i.sh.includes(i.okToken),
      `the resolver must accept on ${i.okToken}, the token scripts/build/engine-api-floor.cjs emits`);
    rule(i.sh.includes('engine-api-floor'),
      'the resolver must GENERATE its check from scripts/build/engine-api-floor.cjs — a second '
      + 'hand-written copy of the binding list is the exact disease that module ended');
    rule(!/tjsPin/.test(i.sh),
      'a tjsPin comparison passes VACUOUSLY (the pin has not moved since 2026-07-06 while '
      + 'the patch stack moves weekly) — it is a gate that cannot fail, not acceptance');
    return { findings: f, examined };
  },
  // Every rule violated at once, so a scan that has gone blind on ANY of them shows up
  // as a shortfall rather than a pass.
  control: () => ({
    sh: '#!/bin/bash\nif [[ -n "$x" ]]; then :; fi\n# compares tjsPin and calls it a day\n',
    executable: false,
    buildTjs: "require('child_process').execFileSync('scripts/build/bootstrap-engine.sh');\n",
    okToken: OK_TOKEN,
  }),
});

guardTests(SHAPE_GUARD);

// ---------------------------------------------------------------------------
// Resolution order. Each step is proven to WIN over the one below it.
// ---------------------------------------------------------------------------

shTest('1. CLODE_TJS wins over everything below it', () => {
  const d = mkdtemp();
  const want = fakeExe(path.join(d, 'env-tjs'));
  const r = sh(['--plan'], { CLODE_TJS: want, CLODE_TJS_OUT: fakeExe(path.join(d, 'out-tjs')), CLODE_CACHE: d });
  assert.strictEqual(r.status, 0, r.err);
  assert.strictEqual(r.out, `env ${want}`);
});

shTest('1b. CLODE_TJS that is not executable is REFUSED, not silently skipped', () => {
  const d = mkdtemp();
  const p = path.join(d, 'not-exec');
  fs.writeFileSync(p, 'x');
  const r = sh(['--plan'], { CLODE_TJS: p });
  assert.strictEqual(r.status, 1, `expected a refusal, got ${r.status}: ${r.out}`);
  assert.match(r.err, /CLODE_TJS/);
  assert.match(r.err, new RegExp(p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
    'the refusal must name the path that was set, or the operator cannot see their typo');
});

// CLODE_TJS_OUT IS A DIRECTORY. scripts/build-tjs.cjs:203 names it `outDir`, creates it
// (`fs.mkdirSync(outDir, { recursive: true })`) and copies the finished engine INTO it as
// `tjs` / `tjs.exe`; three CI call sites in .github/actions/build-leg/action.yml set it to
// a directory another step has already made. The first cut of this file asserted the
// FILE reading — `fakeExe(.../out-tjs)` — and so did the resolver, which is wrong in the
// one way sh hides: `[ -x <a directory> ]` is TRUE, so the resolver handed the DIRECTORY
// back as "the engine". These three cases pin the directory contract from both ends.
shTest('2. a locally built engine is the tjs INSIDE CLODE_TJS_OUT, which is a directory', () => {
  const d = mkdtemp();
  const out = path.join(d, 'tjs-out');
  const want = fakeExe(path.join(out, process.platform === 'win32' ? 'tjs.exe' : 'tjs'));
  const r = sh(['--plan'], { CLODE_TJS_OUT: out, CLODE_CACHE: d });
  assert.strictEqual(r.status, 0, r.err);
  assert.strictEqual(r.out, `local ${want}`);
});

shTest('2b. an EMPTY CLODE_TJS_OUT directory is not an engine', () => {
  // The state EVERY flipped call site is in on a tjs-cache miss: the output directory
  // exists (actions/cache's `path:`, or an earlier step's mkdir) and the engine it will
  // hold does not exist yet. Resolving that to the directory itself would hand a leg a
  // path it can only fail to exec, halfway through a build, for no stated reason.
  const d = mkdtemp();
  const out = path.join(d, 'tjs-out');
  fs.mkdirSync(out, { recursive: true });
  const r = sh(['--plan'], { CLODE_TJS_OUT: out, CLODE_CACHE: path.join(d, 'cache') });
  assert.strictEqual(r.status, 0, r.err);
  assert.strictEqual(r.out, `fetch ${hostTarget()} ${manifest().bootstrapTag}`,
    'an empty output directory must fall through to the pack, not resolve to itself');
});

shTest('2c. CLODE_TJS pointing at a directory is REFUSED, not resolved', () => {
  const d = mkdtemp();
  const dir = path.join(d, 'a-directory');
  fs.mkdirSync(dir, { recursive: true });
  const r = sh(['--plan'], { CLODE_TJS: dir, CLODE_CACHE: d });
  assert.strictEqual(r.status, 1, `expected a refusal, got ${r.status}: ${r.out}`);
  assert.match(r.err, /executable file/,
    'the refusal already says "not an executable file" — the check has to mean it');
});

shTest('3. the bootstrap cache comes next, at the path clode-paths.cjs owns', () => {
  const d = mkdtemp();
  const cacheRoot = path.join(d, 'cache');
  const tag = manifest().bootstrapTag;
  const target = hostTarget();
  const want = fakeExe(path.join(cacheRoot, 'bootstrap', tag, target, 'tjs'));
  const r = sh(['--plan'], { CLODE_CACHE: cacheRoot });
  assert.strictEqual(r.status, 0, r.err);
  assert.strictEqual(r.out, `cache ${want}`);
});

shTest('the cache root is clode-paths.cjs\'s, not a fourth spelling of XDG', () => {
  const d = mkdtemp();
  for (const env of [
    { CLODE_CACHE: path.join(d, 'explicit') },
    { CLODE_STATE_ROOT: path.join(d, 'state') },
    { XDG_CACHE_HOME: path.join(d, 'xdg') },
    { HOME: path.join(d, 'home'), XDG_CACHE_HOME: '' },
  ]) {
    const r = sh(['--print-cache'], env);
    assert.strictEqual(r.status, 0, r.err);
    const expected = clodeCacheDir({ ...env });
    assert.strictEqual(r.out, expected,
      `sh and libexec/clode-paths.cjs disagree about the cache root for ${JSON.stringify(env)}`);
  }
});

shTest('4. with nothing local, it plans a range-fetch of the pinned slice', () => {
  const d = mkdtemp();
  const m = manifest();
  const r = sh(['--plan'], { CLODE_CACHE: d });
  assert.strictEqual(r.status, 0, r.err);
  assert.strictEqual(r.out, `fetch ${hostTarget()} ${m.bootstrapTag}`);
});

shTest('the host target is the ONE canonical vocabulary, not a private uname table', () => {
  const r = sh(['--print-target'], {});
  assert.strictEqual(r.status, 0, r.err);
  assert.strictEqual(r.out, hostTarget(),
    'the resolver derives <os>-<arch> from uname; it must land on exactly the spelling '
    + 'scripts/canonical-name.cjs produces, or it will ask the pack for a target that '
    + 'does not exist');
  // And an explicit target overrides, because CI knows its leg better than uname does.
  assert.strictEqual(sh(['--print-target'], { CLODE_BOOTSTRAP_TARGET: 'haiku-amd64' }).out, 'haiku-amd64');
});

shTest('a FOREIGN target never resolves to this host\'s own engine', () => {
  // Found by running the thing: `--plan` for linux-amd64 on this Mac answered with the
  // Mac's own scratch engine. Steps 1 and 2 both name a HOST-NATIVE binary, and the
  // design's call site #7 is exactly the case that breaks on -- the ubuntu runner fetches
  // a NetBSD or Haiku guest's slice INTO the workspace for the guest to use. Handing that
  // fetch the runner's own x86-64 ELF would rsync a binary into a guest that cannot run
  // it, and the failure would land inside the VM, far from here.
  const d = mkdtemp();
  const hostish = fakeExe(path.join(d, 'host-tjs'));
  const foreign = 'haiku-amd64';
  assert.notStrictEqual(foreign, hostTarget(), 'fixture invalid: pick a target this box is not');
  const r = sh(['--plan'], {
    CLODE_TJS: hostish, CLODE_TJS_OUT: path.dirname(fakeExe(path.join(d, 'out', 'tjs'))),
    CLODE_CACHE: d, CLODE_BOOTSTRAP_TARGET: foreign,
  });
  assert.strictEqual(r.status, 0, r.err);
  assert.strictEqual(r.out, `fetch ${foreign} ${manifest().bootstrapTag}`,
    'an engine for THIS host is not an engine for the target that was asked for');
  assert.match(r.err, /haiku-amd64/,
    'and it must say out loud that it is ignoring the host engines, naming the target — a '
    + 'silently ignored CLODE_TJS is how a build ends up testing a binary nobody chose');
});

// ---------------------------------------------------------------------------
// The base case, DERIVED.
// ---------------------------------------------------------------------------

shTest('a target absent from the pinned pack falls back, loudly, and says it is EXPECTED', () => {
  const d = mkdtemp();
  const m = manifest();
  const absent = 'linux-brandnewarch';
  assert.ok(!(absent in m.targets), 'fixture invalid: that target is in the pack');
  const r = sh(['--plan'], { CLODE_CACHE: d, CLODE_BOOTSTRAP_TARGET: absent });
  assert.strictEqual(r.status, 3,
    'fallback is its own exit status, distinct from a refusal (1) — the caller has to be '
    + 'able to tell "build it under node this once" from "something is wrong"');
  assert.strictEqual(r.out, `fallback ${absent} ${m.bootstrapTag}`);
  assert.match(r.err, /FIRST engine under node/,
    'the loud line must say this leg is building its first engine under node');
  assert.match(r.err, /self-host|next release/,
    'and that it self-hosts from the next release — otherwise whoever hits it reads a '
    + 'normal, expected base case as a broken build');
  assert.ok(r.err.includes(absent) && r.err.includes(m.bootstrapTag),
    'and it must name the target and the pinned tag it looked in');
});

shTest('the fallback set is EXACTLY the leg targets absent from the pinned pack', async () => {
  const { legsFor } = await import('../../scripts/tjs-legs.mjs');
  const m = manifest();
  const pack = new Set(Object.keys(m.targets));
  const legTargets = [...new Set(legsFor('release').map((l) => canon.targetName(l.leg)))].sort();
  // DERIVED, not declared: this is the whole point. Whatever the manifest lacks is what
  // falls back — nothing else may, and nothing that it has may.
  const expectedFallback = legTargets.filter((t) => !pack.has(t));
  const d = mkdtemp();
  const observed = [];
  for (const t of legTargets) {
    const r = sh(['--plan'], { CLODE_CACHE: d, CLODE_BOOTSTRAP_TARGET: t });
    assert.ok([0, 3].includes(r.status), `${t}: unexpected status ${r.status}: ${r.err}`);
    if (r.status === 3) observed.push(t);
    else assert.strictEqual(r.out, `fetch ${t} ${m.bootstrapTag}`, `${t}: ${r.out}`);
  }
  assert.deepStrictEqual(observed, expectedFallback,
    'the set of targets the resolver falls back for must equal the set the pinned pack '
    + 'lacks. If these differ, someone has hand-added (or hand-removed) a fallback — which '
    + 'is how a real failure gets dodged and a permanent carve-out gets born.');
  assert.ok(legTargets.length >= 40,
    `examined only ${legTargets.length} leg targets — the derivation is blind, not clean`);
});

// ---------------------------------------------------------------------------
// The fetch path, against a local base. No network.
// ---------------------------------------------------------------------------

// A fake pack: one gzip member per target, at the offsets a fake manifest records.
// The resolver reads the COMMITTED manifest, so the local base here is pointed at by
// CLODE_RELEASE_BASE and the manifest is overridden with a fixture of the same shape.
function localPack(dir, members) {
  const parts = [];
  const targets = {};
  let offset = 0;
  for (const [name, bytes] of Object.entries(members)) {
    const gz = zlib.gzipSync(Buffer.from(bytes));
    parts.push(gz);
    targets[name] = {
      tag: name,
      engine: `tjs-${name}-fixture`,
      sha256: crypto.createHash('sha256').update(Buffer.from(bytes)).digest('hex'),
      verified: 'smoke',
      offset,
      length: gz.length,
    };
    offset += gz.length;
  }
  const blob = 'templates-fixture';
  fs.mkdirSync(path.join(dir, 'vFIXTURE'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'vFIXTURE', blob), Buffer.concat(parts));
  const mf = path.join(dir, 'fixture-manifest.json');
  fs.writeFileSync(mf, JSON.stringify({ schema: 2, bootstrapTag: 'vFIXTURE', tjsPin: 'fixture', blob, targets }, null, 2));
  return { manifest: mf, base: dir };
}

// An "engine" that answers the two calls the acceptance probe makes: generate the check
// (which it does by deferring to the real node, because the point under test here is the
// sh plumbing, not the loader), then run it.
const FAKE_ENGINE = (token, rc = 0) => `#!/bin/sh
# A stand-in tjs. It answers the two calls the acceptance probe makes:
#   tjs run <loader.cjs> <engine-api-floor.cjs> --emit-check   -> the check's TEXT
#   tjs run <the check>                                        -> its verdict
[ "$1" = run ] || exit 2
case "$2" in
  *loader.cjs) echo "// generated floor check" ;;
  *) printf '%s\\n' ${JSON.stringify(token)}; exit ${rc} ;;
esac
exit 0
`;

shTest('a fetched slice is gunzipped, sha-verified, cached and accepted', () => {
  const d = mkdtemp();
  const body = FAKE_ENGINE(OK_TOKEN);
  const { manifest: mf, base } = localPack(path.join(d, 'base'), { [hostTarget()]: body });
  const cache = path.join(d, 'cache');
  const r = sh([], {
    CLODE_CACHE: cache,
    CLODE_RELEASE_BASE: base,
    CLODE_BOOTSTRAP_MANIFEST: mf,
  });
  assert.strictEqual(r.status, 0, `${r.err}\n${r.out}`);
  const cached = path.join(cache, 'bootstrap', 'vFIXTURE', hostTarget(), 'tjs');
  assert.strictEqual(r.out, cached, 'the resolver prints the cached path and nothing else');
  assert.ok(fs.existsSync(cached), 'the verified slice must be cached for the next run');
  assert.ok((fs.statSync(cached).mode & 0o111) !== 0, 'and chmod +x, or the next step exits 126');
  assert.strictEqual(fs.readFileSync(cached, 'utf8'), body, 'the cached bytes are the inflated engine');
});

shTest("a FOREIGN target's slice is fetched and verified, but acceptance is DEFERRED, loudly", () => {
  // The design's call site #7: the ubuntu runner fetches a guest's slice into the
  // workspace and the guest runs it. The floor probe cannot run here — these bytes are
  // for another machine — so it must not silently not-run either. It says so, and the
  // machine that will run the engine resolves through this same script, where the probe
  // DOES fire because the target is its own.
  const d = mkdtemp();
  const foreign = 'haiku-amd64';
  assert.notStrictEqual(foreign, hostTarget());
  const marker = path.join(d, 'it-ran');
  const body = `#!/bin/sh\ntouch ${JSON.stringify(marker)}\nexit 0\n`;
  const { manifest: mf, base } = localPack(path.join(d, 'base'), { [foreign]: body });
  const cache = path.join(d, 'cache');
  const r = sh([], {
    CLODE_CACHE: cache, CLODE_RELEASE_BASE: base,
    CLODE_BOOTSTRAP_TARGET: foreign, CLODE_BOOTSTRAP_MANIFEST: mf,
  });
  assert.strictEqual(r.status, 0, `${r.err}\n${r.out}`);
  assert.strictEqual(r.out, path.join(cache, 'bootstrap', 'vFIXTURE', foreign, 'tjs'));
  assert.ok(!fs.existsSync(marker),
    'the resolver EXECUTED a binary built for another machine — on a real cross fetch that '
    + 'is an exec format error at best and the wrong architecture running at worst');
  assert.match(r.err, /floor/i);
  assert.ok(r.err.includes(foreign) && r.err.includes(hostTarget()),
    'the deferral must name both machines, or a reader cannot tell which one owes the check');
});

// ---------------------------------------------------------------------------
// THE MACHINE THAT CANNOT NAME ITSELF, BUT IS STILL THE MACHINE.
//
// CLODE_BOOTSTRAP_TARGET answers "which slice"; it does NOT claim the slice is for this
// machine, and on a cross fetch (design call site #7) it deliberately is not. Those are
// two different questions and one variable cannot answer both: the VM guests are exactly
// the case where the engine IS for this machine and `uname` still cannot spell the
// target — SunOS names three different legs (omnios, openindiana, solaris) and NetBSD's
// `uname -m` on arm64 says `evbarm`. Four of the twelve guest legs, told only
// CLODE_BOOTSTRAP_TARGET, would have fetched their own engine and then DEFERRED
// acceptance to themselves, which means to nobody: the floor probe — the one check that
// goes red the day HEAD's node-shim outruns the last release — would never run anywhere.
// CLODE_BOOTSTRAP_HOST_TARGET is the other half: it overrides the uname derivation of
// what THIS machine is, so the target resolves to the host's own and the probe fires.
// ---------------------------------------------------------------------------

shTest('CLODE_BOOTSTRAP_HOST_TARGET is what this machine IS, when uname cannot spell it', () => {
  const r = sh(['--print-target'], { CLODE_BOOTSTRAP_HOST_TARGET: 'omnios-amd64' });
  assert.strictEqual(r.status, 0, r.err);
  assert.strictEqual(r.out, 'omnios-amd64',
    'uname on an OmniOS guest says SunOS, which names three different legs — the leg '
    + 'descriptor is the only thing that knows which one this is');
});

shTest('a host that renamed itself gets the FULL acceptance, not the cross-fetch deferral', () => {
  // The bug this pins: with only CLODE_BOOTSTRAP_TARGET, target != uname-host, so the
  // resolver takes the cross path — sha-verified, floor probe DEFERRED "to the target
  // machine". On a guest, the target machine IS this one, so the deferral is to nobody
  // and the leg ships an engine no probe ever looked at.
  const d = mkdtemp();
  const self = 'omnios-amd64';
  assert.notStrictEqual(self, hostTarget());
  const marker = path.join(d, 'probe-ran');
  const body = `#!/bin/sh
touch ${JSON.stringify(marker)}
[ "$1" = run ] || exit 2
case "$2" in
  *loader.cjs) echo "// generated floor check" ;;
  *) printf '%s\\n' ${JSON.stringify(OK_TOKEN)}; exit 0 ;;
esac
exit 0
`;
  const { manifest: mf, base } = localPack(path.join(d, 'base'), { [self]: body });
  const cache = path.join(d, 'cache');
  const r = sh([], {
    CLODE_CACHE: cache, CLODE_RELEASE_BASE: base,
    CLODE_BOOTSTRAP_HOST_TARGET: self, CLODE_BOOTSTRAP_MANIFEST: mf,
  });
  assert.strictEqual(r.status, 0, `${r.err}\n${r.out}`);
  assert.strictEqual(r.out, path.join(cache, 'bootstrap', 'vFIXTURE', self, 'tjs'));
  assert.ok(fs.existsSync(marker),
    'the floor probe never ran: this machine said what it is, so acceptance is OWED here '
    + 'and there is no other machine to defer it to');
  assert.doesNotMatch(r.err, /DEFERRED/, 'and it must not claim a deferral it cannot honour');
});

shTest('a host that renamed itself still defers a fetch for SOMEBODY ELSE', () => {
  // Both knobs, different answers: the runner pulling a guest's slice into the workspace
  // is still a cross fetch, and the override must not turn every fetch into "mine".
  const d = mkdtemp();
  const me = 'omnios-amd64';
  const them = 'haiku-amd64';
  const marker = path.join(d, 'it-ran');
  const body = `#!/bin/sh\ntouch ${JSON.stringify(marker)}\nexit 0\n`;
  const { manifest: mf, base } = localPack(path.join(d, 'base'), { [them]: body });
  const cache = path.join(d, 'cache');
  const r = sh([], {
    CLODE_CACHE: cache, CLODE_RELEASE_BASE: base,
    CLODE_BOOTSTRAP_TARGET: them, CLODE_BOOTSTRAP_HOST_TARGET: me,
    CLODE_BOOTSTRAP_MANIFEST: mf,
  });
  assert.strictEqual(r.status, 0, `${r.err}\n${r.out}`);
  assert.ok(!fs.existsSync(marker), 'it executed another machine\'s binary');
  assert.ok(r.err.includes(them) && r.err.includes(me),
    'the deferral must name both machines, and the host it names must be the one this '
    + 'machine says it is — not the uname guess the override exists to replace');
});

shTest('a sha256 mismatch is REFUSED, naming the target and both digests', () => {
  const d = mkdtemp();
  const { manifest: mf, base } = localPack(path.join(d, 'base'), { [hostTarget()]: FAKE_ENGINE(OK_TOKEN) });
  // Corrupt the manifest's expectation, which is the same failure as corrupt bytes.
  const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
  const bad = 'f'.repeat(64);
  m.targets[hostTarget()].sha256 = bad;
  fs.writeFileSync(mf, JSON.stringify(m, null, 2));
  const cache = path.join(d, 'cache');
  const r = sh([], {
    CLODE_CACHE: cache,
    CLODE_RELEASE_BASE: base,
    CLODE_BOOTSTRAP_MANIFEST: mf,
  });
  assert.strictEqual(r.status, 1, `expected a refusal, got ${r.status}`);
  assert.match(r.err, /sha256/i);
  assert.ok(r.err.includes(bad), 'the refusal must print the digest it EXPECTED');
  assert.match(r.err, /[0-9a-f]{64}/, 'and the one it GOT');
  assert.ok(!fs.existsSync(path.join(cache, 'bootstrap', 'vFIXTURE', hostTarget(), 'tjs')),
    'bytes that failed verification must never reach the cache — that is how a bad engine '
    + 'becomes a sticky bad engine');
});

// ---------------------------------------------------------------------------
// A CACHE HIT IS BYTES FROM SOMEWHERE ELSE. Step 4 sha256-verifies what it fetched;
// step 3 used to verify nothing at all. Same-host it had accept()'s functional probe —
// real, but "it runs here", not "it is the binary the manifest names" — and CROSS-target
// it had no check whatsoever, because the probe cannot run on another machine's binary.
//
// That gap grew teeth when .github/actions/build-leg/action.yml started caching
// ~/.cache/clode/bootstrap through actions/cache: the bytes now leave the machine, get
// tarred, uploaded, and restored into a DIFFERENT run. Truncation and a restored-wrong
// entry are exactly the failure modes of that trip, and both of them survive a `-x` test.
//
// The in-repo idiom is scripts/build-tjs.cjs's provisionCosmocc(): it hashes the cached
// zip whether or not this run downloaded it, and on a mismatch REMOVES it. The one
// difference here is the verdict — cosmocc throws, but a corrupt bootstrap cache entry
// must fall through to a fresh fetch instead, loudly. A leg whose cache tarball came
// back short is recoverable in one HTTP range request; failing it turns a recoverable
// condition into a red leg.
// ---------------------------------------------------------------------------

shTest('a CACHED slice whose bytes are not the manifest\'s is discarded and re-fetched', () => {
  // RED (before): accept() passes — the stale engine really does run and really does
  // print the token — so the resolver handed back bytes it had never hashed.
  const d = mkdtemp();
  const good = FAKE_ENGINE(OK_TOKEN);
  const stale = `${FAKE_ENGINE(OK_TOKEN)}# a DIFFERENT build of the same engine\n`;
  const { manifest: mf, base } = localPack(path.join(d, 'base'), { [hostTarget()]: good });
  const cache = path.join(d, 'cache');
  const cached = fakeExe(path.join(cache, 'bootstrap', 'vFIXTURE', hostTarget(), 'tjs'), stale);
  const r = sh([], { CLODE_CACHE: cache, CLODE_RELEASE_BASE: base, CLODE_BOOTSTRAP_MANIFEST: mf });
  assert.strictEqual(r.status, 0, `a corrupt cache entry is RECOVERABLE — re-fetch, do not fail the leg:\n${r.err}`);
  assert.strictEqual(r.out, cached, 'it still resolves, at the same cache path');
  assert.strictEqual(fs.readFileSync(cached, 'utf8'), good,
    'the resolver returned the UNVERIFIED cached bytes instead of the ones the pinned '
    + 'manifest describes — accept() proves an engine runs, never that it is this engine');
  assert.match(r.err, /sha256/i, 'and the discard must be loud, or a silently re-fetching cache is a mystery');
});

shTest('a CROSS-target cached slice is verified too — the case with no check at all', () => {
  // The floor probe CANNOT run on another machine's binary, so cryptographic identity is
  // the ONLY check available here. This is the path the ubuntu runner takes when it pulls
  // a NetBSD or Haiku guest's engine into the workspace, and a wrong one fails inside the
  // VM, a long way from here.
  const d = mkdtemp();
  const foreign = 'haiku-amd64';
  assert.notStrictEqual(foreign, hostTarget());
  const good = '#!/bin/sh\necho haiku\n';
  const { manifest: mf, base } = localPack(path.join(d, 'base'), { [foreign]: good });
  const cache = path.join(d, 'cache');
  const cached = fakeExe(path.join(cache, 'bootstrap', 'vFIXTURE', foreign, 'tjs'),
    '#!/bin/sh\necho some other guest entirely\n');
  const r = sh([], {
    CLODE_CACHE: cache, CLODE_RELEASE_BASE: base,
    CLODE_BOOTSTRAP_TARGET: foreign, CLODE_BOOTSTRAP_MANIFEST: mf,
  });
  assert.strictEqual(r.status, 0, r.err);
  assert.strictEqual(r.out, cached);
  assert.strictEqual(fs.readFileSync(cached, 'utf8'), good,
    'a cross-target cache hit had NO check of any kind: not the floor probe (it cannot '
    + 'run) and not the sha (nobody asked). The sha is the one check that works here.');
});

shTest('a TRUNCATED cache entry — the shape a cache tarball really fails in — is caught', () => {
  const d = mkdtemp();
  const good = FAKE_ENGINE(OK_TOKEN);
  const { manifest: mf, base } = localPack(path.join(d, 'base'), { [hostTarget()]: good });
  const cache = path.join(d, 'cache');
  const cached = fakeExe(path.join(cache, 'bootstrap', 'vFIXTURE', hostTarget(), 'tjs'),
    good.slice(0, Math.floor(good.length / 2)));
  const r = sh([], { CLODE_CACHE: cache, CLODE_RELEASE_BASE: base, CLODE_BOOTSTRAP_MANIFEST: mf });
  assert.strictEqual(r.status, 0, r.err);
  assert.strictEqual(fs.readFileSync(cached, 'utf8'), good, 'the half-file must not survive the resolve');
});

shTest('a corrupt cache entry does not STICK when the re-fetch also fails', () => {
  // The whole reason step 4 refuses to cache unverified bytes is that a bad engine in the
  // cache is a sticky bad engine. A bad entry that is merely skipped, not removed, is
  // sticky in exactly the same way — every later run pays for it again.
  const d = mkdtemp();
  const { manifest: mf, base } = localPack(path.join(d, 'base'), { [hostTarget()]: FAKE_ENGINE(OK_TOKEN) });
  const cache = path.join(d, 'cache');
  const cached = fakeExe(path.join(cache, 'bootstrap', 'vFIXTURE', hostTarget(), 'tjs'), '#!/bin/sh\nexit 0\n');
  const r = sh([], {
    CLODE_CACHE: cache, CLODE_BOOTSTRAP_MANIFEST: mf,
    CLODE_RELEASE_BASE: path.join(d, 'no-such-base'),
  });
  assert.strictEqual(r.status, 1, `expected the fetch failure to be the verdict, got ${r.status}`);
  assert.ok(!fs.existsSync(cached), 'the entry that failed its sha must be GONE, not left for the next run');
  void base;
});

shTest('a GOOD cache entry still gets the floor probe — sha is added, accept() is not replaced', () => {
  // Cryptographic identity and "it actually runs here" are different properties. An
  // engine whose bytes ARE the manifest's can still be too old for HEAD's node-shim, and
  // that is the finding scripts/build/engine-api-floor.cjs exists to make.
  const d = mkdtemp();
  const body = FAKE_ENGINE('MISSING-ENGINE-API: tjs.engine.moduleMeta (function)', 1);
  const { manifest: mf, base } = localPack(path.join(d, 'base'), { [hostTarget()]: body });
  const cache = path.join(d, 'cache');
  fakeExe(path.join(cache, 'bootstrap', 'vFIXTURE', hostTarget(), 'tjs'), body);
  const r = sh([], { CLODE_CACHE: cache, CLODE_RELEASE_BASE: base, CLODE_BOOTSTRAP_MANIFEST: mf });
  assert.strictEqual(r.status, 1, `expected the floor probe to refuse the cache hit, got ${r.status}`);
  assert.match(r.err, /moduleMeta/, 'a sha check that shadowed the floor probe would resolve this happily');
});

shTest('a GOOD cache entry resolves with no network at all', () => {
  const d = mkdtemp();
  const body = FAKE_ENGINE(OK_TOKEN);
  const { manifest: mf } = localPack(path.join(d, 'base'), { [hostTarget()]: body });
  const cache = path.join(d, 'cache');
  const cached = fakeExe(path.join(cache, 'bootstrap', 'vFIXTURE', hostTarget(), 'tjs'), body);
  const r = sh([], {
    CLODE_CACHE: cache, CLODE_BOOTSTRAP_MANIFEST: mf,
    // Unreachable on purpose: the manifest is COMMITTED, so the expected digest is a
    // local read. Verifying a cache hit must not cost a round trip.
    CLODE_RELEASE_BASE: path.join(d, 'no-such-base'),
  });
  assert.strictEqual(r.status, 0, `${r.err}`);
  assert.strictEqual(r.out, cached);
  assert.strictEqual(fs.readFileSync(cached, 'utf8'), body, 'a verified entry is kept as-is');
});

shTest('an engine that fails the floor probe is REFUSED, naming the remedies', () => {
  const d = mkdtemp();
  const body = FAKE_ENGINE('MISSING-ENGINE-API: tjs.engine.moduleMeta (function)', 1);
  const { manifest: mf, base } = localPack(path.join(d, 'base'), { [hostTarget()]: body });
  const r = sh([], {
    CLODE_CACHE: path.join(d, 'cache'),
    CLODE_RELEASE_BASE: base,
    CLODE_BOOTSTRAP_MANIFEST: mf,
  });
  assert.strictEqual(r.status, 1, `expected a refusal, got ${r.status}: ${r.out}`);
  assert.match(r.err, /moduleMeta/, 'the refusal must name what the engine is missing');
  // NOT "cut a release" as a remedy on its own: release.yml builds through this same check,
  // which is what made CI run 44443821699's red circular.
  assert.match(r.err, /release cannot\s+fix it on its own/, 'the refusal must say a release alone cannot clear it');
  assert.match(r.err, /buildHost: false/, 'and the first remedy');
  assert.match(r.err, /CLODE_TJS/, 'and the second');
});

// The OTHER refusal: the engine cannot even run HEAD's loader to generate the check. Same
// circularity, so the same honesty about remedies.
shTest('an engine that cannot run HEAD\'s loader is REFUSED, and "cut a release" is not offered alone', () => {
  const d = mkdtemp();
  const engine = fakeExe(path.join(d, 'no-loader'), '#!/bin/sh\necho "SyntaxError: something HEAD\'s loader needs" >&2\nexit 1\n');
  const r = sh([], { CLODE_TJS: engine, CLODE_CACHE: path.join(d, 'cache') });
  assert.strictEqual(r.status, 1, `expected a refusal, got ${r.status}: ${r.out}`);
  assert.match(r.err, /could not run HEAD's node-shim loader/);
  assert.match(r.err, /something HEAD's loader needs/, 'the engine\'s own complaint is passed on');
  assert.match(r.err, /A release cannot fix this on its own/);
  assert.doesNotMatch(r.err, /Remedies: cut a release/);
  assert.match(r.err, /CLODE_TJS/);
});

// CI run 44443821699 (HEAD b4eb2f5, the first push in six weeks): EVERY tjs leg died at
// "Construct the patched tjs tree from pins", because the pinned release's engine predates
// two engine patches of 2026-10-04 (txiki-sync-stat-identity, txiki-strerror) and the
// resolver held it to the WHOLE floor -- the floor of the engine quaude SHIPS. That made the
// remedy it printed ("cut a release") circular: release.yml builds its engines through the
// same build-leg, the same resolver and the same refusal.
//
// The bootstrap's ROLE is narrower: it hosts scripts/build-tjs.cjs (and the graph) under
// HEAD's node-shim. Measured on the real v0.20260831.1 macos-arm64 slice, the whole engine
// build -- --source-only, --regen-only, --build-only, including the new engine's own
// full-floor smoke -- reads exactly one field of a Stats object: `mode`. So the resolver
// accepts on the BUILD-HOST floor, and the engine that build produces is still held to the full
// one (build-tjs.cjs's post-build smoke, build-leg's host-exec smoke, the guest bake, and
// clode build's front door -- test/runtimes/tjs/engine-api-floor.test.cjs pins all four to it).
//
// The stale engine here is a REAL current tjs with the old engine's stat shape and no
// strerror swapped in (test/fixtures/stale-engine-prelude.js, measured on the published
// slice) for every program the resolver runs -- except loader.cjs's generation run, which
// cannot be relocated into a temp file without breaking its own relative requires.
// test/build/bootstrap-engine-online.test.cjs drives the real published bytes end to end.
const PRELUDE = path.join(REPO, 'test', 'fixtures', 'stale-engine-prelude.js');
function staleEngine(dir) {
  const { tjsPath } = require('../lib/node-shim-helper.cjs');
  const real = tjsPath();
  if (!real) return null;
  return fakeExe(path.join(dir, 'stale-tjs'), `#!/bin/sh
# The last release's engine, as HEAD sees it: see test/fixtures/stale-engine-prelude.js.
[ "$1" = run ] || exec ${JSON.stringify(real)} "$@"
case "$2" in *loader.cjs) exec ${JSON.stringify(real)} "$@" ;; esac
f=$2; shift 2
t=$(mktemp "\${TMPDIR:-/tmp}/stale-engine.XXXXXX")
cat ${JSON.stringify(PRELUDE)} "$f" > "$t"
${JSON.stringify(real)} run "$t" "$@"; rc=$?
rm -f "$t"; exit $rc
`);
}

shTest('the LAST RELEASE\'s engine (no stat identity, no strerror) is accepted to HOST the build', (t) => {
  const d = mkdtemp();
  const stale = staleEngine(d);
  if (!stale) { t.skip('no real tjs (CLODE_TJS or a local build) to stand the stale engine on'); return; }
  const r = sh([], { CLODE_TJS: stale, CLODE_CACHE: path.join(d, 'cache') });
  assert.strictEqual(r.status, 0,
    `the resolver refused the engine every pinned slice actually is -- the circular red of CI run `
    + `44443821699, where "cut a release" cannot run either, since release.yml builds through this `
    + `same resolver:\n${r.err}`);
  assert.strictEqual(r.out, stale);
});

shTest('...and that same stale engine is still REFUSED the full floor quaude ships on', (t) => {
  const d = mkdtemp();
  const stale = staleEngine(d);
  if (!stale) { t.skip('no real tjs (CLODE_TJS or a local build) to stand the stale engine on'); return; }
  const { engineFloorCheckFile } = require('../../scripts/build/engine-api-floor.cjs');
  const check = path.join(d, 'full-floor.js');
  fs.writeFileSync(check, engineFloorCheckFile());
  const r = spawnSync(stale, ['run', check], { encoding: 'utf8' });
  assert.notStrictEqual(r.status, 0, 'the full floor must refuse an engine with no stat identity');
  assert.match(r.stdout, /MISSING-ENGINE-API: __tjs_fs_sync\.stat identity \(bigint\), __tjs_fs_sync\.strerror \(function\)/,
    `the simulation must reproduce CI's exact finding, or it is simulating something else:\n${r.stdout}${r.stderr}`);
});

shTest('the sha256 tool is KAT-tested, so a lying hasher is refused rather than trusted', () => {
  const d = mkdtemp();
  const liar = fakeExe(path.join(d, 'liar'), `#!/bin/sh\necho ${'0'.repeat(64)}  "$1"\n`);
  const { manifest: mf, base } = localPack(path.join(d, 'base'), { [hostTarget()]: FAKE_ENGINE(OK_TOKEN) });
  const r = sh([], {
    CLODE_CACHE: path.join(d, 'cache'),
    CLODE_RELEASE_BASE: base,
    CLODE_BOOTSTRAP_MANIFEST: mf,
    CLODE_SHA256: liar,
  });
  assert.strictEqual(r.status, 1, `a hasher that fails its own known-answer test must be refused, got ${r.status}`);
  assert.match(r.err, /known-answer|KAT/i);
  assert.ok(r.err.includes(liar), 'and the refusal must name the tool that failed');
});

// The stubs' real digest comes from node, not from a hasher: OpenBSD and NetBSD have no shasum.
const NODE_SHA256 = `"${process.execPath}" -e 'process.stdout.write(require("crypto").createHash("sha256").update(require("fs").readFileSync(process.argv[1])).digest("hex"))'`;

// A Solaris guest (CI run 35535250926, job tjs-slow / leg (solaris-amd64, ...)) has NONE
// of sha256sum / shasum / sha256 / openssl / cksum -a sha256 — its native digest utility
// is `digest -a sha256 <file>`, printing the BARE hex with no filename (unlike
// sha256sum's "<hex>  <file>" shape). omnios and openindiana (both illumos, same CI run)
// passed, so this is specific to the Oracle Solaris image, not to illumos generally.
shTest("Solaris's `digest -a sha256` is accepted when nothing else in the chain is", () => {
  const d = mkdtemp();
  const bin = path.join(d, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  // Shadow every hasher already in the fallback chain with a broken stand-in — this is
  // what a Solaris guest's PATH actually looks like to pick_hasher: all four fail.
  for (const broken of ['sha256sum', 'shasum', 'sha256', 'openssl', 'cksum']) {
    fakeExe(path.join(bin, broken), '#!/bin/sh\nexit 1\n');
  }
  // Computed by node, so the stub does not depend on any of the names just shadowed above
  // being resolvable (nor on a shasum, which OpenBSD and NetBSD lack): it stands in for
  // Solaris's own implementation.
  fakeExe(path.join(bin, 'digest'), `#!/bin/sh\nshift 2\n${NODE_SHA256} "$1" && echo\n`);
  const body = FAKE_ENGINE(OK_TOKEN);
  const { manifest: mf, base } = localPack(path.join(d, 'base'), { [hostTarget()]: body });
  const r = sh([], {
    CLODE_CACHE: path.join(d, 'cache'),
    CLODE_RELEASE_BASE: base,
    CLODE_BOOTSTRAP_MANIFEST: mf,
    PATH: `${bin}:${process.env.PATH}`,
  });
  assert.strictEqual(r.status, 0, `expected digest -a sha256 to be picked up, got ${r.status}: ${r.err}`);
});

// WHICH WORD IS THE DIGEST (fix wave W2b). Each tool in the chain, alone on PATH (the
// rest shadowed broken), in its MEASURED single-file output format (scripts/lib/sha256-field.sh
// cites where each was measured), with a TMPDIR whose path holds a word of 64 hex digits.
// The file hashed is under that TMPDIR, so the formats that print the path BEFORE the
// digest put the decoy word first: read as "the first 64-hex word", that decoy is the
// digest, the known-answer test fails, and the tool is wrongly refused.
const DECOY = `tmp ${'0'.repeat(64)} dir`;
const CHAIN = ['sha256sum', 'shasum', 'sha256', 'openssl', 'cksum', 'digest'];
const CHAIN_FORMATS = [
  ['sha256sum', 'sha256sum', `printf '%s  %s\\n' "$h" "$f"`],
  ['shasum -a 256', 'shasum', `printf '%s  %s\\n' "$h" "$f"`],
  ['sha256 -q', 'sha256', `printf '%s\\n' "$h"`],
  ['openssl dgst -sha256', 'openssl', `printf 'SHA2-256(%s)= %s\\n' "$f" "$h"`],
  ['cksum -a sha256', 'cksum', `printf 'SHA256 (%s) = %s\\n' "$f" "$h"`],
  ['digest sha256 (pkgsrc)', 'digest',
    `case $1 in -a) echo 'digest: illegal option -- a' >&2 ;; esac\nprintf 'SHA256 (%s) = %s\\n' "$f" "$h"`],
];
for (const [label, name, print] of CHAIN_FORMATS) {
  shTest(`\`${label}\` is read at its own field, not as the first 64-hex word (a path can hold one)`, () => {
    const d = mkdtemp();
    const bin = path.join(d, 'bin');
    const tmp = path.join(d, DECOY);
    fs.mkdirSync(bin, { recursive: true });
    fs.mkdirSync(tmp, { recursive: true });
    for (const broken of CHAIN) if (broken !== name) fakeExe(path.join(bin, broken), '#!/bin/sh\nexit 1\n');
    fakeExe(path.join(bin, name), `#!/bin/sh
for f in "$@"; do :; done
h=$(${NODE_SHA256} "$f") || exit 1
${print}
`);
    const { manifest: mf, base } = localPack(path.join(d, 'base'), { [hostTarget()]: FAKE_ENGINE(OK_TOKEN) });
    const r = sh([], {
      CLODE_CACHE: path.join(d, 'cache'),
      CLODE_RELEASE_BASE: base,
      CLODE_BOOTSTRAP_MANIFEST: mf,
      TMPDIR: tmp,
      PATH: `${bin}:${process.env.PATH}`,
    });
    assert.strictEqual(r.status, 0, `expected \`${label}\` to be picked up and to verify the engine, got ${r.status}: ${r.err}`);
  });
}

// A CLODE_SHA256 tool's format is not known, so it is read at its first word, else its
// last: a BSD-style "SHA256 (FILE) = HEX" tool works with the same decoy in FILE.
shTest('a CLODE_SHA256 tool is read at its first word, else its last', () => {
  const d = mkdtemp();
  const tmp = path.join(d, DECOY);
  fs.mkdirSync(tmp, { recursive: true });
  const tool = path.join(d, 'mysha');
  fakeExe(tool, `#!/bin/sh
h=$(${NODE_SHA256} "$1") || exit 1
printf 'SHA256 (%s) = %s\\n' "$1" "$h"
`);
  const { manifest: mf, base } = localPack(path.join(d, 'base'), { [hostTarget()]: FAKE_ENGINE(OK_TOKEN) });
  const r = sh([], {
    CLODE_CACHE: path.join(d, 'cache'),
    CLODE_RELEASE_BASE: base,
    CLODE_BOOTSTRAP_MANIFEST: mf,
    CLODE_SHA256: tool,
    TMPDIR: tmp,
  });
  assert.strictEqual(r.status, 0, `got ${r.status}: ${r.err}`);
});

// A Solaris guest's /usr/bin does not only lack hashers — its grep and tr are the
// LEGACY ones, and the digest extractor was written in terms of both. CI run
// 35537960554, job tjs-slow / leg (solaris-amd64): the guest printed
// `grep: illegal option -- E` FIVE times, once per hasher it actually has, and then
// reported all five as "(no 64-hex digest in its output)". Five tools, one broken
// extractor. `digest -a sha256` (added the commit before) was among the five. So the
// extraction must not depend on any external filter at all, and this case is the
// Solaris /usr/bin faithfully stood in for: grep with no -E, tr with no -c.
shTest('a legacy grep (no -E) and a legacy tr (no -c) cannot break digest extraction', () => {
  const d = mkdtemp();
  const bin = path.join(d, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const abs = (n) => execFileSync('sh', ['-c', `command -v ${n}`], { encoding: 'utf8' }).trim();
  const realGrep = abs('grep');
  const realTr = abs('tr');
  // Solaris's /usr/bin/grep: BRE only. `-E` is not "unsupported", it is an ERROR.
  fakeExe(path.join(bin, 'grep'), `#!/bin/sh
for a in "$@"; do
  case $a in
    -*E*) echo "grep: illegal option -- E" >&2
          echo "Usage: grep [-c|-l|-q] -bhinsvw pattern file . . ." >&2
          exit 2 ;;
  esac
done
exec "${realGrep}" "$@"
`);
  // Solaris's /usr/bin/tr: no complement ranges. `tr -c '0-9a-f' '\\n'` reads string1 as
  // the six literal characters 0 - 9 a - f, so it mangles rather than filters.
  fakeExe(path.join(bin, 'tr'), `#!/bin/sh
for a in "$@"; do
  case $a in -*c*) echo "tr: bad string" >&2; exit 2 ;; esac
done
exec "${realTr}" "$@"
`);
  const { manifest: mf, base } = localPack(path.join(d, 'base'), { [hostTarget()]: FAKE_ENGINE(OK_TOKEN) });
  const r = sh([], {
    CLODE_CACHE: path.join(d, 'cache'),
    CLODE_RELEASE_BASE: base,
    CLODE_BOOTSTRAP_MANIFEST: mf,
    PATH: `${bin}:${process.env.PATH}`,
  });
  assert.strictEqual(r.status, 0,
    `a box whose hashers all work must resolve even when grep/tr are the legacy ones, got ${r.status}: ${r.err}`);
});

// The diagnostic itself was the second half of that cost. "(no 64-hex digest in its
// output)" was printed for a tool that is NOT INSTALLED, for one that RAN AND FAILED,
// and for one that RAN AND PRINTED SOMETHING ELSE — three conditions with three
// different fixes, reported identically. It read as "five missing tools" and bought a
// whole CI cycle spent adding a sixth. One line per tool, but a line that DISTINGUISHES.
shTest('a hasher that fails says WHICH way it failed: missing / non-zero / unparseable', () => {
  const d = mkdtemp();
  const { manifest: mf, base } = localPack(path.join(d, 'base'), { [hostTarget()]: FAKE_ENGINE(OK_TOKEN) });
  const run = (tool) => sh([], {
    CLODE_CACHE: path.join(d, `cache-${path.basename(tool)}`),
    CLODE_RELEASE_BASE: base,
    CLODE_BOOTSTRAP_MANIFEST: mf,
    CLODE_SHA256: tool,
  });

  const missing = run(path.join(d, 'no-such-hasher-at-all'));
  assert.strictEqual(missing.status, 1, missing.err);
  assert.match(missing.err, /not found/i,
    'a tool that is not installed must SAY it is not installed, not "no 64-hex digest"');

  const angry = run(fakeExe(path.join(d, 'angry'), '#!/bin/sh\necho "angry: I cannot read that" >&2\nexit 7\n'));
  assert.strictEqual(angry.status, 1, angry.err);
  assert.match(angry.err, /exited 7/,
    'a tool that ran and failed must report its exit status');
  assert.match(angry.err, /angry: I cannot read that/,
    'and what it said, so the reader does not have to reproduce it');

  const chatty = run(fakeExe(path.join(d, 'chatty'), '#!/bin/sh\necho "MD5 (kat) = deadbeef"\n'));
  assert.strictEqual(chatty.status, 1, chatty.err);
  assert.match(chatty.err, /no 64-hex digest/,
    'a tool that ran fine but printed something else is the ONLY case that message fits');
  assert.match(chatty.err, /MD5 \(kat\) = deadbeef/,
    'and its actual output is the whole diagnostic value');

  const liar = run(fakeExe(path.join(d, 'liar2'), `#!/bin/sh\necho ${'a'.repeat(64)}\n`));
  assert.strictEqual(liar.status, 1, liar.err);
  assert.match(liar.err, /not the known answer/i,
    'a well-formed WRONG digest is a lying tool, not an unparseable one');

  // One line per tool is the constraint that keeps the report readable when six are
  // tried; a multi-line stub must not become a multi-line entry.
  const wordy = run(fakeExe(path.join(d, 'wordy'), '#!/bin/sh\nprintf "line one\\nline two\\nline three\\n"\n'));
  assert.strictEqual(wordy.status, 1, wordy.err);
  const entries = wordy.err.split('\n').filter((l) => l.includes(' -> '));
  assert.strictEqual(entries.length, 1, `expected one line for the one tool tried, got ${entries.length}`);
  assert.ok(!wordy.err.includes('line two'), 'the entry must be one line, so only the first is quoted');
});

// ---------------------------------------------------------------------------
// dash, when this box has one. The scar: shell discovery needs a shell BY NAME,
// and /bin/sh behaviours vary. A resolver that only ever ran under this Mac's sh
// would be untested for alpine's ash and for a minimal guest.
// ---------------------------------------------------------------------------

shTest('it behaves identically under dash', (t) => {
  let dash;
  try { dash = execFileSync('sh', ['-c', 'command -v dash'], { encoding: 'utf8' }).trim(); }
  catch { dash = ''; }
  if (!dash) return t.skip('no dash on this box (the POSIX floor is still asserted by the syntax check above)');
  const d = mkdtemp();
  const out = path.join(d, 'tjs-out');
  const want = fakeExe(path.join(out, process.platform === 'win32' ? 'tjs.exe' : 'tjs'));
  const r = sh(['--plan'], { CLODE_TJS_OUT: out, CLODE_CACHE: d }, dash);
  assert.strictEqual(r.status, 0, r.err);
  assert.strictEqual(r.out, `local ${want}`);
  const f = sh(['--plan'], { CLODE_CACHE: d, CLODE_BOOTSTRAP_TARGET: 'linux-brandnewarch' }, dash);
  assert.strictEqual(f.status, 3, f.err);
});

// ---------------------------------------------------------------------------
// The pin itself.
// ---------------------------------------------------------------------------

// The gate that keeps the skip above from spreading — "off win32 NO_POSIX_SH must be
// false, and /bin/sh must really work" — moved WITH the predicate into
// test/ci/posix-host.test.cjs when the wrapper tests needed the same one. It now asserts
// strictly more than the copy that lived here: both the `/bin/sh -c` spelling this file
// uses AND the direct-shebang-spawn spelling test/runtimes/tjs/build-tjs-boot.test.cjs uses.

test('the pinned manifest is a real schema-2 pack manifest, with a tag to fetch from', () => {
  const m = manifest();
  assert.strictEqual(m.schema, 2, 'schema 2 is what carries {offset,length} — schema 1 has no blob to range-fetch');
  assert.match(m.bootstrapTag, /^v\d/, 'the manifest must record the release tag its blob is published under');
  assert.ok(typeof m.blob === 'string' && m.blob.length > 0);
  assert.ok(Object.keys(m.targets).length >= 40, 'a pack that covers fewer targets than there are legs is a gap');
  for (const [name, t] of Object.entries(m.targets)) {
    assert.match(t.sha256, /^[0-9a-f]{64}$/, `${name}: no sha256 to verify against`);
    assert.ok(Number.isInteger(t.offset) && Number.isInteger(t.length) && t.length > 0, `${name}: unusable slice`);
  }
});
// ---------------------------------------------------------------------------
// The resolver's own knobs must be VISIBLE to the gate that classifies knobs.
// test/lib/env-inventory.cjs could not see `${CLODE_X}` at all until this landed, so a
// shell file under scripts/ could read the environment with nothing to notice — the
// same "population drifted with nothing to notice" this repo already paid for once, in
// a different syntax. If SH_READ is ever reverted, this goes red instead of the
// resolver going quietly unclassified.
// ---------------------------------------------------------------------------

test('every CLODE_* knob the resolver reads is seen by the env inventory', () => {
  const { indexEnvReads } = require('../lib/env-inventory.cjs');
  const { VERDICTS } = require('../lib/env-verdicts.cjs');
  const idx = indexEnvReads();
  const src = fs.readFileSync(SH, 'utf8');
  const read = [...new Set([...src.matchAll(/\$\{?(CLODE_[A-Z0-9_]+)/g)].map((m) => m[1]))].sort();
  assert.ok(read.length >= 8, `expected the resolver to read several knobs, saw ${read.length}`);
  const recorded = new Set(VERDICTS.map((v) => v.name));
  for (const name of read) {
    assert.ok(idx.get(name)?.prod.includes('scripts/build/bootstrap-engine.sh'),
      `${name}: the env inventory does not see scripts/build/bootstrap-engine.sh reading it — a `
      + 'shipped file whose knobs no gate can see is exactly the gate-that-cannot-fail '
      + 'class this repo keeps finding');
    assert.ok(recorded.has(name), `${name}: read by the resolver with no recorded verdict`);
  }
});
