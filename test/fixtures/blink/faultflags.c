#define _GNU_SOURCE
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/mman.h>
#include <ucontext.h>
#include <unistd.h>

extern char read_at[], after_read[], shifted[], after_shifted[];
extern void probe(unsigned, int *);
extern void probe_shift(unsigned, int *);
__asm__(".text\n"
        "probe: cmp $0,%edi\n"
        "read_at: mov (%rsi),%eax\n"
        "after_read: add $1,%eax\n"
        "ret\n"
        "probe_shift: cmp $0,%edi\n"
        "shl $32,%eax\n"
        "shifted: mov (%rsi),%eax\n"
        "after_shifted: add $1,%eax\n"
        "ret\n");

static volatile sig_atomic_t calls, wrong;
static int *page;

static void handler(int sig, siginfo_t *info, void *ctx) {
  greg_t *g = ((ucontext_t *)ctx)->uc_mcontext.gregs;
  int shift = g[REG_RIP] == (greg_t)shifted;
  if (info->si_addr != page || (!shift && g[REG_RIP] != (greg_t)read_at)) _exit(3);
  unsigned char x = g[REG_RDI];
  int expected = (!__builtin_parity(x) << 2) | (!x << 6);
  if ((g[REG_EFL] & 0x8d5) != expected) ++wrong;
  ++calls;
  g[REG_RIP] = (greg_t)(shift ? after_shifted : after_read);
}

int main(void) {
  struct sigaction sa = {0};
  sa.sa_sigaction = handler;
  sa.sa_flags = SA_SIGINFO;
  page = mmap(0, 4096, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (page == MAP_FAILED || sigaction(SIGSEGV, &sa, 0)) return 2;
  int good = 0;
  for (unsigned i = 0; i < 4096; ++i) {
    probe(i & 255, i % 3 ? &good : page);
    probe_shift(i & 255, i % 3 ? &good : page);
  }
  printf("cmp: %d faults, %d wrong\n", (int)calls, (int)wrong);
  return calls != 2732 || wrong;
}
