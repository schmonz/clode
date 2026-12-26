// signest.c: a signal handler that runs while its thread is in a blocking call (Blink runs it inside the call), and a
// second signal that comes while that handler runs, or what the handler does instead of returning. The first signal
// is SIGALRM; its handler H1 has no SA_RESTART and no sa_mask. The second is SIGUSR2, whose handler H2 marks it. Each
// case runs in a child process of its own, so a case that hangs is killed after 10 s and reported, and the rest still
// run. Every case is Linux's answer; the masks named are over WINCH, HUP, ALRM, USR1 and USR2 only.
//   sigsuspend-nested   mask {WINCH}; sigsuspend({HUP}); H1 tells a child it runs and spins until H2 has run; the
//                       child kill()s SIGUSR2 at the process (a signal the host delivers, not Blink's tkill). Linux: H2
//                       runs inside H1, H1's tail runs under {HUP,ALRM} (the call's mask, plus its own signal), the
//                       call ends -1 EINTR, and the mask after it is {WINCH}.
//   epoll_pwait-nested  the same with epoll_pwait(..., {HUP}) on an idle pipe.
//   epoll_wait-nested   the same with epoll_wait (no call mask): H1's tail runs under {WINCH,ALRM}.
//   tgkill-nested       the sigsuspend-nested case in a second thread, the two signals sent to it by tgkill from the
//                       main thread (the path a guest thread's tkill takes in Blink).
//   longjmp             mask {WINCH}; H1 siglongjmps out of epoll_wait; then a sigsuspend() that lets everything in is
//                       woken by a SIGUSR2 a child kill()s at the process, and the mask after the jump is {WINCH}.
//   thread-in-handler   H1 creates a thread from inside epoll_wait and returns; that thread sigsuspends with nothing
//                       blocked and is woken by a SIGUSR2 tgkill'd at it.
//   uc_sigmask-<call>   mask {WINCH}; the call (sigsuspend, epoll_pwait, ppoll, pselect6) with mask {HUP} is ended by
//                       SIGALRM, whose SA_SIGINFO handler reads its frame's uc_sigmask and its own mask. Linux: the
//                       frame holds the mask from before the call, {WINCH}; the handler runs under {HUP,ALRM}; the
//                       mask after the call is {WINCH}.
//   longjmp-depth       H1 siglongjmps out of epoll_wait 10 times in a row; then uc_sigmask-epoll_pwait must hold, but
//                       for the frame's uc_sigmask: the handler runs under {HUP,ALRM}, the mask after it is {WINCH}.
//   longjmp-loop        H1 siglongjmps out of epoll_wait; then a loop of 3 million steps (the test counts what Blink
//                       interpreted one instruction at a time, blink -Z's interps).
//   longjmp-altstack-loop  the same with H1 SA_ONSTACK.
//   altstack-nested     H1 and H2 both SA_ONSTACK; H2 (a child's kill()) comes while H1 runs on the alternate stack.
//                       Linux: H2 runs inside H1 and H1's locals are untouched.
//   altstack-nested-epoll_wait  the same with H1 run inside epoll_wait.
//   loop-control        the loop of longjmp-loop alone (the test's control for its interps count).
//   coroutine-above     SA_RESTART H1 inside read() switches to a coroutine on a mapping above the stack and back:
//                       the read is restarted.
//   altstack-overflow   a nested SA_ONSTACK frame that does not fit on the alternate stack: SIGSEGV kills.
// Each case prints "<case>: ok" or "<case>: FAIL ..."; the last line is "signest: all ok", or "signest: FAIL" and
// exit 1. Arguments name the cases to run (all by default). Built static; it must print the same natively on Linux.
#define _GNU_SOURCE
#include <errno.h>
#include <poll.h>
#include <pthread.h>
#include <setjmp.h>
#include <signal.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/epoll.h>
#include <sys/mman.h>
#include <sys/select.h>
#include <sys/syscall.h>
#include <sys/time.h>
#include <sys/wait.h>
#include <time.h>
#include <ucontext.h>
#include <unistd.h>

#ifndef MAP_FIXED_NOREPLACE
#define MAP_FIXED_NOREPLACE 0x100000
#endif

enum { NESTED, LONGJMP, THREAD, UCMASK, ALTSTACK };

static volatile sig_atomic_t got2, inh1, h2_in_h1, h1done;
static volatile int t_tid, t_woke;
static sigset_t tailmask, ucmask, inmask;
static int g_mode, g_fails, epfd, pipefd[2], h1pipe[2];
static const char *g_name;
static sigjmp_buf jb;

static void fail(const char *fmt, ...) {
  va_list va;
  printf("%s: FAIL ", g_name);
  va_start(va, fmt);
  vprintf(fmt, va);
  va_end(va);
  printf("\n");
  g_fails++;
}

static double now(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec + t.tv_nsec / 1e9;
}

static sigset_t set_of(const int *sigs) {
  sigset_t s;
  sigemptyset(&s);
  for (; *sigs; sigs++) sigaddset(&s, *sigs);
  return s;
}

static const int kTracked[] = {SIGWINCH, SIGHUP, SIGALRM, SIGUSR1, SIGUSR2, 0};
static const char *const kTrackedNames[] = {"WINCH", "HUP", "ALRM", "USR1", "USR2"};

// The tracked signals in `s`, as "{HUP,ALRM}".
static const char *show(const sigset_t *s, char *buf) {
  char *p = buf;
  *p++ = '{';
  for (int i = 0; kTracked[i]; i++)
    if (sigismember(s, kTracked[i])) p += sprintf(p, "%s%s", p > buf + 1 ? "," : "", kTrackedNames[i]);
  strcpy(p, "}");
  return buf;
}

// Whether `got` and `want` agree on every tracked signal; if not, a failure naming `what`.
static void want_mask(const char *what, const sigset_t *got, const int *want) {
  sigset_t w = set_of(want);
  char g[64], x[64];
  for (int i = 0; kTracked[i]; i++) {
    if (sigismember(got, kTracked[i]) != sigismember(&w, kTracked[i])) {
      fail("%s is %s, want %s", what, show(got, g), show(&w, x));
      return;
    }
  }
}

static void h2(int s) {
  (void)s;
  got2 = 1;
  if (inh1) h2_in_h1 = 1;
}

static void *woken_thread(void *a) {
  (void)a;
  sigset_t e;
  sigemptyset(&e);
  t_tid = syscall(SYS_gettid);
  while (!got2) sigsuspend(&e);
  t_woke = 1;
  return 0;
}

static void h1(int s) {
  (void)s;
  if (g_mode == LONGJMP) siglongjmp(jb, 1);
  if (g_mode == THREAD) {
    pthread_t t;
    pthread_create(&t, 0, woken_thread, 0);
    pthread_detach(t);
    h1done = 1;
    return;
  }
  inh1 = 1;
  if (write(h1pipe[1], "x", 1) != 1) {}
  double t0 = now();
  while (!got2 && now() - t0 < 3.0) {}
  sigprocmask(SIG_BLOCK, 0, &tailmask);
  inh1 = 0;
  h1done = 1;
}

// The altstack cases' H1: on the alternate stack, it fills locals, tells a child it runs, and spins until H2 (also
// SA_ONSTACK) has run; then its locals must be as it left them.
static volatile sig_atomic_t h1clobbered;
static void h1alt(int s) {
  (void)s;
  volatile char local[256];
  memset((char *)local, 0x5a, sizeof(local));
  inh1 = 1;
  if (write(h1pipe[1], "x", 1) != 1) {}
  double t0 = now();
  while (!got2 && now() - t0 < 3.0) {}
  for (int i = 0; i < 256; i++)
    if (local[i] != 0x5a) h1clobbered = 1;
  inh1 = 0;
  h1done = 1;
}

static void h1info(int s, siginfo_t *si, void *uc) {
  (void)s;
  (void)si;
  ucmask = ((ucontext_t *)uc)->uc_sigmask;
  sigprocmask(SIG_BLOCK, 0, &inmask);
  h1done = 1;
}

// A child that kill()s SIGUSR2 at this process: once H1 says it runs (`on_h1`), or after `ms`. It closes stdout, so
// a test reading this program's output to its end does not wait for it, and dies of SIGALRM if H1 never runs.
static pid_t kid(int on_h1, int ms) {
  pid_t pp = getpid(), k;
  char c;
  fflush(stdout);
  if (!(k = fork())) {
    close(1);
    signal(SIGALRM, SIG_DFL);
    alarm(10);
    if (on_h1) {
      if (read(h1pipe[0], &c, 1) != 1) _exit(1);
    } else {
      usleep(ms * 1000);
    }
    kill(pp, SIGUSR2);
    _exit(0);
  }
  return k;
}

static void arm(int ms) {
  struct itimerval it = {{0, 0}, {0, ms * 1000}};
  setitimer(ITIMER_REAL, &it, 0);
}

static void handle(int sig, void (*f)(int)) {
  struct sigaction sa;
  memset(&sa, 0, sizeof(sa));
  sa.sa_handler = f;
  sigaction(sig, &sa, 0);
}

static const int kPre[] = {SIGWINCH, 0};
static const int kTemp[] = {SIGHUP, 0};

// sigsuspend-nested, epoll_pwait-nested, epoll_wait-nested
static void nested(const char *call) {
  sigset_t pre = set_of(kPre), temp = set_of(kTemp), cur;
  struct epoll_event ev;
  int rc = 0, er, notemp = !strcmp(call, "epoll_wait");
  g_mode = NESTED;
  sigprocmask(SIG_SETMASK, &pre, 0);
  pid_t k = kid(1, 0);
  arm(100);
  if (!strcmp(call, "sigsuspend")) rc = sigsuspend(&temp);
  if (!strcmp(call, "epoll_pwait")) rc = epoll_pwait(epfd, &ev, 1, 5000, &temp);
  if (notemp) rc = epoll_wait(epfd, &ev, 1, 5000);
  er = errno;
  waitpid(k, 0, 0);
  sigprocmask(SIG_BLOCK, 0, &cur);
  if (rc != -1 || er != EINTR) fail("%s returned %d (errno %d), want -1 EINTR", call, rc, er);
  if (!h1done) fail("H1 did not finish");
  if (!h2_in_h1) fail("the SIGUSR2 handler did not run while H1 ran");
  if (notemp) want_mask("H1's mask at its end", &tailmask, (const int[]){SIGWINCH, SIGALRM, 0});
  else want_mask("H1's mask at its end", &tailmask, (const int[]){SIGHUP, SIGALRM, 0});
  want_mask("the mask after the call", &cur, kPre);
}

static volatile int a_rc, a_er;
static sigset_t a_cur;
static void *nested_thread(void *x) {
  (void)x;
  sigset_t pre = set_of(kPre), temp = set_of(kTemp);
  pthread_sigmask(SIG_SETMASK, &pre, 0);
  t_tid = syscall(SYS_gettid);
  a_rc = sigsuspend(&temp);
  a_er = errno;
  pthread_sigmask(SIG_BLOCK, 0, &a_cur);
  return 0;
}

static void tgkill_nested(void) {
  pthread_t a;
  g_mode = NESTED;
  pthread_create(&a, 0, nested_thread, 0);
  while (!t_tid) usleep(1000);
  usleep(100000);  // the thread is in its sigsuspend
  syscall(SYS_tgkill, getpid(), t_tid, SIGALRM);
  for (int i = 0; i < 3000 && !inh1; i++) usleep(1000);
  syscall(SYS_tgkill, getpid(), t_tid, SIGUSR2);
  pthread_join(a, 0);
  if (a_rc != -1 || a_er != EINTR) fail("sigsuspend returned %d (errno %d), want -1 EINTR", a_rc, a_er);
  if (!h1done) fail("H1 did not finish");
  if (!h2_in_h1) fail("the SIGUSR2 handler did not run while H1 ran");
  want_mask("H1's mask at its end", &tailmask, (const int[]){SIGHUP, SIGALRM, 0});
  want_mask("the thread's mask after the call", &a_cur, kPre);
}

static void longjmp_out(void) {
  sigset_t pre = set_of(kPre), e, cur;
  struct epoll_event ev;
  g_mode = LONGJMP;
  sigprocmask(SIG_SETMASK, &pre, 0);
  if (!sigsetjmp(jb, 1)) {
    arm(100);
    int rc = epoll_wait(epfd, &ev, 1, 5000);
    fail("epoll_wait returned %d (errno %d), want H1 to jump out of it", rc, errno);
    return;
  }
  sigprocmask(SIG_BLOCK, 0, &cur);
  want_mask("the mask after the jump", &cur, kPre);
  sigemptyset(&e);
  pid_t k = kid(0, 100);
  while (!got2) sigsuspend(&e);
  waitpid(k, 0, 0);
}

static void thread_in_handler(void) {
  sigset_t pre = set_of(kPre);
  struct epoll_event ev;
  g_mode = THREAD;
  sigprocmask(SIG_SETMASK, &pre, 0);
  arm(100);
  int rc = epoll_wait(epfd, &ev, 1, 5000), er = errno;
  if (rc != -1 || er != EINTR) fail("epoll_wait returned %d (errno %d), want -1 EINTR", rc, er);
  for (int i = 0; i < 3000 && !t_tid; i++) usleep(1000);
  if (!t_tid) { fail("the thread H1 created did not start in 3 s"); return; }
  usleep(100000);  // the thread is in its sigsuspend
  syscall(SYS_tgkill, getpid(), t_tid, SIGUSR2);
  for (int i = 0; i < 3000 && !t_woke; i++) usleep(1000);
  if (!t_woke) fail("the thread H1 created was not woken by SIGUSR2 in 3 s");
}

static int g_skip_uc;  // longjmp-depth: uc_sigmask is patch 0034's; this case is about the handler's own mask
static void uc_sigmask(const char *call) {
  sigset_t pre = set_of(kPre), temp = set_of(kTemp), cur;
  struct epoll_event ev;
  struct timespec ts = {5, 0};
  struct pollfd pfd = {pipefd[0], POLLIN, 0};
  struct sigaction sa;
  fd_set rd;
  int rc = 0, er;
  memset(&sa, 0, sizeof(sa));
  sa.sa_sigaction = h1info;
  sa.sa_flags = SA_SIGINFO;
  sigaction(SIGALRM, &sa, 0);
  g_mode = UCMASK;
  sigprocmask(SIG_SETMASK, &pre, 0);
  arm(100);
  if (!strcmp(call, "sigsuspend")) rc = sigsuspend(&temp);
  if (!strcmp(call, "epoll_pwait")) rc = epoll_pwait(epfd, &ev, 1, 5000, &temp);
  if (!strcmp(call, "ppoll")) rc = ppoll(&pfd, 1, &ts, &temp);
  if (!strcmp(call, "pselect6")) {
    FD_ZERO(&rd);
    FD_SET(pipefd[0], &rd);
    rc = pselect(pipefd[0] + 1, &rd, 0, 0, &ts, &temp);
  }
  er = errno;
  sigprocmask(SIG_BLOCK, 0, &cur);
  if (rc != -1 || er != EINTR) fail("%s returned %d (errno %d), want -1 EINTR", call, rc, er);
  if (!h1done) { fail("the SIGALRM handler did not run"); return; }
  if (!g_skip_uc) want_mask("the handler's uc_sigmask", &ucmask, kPre);
  want_mask("the handler's mask", &inmask, (const int[]){SIGHUP, SIGALRM, 0});
  want_mask("the mask after the call", &cur, kPre);
}

// longjmp-depth: H1 siglongjmps out of epoll_wait 10 times in a row (more than Blink's kMaxSigDepth, 8); then the
// uc_sigmask-epoll_pwait case must still hold (but for uc_sigmask): the handler runs under the call's mask plus its
// signal, as it does only if Blink still runs it inside the call.
static void longjmp_depth(void) {
  sigset_t pre = set_of(kPre);
  struct epoll_event ev;
  static volatile int rounds;
  g_mode = LONGJMP;
  sigprocmask(SIG_SETMASK, &pre, 0);
  sigsetjmp(jb, 1);
  if (rounds < 10) {
    rounds++;
    arm(20);
    int rc = epoll_wait(epfd, &ev, 1, 5000);
    fail("round %d: epoll_wait returned %d (errno %d), want H1 to jump out of it", rounds, rc, errno);
    return;
  }
  g_skip_uc = 1;
  uc_sigmask("epoll_pwait");
}

static volatile unsigned long g_sink;
static void hot_loop(void) {
  unsigned long x = 1;
  for (long i = 0; i < 3000000; i++) x = x * 6364136223846793005UL + i;
  g_sink = x;
}

// longjmp-loop: H1 siglongjmps out of epoll_wait, then the thread runs a loop of 3 million steps; it prints
// "longjmp-loop: ok". The test counts what Blink interpreted one instruction at a time (blink -Z, interps): a thread
// left inside the call's handler runs every step so, one with its JIT back runs the loop as JIT code.
// longjmp-altstack-loop: the same with H1 SA_ONSTACK, so the jump leaves the alternate stack for the thread's own.
static char g_altstack[65536];
static void longjmp_loop(int onstack) {
  sigset_t pre = set_of(kPre);
  struct epoll_event ev;
  g_mode = LONGJMP;
  if (onstack) {
    stack_t ss = {.ss_sp = g_altstack, .ss_size = sizeof(g_altstack)};
    struct sigaction sa;
    sigaltstack(&ss, 0);
    memset(&sa, 0, sizeof(sa));
    sa.sa_handler = h1;
    sa.sa_flags = SA_ONSTACK;
    sigaction(SIGALRM, &sa, 0);
  }
  sigprocmask(SIG_SETMASK, &pre, 0);
  if (!sigsetjmp(jb, 1)) {
    arm(50);
    int rc = epoll_wait(epfd, &ev, 1, 5000);
    fail("epoll_wait returned %d (errno %d), want H1 to jump out of it", rc, errno);
    return;
  }
  hot_loop();
}

// loop-control: the same loop, with no handler and no jump: what a host's JIT makes of the loop by itself.
static void loop_control(void) { hot_loop(); }

// coroutine-above: SIGALRM's H1 (SA_RESTART) runs inside read() of an idle pipe and swapcontext()s to a coroutine whose
// stack is a mapping of its own above the thread's stack; the coroutine spins 300 ms and swaps back, and H1 returns. A
// child writes a byte at 600 ms. Linux restarts the read, which returns that byte. The mapping is put 1 MiB above the
// next 16 MiB boundary over the stack where it can be (a gap between, within 64 MiB); else farther up, with a note on
// stderr. Where no mapping above the stack can be had, it prints "coroutine-above: ok (no mapping above the stack)".
static ucontext_t g_uh, g_uc;
static void coroutine(void) {
  double t0 = now();
  while (now() - t0 < 0.3) {}
  swapcontext(&g_uc, &g_uh);
}
static void h1coroutine(int s) {
  (void)s;
  swapcontext(&g_uh, &g_uc);
  h1done = 1;
}
static void coroutine_above(void) {
  struct sigaction sa;
  char c, *st = MAP_FAILED;
  // The near hint: 1 MiB above the first 16 MiB boundary over the stack, with a gap below it, inside the 64 MiB a
  // jump out may span, so it is the gap, not the distance, that tells the two stacks apart. The far hints are
  // fallbacks; with them only the distance is tested, and the case says so on stderr.
  uintptr_t near = (((uintptr_t)&c + (16 << 20) - 1) & -(uintptr_t)(16 << 20)) + (1 << 20);
  uintptr_t hints[] = {near, ((uintptr_t)&c + (64 << 20)) & -(uintptr_t)4096, 0x7ffefff00000};
  int i;
  for (i = 0; i < 3 && st == MAP_FAILED; i++) {
    st = mmap((void *)hints[i], 1 << 20, PROT_READ | PROT_WRITE,
              MAP_PRIVATE | MAP_ANONYMOUS | (i ? 0 : MAP_FIXED_NOREPLACE), -1, 0);
    if (st != MAP_FAILED && (st < &c || (!i && st != (char *)near))) {
      munmap(st, 1 << 20);
      st = MAP_FAILED;
    }
  }
  if (st == MAP_FAILED) {
    printf("%s: ok (no mapping above the stack)\n", g_name);
    g_fails = -1;
    return;
  }
  if (i > 1)
    fprintf(stderr, "%s: note: no mapping near the stack; the coroutine's is %.1f MiB above it\n", g_name,
            (double)(st - &c) / (1 << 20));
  getcontext(&g_uc);
  g_uc.uc_stack.ss_sp = st;
  g_uc.uc_stack.ss_size = 1 << 20;
  g_uc.uc_link = 0;
  makecontext(&g_uc, coroutine, 0);
  memset(&sa, 0, sizeof(sa));
  sa.sa_handler = h1coroutine;
  sa.sa_flags = SA_RESTART;
  sigaction(SIGALRM, &sa, 0);
  fflush(stdout);
  pid_t k = fork();
  if (!k) {
    close(1);
    usleep(600000);
    if (write(pipefd[1], "z", 1) != 1) {}
    _exit(0);
  }
  arm(50);
  ssize_t rc = read(pipefd[0], &c, 1);
  int er = errno;
  waitpid(k, 0, 0);
  if (rc != 1) fail("read returned %zd (errno %d), want 1: the SA_RESTART read was not restarted", rc, er);
  if (!h1done) fail("H1 did not finish");
}

// altstack-overflow: a 16 KiB alternate stack with a mapped page below it; SIGALRM's H1 (SA_ONSTACK) uses all but
// 768 bytes of it, then SIGUSR2's H2 (SA_ONSTACK) comes from a child: its frame does not fit. Linux kills the process
// with SIGSEGV (get_sigframe, force_sigsegv). Run in a child of the case, whose death by SIGSEGV is the answer.
static char *g_altbase;
static void h1overflow(int s) {
  (void)s;
  char here;
  volatile char *p = __builtin_alloca(&here - g_altbase - 768);
  p[0] = 1;
  inh1 = 1;
  if (write(h1pipe[1], "x", 1) != 1) {}
  double t0 = now();
  while (!got2 && now() - t0 < 3.0) {}
  inh1 = 0;
}
static void altstack_overflow(void) {
  int status;
  fflush(stdout);
  pid_t g = fork();
  if (!g) {
    char *region = mmap(0, 5 * 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    stack_t ss;
    struct sigaction sa;
    g_altbase = region + 4096;
    ss.ss_sp = g_altbase;
    ss.ss_size = 16384;
    ss.ss_flags = 0;
    sigaltstack(&ss, 0);
    memset(&sa, 0, sizeof(sa));
    sa.sa_handler = h1overflow;
    sa.sa_flags = SA_ONSTACK;
    sigaction(SIGALRM, &sa, 0);
    sa.sa_handler = h2;
    sigaction(SIGUSR2, &sa, 0);
    pid_t k = kid(1, 0);
    arm(50);
    double t0 = now();
    while (!got2 && now() - t0 < 5) {}
    waitpid(k, 0, 0);
    _exit(got2 ? 3 : 4);
  }
  waitpid(g, &status, 0);
  if (WIFSIGNALED(status) && WTERMSIG(status) == SIGSEGV) return;
  if (WIFEXITED(status) && WEXITSTATUS(status) == 3)
    fail("H2 ran: its frame was put below the alternate stack, want death by SIGSEGV");
  else
    fail("exit status %#x, want death by SIGSEGV", status);
}

// altstack-nested, altstack-nested-epoll_wait: SIGALRM's H1 and SIGUSR2's H2 are both SA_ONSTACK; H2 comes (a
// child's kill()) while H1 runs on the alternate stack, in plain code or with H1 run inside epoll_wait. Linux puts H2's
// frame below H1's sp on that stack: H2 runs inside H1, and H1's locals are untouched.
static void altstack_nested(int incall) {
  stack_t ss = {.ss_sp = g_altstack, .ss_size = sizeof(g_altstack)};
  struct sigaction sa;
  struct epoll_event ev;
  sigaltstack(&ss, 0);
  memset(&sa, 0, sizeof(sa));
  sa.sa_handler = h1alt;
  sa.sa_flags = SA_ONSTACK;
  sigaction(SIGALRM, &sa, 0);
  sa.sa_handler = h2;
  sigaction(SIGUSR2, &sa, 0);
  g_mode = ALTSTACK;
  pid_t k = kid(1, 0);
  arm(100);
  if (incall) {
    int rc = epoll_wait(epfd, &ev, 1, 5000), er = errno;
    if (rc != -1 || er != EINTR) fail("epoll_wait returned %d (errno %d), want -1 EINTR", rc, er);
  } else {
    double t0 = now();
    while (!h1done && now() - t0 < 5) {}
  }
  waitpid(k, 0, 0);
  if (!h1done) fail("H1 did not finish");
  if (!h2_in_h1) fail("the SIGUSR2 handler did not run while H1 ran");
  if (h1clobbered) fail("H1's locals were overwritten while it ran");
}

static const char *const kCases[] = {"sigsuspend-nested", "epoll_pwait-nested", "epoll_wait-nested", "tgkill-nested",
                                     "longjmp", "thread-in-handler", "uc_sigmask-sigsuspend",
                                     "uc_sigmask-epoll_pwait", "uc_sigmask-ppoll", "uc_sigmask-pselect6",
                                     "longjmp-depth", "longjmp-loop", "longjmp-altstack-loop", "altstack-nested",
                                     "altstack-nested-epoll_wait", "loop-control", "coroutine-above",
                                     "altstack-overflow"};
#define NCASES (int)(sizeof(kCases) / sizeof(kCases[0]))

static void run_case(const char *name) {
  g_name = name;
  handle(SIGALRM, h1);
  handle(SIGUSR2, h2);
  if (pipe(pipefd) || pipe(h1pipe) || (epfd = epoll_create1(0)) == -1) { fail("setup: %s", strerror(errno)); return; }
  struct epoll_event ev = {EPOLLIN, {0}};
  epoll_ctl(epfd, EPOLL_CTL_ADD, pipefd[0], &ev);
  if (!strcmp(name, "tgkill-nested")) tgkill_nested();
  else if (!strcmp(name, "longjmp")) longjmp_out();
  else if (!strcmp(name, "thread-in-handler")) thread_in_handler();
  else if (!strcmp(name, "longjmp-depth")) longjmp_depth();
  else if (!strcmp(name, "longjmp-loop")) longjmp_loop(0);
  else if (!strcmp(name, "longjmp-altstack-loop")) longjmp_loop(1);
  else if (!strcmp(name, "altstack-nested")) altstack_nested(0);
  else if (!strcmp(name, "altstack-nested-epoll_wait")) altstack_nested(1);
  else if (!strcmp(name, "loop-control")) loop_control();
  else if (!strcmp(name, "coroutine-above")) coroutine_above();
  else if (!strcmp(name, "altstack-overflow")) altstack_overflow();
  else if (!strncmp(name, "uc_sigmask-", 11)) uc_sigmask(name + 11);
  else {
    char call[32];
    snprintf(call, sizeof(call), "%.*s", (int)(strchr(name, '-') - name), name);
    nested(call);
  }
  if (!g_fails) printf("%s: ok\n", name);
  if (g_fails < 0) g_fails = 0;
}

int main(int argc, char **argv) {
  int n = argc > 1 ? argc - 1 : NCASES, bad = 0;
  for (int i = 0; i < n; i++) {
    const char *name = argc > 1 ? argv[i + 1] : kCases[i];
    int known = 0, status = 0;
    for (int j = 0; j < NCASES; j++) known |= !strcmp(name, kCases[j]);
    if (!known) { printf("%s: FAIL no such case\n", name); bad = 1; continue; }
    fflush(stdout);
    pid_t pid = fork();
    if (!pid) {
      run_case(name);
      fflush(stdout);
      _exit(g_fails ? 1 : 0);
    }
    double t0 = now();
    pid_t w;
    while (!(w = waitpid(pid, &status, WNOHANG)) && now() - t0 < 10) usleep(10000);
    if (!w) {
      kill(pid, SIGKILL);
      waitpid(pid, 0, 0);
      printf("%s: FAIL hung: killed after 10 s\n", name);
      bad = 1;
    } else if (WIFSIGNALED(status)) {
      printf("%s: FAIL died of signal %d\n", name, WTERMSIG(status));
      bad = 1;
    } else if (WEXITSTATUS(status)) {
      bad = 1;
    }
  }
  printf("%s\n", bad ? "signest: FAIL" : "signest: all ok");
  return bad;
}
