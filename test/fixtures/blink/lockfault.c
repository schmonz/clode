// lockfault.c: what an instruction that faults, or whose process is killed, leaves behind. On x86, nothing: it stored
// nothing, moved no register, and holds nothing that others wait for. Prints a line for each case, ending in 1 when
// right, and exits 1 if one is wrong. (Patches 0044, 0046, 0047, 0049, 0050 and 0052.) Without 0047 it hangs, so run
// one case at a time to see the others: lockfault [CASE...].
#include <setjmp.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
typedef uint64_t u64;
static sigjmp_buf jb;
static volatile int got;
static int bad;
static uint8_t *pg;  // a page, one with no access, and more
static void onsig(int sig) {
  got = sig;
  siglongjmp(jb, 1);
}
static void say(const char *name, int ok) {
  printf("%s: %d\n", name, ok);
  fflush(stdout);
  bad |= !ok;
}
// Runs an instruction whose operand p starts 4 bytes before the page with no access. An earlier one that crossed a page
// has left its bytes in Blink's buffer. The first page must stay as it is.
#define TAIL(name, signo, ...)                                                                                  \
  do {                                                                                                          \
    uint8_t *p = pg + 4092;                                                                                     \
    memset(pg, 0xaa, 4096);                                                                                     \
    asm volatile("movq %1,%0" : "=m"(*(u64 *)(pg + 3 * 4096 - 4)) : "r"(0x1122334455667788));                   \
    got = 0;                                                                                                    \
    if (!sigsetjmp(jb, 1)) __VA_ARGS__;                                                                         \
    asm volatile("nop; nop" ::: "memory");                                                                      \
    int same = 1;                                                                                               \
    for (int i = 0; i < 4096; i++) same &= pg[i] == 0xaa;                                                       \
    say(name, got == signo && same);                                                                            \
  } while (0)
static void stale(void) {
  TAIL("mov that faults stores nothing", SIGSEGV, { asm volatile("movq %1,%0" : "=m"(*(u64 *)p) : "r"(0ull)); });
  TAIL("lock add that faults stores nothing", SIGSEGV, { asm volatile("lock addq $1,%0" : "+m"(*(u64 *)p)); });
  TAIL("cmpxchg8b that faults stores nothing", SIGSEGV,
       { asm volatile("cmpxchg8b %0" : "+m"(*(u64 *)p) : "a"(0), "d"(0), "b"(0), "c"(0) : "cc"); });
  TAIL("lock cmpxchg8b that faults stores nothing", SIGSEGV,
       { asm volatile("lock cmpxchg8b %0" : "+m"(*(u64 *)p) : "a"(0), "d"(0), "b"(0), "c"(0) : "cc"); });
}
static void maskmov(void) {
  uint8_t ones[16];
  memset(ones, 0x81, 16);
  TAIL("maskmovdqu that faults stores nothing", SIGSEGV,
       { asm volatile("movdqu %1,%%xmm0; maskmovdqu %%xmm0,%%xmm0" ::"D"(p), "m"(ones) : "xmm0", "memory"); });
}
static void lockbt(void) {
  TAIL("lock bt is invalid", SIGILL, { asm volatile(".byte 0xf0; btq $0,%0" : "+m"(*(u64 *)pg)::"cc"); });
  TAIL("lock bt is invalid on memory that isn't there", SIGILL,
       { asm volatile(".byte 0xf0; btq $0,%0" : "+m"(*(u64 *)(pg + 4096))::"cc"); });
}
static void pop(void) {
  // the handler jumps out, so the stack pointer is taken from the signal's frame
  static volatile u64 before, after;
  struct sigaction sa = {0}, old;
  void hook(int, siginfo_t *, void *);
  sa.sa_sigaction = hook;
  sa.sa_flags = SA_SIGINFO | SA_ONSTACK;
  extern volatile u64 *hooksp;
  hooksp = &after;
  sigaction(SIGSEGV, &sa, &old);
  if (!sigsetjmp(jb, 1))
    asm volatile("lea -128(%%rsp),%%rsp; push $7; mov %%rsp,%0; popq (%1)" : "=m"(before) : "r"(pg + 4096) : "memory");
  sigaction(SIGSEGV, &old, 0);
  say("pop to memory that faults pops nothing", after && after == before);
}
volatile u64 *hooksp;
void hook(int sig, siginfo_t *si, void *uc) {
  (void)sig, (void)si;
  // struct ucontext: flags, link, stack (3 words), then r8 to r15, rdi, rsi, rbp, rbx, rdx, rax, rcx, rsp
  *hooksp = ((u64 *)uc)[5 + 15];
  siglongjmp(jb, 1);
}
static void held(void) {
  // off by one, so that Blink takes its bus lock; and later the same place again
  got = 0;
  if (!sigsetjmp(jb, 1)) asm volatile("lock incq %0" : "+m"(*(u64 *)(pg + 4096 + 1))::"cc");
  int first = got;
  got = 0;
  if (!sigsetjmp(jb, 1)) asm volatile("lock cmpxchg8b %0" : "+m"(*(u64 *)(pg + 4096 + 1)) : "a"(0), "d"(0), "b"(0), "c"(0) : "cc");
  mprotect(pg + 4096, 4096, PROT_READ | PROT_WRITE);
  *(volatile uint8_t *)(pg + 4096 + 1) = 1;
  asm volatile("lock incq %0" : "+m"(*(u64 *)(pg + 4096 + 1))::"cc");
  say("locked instructions that fault let go", first == SIGSEGV && got == SIGSEGV && pg[4096 + 1] == 2);
  memset(pg + 4096, 0, 16);
  mprotect(pg + 4096, 4096, PROT_NONE);
}
static double now(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec + t.tv_nsec / 1e9;
}
static void killed(void) {
  // children do locked instructions on shared memory, and are killed at any moment
  uint8_t *sh = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
  double worst = 0;
  for (int i = 0; i < 40 && worst < .5; i++) {
    int pid = fork();
    if (!pid) for (;;) asm volatile("lock incq %0" : "+m"(*(u64 *)(sh + 1))::"cc");
    while (!*(volatile u64 *)(sh + 1)) usleep(100);
    usleep(500 + i * 37);
    kill(pid, SIGKILL);
    waitpid(pid, 0, 0);
    double t = now();
    asm volatile("lock incq %0" : "+m"(*(u64 *)(sh + 1))::"cc");
    t = now() - t;
    if (t > worst) worst = t;
  }
  fprintf(stderr, "longest wait after a kill: %.3f s\n", worst);
  say("a process killed in a locked instruction doesn't stop the others", worst < 10);
}
int main(int argc, char **argv) {
  static const struct { const char *name; void (*f)(void); } t[] = {
      {"stale", stale}, {"maskmov", maskmov}, {"lockbt", lockbt}, {"pop", pop}, {"held", held}, {"killed", killed}};
  struct sigaction sa = {0};
  stack_t ss = {.ss_sp = malloc(65536), .ss_size = 65536};
  pg = mmap(0, 16 * 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (pg == MAP_FAILED || mprotect(pg + 4096, 4096, PROT_NONE) || sigaltstack(&ss, 0)) return 2;
  sa.sa_handler = onsig;
  sa.sa_flags = SA_ONSTACK;
  sigaction(SIGSEGV, &sa, 0);
  sigaction(SIGBUS, &sa, 0);
  sigaction(SIGILL, &sa, 0);
  for (unsigned i = 0; i < sizeof t / sizeof *t; i++) {
    int run = argc < 2;
    for (int j = 1; j < argc; j++) run |= !strcmp(argv[j], t[i].name);
    if (run) t[i].f();
  }
  return bad;
}
