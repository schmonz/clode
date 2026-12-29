'use strict';
// blink-build.test.cjs — scripts/build-blink.sh builds the pinned, patched Blink and extracts the pinned musl loader;
// the built blink must run a static x86-64 ELF (plain and under -m), serve eventfd2 (patch 0002), map more
// file-or-shared pages under -m than the host's map count allows (patch 0003), exit with the guest's status while
// another thread is blocked (patch 0006), zero or reload pages on madvise(MADV_DONTNEED) (patch 0007; where the host's
// own keeps private writes, NetBSD and OpenBSD, patch 0018 by 0027's probe, also after a fork, with over 10000
// mappings, after a split, and stopping where it cannot), keep a JIT'd movsd store at the end of a page (patch 0008),
// keep a thread's JIT code alive while the JIT is exhausted (patch 0009), run a RIP-relative minsd and
// negative-immediate add carries right on an aarch64 host (patches 0011, 0012), have a JIT on NetBSD that runs and
// survives block retirement (patches 0013, 0014), install staged JIT paths under the lock that retires blocks (patch
// 0015), give the guest epoll and eventfd2 on a host without epoll (patches 0016, 0017), deliver a signal that ppoll or
// pselect6 held on the way out (patch 0020), keep file and shared mappings right while giving their host
// munmap/mprotect calls one run of pages at a time (patch 0021), leave a foreign OS's programs (a NetBSD or FreeBSD ABI
// note) to the host and still emulate Linux and Cosmopolitan ones (patch 0022), give the guest eventfd2 with Linux's
// semantics on a host without eventfd() (patch 0024), put the JIT's memory where its code reaches Blink's and say so
// when it cannot (patch 0025), link Blink's code readable for the JIT to copy (patch 0026), answer readlink of its own
// /proc/self/fd/N without a host /proc (patch 0028), take preadv2's and pwritev2's flags from their sixth argument and
// answer flags it cannot honor with EOPNOTSUPP (patch 0029), take a path /proc/self/fd/N/REST as REST under fd N's
// directory where the host's /proc does not (patch 0030), end uname's release with the real host's name (patch 0031),
// run a signal handler that a blocking call took under the thread's own host mask, so it can wait for a signal (patch
// 0032), end such a handler at its own rt_sigreturn, not at that of a handler nested in it, or as soon as the guest
// jumps out of it (patch 0033), save the mask from before such a call in the handler's frame (patch 0034), nest an
// SA_ONSTACK handler below one already on the alternate stack (patch 0035), and its build log must show what patch
// 0001 lets through.
// The tests of a quarter-size JIT build a second Blink, or take BLINK_BUILT_QUARTER (see setupQuarter); the test of a
// 4 GB JIT builds a third, or takes BLINK_BUILT_HUGEJIT; the test of the eventfd emulation forced on (patch 0024)
// builds a fourth, or takes BLINK_BUILT_EVENTFD_EMU.
// Runs on Linux x64 and arm64, NetBSD x64 and arm64 and OpenBSD x64 hosts alike (Blink is built for the host; the
// x86-64 guests are built with the cross compiler of test/baude-guest.cjs off x64, or prebuilt: BAUDE_GUESTS). It
// fetches the pinned Blink commit and the Alpine apk, so it is an online test: it skips under CLODE_OFFLINE=1 unless
// BLINK_BUILT names an already-built OUTDIR (the output of build-blink.sh), which skips the build and the network.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { hostWhy, compileGuest } = require('./baude-guest.cjs');
const { fixtureArgs } = require('./baude-fixtures.cjs');

const REPO = path.resolve(__dirname, '..');
const SCRIPT = path.join(REPO, 'scripts', 'build-blink.sh');

function why() {
  const host = hostWhy();
  if (host) return host;
  if (!process.env.BLINK_BUILT && process.env.CLODE_OFFLINE === '1') {
    return 'CLODE_OFFLINE=1 — the build fetches Blink and the musl apk; run with `node test/run.mjs --online`, '
      + 'or set BLINK_BUILT to an already-built OUTDIR';
  }
  return null;
}

let ctx = null;
// Builds the fixture `name` (test/baude-fixtures.cjs) to `out`: compiled here, or taken from $BAUDE_GUESTS.
function guest(name, out) {
  compileGuest(fixtureArgs(name, out), { name });
}

function setup() {
  if (ctx) return ctx;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clode-blink-build-'));
  process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
  let out = process.env.BLINK_BUILT;
  if (!out) {
    out = path.join(tmp, 'b');
    // The build's own output goes to OUTDIR/make.log; what reaches here is a line per patch, but a failure tails the
    // logs, so leave room for them rather than die of ENOBUFS at the default 1 MiB.
    const r = spawnSync('/bin/sh', [SCRIPT, out], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    assert.strictEqual(r.status, 0, `build-blink.sh exited ${r.status}:\n${r.stdout}\n${r.stderr}`);
  }
  // The fixtures are built here, not committed as binaries: only their sources are tracked (test/baude-fixtures.cjs).
  const hello = path.join(tmp, 'hello-x64-static');
  guest('hello-static', hello);
  ctx = { out, hello, tmp };
  return ctx;
}

// Every Blink run here logs to blink.log in the temp dir and starts there: without BLINK_LOG_FILENAME (or -L) Blink
// writes blink.log into its cwd. MEASURED 2026-12-20 on NetBSD (report-t18): a run from a scratch dir left a blink.log
// there, logging the hello and cpuid runs (one "missing syscall 0x122").
// BLINK_TEST_SLOW: on a slow host, how many times longer a run may take before it counts as hung (default 1).
function blinkOpts(c, timeout = 60000) {
  const env = { ...process.env, BLINK_LOG_FILENAME: path.join(c.tmp, 'blink.log') };
  return { encoding: 'utf8', timeout: timeout * Number(process.env.BLINK_TEST_SLOW || 1), cwd: c.tmp, env };
}

function run(c, args) {
  return spawnSync(path.join(c.out, 'blink'), args, blinkOpts(c));
}

test('blink-builds-and-runs', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  for (const args of [[c.hello], ['-m', c.hello]]) {
    const r = run(c, args);
    assert.strictEqual(r.status, 0, `blink ${args.join(' ')} exited ${r.status}: ${r.stderr}`);
    assert.strictEqual(r.stdout, 'hello\n');
  }
});

test('eventfd2-works', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const r = run(c, [c.hello, 'efd']);
  assert.strictEqual(r.status, 0, `exited ${r.status}: ${r.stdout}${r.stderr}`);
  assert.strictEqual(r.stdout, 'efd ok\n');
});

test('avx-and-avx2-hidden-by-default (patch 0004)', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  // The patched default is the same as -d avx -d avx2; the unpatched build would not mention them as hidden.
  // Observable proof: cpuid leaf 7 ebx bit 5 (avx2) and leaf 1 ecx bit 28 (avx) read 0 in the guest.
  const bin = path.join(path.dirname(c.hello), 'cpuid-x64-static');
  guest('cpuid-static', bin);
  const r = run(c, [bin]);
  assert.strictEqual(r.stdout, '0', `avx2 bit + 2*avx bit should both be 0, got ${JSON.stringify(r.stdout)} ${r.stderr}`);
});

test('license files sit beside the artifacts', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  assert.ok(fs.existsSync(path.join(c.out, 'LICENSE.blink')));
  assert.ok(fs.existsSync(path.join(c.out, 'musl', 'LICENSE.musl')));
  assert.ok(fs.existsSync(path.join(c.out, 'musl', 'lib', 'ld-musl-x86_64.so.1')));
});

// Patch 0001 is build-only: Blink's builtin.h makes -Wframe-larger-than=16384 an error, and with gcc 13 blink/open.c's
// frame is over it. MEASURED 2026-12-19 (gcc 13.3.0, Ubuntu 24.04, build-blink.sh with 0001 removed): the build fails
// with "blink/open.c:163:1: error: the frame size of 16416 bytes is larger than 16384 bytes
// [-Werror=frame-larger-than=]". So the patched build's log must show that same frame as a warning; if it does not, the
// patch no longer matters (or the compiler stopped warning) and this test says so.
// MEASURED 2026-12-20 on NetBSD 11 arm64 (gcc nb1 20260119 12.5.0, report-t2-diag.txt): the build's make.log has no
// frame warning at all, so there patch 0001 has nothing to prove; the size of open.c's frame there is UNKNOWN. (The
// compile line carries no -Wframe-larger-than flag on Linux either: builtin.h's pragma sets it, so the command line
// cannot be the precondition.) Only NetBSD's gcc is excused, so on Linux a missing warning still fails.
// The pragma is gcc's alone: builtin.h sets it under `#if defined(__GNUC__) && !defined(__llvm__)`, so clang never sees
// it, and an oversized frame is neither an error nor a warning there; 0001 changes nothing a clang build does.
// MEASURED 2026-12-22 on OpenBSD 8.0 amd64 (cc is "OpenBSD clang version 22.1.6", report-t2e4c-ob-amd64.txt): the
// build's make.log has no frame diagnostic of any kind ("frame size", "stack frame size", "-Wframe-larger-than"), and
// the build succeeds. So for a clang build the test asserts that: no frame diagnostic at all, and a built blink.
const FRAME_WARNING = /warning: the frame size of \d+ bytes is larger than 16384 bytes \[-Wframe-larger-than=\]/;
const FRAME_ANY = /frame size|frame-larger-than/;
// The compiler that built Blink, as its compile lines name it (configure's BUILD_TOOLCHAIN).
function frameCompiler(text) {
  const m = /-DBUILD_TOOLCHAIN="\\"([^"\\]*)/.exec(text);
  if (!m) return null;
  return /\bclang\b/.test(m[1]) ? 'clang' : 'other';
}
function frameWhy(text, platform = process.platform) {
  if (platform === 'netbsd' && frameCompiler(text) !== 'clang' && !FRAME_WARNING.test(text)) {
    return 'this NetBSD gcc reports no oversized frame for blink/open.c in make.log (measured), '
      + '0001 has nothing to prove here';
  }
  return null;
}

test('patch 0001: only a NetBSD gcc may lack the frame warning; a clang build has no frame pragma', () => {
  const warned = 'blink/open.c:163:1: warning: the frame size of 16416 bytes is larger than 16384 bytes '
    + '[-Wframe-larger-than=]';
  assert.strictEqual(frameWhy('cc -c blink/open.c\n', 'netbsd') !== null, true);
  assert.strictEqual(frameWhy('cc -c blink/open.c\n', 'linux'), null, 'linux: no excuse, the assertion runs and fails');
  assert.strictEqual(frameWhy(warned, 'netbsd'), null);
  const clang = 'cc -DBUILD_TOOLCHAIN="\\"OpenBSD clang version 22.1.6\\"" -c blink/blink.c\n';
  const gcc = 'cc -DBUILD_TOOLCHAIN="\\"cc (Ubuntu 13.3.0-6ubuntu2~24.04) 13.3.0\\"" -c blink/blink.c\n';
  assert.strictEqual(frameCompiler(clang), 'clang');
  assert.strictEqual(frameCompiler(gcc), 'other');
  assert.strictEqual(frameCompiler('cc -c blink/blink.c\n'), null);
});

test('patch 0001: the oversized frame is a warning in the build log, not an error', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const log = path.join(c.out, 'make.log');
  if (!fs.existsSync(log)) return t.skip(`${log} is missing: BLINK_BUILT names a build older than make.log`);
  const text = fs.readFileSync(log, 'utf8');
  assert.doesNotMatch(text, /-Werror=frame-larger-than/);
  if (frameCompiler(text) === 'clang') {
    // builtin.h's frame pragma is gcc's alone: a clang build has no frame diagnostic, and builds
    assert.doesNotMatch(text, FRAME_ANY);
    assert.ok(fs.existsSync(path.join(c.out, 'blink')));
    return;
  }
  const why0 = frameWhy(text);
  if (why0) return t.skip(why0);
  assert.match(text, FRAME_WARNING);
});

// Patch 0003: under -m, Blink maps each page of a file-backed or shared mapping with its own host mmap, so a guest
// mapping larger than vm.max_map_count pages exhausts the host's map count (Claude's ~324 MB binary is such a mapping).
// The patch backs a large one with one host mmap. The guest here maps (max_map_count + 4096) pages MAP_SHARED|
// MAP_ANONYMOUS (shared, so it takes that path, without needing a file), touches both ends and prints "mapped".
// Control: the size is asserted to exceed the host's limit, so the test cannot pass by being too small.
test('patch 0003: a shared mapping larger than vm.max_map_count pages works under -m', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  // vm.max_map_count is Linux's: a host without it (NetBSD) has no such limit for the patch to work around.
  if (!fs.existsSync('/proc/sys/vm/max_map_count')) return t.skip('this host has no /proc/sys/vm/max_map_count');
  const limit = Number(fs.readFileSync('/proc/sys/vm/max_map_count', 'utf8'));
  if (!(limit > 0) || limit > 1 << 20) return t.skip(`vm.max_map_count is ${limit}; a mapping past it is too large`);
  const size = (limit + 4096) * 4096;
  assert.ok(size / 4096 > limit, 'the mapping has more pages than the host allows maps');
  const bin = path.join(path.dirname(c.hello), 'bigmap-x64-static');
  guest('bigmap-static', bin);
  const r = run(c, ['-m', bin, String(size)]);
  assert.strictEqual(r.status, 0, `exited ${r.status} (signal ${r.signal}): ${r.stdout}${r.stderr.slice(0, 500)}`);
  assert.strictEqual(r.stdout, 'mapped\n');
});

// Patch 0006: exit_group with another thread blocked in a host call. Blink tells each other thread to stop with SIGSYS;
// the EINTR it got was taken as "no guest signal, restart the call", so a thread in read() of an idle pipe,
// epoll_wait() or pause() blocked again until the 2 s kill deadline, and was then SIGKILLed, which kills the whole
// process: the parent saw 137, not the guest's status. MEASURED 2026-12-19 on the unpatched build: each of the three
// exited 137 after 2.2 s; real Claude Code 2.1.353 under baude exited 137 for `-p hi`, `doctor` and `mcp list`, whose
// native exits are 1, 0 and 0. The guest (static, glibc, pthreads) blocks a thread one of those ways, then exit(3).
test('patch 0006: exit_group returns the guest\'s status at once while another thread is blocked', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = path.join(path.dirname(c.hello), 'blocked-x64-static');
  try { guest('blocked-static', bin); } catch (e) {
    if (e.staticLibcMissing) return t.skip(`no static libc to link with: ${e.message}`);
    throw e;
  }
  for (const [how, what] of [['0', 'read'], ['1', 'epoll_wait'], ['2', 'pause']]) {
    const t0 = process.hrtime.bigint();
    const r = spawnSync(path.join(c.out, 'blink'), ['-m', bin, how], blinkOpts(c));
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    assert.strictEqual(r.status, 3, `${what}: exited ${r.status} (signal ${r.signal}) ${r.stderr}`);
    assert.ok(ms < 1500, `${what}: took ${Math.round(ms)} ms, i.e. waited out the kill deadline`);
  }
});

// Builds the static glibc guest `name` (test/baude-fixtures.cjs), or returns null when the host has no static libc.
function buildStatic(t, c, name) {
  const bin = path.join(path.dirname(c.hello), `${name}-x64-static`);
  try { guest(`${name}-static`, bin); } catch (e) {
    if (e.staticLibcMissing) { t.skip(`no static libc to link with: ${e.message}`); return null; }
    throw e;
  }
  return bin;
}

function runGuest(c, args) {
  return spawnSync(path.join(c.out, 'blink'), args, blinkOpts(c));
}

// Patch 0027: whether this Blink was configured for a host whose madvise(MADV_DONTNEED) keeps what was written to a
// private file page (configure's dontneed_keeps_writes probe, as OUTDIR/configure.log records it), so that patch
// 0018's own discard and no linear memory are compiled in; null for a build older than configure.log.
function dontneedKeepsWrites(c) {
  const log = path.join(c.out, 'configure.log');
  if (!fs.existsSync(log)) return null;
  const m = /checking for madvise\(MADV_DONTNEED\) keeping private writes\.\.\.\s+(yes|no)/
    .exec(fs.readFileSync(log, 'utf8'));
  return m ? m[1] === 'yes' : null;
}

// Patch 0027: 0018's path was NetBSD's by name; it is now the probe's. Linux's DONTNEED discards a written private file
// page, NetBSD's and OpenBSD's keep it and their MADV_FREE drops it. MEASURED natively with the probe's own program:
// linux-x64 exits 1 (discarded), NetBSD 11.1 amd64 and OpenBSD 8.0 amd64 exit 0 (report-t2e4c-*.txt); so the probe says
// no on Linux, yes on the BSDs. A host the probe misjudges would fail the 0007 and 0018 tests below, not this one.
test('patch 0027: configure finds the hosts whose madvise(MADV_DONTNEED) keeps private writes', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const keeps = dontneedKeepsWrites(c);
  if (keeps === null) return t.skip('BLINK_BUILT names a build older than configure.log');
  assert.strictEqual(keeps, ['netbsd', 'openbsd'].includes(process.platform), `configure says ${keeps}`);
});

// Patch 0007: Blink a46517e answered madvise(MADV_DONTNEED) with 0 and did nothing, so the guest read its stale
// bytes where Linux gives zeros (private anonymous) or the file again (private file); a shared page keeps its bytes
// on both. MEASURED 2026-12-20 without 0007: "anon-private-advised: byte 0 is 0xab, want 0" and "file-private: byte
// 0 is 0x58, want 0x46", under -m and in linear mode; native Linux prints ok for all five. In Claude Code under
// baude the stale bytes were the segv-raise-setjmp and bun-panic-connecting-socket crashes (docs/baude-reliability.md).
// NetBSD needs patch 0018: its host madvise(MADV_DONTNEED) keeps a written MAP_PRIVATE page ("DONTNEED file private
// ... page0[0]=0x58 want 0x46 DIFFERS", report-0018), and Blink has no linear memory there, so a private file page
// takes that host call. MEASURED 2026-12-20 on NetBSD 11.0_RC2 arm64 with 0001-0012: "file-private: byte 0 is 0x58,
// want 0x46"; with 0018 this test passes. OpenBSD keeps the page too: MEASURED 2026-12-22 on OpenBSD 8.0 amd64 with
// 0001-0026 (0018 then NetBSD's by name), "file-private: byte 0 is 0x58, want 0x46"; with 0027 (0018 by probe) it passes.
test('patch 0007: madvise(MADV_DONTNEED) zeroes private anonymous pages and reloads private file pages', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = buildStatic(t, c, 'dontneed');
  if (!bin) return;
  const want = ['anon-private-advised', 'anon-private-before', 'anon-private-after', 'anon-shared', 'file-private']
    .map((w) => `${w}: ok\n`).join('');
  for (const args of [['-m', bin], ['-m', '-j', bin], [bin], ['-j', bin]]) {
    const r = runGuest(c, args);
    assert.strictEqual(r.stdout, want, `${args.join(' ')}: ${r.stdout}${r.stderr}`);
    assert.strictEqual(r.status, 0, `${args.join(' ')}: exited ${r.status} (signal ${r.signal})`);
  }
});

// Patch 0007, fix round 1: madvise(MADV_DONTNEED) touches only pages the guest's page table maps, in both modes, and
// resets JIT paths in linear mode too. Like Linux (measured natively: the lines below), a hole is skipped and the
// call fails with ENOMEM. MEASURED 2026-12-20 with 0007's first version: in linear mode Blink itself died of SIGSEGV
// (it passed the whole range, never mapped by the guest, to the host madvise(); in linear mode those host addresses
// can be Blink's own memory);
// under -m it printed "hole: rc=0" and "unmapped: rc=0".
// NetBSD needs patch 0018 for "jit-reset" (both runs are non-linear there): MEASURED 2026-12-20 on NetBSD 11.0_RC2
// arm64 with 0001-0012, "jit-reset: got 42, want 7" (the host kept the guest's patched code); the hole and unmapped
// lines were already as above.
test('patch 0007: madvise(MADV_DONTNEED) follows the guest page table in linear mode too, and resets JIT paths', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = buildStatic(t, c, 'dnlinear');
  if (!bin) return;
  const want = 'jit-reset: ok\nhole: rc=-1 errno=ENOMEM first=0 last=0\nunmapped: rc=-1 errno=ENOMEM\nalive\n';
  for (const args of [['-m', bin], ['-m', '-j', bin], [bin], ['-j', bin]]) {
    const r = runGuest(c, args);
    assert.strictEqual(r.status, 0, `${args.join(' ')}: exited ${r.status} (signal ${r.signal}): ${r.stdout}${r.stderr.slice(0, 2000)}`);
    assert.strictEqual(r.stdout, want, args.join(' '));
  }
});

// Patch 0018: madvise(MADV_DONTNEED) after a guest fork. Blink's guest fork is a host fork, so a written private
// page is shared copy-on-write with the other process until one side writes. On NetBSD the host MADV_FREE keeps such a
// page and returns 0 (MEASURED 2026-12-20, report-t18m: "b  file: CHILD no write, FREE  madvise rc=0 ... want=0x46
// KEPT" and "b  file: PARENT, child alive, FREE ... KEPT"), and 0018's first version (67926fa6) relied on it: MEASURED
// 2026-12-21 on NetBSD 11 arm64 with it (report-t18b), "file child-no-write: child: byte 0 is 0x50, want 0x46" and the
// same for parent-child-alive and both read-only cases; with 0018 as it is now, all ok. Linux
// (native and under Blink, whose private file pages take the host's own madvise there) prints ok everywhere, with
// or without 0018. The anonymous lines and the shared lines are guards: 0007 zeroes a private anonymous page itself,
// and a shared page must keep its bytes.
const DNFORK = [
  'file child-no-write: child', 'file child-no-write: child rewrites', 'file child-no-write: parent keeps',
  'file child-wrote: child', 'file child-wrote: child rewrites', 'file child-wrote: parent keeps',
  'file read-only child-no-write: child', 'file read-only child-no-write: parent keeps',
  'file parent-child-alive: parent', 'file parent-child-alive: parent rewrites', 'file parent-child-alive: child keeps',
  'file parent-wrote-child-alive: parent', 'file parent-wrote-child-alive: parent rewrites',
  'file parent-wrote-child-alive: child keeps',
  'file read-only parent-child-alive: parent', 'file read-only parent-child-alive: child keeps',
  'file parent-child-exited: parent',
  'anon child-no-write: child', 'anon child-no-write: child rewrites', 'anon child-no-write: parent keeps',
  'anon child-wrote: child', 'anon child-wrote: child rewrites', 'anon child-wrote: parent keeps',
  'anon parent-child-alive: parent', 'anon parent-child-alive: parent rewrites', 'anon parent-child-alive: child keeps',
  'anon parent-wrote-child-alive: parent', 'anon parent-wrote-child-alive: parent rewrites',
  'anon parent-wrote-child-alive: child keeps',
  'anon parent-child-exited: parent',
  'shared-file: child', 'shared-file: parent', 'shared-anon: child', 'shared-anon: parent',
];
test('patch 0018: madvise(MADV_DONTNEED) after a fork drops private pages in parent and child, and keeps shared '
  + 'ones', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = buildStatic(t, c, 'dnfork');
  if (!bin) return;
  for (const args of [['-m', bin], ['-m', '-j', bin], [bin], ['-j', bin]]) {
    const r = runGuest(c, args);
    // The lines of a parent and its child interleave, so compare them as a set.
    const got = r.stdout.split('\n').filter(Boolean).sort();
    const want = [...DNFORK.map((w) => `${w}: ok`), 'done'].sort();
    assert.deepStrictEqual(got, want, `${args.join(' ')}: ${r.stdout}${r.stderr.slice(0, 2000)}`);
    assert.strictEqual(r.status, 0, `${args.join(' ')}: exited ${r.status} (signal ${r.signal})`);
  }
});

// Patch 0018: DONTNEED with a host map past NetBSD's sysctl vm.proc.map limit. 0018's first version read that map
// on each DONTNEED of a written private file page. MEASURED 2026-12-20 on NetBSD 11 arm64 (report-t18m): any buffer
// over ~10 MiB is E2BIG ("largest buffer accepted (not E2BIG): ~10485687 bytes (9295 entries)"), so past ~9295 entries
// no read works, and that version's unassert() would abort Blink. 12000 guest mappings are 12000 host mmaps under
// -m. MEASURED 2026-12-21 on NetBSD (report-t18b): that version died in 0.08 s, "assertion failed: !HostDontNeed(...)
// (E2BIG)", SIGABRT; this one prints both lines in 0.78 s.
// Linux passes with or without 0018.
test('patch 0018: madvise(MADV_DONTNEED) works with more than 10000 file mappings', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = buildStatic(t, c, 'dnmany');
  if (!bin) return;
  for (const args of [['-m', bin, '12000'], ['-m', '-j', bin, '12000'], [bin, '12000'], ['-j', bin, '12000']]) {
    const r = runGuest(c, args);
    assert.strictEqual(r.status, 0,
      `${args.join(' ')}: exited ${r.status} (signal ${r.signal}): ${r.stdout}${r.stderr.slice(0, 2000)}`);
    assert.strictEqual(r.stdout, 'one: ok\nall: ok 12000\n', args.join(' '));
  }
});

// Patch 0018: DONTNEED of a private file page the guest read, whose file was then truncated below it. Linux returns 0
// (the page has no private copy), and a later read of it gets SIGBUS. 0018's second version (818f8afd) loaded and
// stored byte 0 of the page itself to break copy-on-write sharing; past the file's end that load raised SIGBUS inside
// Blink with mmap_lock held, so the guest got SIGBUS from madvise() and Blink then hung on the lock. MEASURED
// 2026-12-21 on linux-x64 with that code switched on (a scratch build): "read-write: madvise raised signal 7", then
// no further output until killed. Native Linux and stock Linux Blink (whose file pages take the host's own madvise)
// print the lines below. Killed with SIGKILL on timeout: a Blink stuck on its own lock does not die of SIGTERM.
// NetBSD keeps an already-faulted page readable after ftruncate(), with or without madvise: MEASURED 2026-12-21 on
// NetBSD 11 arm64, dntrunc compiled natively (report-t18c): "read-write: madvise rc=0 errno=0", "read-write: below eof
// ok", "read-write: past eof read 0, want SIGBUS" (the same for read-only and with the madvise left out), where native
// Linux prints "past eof SIGBUS". Blink matches its host there, so on NetBSD that line is "read 0" and the guest exits
// 1; everything else (rc 0, the bytes below EOF, no hang) is asserted everywhere. The RED above could not be shown on
// NetBSD: the host never faults on that page, and 818f8afd printed the same lines there. NetBSD 11.1 amd64 prints the
// same natively, but there 0018's read() from its pipe into the cut-off page gives EINVAL, not EFAULT, which 0018
// first took for a host failure: "read-write: madvise rc=-1 errno=22" under Blink. MEASURED 2026-12-21 (plan 2d Task
// 4, t2d4); 0018 as amended takes either.
test('patch 0018: madvise(MADV_DONTNEED) of a private file page past a truncated file\'s end returns 0', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = buildStatic(t, c, 'dntrunc');
  if (!bin) return;
  const netbsd = process.platform === 'netbsd';
  const past = netbsd ? 'past eof read 0, want SIGBUS' : 'past eof SIGBUS';
  const want = ['read-write', 'read-only'].map((w) => `${w}: madvise rc=0 errno=0\n${w}: below eof ok\n${w}: ${past}\n`)
    .join('') + 'alive\n';
  for (const args of [['-m', bin], ['-m', '-j', bin], [bin], ['-j', bin]]) {
    const r = spawnSync(path.join(c.out, 'blink'), args, { ...blinkOpts(c, 30000), killSignal: 'SIGKILL' });
    assert.strictEqual(r.stdout, want,
      `${args.join(' ')}: exited ${r.status} (signal ${r.signal}): ${r.stderr.slice(0, 2000)}`);
    // the guest exits 1 for the "read 0" line alone
    assert.strictEqual(r.status, netbsd ? 1 : 0, `${args.join(' ')}: exited ${r.status} (signal ${r.signal})`);
  }
});

// Patch 0018: a DONTNEED that fails partway. 0018 on NetBSD needs a host pipe for a private file page; with no fd
// free it cannot discard that page. Linux stops at the first mapping it refuses and returns EINVAL for it (an mlock()ed
// page), and skips holes, returning ENOMEM at the end: MEASURED 2026-12-21 natively on linux-x64 (kernel 5.15), madvise
// over [anon][x][anon], "hole rc=-1 errno=12 first=zeroed mid=hole last=zeroed", "mlocked rc=-1 errno=22
// first=zeroed mid=kept last=kept". 0018 as first committed went on past the failure and returned EAGAIN, which Linux
// never gives there and which WebKit's SYSCALL() retries forever. MEASURED 2026-12-21 on linux-x64 with 0018's NetBSD
// code switched on (a scratch build, MADV_FREE swapped for MADV_DONTNEED), -m: that version "no-fds: rc=-1
// errno=EAGAIN first=zeroed file=kept last=zeroed", this one "no-fds: rc=-1 errno=EINVAL first=zeroed file=kept
// last=kept". Linux, native and under Blink (its madvise needs no fd), discards all three both times. The fixture caps
// its fd limit at 4096, but under Blink that limit is the guest's alone: Blink keeps RLIMIT_NOFILE itself and never
// passes a guest setrlimit() to the host (syscall.c IsSupportedResourceLimit(), SetResourceLimit(); open.c and pipe.c
// check GetFileDescriptorLimit()). So on NetBSD the guest exhausts the host's fds only while the host's limit is at
// most 4096 (node raises its soft limit to the hard one, 3404 on the NetBSD VM: t2c3).
test('patch 0018: madvise(MADV_DONTNEED) stops at a private file page it cannot discard, as Linux stops', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = buildStatic(t, c, 'dnstop');
  if (!bin) return;
  // A build older than configure.log is older than 0027 (they came in one commit, 64659d8a), so 0018's own discard is
  // in it on NetBSD alone, as it was by name then.
  const keeps = dontneedKeepsWrites(c) ?? process.platform === 'netbsd';
  const all = 'rc=0 errno=0 first=zeroed file=file last=zeroed';
  // only 0018's own discard needs a host fd (patch 0027: where configure's probe chose it)
  const nofds = keeps ? 'rc=-1 errno=EINVAL first=zeroed file=kept last=kept' : all;
  for (const args of [['-m', bin], ['-m', '-j', bin], [bin], ['-j', bin]]) {
    const r = runGuest(c, args);
    assert.strictEqual(r.stdout,
      `free-fds: ${all}\nno-fds: ${nofds}\n`, `${args.join(' ')}: ${r.stderr.slice(0, 2000)}`);
    assert.strictEqual(r.status, 0, `${args.join(' ')}: exited ${r.status} (signal ${r.signal})`);
  }
});

// Patch 0018: DONTNEED of written private file pages after the mapping was split. NetBSD's MADV_FREE only deactivates a
// page whose anonymous map has more than one reference, and clipping a host map entry that has one gives each piece a
// reference (uvm_map_clean(), amap_splitref(): NetBSD source). MEASURED 2026-12-21 on NetBSD 11 arm64 natively (relay
// t2c4a, split.c: a written 4 MiB private file mapping made read-only, then 0018's sequence per page): "written-ro:
// 0018 on 64 pages one apart ... pages not 'F': 64 of 64". Patch 0003 gave a private file mapping of 1 MiB or more one
// host mmap, so a guest mprotect() or munmap() of part of it, or Blink's own page-by-page mprotect(), split it.
// MEASURED 2026-12-21 on NetBSD 11 arm64 (relay t2c4b), -m and -j: 0018 at 5e33720f "2m-ro: page 0 byte 0 is 0x58, want
// 0x46", the same for 2m-relro and 2m-hole; with one host mmap per page for every private file mapping (a08531b8) all
// ok. 0018 now does that only for writable ones, and splits a read-only one's pages off as they become writable, with
// alternating advice so they cannot merge again (the 2m-rofirst cases): MEASURED 2026-12-21 on NetBSD 11 arm64 (relay
// t2c4c), all 11 ok under -m and -j, and with the advice taken out exactly the three 2m-rofirst cases fail ("page 0
// byte 0 is 0x58, want 0x46"). Linux (native and under Blink) prints ok for every case, MEASURED 2026-12-21 on
// linux-x64, as does a linux-x64 scratch build with 0018's NetBSD code on (Linux's DONTNEED drops the page however the
// entry was split, so the RED is NetBSD's alone).
test('patch 0018: madvise(MADV_DONTNEED) drops written private file pages after the mapping was split', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = buildStatic(t, c, 'dnsplit');
  if (!bin) return;
  const want = [...['2m', '64k'].flatMap((z) => ['rw', 'ro', 'relro', 'hole'].map((k) => `${z}-${k}`)),
    ...['ro', 'relro', 'hole'].map((k) => `2m-rofirst-${k}`), '2m-replaced'].map((w) => `${w}: ok\n`).join('');
  for (const args of [['-m', bin], ['-m', '-j', bin], [bin], ['-j', bin]]) {
    const r = runGuest(c, args);
    assert.strictEqual(r.stdout, want, `${args.join(' ')}: ${r.stderr.slice(0, 2000)}`);
    assert.strictEqual(r.status, 0, `${args.join(' ')}: exited ${r.status} (signal ${r.signal})`);
  }
});

test('patch 0039: DONTNEED keeps the mapped file after unlink and rejects a replaced path', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = buildStatic(t, c, 'dncap');
  if (!bin) return;
  for (const mode of [['-m'], ['-m', '-j'], [], ['-j']]) {
    const r = runGuest(c, [...mode, bin]);
    assert.strictEqual(r.status, 0, `${mode}: ${r.stdout}${r.stderr}`);
    assert.strictEqual(r.stdout, 'source: ok\nfallback: ok\nreplaced: ok\n');
  }
});

// Patches 0016 and 0017: the guest's epoll and eventfd2. On Linux Blink passes epoll through to the host's; NetBSD has
// no epoll, so Blink had no epoll_* or eventfd2 there (both gated on HAVE_EPOLL_PWAIT1), the guest got ENOSYS, and
// Claude Code under baude died with "failed to create the event loop: errno 38". 0016 emulates epoll over kqueue,
// 0017 serves eventfd2 from the host's own eventfd. epoll.c's cases are Linux's answers: MEASURED 2026-12-21 natively
// on linux-x64 (gcc -static, kernel 5.15), every case ok. Run with the JIT (-m) and without (-j).
// MEASURED 2026-12-21: on Linux (x64, and arm64 relayed) Blink 0001-0015+0018 stops at "signal: FAIL the SIGALRM held
// by the pwait mask ran 0 times afterwards, want 1" (0016 also fixes that pop, on every host). On NetBSD 11 arm64
// (relayed, report-t4-r1) it fails at once, "FAIL epoll_create1 (errno 38 ...)"; with 0016 alone, at "eventfd: FAIL
// eventfd (errno 38 ...)"; with both, every case ok, under -m and -j. many-fds registers 1000 fds (0016's O(1)
// lookups; its timings go to stderr, and `epoll-static many-fds` runs it alone): 0016's header has old vs new.
test('patches 0016, 0017: the epoll fixture passes (epoll over kqueue, eventfd2 without a host epoll)', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = buildStatic(t, c, 'epoll');
  if (!bin) return;
  const want = ['pipe-in', 'socket-out', 'rdhup-hup', 'mod-in-to-out', 'del', 'errnos', 'oneshot', 'edge-triggered',
    'timeouts', 'fd-reuse', 'signal', 'maxevents', 'fork', 'pipe-reader-gone', 'socket-error', 'exclusive-mod',
    'dev-null', 'many-fds', 'eventfd'].map((w) => `${w}: ok\n`).join('') + 'epoll: all ok\n';
  for (const args of [['-m', bin], ['-j', bin]]) {
    const r = spawnSync(path.join(c.out, 'blink'), args, { ...blinkOpts(c, 30000), killSignal: 'SIGKILL' });
    assert.strictEqual(r.stdout, want,
      `${args.join(' ')}: exited ${r.status} (signal ${r.signal}): ${r.stderr.slice(0, 2000)}`);
    assert.strictEqual(r.status, 0, `${args.join(' ')}: exited ${r.status} (signal ${r.signal})`);
  }
});

// Patch 0024: OpenBSD has no eventfd(), so Blink had no eventfd2 row there (0017 serves it only where configure finds
// eventfd()), the guest got ENOSYS, and Claude Code 2.1.353 under baude died with "panic: failed to create the event
// loop: errno 38" (report-t2e1-ob-amd64). 0024 emulates eventfd where the host lacks it: a socketpair whose queue holds
// the counter. eventfd.c's cases are Linux's answers: MEASURED 2026-12-22 natively on linux-x64 (gcc -static, kernel
// 5.15), every case ok; under Blink 0001-0023 and 0001-0024 on linux-x64 and NetBSD 11.1 amd64 (host eventfd) every
// case ok, and the same with 0024 built with -DBLINK_EVENTFD_EMULATED (the emulation on Linux). On OpenBSD 8.0 amd64
// Blink 0001-0023 fails at once, "create: FAIL eventfd2(0, 0) (errno 38 Function not implemented)"; with 0024 every
// case ok, under -m and -j (report-t2e4a-ob-amd64). The cases semaphore-block, block-write, block-restart and
// exec-cloexec came in fix wave W1 (report-tw1-*.txt), and the reuse cases with 0024's amendment (a read or write holds
// the eventfd it found, so a read blocked across a close or dup2 of its fd number goes on with it, as Linux's does):
// before it, under the emulation, "reuse-close: FAIL the blocked read: rc=8 value 0x4154414445504950 ..." (it read the
// pipe now at that number).
const EVENTFD_CASES = ['create', 'counter', 'semaphore', 'sizes', 'limits', 'poll', 'ppoll-select', 'epoll-level',
  'epoll-edge', 'block-read', 'semaphore-block', 'block-write', 'block-eintr', 'block-restart', 'setfl', 'dup', 'fork',
  'exec-cloexec', 'threads'];

// Whether this Blink build serves eventfd2 by 0024's emulation: configure found no eventfd() (OpenBSD), or it was
// built with BLINK_EVENTFD_EMULATED=1 (its marker file); null for a build older than configure.log.
function eventfdEmulated(c) {
  if (fs.existsSync(path.join(c.out, 'eventfd-emulated'))) return true;
  const log = path.join(c.out, 'configure.log');
  if (!fs.existsSync(log)) return null;
  const m = /checking for eventfd\(\)\.\.\.\s+(yes|no)/.exec(fs.readFileSync(log, 'utf8'));
  return m ? m[1] === 'no' : null;
}

// The eventfd fixture's main cases, and its reuse cases where they ask Blink: under the emulation, and on Linux, whose
// own eventfd serves them as the fixture states (MEASURED, fix wave W1: natively and under Blink's passthrough). Under
// NetBSD's own eventfd they ask NetBSD's kernel how a close or dup2 meets a read blocked in another thread: not run
// (UNVERIFIED), and not Blink's to answer, so not asked.
function runEventfdFixture(b, bin) {
  const want = EVENTFD_CASES.map((w) => `${w}: ok\n`).join('') + 'eventfd: all ok\n';
  const reuse = eventfdEmulated(b) || process.platform === 'linux';
  for (const args of [['-m', bin], ['-j', bin]]) {
    const r = spawnSync(path.join(b.out, 'blink'), args, { ...blinkOpts(b, 60000), killSignal: 'SIGKILL' });
    assert.strictEqual(r.stdout, want,
      `${args.join(' ')}: exited ${r.status} (signal ${r.signal}): ${r.stderr.slice(0, 2000)}`);
    assert.strictEqual(r.status, 0, `${args.join(' ')}: exited ${r.status} (signal ${r.signal})`);
    if (!reuse) continue;
    const u = spawnSync(path.join(b.out, 'blink'), [...args, 'reuse'],
      { ...blinkOpts(b, 60000), killSignal: 'SIGKILL' });
    assert.strictEqual(u.stdout, 'reuse-close: ok\nreuse-dup2: ok\nreuse: all ok\n',
      `${args.join(' ')} reuse: exited ${u.status} (signal ${u.signal}): ${u.stderr.slice(0, 2000)}`);
    assert.strictEqual(u.status, 0, `${args.join(' ')} reuse: exited ${u.status} (signal ${u.signal})`);
  }
}

test('patch 0024: eventfd2 counts, blocks and wakes as Linux\'s, with or without a host eventfd()', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = buildStatic(t, c, 'eventfd');
  if (!bin) return;
  runEventfdFixture(c, bin);
});

// Patch 0024's emulation where the host has eventfd() (Linux, NetBSD): a Blink built with BLINK_EVENTFD_EMULATED=1
// (build-blink.sh's test knob), built here or named by BLINK_BUILT_EVENTFD_EMU, runs the eventfd fixture (the reuse
// cases too) and the epoll fixture through the emulation, so a change to it is tested off OpenBSD. Where configure
// finds no eventfd() the default build is already the emulation, and the test above runs it.
let eventfdEmu = null;
function eventfdEmuWhy() {
  if (process.env.BLINK_BUILT_EVENTFD_EMU || !process.env.BLINK_BUILT) return null;
  return 'BLINK_BUILT is set but BLINK_BUILT_EVENTFD_EMU is not: build one with BLINK_EVENTFD_EMULATED=1 sh '
    + 'scripts/build-blink.sh OUTDIR';
}
function setupEventfdEmu() {
  if (eventfdEmu) return eventfdEmu;
  const c = setup();
  let out = process.env.BLINK_BUILT_EVENTFD_EMU;
  if (!out) {
    out = path.join(path.dirname(c.hello), 'be');
    const r = spawnSync('/bin/sh', [SCRIPT, out], {
      encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, BLINK_EVENTFD_EMULATED: '1' },
    });
    assert.strictEqual(r.status, 0, `build-blink.sh (eventfd emulated) exited ${r.status}:\n${r.stdout}\n${r.stderr}`);
  }
  eventfdEmu = { ...c, out };
  return eventfdEmu;
}

test('patch 0024: a build with the eventfd emulation forced on passes the eventfd and epoll fixtures', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  if (eventfdEmulated(c)) return t.skip('configure found no eventfd() here: the default build is the emulation');
  const unbuilt = eventfdEmuWhy();
  if (unbuilt) return t.skip(unbuilt);
  const e = setupEventfdEmu();
  assert.strictEqual(eventfdEmulated(e), true, `${e.out} has no eventfd-emulated marker`);
  const ev = buildStatic(t, c, 'eventfd');
  const ep = ev && buildStatic(t, c, 'epoll');
  if (!ep) return;
  runEventfdFixture(e, ev);
  // A 16-byte write: the emulation refuses only a write under 8 bytes, so it moves 8, kernel 5.15's answer, whatever
  // the host kernel gives (the fixture's sizes case takes either; this pins which). Not asserted on the hosts whose
  // default build is the emulation (OpenBSD; this test skips there), where guests get this answer. MEASURED
  // 2026-12-24 on pet, kernel 7.3.9: "write16: EINVAL" natively and under the default build, "write16: 8" under this
  // one, -m and -j.
  for (const flag of ['-m', '-j']) {
    const r = spawnSync(path.join(e.out, 'blink'), [flag, ev, 'write16'],
      { ...blinkOpts(e, 30000), killSignal: 'SIGKILL' });
    assert.strictEqual(r.stdout, 'write16: 8\n', `${flag}: exited ${r.status} (signal ${r.signal}): ${r.stderr}`);
  }
  const want = ['pipe-in', 'socket-out', 'rdhup-hup', 'mod-in-to-out', 'del', 'errnos', 'oneshot', 'edge-triggered',
    'timeouts', 'fd-reuse', 'signal', 'maxevents', 'fork', 'pipe-reader-gone', 'socket-error', 'exclusive-mod',
    'dev-null', 'many-fds', 'eventfd'].map((w) => `${w}: ok\n`).join('') + 'epoll: all ok\n';
  for (const args of [['-m', ep], ['-j', ep]]) {
    const r = spawnSync(path.join(e.out, 'blink'), args, { ...blinkOpts(e, 30000), killSignal: 'SIGKILL' });
    assert.strictEqual(r.stdout, want,
      `${args.join(' ')}: exited ${r.status} (signal ${r.signal}): ${r.stderr.slice(0, 2000)}`);
    assert.strictEqual(r.status, 0, `${args.join(' ')}: exited ${r.status} (signal ${r.signal})`);
  }
});

// Patch 0019: Blink a46517e answered futex(FUTEX_WAIT_BITSET) with EINVAL ("will be supported soon"). abseil's
// FutexWaiter aborts on that: MEASURED 2026-12-21, an x86-64 node v26 under Blink 0001-0018 died with "[futex_waiter.cc
// : 81] RAW: Futex operation failed with error -22" (3 of 3); and Bun retries the op thousands of times at exit. The
// fixture waits with absolute deadlines on both clocks, is woken by FUTEX_WAKE and FUTEX_WAKE_BITSET but not by a
// WAKE_BITSET on another bit, and takes EINTR when a SA_RESTART handler interrupts a timed wait. Natively on linux-x64
// every case is ok; Blink 0001-0018 fails at the first case, "mismatch: FAIL rc=-1 errno=22 Invalid argument, want -1
// EAGAIN" (-m and -j); 0019 before its bitset and EINTR amendment failed "wake-other-bit: FAIL WAKE_BITSET 0x1 woke 1,
// want 0 (the waiter is on 0x2)", then eintr-absolute and eintr-relative with ETIMEDOUT after 5 s; 0019 as in b3aacb41
// failed "wake-in-handler: FAIL the first wake woke 1 and the first waiter returned -1 errno 4 ..." (a lost wake).
test('patch 0019: futex(FUTEX_WAIT_BITSET) waits until an absolute deadline or a wake', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = buildStatic(t, c, 'futexbs');
  if (!bin) return;
  const want = ['mismatch', 'monotonic', 'realtime', 'past', 'zero-bitset', 'wake', 'wake-bitset', 'wake-narrow',
    'wake-other-bit', 'eintr-absolute', 'eintr-relative', 'restart-untimed', 'wake-in-handler']
    .map((w) => `${w}: ok\n`).join('') + 'futexbs: all ok\n';
  for (const args of [['-m', bin], ['-j', bin]]) {
    const r = spawnSync(path.join(c.out, 'blink'), args, { ...blinkOpts(c, 30000), killSignal: 'SIGKILL' });
    assert.strictEqual(r.stdout, want,
      `${args.join(' ')}: exited ${r.status} (signal ${r.signal}): ${r.stderr.slice(0, 2000)}`);
    assert.strictEqual(r.status, 0, `${args.join(' ')}: exited ${r.status} (signal ${r.signal})`);
  }
});

// Patch 0020: ppoll and pselect6 swap in the guest's mask for the call and pop the old one on the way out, but the
// pop never raised m->attention (0016's epoll_pwait bug), so a signal the call's mask held, which came in during the
// call, waited for some later sigprocmask(); and ppoll read its timeout after the push, so an invalid one returned
// EINVAL with the call's mask left in place. sigmask.c's cases are Linux's answers: MEASURED 2026-12-21 natively on
// linux-x64, every case ok. Blink 0001-0019 (-m and -j): "ppoll held: FAIL the SIGALRM held by the call's mask ran 0
// times on the way out, want 1"; with each failure skipped, pselect6 held fails the same way and ppoll einval and
// efault with "SIGALRM is blocked after the call: its mask was left behind"; every sigsuspend case passes. The same on
// Ubuntu 24 arm64 and NetBSD 11 arm64 (relayed: report-t2c1-*.txt, then report-t2c1b-*.txt with the efault cases);
// 0001-0020 passes on all three.
test('patch 0020: ppoll, pselect6 and rt_sigsuspend restore the signal mask as Linux does', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = buildStatic(t, c, 'sigmask');
  if (!bin) return;
  const cases = ['unblock', 'pending-unblock', 'held', 'pending-held', 'einval', 'efault'];
  const want = ['ppoll', 'pselect6', 'sigsuspend']
    .flatMap((call) => cases.filter((k) => call !== 'sigsuspend' || !k.startsWith('e'))
      .map((k) => `${call} ${k}: ok\n`))
    .join('') + 'sigmask: all ok\n';
  for (const args of [['-m', bin], ['-j', bin]]) {
    const r = spawnSync(path.join(c.out, 'blink'), args, { ...blinkOpts(c, 60000), killSignal: 'SIGKILL' });
    assert.strictEqual(r.stdout, want,
      `${args.join(' ')}: exited ${r.status} (signal ${r.signal}): ${r.stderr.slice(0, 2000)}`);
    assert.strictEqual(r.status, 0, `${args.join(' ')}: exited ${r.status} (signal ${r.signal})`);
  }
});

// Patch 0032: Blink runs a guest signal handler inside the host call it interrupted (DeliverSignalRecursively), and
// epoll_wait/epoll_pwait and rt_sigsuspend block every host signal around their wait, so the handler ran with every
// host signal blocked. A handler that then waits for a signal (sigsuspend) never got the SIGSYS that Blink's tkill()
// kicks a thread with, and waited for good: in Claude Code under Blink, JavaScriptCore's suspend/resume handshake on
// the main thread, which hung the event loop (the "stall": stall-report.md). handmask.c's cases are Linux's answers.
// MEASURED 2026-12-24 on linux-x64 (pet, kernel 7.3.9): natively every case ok; Blink 0001-0031, -m and -j:
// "epoll_wait: FAIL the handler's sigsuspend was not woken by SIGUSR2 in 3 s", and run one case at a time,
// epoll_wait, epoll_pwait and sigsuspend fail so, the others pass; 0001-0032 every case ok under -m and -j. (A check
// of the thread's mask after each call was added in review and dropped in fix round 2: it failed on no build, as
// handmask's second signal always nests synchronously; signest.c checks the mask after the call.) The all-blocked mask
// also hung a handler that siglongjmps out of epoll_wait, and a thread created inside one: signest.c's "longjmp" and
// "thread-in-handler", MEASURED the same day: natively ok; 0001-0031 -m and -j "longjmp: FAIL hung: killed after 10 s"
// and "thread-in-handler: FAIL the thread H1 created was not woken by SIGUSR2 in 3 s"; 0001-0032 both ok.
test('patch 0032: a signal handler run inside a blocking call can wait for a signal', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = buildStatic(t, c, 'handmask');
  const nest = bin && buildStatic(t, c, 'signest');
  if (!nest) return;
  const want = ['epoll_wait', 'epoll_pwait', 'ppoll', 'poll', 'pselect6', 'select', 'nanosleep', 'read', 'sigsuspend']
    .map((k) => `${k}: ok\n`).join('') + 'handmask: all ok\n';
  for (const args of [['-m', bin], ['-j', bin]]) {
    const r = spawnSync(path.join(c.out, 'blink'), args, { ...blinkOpts(c, 60000), killSignal: 'SIGKILL' });
    assert.strictEqual(r.stdout, want,
      `${args.join(' ')}: exited ${r.status} (signal ${r.signal}): ${r.stderr.slice(0, 2000)}`);
    assert.strictEqual(r.status, 0, `${args.join(' ')}: exited ${r.status} (signal ${r.signal})`);
  }
  runSignest(c, nest, ['longjmp', 'thread-in-handler']);
});

// Runs signest.c's `cases` under -m and -j: each must print "<case>: ok", then "signest: all ok". A case that hangs is
// killed by the fixture after 10 s and reported, so the run takes at most about 10 s a case.
function runSignest(c, bin, cases) {
  const want = cases.map((k) => `${k}: ok\n`).join('') + 'signest: all ok\n';
  for (const flag of ['-m', '-j']) {
    const r = spawnSync(path.join(c.out, 'blink'), [flag, bin, ...cases],
      { ...blinkOpts(c, 30000 + 12000 * cases.length), killSignal: 'SIGKILL' });
    assert.strictEqual(r.stdout, want, `${flag}: exited ${r.status} (signal ${r.signal}): ${r.stderr.slice(0, 2000)}`);
    assert.strictEqual(r.status, 0, `${flag}: exited ${r.status} (signal ${r.signal})`);
  }
}

// Patch 0033: SignalActor() ran the handler Blink took inside a call until the first rt_sigreturn, any handler's, so a
// second handler, delivered while the first ran, ended the first one's run on its return: the call popped its mask
// and returned with the first handler half done, whose own rt_sigreturn then left the call's mask as the thread's.
// 0032 made this reachable from any signal the host delivers; a tgkill from another thread reached it before.
// signest.c's nested cases are Linux's answers (the review's rev.c modes 1, 2, 3, 6). MEASURED 2026-12-24 on
// linux-x64 (pet, kernel 7.3.9): natively every case ok; 0001-0031 -m and -j tgkill-nested "FAIL H1's mask at its end
// is {WINCH}, want {HUP,ALRM}" and "the thread's mask after the call is {HUP}, want {WINCH}" (the other three "the
// SIGUSR2 handler did not run while H1 ran", 0032's); 0001-0032 the same two lines for sigsuspend-nested,
// epoll_pwait-nested and tgkill-nested, epoll_wait-nested ok; 0001-0031 plus 0033 alone, tgkill-nested ok; 0001-0033
// every case ok under -m and -j.
// Fix round 2: a handler that siglongjmps out of the call left the thread running inside SignalActor, one
// instruction at a time without the JIT and a signal depth deeper, for good; 0033 now ends that at the first
// instruction outside the handler. MEASURED 2026-12-24 (pet): with the frame check alone (0001-0034 as first
// committed), -m and -j, "longjmp-depth: FAIL the handler's mask is {WINCH}, want {HUP,ALRM}" (Blink stopped running
// handlers inside calls at kMaxSigDepth), and -Z -m counted interps 15013876-15013977 for longjmp-loop and
// longjmp-altstack-loop in the case's process (the 3-million-step loop interpreted, in every run); now every case ok
// and the largest interps 13547-14179.
// Fix round 3: the interps count is judged against loop-control, the same loop with no handler, so a host whose JIT
// runs but does not compile the loop (both then about 15M) does not fail it; MEASURED under -j on pet, which
// interprets everything: loop-control 15166319, longjmp-loop 15166557. And the jump-out test now asks that sp land on
// the interrupted stack's own mapping: before, a SA_RESTART handler that switched to a coroutine on a mapping above
// the stack was taken as gone and its read returned EINTR (coroutine-above, MEASURED: 0001-0035 of round 2, -m and
// -j, "read returned -1 (errno 4), want 1"; now ok, as natively). Where no mapping above the stack can be had, the
// case says so and passes.
// Fix round 4: coroutine-above's mapping now goes 1 MiB above the next 16 MiB boundary over the stack, so a gap, not
// the 64 MiB cap, keeps it apart (before, the first hint landed about 65 MiB up and the cap alone decided:
// review-r3 Mn2); a farther fallback is reported as a diagnostic. And the ratio check skips, saying so, when
// loop-control itself was interpreted (1M or more interps), where it would pass without testing anything.
test('patch 0033: a handler nested in one Blink runs inside a call does not end it early', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = buildStatic(t, c, 'signest');
  if (!bin) return;
  runSignest(c, bin, ['sigsuspend-nested', 'epoll_pwait-nested', 'epoll_wait-nested', 'tgkill-nested',
    'longjmp-depth', 'longjmp-loop', 'longjmp-altstack-loop', 'loop-control']);
  for (const flag of ['-m', '-j']) {
    const r = spawnSync(path.join(c.out, 'blink'), [flag, bin, 'coroutine-above'],
      { ...blinkOpts(c, 60000), killSignal: 'SIGKILL' });
    assert.match(r.stdout, /^coroutine-above: ok( \(no mapping above the stack\))?\nsignest: all ok\n$/,
      `${flag}: exited ${r.status} (signal ${r.signal}): ${r.stderr.slice(0, 2000)}`);
    const note = /^coroutine-above: note: .*$/m.exec(r.stderr);
    if (note || /no mapping/.test(r.stdout)) {
      t.diagnostic(`${flag}: ${note ? note[0] : 'no mapping above the stack'}: only the 64 MiB cap was tested`);
    }
  }
  // blink -Z prints its counters for each process: the case's own, the fixture's parent, a case's child
  const interps = (name) => {
    const r = runGuest(c, ['-Z', '-m', bin, name]);
    assert.strictEqual(r.status, 0, `-Z -m ${name}: exited ${r.status}: ${r.stdout}${r.stderr.slice(0, 2000)}`);
    const n = [...r.stderr.matchAll(/^interps\s+=\s+(\d+)$/mg)].map((m) => Number(m[1]));
    return n.length ? Math.max(...n) : null;
  };
  const control = interps('loop-control');
  if (control === null) return t.skip('blink -Z prints no interps counter here');
  // a JIT that compiled the loop leaves about 14k; about 15M means it was interpreted, and stuck and fixed look alike
  if (control >= 1000000) {
    return t.skip(`-Z -m loop-control: interps ${control}: the JIT did not compile the loop, so the jump-out check ` +
      'cannot tell stuck from fixed here');
  }
  for (const name of ['longjmp-loop', 'longjmp-altstack-loop']) {
    const n = interps(name);
    assert.ok(n < 10 * control,
      `-Z -m ${name}: interps ${n}, loop-control ${control}: the thread ran on without its JIT after the jump`);
  }
});

// Patch 0034: a handler Blink ran inside rt_sigsuspend, ppoll, pselect6 or epoll_pwait saved the call's mask in its
// frame's uc_sigmask; Linux saves the mask from before the call. MEASURED 2026-12-24 on linux-x64 (pet, kernel
// 7.3.9): natively every uc_sigmask case ok; 0001-0031, 0001-0032 and 0001-0033, -m and -j, each "FAIL the handler's
// uc_sigmask is {HUP}, want {WINCH}"; 0001-0034 every case ok.
test('patch 0034: a handler run inside a call with its own mask saves the mask from before the call', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = buildStatic(t, c, 'signest');
  if (!bin) return;
  runSignest(c, bin, ['uc_sigmask-sigsuspend', 'uc_sigmask-epoll_pwait', 'uc_sigmask-ppoll', 'uc_sigmask-pselect6']);
});

// Patch 0035: DeliverSignal() put an SA_ONSTACK handler's frame at the top of the alternate stack even when the thread
// was already running on it, over the running handler's frame. MEASURED 2026-12-24 on linux-x64 (pet): natively both
// cases ok; 0001-0034, -m and -j, both "FAIL hung: killed after 10 s" (the 0033 review saw glibc's "stack smashing
// detected" with its own fixture); 0001-0035 both ok. Fix round 3: a nested frame that does not fit on the alternate
// stack kills the process with SIGSEGV, as Linux's get_sigframe() and force_sigsegv() do (altstack-overflow, MEASURED:
// natively ok; 0001-0035 of round 2, -m and -j, "H2 ran: its frame was put below the alternate stack"; now ok).
test('patch 0035: an SA_ONSTACK handler nested in one on the alternate stack goes below it', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = buildStatic(t, c, 'signest');
  if (!bin) return;
  runSignest(c, bin, ['altstack-nested', 'altstack-nested-epoll_wait', 'altstack-overflow']);
});

// Patch 0021: without linear memory (-m, and always on NetBSD) a guest file or shared mapping is "mug" pages, and Blink
// gave each 4096-byte page its own host munmap() and mprotect(): in `claude -p hello` on NetBSD 11 arm64, ~350k
// one-page munmaps and 41k one-page mprotects (report-t2c4d), which on NetBSD also cut a host map entry per page.
// 0021 joins host-adjacent pages into one call. mugrun.c checks the mappings stay right: MEASURED 2026-12-21 natively
// on linux-x64, every case ok, and the same under Blink 0001-0020 and 0001-0021 (-m, -j, linear). Its churn mode
// (map 64 MiB of a file read-only, mprotect it read-only, MAP_FIXED over half, munmap it all) counts the host calls:
// MEASURED 2026-12-21 on linux-x64 (strace -f -c), 0001-0020 makes 16570 munmap and 16400 mprotect calls, 0001-0021
// 188 and 48; relayed, Ubuntu 24 arm64 (strace) 16574/16402 -> 192/50 and NetBSD 11 arm64 (ktrace) 16571/16491 ->
// 189/139 (report-t2c7a, report-t2c7b), with mugrun ok under both builds there too. mprotect-fail (fix round 1):
// MEASURED 2026-12-21 on linux-x64, natively "mprotect -1 13, private page write SIGSEGV" for both orders; under -m,
// 0001-0020 "ok" for both, 0021 before its page-by-page retry "SIGSEGV" for ps (the failed run left the private page
// read-only on the host while its guest entry said writable), and with the retry "ok" for both again.
// Host munmap and mprotect calls of a blink run, every thread: strace on Linux, ktrace on NetBSD and OpenBSD (the same
// ktrace -i -t c and kdump; a CALL line reads "munmap(" on both); null without one.
function hostMapCalls(c, args) {
  const log = path.join(c.tmp, 'trace.out');
  const blink = path.join(c.out, 'blink');
  let r, text;
  if (process.platform === 'linux') {
    // strace -V would pass where ptrace is not allowed (a container without CAP_SYS_PTRACE): trace a real command
    if (spawnSync('strace', ['-f', '-qq', '-o', '/dev/null', 'true']).status !== 0) return null;
    r = spawnSync('strace', ['-f', '-qq', '-o', log, '-e', 'trace=munmap,mprotect', blink, ...args], blinkOpts(c));
    text = fs.readFileSync(log, 'utf8');
  } else if (['netbsd', 'openbsd'].includes(process.platform)) {
    r = spawnSync('ktrace', ['-i', '-t', 'c', '-f', log, blink, ...args], blinkOpts(c));
    text = spawnSync('kdump', ['-f', log], { encoding: 'utf8', maxBuffer: 256 << 20 }).stdout;
  } else {
    return null;
  }
  fs.rmSync(log, { force: true });
  const n = text.split('\n').filter((l) => /\b(munmap|mprotect)\(/.test(l) && !/resumed/.test(l)).length;
  return { r, n };
}

test('patch 0021: file and shared mappings stay right, and their host munmap/mprotect calls come in runs', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = buildStatic(t, c, 'mugrun');
  if (!bin) return;
  const want = ['ro-again', 'rw-middle', 'fixed-over', 'hole', 'none', 'alternate', 'fork', 'shared']
    .map((w) => `${w}: ok\n`).join('');
  for (const args of [['-m', bin], ['-j', bin], [bin]]) {
    const r = runGuest(c, args);
    assert.strictEqual(r.stdout, want, `${args.join(' ')}: ${r.stderr.slice(0, 2000)}`);
    assert.strictEqual(r.status, 0, `${args.join(' ')}: exited ${r.status} (signal ${r.signal})`);
  }
  // A host mprotect() of a run that fails is done again page by page, so (as before 0021) only the page that cannot
  // take the protection keeps its old one. Linux says SIGSEGV for both writes (it stops at the shared page, first in
  // the range); Blink's -m sets every page's guest protection, as since a46517e, so the private page is writable.
  const f = runGuest(c, ['-m', bin, 'mprotect-fail']);
  assert.strictEqual(f.stdout, ['ps', 'sp'].map((o) => `mprotect-fail ${o}: mprotect -1 13, private page write ok\n`)
    .join(''), `mprotect-fail: exited ${f.status} (signal ${f.signal}) ${f.stderr.slice(0, 2000)}`);
  const h = hostMapCalls(c, ['-m', bin, 'churn', '64']);
  if (!h) return t.skip('no strace that can trace (Linux) or ktrace (NetBSD, OpenBSD) here to count host calls with');
  assert.strictEqual(h.r.stdout, 'churned\n', `churn: exited ${h.r.status} (signal ${h.r.signal}) ${h.r.stderr}`);
  // 64 MiB is 16384 pages; one call per page would be over 32768
  assert.ok(h.n < 2048, `churn made ${h.n} host munmap/mprotect calls, want under 2048`);
});

// Patch 0022: Blink a46517e emulates any 64-bit AMD64 ELF unless it is FreeBSD (OSABI + ET_DYN), OpenBSD
// (PT_OPENBSD_RANDOMIZE) or Haiku. A NetBSD program says OSABI SYSV, as Linux ones do, so when the guest execs a host
// tool on a NetBSD amd64 host, Blink loads the NetBSD program as a Linux one and it dies in ld.elf_so. MEASURED
// 2026-12-21 on NetBSD 11.1 amd64 with 0001-0021 (report-nb-amd64-execprobe.txt): a static Linux guest's execv of
// /bin/echo and of /usr/pkg/bin/node, -m and -j, "terminating due to SIGSEGV (rip=0x11000000d31e ...)", rc 139.
// 0022 refuses an ELF whose PT_NOTE carries a known foreign OS's ABI note (NetBSD: owner "NetBSD", type 1; FreeBSD:
// owner "FreeBSD", type 1), logging "<path>: can't emulate: ELF is NetBSD executable" (or FreeBSD); the guest's execve
// then runs it natively, as on an arm64 host. An ELF that also carries Cosmopolitan's "APE" note is still emulated.
// The fixtures are Linux programs carrying such notes (test/fixtures/blink/netbsdnote.S): on a Linux host the
// native exec runs them, so only the log tells the two paths apart there.
let execBin = null;
let execRuns = 0;
// Blink runs exec-static, which execs `target` with `targs`; the run's own Blink log comes back as r.log.
function execVia(c, mode, target, targs = []) {
  if (!execBin) { execBin = path.join(c.tmp, 'exec-x64-static'); guest('exec-static', execBin); }
  const log = path.join(c.tmp, `exec-${++execRuns}.log`);
  const opts = blinkOpts(c);
  opts.env = { ...opts.env, BLINK_LOG_FILENAME: log };
  const r = spawnSync(path.join(c.out, 'blink'), [...mode, execBin, target, ...targs], opts);
  r.log = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
  fs.rmSync(log, { force: true });
  r.what = `${[...mode, 'exec-static', target, ...targs].join(' ')}: exited ${r.status} (signal ${r.signal})\n`
    + `stdout: ${r.stdout}\nstderr: ${r.stderr.slice(0, 2000)}\nlog: ${r.log.slice(0, 2000)}`;
  return r;
}
// Blink died: a host signal, or the 128+SIGSEGV / 128+SIGABRT a Blink that caught its own crash exits with.
function assertNoBlinkCrash(r) {
  assert.strictEqual(r.signal, null, r.what);
  assert.ok(![134, 139].includes(r.status), r.what);
  assert.doesNotMatch(r.stderr + r.log, /terminating due to|assertion failed/, r.what);
}
// baude runs `blink -m`; -j too (the JIT off), as the exec probe did. Not linear mode: there, on linux-x64, a guest's
// exec of any static guest already dies of SIGSEGV with 0001-0021 (MEASURED 2026-12-21, baude-dev: `blink exec-static
// hello-x64-static` rc 139 after "LoadProgram", while `blink -m` prints hello), which 0022 does not touch.
const MODES = [['-m'], ['-m', '-j']];

const NOTED = {
  'netbsdnote-static': 'patch 0022: a NetBSD-noted ELF is not emulated',
  'netbsdnote-multi-static': 'patch 0022: netbsd-note-after-other-notes (a GNU ABI note first) is not emulated',
  // An 8-aligned PT_NOTE: a note's desc starts at header + name rounded up to 8 together (netbsdnote.S)
  'netbsdnote-align8-static': 'patch 0022: a NetBSD note after a GNU property note in an 8-aligned PT_NOTE is found',
};
for (const [name, title] of Object.entries(NOTED)) {
  test(title, (t) => {
    const skip = why();
    if (skip) return t.skip(skip);
    const c = setup();
    const bin = path.join(c.tmp, name);
    guest(name, bin);
    for (const mode of MODES) {
      const r = execVia(c, mode, bin);
      assert.ok(r.log.includes(`${bin}: can't emulate: ELF is NetBSD executable`), r.what);
      assertNoBlinkCrash(r);
      // A linux-x64 host runs the (Linux) program natively. Elsewhere the native exec is not a Linux x86-64 one:
      // NetBSD amd64 runs a NetBSD-noted ELF as NetBSD's, where its Linux syscalls mean other things (MEASURED
      // 2026-12-21: write is NetBSD's exit, rc 1); an arm64 kernel refuses an x86-64 ELF (ENOEXEC; exec-static exits
      // 127) unless something like binfmt_misc steps in.
      if (process.platform === 'linux' && process.arch === 'x64') {
        assert.strictEqual(r.stdout, 'netbsdnote ran\n', r.what);
        assert.strictEqual(r.status, 0, r.what);
      }
    }
  });
}

// The guest fixture `name`, and a copy of it whose ELF header says OSABI 9 (ELFOSABI_FREEBSD), as FreeBSD's programs
// and Cosmopolitan's APE loader do.
function withOsabi9(c, name) {
  const bin = path.join(c.tmp, name);
  guest(name, bin);
  const b = fs.readFileSync(bin);
  b[7] = 9;
  const bin9 = path.join(c.tmp, `${name}-osabi9`);
  fs.writeFileSync(bin9, b, { mode: 0o755 });
  return [bin, bin9];
}

// FreeBSD, 0022's second row. Blink's own FreeBSD check takes OSABI 9 with ET_DYN only, so FreeBSD's static programs,
// ET_EXEC, pass it as Linux ones. MEASURED 2026-12-21 (report-t2d3-linux-x64.txt, FreeBSD 15.2-RELEASE amd64
// base.txz): 150 of its 1076 ELF files under bin, sbin, rescue, usr/bin, usr/sbin, libexec and usr/libexec are OSABI 9
// ET_EXEC (/rescue/*, one crunched program, and /usr/sbin/nologin), and Blink 0001-0021 and the first 0001-0022
// emulated /rescue/sh and nologin as Linux programs: "terminating due to SIGSEGV", rc 139. All 1076 carry a FreeBSD
// type 1 note (NT_FREEBSD_ABI_TAG). freebsdnote-static is a Linux program with that note, as is (OSABI 0), and
// rewritten to OSABI 9, as /rescue's is.
test('patch 0022: a FreeBSD-noted ELF (ET_EXEC, as FreeBSD /rescue is) is not emulated', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  for (const bin of withOsabi9(c, 'freebsdnote-static')) {
    for (const mode of MODES) {
      const r = execVia(c, mode, bin);
      assert.ok(r.log.includes(`${bin}: can't emulate: ELF is FreeBSD executable`), r.what);
      assertNoBlinkCrash(r);
      // A Linux kernel runs it as the Linux program it is, OSABI 9 or not; on the other hosts see NOTED above.
      if (process.platform === 'linux' && process.arch === 'x64') {
        assert.strictEqual(r.stdout, 'netbsdnote ran\n', r.what);
        assert.strictEqual(r.status, 0, r.what);
      }
    }
  }
});

// Two files of Cosmopolitan's own tooling carry the ABI notes of several OSes and an "APE" note. MEASURED 2026-12-21
// (report-t2d3-linux-x64.txt, readelf -n, files from cosmo.zip, not run): ape-x86_64.elf (OSABI 9, ET_EXEC) has
// OpenBSD, NetBSD, FreeBSD, then APE notes; assimilate-x86_64.elf (OSABI 0, ET_EXEC) APE, OpenBSD, NetBSD. Blink's own
// checks let both through (no PT_OPENBSD_RANDOMIZE, not ET_DYN), and 0022 leaves an ELF with the APE note to them, as
// before 0022. That such programs run on Linux, and that Blink is what runs them on other hosts, is UNVERIFIED.
// apenote-static is a Linux program with the loader's notes, in its order; it must run under Blink, OSABI 0 or 9.
test('patch 0022: an ELF with Cosmopolitan\'s notes (BSD ABI notes, then the APE note) is still emulated', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  for (const bin of withOsabi9(c, 'apenote-static')) {
    for (const mode of MODES) {
      const r = execVia(c, mode, bin);
      assertNoBlinkCrash(r);
      assert.doesNotMatch(r.log, /can't emulate/, r.what);
      if (process.platform !== 'linux') {
        assert.ok(r.log.includes(`blink believes ${bin} is an x86_64-linux executable`), r.what);
      }
      assert.strictEqual(r.stdout, 'netbsdnote ran\n', r.what);
      assert.strictEqual(r.status, 0, r.what);
    }
  }
});

test('patch 0022: linux-elf-still-emulated (a static glibc program, and a bare asm one with only a build-id note)', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const addcf = buildStatic(t, c, 'addcf');
  if (!addcf) return;
  for (const mode of MODES) {
    for (const [bin, out] of [[addcf, /^loop32: 0 of 100000 wrong$/m], [c.hello, /^hello\n$/]]) {
      const r = execVia(c, mode, bin);
      assert.doesNotMatch(r.log, /can't emulate/, r.what);
      // Blink on a non-Linux ELF host logs each ELF it takes for a Linux one
      if (process.platform !== 'linux') {
        assert.ok(r.log.includes(`blink believes ${bin} is an x86_64-linux executable`), r.what);
      }
      assert.match(r.stdout, out, r.what);
      assert.strictEqual(r.status, 0, r.what);
    }
  }
});

test('patch 0022: truncated-note-is-safe (a NetBSD note whose descsz runs past the end of the file)', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = path.join(c.tmp, 'badnote-static');
  guest('badnote-static', bin);
  for (const mode of MODES) {
    const r = execVia(c, mode, bin);
    assertNoBlinkCrash(r);
    // A note that does not lie whole within its PT_NOTE and the file is no note: the program is emulated as Linux.
    assert.doesNotMatch(r.log, /can't emulate/, r.what);
    assert.strictEqual(r.stdout, 'netbsdnote ran\n', r.what);
    assert.strictEqual(r.status, 0, r.what);
  }
});

// netbsdnote-static with one ELF header field set past the end of the file, here (the guest fixture stays one built
// program). A PT_NOTE that runs past the file is skipped, so the program is a Linux one again and runs. With the
// program headers themselves past the file, the walk stops and Blink's loader refuses the file as before 0022
// (MEASURED 2026-12-21, linux-x64, 0001-0021 and 0001-0022 alike: "couldn't determine boundaries of loaded
// executable", rc 127; natively the kernel says ENOEXEC).
const HEADER_MUTANTS = {
  'note-filesz-past-eof': (b, note) => b.writeBigUInt64LE(BigInt(b.length) * 16n, note + 0x20),
  'note-offset-past-eof': (b, note) => b.writeBigUInt64LE(BigInt(b.length) + 4096n, note + 8),
  'phoff-past-eof': (b) => b.writeBigUInt64LE(BigInt(b.length) + 64n, 0x20),
  'phoff-huge': (b) => b.writeBigUInt64LE(0xfffffffffffffff0n, 0x20),
  'phentsize-past-eof': (b) => b.writeUInt16LE(0xfff8, 0x36),
};
test('patch 0022: truncated-note-is-safe (a PT_NOTE or the program headers past the end of the file)', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const src = path.join(c.tmp, 'netbsdnote-static');
  guest('netbsdnote-static', src);
  const orig = fs.readFileSync(src);
  const phoff = Number(orig.readBigUInt64LE(0x20));
  const phent = orig.readUInt16LE(0x36);
  let note = -1;
  for (let i = 0; i < orig.readUInt16LE(0x38); i++) {
    if (orig.readUInt32LE(phoff + i * phent) === 4) { note = phoff + i * phent; break; } // PT_NOTE
  }
  assert.ok(note >= 0, 'netbsdnote-static has no PT_NOTE');
  for (const [name, mutate] of Object.entries(HEADER_MUTANTS)) {
    const b = Buffer.from(orig);
    mutate(b, note);
    const bin = path.join(c.tmp, name);
    fs.writeFileSync(bin, b, { mode: 0o755 });
    for (const mode of MODES) {
      const r = execVia(c, mode, bin);
      assertNoBlinkCrash(r);
      assert.doesNotMatch(r.log, /ELF is NetBSD executable/, r.what);
      if (name.startsWith('note-')) {
        assert.strictEqual(r.stdout, 'netbsdnote ran\n', r.what);
        assert.strictEqual(r.status, 0, r.what);
      } else {
        assert.match(r.stderr, /couldn't determine boundaries of loaded executable/, r.what);
        assert.strictEqual(r.status, 127, r.what);
      }
    }
  }
});

// On a NetBSD amd64 host the guest's host tools are NetBSD programs and must run natively: dynamic (/bin/echo, node),
// static (/rescue/sh), and a #!/bin/sh script, whose interpreter Blink checks in its place. On an OpenBSD amd64 host
// they are OpenBSD programs, which Blink a46517e already leaves to the host (PT_OPENBSD_RANDOMIZE, "ELF is OpenBSD
// executable"; 0022 is not needed there): static (/bin/echo, /bin/sh: OpenBSD's /bin is static), dynamic
// (/usr/bin/env, node) and the script. MEASURED 2026-12-22 on OpenBSD 8.0 amd64 (report-t2e4c-ob-amd64.txt). A /sbin
// program on both (sysctl, plan 2e Task 7: review focus 4 names /sbin), with the output it is expected to print.
const HOST_TOOLS = {
  netbsd: {
    os: 'NetBSD', node: '/usr/pkg/bin/node',
    elves: [['/bin/echo', ['hi']], ['/rescue/sh', ['-c', 'echo hi']],
      ['/sbin/sysctl', ['-n', 'kern.ostype'], /^NetBSD\n$/]],
  },
  openbsd: {
    os: 'OpenBSD', node: '/usr/local/bin/node',
    elves: [['/bin/echo', ['hi']], ['/bin/sh', ['-c', 'echo hi']], ['/usr/bin/env', ['echo', 'hi']],
      ['/sbin/sysctl', ['-n', 'kern.ostype'], /^OpenBSD\n$/]],
  },
};
test('patch 0022: host tools run natively (NetBSD x64, OpenBSD x64)', (t) => {
  const host = HOST_TOOLS[process.platform];
  if (!host || process.arch !== 'x64') return t.skip('NetBSD x64 and OpenBSD x64 only');
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const script = path.join(c.tmp, 'host-script.sh');
  fs.writeFileSync(script, '#!/bin/sh\necho "script ran $1"\n', { mode: 0o755 });
  const cases = [
    ...host.elves.map(([bin, targs, out = /^hi\n$/]) => [bin, targs, out, true]),
    [script, ['ok'], /^script ran ok\n$/, false],
  ];
  if (fs.existsSync(host.node)) cases.push([host.node, ['--version'], /^v\d+\.\d+\.\d+\n$/, true]);
  else t.diagnostic(`${host.node} is not installed: not tried`);
  const foreign = new RegExp(`can't emulate: ELF is ${host.os} executable`);
  for (const mode of MODES) {
    for (const [bin, targs, out, elf] of cases) {
      const r = execVia(c, mode, bin, targs);
      assertNoBlinkCrash(r);
      if (elf) assert.ok(r.log.includes(`${bin}: can't emulate: ELF is ${host.os} executable`), r.what);
      else assert.match(r.log, foreign, r.what); // the script's /bin/sh
      assert.match(r.stdout, out, r.what);
      assert.strictEqual(r.status, 0, r.what);
    }
  }
});

// Patch 0028: readlink() of the guest's own /proc/self/fd/N (and /proc/<its pid>/fd/N), which Linux answers with the
// path fd N is open on, symlinks resolved; Bun uses that as realpath(). A host with no such /proc entry (OpenBSD has
// no procfs; NetBSD only when mounted) answered ENOENT, NetBSD's procfs EINVAL for a file (its fd/N is a link only for
// a directory: MEASURED 2026-12-22 on NetBSD 11.1 amd64, "file: readlink(/proc/self/fd/4) failed: Invalid argument"
// with 0028 as first written), and Claude Code under baude on OpenBSD stopped with "Can't
// access working directory" (plan 2e Task 4a, ktrace: open(cwd) = 10, then readlinkat(AT_FDCWD, "/proc/self/fd/10")
// ENOENT). 0028 answers from the path Blink recorded at the open. MEASURED 2026-12-22 (report-t2e4c-*.txt): on OpenBSD
// 8.0 amd64 with 0001-0027 every readlink case failed ("readlink(/proc/self/fd/3) failed: No such file or directory"),
// with 0028 all ok; on linux-x64 all ok with and without 0028 (the host's procfs answers there, and 0028 only runs
// when it does not).
test('patch 0028: readlink of the guest\'s own /proc/self/fd/N names the file it is open on, /proc or no /proc', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = buildStatic(t, c, 'procfd');
  if (!bin) return;
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(c.tmp, 'procfd-')));
  const link = `${dir}-link`;
  fs.symlinkSync(dir, link);
  const want = ['dir', 'dir-by-pid', 'file', 'openat', 'through-symlink', 'short', 'not-open']
    .map((w) => `${w}: ok\n`).join('');
  for (const args of [['-m', bin, dir, link], [bin, dir, link]]) {
    const r = runGuest(c, args);
    assert.strictEqual(r.stdout, want, `${args.join(' ')}: ${r.stderr.slice(0, 2000)}`);
    assert.strictEqual(r.status, 0, `${args.join(' ')}: exited ${r.status} (signal ${r.signal})`);
  }
});

// Patch 0029: preadv2 and pwritev2 are (fd, iov, iovcnt, pos_l, pos_h, flags) on x86-64 Linux; Blink took the flags
// from pos_h, so a call at the current position with pos_h -1 was refused with EINVAL (blink.log: flags 0xffffffff)
// and real flags at an offset below 4 GiB were dropped; flags it saw it refused with EINVAL where Linux answers
// EOPNOTSUPP. Claude Code's preadv2(tty, iov, 1, -1, RWF_NOWAIT) got EINVAL, and the REPL exited at the first key typed
// at its prompt (that Bun drops the input on EINVAL and falls back on EOPNOTSUPP is inferred: UNVERIFIED). The guest
// makes raw syscalls. MEASURED 2026-12-22 (US Eastern) in baude-dev (Linux 5.15): natively all 15 cases ok on ext4,
// all but file-nowait on overlayfs (EOPNOTSUPP: Linux's answer there depends on the filesystem; Blink reads a regular
// file on any). Under Blink, -m and linear alike: 0001-0028, 8 fail (EINVAL, unknown-flag reading 5 bytes,
// file-write-nowait writing); 0029's first revision 7 and its second 4 (the patch header lists them); with 0029 all ok.
test('patch 0029: preadv2 and pwritev2 read flags from the sixth argument and answer them as Linux does', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = buildStatic(t, c, 'preadv2');
  if (!bin) return;
  const file = path.join(fs.mkdtempSync(path.join(c.tmp, 'preadv2-')), 'f');
  const want = ['pipe-pos_h-minus-1', 'pipe-pos_h-0', 'pipe-hipri', 'unknown-flag', 'pipe-nowait', 'pipe-offset-espipe',
    'pwritev2-pipe', 'file-offset', 'file-offset-pos_h-1', 'file-nowait', 'file-read-dsync', 'file-read-sync',
    'file-write-nowait', 'file-dsync', 'bad-fd'].map((w) => `${w}: ok\n`).join('');
  for (const args of [['-m', bin, file], [bin, file]]) {
    const r = runGuest(c, args);
    assert.strictEqual(r.stdout, want, `${args.join(' ')}: ${r.stderr.slice(0, 2000)}`);
    assert.strictEqual(r.status, 0, `${args.join(' ')}: exited ${r.status} (signal ${r.signal})`);
  }
});

// Patch 0030: a guest path /proc/self/fd/N/REST (or /proc/<its pid>/fd/N/REST) names REST under the directory fd N is
// open on: Linux's fd/N is a link the kernel follows. Claude Code's Write tool renames its temp file that way, and on
// NetBSD 11 arm64 the host answered renameat(AT_FDCWD, "/proc/self/fd/11/w1.txt.tmp...") with EROFS (ktrace,
// report-mocknb-arm64.txt; the guest code that builds the path, Bun's or musl's, is UNVERIFIED). 0030 turns such a path
// into REST under dirfd N on every host. The guest makes raw syscalls and carries Linux's answers. On a host whose
// /proc follows fd/N (Linux) the first leg passes with or without 0030; the second runs the guest in a Blink
// restricted root (BLINK_OVERLAYS=ROOT), where no /proc is under the root, so it fails without 0030 on every host.
// 0030 also takes /proc/thread-self/fd/ and /dev/fd/, makes a bare chdir("/proc/self/fd/N") fchdir(N), and records a
// file opened that way by its name, so 0028's readlink answers that (fix round 1, after review).
// MEASURED 2026-12-23 (US Eastern) in baude-dev (Linux 5.15.112): natively all 75 cases as wanted (overlayfs). Under
// Blink, -m and linear alike: the first leg all as wanted with 0001-0029, 0030 as first committed, and 0030 now; the
// second leg 61 of 75 not as wanted with 0001-0029 (ENOENT), 14 with 0030 as first committed (the new cases), none
// now. NetBSD 11 arm64 (report-nb30-arm64.txt, cksum 471075450 9811), the first leg with the 50 cases of 0030 as
// first committed: 0001-0029 31 not as wanted (rename, renameat and renameat2 "-1 30", EROFS), 0030 none; with the 75
// cases of fix round 1 (report-nb30b-arm64.txt, cksum 2263741146 9828): 0001-0029 45 'want' lines (44-45 cases),
// fix round 1 none. Fix round 2 added bad-dirfd-renameat and bad-dirfd-linkat (EBADF natively; second leg of 77 with
// 0001-0029: 63 not as wanted; "61 of 75" above recounts as 62), not run off Linux: UNVERIFIED.
test('patch 0030: paths through /proc/self/fd/N/ name the files under fd N\'s directory, /proc or no /proc', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = buildStatic(t, c, 'procfddir');
  if (!bin) return;
  const want = ['openat-creat: 0 0', 'write: 3 0', 'open: 0 0', 'rename: 0 0', 'renameat: 0 0', 'renameat2: 0 0',
    'y-is-there: 0 0', 'stat: 0 0', 'stat-size: 3 0', 'fstatat: 0 0', 'access: 0 0', 'faccessat: 0 0', 'chmod: 0 0',
    'fchmodat: 0 0', 'mode: 416 0', 'utimensat: 0 0', 'symlinkat: 0 0', 'symlink: 0 0', 'readlink: 1 0',
    'readlinkat: 1 0', 'link: 0 0', 'linkat: 0 0', 'nlink: 3 0', 'mkdir: 0 0', 'mkdirat: 0 0', 'chdir: 0 0',
    'chdir-landed: 0 0', 'fchdir-back: 0 0', 'unlink: 0 0', 'unlinkat: 0 0', 'unlinkat-symlink: 0 0',
    'unlinkat-removedir: 0 0', 'rmdir: 0 0', 'gone: -1 2', 'pid-open-creat: 0 0', 'pid-stat: 0 0', 'pid-rename: 0 0',
    'pid-unlink: 0 0', 'pid-gone: -1 2', 'dotdot: 0 0', 'double-slash: 0 0', 'dirfd-ignored: 0 0',
    'not-open-stat: -1 2', 'not-open-creat: -1 2', 'not-open-rename: -1 2', 'bad-dirfd-renameat: -1 9',
    'bad-dirfd-linkat: -1 9', 'file-fd-stat: -1 20', 'file-fd-creat: -1 20', 'missing: -1 2', 'leading-zero: -1 2',
    'thread-self-stat: 0 0', 'devfd-stat: 0 0', 'devfd-rename: 0 0', 'thread-self-rename: 0 0',
    'unlink-dir-mkdir: 0 0', 'unlink-dir: -1 21', 'unlink-dir-rmdir: 0 0',
    'chdir-bare: 0 0', 'chdir-bare-landed: 0 0', 'chdir-bare-back: 0 0',
    'chdir-bare-slash: 0 0', 'chdir-bare-slash-landed: 0 0', 'chdir-bare-slash-back: 0 0', 'chdir-bare-pid: 0 0',
    'chdir-bare-pid-landed: 0 0', 'chdir-bare-pid-back: 0 0', 'chdir-bare-devfd: 0 0', 'chdir-bare-devfd-landed: 0 0',
    'chdir-bare-devfd-back: 0 0', 'chdir-bare-not-open: -1 2', 'chdir-bare-file: -1 20', 'readlink-recorded: 0 0',
    'symlink-text: 0 0', 'symlink-text-kept: 0 0', 'symlink-text-unlink: 0 0', 'cleanup: 0 0']
    .map((w) => `${w}\n`).join('');
  const root = fs.mkdtempSync(path.join(c.tmp, 'procfddir-root-'));
  fs.copyFileSync(bin, path.join(root, 'procfddir'));
  fs.chmodSync(path.join(root, 'procfddir'), 0o755);
  for (const mode of [['-m'], []]) {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(c.tmp, 'procfddir-'))); // readlink-recorded wants DIR/y
    const legs = [
      [`host root, ${mode.join(' ') || 'linear'}`, [...mode, bin, dir], blinkOpts(c)],
      [`restricted root, ${mode.join(' ') || 'linear'}`, [...mode, '/procfddir', '/w'], blinkOpts(c)],
    ];
    fs.rmSync(path.join(root, 'w'), { recursive: true, force: true });
    fs.mkdirSync(path.join(root, 'w'));
    legs[1][2].env.BLINK_OVERLAYS = root;
    for (const [what, args, opts] of legs) {
      const r = spawnSync(path.join(c.out, 'blink'), args, opts);
      assert.strictEqual(r.stdout, want, `${what}: ${r.stderr.slice(0, 2000)}`);
      assert.strictEqual(r.status, 0, `${what}: exited ${r.status} (signal ${r.signal})`);
    }
  }
});

// Patch 0031: the arch the patch takes, sysctl hw.machine_arch where the host answers it (NetBSD), else uname's
// machine (os.machine()). NetBSD's sysctl is /sbin's, often not on a user's PATH.
function hostArch() {
  for (const sysctl of ['/sbin/sysctl', '/usr/sbin/sysctl', 'sysctl']) {
    const r = spawnSync(sysctl, ['-n', 'hw.machine_arch'], { encoding: 'utf8' });
    if (r.error && r.error.code === 'ENOENT') continue;
    const arch = r.status === 0 ? r.stdout.trim() : '';
    return arch || os.machine();
  }
  return os.machine();
}

// Patch 0031: Blink's uname told the guest "Linux 4.5.0-blink-1.1.0" and nothing more, so a program that describes
// its environment from uname (Claude Code 2.1.353's system prompt: "OS Version: Linux 4.5.0-blink-1.1.0") named Linux
// while the shell it spawns runs on the host. The release now goes on with " on <host sysname> <host release> <host
// arch>", whole fields only, to fit; sysname and machine stay Linux's. MEASURED 2026-12-23 in baude-dev (Linux
// 5.15.112 x86_64): 0001-0030, "release=4.5.0-blink-1.1.0", no " on ".

// The release before patch 0031, LINUX_VERSION "-blink-" BLINK_VERSION: Blink's version as `blink -v` prints it (the
// same BLINK_VERSION), after Linux's 4.5.0 (tunables.h's LINUX_VERSION, which `blink -v` does not print).
function oldRelease(c) {
  const r = spawnSync(path.join(c.out, 'blink'), ['-v'], blinkOpts(c));
  const m = /^Blink Virtual Machine (\S+) /m.exec(r.stdout || '');
  assert.ok(m, `blink -v: ${r.stdout}${r.stderr}`);
  return `4.5.0-blink-${m[1]}`;
}

function unameFields(stdout) {
  const field = (k) => (new RegExp(`^${k}=(.*)$`, 'm').exec(stdout) || [])[1];
  return { sysname: field('sysname'), release: field('release'), machine: field('machine'), len: field('release-len') };
}

test('patch 0031: uname\'s release starts as before and names the real host', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = buildStatic(t, c, 'unamerel');
  if (!bin) return;
  const old = oldRelease(c);
  // os.type() is uname(3)'s sysname (libuv), the same the patch reads; os.release() its release.
  const host = `${os.type()} ${os.release()} `;
  for (const args of [['-m', bin], ['-m', '-j', bin], [bin], ['-j', bin]]) {
    const what = args.join(' ');
    const r = runGuest(c, args);
    assert.strictEqual(r.status, 0, `${what}: exited ${r.status} (signal ${r.signal}): ${r.stderr}`);
    const { sysname, release, machine, len } = unameFields(r.stdout);
    assert.ok(release !== undefined, `${what}: no release line in ${JSON.stringify(r.stdout)}`);
    // Each host's log records what it gave (the five-host re-gate reads it).
    t.diagnostic(`${args[0] === '-m' ? '-m' : 'linear'}: release=${JSON.stringify(release)}`);
    assert.ok(release.length <= 64, `${what}: release is ${release.length} bytes: ${JSON.stringify(release)}`);
    assert.strictEqual(len, String(release.length), `${what}: ${r.stdout}`);
    const at = release.indexOf(' on ');
    assert.ok(at > 0, `${what}: no " on " in ${JSON.stringify(release)}`);
    assert.strictEqual(release.slice(0, at), old, `${what}: the part before " on " in ${JSON.stringify(release)}`);
    // Whole fields only: as much of " on <sysname> <release> <arch>" as fits, never a partial word or a trailing space.
    const tail = release.slice(at);
    const full = ` on ${host}${hostArch()}`;
    assert.ok(full.startsWith(tail) && (tail === full || full[tail.length] === ' '),
      `${what}: ${JSON.stringify(tail)} is not whole fields of ${JSON.stringify(full)}`);
    if (old.length + full.length <= 64) assert.strictEqual(tail, full, `${what}: ${release}`);
    assert.strictEqual(sysname, 'Linux', `${what}: ${r.stdout}`);
    assert.strictEqual(machine, 'x86_64', `${what}: ${r.stdout}`);
  }
});

// Patch 0031's fitting and fallback, through a host uname() the test chooses: test/fixtures/blink/unameshim.c,
// LD_PRELOADed into Blink. Linux hosts only (a dynamically linked Blink, a host `cc`). Blink reads the host once per
// process, so each case is its own run. The leading part is 17 bytes, " on Linux" 9 more: 26 used of 64.
test('patch 0031: a host field that does not fit whole, or is empty, is left out with its separator; a failed uname gives the old release', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  if (process.platform !== 'linux') return t.skip('LD_PRELOAD of a host uname(): Linux hosts only');
  const c = setup();
  const bin = buildStatic(t, c, 'unamerel');
  if (!bin) return;
  const so = path.join(c.tmp, 'unameshim.so');
  const cc = spawnSync('cc', ['-shared', '-fPIC', '-O1', '-o', so, path.join(__dirname, 'fixtures', 'blink', 'unameshim.c')],
    { encoding: 'utf8' });
  if (cc.error) return t.skip(`no host cc to build the uname shim: ${cc.error.message}`);
  assert.strictEqual(cc.status, 0, `cc unameshim.c: ${cc.stderr}`);
  const old = oldRelease(c);
  const p = `${old} on Linux`;
  const rel = (n) => 'r'.repeat(n);
  const cases = [
    // [what, env, the release wanted]
    ['all fit, exactly 64', { UNAMESHIM_RELEASE: rel(30), UNAMESHIM_MACHINE: 'x86_64' }, `${p} ${rel(30)} x86_64`],
    ['the arch does not fit whole', { UNAMESHIM_RELEASE: rel(35), UNAMESHIM_MACHINE: 'x86_64' }, `${p} ${rel(35)}`],
    ['the release fills 64 exactly', { UNAMESHIM_RELEASE: rel(37), UNAMESHIM_MACHINE: 'x86_64' }, `${p} ${rel(37)}`],
    ['the release does not fit whole', { UNAMESHIM_RELEASE: rel(38), UNAMESHIM_MACHINE: 'x86_64' }, p],
    ['an empty release is left out with its separator', { UNAMESHIM_RELEASE: '', UNAMESHIM_MACHINE: 'x86_64' },
      `${p} x86_64`],
    ['all three empty: the old release', { UNAMESHIM_SYSNAME: '', UNAMESHIM_RELEASE: '', UNAMESHIM_MACHINE: '' }, old],
    ['uname fails', { UNAMESHIM_FAIL: '1' }, old],
  ];
  for (const [what, env, want] of cases) {
    const opts = blinkOpts(c);
    opts.env = { ...opts.env, ...env, LD_PRELOAD: so };
    const r = spawnSync(path.join(c.out, 'blink'), [bin], opts);
    assert.strictEqual(r.status, 0, `${what}: exited ${r.status} (signal ${r.signal}): ${r.stderr}`);
    const { release } = unameFields(r.stdout);
    if (what === 'all fit, exactly 64' && release && release.includes(' on ') && !release.includes(rel(30))) {
      return t.skip(`LD_PRELOAD did not reach Blink's uname(): ${JSON.stringify(release)}`);
    }
    assert.strictEqual(release, want, what);
  }
});

// Patch 0008: under -m, Blink a46517e's JIT reserved the memory operand of movsd %xmm,mem as 16 bytes, read-only.
// When those 16 bytes crossed a page, the store landed in a stash that was never written back; with the next page
// unmapped, the reservation faulted. The interpreter was right, so only a JIT'd loop shows it. MEASURED 2026-12-20
// without 0008, -m: "next-page-mapped: lost=19999" (every store after the first, which the interpreter ran), and
// SIGSEGV (139) with the next page unmapped. In Claude Code under baude this was the hang-no-output class.
test('patch 0008: a JIT\'d movsd store to the last 8 bytes of a page is kept, and reads stop at the operand', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = buildStatic(t, c, 'xmmedge');
  if (!bin) return;
  for (const unmap of ['0', '1']) {
    for (const args of [['-m', bin, unmap], [bin, unmap]]) {
      const r = runGuest(c, args);
      assert.strictEqual(r.status, 0, `${args.join(' ')}: exited ${r.status} (signal ${r.signal}): ${r.stdout}${r.stderr}`);
      assert.strictEqual(r.stdout, 'lost=0\n', args.join(' '));
    }
  }
});

// Patch 0009: when Blink a46517e's JIT runs out of blocks, ForceJitBlocksToRetire() hands every block back for reuse
// at once, but a thread looping in already-chained paths never leaves them, so the next paths are written over the
// code it is running. Here a thread spins in one JIT'd loop while the main thread runs enough distinct generated code
// to exhaust the JIT several times. MEASURED 2026-12-20 without 0009, -m: SIGSEGV (139) in spinner() at a garbage
// address about 5 s in; with it: "calls=ok spinner=ok" in about 8 s. Linear mode (not baude's) runs out of time with
// and without 0009 once the JIT is exhausted (UNVERIFIED cause), so this runs under -m only.
test('patch 0009: a thread looping in JIT code keeps running correctly while another thread exhausts the JIT', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = buildStatic(t, c, 'jitretire');
  if (!bin) return;
  const r = runGuest(c, ['-m', bin]);
  assert.strictEqual(r.status, 0, `-m: exited ${r.status} (signal ${r.signal}): ${r.stdout}${r.stderr.slice(0, 2000)}`);
  assert.strictEqual(r.stdout, 'calls=ok spinner=ok\n');
});

// Patches 0011 and 0012 fix bugs that exist only when the HOST is aarch64: the JIT's inlining of micro-ops with a
// branch past their first ret (0011), and the portable fast add/adc carry that compared against a sign-extended
// immediate (0012). On an x64 host these tests therefore pass with and without the patches (measured 2026-12-20 on x64 against a
// 0001-0010 build; x64 hosts use other code for both); they are regression tests for arm64 hosts. Failing-before evidence is the linux-arm64 run recorded
// in docs/baude-reliability.md ("linux-arm64") from the arm64 agent's EVIDENCE.txt and EVIDENCE-0012.txt (Ubuntu
// 24.04 arm64, Apple M1): without 0011 the minsd loop died of SIGSEGV; without 0012 loop32 and the setc variants
// were wrong in the JIT and right under -j. The fixture sources live in test/fixtures/blink/.

test('patch 0011: a JIT\'d minsd with a RIP-relative memory operand loads the right value (aarch64 host bug)', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = buildStatic(t, c, 'minsd');
  if (!bin) return;
  for (const variant of ['plain', 'aftercas', 'addsd']) {
    for (const args of [['-m', bin, variant], [bin, variant]]) {
      const r = runGuest(c, args);
      assert.strictEqual(r.status, 0, `${args.join(' ')}: exited ${r.status} (signal ${r.signal}): ${r.stdout}${r.stderr.slice(0, 2000)}`);
      assert.match(r.stdout, new RegExp(`^${variant}: 0 of 200000 wrong$`, 'm'), args.join(' '));
    }
  }
});

test('patch 0012: CF is right after a JIT\'d add/adc with a negative immediate (aarch64 host bug)', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = buildStatic(t, c, 'addcf');
  if (!bin) return;
  for (const args of [['-m', bin], ['-m', '-j', bin], [bin], ['-j', bin]]) {
    const r = runGuest(c, args);
    assert.strictEqual(r.status, 0, `${args.join(' ')}: exited ${r.status} (signal ${r.signal}): ${r.stdout}${r.stderr.slice(0, 2000)}`);
    for (const name of ['loop32', 'add32', 'add32b', 'add16', 'add8', 'adc32']) {
      assert.match(r.stdout, new RegExp(`^${name}: 0 of 100000 wrong$`, 'm'), `${args.join(' ')}: ${r.stdout}`);
    }
  }
});

// Runs fixture `name` with `args` under -m and without it, with the JIT and with the interpreter alone, and wants its exit
// status 0 and `out`.
function fixtureRight(t, name, out, args = []) {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = buildStatic(t, c, name);
  if (!bin) return;
  for (const mode of [['-m'], [], ['-m', '-j'], ['-j']]) {
    // SIGKILL: a Blink that waits for its bus lock doesn't get to SIGTERM
    const r = spawnSync(path.join(c.out, 'blink'), [...mode, bin, ...args], { ...blinkOpts(c), killSignal: 'SIGKILL' });
    const what = `${[...mode, bin, ...args].join(' ')}: exited ${r.status} (signal ${r.signal}): ${r.stdout}${r.stderr.slice(0, 2000)}`;
    assert.strictEqual(r.status, 0, what);
    assert.match(r.stdout, out, what);
  }
}

test('patches 0036, 0038: direct memory maps, faults and execs as Linux does', (t) => {
  fixtureRight(t, 'linmap', /^reserve: ok\nbss-tail: ok\nnull-guard: ok\nprot-fault: ok\nunmapped-fault: ok\nexec-xstack: ok\n$/);
});

test('patches 0037, 0039: the forced DONTNEED path restores private pages', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  let out = process.env.BLINK_BUILT_DONTNEED_KEEPS;
  if (!out && process.env.BLINK_BUILT) return t.skip('set BLINK_BUILT_DONTNEED_KEEPS to test the forced build');
  if (!out) {
    out = path.join(c.tmp, 'bkeeps');
    const r = spawnSync('/bin/sh', [SCRIPT, out], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, BLINK_DONTNEED_KEEPS: '1' } });
    assert.strictEqual(r.status, 0, r.stderr);
  }
  assert.strictEqual(fs.readFileSync(path.join(out, 'dontneed-keeps'), 'utf8'), '1\n');
  const bin = buildStatic(t, c, 'dnanon');
  if (!bin) return;
  for (const mode of [['-m'], ['-m', '-j'], [], ['-j']]) {
    const r = spawnSync(path.join(out, 'blink'), [...mode, bin], blinkOpts(c));
    assert.strictEqual(r.status, 0, `${mode}: ${r.stdout}${r.stderr}`);
    assert.strictEqual(r.stdout, 'anon-private: ok\n');
  }
  const split = buildStatic(t, c, 'dnsplit');
  if (!split) return;
  // Linux's ordinary DONTNEED does not behave like the BSD hosts in -m,
  // where the forced compile path uses MADV_FREE. Direct mode uses 0039.
  const modes = process.platform === 'linux' ? [[], ['-j']] : [['-m'], ['-m', '-j'], [], ['-j']];
  for (const mode of modes) {
    const r = spawnSync(path.join(out, 'blink'), [...mode, split], blinkOpts(c));
    assert.strictEqual(r.status, 0, `${mode}: ${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /^2m-replaced: ok$/m);
  }
  const cap = buildStatic(t, c, 'dncap');
  if (!cap) return;
  for (const mode of modes) {
    const log = path.join(c.tmp, 'blink.log');
    fs.rmSync(log, { force: true });
    const r = spawnSync(path.join(out, 'blink'), [...mode, cap], blinkOpts(c));
    assert.strictEqual(r.status, 0, `${mode}: ${r.stdout}${r.stderr}`);
    assert.strictEqual(r.stdout, 'source: ok\nfallback: ok\nreplaced: ok\n');
    if (!mode.includes('-m')) {
      const entries = fs.readFileSync(log, 'utf8').match(/original private file is unavailable/g) || [];
      assert.strictEqual(entries.length, 1, `${mode}: identity refusal must be logged once`);
    }
  }
  if (process.platform === 'linux') {
    const trunc = buildStatic(t, c, 'dntrunc');
    if (!trunc) return;
    for (const mode of [[], ['-j']]) {
      const r = spawnSync(path.join(out, 'blink'), [...mode, trunc],
        { ...blinkOpts(c, 5000), killSignal: 'SIGKILL' });
      assert.notStrictEqual(r.signal, 'SIGKILL', `${mode}: truncated mapping hung`);
      assert.strictEqual(r.status, 0, `${mode}: ${r.stdout}${r.stderr}`);
      assert.strictEqual(r.stdout, ['read-write', 'read-only'].map((w) =>
        `${w}: madvise rc=0 errno=0\n${w}: below eof ok\n${w}: past eof SIGBUS\n`).join('') + 'alive\n');
    }
  }
});

// Patch 0043: NetBSD 11.0_RC2 arm64 in a VM starts every process with FPCR.FZ set, so Blink's guests took denormals
// for zero. test/fixtures/blink/dazshim.c, LD_PRELOADed into Blink, starts it so on a Linux host. A static Blink never
// loads it, and there this test can say nothing, so it skips rather than pass.
test('patch 0043: the guest sees denormals though the host process started with them flushed to zero', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  if (process.platform !== 'linux' || !['x64', 'arm64'].includes(process.arch)) {
    return t.skip('LD_PRELOAD of a constructor: linux-x64 and linux-arm64 hosts only');
  }
  const c = setup();
  const bin = buildStatic(t, c, 'denormal');
  if (!bin) return;
  const so = path.join(c.tmp, 'dazshim.so');
  const cc = spawnSync('cc', ['-shared', '-fPIC', '-O1', '-o', so, path.join(__dirname, 'fixtures', 'blink', 'dazshim.c')],
    { encoding: 'utf8' });
  if (cc.error) return t.skip(`no host cc to build dazshim: ${cc.error.message}`);
  assert.strictEqual(cc.status, 0, `cc dazshim.c: ${cc.stderr}`);
  for (const preload of [undefined, so]) {
    for (const mode of [['-m'], [], ['-m', '-j'], ['-j']]) {
      const loaded = path.join(c.tmp, 'dazshim.loaded');
      fs.rmSync(loaded, { force: true });
      const opts = blinkOpts(c);
      if (preload) opts.env = { ...opts.env, LD_PRELOAD: preload, DAZSHIM_LOADED: loaded };
      const r = spawnSync(path.join(c.out, 'blink'), [...mode, bin], opts);
      if (preload && !fs.existsSync(loaded)) {
        return t.skip('this Blink did not load the LD_PRELOADed shim (a static one, or another libc): nothing was tested');
      }
      assert.strictEqual(r.status, 0, `${mode.join(' ')}, shim ${!!preload}: exited ${r.status} (signal ${r.signal}): `
        + `${r.stdout}${r.stderr.slice(0, 2000)}`);
    }
  }
});

test('patch 0044: pop to memory makes the address from rsp after the pop, and pops nothing if it faults', (t) => {
  fixtureRight(t, 'popmem', /^1111 2222 77\n$/);
  fixtureRight(t, 'lockfault', /^pop to memory that faults pops nothing: 1$/m, ['pop']);
});

// The order that 0045 is about shows on a weakly ordered CPU only; see its header. This is the bug it found on the way.
test('patch 0045: fnstenv and fnsave across the end of a page', (t) => {
  fixtureRight(t, 'x87env', /^fnstenv: 0 of 29 places wrong\nfnsave: 0 of 109 places wrong\n$/);
});

test('patch 0046: an instruction that faults half way over a page boundary has stored nothing', (t) => {
  fixtureRight(t, 'lockfault', /^mov that faults stores nothing: 1$/m, ['stale']);
});

// Without the patch these hang, and the runner's timeout ends them.
test('patch 0047: a locked instruction that faults, or whose process is killed, leaves no lock behind', (t) => {
  fixtureRight(t, 'lockfault', /^locked instructions that fault let go: 1$/m, ['held']);
  fixtureRight(t, 'lockfault', /^a process killed in a locked instruction doesn't stop the others: 1$/m, ['killed']);
});

// An earlier version took a lock from its holder after a second. With that all of these fail, but for `group` now and then.
// On a host without PTHREAD_PROCESS_SHARED (NetBSD) a child had a bus of its own, and the ones that count updates failed.
test('patch 0047: a bus lock is taken from a dead process at once, and from one that lives never', (t) => {
  for (const [name, line] of [
    ['stopped', 'a stopped process loses no update'],
    ['group', 'a process stopped for long loses no update'],
    ['child', 'a killed child is waited for by nobody'],
    ['sibling', 'a killed sibling is waited for by nobody'],
    ['grandchild', 'a killed grandchild is waited for by nobody'],
    ['bystander', 'a stopped process holds up nobody who needs nothing of it'],
    ['fds', 'a killed process that reused all descriptors is waited for by nobody'],
  ]) fixtureRight(t, 'lockholder', new RegExp(`^${line}: 1$`, 'm'), [name]);
});

// Fails without the patches on any host with two CPUs; with one CPU it can hardly fail. The lines are the fixture's:
// where the operand is, and what runs against `lock add`.
test('patches 0048 to 0051: locked instructions lose none of each other\'s updates, on aligned words, across cache lines and across pages', (t) => {
  const names = ['xor', 'inc-dec', 'xadd', 'btc', 'bts-btr', 'cmpxchg', 'cmpxchg8b'];
  const lines = [...[...names, 'cmpxchg16b'].map((n) => `word ${n}`), ...names.map((n) => `line ${n}`), ...names.map((n) => `page ${n}`)];
  fixtureRight(t, 'lockatomic', new RegExp(`^${lines.map((l) => `${l}: 0 of 5 rounds lost something\n`).join('')}cmpxchg8b that fails: rax=1 rdx=2\n$`));
});

test('patch 0049: lock bt is an invalid instruction, on memory that is not there too', (t) => {
  fixtureRight(t, 'lockfault', /^lock bt is invalid: 1\nlock bt is invalid on memory that isn't there: 1\n$/, ['lockbt']);
});

test('patch 0052: the flags of scas, lodsl into rax, and maskmovdqu across the end of a page', (t) => {
  fixtureRight(t, 'strops', /^maskmovdqu across a page: 1$/m);
  fixtureRight(t, 'lockfault', /^maskmovdqu that faults stores nothing: 1$/m, ['maskmov']);
});

// rostore.txt is what the fixture prints on x86-64 Linux without Blink.
test('patch 0054: stores to a read-only page fault as on x86, and change nothing', (t) => {
  const want = fs.readFileSync(path.join(__dirname, 'fixtures', 'blink', 'rostore.txt'), 'utf8');
  fixtureRight(t, 'rostore', new RegExp(`^${want.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
});

// Right before the patch too on x86-64 and arm64 hosts, whose compilers make one access of a small memcpy(), but for the
// last kind, a rep movsq onto itself, if clang compiled Blink.
test('patch 0055: an aligned load or store of up to 8 bytes is seen whole', (t) => {
  if (['arm', 'ia32', 'mips', 'mipsel', 'ppc'].includes(process.arch)) return t.skip('a 32-bit host moves 8 bytes as two times 4');
  fixtureRight(t, 'onepiece', /^(?:[a-z0-9 ]+: whole\n){24}$/);
});

// Without the patch a child hangs on OS X 10.9, whose mutexes remember who waited for them at the fork. This file skips on
// macOS (hostWhy()), so that was measured with the skip taken out. On linux-x64 it passes without the patch too: there it
// checks that fork and posix_spawn work beside threads.
test('patch 0056: a child of a program with threads runs and ends, whatever the threads were doing at the fork', (t) => {
  fixtureRight(t, 'fkmt', /^(?:(?:fork|posix_spawn) while threads (?:sleep and wake|map memory): 1\n){4}$/);
});

// Without the patch a mode fails at its first line, where the parent's wake counts a waiter of the child, and most hang in
// one of the last two.
test('patch 0057: a process killed in a futex call leaves the futexes of its family as they were', (t) => {
  fixtureRight(t, 'futexkill', /^(?:[a-zA-Z0-9_, ]+: 1\n){10}$/);
});

// Patches 0013 and 0014: the JIT on NetBSD. Upstream (fd4e51a, "Fix some NetBSD build errors / See #24") left HAVE_JIT
// undefined on NetBSD, because PaX MPROTECT refused its mprotect() calls (jart/blink#24), and its configure takes the
// host arch from `uname -m`, which is "evbarm" on NetBSD/arm64, so it never sets JIT_POSSIBLE (and the compiler flags
// that come with it) there. `blink -v` says nothing about the JIT either way (MEASURED 2026-12-20: the same lines on
// NetBSD 11 arm64 without 0013, report-t1.txt, and on linux-x64 with the JIT), so it cannot tell. `-h` lists `-j` only
// when HAVE_JIT is defined, and make.log carries -fno-align-functions only when configure set JIT_POSSIBLE.
// With 0013 and not 0014, every guest that fills a page of JIT code died of "assertion failed: !Mprotect(addr, size,
// PROT_READ | PROT_EXEC, "jit") (EACCES)" (spike report-step6.txt, 6c); with both, they ran, and bench ran 10.8x
// faster.
test('the JIT is built in: -h offers -j, and configure set the JIT\'s compiler flags (patch 0013)', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const r = run(c, ['-h']);
  assert.strictEqual(r.status, 0, `blink -h exited ${r.status}: ${r.stderr}`);
  assert.match(r.stdout, /^\s+-j\s+disable jit$/m, `blink -h has no -j, so HAVE_JIT is undefined:\n${r.stdout}`);
  const log = path.join(c.out, 'make.log');
  assert.ok(fs.existsSync(log), `${log} is missing: BLINK_BUILT names a build older than make.log`);
  assert.match(fs.readFileSync(log, 'utf8'), / -fno-align-functions /, 'configure did not set JIT_POSSIBLE');
});

// Patch 0026: Blink's JIT copies micro-op function bodies out of Blink's own code (uop.c, CallMicroOp), so that code
// must be readable. OpenBSD 8.0's cc links amd64 code execute-only by default (a PT_LOAD with PF_X and no PF_R), and a
// data read of a code page that has not run yet is then a SIGSEGV, even on a CPU without PKU. MEASURED 2026-12-22,
// OpenBSD 8.0 amd64 (plan 2e Task 4b, xo.c): default link, 2 of 17 code pages read and 15 faulted; with
// -Wl,--no-execute-only 17 read. Blink 0001-0025 there died at a guest's first JIT'd path, "terminating due to SIGSEGV
// (rip=0x401000 code=2 faultaddr=<in its own code>)". Every executable segment must be readable, on every host.
function elfLoadFlags(file) {
  const b = fs.readFileSync(file);
  assert.strictEqual(b.toString('latin1', 0, 4), '\x7fELF', `${file} is not ELF`);
  assert.strictEqual(b[4], 2, `${file} is not ELF64`);
  assert.strictEqual(b[5], 1, `${file} is not little-endian`);
  const phoff = Number(b.readBigUInt64LE(0x20));
  const phentsize = b.readUInt16LE(0x36);
  const phnum = b.readUInt16LE(0x38);
  const loads = [];
  for (let i = 0; i < phnum; i++) {
    const o = phoff + i * phentsize;
    if (b.readUInt32LE(o) === 1) loads.push(b.readUInt32LE(o + 4));  // PT_LOAD: p_flags
  }
  return loads;
}

test('Blink\'s own code is readable, which its JIT needs to copy micro-ops (patch 0026)', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const loads = elfLoadFlags(path.join(c.out, 'blink'));
  const exec = loads.filter((f) => f & 1);
  assert.ok(exec.length > 0, `no executable PT_LOAD: ${loads}`);
  for (const f of exec) assert.ok(f & 4, `an executable PT_LOAD is not readable (p_flags ${f}): execute-only code`);
});

// The JIT's own counters (blink -Z, on stderr): `jit_hooks_installed` counts paths that went live, and
// `jit_memory_refused` (patch 0025) the times it found no memory to put code in.
function jitStat(stderr, name) {
  const m = stderr.match(new RegExp(`^${name}\\s+=\\s+(\\d+)$`, 'm'));
  return m ? Number(m[1]) : 0;
}

// What patch 0025 writes to stderr (Blink's ERRF, once) when the JIT finds no memory and runs as under -j.
const NOJITMEM = /jit: (no memory for JIT code within \d+ MB of blink's own code|the host refused memory for JIT code)/;

test('the JIT ran: paths went live, and none with -j (patches 0014, 0025)', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = buildStatic(t, c, 'minsd');
  if (!bin) return;
  const jit = runGuest(c, ['-Z', '-m', bin, 'plain']);
  assert.strictEqual(jit.status, 0,
    `exited ${jit.status} (signal ${jit.signal}): ${jit.stdout}${jit.stderr.slice(0, 2000)}`);
  assert.match(jit.stdout, /^plain: 0 of 200000 wrong$/m);
  assert.ok(jitStat(jit.stderr, 'jit_hooks_installed') > 0, `no JIT path went live:\n${jit.stderr.slice(0, 2000)}`);
  assert.strictEqual(jitStat(jit.stderr, 'jit_memory_refused'), 0, 'the host refused the JIT memory (patch 0025)');
  assert.doesNotMatch(jit.stderr, NOJITMEM, 'the JIT said it is off (patch 0025)');
  const nojit = runGuest(c, ['-Z', '-j', '-m', bin, 'plain']);
  assert.strictEqual(nojit.status, 0, `-j: exited ${nojit.status}: ${nojit.stderr.slice(0, 2000)}`);
  assert.strictEqual(jitStat(nojit.stderr, 'jit_hooks_installed'), 0, 'control: -j installs no path');
});

// MEASURED (spike, NetBSD 11 arm64, 0001-0014): N=2e7 0.24 s with the JIT, 2.38 s on a NOJIT build; 2026-12-20
// linux-x64 (0001-0015): 0.22 s with the JIT and 7.1 s under -j. NetBSD 11.1 amd64 (plan 2d Task 4): 0.8x with
// 0001-0022, the loop's path staged in a page nothing filled, so it ran interpreted to the end; 30.6x with patch 0023,
// which makes a hot staged path live (see its header). OpenBSD 8.0 amd64 (plan 2e Task 1): about 1x, the JIT's .bss
// memory is immutable there and the JIT was off without a word; patch 0025 maps it anonymously.
test('bench is at least 5x faster with the JIT than with -j, with the same sum (patches 0014, 0023, 0025)', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = path.join(path.dirname(c.hello), 'bench-x64-static');
  guest('bench-static', bin);
  const timed = (args) => {
    const t0 = process.hrtime.bigint();
    const r = spawnSync(path.join(c.out, 'blink'), args, blinkOpts(c, 120000));
    assert.strictEqual(r.status, 0,
      `${args.join(' ')}: exited ${r.status} (signal ${r.signal}): ${r.stderr.slice(0, 2000)}`);
    return { out: r.stdout, ms: Number(process.hrtime.bigint() - t0) / 1e6 };
  };
  const jit = timed(['-m', bin, '20000000']);
  const interp = timed(['-j', '-m', bin, '20000000']);
  assert.match(jit.out, /^n=20000000 s=\d+\n$/);
  assert.strictEqual(jit.out, interp.out, 'the JIT and the interpreter disagree');
  const ratio = interp.ms / jit.ms;
  t.diagnostic(`bench N=2e7: JIT ${Math.round(jit.ms)} ms, -j ${Math.round(interp.ms)} ms, ${ratio.toFixed(1)}x`);
  assert.ok(ratio >= 5,
    `only ${ratio.toFixed(1)}x faster with the JIT (${Math.round(jit.ms)} ms vs ${Math.round(interp.ms)} ms)`);
});

// A Blink with a quarter-size JIT (patch 0014's BLINK_JIT_MEMORY_SIZE=8126464, the size patch 0010's amplifier used:
// 31 blocks instead of 124), which retires its blocks about 4 times as often. Built here, or BLINK_BUILT_QUARTER names
// one (build-blink.sh's OUTDIR, built with BLINK_JIT_MEMORY_SIZE=8126464).
const QUARTER_JIT = '8126464';
let quarter = null;
function quarterWhy() {
  if (process.env.BLINK_BUILT_QUARTER || !process.env.BLINK_BUILT) return null;
  return `BLINK_BUILT is set but BLINK_BUILT_QUARTER is not: build one with BLINK_JIT_MEMORY_SIZE=${QUARTER_JIT} sh `
    + 'scripts/build-blink.sh OUTDIR';
}
function setupQuarter() {
  if (quarter) return quarter;
  const c = setup();
  let out = process.env.BLINK_BUILT_QUARTER;
  if (!out) {
    out = path.join(path.dirname(c.hello), 'bq');
    const r = spawnSync('/bin/sh', [SCRIPT, out], {
      encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, BLINK_JIT_MEMORY_SIZE: QUARTER_JIT },
    });
    assert.strictEqual(r.status, 0, `build-blink.sh (quarter JIT) exited ${r.status}:\n${r.stdout}\n${r.stderr}`);
  }
  quarter = { ...c, out };
  return quarter;
}

// Block retirement, which on NetBSD (0014) maps a block afresh each time it is handed out again.
// Control: jitstage with 1 thread, 1 round and 3072 functions retires no block with the normal JIT and some with the
// quarter one (MEASURED 2026-12-20 linux-x64: 0 and 104), so the knob took. jitretire (patch 0009's guest) retires
// blocks under either.
test('with a quarter-size JIT, which retires blocks all the time, the JIT fixtures still pass (patch 0014)', (t) => {
  const skip = why() || quarterWhy();
  if (skip) return t.skip(skip);
  const c = setup();
  const q = setupQuarter();
  const stage = buildStatic(t, c, 'jitstage');
  const minsd = stage && buildStatic(t, c, 'minsd');
  const addcf = minsd && buildStatic(t, c, 'addcf');
  const retire = addcf && buildStatic(t, c, 'jitretire');
  if (!retire) return;
  const retired = (b, args) => {
    const r = runGuest(b, ['-Z', '-m', ...args]);
    assert.strictEqual(r.status, 0,
      `${args.join(' ')}: exited ${r.status} (signal ${r.signal}): ${r.stdout}${r.stderr.slice(0, 2000)}`);
    return { out: r.stdout, n: jitStat(r.stderr, 'jit_blocks_retired') };
  };
  assert.strictEqual(retired(c, [stage, '1', '1', '3072']).n, 0, 'control: the normal JIT retires no block here');
  assert.ok(retired(q, [stage, '1', '1', '3072']).n > 0, 'control: the quarter JIT retires blocks here');
  for (const variant of ['plain', 'aftercas', 'addsd']) {
    assert.match(retired(q, [minsd, variant]).out, new RegExp(`^${variant}: 0 of 200000 wrong$`, 'm'));
  }
  const cf = retired(q, [addcf]).out;
  for (const name of ['loop32', 'add32', 'add32b', 'add16', 'add8', 'adc32']) {
    assert.match(cf, new RegExp(`^${name}: 0 of 100000 wrong$`, 'm'), cf);
  }
  const jr = retired(q, [retire]);
  assert.strictEqual(jr.out, 'calls=ok spinner=ok\n');
  assert.ok(jr.n > 0, 'jitretire retired no block');
});

// Patch 0015: on a host without rwx memory (NetBSD under PaX MPROTECT, OpenBSD, so FinishJit() stages paths and
// CommitJit_() installs them once their page is sealed rx), CommitJit_() checked that no retirement happened since
// the path was started and then installed it without jit->lock, as FinishJit() did before patch 0010. A retirement in
// between installs a path whose direct jumps lead into a block just retired; once that block is handed out again, a
// thread that takes the path runs whatever is there. jitstage: 4 threads make new code and re-run recent code whose
// paths jump straight into older ones, under the quarter-size JIT. MEASURED 2026-12-20 on NetBSD 11 arm64: with
// 0001-0014 8/8 runs died (SIGSEGV, SIGTRAP) within 9 s; with 0001-0015 8/8 right; also on linux-x64 with a scratch
// build that takes the staged path (see the 0015 patch header). On an rwx host the guest passes either way.
test('paths that jump into each other, installed while blocks retire, run right under a quarter-size JIT '
  + '(patch 0015)', (t) => {
  const skip = why() || quarterWhy();
  if (skip) return t.skip(skip);
  const c = setup();
  const q = setupQuarter();
  const bin = buildStatic(t, c, 'jitstage');
  if (!bin) return;
  const r = spawnSync(path.join(q.out, 'blink'), ['-Z', '-m', bin], blinkOpts(c, 300000));
  assert.strictEqual(r.status, 0, `exited ${r.status} (signal ${r.signal}): ${r.stdout}${r.stderr.slice(0, 2000)}`);
  assert.strictEqual(r.stdout, 'threads=4 rounds=4 functions=4096 wrong=0\n');
  assert.ok(jitStat(r.stderr, 'jit_blocks_retired') > 0, 'no block was retired');
});

// Patch 0025: a Blink whose JIT memory cannot be put within reach of Blink's own code (a 4 GB JIT, BLINK_JIT_MEMORY_SIZE
// =4294967296: farther than a rel32 or an arm64 BL can reach, from below the image or above it) must say so once on
// stderr and in -Z (jit_memory_refused), and run the guest right without the JIT, as under -j; with -j it says
// nothing. Built here, or BLINK_BUILT_HUGEJIT names one. Before 0025 the JIT went off without a word (plan 2e Task 1
// on OpenBSD: only "failed to mmap() jit block: EPERM" in blink.log, and bench about 1x).
const HUGE_JIT = '4294967296';
let hugejit = null;
function hugejitWhy() {
  if (process.env.BLINK_BUILT_HUGEJIT || !process.env.BLINK_BUILT) return null;
  return `BLINK_BUILT is set but BLINK_BUILT_HUGEJIT is not: build one with BLINK_JIT_MEMORY_SIZE=${HUGE_JIT} sh `
    + 'scripts/build-blink.sh OUTDIR';
}
function setupHugejit() {
  if (hugejit) return hugejit;
  const c = setup();
  let out = process.env.BLINK_BUILT_HUGEJIT;
  if (!out) {
    out = path.join(path.dirname(c.hello), 'bh');
    const r = spawnSync('/bin/sh', [SCRIPT, out], {
      encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, BLINK_JIT_MEMORY_SIZE: HUGE_JIT },
    });
    assert.strictEqual(r.status, 0, `build-blink.sh (4 GB JIT) exited ${r.status}:\n${r.stdout}\n${r.stderr}`);
  }
  hugejit = { ...c, out };
  return hugejit;
}

test('a JIT that gets no memory within reach of Blink\'s code says so once and runs the guest as -j does (patch 0025)',
  (t) => {
    const skip = why() || hugejitWhy();
    if (skip) return t.skip(skip);
    const c = setup();
    const h = setupHugejit();
    const bin = buildStatic(t, c, 'minsd');
    if (!bin) return;
    const r = runGuest(h, ['-Z', '-m', bin, 'plain']);
    assert.strictEqual(r.status, 0, `exited ${r.status} (signal ${r.signal}): ${r.stdout}${r.stderr.slice(0, 2000)}`);
    assert.match(r.stdout, /^plain: 0 of 200000 wrong$/m);
    const said = r.stderr.split('\n').filter((l) => NOJITMEM.test(l));
    assert.strictEqual(said.length, 1, `want one "jit: no memory ..." line on stderr:\n${r.stderr.slice(0, 2000)}`);
    assert.ok(jitStat(r.stderr, 'jit_memory_refused') > 0, 'jit_memory_refused is 0');
    assert.strictEqual(jitStat(r.stderr, 'jit_hooks_installed'), 0, 'a path went live without JIT memory');
    const j = runGuest(h, ['-Z', '-j', '-m', bin, 'plain']);
    assert.strictEqual(j.status, 0, `-j: exited ${j.status}: ${j.stderr.slice(0, 2000)}`);
    assert.doesNotMatch(j.stderr, NOJITMEM, 'with -j the JIT was not expected, so nothing is said');
    assert.strictEqual(jitStat(j.stderr, 'jit_memory_refused'), 0);
  });
