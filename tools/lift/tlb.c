// Freestanding software-TLB helpers linked into LIFT_MEMORY_TLB (kind 4)
// libraries. Compiled separately (no LTO, no inlining into lifted code) with:
//   -fPIC -ffreestanding -fno-stack-protector -fno-asynchronous-unwind-tables
//   -fno-builtin -fno-jump-tables
// Plus on arm64: -march=armv8-a -mno-outline-atomics (baseline ARMv8.0-A).
#include <stdint.h>
#include "liftabi.h"

#define H __attribute__((visibility("hidden"), noinline))

typedef void *(*lift_fill_fn)(void *m, uint64_t va, uint64_t is_write, uint64_t size);
typedef void (*lift_slow_fn)(void *m, uint64_t va, uint64_t size, void *buf);

typedef uint16_t u16_u __attribute__((aligned(1)));
typedef uint32_t u32_u __attribute__((aligned(1)));
typedef uint64_t u64_u __attribute__((aligned(1)));

static inline struct LiftTlb *get_tlb(void *m) {
  return *(struct LiftTlb **)((char *)m + LIFT_OFF_TLB);
}
static inline lift_fill_fn get_fill(void *m) {
  return *(lift_fill_fn *)((char *)m + LIFT_OFF_TLB_FILL);
}
static inline lift_slow_fn get_slow(void *m) {
  return *(lift_slow_fn *)((char *)m + LIFT_OFF_TLB_SLOW);
}

#if defined(__aarch64__)
// Baseline ARMv8.0-A (aarch64-dmb) ordering:
//   load:  ldr*; dmb ishld
//   store: dmb ishst; str*
static inline uint64_t rd1(const void *p) {
  uint64_t v;
  __asm__ volatile("ldrb %w0, [%1]\n\tdmb ishld" : "=r"(v) : "r"(p) : "memory");
  return v;
}
static inline uint64_t rd2(const void *p) {
  uint64_t v;
  __asm__ volatile("ldrh %w0, [%1]\n\tdmb ishld" : "=r"(v) : "r"(p) : "memory");
  return v;
}
static inline uint64_t rd4(const void *p) {
  uint64_t v;
  __asm__ volatile("ldr %w0, [%1]\n\tdmb ishld" : "=r"(v) : "r"(p) : "memory");
  return v;
}
static inline uint64_t rd8(const void *p) {
  uint64_t v;
  __asm__ volatile("ldr %0, [%1]\n\tdmb ishld" : "=r"(v) : "r"(p) : "memory");
  return v;
}
static inline void rd16(const void *p, void *out) {
  uint64_t lo, hi;
  __asm__ volatile("ldr %0, [%2]\n\tldr %1, [%2, #8]\n\tdmb ishld"
                   : "=&r"(lo), "=&r"(hi) : "r"(p) : "memory");
  ((u64_u *)out)[0] = lo;
  ((u64_u *)out)[1] = hi;
}
static inline void wr1(void *p, uint64_t v) {
  __asm__ volatile("dmb ishst\n\tstrb %w0, [%1]" :: "r"(v), "r"(p) : "memory");
}
static inline void wr2(void *p, uint64_t v) {
  __asm__ volatile("dmb ishst\n\tstrh %w0, [%1]" :: "r"(v), "r"(p) : "memory");
}
static inline void wr4(void *p, uint64_t v) {
  __asm__ volatile("dmb ishst\n\tstr %w0, [%1]" :: "r"(v), "r"(p) : "memory");
}
static inline void wr8(void *p, uint64_t v) {
  __asm__ volatile("dmb ishst\n\tstr %0, [%1]" :: "r"(v), "r"(p) : "memory");
}
static inline void wr16(void *p, const void *in) {
  uint64_t lo = ((const u64_u *)in)[0];
  uint64_t hi = ((const u64_u *)in)[1];
  __asm__ volatile("dmb ishst\n\tstr %0, [%2]\n\tstr %1, [%2, #8]"
                   :: "r"(lo), "r"(hi), "r"(p) : "memory");
}
static inline int host_has_cx16(void) { return 1; }
#elif defined(__x86_64__)
static inline uint64_t rd1(const void *p) { return *(const volatile uint8_t *)p; }
static inline uint64_t rd2(const void *p) { return *(const volatile u16_u *)p; }
static inline uint64_t rd4(const void *p) { return *(const volatile u32_u *)p; }
static inline uint64_t rd8(const void *p) { return *(const volatile u64_u *)p; }
static inline void rd16(const void *p, void *out) {
  const volatile u64_u *s = (const volatile u64_u *)p;
  uint64_t lo = s[0], hi = s[1];
  ((u64_u *)out)[0] = lo;
  ((u64_u *)out)[1] = hi;
}
static inline void wr1(void *p, uint64_t v) { *(volatile uint8_t *)p = (uint8_t)v; }
static inline void wr2(void *p, uint64_t v) { *(volatile u16_u *)p = (uint16_t)v; }
static inline void wr4(void *p, uint64_t v) { *(volatile u32_u *)p = (uint32_t)v; }
static inline void wr8(void *p, uint64_t v) { *(volatile u64_u *)p = v; }
static inline void wr16(void *p, const void *in) {
  volatile u64_u *d = (volatile u64_u *)p;
  uint64_t lo = ((const u64_u *)in)[0];
  uint64_t hi = ((const u64_u *)in)[1];
  d[0] = lo;
  d[1] = hi;
}
static int g_has_cx16 = -1;
static inline int host_has_cx16(void) {
  int c = __atomic_load_n(&g_has_cx16, __ATOMIC_RELAXED);
  if (c >= 0) return c;
  uint32_t eax, ebx, ecx, edx;
  __asm__ volatile("cpuid" : "=a"(eax), "=b"(ebx), "=c"(ecx), "=d"(edx) : "a"(1), "c"(0));
  c = (ecx >> 13) & 1;
  __atomic_store_n(&g_has_cx16, c, __ATOMIC_RELAXED);
  return c;
}
#else
#error "unsupported host architecture for tools/lift/tlb.c"
#endif

static inline void *tlb_rd_addr(void *m, uint64_t va, uint64_t n) {
  struct LiftTlb *tlb = get_tlb(m);
  struct LiftTlbEnt *e = &tlb->r[(va >> 12) & LIFT_TLB_MASK];
  if (__builtin_expect(e->tag == ((va & ~4095ull) | 1ull), 1))
    return (void *)(uintptr_t)(e->base + va);
  return get_fill(m)(m, va, 0, n);
}

static inline void *tlb_wr_addr(void *m, uint64_t va, uint64_t n) {
  struct LiftTlb *tlb = get_tlb(m);
  struct LiftTlbEnt *e = &tlb->w[(va >> 12) & LIFT_TLB_MASK];
  if (__builtin_expect(e->tag == ((va & ~4095ull) | 1ull), 1))
    return (void *)(uintptr_t)(e->base + va);
  return get_fill(m)(m, va, 1, n);
}

H uint64_t __lift_tlb_r1(void *m, uint64_t va) {
  return rd1(tlb_rd_addr(m, va, 1));
}

H uint64_t __lift_tlb_r2(void *m, uint64_t va) {
  if (__builtin_expect((va & 4095u) > 4094u, 0)) {
    uint16_t v = 0;
    get_slow(m)(m, va, 2, &v);
    return v;
  }
  return rd2(tlb_rd_addr(m, va, 2));
}

H uint64_t __lift_tlb_r4(void *m, uint64_t va) {
  if (__builtin_expect((va & 4095u) > 4092u, 0)) {
    uint32_t v = 0;
    get_slow(m)(m, va, 4, &v);
    return v;
  }
  return rd4(tlb_rd_addr(m, va, 4));
}

H uint64_t __lift_tlb_r8(void *m, uint64_t va) {
  if (__builtin_expect((va & 4095u) > 4088u, 0)) {
    uint64_t v = 0;
    get_slow(m)(m, va, 8, &v);
    return v;
  }
  return rd8(tlb_rd_addr(m, va, 8));
}

H void __lift_tlb_r16(void *m, uint64_t va, void *out) {
  if (__builtin_expect((va & 4095u) > 4080u, 0)) {
    get_slow(m)(m, va, 16, out);
    return;
  }
  rd16(tlb_rd_addr(m, va, 16), out);
}

H void __lift_tlb_w1(void *m, uint64_t va, uint64_t val) {
  wr1(tlb_wr_addr(m, va, 1), val);
}

H void __lift_tlb_w2(void *m, uint64_t va, uint64_t val) {
  if (__builtin_expect((va & 4095u) > 4094u, 0)) {
    get_fill(m)(m, va, 1, 2);
    return;
  }
  wr2(tlb_wr_addr(m, va, 2), val);
}

H void __lift_tlb_w4(void *m, uint64_t va, uint64_t val) {
  if (__builtin_expect((va & 4095u) > 4092u, 0)) {
    get_fill(m)(m, va, 1, 4);
    return;
  }
  wr4(tlb_wr_addr(m, va, 4), val);
}

H void __lift_tlb_w8(void *m, uint64_t va, uint64_t val) {
  if (__builtin_expect((va & 4095u) > 4088u, 0)) {
    get_fill(m)(m, va, 1, 8);
    return;
  }
  wr8(tlb_wr_addr(m, va, 8), val);
}

H void __lift_tlb_w16(void *m, uint64_t va, const void *in) {
  if (__builtin_expect((va & 4095u) > 4080u, 0)) {
    get_fill(m)(m, va, 1, 16);
    return;
  }
  wr16(tlb_wr_addr(m, va, 16), in);
}

H void *__lift_tlb_ptr(void *m, uint64_t va, uint64_t is_write, uint64_t size) {
  if (__builtin_expect((size != 1 && size != 2 && size != 4 && size != 8 && size != 16) ||
                       (va & 4095u) > 4096u - size ||
                       (va & (size - 1u)) != 0 ||
                       (size == 16 && !host_has_cx16()), 0)) {
    return get_fill(m)(m, va, is_write, 0);
  }
  struct LiftTlb *tlb = get_tlb(m);
  struct LiftTlbEnt *e = &(is_write ? tlb->w : tlb->r)[(va >> 12) & LIFT_TLB_MASK];
  if (__builtin_expect(e->tag == ((va & ~4095ull) | 1ull), 1))
    return (void *)(uintptr_t)(e->base + va);
  return get_fill(m)(m, va, is_write, size);
}

// Inline sqrt/sqrtf so Remill's amd64.bc needs no external libm symbol.
H double sqrt(double x) {
  double r;
#if defined(__aarch64__)
  __asm__("fsqrt %d0, %d1" : "=w"(r) : "w"(x));
#else
  __asm__("sqrtsd %1, %0" : "=x"(r) : "x"(x));
#endif
  return r;
}

H float sqrtf(float x) {
  float r;
#if defined(__aarch64__)
  __asm__("fsqrt %s0, %s1" : "=w"(r) : "w"(x));
#else
  __asm__("sqrtss %1, %0" : "=x"(r) : "x"(x));
#endif
  return r;
}

H double trunc(double x) {
#if defined(__aarch64__)
  double r;
  __asm__("frintz %d0, %d1" : "=w"(r) : "w"(x));
  return r;
#else
  union { double d; uint64_t u; } v = {x};
  int exp = (int)((v.u >> 52) & 0x7ff) - 1023;
  if (exp < 0) { v.u &= 1ull << 63; return v.d; }
  if (exp >= 52) return x;
  uint64_t mask = (1ull << (52 - exp)) - 1ull;
  v.u &= ~mask;
  return v.d;
#endif
}

H float truncf(float x) {
#if defined(__aarch64__)
  float r;
  __asm__("frintz %s0, %s1" : "=w"(r) : "w"(x));
  return r;
#else
  union { float f; uint32_t u; } v = {x};
  int exp = (int)((v.u >> 23) & 0xff) - 127;
  if (exp < 0) { v.u &= 1u << 31; return v.f; }
  if (exp >= 23) return x;
  uint32_t mask = (1u << (23 - exp)) - 1u;
  v.u &= ~mask;
  return v.f;
#endif
}

H double nearbyint(double x) {
#if defined(__aarch64__)
  double r;
  __asm__("frinti %d0, %d1" : "=w"(r) : "w"(x));
  return r;
#else
  union { double d; uint64_t u; } v = {x};
  uint64_t sign = v.u & (1ull << 63);
  double mag = x;
  union { double d; uint64_t u; } m = {mag};
  m.u &= ~(1ull << 63);
  if (m.d >= 4503599627370496.0 || m.d != m.d) return x;  // >= 2^52 or NaN
  double r = sign ? (x - 4503599627370496.0) + 4503599627370496.0
                  : (x + 4503599627370496.0) - 4503599627370496.0;
  if (r == 0.0) {
    union { double d; uint64_t u; } z = {0.0};
    z.u |= sign;
    return z.d;
  }
  return r;
#endif
}

H float nearbyintf(float x) {
#if defined(__aarch64__)
  float r;
  __asm__("frinti %s0, %s1" : "=w"(r) : "w"(x));
  return r;
#else
  union { float f; uint32_t u; } v = {x};
  uint32_t sign = v.u & (1u << 31);
  union { float f; uint32_t u; } m = {x};
  m.u &= ~(1u << 31);
  if (m.f >= 8388608.0f || m.f != m.f) return x;  // >= 2^23 or NaN
  float r = sign ? (x - 8388608.0f) + 8388608.0f
                 : (x + 8388608.0f) - 8388608.0f;
  if (r == 0.0f) {
    union { float f; uint32_t u; } z = {0.0f};
    z.u |= sign;
    return z.f;
  }
  return r;
#endif
}

H double floor(double x) {
#if defined(__aarch64__)
  double r;
  __asm__("frintm %d0, %d1" : "=w"(r) : "w"(x));
  return r;
#else
  double t = trunc(x);
  return t > x ? t - 1.0 : t;
#endif
}

H float floorf(float x) {
#if defined(__aarch64__)
  float r;
  __asm__("frintm %s0, %s1" : "=w"(r) : "w"(x));
  return r;
#else
  float t = truncf(x);
  return t > x ? t - 1.0f : t;
#endif
}

H double ceil(double x) {
#if defined(__aarch64__)
  double r;
  __asm__("frintp %d0, %d1" : "=w"(r) : "w"(x));
  return r;
#else
  double t = trunc(x);
  return t < x ? t + 1.0 : t;
#endif
}

H float ceilf(float x) {
#if defined(__aarch64__)
  float r;
  __asm__("frintp %s0, %s1" : "=w"(r) : "w"(x));
  return r;
#else
  float t = truncf(x);
  return t < x ? t + 1.0f : t;
#endif
}
