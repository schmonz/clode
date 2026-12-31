// litmus.cc: does x86's memory order hold? Our own code. The functions named L_* are lifted; built natively for arm64 (without its x86-only
// tests) it says what the hardware itself does with plain loads and stores.
//   c++ -O2 -static -no-pie -fno-stack-protector -fcf-protection=none -Wl,--build-id -pthread -o litmus litmus.cc
//   litmus [MILLISECONDS-PER-TEST [TEST]]
// Prints `NAME KIND rounds N seen M`. KIND: never = x86 forbids the outcome counted; may = x86 allows it (seeing it shows that the threads really
// overlap). Exit status 1 if a forbidden outcome was seen.
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
typedef uint64_t u64; typedef uint8_t u8; typedef volatile u64 V;
#define NI extern "C" __attribute__((noinline))
#define BARRIER asm volatile("" ::: "memory")
enum { N = 4096, STRIDE = 24, T = 4 };  // locations 192 bytes apart, a fresh pair for each round of a batch
struct Loc { V v[STRIDE]; };
static Loc X[N + 64] __attribute__((aligned(4096))), Y[N + 64] __attribute__((aligned(4096)));
static struct { V v; u64 pad[31]; } go[T] __attribute__((aligned(256)));
static u64 R[T][N], R2[T][N]; static u8 delay[T][N]; static u64 batch;
struct Arg { u64 me, other; };

// meet the other thread(s), then wait a little, differently each round
#define MEET(i) go[me].v = base + (i) + 1; for (u64 o = 0; o < nt; o++) while (go[o].v < base + (i) + 1); for (volatile int d = delay[me][i]; d > 0; d--);
// each test: void f(me, nt, base): N rounds of thread `me`
#define TEST(name, ...) NI void L_##name(u64 me, u64 nt, u64 base) { for (u64 i = 0; i < N; i++) { V *x = X[i].v, *y = Y[i].v; u64 a = 0, b = 0; MEET(i) __VA_ARGS__; R[me][i] = a; R2[me][i] = b; } }
TEST(mp, if (!me) { *x = 1; *y = 1; } else { a = *y; b = *x; })
TEST(sb, if (!me) { *x = 1; a = *y; } else { *y = 1; a = *x; })
TEST(lb, if (!me) { a = *x; *y = 1; } else { a = *y; *x = 1; })
TEST(s, if (!me) { *x = 2; *y = 1; } else { a = *y; *x = 1; })
TEST(ww, if (!me) { *x = 1; *y = 2; } else { *y = 1; *x = 2; })
TEST(iriw, if (me == 0) *x = 1; else if (me == 1) *y = 1; else if (me == 2) { a = *x; b = *y; } else { a = *y; b = *x; })
TEST(wrc, if (me == 0) *x = 1; else if (me == 1) { a = *x; if (a) *y = 1; } else { a = *y; b = *x; })
TEST(mp_byte, volatile u8 *f = (volatile u8 *)y + 3; if (!me) { *x = 1; *f = 1; } else { a = *f; b = *x; })
TEST(mp_unaligned, V *u = (V *)((char *)x + 3), *w = (V *)((char *)y + 5); if (!me) { *u = 1; *w = 1; } else { a = *w; b = *u; })
TEST(mp_cross16, V *u = (V *)((char *)x + 13), *w = (V *)((char *)y + 61); if (!me) { *u = 1; *w = 1; } else { a = *w & 255; b = *u; })
TEST(mp_adjacent, if (!me) { x[1] = 1; x[0] = 1; } else { a = x[0]; b = x[1]; })
// the writer's data is in its own stack frame, whose address the reader has
static V *volatile mine;
NI void L_mp_stack(u64 me, u64 nt, u64 base) {
  if (!me) { V d[2 * STRIDE]; for (int i = 0; i < 2 * STRIDE; i++) d[i] = 0; mine = &d[STRIDE]; for (u64 i = 0; i < N; i++) { V *y = Y[i].v; MEET(i) d[STRIDE] = base + i + 1; *y = 1; }
    go[0].v = base + N + 1; while (go[1].v < base + N + 1); mine = 0; }
  else { for (u64 i = 0; i < N; i++) { V *y = Y[i].v; MEET(i) V *p = mine; u64 a = *y, b = *p; R[1][i] = a; R2[1][i] = b >= base + i + 1; } go[1].v = base + N + 1; }
}
// globals at a constant address (sym(%rip)), and tight loops: the writer counts up in D and then F, the reader must never see F ahead of D
extern "C" { V gD[STRIDE] __attribute__((aligned(256))), gF[STRIDE] __attribute__((aligned(256))); }
enum { K = 32 };
#define TIGHT(name, D, F, st, ld) NI void L_##name(u64 me, u64 nt, u64 base) { u64 bad = 0; MEET(0) base *= K * 2; \
  if (!me) for (u64 i = 1; i <= N * K; i++) { u64 v = base + i; st(v, D); st(v, F); } \
  else for (u64 i = 1; i <= N * K; i++) { u64 f, d; ld(f, F); ld(d, D); bad += d < f; if (!(i % K)) { R[1][i / K - 1] = bad; bad = 0; } } }
#define PST(v, p) *(p) = (v)
#define PLD(v, p) (v) = *(p)
TIGHT(tight_mp_global, gD, gF, PST, PLD)
TIGHT(tight_mp, ((V *)X[me ^ me].v), ((V *)Y[nt - nt].v), PST, PLD)
TEST(sb_global, u64 v = base + i + 1; if (!me) { gD[0] = v; a = gF[0] >= v; } else { gF[0] = v; a = gD[0] >= v; })
#ifdef __aarch64__
// native controls: what single instructions of this CPU promise
#define ARM ".arch armv8.4-a+lse\n"
#define SBA(name, st, ld) TEST(name, V *p = me ? y : x, *q = me ? x : y; u64 one = 1, t = 0, u = 5; asm volatile(ARM st "\n" ld : [a] "=&r"(a), [t] "+&r"(t), [u] "+&r"(u) : [p] "r"(p), [q] "r"(q), [one] "r"(one), [z] "r"(p + STRIDE / 2) : "memory", "cc");)
SBA(n_dmbst_lddmb, "dmb ish\nstr %[one],[%[p]]", "ldr %[a],[%[q]]\ndmb ishld")
SBA(n_stlr_ldar, "stlr %[one],[%[p]]", "ldar %[a],[%[q]]")
SBA(n_stlr_ldapr, "stlr %[one],[%[p]]", "ldapr %[a],[%[q]]")
SBA(n_swpal_ldr, "swpal %[one],%[t],[%[p]]", "ldr %[a],[%[q]]")
SBA(n_llsc_ldr, "1: ldaxr %[t],[%[p]]\nstlxr %w[t],%[one],[%[p]]\ncbnz %w[t],1b", "ldr %[a],[%[q]]")
SBA(n_llsc_dmb_ldr, "1: ldaxr %[t],[%[p]]\nstlxr %w[t],%[one],[%[p]]\ncbnz %w[t],1b\ndmb ish", "ldr %[a],[%[q]]")
SBA(n_str_casfail_ldr, "str %[one],[%[p]]\ncasal %[u],%[one],[%[z]]", "ldr %[a],[%[q]]")
SBA(n_str_casfail_read, "str %[one],[%[p]]", "mov %[a],#5\ncasal %[a],%[one],[%[q]]")
SBA(n_str_casfail_dmb_cas, "str %[one],[%[p]]", "mov %[a],#5\ncasal %[a],%[one],[%[q]]\ndmb ish\nmov %[a],#5\ncasal %[a],%[one],[%[q]]")
SBA(n_str_dmb_casfail, "str %[one],[%[p]]\ndmb ish", "mov %[a],#5\ncasal %[a],%[one],[%[q]]")
#endif
#ifdef __x86_64__
#define XST(op, v, p) asm volatile("movq %1,%%xmm0; punpcklqdq %%xmm0,%%xmm0; " op " %%xmm0,%0" : "=m"(*(V(*)[2])(p)) : "r"(v) : "xmm0")
#define XLD(op, v, p) asm volatile("pxor %%xmm0,%%xmm0; " op " %1,%%xmm0; movq %%xmm0,%0" : "=r"(v) : "m"(*(V(*)[2])(p)) : "xmm0")
#define SDST(v, p) XST("movsd", v, p)
#define SDLD(v, p) XLD("movsd", v, p)
#define DQST(v, p) XST("movdqu", v, p)
#define DQLD(v, p) XLD("movdqu", v, p)
#define APST(v, p) XST("movaps", v, p)
#define APLD(v, p) XLD("movaps", v, p)
#define PALD(v, p) XLD("paddq", v, p)
TIGHT(tight_mp_movsd, gD, gF, SDST, SDLD) TIGHT(tight_mp_movdqu, gD, gF, DQST, DQLD) TIGHT(tight_mp_movaps, gD, gF, APST, APLD)
TIGHT(tight_mp_paddq, gD, gF, PST, PALD) TIGHT(tight_mp_mixed, gD, gF, PST, SDLD) TIGHT(tight_mp_mixed2, gD, gF, SDST, PLD)
// the instruction in the middle is one that no lifted code has (cmpxchg16b): stores and loads on both sides of a visit to Blink
#define VISIT asm volatile("lock cmpxchg16b %0" : "+m"(*(__int128 *)&go[me].pad[1]) :: "rax", "rbx", "rcx", "rdx", "cc")
TEST(sb_visit, if (!me) { *x = 1; VISIT; a = *y; } else { *y = 1; VISIT; a = *x; })
TEST(sb_mfence, if (!me) { *x = 1; asm volatile("mfence"); a = *y; } else { *y = 1; asm volatile("mfence"); a = *x; })
TEST(sb_xchg, u64 q = 1; if (!me) { asm volatile("xchgq %0,%1" : "+r"(q), "+m"(*x)); a = *y; } else { asm volatile("xchgq %0,%1" : "+r"(q), "+m"(*y)); a = *x; })
TEST(sb_lockstack, if (!me) { *x = 1; asm volatile("lock orl $0,-8(%%rsp)" ::: "memory", "cc"); a = *y; } else { *y = 1; asm volatile("lock orl $0,-8(%%rsp)" ::: "memory", "cc"); a = *x; })
TEST(sb_cmpxchg_fails, u64 o = 5; V *z = &x[STRIDE / 2]; if (me) z = &y[STRIDE / 2]; if (!me) { *x = 1; asm volatile("lock cmpxchgq %2,%1" : "+a"(o), "+m"(*z) : "r"(9ul) : "memory", "cc"); a = *y; } else { *y = 1; asm volatile("lock cmpxchgq %2,%1" : "+a"(o), "+m"(*z) : "r"(9ul) : "memory", "cc"); a = *x; })
TEST(mp_vector, if (!me) asm volatile("movq $1,%%rax; movq %%rax,%%xmm0; movdqu %%xmm0,(%0); movdqu %%xmm0,(%1)" :: "r"(x), "r"(y) : "rax", "xmm0", "memory"); else asm volatile("movdqu (%3),%%xmm0; movdqu (%2),%%xmm1; movq %%xmm0,%0; movq %%xmm1,%1" : "=r"(a), "=r"(b) : "r"(x), "r"(y) : "xmm0", "xmm1", "memory"))
TEST(mp_double, if (!me) asm volatile("movq $1,%%rax; movq %%rax,%%xmm0; movsd %%xmm0,(%0); movsd %%xmm0,(%1)" :: "r"(x), "r"(y) : "rax", "xmm0", "memory"); else asm volatile("movsd (%3),%%xmm0; movsd (%2),%%xmm1; movq %%xmm0,%0; movq %%xmm1,%1" : "=r"(a), "=r"(b) : "r"(x), "r"(y) : "xmm0", "xmm1", "memory"))
TEST(mp_rmw, if (!me) { asm volatile("addq $1,%0; incq %1" : "+m"(*x), "+m"(*y) :: "cc"); } else { a = 0; b = 0; asm volatile("addq (%3),%0; addq (%2),%1" : "+r"(a), "+r"(b) : "r"(x), "r"(y) : "memory", "cc"); })
// the failing cmpxchg's own read is the load that must not pass the store
TEST(sb_cmpxchg_read, u64 o = 5; if (!me) { *x = 1; asm volatile("lock cmpxchgq %2,%1" : "+a"(o), "+m"(*y) : "r"(9ul) : "memory", "cc"); } else { *y = 1; asm volatile("lock cmpxchgq %2,%1" : "+a"(o), "+m"(*x) : "r"(9ul) : "memory", "cc"); } a = o;)
// the same against an xchg, the shape of "say that I wait, then try the lock" against "release the lock, then see who waits"
TEST(sb_cas_xchg, u64 o = 5, q = 1; if (!me) { *x = 1; asm volatile("lock cmpxchgq %2,%1" : "+a"(o), "+m"(*y) : "r"(9ul) : "memory", "cc"); a = o; } else { asm volatile("xchgq %0,%1" : "+r"(q), "+m"(*y) :: "memory"); a = *x; })
// a locked instruction whose operand crosses 16 bytes, which casal can't do: lifted code leaves it, and what follows in that call, to Blink
TEST(rmw_cross16, V *u = (V *)((char *)x + 13); if (!me) asm volatile("lock incq %0" : "+m"(*u) :: "memory", "cc"); else asm volatile("lock addq $1,%0" : "+m"(*u) :: "memory", "cc"); a = b = *u;)
TEST(sb_xadd, u64 q = 1; if (!me) { asm volatile("lock xaddq %0,%1" : "+r"(q), "+m"(*x)); a = *y; } else { asm volatile("lock xaddq %0,%1" : "+r"(q), "+m"(*y)); a = *x; })
TEST(sb_bts, if (!me) { asm volatile("lock btsq $0,%0" : "+m"(*x) :: "cc"); a = *y; } else { asm volatile("lock btsq $0,%0" : "+m"(*y) :: "cc"); a = *x; })
#define SSE(name, st, ld) TEST(name, if (!me) asm volatile("movq $1,%%rax; movq %%rax,%%xmm0; " st " %%xmm0,(%0); " st " %%xmm0,(%1)" :: "r"(x), "r"(y) : "rax", "xmm0", "memory"); else asm volatile("pxor %%xmm0,%%xmm0; pxor %%xmm1,%%xmm1; " ld " (%3),%%xmm0; " ld " (%2),%%xmm1; movq %%xmm0,%0; movq %%xmm1,%1" : "=r"(a), "=r"(b) : "r"(x), "r"(y) : "xmm0", "xmm1", "memory"))
SSE(mp_movaps, "movaps", "movaps") SSE(mp_movss, "movss", "movss") SSE(mp_movq, "movq", "movq") SSE(mp_paddq, "movdqa", "paddq")
#endif

static bool bad_mp(int i) { return R[1][i] && !R2[1][i]; }
static bool bad_00(int i) { return !R[0][i] && !R[1][i]; }
static bool bad_rmw(int i) { return *(V *)((char *)X[i].v + 13) != 2; }
static bool bad_tight(int i) { return R[1][i]; }
static bool bad_11(int i) { return R[0][i] && R[1][i]; }
static bool bad_s(int i) { return R[1][i] && X[i].v[0] == 2; }
static bool bad_ww(int i) { return X[i].v[0] == 1 && Y[i].v[0] == 1; }
static bool bad_iriw(int i) { return R[2][i] && !R2[2][i] && R[3][i] && !R2[3][i]; }
static bool bad_wrc(int i) { return R[1][i] && R[2][i] && !R2[2][i]; }
typedef void (*Fn)(u64, u64, u64);
static const struct { const char *name; Fn f; int nt; bool (*bad)(int); bool may; } tests[] = {
  {"mp", L_mp, 2, bad_mp}, {"lb", L_lb, 2, bad_11}, {"s", L_s, 2, bad_s}, {"2+2w", L_ww, 2, bad_ww}, {"iriw", L_iriw, 4, bad_iriw}, {"wrc", L_wrc, 3, bad_wrc},
  {"mp-byte", L_mp_byte, 2, bad_mp}, {"mp-unaligned", L_mp_unaligned, 2, bad_mp}, {"mp-cross16", L_mp_cross16, 2, bad_mp}, {"mp-adjacent", L_mp_adjacent, 2, bad_mp}, {"mp-stack", L_mp_stack, 2, bad_mp},
  {"tight-mp", L_tight_mp, 2, bad_tight}, {"tight-mp-global", L_tight_mp_global, 2, bad_tight}, {"sb-global", L_sb_global, 2, bad_00, true},
#ifdef __aarch64__
  {"n-dmbst-lddmb", L_n_dmbst_lddmb, 2, bad_00, true}, {"n-stlr-ldar", L_n_stlr_ldar, 2, bad_00}, {"n-stlr-ldapr", L_n_stlr_ldapr, 2, bad_00, true}, {"n-swpal-ldr", L_n_swpal_ldr, 2, bad_00}, {"n-llsc-ldr", L_n_llsc_ldr, 2, bad_00, true},
  {"n-llsc-dmb-ldr", L_n_llsc_dmb_ldr, 2, bad_00}, {"n-str-casfail-ldr", L_n_str_casfail_ldr, 2, bad_00, true}, {"n-str-casfail-read", L_n_str_casfail_read, 2, bad_00, true},
  {"n-str-casfail-dmb-cas", L_n_str_casfail_dmb_cas, 2, bad_00}, {"n-str-dmb-casfail", L_n_str_dmb_casfail, 2, bad_00},
#endif
#ifdef __x86_64__
  {"tight-mp-movsd", L_tight_mp_movsd, 2, bad_tight}, {"tight-mp-movdqu", L_tight_mp_movdqu, 2, bad_tight}, {"tight-mp-movaps", L_tight_mp_movaps, 2, bad_tight}, {"tight-mp-paddq", L_tight_mp_paddq, 2, bad_tight},
  {"tight-mp-mixed", L_tight_mp_mixed, 2, bad_tight}, {"tight-mp-mixed2", L_tight_mp_mixed2, 2, bad_tight}, {"sb-visit", L_sb_visit, 2, bad_00},
  {"mp-vector", L_mp_vector, 2, bad_mp}, {"mp-double", L_mp_double, 2, bad_mp}, {"mp-rmw", L_mp_rmw, 2, bad_mp},
  {"sb-mfence", L_sb_mfence, 2, bad_00}, {"sb-xchg", L_sb_xchg, 2, bad_00}, {"sb-lock-stack", L_sb_lockstack, 2, bad_00}, {"sb-cmpxchg-fails", L_sb_cmpxchg_fails, 2, bad_00},
  {"sb-cmpxchg-read", L_sb_cmpxchg_read, 2, bad_00}, {"sb-cas-xchg", L_sb_cas_xchg, 2, bad_00}, {"rmw-cross16", L_rmw_cross16, 2, bad_rmw}, {"sb-xadd", L_sb_xadd, 2, bad_00}, {"sb-bts", L_sb_bts, 2, bad_00},
  {"mp-movaps", L_mp_movaps, 2, bad_mp}, {"mp-movss", L_mp_movss, 2, bad_mp}, {"mp-movq", L_mp_movq, 2, bad_mp}, {"mp-paddq", L_mp_paddq, 2, bad_mp},
#endif
  {"sb", L_sb, 2, bad_00, true}};
static Fn cur; static int cnt; static pthread_barrier_t b0, b1; static volatile bool quit;
static void *run(void *v) { u64 me = (u64)v; int nt = cnt; while (pthread_barrier_wait(&b0), !quit) { cur(me, nt, batch * (N + 2)); pthread_barrier_wait(&b1); } return 0; }
static double now() { timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec + t.tv_nsec / 1e9; }
int main(int c, char **v) {
  double secs = (c > 1 ? atoi(v[1]) : 500) / 1e3; int rc = 0; setvbuf(stdout, 0, _IOLBF, 0); u64 rnd = 88172645463325252ull;
  for (auto &t : tests) {
    if (c > 2 && strcmp(v[2], t.name)) continue;
    pthread_t th[T]; cur = t.f; cnt = t.nt; quit = false; batch = 0; memset(go, 0, sizeof go); gD[0] = gD[1] = gF[0] = gF[1] = 0; pthread_barrier_init(&b0, 0, t.nt + 1); pthread_barrier_init(&b1, 0, t.nt + 1);
    for (u64 k = 0; k < (u64)t.nt; k++) pthread_create(&th[k], 0, run, (void *)k);
    u64 seen = 0; double e = now() + secs;
    do {
      batch++; memset(X, 0, sizeof X); memset(Y, 0, sizeof Y);  // (the tight tests' readers may see these zeros in both)
      memset(R, 0, sizeof R); memset(R2, 0, sizeof R2);
      for (int k = 0; k < t.nt; k++) for (int i = 0; i < N; i++) { rnd ^= rnd << 13; rnd ^= rnd >> 7; rnd ^= rnd << 17; delay[k][i] = batch % 3 ? rnd % (batch % 3 * 12) : 0; }
      pthread_barrier_wait(&b0); pthread_barrier_wait(&b1); for (int i = 0; i < N; i++) seen += t.bad(i);
    } while (now() < e);
    quit = true; pthread_barrier_wait(&b0); for (int k = 0; k < t.nt; k++) pthread_join(th[k], 0);
    if (pthread_barrier_destroy(&b0) || pthread_barrier_destroy(&b1)) return 2;
    printf("%-16s %-5s rounds %llu seen %llu\n", t.name, t.may ? "may" : "never", (unsigned long long)batch * N, (unsigned long long)seen); if (seen && !t.may) rc = 1;
  }
  return rc;
}
