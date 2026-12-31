// hard.cc: step 5's hard cases, our own code. Functions named L_* are lifted, the rest is left to Blink. Every line printed must be the
// same natively, under Blink, and under Blink with the lifted code; times go to stderr.
//   c++ -O1 -static -no-pie -fno-omit-frame-pointer -fcf-protection=none -Wl,--build-id -pthread -o hard hard.cc
#include <pthread.h>
#include <setjmp.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/time.h>
#include <time.h>
#include <ucontext.h>
#include <unistd.h>
#include <atomic>
#include <initializer_list>
typedef uint64_t u64;
#define NI __attribute__((noinline))
static double now() { timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec + t.tv_nsec / 1e9; }
static u64 mix(u64 h, u64 v) { h ^= v; h *= 0x9E3779B97F4A7C15ull; return h ^ h >> 29; }

// (a) a null check: every register is set to a known value, some of them only in the function itself, then it loads from address 8
extern "C" u64 L_null(u64 *p, u64 seed); extern "C" char null_at[], null_store_at[], null_pad[], null_end[]; extern "C" u64 L_nullstore(u64 *p, u64 seed);
asm(R"(
.text
.macro REGS
  push %rbp; mov %rsp,%rbp; push %rbx; push %r12; push %r13; push %r14; push %r15; sub $24,%rsp
  mov %rsi,%rax; lea 1(%rax),%rbx; lea (%rbx,%rbx,2),%rcx; mov %rcx,%rdx; xor $0x5555,%rdx; lea 7(%rdx),%r8; imul $13,%r8,%r9; not %r9
  mov %r9,%r10; shr $3,%r10; lea (%r10,%r8),%r11; mov %r11,%r12; ror $9,%r12; bswap %r12; lea 1(%r12),%r13; lea 2(%r13),%r14; lea 3(%r14),%r15
  movq %r15,%xmm0; movq %r14,%xmm1; paddq %xmm1,%xmm0; movdqa %xmm0,%xmm7; pshufd $0x4e,%xmm7,%xmm15; mov %r9,(%rsp); push %r10; pop 8(%rsp)
  cmp %rcx,%rdx
.endm
.globl L_null; .type L_null,@function
L_null: REGS
.globl null_at
null_at: mov 8(%rdi),%rax
  add %rbx,%rax
null_out: add $24,%rsp; pop %r15; pop %r14; pop %r13; pop %r12; pop %rbx; pop %rbp; ret
.size L_null,.-L_null
.globl L_nullstore; .type L_nullstore,@function
L_nullstore: REGS
  incq (%rsp)
.globl null_store_at
null_store_at: mov %r9d,16(%rdi)
  lea (%rbx,%r9),%rax
  jmp null_out2
null_out2: add $24,%rsp; pop %r15; pop %r14; pop %r13; pop %r12; pop %rbx; pop %rbp; ret
.size L_nullstore,.-L_nullstore
.globl null_pad
null_pad: mov %r11,%rax; xor %r15,%rax; xor (%rsp),%rax; add $24,%rsp; pop %r15; pop %r14; pop %r13; pop %r12; pop %rbx; pop %rbp; ret
.globl null_end
null_end: nop
)");
static u64 seen; static int nullfaults, show;
static void onnull(int, siginfo_t *si, void *v) {
  auto *uc = (ucontext_t *)v; auto *g = uc->uc_mcontext.gregs; u64 h = 0;
  for (int r : {REG_RAX, REG_RBX, REG_RCX, REG_RDX, REG_RSI, REG_R8, REG_R9, REG_R10, REG_R11, REG_R12, REG_R13, REG_R14, REG_R15, REG_RIP}) h = mix(h, g[r]);
  h = mix(h, g[REG_EFL] & 0x8d5);
  h = mix(h, (u64)si->si_addr); h = mix(h, *(u64 *)g[REG_RSP]);
  for (int i : {0, 1, 7, 15}) { u64 q[2]; memcpy(q, &uc->uc_mcontext.fpregs->_xmm[i], 16); h = mix(mix(h, q[0]), q[1]); }
  if (show && nullfaults < 2) { for (int r = 0; r < 17; r++) printf(" %d:%llx", r, g[r]); printf(" fl:%llx addr %p\n", g[REG_EFL], si->si_addr); for (int i : {0, 1, 7, 15}) { u64 q[2]; memcpy(q, &uc->uc_mcontext.fpregs->_xmm[i], 16); printf(" x%d %lx %lx", i, q[0], q[1]); } puts(""); }
  seen = mix(seen, h); nullfaults++;
  if ((char *)g[REG_RIP] != null_at && (char *)g[REG_RIP] != null_store_at) { static const char w[] = "wrong rip\n"; (void)!write(1, w, sizeof w - 1); _exit(9); }
  g[REG_R11] = g[REG_RIP] + 4 - (g[REG_RIP] == (greg_t)null_store_at ? 0x111 : 0); g[REG_RIP] = (greg_t)null_pad;  // resume elsewhere, as JSC does
}
static void ta() {
  struct sigaction sa, old; memset(&sa, 0, sizeof sa); sa.sa_sigaction = onnull; sa.sa_flags = SA_SIGINFO; sigaction(SIGSEGV, &sa, &old);
  u64 good[4] = {1, 2, 3, 4}, r = 0;
  for (int i = 0; i < 2000; i++) { r = mix(r, L_null(i % 3 ? good : 0, i)); r = mix(r, L_nullstore(i % 5 ? good : 0, i)); }
  sigaction(SIGSEGV, &old, 0);
  printf("a null checks: result %lx context %lx faults %d\n", r, seen, nullfaults);
}

// (b) lifted loops that nothing but a signal ends
static volatile u64 stop; static volatile double sent, worst; static volatile int got;
extern "C" NI u64 L_spin(volatile u64 *flag) { u64 n = 0; while (!*flag) n++; return n; }
extern "C" NI u64 L_spin2(volatile u64 *flag, u64 *a) { u64 n = 0; do { for (int i = 0; i < 64; i++) a[i] += n ^ i; n++; } while (!*flag); return n; }
static void onalrm(int) { double t = now() - sent; if (t > worst) worst = t; got++; stop = 1; }
static void *killer(void *t) { for (int i = 0; i < 200; i++) { int g = got; usleep(300); sent = now(); pthread_kill(*(pthread_t *)t, SIGUSR1); while (got == g) usleep(20); } return 0; }
static void *forever(void *) { static u64 never; L_spin(&never); return 0; }
extern "C" u64 L_poll(char *page, u64 n, u64 *out); extern "C" char poll_at[];
asm(R"(
.text
.globl L_poll; .type L_poll,@function
L_poll: push %rbp; mov %rsp,%rbp; push %r13; push %rbx; lea 0x8000(%rdi),%r13; xor %eax,%eax; mov %rsi,%rcx; xor %ebx,%ebx
1: add $1,%rax; lea (%rax,%rax,4),%rbx; mov %rax,%r8; xor %rbx,%r8
.globl poll_at
poll_at: testl %eax,-0x8000(%r13)
  mov %r8,%r9; xor %rbx,%r9; cmp %rax,%r9; jne 2f
  cmp %rcx,%rax; jb 1b
2: mov %rbx,(%rdx); pop %rbx; pop %r13; pop %rbp; ret
.size L_poll,.-L_poll
)");
static char *pollpage; static volatile int polls, pollbad;
static void onpoll(int, siginfo_t *si, void *v) {
  auto *g = ((ucontext_t *)v)->uc_mcontext.gregs; double t = now() - sent; if (t > worst) worst = t;
  if ((char *)g[REG_RIP] != poll_at || (char *)si->si_addr != pollpage || (u64)g[REG_RBX] != 5 * (u64)g[REG_RAX] || g[REG_R8] != (g[REG_RAX] ^ g[REG_RBX])) pollbad++;
  mprotect(pollpage, 4096, PROT_READ | PROT_WRITE); polls++;  // in this order: once it has counted, the poller may close the page again
  g[REG_RIP] += 7; g[REG_R9] = 77;  // and go on behind the poll
}
static void *poller(void *) { for (int i = 0; i < 100; i++) { int p = polls; usleep(200); sent = now(); mprotect(pollpage, 4096, PROT_NONE); double t = now(); while (polls == p && now() - t < 5) usleep(20); } stop = 1; return 0; }
static void tb() {
  pthread_t me = pthread_self(), t; struct sigaction sa; memset(&sa, 0, sizeof sa); sa.sa_handler = onalrm; sigaction(SIGUSR1, &sa, 0);
  pthread_create(&t, 0, killer, &me); u64 a[64] = {0}, n = 0;
  for (;;) { stop = 0; if (got >= 200) break; n += got % 2 ? L_spin(&stop) : L_spin2(&stop, a); }
  pthread_join(t, 0); printf("b signals: %d handled, spun %d\n", got, n > 0); fprintf(stderr, "  worst signal latency %.2f ms\n", worst * 1e3);
  worst = 0; memset(&sa, 0, sizeof sa); sa.sa_sigaction = onpoll; sa.sa_flags = SA_SIGINFO; sigaction(SIGSEGV, &sa, 0);
  pollpage = (char *)mmap(0, 65536, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0); stop = 0; pthread_create(&t, 0, poller, 0); u64 out, r = 0;
  while (!stop) r += L_poll(pollpage, 100000000, &out) > 0;
  pthread_join(t, 0); signal(SIGSEGV, SIG_DFL); printf("b poll page: %d faults, %d wrong\n", polls, pollbad); fprintf(stderr, "  worst poll latency %.2f ms\n", worst * 1e3);
}

// (c) lifted to unlifted and back
extern "C" u64 L_even(u64 n), U_odd(u64 n); static u64 (*volatile fp)(u64) = 0;
extern "C" NI u64 L_even(u64 n) { return n ? U_odd(n - 1) + 1 : 0; }
extern "C" NI u64 U_odd(u64 n) { return n ? L_even(n - 1) + 2 : 0; }
extern "C" NI u64 L_ind(u64 n) { u64 r = 0; for (u64 i = 0; i < n; i++) r = mix(r, fp(i & 7)); return r; }
extern "C" NI u64 L_leaf(u64 x) { return x * 3 + 1; }
extern "C" NI u64 U_leaf(u64 x) { return x * 5 + 2; }
extern "C" NI u64 L_deep(u64 n) { volatile u64 x = n; return n ? L_deep(n - 1) + x : 0; }
static jmp_buf jb;
extern "C" NI void U_jump(u64 v) { longjmp(jb, (int)v + 1); }
extern "C" NI u64 L_nest(u64 n, u64 v) { if (!n) U_jump(v); return L_nest(n - 1, v) + 1; }
extern "C" NI u64 L_catchjmp(u64 v) { volatile u64 k = v; int r = setjmp(jb); if (!r) return L_nest(v % 9, v); return k * 100 + r; }
struct Err { u64 v; };
extern "C" NI u64 U_throw(u64 v) { if (v % 3) throw Err{v}; return v; }
struct Guard { u64 *p; ~Guard() { *p += 7; } };
extern "C" NI u64 L_through(u64 n, u64 v, u64 *log) { Guard g{log}; return n ? L_through(n - 1, v, log) + 1 : U_throw(v); }
extern "C" NI u64 L_catch(u64 v, u64 *log) { try { return L_through(v % 5, v, log); } catch (Err &e) { return e.v * 1000 + *log; } }
static ucontext_t ca, cb; static u64 cosum;
extern "C" NI void L_yield(u64 v) { cosum = mix(cosum, v); swapcontext(&cb, &ca); }
extern "C" void L_co() { for (u64 i = 0;; i++) L_yield(i); }
static void *deep(void *out) { u64 r = 0; for (int i = 0; i < 3; i++) r += L_deep(1000000); r = mix(r, L_even(300001)); *(u64 *)out = r; return 0; }
static void tc() {
  u64 r = 0; for (u64 i = 0; i < 200; i++) r = mix(r, L_even(i)); fp = L_leaf; r = mix(r, L_ind(10000)); fp = U_leaf; r = mix(r, L_ind(10000)); printf("c calls: %lx\n", r);
  r = 0; for (u64 i = 0; i < 2000; i++) r = mix(r, L_catchjmp(i)); printf("c longjmp: %lx\n", r);
  r = 0; u64 log = 0; for (u64 i = 0; i < 2000; i++) r = mix(r, L_catch(i, &log)); printf("c exceptions: %lx\n", r);
  static char st[65536]; getcontext(&cb); cb.uc_stack.ss_sp = st; cb.uc_stack.ss_size = sizeof st; makecontext(&cb, L_co, 0); for (int i = 0; i < 2000; i++) swapcontext(&ca, &cb); printf("c two stacks: %lx\n", cosum);
  pthread_attr_t at; pthread_attr_init(&at); size_t z = 512ul << 20; void *m = mmap(0, z, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE, -1, 0);
  pthread_attr_setstack(&at, m, z); pthread_t t; u64 o = 0; pthread_create(&t, &at, deep, &o); pthread_join(t, 0); printf("c deep recursion: %lx\n", o);
}

// (d) two threads
struct Shared { volatile u64 a, pad1[7], b, pad2[7], c, pad3[7], lock, pad4[7], n; volatile uint32_t w; volatile uint8_t bt; u64 xsum[2]; } sh;
extern "C" NI void L_locked(Shared *s, u64 n, u64 me) {
  for (u64 i = 0; i < n; i++) {
    asm volatile("lock incq %0" : "+m"(s->a)); asm volatile("lock addq $3,%0" : "+m"(s->a)); asm volatile("lock subl $1,%0" : "+m"(s->w)); u64 x = 1; asm volatile("lock xaddq %1,%0" : "+m"(s->b), "+r"(x)); s->xsum[me] += x;
    asm volatile("lock xorb %b1,%0" : "+m"(s->bt) : "q"(me)); asm volatile("lock orq %1,%0" : "+m"(s->c) : "r"(1ull << (me * 8 + i % 8))); asm volatile("lock andq %1,%0" : "+m"(s->c) : "r"(~(1ull << (me * 8 + (i + 3) % 8))));
    u64 old = s->pad1[0], neu; do neu = old + 5; while (!__atomic_compare_exchange_n(&s->pad1[0], &old, neu, 0, __ATOMIC_SEQ_CST, __ATOMIC_SEQ_CST));
    u64 y = 1; do { y = 1; asm volatile("xchgq %1,%0" : "+m"(s->lock), "+r"(y)); } while (y); s->n++; s->lock = 0;
  }
}
extern "C" NI u64 L_mp(volatile u64 *x, volatile u64 *y, u64 n, u64 me) {  // message passing: a sees b's data whenever it sees b's flag
  u64 bad = 0; if (me) for (u64 i = 1; i <= n; i++) { *x = i; *y = i; } else for (u64 f = 0; f < n;) { f = *y; if (*x < f) bad++; } return bad;
}
extern "C" NI u64 L_sb(volatile u64 *mine, volatile u64 *theirs, volatile u64 *go, volatile u64 *res, u64 n, u64 me) {  // store buffering with mfence: never both 0
  u64 bad = 0; for (u64 i = 1; i <= n; i++) { *mine = i; asm volatile("mfence"); u64 t = *theirs; res[me * 8] = t < i ? 2 * i : 2 * i + 1; go[me * 8] = i; while (go[(1 - me) * 8] < i); if (!me && res[0] == 2 * i && res[8] == 2 * i) bad++; go[me * 8 + 16] = i; while (go[(1 - me) * 8 + 16] < i); } return bad;
}
extern "C" NI u64 L_bits(u64 *p, long n) {  // bit numbers beyond the operand, both ways, in a register; p points into the middle
  u64 h = 0; for (long i = -n; i < n; i += 7) {
    unsigned char c; int j = (int)i; short w = (short)i;
#define B(op, r) asm volatile(op "\n setc %1" : "+m"(*p), "=q"(c) : "r"(r) : "memory", "cc"); h = h * 31 + c;
    B("lock btsq %2,%0", i) B("lock btrl %2,%0", j + 3) B("lock btcw %w2,%0", (int)w + 5) B("btsq %2,%0", i + 1) B("btrl %2,%0", j - 40) B("btcq %2,%0", i + 9) B("btq %2,%0", i + 2) B("btl %2,%0", j - 1)
    asm volatile("lock btsq $37,%0\n setc %1" : "+m"(*p), "=q"(c) : : "cc"); h = h * 31 + c; asm volatile("lock btrl $5,%0\n setc %1" : "+m"(*p), "=q"(c) : : "cc"); h = h * 31 + c;
#undef B
  } return h;
}
static u64 big[64] __attribute__((aligned(64))); static std::atomic<u64> badd;
static void *worker(void *v) { u64 me = (u64)v; L_locked(&sh, 200000, me); badd += L_mp(&big[0], &big[8], 5000000, me); badd += L_sb(&big[16 + 8 * me], &big[16 + 8 * (1 - me)], &big[32], &big[24], 0, me); return 0; }
static u64 S2[80] __attribute__((aligned(64)));
static void *worker2(void *v) { u64 me = (u64)v; badd += L_sb(&S2[8 * me], &S2[8 * (1 - me)], &S2[16], &S2[56], 200000, me); return 0; }
static void td() {
  static u64 bm[128]; u64 bh = L_bits(bm + 64, 3000); for (u64 x : bm) bh = bh * 1000003 + x; printf("d bits: %lx\n", bh);
  sh.w = 400000; pthread_t t[2]; for (u64 i = 0; i < 2; i++) pthread_create(&t[i], 0, worker, (void *)i); for (auto x : t) pthread_join(x, 0);
  printf("d locked: %lu %u %lu %u %lu %lu lock %lu xadd %s\n", sh.a, sh.w, sh.b, sh.bt, sh.pad1[0], sh.n, sh.lock, sh.xsum[0] + sh.xsum[1] == 400000ull * 399999 / 2 ? "ok" : "wrong");
  for (u64 i = 0; i < 2; i++) pthread_create(&t[i], 0, worker2, (void *)i); for (auto x : t) pthread_join(x, 0); printf("d ordering: %lu broken\n", (u64)badd);
}
int main(int c, char **v) {
  setvbuf(stdout, 0, _IOLBF, 0);
  show = c > 2; for (const char *p = c > 1 ? v[1] : "abcde"; *p; p++) {
    double t = now(); if (*p == 'a') ta(); if (*p == 'b') tb(); if (*p == 'c') tc(); if (*p == 'd') td();
    if (*p == 'e') { pthread_t q; for (int i = 0; i < 3; i++) pthread_create(&q, 0, forever, 0); usleep(20000); printf("e exiting with three threads in loops\n"); fprintf(stderr, "  %c %.2f s\n", *p, now() - t); exit(0); }
    fprintf(stderr, "  %c %.2f s\n", *p, now() - t);
  }
}
