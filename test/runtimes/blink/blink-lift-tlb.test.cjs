'use strict';
// Exercises Blink's LIFT_MEMORY_TLB (kind 4) runtime contract without Remill.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { setup, blinkOpts, why } = require('../../lib/blink-harness.cjs');
const { compileGuest } = require('../../lib/baude-guest.cjs');

const TLB_SKIP = why() || (process.arch !== 'x64' && process.arch !== 'amd64'
  ? `TLB fixture uses x86-64 inline asm (host is ${process.arch})` : false);

const FIXTURES = path.join(path.dirname(path.dirname(__dirname)), 'fixtures', 'blink');
const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function parseElf(b) {
  const phoff = Number(b.readBigUInt64LE(32));
  const shoff = Number(b.readBigUInt64LE(40));
  const nph = b.readUInt16LE(56), nsh = b.readUInt16LE(60);
  const ph = [], sh = [];
  for (let i = 0; i < nph; i++) {
    const at = phoff + i * 56;
    ph.push({ type: b.readUInt32LE(at), off: Number(b.readBigUInt64LE(at + 8)),
      va: Number(b.readBigUInt64LE(at + 16)), size: Number(b.readBigUInt64LE(at + 32)) });
  }
  for (let i = 0; i < nsh; i++) {
    const at = shoff + i * 64;
    sh.push({ type: b.readUInt32LE(at + 4), off: Number(b.readBigUInt64LE(at + 24)),
      size: Number(b.readBigUInt64LE(at + 32)), link: b.readUInt32LE(at + 40),
      entsize: Number(b.readBigUInt64LE(at + 56)) });
  }
  function sym(name) {
    for (const sec of sh.filter(s => s.type === 2 || s.type === 11)) {
      const names = sh[sec.link];
      if (!names || !sec.entsize) continue;
      for (let at = sec.off; at + 24 <= sec.off + sec.size; at += sec.entsize) {
        const noff = b.readUInt32LE(at);
        const end = b.indexOf(0, names.off + noff);
        if (end < 0) continue;
        if (b.toString('utf8', names.off + noff, end) === name)
          return Number(b.readBigUInt64LE(at + 8));
      }
    }
    throw new Error(`missing symbol ${name}`);
  }
  function buildId() {
    for (const p of ph.filter(x => x.type === 4)) {
      for (let at = p.off; at + 12 <= p.off + p.size;) {
        const nsz = b.readUInt32LE(at), dsz = b.readUInt32LE(at + 4), type = b.readUInt32LE(at + 8);
        const name = at + 12, data = name + ((nsz + 3) & ~3), next = data + ((dsz + 3) & ~3);
        if (nsz === 4 && b.toString('ascii', name, name + 4) === 'GNU\0' && type === 3)
          return { addr: p.va + data - p.off, bytes: b.subarray(data, data + dsz) };
        at = next;
      }
    }
    throw new Error('no GNU build id');
  }
  return { sym, buildId };
}

function buildGuest(dir) {
  const bin = path.join(dir, 'lifttlb');
  compileGuest([
    '-static', '-O1', '-pthread', '-Wl,--build-id=sha1',
    path.join(FIXTURES, 'lifttlb.c'), '-o', bin,
  ], { name: 'lifttlb' });
  return bin;
}

function buildLib(c, opts = {}, dir = c.tmp) {
  const {
    abi = 2,
    memory = 4,
    skew = 0,
    extraSize = 0,
    name = 'tlblib.so',
  } = opts;
  const gbytes = fs.readFileSync(c.guest);
  const info = parseElf(gbytes);
  const id = info.buildId();
  const syms = {};
  for (const s of ['L_rw64', 'L_rw64_fault', 'L_rw64_end', 'L_read64', 'L_read64_fault', 'L_read64_end',
    'L_write64', 'L_write64_fault', 'L_write64_end', 'L_xadd64', 'L_xadd64_fault', 'L_xadd64_end',
    'L_spin', 'L_spin_end'])
    syms[s] = info.sym(s);
  const guestHex = sha256(gbytes);
  const mapHex = sha256(Buffer.from('tlb-test-map\n'));
  const trHex = sha256(Buffer.from('tlb-test-translator\n'));
  const hexBytes = h => Buffer.from(h, 'hex').reduce((a, x) => [...a, x], []).join(',');
  const src = path.join(dir, name + '.c');
  const out = path.join(dir, name);
  const ranges = [
    [syms.L_rw64, syms.L_rw64_end],
    [syms.L_read64, syms.L_read64_end],
    [syms.L_write64, syms.L_write64_end],
    [syms.L_xadd64, syms.L_xadd64_end],
    [syms.L_spin, syms.L_spin_end],
  ].sort((a, b) => a[0] - b[0]);

  // LiftLookup probes from the high three bits of the multiplicative hash.
  const slots = Array(8).fill('.quad 0');
  for (const name of ['rw64', 'read64', 'write64', 'xadd64', 'spin']) {
    const pc = syms['L_' + name];
    let slot = Math.imul(pc, 0x9e3779b1) >>> 29;
    while (slots[slot] !== '.quad 0') slot = (slot + 1) & 7;
    slots[slot] = `.long ${pc}, fn_${name}-.Lentries`;
  }

  fs.writeFileSync(src, `
#include <stdint.h>
#include "liftabi.h"

#ifndef LIFT_OFF_TLB
#define LIFT_OFF_TLB 1032
#define LIFT_OFF_TLB_FILL 1040
#define LIFT_OFF_TLB_SLOW 1048
#define LIFT_OFF_FAULT_PC 1056
#define LIFT_TLB_MASK 4095u
struct LiftTlbEnt { uint64_t tag, base; };
struct LiftTlb { struct LiftTlbEnt r[4096], w[4096]; };
#endif

typedef void *(*fill_fn)(void *, uint64_t, uint64_t, uint64_t);
typedef void (*slow_fn)(void *, uint64_t, uint64_t, void *);

static inline uint64_t rd64_u(void *p) {
  uint64_t v; __asm__ volatile("mov (%1), %0" : "=r"(v) : "r"(p) : "memory"); return v;
}
static inline void wr64_u(void *p, uint64_t v) {
  __asm__ volatile("mov %1, (%0)" :: "r"(p), "r"(v) : "memory");
}
static inline uint64_t tlb_r64(char *m, uint64_t pc, uint64_t va) {
  *(uint64_t *)(m + LIFT_OFF_FAULT_PC) = pc;
  if ((va & 4095) > 4096 - 8) {
    uint64_t v = 0;
    slow_fn sp = *(slow_fn *)(m + LIFT_OFF_TLB_SLOW);
    sp(m, va, 8, &v);
    return v;
  }
  struct LiftTlb *tlb = *(struct LiftTlb **)(m + LIFT_OFF_TLB);
  struct LiftTlbEnt *e = &tlb->r[(va >> 12) & LIFT_TLB_MASK];
  if (e->tag == ((va & ~4095ull) | 1)) return rd64_u((void *)(e->base + va));
  fill_fn fp = *(fill_fn *)(m + LIFT_OFF_TLB_FILL);
  return rd64_u(fp(m, va, 0, 8));
}
static inline void tlb_w64(char *m, uint64_t pc, uint64_t va, uint64_t val) {
  *(uint64_t *)(m + LIFT_OFF_FAULT_PC) = pc;
  if ((va & 4095) > 4096 - 8) {
    fill_fn fp = *(fill_fn *)(m + LIFT_OFF_TLB_FILL);
    fp(m, va, 1, 8);
    return;
  }
  struct LiftTlb *tlb = *(struct LiftTlb **)(m + LIFT_OFF_TLB);
  struct LiftTlbEnt *e = &tlb->w[(va >> 12) & LIFT_TLB_MASK];
  if (e->tag == ((va & ~4095ull) | 1)) { wr64_u((void *)(e->base + va), val); return; }
  fill_fn fp = *(fill_fn *)(m + LIFT_OFF_TLB_FILL);
  wr64_u(fp(m, va, 1, 8), val);
}
static inline void *tlb_ptr(char *m, uint64_t pc, uint64_t va, uint64_t wr, uint64_t sz) {
  *(uint64_t *)(m + LIFT_OFF_FAULT_PC) = pc;
  fill_fn fp = *(fill_fn *)(m + LIFT_OFF_TLB_FILL);
  if ((va & 4095) > 4096 - sz || (va & (sz - 1))) return fp(m, va, wr, 0);
  struct LiftTlb *tlb = *(struct LiftTlb **)(m + LIFT_OFF_TLB);
  struct LiftTlbEnt *e = &(wr ? tlb->w : tlb->r)[(va >> 12) & LIFT_TLB_MASK];
  if (e->tag == ((va & ~4095ull) | 1)) return (void *)(e->base + va);
  return fp(m, va, wr, sz);
}

static uint64_t pop_ret(char *m, uint64_t pc) {
  uint64_t rsp = *(uint64_t *)(m + LIFT_OFF_REGS + 4 * 8);
  uint64_t ra = tlb_r64(m, pc, rsp);
  *(uint64_t *)(m + LIFT_OFF_REGS + 4 * 8) = rsp + 8;
  return ra;
}

__attribute__((visibility("hidden"))) void *fn_rw64(void *mp, uint64_t pc, void *d) {
  (void)d;
  char *m = mp;
  uint64_t rdi = *(uint64_t *)(m + LIFT_OFF_REGS + 7 * 8);
  uint64_t v = tlb_r64(m, ${syms.L_rw64_fault}ull, rdi) + 10;
  tlb_w64(m, ${syms.L_rw64_fault}ull, rdi, v);
  *(uint64_t *)(m + LIFT_OFF_REGS + 0 * 8) = v;
  return (void *)pop_ret(m, ${syms.L_rw64_end}ull);
}
__attribute__((visibility("hidden"))) void *fn_read64(void *mp, uint64_t pc, void *d) {
  (void)d;
  char *m = mp;
  uint64_t rdi = *(uint64_t *)(m + LIFT_OFF_REGS + 7 * 8);
  uint64_t v = tlb_r64(m, ${syms.L_read64_fault}ull, rdi);
  *(uint64_t *)(m + LIFT_OFF_REGS + 0 * 8) = v;
  return (void *)pop_ret(m, ${syms.L_read64_end}ull);
}
__attribute__((visibility("hidden"))) void *fn_write64(void *mp, uint64_t pc, void *d) {
  (void)d;
  char *m = mp;
  uint64_t rdi = *(uint64_t *)(m + LIFT_OFF_REGS + 7 * 8);
  uint64_t rsi = *(uint64_t *)(m + LIFT_OFF_REGS + 6 * 8);
  tlb_w64(m, ${syms.L_write64_fault}ull, rdi, rsi);
  return (void *)pop_ret(m, ${syms.L_write64_end}ull);
}
__attribute__((visibility("hidden"))) void *fn_xadd64(void *mp, uint64_t pc, void *d) {
  (void)d;
  char *m = mp;
  uint64_t rdi = *(uint64_t *)(m + LIFT_OFF_REGS + 7 * 8);
  uint64_t rsi = *(uint64_t *)(m + LIFT_OFF_REGS + 6 * 8);
  uint64_t *p = tlb_ptr(m, ${syms.L_xadd64_fault}ull, rdi, 1, 8);
  uint64_t old = __atomic_fetch_add(p, rsi, __ATOMIC_SEQ_CST);
  *(uint64_t *)(m + LIFT_OFF_REGS + 6 * 8) = old;
  *(uint64_t *)(m + LIFT_OFF_REGS + 0 * 8) = old;
  return (void *)pop_ret(m, ${syms.L_xadd64_end}ull);
}
__attribute__((visibility("hidden"))) void *fn_spin(void *mp, uint64_t pc, void *d) {
  (void)d;
  char *m = mp;
  uint64_t rdi = *(uint64_t *)(m + LIFT_OFF_REGS + 7 * 8);
  for (;;) {
    uint64_t v = tlb_r64(m, ${syms.L_spin}ull, rdi);
    *(uint64_t *)(m + LIFT_OFF_REGS + 0 * 8) = v;
    if (v) return (void *)pop_ret(m, ${syms.L_spin_end}ull);
    if (__atomic_load_n((uint8_t *)(m + LIFT_OFF_ATTENTION), __ATOMIC_ACQUIRE))
      return (void *)pc;
  }
}

__asm__(".section .rodata\\n.balign 8\\n.Lentries:\\n"
        "${slots.join('\\n')}\\n"
        ".Lranges:\\n"
        ${ranges.map(([a, b]) => `".quad ${a},${b}\\n"`).join('')}
        ".Lid:\\n.byte ${Array.from(id.bytes).join(',')}\\n"
        ".section .data.rel.ro,\\"aw\\"\\n.balign 8\\n.globl lift_lib\\n"
        ".type lift_lib,%object\\nlift_lib:\\n"
        ".long 0x3154464c, ${abi}, ${memory}, 3, ${ranges.length}, ${id.bytes.length}\\n"
        ".quad ${skew}, ${id.addr}, .Lid, .Lentries, .Lranges\\n"
        ${abi === 2 ? `".byte ${hexBytes(guestHex)}\\n.byte ${hexBytes(mapHex)}\\n.byte ${hexBytes(trHex)}\\n"` : ''}
        ${extraSize ? `".space ${extraSize}\\n"` : ''}
        ".size lift_lib, .-lift_lib\\n.text\\n");
`);
  const cc = spawnSync(process.env.CC || 'cc', [
    '-shared', '-nostdlib', '-ffreestanding', '-fno-stack-protector',
    '-fno-asynchronous-unwind-tables', '-fno-builtin', '-fPIC', '-O2',
    '-Wl,-Bsymbolic', '-Wl,--hash-style=both', '-Wl,-z,noexecstack', '-Wl,-z,norelro',
    '-Wl,--no-undefined', '-Wl,--build-id=none',
    '-I', c.out,
    src, '-o', out,
  ], { encoding: 'utf8' });
  assert.equal(cc.status, 0, cc.stderr);
  return { path: out, expected: `${guestHex}:${mapHex}:${trHex}` };
}

let logSeq = 0;
function runGuest(c, mode, lib, envExtra = {}) {
  const log = path.join(c.tmp, `lift-${mode}-${++logSeq}.log`);
  const env = {
    ...process.env,
    BLINK_LOG_FILENAME: log,
    BLINK_LIFT: lib.path,
    BLINK_LIFT_EXPECTED: lib.expected,
    ...envExtra,
  };
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete env[k];
  }
  const r = spawnSync(path.join(c.out, 'blink'), ['-m', c.guest, mode], { encoding: 'utf8', timeout: 30000, env });
  const logText = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
  return { ...r, log: logText };
}

test('lift-tlb: refuses ABI 1 kind 4, non-zero skew, and oversized descriptor', { skip: TLB_SKIP }, t => {
  const c = setup(t);
  c.guest = buildGuest(c.tmp);
  const dir = path.join(c.tmp, 'tlb-bad');
  fs.mkdirSync(dir, { recursive: true });
  for (const [label, opts, want] of [
    ['abi1-kind4', { abi: 1, memory: 4, skew: 0, name: 'abi1.so' }, /expected ABI 2/],
    ['nonzero-skew', { abi: 2, memory: 4, skew: 0x20000000000, name: 'skew.so' }, /offset does not fit/],
    ['oversized-desc', { abi: 2, memory: 4, skew: 0, extraSize: 8, name: 'big.so' }, /bad ABI 2 descriptor/],
  ]) {
    const lib = buildLib(c, opts, dir);
    const r = runGuest(c, 'basic', lib, opts.abi === 1 ? { BLINK_LIFT_EXPECTED: undefined } : {});
    assert.equal(r.status, 0, `${label}: ${r.stderr}`);
    assert.match(r.log, want, `${label}: log=${r.log}`);
  }
  const lib = buildLib(c, { name: 'direct-refuse.so' }, dir);
  const rDirect = runGuest(c, 'basic', lib, { BAUDE_MEMORY: 'direct' });
  assert.equal(rDirect.status, 0, `baude-direct: ${rDirect.stderr}`);
  assert.match(rDirect.log, /direct memory requested/, `baude-direct: log=${rDirect.log}`);
  const rDirectExec = runGuest(c, 'reexec', lib, { BAUDE_MEMORY: 'direct' });
  assert.equal(rDirectExec.status, 0, `baude-direct-exec: ${rDirectExec.stderr}`);
  assert.match(rDirectExec.log, /direct memory requested/, `baude-direct-exec: log=${rDirectExec.log}`);
});

test('lift-tlb: runs fast, miss, cross-page, atomics, faults, SIGBUS, RWX, stale, stress, code change, quiesce, df, forkq, reexec', { skip: TLB_SKIP }, t => {
  const c = setup(t);
  c.guest = buildGuest(c.tmp);
  const lib = buildLib(c);
  // Plain Blink (no BLINK_LIFT) must complete brk() shrink without hanging.
  const rPlain = runGuest(c, 'stress', lib, { BLINK_LIFT: undefined, BLINK_LIFT_EXPECTED: undefined });
  assert.equal(rPlain.status, 0, `plain-stress: rc=${rPlain.status} err=${rPlain.stderr}`);
  for (const mode of ['basic', 'cross', 'atomic', 'fault', 'sigbus', 'rwx', 'stale', 'stress', 'code', 'quiesce', 'df', 'forkq', 'reexec']) {
    const r = runGuest(c, mode, lib);
    assert.equal(r.status, 0, `${mode}: rc=${r.status} out=${r.stdout} err=${r.stderr} log=${r.log}`);
    assert.match(r.log, /lift: using /, `${mode}: log=${r.log}`);
    if (mode === 'reexec') assert.match(r.stdout, /basic: r1=42 r2=52 r3=52 word=52/);
  }
});

test('lift-tlb: guest calls reach the translated entries', { skip: TLB_SKIP }, t => {
  const c = setup(t);
  c.guest = buildGuest(c.tmp);
  const lib = buildLib(c);
  const info = parseElf(fs.readFileSync(c.guest));
  for (const [mode, names] of [
    ['basic', ['rw64', 'read64', 'spin']],
    ['atomic', ['xadd64']],
    ['cross', ['write64']],
  ]) {
    const r = runGuest(c, mode, lib, { BLINK_LIFT_TRACE: '1' });
    assert.equal(r.status, 0, r.stderr);
    for (const name of names) {
      const pc = info.sym('L_' + name).toString(16);
      assert.match(r.log, new RegExp('lift-trace(?:-fault)?: ' + pc + ' '), mode + ': ' + name);
    }
  }
});

test('lift-tlb: first-progress tracing reports startup and cache decisions', { skip: TLB_SKIP }, t => {
  const c = setup(t);
  c.guest = buildGuest(c.tmp);
  const lib = buildLib(c);
  const cache = path.join(c.tmp, 'first.cache');
  const firstPc = parseElf(fs.readFileSync(c.guest)).sym('L_rw64').toString(16);
  for (const decision of ['off', 'miss', 'hit']) {
    const r = runGuest(c, 'basic', lib, {
      BLINK_LIFT_TRACE: 'first',
      BLINK_LIFT_ID_CACHE: decision === 'off' ? undefined : cache,
      CLODE_LIFT_VERIFY: undefined,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.log, new RegExp('lift-time: .* id_cache=' + decision + ' '));
    assert.deepEqual([...r.log.matchAll(/lift-trace: ([0-9a-f]+) /g)].map(m => m[1]), [firstPc]);
  }
  const fault = runGuest(c, 'fault', lib, { BLINK_LIFT_TRACE: 'first' });
  assert.equal(fault.status, 0, fault.stderr);
  assert.doesNotMatch(fault.log, /lift-trace-fault:/);
  const quiet = runGuest(c, 'basic', lib, { BLINK_LIFT_TRACE: undefined });
  assert.equal(quiet.status, 0, quiet.stderr);
  assert.doesNotMatch(quiet.log, /lift-(time|trace):/);
});

test('lift-tlb: caches guest identity safely and emits lift-time trace', { skip: TLB_SKIP }, t => {
  const c = setup(t);
  c.guest = buildGuest(c.tmp);
  const lib = buildLib(c);
  const cache = path.join(c.tmp, 'id.cache');
  const baseEnv = { BLINK_LIFT_TRACE: '1', BLINK_LIFT_ID_CACHE: cache };

  // 1. Cold run: populates mode-0600 cache and emits lift-time trace.
  const r1 = runGuest(c, 'basic', lib, baseEnv);
  assert.equal(r1.status, 0, r1.stderr);
  assert.match(r1.log, /lift: using /);
  assert.match(r1.log, /lift-time:.*open_ms=\d+.*exec_mode=(mprotect|backing).*identify_ms=\d+.*id_cache=miss/);
  assert.equal(fs.statSync(cache).mode & 0o777, 0o600);

  // 2. Warm run: hits cache.
  const r2 = runGuest(c, 'basic', lib, baseEnv);
  assert.equal(r2.status, 0, r2.stderr);
  assert.match(r2.log, /id_cache=hit/);

  // 3. CLODE_LIFT_VERIFY=1 forces full re-hash (bypass).
  const r3 = runGuest(c, 'basic', lib, { ...baseEnv, CLODE_LIFT_VERIFY: '1' });
  assert.equal(r3.status, 0, r3.stderr);
  assert.match(r3.log, /id_cache=bypass/);

  // 4. World-readable cache file is ignored (not trusted).
  fs.chmodSync(cache, 0o644);
  const r4 = runGuest(c, 'basic', lib, baseEnv);
  assert.equal(r4.status, 0, r4.stderr);
  assert.match(r4.log, /id_cache=miss/);
  assert.equal(fs.statSync(cache).mode & 0o777, 0o600);

  // 5. Symlink cache path is ignored (O_NOFOLLOW).
  const target = path.join(c.tmp, 'id.cache.target');
  fs.renameSync(cache, target);
  fs.symlinkSync(target, cache);
  const r5 = runGuest(c, 'basic', lib, baseEnv);
  assert.equal(r5.status, 0, r5.stderr);
  assert.match(r5.log, /id_cache=miss/);
  assert.ok(fs.lstatSync(cache).isSymbolicLink());
  fs.unlinkSync(cache);
  fs.renameSync(target, cache);

  // 6. Rewriting the guest binary invalidates cache and rejects mismatch.
  const savedGuest = fs.readFileSync(c.guest);
  const copy = path.join(c.tmp, 'lifttlb-mod');
  fs.copyFileSync(c.guest, copy);
  const orig = c.guest;
  // Seed cache for `copy` with real guest? No, overwrite `orig` in place with a
  // flipped byte in a safe padding/data byte so dev/ino stay identical.
  const rSeed = runGuest(c, 'basic', lib, baseEnv);
  assert.match(rSeed.log, /id_cache=hit/);
  const mod = Buffer.from(savedGuest);
  // Flip a byte inside a printable string literal ("basic: r1=").
  const off = mod.indexOf('basic: r1=');
  assert.ok(off > 0);
  mod[off] = 'B'.charCodeAt(0);
  // Advance past coarse filesystem timestamp ticks before rewriting in place.
  const prev = fs.statSync(orig);
  const startMs = Date.now();
  while (Date.now() - startMs < 20) {}
  const fd = fs.openSync(orig, 'r+');
  fs.writeSync(fd, mod, 0, mod.length, 0);
  fs.closeSync(fd);
  const next = fs.statSync(orig);
  if (next.ctimeMs === prev.ctimeMs && next.mtimeMs === prev.mtimeMs) {
    // Fallback for very coarse ticks: bump mtime by 1 s.
    const bump = new Date(next.mtimeMs + 1000);
    fs.utimesSync(orig, bump, bump);
  }
  const r6 = runGuest(c, 'basic', lib, baseEnv);
  assert.equal(r6.status, 0, r6.stderr);
  assert.match(r6.log, /guest identity mismatch/, `expected mismatch, got log=${r6.log}`);
  assert.match(r6.log, /id_cache=miss/);
  void copy;
});

test('lift-tlb: falls back to ExecBacking when mprotect RX fails', { skip: TLB_SKIP || process.platform !== 'linux' }, t => {
  const c = setup(t);
  c.guest = buildGuest(c.tmp);
  const lib = buildLib(c);
  const shimSrc = path.join(c.tmp, 'mprot_fail.c');
  const shimSo = path.join(c.tmp, 'mprot_fail.so');
  fs.writeFileSync(shimSrc, `
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <sys/mman.h>
int mprotect(void *addr, size_t len, int prot) {
  static int (*real_mprotect)(void *, size_t, int);
  static int failed_once = 0;
  if (!real_mprotect) real_mprotect = dlsym(RTLD_NEXT, "mprotect");
  // Fail only the first PROT_READ|PROT_EXEC call (LiftOpen), leaving Blink JIT intact.
  if (!failed_once && (prot & PROT_EXEC) && !(prot & PROT_WRITE)) {
    failed_once = 1;
    errno = EACCES;
    return -1;
  }
  return real_mprotect(addr, len, prot);
}
`);
  const cc = spawnSync(process.env.CC || 'cc', ['-shared', '-fPIC', shimSrc, '-ldl', '-o', shimSo], { encoding: 'utf8' });
  assert.equal(cc.status, 0, cc.stderr);
  const r = runGuest(c, 'basic', lib, { BLINK_LIFT_TRACE: '1', LD_PRELOAD: shimSo });
  assert.equal(r.status, 0, `rc=${r.status} err=${r.stderr} log=${r.log}`);
  assert.match(r.log, /exec_mode=backing/, `expected backing fallback, got log=${r.log}`);
  assert.match(r.log, /lift: using /);
});
