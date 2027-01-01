'use strict';
// .github/actions/guest: the post-install check that every requested package's tool is
// really there. It used to stop at `command -v`, and CI run 44460009323's dragonflybsd
// leg went straight through it: node and cmake were ON PATH but the dynamic linker could
// not load them (`Shared object "libcrypto.so.17" not found` — the repo's packages were
// built against a newer openssl than the image had installed). The leg then died much
// later as a bare `Command failed: cmake`. This runs the REAL shell block from the action
// (extracted, not copied) against stub tools, so the check is exercised, not described.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { defineGuard, guardTests } = require('../guard.cjs');

const ACTION = path.join(__dirname, '../..', '.github/actions/guest/action.yml');

function verifyBlock() {
  const src = fs.readFileSync(ACTION, 'utf8');
  const start = src.indexOf('        if [ -n "$PKGS" ]; then\n          guest_missing=');
  const endMark = 'echo "guest: verified on PATH and runnable -> $PKGS"\n        fi\n';
  const end = src.indexOf(endMark, start);
  assert.ok(start > 0 && end > start, 'the verify block moved — this extractor is blind');
  return src.slice(start, end + endMark.length).split('\n').map((l) => l.replace(/^ {8}/, '')).join('\n');
}

function runWith(stubs, pkgs, runtimeTools = '') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guest-verify-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  for (const [name, body] of Object.entries(stubs)) {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  }
  const script = path.join(dir, 'verify.sh');
  fs.writeFileSync(script, `set -e\nPKGS="${pkgs}"\nGUEST_RUNTIME_TOOLS="${runtimeTools}"\n${verifyBlock()}\necho REACHED_THE_BUILD\n`);
  // /usr/bin:/bin for sed/printf only; none of the stubbed tool names live there on a
  // dev box or runner that matters (and if one did, the stub dir is FIRST). HOME is this throwaway directory: an env
  // built from nothing with no HOME makes anything that asks for it get the REAL home from the OS (suite-home-hermetic).
  return spawnSync('/bin/sh', [script], { encoding: 'utf8', env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir } });
}

// The guest action runs only inside Unix guests (its shell block is POSIX sh), and this harness runs it the same way:
// /bin/sh, '#!/bin/sh' stubs and a ':'-separated PATH. windows-latest has none of those (CI 44572930594: spawnSync
// '/bin/sh' fails, so stdout is undefined), and Git Bash would need every path translated: a different harness, not
// this one. Skipped there by name.
const UNIX_ONLY = { skip: process.platform === 'win32' && 'the guest action runs only in Unix guests; this harness needs /bin/sh, #!/bin/sh stubs and a POSIX PATH, which windows-latest lacks' };

const OK = 'echo "$0 1.0"';
const UNLOADABLE = 'echo \'Shared object "libcrypto.so.17" not found, required by "cmake"\' >&2; exit 1';

test('a tool that is on PATH but cannot run fails the package step, with its own error shown', UNIX_ONLY, () => {
  const r = runWith({ cmake: UNLOADABLE, gmake: OK }, 'cmake gmake');
  assert.notStrictEqual(r.status, 0, `an unloadable cmake passed the check:\n${r.stdout}${r.stderr}`);
  assert.ok(!r.stdout.includes('REACHED_THE_BUILD'), 'the build ran after an unloadable tool');
  assert.match(r.stderr, /guest: cmake --version: Shared object "libcrypto\.so\.17" not found/);
  assert.match(r.stderr, /on PATH but do NOT RUN.*cmake\(cmake\)/);
  assert.doesNotMatch(r.stderr, /gmake\(gmake\)/, 'a healthy tool was blamed');
});

test('runnable tools pass and the build proceeds', UNIX_ONLY, () => {
  const r = runWith({ cmake: OK, gmake: OK, node: OK }, 'cmake gmake node');
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /guest: verified on PATH and runnable -> cmake gmake node/);
  assert.match(r.stdout, /REACHED_THE_BUILD/);
});

test('a copyback tool the upgrade broke (rsync) fails the package step by name', UNIX_ONLY, () => {
  const r = runWith({ cmake: OK, rsync: UNLOADABLE.replace('cmake', 'rsync'), sudo: OK }, 'cmake', 'rsync sudo');
  assert.notStrictEqual(r.status, 0, `an unloadable rsync passed:\n${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /guest: rsync --version: Shared object/);
  assert.match(r.stderr, /do NOT RUN.*rsync\(guest-runtime\)/);
  const ok = runWith({ cmake: OK, rsync: OK, sudo: OK }, 'cmake', 'rsync sudo');
  assert.strictEqual(ok.status, 0, ok.stderr);
});

test('a versioned pkgsrc python (python313) is checked as python3.13, the name it installs', UNIX_ONLY, () => {
  // ci 44762976850: netbsd-arm64-cells' package step installed python313, and this check
  // looked for a `python313` command, which pkgsrc never installs, and failed the job.
  const ok = runWith({ 'python3.13': OK, gmake: OK }, 'python313 gmake');
  assert.strictEqual(ok.status, 0, ok.stderr);
  const missing = runWith({ gmake: OK }, 'python313 gmake');
  assert.notStrictEqual(missing.status, 0);
  assert.match(missing.stderr, /NOT on PATH: python3\.13\(python313\)/);
});

test('pkgsrc git-base (the netbsd legs\' package list) is checked as `git`', UNIX_ONLY, () => {
  // ci 44782406152: the (since removed) netbsd-arm64-cells job had no git, and tools-local died `spawnSync git ENOENT`
  assert.strictEqual(runWith({ git: OK }, 'git-base').status, 0);
  // (no missing half: a dev box has /usr/bin/git on the harness's PATH, which no stub dir can hide)
});

// ooce/library/libuv@1.51.0 (the omnios leg's hold): a library has no command, and a held version is not part of a name.
test('a held library is not looked for as a command, and a held tool is checked under its own name', UNIX_ONLY, () => {
  const r = runWith({ cmake: OK }, 'ooce/library/libuv@1.51.0 ooce/developer/cmake@4.5.1');
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /REACHED_THE_BUILD/);
});

// The omnios branch itself: each package installed on its own, and a held version checked once all are in, because a
// later package is free to upgrade what an earlier one installed.
function omniosInstall({ after }) {
  const src = fs.readFileSync(ACTION, 'utf8');
  const start = src.indexOf('          omnios)\n'), end = src.indexOf('        esac\n', start);
  assert.ok(start > 0 && end > start, 'the omnios branch moved — this extractor is blind');
  const branch = src.slice(src.indexOf('\n', start) + 1, end).replace(/;;\s*$/, '\n');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guest-omnios-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const stub = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  stub('sudo', 'exec "$@"');
  // `pkg list NAME@VERSION` exits 1 when that version is not what is installed
  stub('pkg', `if [ "$1" = install ]; then echo "$3" >>"$HOME/log"; else for a in "$@"; do [ "$a" != "ooce/library/libuv@${after}" ] || exit 0; done; exit 1; fi`);
  const script = path.join(dir, 'omnios.sh');
  fs.writeFileSync(script, `set -e\nPKGS="ooce/library/libuv@1.51.0 ooce/developer/cmake"\n${branch}\necho REACHED_THE_VERIFY\n`);
  const r = spawnSync('/bin/sh', [script], { encoding: 'utf8', env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir } });
  return { ...r, installed: fs.readFileSync(path.join(dir, 'log'), 'utf8').trim().split('\n') };
}
test('omnios: a held version is what is installed at the end, or the package step fails naming it', UNIX_ONLY, () => {
  const ok = omniosInstall({ after: '1.51.0' });
  assert.deepStrictEqual([ok.status, ok.installed], [0, ['ooce/library/libuv@1.51.0', 'ooce/developer/cmake']], ok.stderr);
  assert.match(ok.stdout, /REACHED_THE_VERIFY/);
  const moved = omniosInstall({ after: '1.53.0' });
  assert.notStrictEqual(moved.status, 0);
  assert.match(moved.stderr, /guest\(omnios\): held but not installed at that version: ooce\/library\/libuv@1\.51\.0/);
});

// The missing tool is a name no host has. It was cmake, which the harness PATH (/usr/bin) cannot hide on a box that
// has /usr/bin/cmake (the baude-dev container does since 2026-12-20, and the test failed there), the same trap the git
// test above notes. The control: the same name, stubbed in, passes, so the failure is the absence and nothing else.
const NO_HOST_HAS = 'clode-guest-verify-no-such-tool';
test('a missing tool is still reported as missing (the older half of the check)', UNIX_ONLY, () => {
  const r = runWith({ gmake: OK }, `${NO_HOST_HAS} gmake`);
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stderr, new RegExp(`NOT on PATH: ${NO_HOST_HAS}\\(${NO_HOST_HAS}\\)`));
  const control = runWith({ gmake: OK, [NO_HOST_HAS]: OK }, `${NO_HOST_HAS} gmake`);
  assert.strictEqual(control.status, 0, control.stderr);
});

// The cause half: pkg resolves an installed dependency by NAME, so install-only can
// leave the image's older openssl under packages built against a newer one.
function branchOf(yml, label, next) {
  const start = yml.indexOf(`          ${label})\n`);
  const end = start < 0 ? -1 : yml.indexOf(`          ${next})\n`, start);
  if (start < 0 || end < 0) return null;
  return yml.slice(start, end).split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
}

// Ruling (fix round 1): a FULL `pkg upgrade -y` before install, DRAGONFLY ONLY (freebsd
// was green and is not exposed), and the copyback tools the upgrade rewrites are checked.
function scanPkgUpgradeOrder({ yml }) {
  const dfly = branchOf(yml, 'dragonflybsd', 'openbsd');
  const fbsd = branchOf(yml, 'freebsd', 'dragonflybsd');
  if (dfly === null || fbsd === null) return { findings: [], examined: 0 };
  const findings = [];
  const up = dfly.indexOf('pkg upgrade -y\n');
  const inst = dfly.indexOf('pkg install -y $PKGS');
  if (inst < 0) findings.push('dragonflybsd branch no longer installs $PKGS');
  else if (up < 0 || up > inst) findings.push('dragonflybsd installs $PKGS without a FULL `pkg upgrade -y` first (repo/installed skew: run 44460009323)');
  if (/pkg upgrade/.test(fbsd)) findings.push('freebsd runs pkg upgrade: the ruling scopes it to dragonflybsd (freebsd was green)');
  if (!/GUEST_RUNTIME_TOOLS="[^"]*\brsync\b[^"]*"/.test(dfly) || !/GUEST_RUNTIME_TOOLS="[^"]*\bsudo\b[^"]*"/.test(dfly)) {
    findings.push('dragonflybsd upgrades but does not runnable-check rsync + sudo (the copyback tools)');
  }
  return { findings, examined: 4 };
}

const pkgUpgradeGuard = defineGuard({
  name: 'guest-pkg-upgrade-before-install',
  read: () => ({ yml: fs.readFileSync(ACTION, 'utf8') }),
  scan: scanPkgUpgradeOrder,
  floor: 4,
  control: () => ({
    yml: '          freebsd)\n'
      + '            sudo env ASSUME_ALWAYS_YES=YES pkg upgrade -y\n'
      + '          dragonflybsd)\n'
      + '            [ -z "$PKGS" ] || sudo env ASSUME_ALWAYS_YES=YES pkg install -y $PKGS ;;\n'
      + '          openbsd)\n',
  }),
});
guardTests(pkgUpgradeGuard);

// THE PACKAGE-STEP METER (run 44718991403: freebsd-amd64 spent 12 minutes in `pkg install`
// on a slow mirror, then died at its job timeout saying only "The operation was canceled").
// Runs the REAL block — meter preamble, the install case, the closing meter — with a stub
// `pkg` that drops a 2 MB download into a throwaway cache dir.
function meterBlock(platform, cacheDir) {
  const src = fs.readFileSync(ACTION, 'utf8');
  const start = src.indexOf('        # METER THE PACKAGE STEP.');
  const endMark = '        pkg_meter "done"\n';
  const end = src.indexOf(endMark, start);
  assert.ok(start > 0 && end > start, 'the package-step meter moved — this extractor is blind');
  return src.slice(start, end + endMark.length)
    .replaceAll('${{ inputs.platform }}', platform)
    .replaceAll('/var/cache/pkg', cacheDir)
    .split('\n').map((l) => l.replace(/^ {8}/, '')).join('\n');
}

function runMeter(pkgExit, { bootstrapped = true, downloads = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guest-meter-'));
  const bin = path.join(dir, 'bin');
  const cache = path.join(dir, 'cache');
  fs.mkdirSync(bin);
  const stub = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  stub('sudo', 'exec "$@"');
  stub('pkg', [
    'case "$1" in',
    `  -N) exit ${bootstrapped ? 0 : 1} ;;`,
    // An unbootstrapped pkg reads its bootstrap answer from stdin: model it as a hang.
    '  -vv) [ -f "$0.bootstrapped" ] || { read answer; exit 1; }; echo "Repositories:"; echo "  FreeBSD-ports: {"; echo \'    url             : "pkg+https://pkg.FreeBSD.org/${ABI}/quarterly",\' ;;',
    `  install) mkdir -p "${cache}/All"; ${downloads ? `dd if=/dev/zero of="${cache}/All/big.pkg" bs=1024 count=2048 2>/dev/null;` : ''} exit ${pkgExit} ;;`,
    'esac',
  ].join('\n'));
  if (bootstrapped) fs.writeFileSync(path.join(bin, 'pkg.bootstrapped'), '');
  const script = path.join(dir, 'meter.sh');
  fs.writeFileSync(script, `set -e\nPKGS="cmake"\nGUEST_RUNTIME_TOOLS=''\n${meterBlock('freebsd', cache)}\necho REACHED_THE_VERIFY\n`);
  const t0 = Date.now();
  // spawnSync closes stdin, so an unguarded bootstrap prompt reads EOF and the mirror comes
  // back unreported; the -N probe is what yields "not bootstrapped yet" (the assertion).
  const r = spawnSync('/bin/sh', [script], { encoding: 'utf8', env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir }, timeout: 30000 });
  return { ...r, ms: Date.now() - t0 };
}

test('the package step reports its duration, what it fetched, and the mirror', UNIX_ONLY, () => {
  const r = runMeter(0);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /guest: package step done after 0m\d+s; fetched 2 MB in 1 files into \S+cache; mirror: pkg\+https:\/\/pkg\.FreeBSD\.org\/\$\{ABI\}\/quarterly/);
  assert.match(r.stdout, /REACHED_THE_VERIFY/);
  // The heartbeat's sleep must not hold stdout open: spawnSync (like cpa's ssh) waits for
  // every writer, so a leaked `sleep 60` shows up as a ~60 s run.
  assert.ok(r.ms < 20000, `the meter held the step open for ${r.ms} ms`);
});

test('a failing install still reports what the package step did, with its exit status', UNIX_ONLY, () => {
  const r = runMeter(3);
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stdout, /guest: package step ended \(exit 3\) after 0m\d+s; fetched 2 MB in 1 files/);
  assert.doesNotMatch(r.stdout, /REACHED_THE_VERIFY/);
  assert.ok(r.ms < 20000, `the meter held the step open for ${r.ms} ms`);
});

test('an unbootstrapped pkg is probed with -N, never prompted (no stdin read)', UNIX_ONLY, () => {
  const r = runMeter(0, { bootstrapped: false });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /mirror: not read \(pkg not bootstrapped yet\)/);
  assert.ok(r.ms < 20000, `the mirror probe blocked for ${r.ms} ms`);
});

test('a successful install that cached nothing says the cache path is unverified, not "0 MB"', UNIX_ONLY, () => {
  const r = runMeter(0, { downloads: false });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /package step done after 0m\d+s; fetched 0 files in \S+: cache path unverified/);
  assert.doesNotMatch(r.stdout, /package step done[^\n]*0 MB in 0 files/);
});

// HAIKU PKGMAN RETRY (ci 44730690506: "*** Failed to download package libuv: Interrupted
// system call"). Runs the REAL vmactions `prepare:` block against a stub pkgman that
// plays a scripted sequence of outcomes, one per call, and a no-op sleep.
function haikuPrepare() {
  const src = fs.readFileSync(ACTION, 'utf8');
  const step = src.indexOf('uses: vmactions/haiku-vm@');
  const start = src.indexOf('        prepare: |\n', step);
  const end = src.indexOf('        run: |\n', start);
  assert.ok(step > 0 && start > step && end > start, 'the haiku prepare block moved — this extractor is blind');
  return src.slice(start + '        prepare: |\n'.length, end).split('\n')
    .filter((l) => !/^\s*#/.test(l)).map((l) => l.replace(/^ {10}/, '')).join('\n')
    .replaceAll('${{ inputs.packages }}', 'cmd:cmake nodejs20');
}

const HAIKU_OUTCOMES = {
  ok: 'echo "  100% libuv-1.52.1-1-x86_64.hpkg"; exit 0',
  eintr: 'echo "*** Failed to download package libuv: Interrupted system call"; exit 1',
  unavailable: 'echo "*** Failed to find a match for \\"nodejs20\\": Name not available"; exit 1',
};
function runHaiku(seq) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guest-haiku-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const calls = path.join(dir, 'calls');
  const body = ['n=$(( $(cat "' + calls + '" 2>/dev/null || echo 0) + 1 ))', `echo $n > "${calls}"`, 'case $n in']
    .concat(seq.map((o, i) => `  ${i + 1}) ${HAIKU_OUTCOMES[o]} ;;`), '  *) echo "stub: called too often"; exit 99 ;;', 'esac');
  fs.writeFileSync(path.join(bin, 'pkgman'), `#!/bin/sh\n${body.join('\n')}\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const script = path.join(dir, 'prepare.sh');
  fs.writeFileSync(script, `${haikuPrepare()}\necho REACHED_THE_RUN\n`);
  const r = spawnSync('/bin/sh', [script], { encoding: 'utf8', env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir } });
  return { ...r, calls: Number(fs.readFileSync(calls, 'utf8')) };
}

test('haiku: a transient download error is retried, logged with its attempt, and then passes', UNIX_ONLY, () => {
  const r = runHaiku(['eintr', 'ok']);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.strictEqual(r.calls, 2);
  assert.match(r.stdout, /guest\(haiku\): download failed on attempt 1 of 3 \(exit 1\): \*\*\* Failed to download package libuv: Interrupted system call/);
  assert.match(r.stdout, /REACHED_THE_RUN/);
});

test('haiku: three download failures fail the step, naming every attempt', UNIX_ONLY, () => {
  const r = runHaiku(['eintr', 'eintr', 'eintr']);
  assert.strictEqual(r.status, 1, r.stdout + r.stderr);
  assert.strictEqual(r.calls, 3, 'bounded: no fourth try');
  assert.match(r.stderr, /pkgman install FAILED after 3 download attempts/);
  for (const n of [1, 2, 3]) assert.match(r.stderr, new RegExp(`attempt ${n} \\(exit 1\\): \\*\\*\\* Failed to download package libuv`));
  assert.doesNotMatch(r.stdout, /REACHED_THE_RUN/);
});

test('haiku: a resolution error ("not available") fails at once, not retried', UNIX_ONLY, () => {
  const r = runHaiku(['unavailable', 'ok']);
  assert.strictEqual(r.status, 1, r.stdout + r.stderr);
  assert.strictEqual(r.calls, 1);
  assert.match(r.stderr, /not a download error, not retried[\s\S]*attempt 1 \(exit 1\): \*\*\* Failed to find a match for "nodejs20": Name not available/);
});

test('BSD baude release guests build and verify the embedded runtime during native bootstrap', () => {
  const root = path.join(__dirname, '../..');
  const script = fs.readFileSync(path.join(root, '.github/actions/build-leg/action.yml'), 'utf8');
  const at = script.indexOf('sh scripts/build-blink.sh "$CLODE_BLINK_BUNDLE"');
  assert.ok(at > 0, 'guest is missing its native Blink build');
  const blob = script.indexOf('./build.sh --only clode.blobulate', at);
  const check = script.indexOf('node scripts/ci/check-blink-bundle.cjs', at);
  assert.ok(blob > at && check > blob, 'verify the resulting builder after blobulation');
  const matrix = fs.readFileSync(path.join(root, 'scripts/tjs-legs.mjs'), 'utf8');
  for (const leg of ['netbsd-amd64', 'netbsd-arm64', 'openbsd-amd64']) {
    assert.ok(script.slice(0, at).split('case ').pop().includes(leg), leg);
    const pkgs = matrix.split("leg: '" + leg + "'").pop().split("'guest-packages': '")[1].split("'")[0].split(' ');
    for (const tool of ['curl', 'gmake']) assert.ok(pkgs.includes(tool), leg + ' needs ' + tool);
  }
});

test('NetBSD resolves the requested Node major before install and checks the actual executable', UNIX_ONLY, () => {
  const src = fs.readFileSync(ACTION, 'utf8');
  const start = src.indexOf('              sudo pkgin -y update');
  const end = src.indexOf('            } ;;', start);
  assert.ok(start > 0 && end > start);
  const block = src.slice(start, end);
  function trial(catalog, actual) {
    return spawnSync('/bin/sh', ['-ec', `
      PKGS='cmake nodejs-24.x bash'
      sudo() { shift; if [ "$1" = -y ]; then shift; fi; case "$1" in
        update) ;;
        avail) printf '%s\\n' "$CATALOG" ;;
        install) echo "$@" ;;
        *) exit 99 ;;
      esac; }
      node() { echo "$ACTUAL"; }
      ${block}
    `], { cwd: path.resolve(__dirname, '../..'), env: { PATH: '/usr/bin:/bin', CATALOG: catalog, ACTUAL: actual }, encoding: 'utf8' });
  }
  const catalog = 'nodejs-26.15.1  New\nnodejs-24.22.1nb1  LTS';
  const r = trial(catalog, 'v24.22.1');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /install cmake nodejs-24\.22\.1nb1 bash/);
  assert.notEqual(trial(catalog, 'v26.15.1').status, 0);
  assert.notEqual(trial('nodejs-26.15.1  New', 'v24.22.1').status, 0);
});

test('the NetBSD closure probe asks pkgin to plan the same Node major without installing', UNIX_ONLY, () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../../scripts/ci/guest-pkg-closure.sh'), 'utf8');
  const start = source.indexOf('    for pkg do');
  const end = source.indexOf('    printf', start);
  assert.ok(start > 0 && end > start);
  const r = spawnSync('/bin/sh', ['-ec', `
    as_root() { test "$*" = 'pkgin avail' && echo nodejs-24.24.0; }
    run_capture() { echo "$*"; }
    ${source.slice(start, end)}
  `, path.resolve(__dirname, '../../scripts/ci/guest-pkg-closure.sh'), 'cmake', 'nodejs-24.x', 'bash'], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stdout.trim(), 'as_root pkgin -n install cmake nodejs-24.24.0 bash');
});
