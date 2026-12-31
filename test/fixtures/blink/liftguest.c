// A fixed-address guest with separately callable functions for the lift tests.
#define _GNU_SOURCE
#include <stdio.h>
#include <stdint.h>
#include <string.h>
#include <signal.h>
#include <sys/time.h>
#include <time.h>
#include <pthread.h>
#include <stdatomic.h>
#include <sched.h>
#include <sys/mman.h>
#include <ucontext.h>
#include <unistd.h>
#include <sys/wait.h>

__attribute__((noinline, used)) long L_add(long a, long b) {
  return a + b;
}


extern long call_access(int *, long (*entry)(int *), int seed);
extern long L_prefix(int *);
extern long L_access(int *);
extern char L_resume[], L_return[];
__asm__(".text\n"
        ".global call_access\n"
        "call_access: cmp %edi,%edi\n"
        "mov %edx,%eax\n"
        "jmp *%rsi\n"
        ".global L_prefix\n"
        "L_prefix: mov $7,%eax\n"
        ".global L_access\n"
        "L_access: mov (%rdi),%edx\n"
        "jp 1f\n"
        "incl (%rdi)\n"
        "1:\n"
        ".global L_resume\n"
        "L_resume: lea 35(%rax),%eax\n"
        ".global L_return\n"
        "L_return: ret\n");

static int *word;
static volatile sig_atomic_t faults;
static void access_fault(int sig, siginfo_t *info, void *context) {
  greg_t *r = ((ucontext_t *)context)->uc_mcontext.gregs;
  if (++faults != 1 || info->si_addr != word ||
      r[REG_RIP] != (uintptr_t)L_access || r[REG_RDI] != (uintptr_t)word ||
      (r[REG_EFL] & 0x8d5) != 0x44 ||
      (r[REG_RAX] != 7 && r[REG_RAX] != 1007)) _exit(8);
  // Ask sigreturn to clear parity. A stale lazy parity byte skips the increment.
  r[REG_EFL] &= ~4ULL;
  if (mprotect(word, 4096, PROT_READ | PROT_WRITE)) _exit(9);
}

static int handoff(int prefix) {
  struct sigaction sa = {0};
  long value;
  word = mmap(0, 4096, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (word == MAP_FAILED) return 3;
  sa.sa_sigaction = access_fault;
  sa.sa_flags = SA_SIGINFO;
  if (sigaction(SIGSEGV, &sa, 0)) return 4;
  long (*entry)(int *) = prefix == 1 ? L_prefix : L_access;
  value = call_access(word, entry, prefix ? 0 : 7);
  printf("faults=%d word=%d result=%ld\n", faults, *word, value);
  return faults == 1 && *word == 1 ? 0 : 5;
}

// Save the first result before the next MOV overwrites EAX. Return both
// unsigned 32-bit values packed into RAX for independent comparison.
extern unsigned long L_pair(void);
__asm__(".text\n"
        ".global L_pair\n"
        "L_pair: mov $0,%eax\n"
        "lea -128(%rax),%eax\n"
        "mov %eax,%ecx\n"
        ".global L_pair_second\n"
        "L_pair_second: mov $-1,%eax\n"
        "lea 127(%rax),%eax\n"
        "shl $32,%rcx\n"
        "or %rcx,%rax\n"
        "ret\n");

// Exercise both MOV directions and an aliasing write with nonzero high bits.
// Carry must survive the entire translated sequence.
extern unsigned long register_case(const unsigned *, const unsigned *, unsigned *);
__asm__(".text\n"
        "register_case:\n"
        "movdqu (%rdi),%xmm10\n"
        "movdqu (%rsi),%xmm9\n"
        "mov $-1,%r8\n"
        "stc\n"
        ".global L_registers\n"
        "L_registers: mov $7,%eax\n"
        "mov %r8,%r10\n"
        "mov %r8d,%r8d\n"
        "mov %r8,%r9\n"
        "mov %r8,%r9\n"
        ".byte 0x49,0x8b,0xc1\n"  // mov r9 to rax
        "pmulld %xmm9,%xmm10\n"
        "pmulld %xmm10,%xmm10\n"
        "adc $0,%rax\n"
        "cmp $-1,%r10\n"
        "je 1f\n"
        "xor %eax,%eax\n"
        "1:\n"
        "movdqu %xmm10,(%rdx)\n"
        "ret\n");

extern long L_partial(long, long);
__asm__(".text\n"
        ".global L_partial\n"
        ".type L_partial,@function\n"
        "L_partial:\n"
        "mov %rdi, %rax\n"
        ".global L_partial_second\n"
        "L_partial_second:\n"
        "add %rsi, %rax\n"
        "ret\n"
        ".size L_partial, .-L_partial\n");

extern long L_spin(volatile sig_atomic_t *);
__asm__(".text\n"
        ".global L_spin\n"
        ".type L_spin,@function\n"
        "L_spin:\n"
        "mov (%rdi), %eax\n"
        "cmp $200, %eax\n"
        "jge L_spin_done\n"
        ".global L_spin_jmp\n"
        "L_spin_jmp:\n"
        "jmp L_spin\n"
        "L_spin_done:\n"
        "ret\n"
        ".global L_spin_end\n"
        "L_spin_end:\n"
        ".size L_spin, .-L_spin\n");

extern long L_poll(unsigned char *);
extern char L_poll_read;
__asm__(".text\n"
        ".global L_poll\n"
        ".type L_poll,@function\n"
        "L_poll:\n"
        ".global L_poll_read\n"
        "L_poll_read:\n"
        "movzbl (%rdi), %eax\n"
        "ret\n"
        ".global L_poll_end\n"
        "L_poll_end:\n"
        ".size L_poll, .-L_poll\n");

extern long L_change(long, long);
__asm__(".section .liftchange,\"ax\",@progbits\n"
        ".balign 4096\n"
        ".space 16\n"
        ".global L_change\n"
        ".type L_change,@function\n"
        "L_change:\n"
        "mov %rdi, %rax\n"
        "add %rsi, %rax\n"
        "ret\n"
        ".size L_change, .-L_change\n"
        ".text\n");

extern long L_entered(void);
__asm__(".text\n"
        ".global L_entered\n"
        "L_entered: mov $0,%eax\n"
        ".global L_entered_ret\n"
        "L_entered_ret: ret\n");

extern long L_wait(void *);
__asm__(".text\n"
        ".global L_wait\n"
        ".type L_wait,@function\n"
        "L_wait:\n"
        "movl $1, (%rdi)\n"
        ".global L_wait_again\n"
        "L_wait_again:\n"
        "movl 4(%rdi), %eax\n"
        "test %eax, %eax\n"
        "je L_wait_again\n"
        "mov $42, %eax\n"
        ".global L_wait_ret\n"
        "L_wait_ret:\n"
        "ret\n"
        ".global L_wait_end\n"
        "L_wait_end:\n"
        ".size L_wait, .-L_wait\n");

extern long L_bad(unsigned char *);
__asm__(".text\n"
        ".global L_bad\n"
        ".type L_bad,@function\n"
        "L_bad:\n"
        "movzbl (%rdi), %eax\n"
        "ret\n"
        ".global L_bad_end\n"
        "L_bad_end:\n"
        ".size L_bad, .-L_bad\n");

extern long L_recursive(long);
__asm__(".text\n"
        ".global L_recursive\n"
        ".type L_recursive,@function\n"
        "L_recursive:\n"
        "test %rdi, %rdi\n"
        "jz L_recursive_zero\n"
        "push %rdi\n"
        "dec %rdi\n"
        "call L_recursive\n"
        ".global L_recursive_after_call\n"
        "L_recursive_after_call:\n"
        "pop %rdi\n"
        "add $1, %rax\n"
        "ret\n"
        "L_recursive_zero:\n"
        "xor %eax, %eax\n"
        "ret\n"
        ".global L_recursive_end\n"
        "L_recursive_end:\n"
        ".size L_recursive, .-L_recursive\n");

static volatile sig_atomic_t ticks;
static volatile long max_gap_ns;
static struct timespec last_tick;
static void tick(int sig) {
  struct timespec now;
  (void)sig;
  if (clock_gettime(CLOCK_MONOTONIC, &now)) return;
  if (ticks) {
    long gap = (now.tv_sec - last_tick.tv_sec) * 1000000000L + now.tv_nsec - last_tick.tv_nsec;
    if (gap > max_gap_ns) max_gap_ns = gap;
  }
  last_tick = now;
  if (ticks < 200) ++ticks;
}

static int signals(void) {
  struct sigaction sa = {0};
  struct itimerval timer = {0};
  long value;
  sa.sa_handler = tick;
  sigemptyset(&sa.sa_mask);
  if (sigaction(SIGALRM, &sa, 0)) return 3;
  timer.it_value.tv_usec = 10000;
  timer.it_interval.tv_usec = 10000;
  if (setitimer(ITIMER_REAL, &timer, 0)) return 3;
  value = L_spin(&ticks);
  timer.it_value.tv_usec = 0;
  timer.it_interval.tv_usec = 0;
  if (setitimer(ITIMER_REAL, &timer, 0)) return 3;
  printf("signal: ticks=%d value=%ld max_ms=%ld\n", (int)ticks, value, max_gap_ns / 1000000);
  return 0;
}

static int signal_blocked(void) {
  struct sigaction sa = {0};
  struct itimerval timer = {0};
  struct timespec pause = {.tv_sec = 1};
  sa.sa_handler = tick;
  sigemptyset(&sa.sa_mask);
  if (sigaction(SIGALRM, &sa, 0)) return 3;
  timer.it_value.tv_usec = 10000;
  if (setitimer(ITIMER_REAL, &timer, 0)) return 3;
  nanosleep(&pause, 0);
  printf("signal-blocked: ticks=%d\n", (int)ticks);
  return ticks == 1 ? 0 : 7;
}

static unsigned char *poll_page;
static volatile sig_atomic_t poll_faults;
static _Atomic int poll_phase;
static void poll_fault(int sig, siginfo_t *si, void *context) {
  ucontext_t *uc = context;
  if (sig != SIGSEGV || si->si_addr != poll_page ||
      (uintptr_t)uc->uc_mcontext.gregs[REG_RIP] != (uintptr_t)&L_poll_read ||
      (uintptr_t)uc->uc_mcontext.gregs[REG_RDI] != (uintptr_t)poll_page)
    _exit(4);
  if (mprotect(poll_page, 4096, PROT_READ)) _exit(5);
  ++poll_faults;
}
static void *poll_protector(void *ignored) {
  (void)ignored;
  for (int i = 0; i < 100; ++i) {
    while (atomic_load(&poll_phase) != 2 * i) sched_yield();
    if (mprotect(poll_page, 4096, PROT_NONE)) _exit(6);
    atomic_store(&poll_phase, 2 * i + 1);
  }
  return 0;
}
static int polls(void) {
  struct sigaction sa = {0};
  pthread_t thread;
  long pre;
  poll_page = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (poll_page == MAP_FAILED) return 3;
  poll_page[0] = 42;
  if (mprotect(poll_page, 4096, PROT_READ)) return 3;
  sa.sa_sigaction = poll_fault;
  sa.sa_flags = SA_SIGINFO;
  sigemptyset(&sa.sa_mask);
  if (sigaction(SIGSEGV, &sa, 0)) return 3;
  pre = L_poll(poll_page);
  if (pthread_create(&thread, 0, poll_protector, 0)) return 3;
  for (int i = 0; i < 100; ++i) {
    while (atomic_load(&poll_phase) != 2 * i + 1) sched_yield();
    long value = L_poll(poll_page);
    if (value != 42) {
      printf("poll wrong: value=%ld faults=%d index=%d\n", value, (int)poll_faults, i);
      return 7;
    }
    atomic_store(&poll_phase, 2 * i + 2);
  }
  if (pthread_join(thread, 0)) return 3;
  printf("poll: pre=%ld faults=%d\n", pre, (int)poll_faults);
  return 0;
}

static int poll_overlap(void) {
  struct sigaction sa = {0};
  unsigned char *other;
  long first, second;
  poll_page = mmap(0, 8192, PROT_READ | PROT_WRITE,
                   MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  other = mmap(0, 4096, PROT_READ | PROT_WRITE,
               MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (poll_page == MAP_FAILED || other == MAP_FAILED) return 3;
  poll_page[0] = 42;
  sa.sa_sigaction = poll_fault;
  sa.sa_flags = SA_SIGINFO;
  sigemptyset(&sa.sa_mask);
  if (sigaction(SIGSEGV, &sa, 0)) return 3;
  if (mprotect(poll_page, 4096, PROT_NONE) ||
      mprotect(other, 4096, PROT_NONE) ||
      mprotect(other, 4096, PROT_READ)) return 3;
  first = L_poll(poll_page);
  if (mprotect(poll_page, 8192, PROT_NONE)) return 3;
  second = L_poll(poll_page);
  printf("poll-overlap: first=%ld second=%ld faults=%d\n",
         first, second, (int)poll_faults);
  return first == 42 && second == 42 && poll_faults == 2 ? 0 : 7;
}

static int change_code(const char *how) {
  int short_change = !strcmp(how, "change-short");
  uintptr_t page = (uintptr_t)L_change & ~(uintptr_t)4095;
  unsigned char *copy;
  long before = L_change(40, 2), after;
  if (!strcmp(how, "change-write") || short_change) {
    if (mprotect((void *)page, short_change ? 1 : 4096,
                 PROT_READ | PROT_WRITE | PROT_EXEC)) return 3;
  } else {
    copy = mmap(0, 4096, PROT_READ | PROT_WRITE,
                MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (copy == MAP_FAILED) return 3;
    memcpy(copy, (void *)page, 4096);
    if (!strcmp(how, "change-unmap") && munmap((void *)page, 4096)) return 3;
    if (mmap((void *)page, 4096, PROT_READ | PROT_WRITE | PROT_EXEC,
             MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0) != (void *)page) return 3;
    memcpy((void *)page, copy, 4096);
    if (munmap(copy, 4096)) return 3;
  }
  if (mprotect((void *)page, short_change ? 1 : 4096,
               PROT_READ | PROT_EXEC)) return 3;
  after = L_change(40, 2);
  printf("change: before=%ld after=%ld\n", before, after);
  return after == 42 ? 0 : 7;
}

struct wait_state { _Atomic int started, stop; long result; };
static void *wait_worker(void *arg) {
  struct wait_state *s = arg;
  s->result = L_wait(s);
  return 0;
}
static int drop_inside(int table) {
  struct wait_state s = {0};
  struct timespec before, after;
  pthread_t thread;
  int entered;
  uintptr_t page = (uintptr_t)L_wait & ~(uintptr_t)4095;
  if (pthread_create(&thread, 0, wait_worker, &s)) return 3;
  do {
    entered = atomic_load(&s.started);
    if (!entered) sched_yield();
  } while (!entered);
  if (table) {
    while (!L_entered()) sched_yield();
  }
  if (clock_gettime(CLOCK_MONOTONIC, &before)) return 3;
  if (mprotect((void *)page, 4096, PROT_READ | PROT_WRITE | PROT_EXEC)) return 3;
  atomic_store(&s.stop, 1);
  if (pthread_join(thread, 0) || clock_gettime(CLOCK_MONOTONIC, &after)) return 3;
  long ms = (after.tv_sec - before.tv_sec) * 1000 +
            (after.tv_nsec - before.tv_nsec) / 1000000;
  if (table) {
    printf("loop=%ld after=%ld\n", s.result, L_partial(40, 2));
    return 0;
  }
  printf("drop-inside: entered=%d result=%ld ms=%ld\n", entered, s.result, ms);
  return s.result == 42 && ms < 50 ? 0 : 7;
}

static void *add_worker(void *arg) {
  long sum = 0;
  for (int i = 0; i < 100000; ++i) sum += L_add(40, 2);
  return (void *)(uintptr_t)sum;
}
static int threads(void) {
  pthread_t workers[8];
  long total = 0;
  for (int i = 0; i < 8; ++i)
    if (pthread_create(&workers[i], 0, add_worker, 0)) return 3;
  for (int i = 0; i < 8; ++i) {
    void *value;
    if (pthread_join(workers[i], &value)) return 3;
    total += (long)(uintptr_t)value;
  }
  printf("threads: total=%ld\n", total);
  return 0;
}

static int forked(void) {
  pid_t child = fork();
  int status;
  if (child < 0) return 3;
  if (!child) {
    printf("fork-child: %ld\n", L_add(40, 2));
    fflush(stdout);
    _exit(0);
  }
  if (waitpid(child, &status, 0) != child || !WIFEXITED(status) || WEXITSTATUS(status))
    return 3;
  return 0;
}
static _Atomic int fork_thread_started;
static volatile long fork_thread_sum;
static void *fork_thread_worker(void *ignored) {
  (void)ignored;
  atomic_store(&fork_thread_started, 1);
  for (;;) fork_thread_sum += L_add(40, 2);
}
static int fork_threaded(void) {
  pid_t child = fork();
  int status;
  if (child < 0) return 3;
  if (!child) {
    pthread_t thread;
    if (pthread_create(&thread, 0, fork_thread_worker, 0)) _exit(3);
    while (!atomic_load(&fork_thread_started)) sched_yield();
    _exit(0);
  }
  if (waitpid(child, &status, 0) != child || !WIFEXITED(status) || WEXITSTATUS(status))
    return 3;
  puts("fork-thread: ok");
  return 0;
}

static void bad_fault(int sig, siginfo_t *si, void *context) {
  ucontext_t *uc = context;
  static const char message[] = "bad: addr=0 regs=ok\n";
  if (sig != SIGSEGV || si->si_addr != 0 ||
      (uintptr_t)uc->uc_mcontext.gregs[REG_RIP] != (uintptr_t)L_bad ||
      uc->uc_mcontext.gregs[REG_RDI] != 0) _exit(4);
  if (write(1, message, sizeof message - 1) != sizeof message - 1) _exit(5);
  _exit(0);
}
static int bad_load(void) {
  struct sigaction sa = {0};
  sa.sa_sigaction = bad_fault;
  sa.sa_flags = SA_SIGINFO;
  sigemptyset(&sa.sa_mask);
  if (sigaction(SIGSEGV, &sa, 0)) return 3;
  return L_bad(0);
}

static long recursive_result;
__attribute__((used)) volatile unsigned long recursive_lifted;
static void *recursive_worker(void *ignored) {
  (void)ignored;
  recursive_result = L_recursive(1000000);
  return 0;
}
static int deep_recursion(void) {
  pthread_attr_t attr;
  pthread_t thread;
  if (pthread_attr_init(&attr) || pthread_attr_setstacksize(&attr, 64 * 1024 * 1024))
    return 3;
  if (pthread_create(&thread, &attr, recursive_worker, 0)) return 3;
  pthread_attr_destroy(&attr);
  if (pthread_join(thread, 0)) return 3;
  printf("recursive: result=%ld lifted=%lu\n", recursive_result, recursive_lifted);
  return recursive_result == 1000000 ? 0 : 7;
}

// The guest interval from the Linux x64 PIE run. Only touch the endpoints.
static int table_map(void *base, size_t size) {
  volatile unsigned char *p = mmap(base, size, PROT_READ | PROT_WRITE,
      MAP_FIXED | MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (p != base) return 6;
  p[0] = 17;
  p[size - 1] = 23;
  long sum = L_partial(p[0], p[size - 1] + 2);
  if (munmap(base, size)) return 7;
  printf("mapped: %ld\n", sum);
  return 0;
}

int main(int argc, char **argv) {
  volatile long a = 40, b = 2;
  if (argc == 3 && !strcmp(argv[1], "exec-other")) {
    char *const args[] = {argv[2], 0};
    execv(argv[2], args);
    return 3;
  }
  if (argc != 2) return 2;
  if (!strcmp(argv[1], "table-bench")) {
    long sum = 0;
    for (int i = 0; i < 100000; ++i) sum += L_partial(a, b);
    printf("sum=%ld\n", sum);
    return 0;
  }
  if (!strcmp(argv[1], "table-map"))
    return table_map((void *)0x5e9800000000ull, 0x800000000ull);
  if (!strcmp(argv[1], "live-map")) {
    unsigned long base;
    puts("ready");
    fflush(stdout);
    if (scanf("%lx", &base) != 1 || base < 0x400000000000ul ||
        base >= 0x700000000000ul || base % 4096) return 8;
    return table_map((void *)base, 4096);
  }
  if (!strcmp(argv[1], "prefix")) return handoff(1);
  if (!strcmp(argv[1], "omit-prefix")) return handoff(2);
  if (!strcmp(argv[1], "access")) return handoff(0);
  if (!strcmp(argv[1], "exec-same")) {
    char *const args[] = {argv[0], "add", 0};
    execv(argv[0], args);
    return 3;
  }
  if (!strcmp(argv[1], "personality")) {
    char value[16] = {0};
    FILE *f = fopen("/proc/self/personality", "r");
    if (!f || !fgets(value, sizeof value, f)) return 3;
    fclose(f);
    printf("personality: %s", value);
    return 0;
  }
  if (!strcmp(argv[1], "registers-bench")) {
    unsigned x[] = {3, -4u, 0x80000001u, 65537}, y[] = {7, 5, 3, 1}, z[4];
    unsigned long sum = 0;
    for (int i = 0; i < 100000; ++i) {
      sum += register_case(x, y, z);
      sum += z[0];
    }
    printf("sum=%lu\n", sum);
    return sum != (0x100000000ul + 441) * 100000;
  }
  if (!strcmp(argv[1], "registers")) {
    unsigned x[] = {3, -4u, 0x80000001u, 65537}, y[] = {7, 5, 3, 1}, z[4];
    unsigned long result = register_case(x, y, z);
    if (result != 0x100000000ul) return 4;
    for (int i = 0; i < 4; ++i) {
      unsigned product = x[i] * y[i];
      if (z[i] != product * product) return 5;
    }
    puts("registers ok");
    return 0;
  }
  if (!strcmp(argv[1], "bindings")) {
    printf("pair=%016lx\n", L_pair());
    return 0;
  }
  if (!strcmp(argv[1], "partial")) {
    printf("partial: %ld\n", L_partial(a, b));
    return 0;
  }
  if (!strcmp(argv[1], "signal")) return signals();
  if (!strcmp(argv[1], "signal-blocked")) return signal_blocked();
  if (!strcmp(argv[1], "poll")) return polls();
  if (!strcmp(argv[1], "poll-overlap")) return poll_overlap();
  if (!strncmp(argv[1], "change-", 7)) return change_code(argv[1]);
  if (!strcmp(argv[1], "drop-inside")) return drop_inside(0);
  if (!strcmp(argv[1], "table-drop")) return drop_inside(1);
  if (!strcmp(argv[1], "threads")) return threads();
  if (!strcmp(argv[1], "fork")) return forked();
  if (!strcmp(argv[1], "fork-thread")) return fork_threaded();
  if (!strcmp(argv[1], "bad")) return bad_load();
  if (!strcmp(argv[1], "recursive")) return deep_recursion();
  if (strcmp(argv[1], "add")) return 2;
  printf("add: %ld\n", L_add(a, b));
  return 0;
}
