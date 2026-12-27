// rostore.c: stores to a page that's write protected, and across into one. Prints for each instruction the signal, its code,
// if the address is in that page, what became of memory and the registers, and is to print under Blink what it prints natively.
// Then code that's written with string instructions and a push, where the new code has to run. (Patch 0054.)
#define _GNU_SOURCE
#include <setjmp.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <ucontext.h>
#include <unistd.h>
typedef uint64_t u64;
static sigjmp_buf jb;
static volatile int got, code;
static u64 di, cx, sp, fl;
static uint8_t *volatile where;
static uint8_t *pg;
static void on(int sig, siginfo_t *si, void *uc) {
  greg_t *r = ((ucontext_t *)uc)->uc_mcontext.gregs;
  if (!pg) {
    static const char m[] = "code written over itself: a fault\n";
    if (write(1, m, sizeof m - 1)) {}
    _exit(1);
  }
  got = sig, code = si->si_code, where = si->si_addr;
  di = r[REG_RDI], cx = r[REG_RCX], sp = r[REG_RSP], fl = r[REG_EFL];
  siglongjmp(jb, 1);
}
static void reset(void) {
  mprotect(pg + 4096, 4096, PROT_READ | PROT_WRITE);
  memset(pg, 0xaa, 8192);
  mprotect(pg + 4096, 4096, PROT_READ);
  got = code = 0, where = 0, di = cx = sp = fl = 0;
}
// Which byte of the operand in that page the address is depends on the CPU, and on Blink's C library.
// p is where the operand is: at the start of the protected page, or a few bytes ahead of it
#define T(name, back, regs, ...)                                                                                       \
  do {                                                                                                                 \
    static uint8_t *p;                                                                                                 \
    reset();                                                                                                           \
    p = pg + 4096 - (back);                                                                                            \
    if (!sigsetjmp(jb, 1)) __VA_ARGS__;                                                                                \
    int n = 0;                                                                                                         \
    for (int i = 0; i < 8192; i++) n += pg[i] != 0xaa;                                                                 \
    printf("%-15s -%-3d signal %d code %d, %d bytes changed", name, back, got, code, n);                               \
    if (where >= pg + 4096 && where < pg + 8192) printf(", address in the page");                                      \
    else if (got) printf(", address %ld", (long)(where - pg));                                                         \
    if (regs & 1) printf(", rdi %ld", (long)(di - (u64)pg));                                                           \
    if (regs & 2) printf(", rcx %ld", (long)cx);                                                                       \
    if (regs & 4) printf(", rsp %ld", (long)(sp - (u64)pg));                                                           \
    if (regs & 8) printf(", zf %d", (int)(fl >> 6 & 1));                                                               \
    printf("\n");                                                                                                      \
  } while (0)
static void push(uint8_t *p, int call) {
  // the handler has a stack of its own, and doesn't come back
  asm volatile("mov %%rsp,%%rbx; mov %0,%%rsp; test %1,%1; jnz 1f; push $7; jmp 2f; 1: call 2f; 2: mov %%rbx,%%rsp" ::"r"(p + 8), "r"(call)
               : "rbx", "memory", "cc");
}
int main(void) {
  static char alt[65536];
  static uint8_t big[1024] __attribute__((aligned(64)));
  uint8_t ones[16];
  double d = 1.5;
  u64 src[4] = {1, 2, 3, 4};
  stack_t ss = {.ss_sp = alt, .ss_size = sizeof alt};
  struct sigaction sa = {0};
  sigaltstack(&ss, 0);
  sa.sa_sigaction = on;
  sa.sa_flags = SA_SIGINFO | SA_ONSTACK;
  sigaction(SIGSEGV, &sa, 0);
  sigaction(SIGBUS, &sa, 0);
  memset(ones, 0x81, 16);
  pg = mmap((void *)0x10000000, 4 * 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0);
  for (int b = 0; b <= 4; b += 4) {
#define STR(op, n) asm volatile(op ::"D"(p), "S"(src), "a"(0ull), "c"(n) : "memory")
    T("mov", b, 0, { asm volatile("movq $0,(%0)" ::"r"(p) : "memory"); });
    T("stosb", b, 1, { asm volatile("stosb" ::"D"(p + b), "a"(0) : "memory"); });
    T("stosw", b ? 1 : 0, 1, { STR("stosw", 1ull); });
    T("stosl", b ? 2 : 0, 1, { STR("stosl", 1ull); });
    T("stosq", b, 1, { STR("stosq", 1ull); });
    T("movsq", b, 1, { STR("movsq", 1ull); });
    T("fstpl", b, 0, { asm volatile("fninit; fldl %1; fstpl (%0)" ::"r"(p), "m"(d) : "memory"); });
    T("fstpt", b, 0, { asm volatile("fninit; fldl %1; fstpt (%0)" ::"r"(p), "m"(d) : "memory"); });
    T("fistpq", b, 0, { asm volatile("fninit; fld1; fistpq (%0)" ::"r"(p) : "memory"); });
    T("fnstcw", b ? 1 : 0, 0, { asm volatile("fninit; fnstcw (%0)" ::"r"(p) : "memory"); });
    T("fnstenv", b * 4, 0, { asm volatile("fninit; fnstenv (%0)" ::"r"(p) : "memory"); });
    T("maskmovdqu", b * 2, 0, { asm volatile("movdqu %1,%%xmm0; maskmovdqu %%xmm0,%%xmm0" ::"D"(p), "m"(ones) : "xmm0", "memory"); });
    T("push", b, 4, { push(p, 0); });
    T("call", b, 4, { push(p, 1); });
    if (b) T("movabs", 4, 0, { asm volatile("movabs %%rax,0x10000ffc" ::"a"(0ull) : "memory"); });
    else T("movabs", 0, 0, { asm volatile("movabs %%rax,0x10001000" ::"a"(0ull) : "memory"); });
    T("movdqu", b * 2, 0, { asm volatile("movdqu %%xmm0,(%0)" ::"r"(p) : "memory"); });
    T("pextrq", b, 0, { asm volatile("pextrq $0,%%xmm0,(%0)" ::"r"(p) : "memory"); });
    T("cmpxchg8b", b, 0, { asm volatile("cmpxchg8b (%0)" ::"r"(p), "a"(0), "d"(0), "b"(0), "c"(0) : "memory", "cc"); });
    // these compare, differ and write nothing, and fault all the same
#define CX(op) asm volatile(op ::"r"(p), "a"(0x55u), "d"(0x55u), "b"(1), "c"(1) : "memory", "cc")
    T("cmpxchgb", 0, 0, { CX("cmpxchgb %%cl,(%0)"); });
    T("cmpxchgl", b / 2, 0, { CX("cmpxchgl %%ecx,(%0)"); });
    T("cmpxchgq", b, 0, { CX("cmpxchgq %%rcx,(%0)"); });
    T("lock cmpxchgw", b / 4, 0, { CX("lock cmpxchgw %%cx,(%0)"); });
    T("lock cmpxchgl", b / 2, 0, { CX("lock cmpxchgl %%ecx,(%0)"); });
    T("lock cmpxchgq", b, 0, { CX("lock cmpxchgq %%rcx,(%0)"); });
    T("lock cmpxchg8b", b, 0, { CX("lock cmpxchg8b (%0)"); });
    // this one would write, and leaves the flags alone if it can't. the test makes zf 0
    T("cmpxchgq", b, 8, { asm volatile("test %%rcx,%%rcx; cmpxchgq %%rcx,(%0)" ::"r"(p), "a"(0xaaaaaaaaaaaaaaaaull), "c"(1ull) : "memory", "cc"); });
    if (!b) T("cmpxchg16b", 0, 0, { CX("cmpxchg16b (%0)"); });
    if (!b) T("lock cmpxchg16b", 0, 0, { CX("lock cmpxchg16b (%0)"); });
  }
  T("rep stosb", 16, 3, { STR("rep stosb", 64ull); });
  T("rep stosq", 16, 3, { STR("rep stosq", 4ull); });
  T("rep movsb", 16, 3, { asm volatile("rep movsb" ::"D"(p), "S"(big), "c"(64ull) : "memory"); });
  T("rep movsq", 16, 3, { STR("rep movsq", 4ull); });
  T("rep stosq", 12, 3, { STR("rep stosq", 4ull); });
  T("fxsave", 0, 0, { asm volatile("fxsave (%0)" ::"r"(p) : "memory"); });
  T("fxsave", 256, 0, { asm volatile("fxsave (%0)" ::"r"(p) : "memory"); });
  // the last part, the upper halves of the ymm registers, crosses into the page
  T("xsave", 640, 0, { asm volatile("xsave (%0)" ::"r"(p), "a"(7), "d"(0) : "memory"); });
  // code that's written while it can be run: each version returns another number, and runs often enough to be compiled
  uint8_t *x = mmap(0, 8192, PROT_READ | PROT_WRITE | PROT_EXEC, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  int wrong = 0;
  fflush(stdout);
  pg = 0;
  for (int k = 0; k < 200; k++) {
    uint8_t *c = x + 4096 - 4 * (k & 1);  // odd ones cross a page
    u64 insn;
    uint8_t b[8] = {0xb8, k, 0, 0, 0, 0xc3, 0x90, 0x90};  // mov $k,%eax; ret
    memcpy(&insn, b, 8);
    void *D = c, *S = b;
    u64 n = 8;
    switch (k / 2 % 5) {
      case 0: asm volatile("rep movsb" : "+D"(D), "+S"(S), "+c"(n)::"memory"); break;
      case 1: asm volatile("stosq" : "+D"(D) : "a"(insn) : "memory"); break;
      case 2: asm volatile("movsq" : "+D"(D), "+S"(S)::"memory"); break;
      case 3: asm volatile("mov %%rsp,%%rbx; mov %0,%%rsp; push %1; mov %%rbx,%%rsp" ::"r"(c + 8), "r"(insn) : "rbx", "memory"); break;
      default: asm volatile("fildq %1; fistpq (%0)" ::"r"(c), "m"(insn) : "memory"); break;
    }
    for (int i = 0; i < 300; i++) wrong += ((int (*)(void))c)() != k;
  }
  printf("code written over itself: %d wrong\n", wrong);
  return 0;
}
