// Static x86-64 guest exercising Blink's LIFT_MEMORY_TLB (kind 4) runtime contract.
#define _GNU_SOURCE
#include <fcntl.h>
#include <pthread.h>
#include <setjmp.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/wait.h>
#include <ucontext.h>
#include <unistd.h>

extern uint64_t L_rw64(uint64_t *p);
extern char L_rw64_fault[], L_rw64_end[];
__asm__(".text\n"
        ".global L_rw64\n"
        "L_rw64:\n"
        ".global L_rw64_fault\n"
        "L_rw64_fault: mov (%rdi),%rax\n"
        "add $10,%rax\n"
        "mov %rax,(%rdi)\n"
        ".global L_rw64_end\n"
        "L_rw64_end: ret\n");

extern uint64_t L_read64(const void *p);
extern char L_read64_fault[], L_read64_end[];
__asm__(".text\n"
        ".global L_read64\n"
        "L_read64:\n"
        ".global L_read64_fault\n"
        "L_read64_fault: mov (%rdi),%rax\n"
        ".global L_read64_end\n"
        "L_read64_end: ret\n");

extern void L_write64(void *p, uint64_t v);
extern char L_write64_fault[], L_write64_end[];
__asm__(".text\n"
        ".global L_write64\n"
        "L_write64:\n"
        ".global L_write64_fault\n"
        "L_write64_fault: mov %rsi,(%rdi)\n"
        ".global L_write64_end\n"
        "L_write64_end: ret\n");

extern uint64_t L_xadd64(void *p, uint64_t v);
extern char L_xadd64_fault[], L_xadd64_end[];
__asm__(".text\n"
        ".global L_xadd64\n"
        "L_xadd64:\n"
        ".global L_xadd64_fault\n"
        "L_xadd64_fault: lock xadd %rsi,(%rdi)\n"
        "mov %rsi,%rax\n"
        ".global L_xadd64_end\n"
        "L_xadd64_end: ret\n");

extern void L_spin(volatile uint64_t *flag);
extern char L_spin_end[];
__asm__(".text\n"
        ".global L_spin\n"
        "L_spin:\n"
        "1: mov (%rdi),%rax\n"
        "test %rax,%rax\n"
        "jz 1b\n"
        ".global L_spin_end\n"
        "L_spin_end: ret\n");

static volatile sig_atomic_t got_sig, got_code;
static volatile uintptr_t got_rip, got_addr;
static volatile uint64_t got_efl;
static sigjmp_buf recover;

static void on_fault(int sig, siginfo_t *si, void *ucv) {
  ucontext_t *uc = (ucontext_t *)ucv;
  got_sig = sig;
  got_code = si->si_code;
  got_addr = (uintptr_t)si->si_addr;
  got_rip = (uintptr_t)uc->uc_mcontext.gregs[REG_RIP];
  got_efl = (uint64_t)uc->uc_mcontext.gregs[REG_EFL];
  siglongjmp(recover, 1);
}

static void install_fault(void) {
  struct sigaction sa = {0};
  sa.sa_sigaction = on_fault;
  sa.sa_flags = SA_SIGINFO;
  sigaction(SIGSEGV, &sa, 0);
  sigaction(SIGBUS, &sa, 0);
}

static int test_basic(void) {
  uint64_t word = 32;
  uint64_t r1 = L_rw64(&word);
  uint64_t r2 = L_rw64(&word);
  uint64_t r3 = L_read64(&word);
  L_spin(&word);  // Already nonzero, so entry coverage needs no worker scheduling.
  printf("basic: r1=%lu r2=%lu r3=%lu word=%lu\n", r1, r2, r3, word);
  return (r1 == 42 && r2 == 52 && r3 == 52 && word == 52) ? 0 : 1;
}

static int test_cross(void) {
  uint8_t *p = mmap(0, 8192, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANON, -1, 0);
  if (p == MAP_FAILED) return 2;
  uint64_t want = 0x0102030405060708ull;
  memcpy(p + 4092, &want, 8);
  uint64_t got = L_read64(p + 4092);
  // Now make second page read-only; cross-page write must fault without modifying page 1.
  uint64_t before = 0xdeadbeefcafebabeull;
  memcpy(p + 4092, &before, 8);
  if (mprotect(p + 4096, 4096, PROT_READ)) return 3;
  install_fault();
  got_sig = 0;
  if (!sigsetjmp(recover, 1)) {
    L_write64(p + 4092, 0x1122334455667788ull);
    printf("cross: NO FAULT\n");
    return 4;
  }
  uint32_t page1_after;
  memcpy(&page1_after, p + 4092, 4);
  uint32_t page1_before = (uint32_t)before;
  printf("cross: read=%#lx sig=%d rip_ok=%d addr_ok=%d p1_unchanged=%d\n",
         (unsigned long)got, (int)got_sig,
         got_rip == (uintptr_t)L_write64_fault,
         got_addr == (uintptr_t)(p + 4096),
         page1_after == page1_before);
  return (got == want && got_sig == SIGSEGV &&
          got_rip == (uintptr_t)L_write64_fault &&
          page1_after == page1_before) ? 0 : 5;
}

static int test_atomic(void) {
  uint8_t buf[64];
  memset(buf, 0, sizeof buf);
  uint64_t *aligned = (uint64_t *)(((uintptr_t)buf + 15) & ~15ull);
  uint64_t *unaligned = (uint64_t *)((uint8_t *)aligned + 17);
  *aligned = 100;
  uint64_t o1 = L_xadd64(aligned, 23);
  *unaligned = 200;
  uint64_t o2 = L_xadd64(unaligned, 55);
  printf("atomic: o1=%lu v1=%lu o2=%lu v2=%lu\n", o1, *aligned, o2, *unaligned);
  return (o1 == 100 && *aligned == 123 && o2 == 200 && *unaligned == 255) ? 0 : 1;
}

static int test_fault(void) {
  install_fault();
  // NULL read
  got_sig = 0;
  if (!sigsetjmp(recover, 1)) {
    L_read64(0);
    return 2;
  }
  int null_ok = (got_sig == SIGSEGV && got_rip == (uintptr_t)L_read64_fault && got_addr == 0);
  // Non-canonical read
  got_sig = 0;
  if (!sigsetjmp(recover, 1)) {
    L_read64((const void *)0x0000800000001000ull);
    return 3;
  }
  int nc_ok = (got_sig == SIGSEGV && got_rip == (uintptr_t)L_read64_fault);
  // PROT_NONE read
  void *p = mmap(0, 4096, PROT_NONE, MAP_PRIVATE | MAP_ANON, -1, 0);
  got_sig = 0;
  if (!sigsetjmp(recover, 1)) {
    L_read64(p);
    return 4;
  }
  int prot_ok = (got_sig == SIGSEGV && got_rip == (uintptr_t)L_read64_fault && got_addr == (uintptr_t)p);
  printf("fault: null=%d nc=%d prot=%d\n", null_ok, nc_ok, prot_ok);
  return (null_ok && nc_ok && prot_ok) ? 0 : 5;
}

static int test_sigbus(void) {
  char path[] = "/tmp/lifttlb-bus-XXXXXX";
  int fd = mkstemp(path);
  if (fd < 0) return 2;
  unlink(path);
  uint8_t zero[4096] = {0};
  if (write(fd, zero, 4096) != 4096) return 3;
  void *p = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  if (p == MAP_FAILED) return 4;
  if (ftruncate(fd, 0)) return 5;
  install_fault();
  got_sig = 0;
  if (!sigsetjmp(recover, 1)) {
    L_read64(p);
    printf("sigbus: NO FAULT\n");
    return 6;
  }
  printf("sigbus: sig=%d rip_ok=%d addr_ok=%d\n",
         (int)got_sig, got_rip == (uintptr_t)L_read64_fault, got_addr == (uintptr_t)p);
  return (got_sig == SIGBUS && got_rip == (uintptr_t)L_read64_fault) ? 0 : 7;
}

static int test_rwx(void) {
  uint8_t *p = mmap(0, 4096, PROT_READ | PROT_WRITE | PROT_EXEC, MAP_PRIVATE | MAP_ANON, -1, 0);
  if (p == MAP_FAILED) return 2;
  // mov eax, 11; ret
  const uint8_t c1[] = {0xb8, 11, 0, 0, 0, 0xc3};
  memcpy(p, c1, sizeof c1);
  int (*fn)(void) = (int (*)(void))p;
  int v1 = fn();
  // Patch via lifted L_write64: mov eax, 77; ret (must invalidate Blink JIT if cached!)
  uint64_t c2 = 0x0000c30000004db8ull;
  L_write64(p, c2);
  int v2 = fn();
  printf("rwx: v1=%d v2=%d\n", v1, v2);
  return (v1 == 11 && v2 == 77) ? 0 : 3;
}

static _Atomic(int) stop_flag;
static uint8_t *shared_page;
static void *worker(void *arg) {
  (void)arg;
  uint64_t sum = 0;
  while (!atomic_load(&stop_flag)) {
    sum += L_read64(shared_page);
  }
  return (void *)(uintptr_t)sum;
}

static int test_stress(void) {
  shared_page = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANON, -1, 0);
  if (shared_page == MAP_FAILED) return 2;
  *(uint64_t *)shared_page = 7;
  pthread_t th;
  if (pthread_create(&th, 0, worker, 0)) return 3;
  // Exercise mprotect, MAP_FIXED, MADV_DONTNEED, brk shrink while worker reads via TLB.
  for (int i = 0; i < 40; i++) {
    void *tmp = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANON, -1, 0);
    if (tmp == MAP_FAILED) return 4;
    *(uint64_t *)tmp = i;
    mprotect(tmp, 4096, PROT_READ);
    madvise(tmp, 4096, MADV_DONTNEED);
    mmap(tmp, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANON | MAP_FIXED, -1, 0);
    munmap(tmp, 4096);
    void *b0 = sbrk(8192);
    if (b0 != (void *)-1) sbrk(-8192);
  }
  atomic_store(&stop_flag, 1);
  void *ret = 0;
  pthread_join(th, &ret);
  // Fork check: child resets lift_quiesce_count and TLB cleanly.
  pid_t pid = fork();
  if (pid < 0) return 5;
  if (pid == 0) {
    uint64_t child_val = 50;
    uint64_t r = L_rw64(&child_val);
    _exit(r == 60 ? 0 : 9);
  }
  int st = 0;
  waitpid(pid, &st, 0);
  int child_ok = WIFEXITED(st) && WEXITSTATUS(st) == 0;
  printf("stress: child_ok=%d\n", child_ok);
  return child_ok ? 0 : 6;
}

static int test_stale_after_munmap(void) {
  // Verify LiftQuiesceTlb + lift_tlb_gen actually invalidates cached TLB entries!
  uint8_t *p = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANON, -1, 0);
  if (p == MAP_FAILED) return 2;
  *(uint64_t *)p = 0xaaaa1111aaaa1111ull;
  uint64_t v1 = L_read64(p);
  if (munmap(p, 4096)) return 3;
  // Remap same VA with fresh zeroed page (must NOT return old cached value!).
  uint8_t *p2 = mmap(p, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANON | MAP_FIXED, -1, 0);
  if (p2 != p) return 4;
  uint64_t v2 = L_read64(p2);
  // Also madvise(MADV_DONTNEED) must clear cached value and show zero!
  *(uint64_t *)p2 = 0xbbbb2222bbbb2222ull;
  uint64_t v3 = L_read64(p2);
  if (madvise(p2, 4096, MADV_DONTNEED)) return 5;
  uint64_t v4 = L_read64(p2);
  printf("stale: v1=%#lx v2=%#lx v3=%#lx v4=%#lx\n", v1, v2, v3, v4);
  return (v1 == 0xaaaa1111aaaa1111ull && v2 == 0 && v3 == 0xbbbb2222bbbb2222ull && v4 == 0) ? 0 : 6;
}

static int test_code_change(void) {
  uint64_t w = 1;
  uint64_t r1 = L_rw64(&w);
  // Make lifted code page writable -> Blink must retire the library cleanly.
  uintptr_t page = (uintptr_t)L_rw64 & ~4095ull;
  if (mprotect((void *)page, 4096, PROT_READ | PROT_WRITE | PROT_EXEC)) return 2;
  uint64_t r2 = L_rw64(&w);
  printf("code: r1=%lu r2=%lu w=%lu\n", r1, r2, w);
  return (r1 == 11 && r2 == 21 && w == 21) ? 0 : 3;
}

static volatile uint64_t spin_stop;
static void *spin_worker(void *arg) {
  (void)arg;
  L_spin(&spin_stop);
  return 0;
}

static int test_quiesce(void) {
  spin_stop = 0;
  pthread_t th;
  if (pthread_create(&th, 0, spin_worker, 0)) return 2;
  usleep(20000);
  // Tight lifted loop must notice m->attention and exit so LiftQuiesceTlb completes.
  for (int i = 0; i < 20; i++) {
    void *p = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANON, -1, 0);
    if (p == MAP_FAILED) return 3;
    if (mprotect(p, 4096, PROT_READ)) return 4;
    if (munmap(p, 4096)) return 5;
  }
  spin_stop = 1;
  pthread_join(th, 0);
  printf("quiesce: ok=1\n");
  return 0;
}

static int test_df(void) {
  uint64_t word = 99, efl_after = 0, got = 0;
  __asm__ volatile("std\n"
                   "mov %[p], %%rdi\n"
                   "call L_read64\n"
                   "pushfq\n"
                   "pop %[efl]\n"
                   "cld\n"
                   "mov %%rax, %[g]\n"
                   : [efl] "=r"(efl_after), [g] "=r"(got)
                   : [p] "r"(&word)
                   : "rax", "rdi", "rcx", "rdx", "rsi", "r8", "r9", "r10", "r11", "cc", "memory");
  int df_kept = !!(efl_after & 0x400);
  install_fault();
  got_sig = 0;
  got_efl = 0x400;
  if (!sigsetjmp(recover, 1)) {
    L_read64(0);
    return 2;
  }
  int fault_df_clear = !(got_efl & 0x400);
  printf("df: got=%lu df_kept=%d fault_df_clear=%d\n", got, df_kept, fault_df_clear);
  return (got == 99 && df_kept && fault_df_clear) ? 0 : 3;
}

static void *mprot_thr(void *arg) {
  (void)arg;
  while (!atomic_load(&stop_flag)) {
    mprotect(shared_page, 4096, PROT_READ);
    mprotect(shared_page, 4096, PROT_READ | PROT_WRITE);
  }
  return 0;
}

static int test_fork_quiesce(void) {
  atomic_store(&stop_flag, 0);
  shared_page = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANON, -1, 0);
  if (shared_page == MAP_FAILED) return 2;
  int ok = 1;
  for (int i = 0; i < 8; i++) {
    pthread_t mt;
    atomic_store(&stop_flag, 0);
    if (pthread_create(&mt, 0, mprot_thr, 0)) return 3;
    usleep(1000);
    pid_t pid = fork();
    if (pid < 0) {
      atomic_store(&stop_flag, 1);
      pthread_join(mt, 0);
      return 4;
    }
    if (pid == 0) {
      // Child must have reset lift_quiesce_count even if parent was mid-quiesce.
      uint64_t v = 10;
      uint64_t r = L_rw64(&v);
      void *p = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANON, -1, 0);
      int child_good = (r == 20 && p != MAP_FAILED && !mprotect(p, 4096, PROT_READ) && !munmap(p, 4096));
      _exit(child_good ? 0 : 9);
    }
    int st = 0;
    waitpid(pid, &st, 0);
    atomic_store(&stop_flag, 1);
    pthread_join(mt, 0);
    if (!WIFEXITED(st) || WEXITSTATUS(st) != 0) ok = 0;
  }
  printf("forkq: ok=%d\n", ok);
  return ok ? 0 : 5;
}

static int test_reexec(char **argv, char **envp) {
  uint64_t v = 5;
  if (L_rw64(&v) != 15) return 2;
  char *nargv[] = {argv[0], "basic", 0};
  execve(argv[0], nargv, envp);
  return 3;
}

int main(int argc, char **argv, char **envp) {
  if (argc < 2) return 1;
  const char *m = argv[1];
  if (!strcmp(m, "basic")) return test_basic();
  if (!strcmp(m, "cross")) return test_cross();
  if (!strcmp(m, "atomic")) return test_atomic();
  if (!strcmp(m, "fault")) return test_fault();
  if (!strcmp(m, "sigbus")) return test_sigbus();
  if (!strcmp(m, "rwx")) return test_rwx();
  if (!strcmp(m, "stress")) return test_stress();
  if (!strcmp(m, "stale")) return test_stale_after_munmap();
  if (!strcmp(m, "code")) return test_code_change();
  if (!strcmp(m, "quiesce")) return test_quiesce();
  if (!strcmp(m, "df")) return test_df();
  if (!strcmp(m, "forkq")) return test_fork_quiesce();
  if (!strcmp(m, "reexec")) return test_reexec(argv, envp);
  return 2;
}
