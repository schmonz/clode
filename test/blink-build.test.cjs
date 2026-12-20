'use strict';
// blink-build.test.cjs — scripts/build-blink.sh builds the pinned, patched Blink and extracts the pinned musl
// loader; the built blink must run a static x86-64 ELF (plain and under -m), serve eventfd2 (patch 0002), map more
// file-or-shared pages under -m than the host's map count allows (patch 0003), exit with the guest's status while
// another thread is blocked (patch 0006), zero or reload pages on madvise(MADV_DONTNEED) (patch 0007), keep a JIT'd
// movsd store at the end of a page (patch 0008), keep a thread's JIT code alive while the JIT is exhausted (patch
// 0009), run a RIP-relative minsd and negative-immediate add carries right on an aarch64 host (patches 0011, 0012),
// and its build log must show what patch 0001 lets through.
// Runs on Linux x64 and arm64 hosts alike (Blink is built for the host; the x86-64 guests are built with the cross
// compiler of test/baude-guest.cjs off x64). It fetches the pinned Blink
// commit and the Alpine apk, so it is an online test: it skips under CLODE_OFFLINE=1 unless BLINK_BUILT names an
// already-built OUTDIR (the output of build-blink.sh), which skips the build and the network.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { hostWhy, compileGuest } = require('./baude-guest.cjs');

const REPO = path.resolve(__dirname, '..');
const SCRIPT = path.join(REPO, 'scripts', 'build-blink.sh');
const HELLO_S = path.join(__dirname, 'fixtures', 'blink', 'hello.S');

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
  // The fixture is assembled here, not committed as a binary: only hello.S is tracked.
  const hello = path.join(tmp, 'hello-x64-static');
  compileGuest(['-nostdlib', '-static', '-o', hello, HELLO_S]);
  ctx = { out, hello };
  return ctx;
}

function run(c, args) {
  return spawnSync(path.join(c.out, 'blink'), args, { encoding: 'utf8', timeout: 60000 });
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
  const cpuidS = path.join(path.dirname(c.hello), 'cpuid.S');
  fs.writeFileSync(cpuidS, [
    '.globl _start', '.text', '_start:',
    ' movl $1,%eax', ' xorl %ecx,%ecx', ' cpuid', ' shrl $28,%ecx', ' andl $1,%ecx', ' movl %ecx,%r12d',
    ' movl $7,%eax', ' xorl %ecx,%ecx', ' cpuid', ' shrl $5,%ebx', ' andl $1,%ebx',
    ' leal (%rbx,%r12,2),%ebx', ' addb $48,%bl', ' movb %bl,-1(%rsp)',
    ' movl $1,%eax', ' movl $1,%edi', ' leaq -1(%rsp),%rsi', ' movl $1,%edx', ' syscall',
    ' movl $60,%eax', ' xorl %edi,%edi', ' syscall', '',
  ].join('\n'));
  const bin = path.join(path.dirname(c.hello), 'cpuid-x64-static');
  compileGuest(['-nostdlib', '-static', '-o', bin, cpuidS]);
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
test('patch 0001: the oversized frame is a warning in the build log, not an error', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const log = path.join(c.out, 'make.log');
  if (!fs.existsSync(log)) return t.skip(`${log} is missing: BLINK_BUILT names a build older than make.log`);
  const text = fs.readFileSync(log, 'utf8');
  assert.match(text, /warning: the frame size of \d+ bytes is larger than 16384 bytes \[-Wframe-larger-than=\]/);
  assert.doesNotMatch(text, /-Werror=frame-larger-than/);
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
  const limit = Number(fs.readFileSync('/proc/sys/vm/max_map_count', 'utf8'));
  if (!(limit > 0) || limit > 1 << 20) return t.skip(`vm.max_map_count is ${limit}; a mapping past it is too large`);
  const size = (limit + 4096) * 4096;
  assert.ok(size / 4096 > limit, 'the mapping has more pages than the host allows maps');
  const src = path.join(path.dirname(c.hello), 'bigmap.S');
  fs.writeFileSync(src, [
    '.globl _start', '.text', '_start:',
    ' movl $9,%eax', ' xorl %edi,%edi', ` movabsq $${size},%rsi`, ' movl $3,%edx', ' movl $0x21,%r10d',
    ' movq $-1,%r8', ' xorl %r9d,%r9d', ' syscall',
    ' cmpq $-4096,%rax', ' ja fail',
    ' movb $1,(%rax)', ` movabsq $${size - 1},%rcx`, ' movb $1,(%rax,%rcx)',
    ' leaq ok(%rip),%rsi', ' movl $7,%edx', ' xorl %ebx,%ebx', ' jmp out',
    'fail:', ' leaq bad(%rip),%rsi', ' movl $6,%edx', ' movl $1,%ebx',
    'out:', ' movl $1,%eax', ' movl $1,%edi', ' syscall', ' movl $60,%eax', ' movl %ebx,%edi', ' syscall',
    '.section .rodata', 'ok: .ascii "mapped\\n"', 'bad: .ascii "nomap\\n"', '',
  ].join('\n'));
  const bin = path.join(path.dirname(c.hello), 'bigmap-x64-static');
  compileGuest(['-nostdlib', '-static', '-o', bin, src]);
  const r = run(c, ['-m', bin]);
  assert.strictEqual(r.status, 0, `exited ${r.status} (signal ${r.signal}): ${r.stdout}${r.stderr.slice(0, 500)}`);
  assert.strictEqual(r.stdout, 'mapped\n');
});

// Patch 0006: exit_group with another thread blocked in a host call. Blink tells each other thread to stop with SIGSYS;
// the EINTR it got was taken as "no guest signal, restart the call", so a thread in read() of an idle pipe,
// epoll_wait() or pause() blocked again until the 2 s kill deadline, and was then SIGKILLed, which kills the whole
// process: the parent saw 137, not the guest's status. MEASURED 2026-12-19 on the unpatched build: each of the three
// exited 137 after 2.2 s; real Claude Code 2.1.353 under baude exited 137 for `-p hi`, `doctor` and `mcp list`, whose
// native exits are 1, 0 and 0. The guest (static, glibc, pthreads) blocks a thread one of those ways, then exit(3).
const BLOCKED_C = `
#include <pthread.h>
#include <stdlib.h>
#include <sys/epoll.h>
#include <unistd.h>
static int how, p[2];
static void *block(void *x) {
  char c;
  struct epoll_event ev;
  if (how == 0) (void)!read(p[0], &c, 1);
  else if (how == 1) epoll_wait(epoll_create1(0), &ev, 1, -1);
  else pause();
  return x;
}
int main(int argc, char **argv) {
  pthread_t t;
  how = atoi(argv[1]);
  if (pipe(p)) return 9;
  pthread_create(&t, 0, block, 0);
  usleep(200000);
  exit(3);
}
`;

test('patch 0006: exit_group returns the guest\'s status at once while another thread is blocked', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const src = path.join(path.dirname(c.hello), 'blocked.c');
  fs.writeFileSync(src, BLOCKED_C);
  const bin = path.join(path.dirname(c.hello), 'blocked-x64-static');
  try { compileGuest(['-static', '-pthread', '-O1', '-o', bin, src]); } catch (e) {
    if (e.staticLibcMissing) return t.skip(`no static libc to link with: ${e.message}`);
    throw e;
  }
  for (const [how, what] of [['0', 'read'], ['1', 'epoll_wait'], ['2', 'pause']]) {
    const t0 = process.hrtime.bigint();
    const r = spawnSync(path.join(c.out, 'blink'), ['-m', bin, how], {
      encoding: 'utf8', timeout: 60000, cwd: path.dirname(c.hello), env: { ...process.env, BLINK_LOG_FILENAME: '/dev/null' },
    });
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    assert.strictEqual(r.status, 3, `${what}: exited ${r.status} (signal ${r.signal}) ${r.stderr}`);
    assert.ok(ms < 1500, `${what}: took ${Math.round(ms)} ms, i.e. waited out the kill deadline`);
  }
});

// Builds a static glibc guest from C source in the fixture dir, or returns null when the host has no static libc.
function buildStatic(t, c, name, source, extra = []) {
  const src = path.join(path.dirname(c.hello), `${name}.c`);
  fs.writeFileSync(src, source);
  const bin = path.join(path.dirname(c.hello), `${name}-x64-static`);
  try { compileGuest(['-static', '-O1', ...extra, '-o', bin, src]); } catch (e) {
    if (e.staticLibcMissing) { t.skip(`no static libc to link with: ${e.message}`); return null; }
    throw e;
  }
  return bin;
}

function runGuest(c, args) {
  return spawnSync(path.join(c.out, 'blink'), args, {
    encoding: 'utf8', timeout: 60000, cwd: path.dirname(c.hello), env: { ...process.env, BLINK_LOG_FILENAME: '/dev/null' },
  });
}

// Patch 0007: Blink a46517e answered madvise(MADV_DONTNEED) with 0 and did nothing, so the guest read its stale
// bytes where Linux gives zeros (private anonymous) or the file again (private file); a shared page keeps its bytes
// on both. MEASURED 2026-12-20 without 0007: "anon-private-advised: byte 0 is 0xab, want 0" and "file-private: byte
// 0 is 0x58, want 0x46", under -m and in linear mode; native Linux prints ok for all five. In Claude Code under
// baude the stale bytes were the segv-raise-setjmp and bun-panic-connecting-socket crashes (docs/baude-reliability.md).
const DONTNEED_C = `
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>
static int bad;
static void check(const char *what, const unsigned char *p, int c) {
  for (int i = 0; i < 4096; ++i)
    if (p[i] != c) { printf("%s: byte %d is %#x, want %#x\\n", what, i, p[i], c); bad = 1; return; }
  printf("%s: ok\\n", what);
}
int main(void) {
  unsigned char *a, *s, *f;
  int fd;
  char path[] = "dontneed.XXXXXX";
  a = mmap(0, 3 * 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  memset(a, 0xab, 3 * 4096);
  if (madvise(a + 4096, 4096, MADV_DONTNEED)) { perror("madvise"); return 2; }
  check("anon-private-advised", a + 4096, 0);
  check("anon-private-before", a, 0xab);
  check("anon-private-after", a + 8192, 0xab);
  s = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
  memset(s, 0xcd, 4096);
  madvise(s, 4096, MADV_DONTNEED);
  check("anon-shared", s, 0xcd);
  if ((fd = mkstemp(path)) == -1) { perror("mkstemp"); return 2; }
  unlink(path);
  memset(a, 'F', 4096);
  if (write(fd, a, 4096) != 4096) { perror("write"); return 2; }
  f = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE, fd, 0);
  memset(f, 'X', 4096);
  madvise(f, 4096, MADV_DONTNEED);
  check("file-private", f, 'F');
  return bad;
}
`;

test('patch 0007: madvise(MADV_DONTNEED) zeroes private anonymous pages and reloads private file pages', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = buildStatic(t, c, 'dontneed', DONTNEED_C);
  if (!bin) return;
  const want = ['anon-private-advised', 'anon-private-before', 'anon-private-after', 'anon-shared', 'file-private']
    .map((w) => `${w}: ok\n`).join('');
  for (const args of [['-m', bin], [bin]]) {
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
const DNLINEAR_C = `
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>
int main(void) {
  static const unsigned char ret7[] = {0xb8, 7, 0, 0, 0, 0xc3}, ret42[] = {0xb8, 42, 0, 0, 0, 0xc3};
  unsigned char buf[4096] = {0}, *f, *p;
  char path[] = "dnlinear.XXXXXX";
  int fd, i, r, e, bad = 0;
  long sum = 0;
  if ((fd = mkstemp(path)) == -1) { perror("mkstemp"); return 2; }
  unlink(path);
  memcpy(buf, ret7, sizeof(ret7));
  if (write(fd, buf, 4096) != 4096) { perror("write"); return 2; }
  f = mmap(0, 4096, PROT_READ | PROT_WRITE | PROT_EXEC, MAP_PRIVATE, fd, 0);
  if (f == MAP_FAILED) { perror("mmap"); return 2; }
  memcpy(f, ret42, sizeof(ret42));  // the private copy now returns 42
  for (i = 0; i < 100000; ++i) sum += ((int (*)(void))f)();
  if (sum != 4200000) { printf("jit-reset: before: sum %ld\\n", sum); bad = 1; }
  if (madvise(f, 4096, MADV_DONTNEED)) { perror("madvise"); return 2; }
  r = ((int (*)(void))f)();  // the file's code again
  if (r == 7) printf("jit-reset: ok\\n"); else { printf("jit-reset: got %d, want 7\\n", r); bad = 1; }
  p = mmap(0, 3 * 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  memset(p, 0xab, 3 * 4096);
  munmap(p + 4096, 4096);
  errno = 0;
  r = madvise(p, 3 * 4096, MADV_DONTNEED);
  e = errno;
  printf("hole: rc=%d errno=%s first=%#x last=%#x\\n", r, e == ENOMEM ? "ENOMEM" : "other", p[0], p[8192]);
  // a DONTNEED over a large never-mapped range (above Blink's guest stack, below a native mmap base) must touch
  // nothing: in linear mode it lands on Blink's own memory
  errno = 0;
  r = madvise((void *)0x500000000000, 0x280000000000, MADV_DONTNEED);
  e = errno;
  printf("unmapped: rc=%d errno=%s\\n", r, e == ENOMEM ? "ENOMEM" : "other");
  printf("alive\\n");
  return bad;
}
`;

test('patch 0007: madvise(MADV_DONTNEED) follows the guest page table in linear mode too, and resets JIT paths', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = buildStatic(t, c, 'dnlinear', DNLINEAR_C);
  if (!bin) return;
  const want = 'jit-reset: ok\nhole: rc=-1 errno=ENOMEM first=0 last=0\nunmapped: rc=-1 errno=ENOMEM\nalive\n';
  for (const args of [['-m', bin], [bin]]) {
    const r = runGuest(c, args);
    assert.strictEqual(r.status, 0, `${args.join(' ')}: exited ${r.status} (signal ${r.signal}): ${r.stdout}${r.stderr.slice(0, 2000)}`);
    assert.strictEqual(r.stdout, want, args.join(' '));
  }
});

// Patch 0008: under -m, Blink a46517e's JIT reserved the memory operand of movsd %xmm,mem as 16 bytes, read-only.
// When those 16 bytes crossed a page, the store landed in a stash that was never written back; with the next page
// unmapped, the reservation faulted. The interpreter was right, so only a JIT'd loop shows it. MEASURED 2026-12-20
// without 0008, -m: "next-page-mapped: lost=19999" (every store after the first, which the interpreter ran), and
// SIGSEGV (139) with the next page unmapped. In Claude Code under baude this was the hang-no-output class.
const XMMEDGE_C = `
#include <stdio.h>
#include <stdlib.h>
#include <sys/mman.h>
int main(int argc, char **argv) {
  int unmap = atoi(argv[1]), lost = 0;
  char *p = mmap(0, 8192, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (p == MAP_FAILED) return 2;
  if (unmap) munmap(p + 4096, 4096);
  double *slot = (double *)(p + 4096 - 8);
  for (int i = 0; i < 20000; ++i) {
    double v = i, s = 1;
    __asm__ volatile("movsd %1,%0" : "=m"(*slot) : "x"(v));
    __asm__ volatile("addsd %1,%0" : "+x"(s) : "m"(*slot));
    if (s != v + 1) ++lost;
  }
  printf("lost=%d\\n", lost);
  return lost != 0;
}
`;

test('patch 0008: a JIT\'d movsd store to the last 8 bytes of a page is kept, and reads stop at the operand', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = buildStatic(t, c, 'xmmedge', XMMEDGE_C);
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
const JITRETIRE_C = `
#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#define NFUNC 8192
#define FUNCSZ 1024
#define ROUNDS 4
static atomic_int stop;
static void *spinner(void *arg) {
  unsigned long x = 1, sum = 0, n = 0, y = 1, s2 = 0, i;
  (void)arg;
  while (!atomic_load_explicit(&stop, memory_order_relaxed)) {
    x = x * 6364136223846793005ul + 1442695040888963407ul;
    sum += x >> 33;
    ++n;
  }
  for (i = 0; i < n; ++i) {
    y = y * 6364136223846793005ul + 1442695040888963407ul;
    s2 += y >> 33;
  }
  return (void *)(unsigned long)(sum == s2 && n > 0);
}
int main(void) {
  unsigned char *code, *p;
  unsigned long want = 0, got = 0, r;
  pthread_t th;
  void *ok;
  int f, j, k;
  code = mmap(0, (unsigned long)NFUNC * FUNCSZ, PROT_READ | PROT_WRITE | PROT_EXEC,
              MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (code == MAP_FAILED) { perror("mmap"); return 2; }
  for (f = 0; f < NFUNC; ++f) {  // f(): rax = 0; rax += imm, many times; ret
    p = code + (unsigned long)f * FUNCSZ;
    *p++ = 0x31, *p++ = 0xc0;  // xor %eax,%eax
    for (j = 0; p + 7 < code + (unsigned long)(f + 1) * FUNCSZ; ++j) {
      unsigned imm = (unsigned)(f * 131 + j * 7) & 0x7fffffff;
      *p++ = 0x48, *p++ = 0x05;  // add $imm,%rax
      memcpy(p, &imm, 4), p += 4;
      want += imm;
    }
    *p++ = 0xc3;  // ret
  }
  want *= ROUNDS;
  if (pthread_create(&th, 0, spinner, 0)) { perror("pthread_create"); return 2; }
  for (k = 0; k < ROUNDS; ++k) {
    for (f = 0; f < NFUNC; ++f) {
      r = ((unsigned long (*)(void))(code + (unsigned long)f * FUNCSZ))();
      got += r;
    }
  }
  atomic_store(&stop, 1);
  pthread_join(th, &ok);
  printf("calls=%s spinner=%s\\n", got == want ? "ok" : "BAD", ok ? "ok" : "BAD");
  return !(got == want && ok);
}
`;

test('patch 0009: a thread looping in JIT code keeps running correctly while another thread exhausts the JIT', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = buildStatic(t, c, 'jitretire', JITRETIRE_C, ['-pthread']);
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
const MINSD_C = fs.readFileSync(path.join(__dirname, 'fixtures', 'blink', 'minsd.c'), 'utf8');
const ADDCF_C = fs.readFileSync(path.join(__dirname, 'fixtures', 'blink', 'addcf.c'), 'utf8');

test('patch 0011: a JIT\'d minsd with a RIP-relative memory operand loads the right value (aarch64 host bug)', (t) => {
  const skip = why();
  if (skip) return t.skip(skip);
  const c = setup();
  const bin = buildStatic(t, c, 'minsd', MINSD_C);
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
  const bin = buildStatic(t, c, 'addcf', ADDCF_C);
  if (!bin) return;
  for (const args of [['-m', bin], [bin]]) {
    const r = runGuest(c, args);
    assert.strictEqual(r.status, 0, `${args.join(' ')}: exited ${r.status} (signal ${r.signal}): ${r.stdout}${r.stderr.slice(0, 2000)}`);
    for (const name of ['loop32', 'add32', 'add32b', 'add16', 'add8', 'adc32']) {
      assert.match(r.stdout, new RegExp(`^${name}: 0 of 100000 wrong$`, 'm'), `${args.join(' ')}: ${r.stdout}`);
    }
  }
});
