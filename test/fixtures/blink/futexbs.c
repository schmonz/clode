// futexbs.c: futex(FUTEX_WAIT_BITSET), as abseil's FutexWaiter and Bun use it: an absolute deadline on
// CLOCK_MONOTONIC, or on CLOCK_REALTIME with FUTEX_CLOCK_REALTIME; the waiter's bitset, which a FUTEX_WAKE_BITSET must
// share to wake it; and EINTR when a SA_RESTART handler interrupts a timed wait (an untimed one goes on). Each case
// is a function that prints "<case>: ok", or "<case>: FAIL ..." and exits 1 at the first case that fails. The last
// line is "futexbs: all ok". Built static; it must print the same natively on Linux (the cases state Linux's answers).
#define _GNU_SOURCE
#include <errno.h>
#include <linux/futex.h>
#include <pthread.h>
#include <signal.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/syscall.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>

static const char *g_case;

static void fail(const char *fmt, ...) {
  va_list va;
  printf("%s: FAIL ", g_case);
  va_start(va, fmt);
  vprintf(fmt, va);
  va_end(va);
  printf("\n");
  exit(1);
}

static void ok(void) { printf("%s: ok\n", g_case); fflush(stdout); }

static long futex(uint32_t *addr, int op, uint32_t val, const struct timespec *ts, uint32_t val3) {
  return syscall(SYS_futex, addr, op, val, ts, NULL, val3);
}

static long ms_since(const struct timespec *t0) {
  struct timespec t1;
  clock_gettime(CLOCK_MONOTONIC, &t1);
  return (t1.tv_sec - t0->tv_sec) * 1000 + (t1.tv_nsec - t0->tv_nsec) / 1000000;
}

static struct timespec after_ms(clockid_t clk, long ms) {
  struct timespec ts;
  clock_gettime(clk, &ts);
  ts.tv_sec += ms / 1000;
  ts.tv_nsec += (ms % 1000) * 1000000;
  if (ts.tv_nsec >= 1000000000) ts.tv_sec++, ts.tv_nsec -= 1000000000;
  return ts;
}

// The word no longer holds the expected value: EAGAIN at once.
static void mismatch(void) {
  uint32_t w = 1;
  struct timespec ts = after_ms(CLOCK_MONOTONIC, 5000);
  long rc = futex(&w, FUTEX_WAIT_BITSET | FUTEX_PRIVATE_FLAG, 0, &ts, FUTEX_BITSET_MATCH_ANY);
  if (rc != -1 || errno != EAGAIN) fail("rc=%ld errno=%d %s, want -1 EAGAIN", rc, errno, strerror(errno));
  ok();
}

// The deadline is absolute: 200 ms from now on the named clock, so ETIMEDOUT after about 200 ms.
static void deadline(clockid_t clk, int flag) {
  uint32_t w = 0;
  struct timespec t0, ts = after_ms(clk, 200);
  clock_gettime(CLOCK_MONOTONIC, &t0);
  long rc = futex(&w, FUTEX_WAIT_BITSET | FUTEX_PRIVATE_FLAG | flag, 0, &ts, FUTEX_BITSET_MATCH_ANY);
  long ms = ms_since(&t0);
  if (rc != -1 || errno != ETIMEDOUT) fail("rc=%ld errno=%d %s, want -1 ETIMEDOUT", rc, errno, strerror(errno));
  if (ms < 150 || ms > 3000) fail("returned after %ld ms, want about 200", ms);
  ok();
}

static void monotonic(void) { deadline(CLOCK_MONOTONIC, 0); }
static void realtime(void) { deadline(CLOCK_REALTIME, FUTEX_CLOCK_REALTIME); }

// A deadline already past: ETIMEDOUT at once (a relative reading of it would wait for years).
static void past(void) {
  uint32_t w = 0;
  struct timespec t0, ts = after_ms(CLOCK_MONOTONIC, 0);
  ts.tv_sec -= 1;
  clock_gettime(CLOCK_MONOTONIC, &t0);
  long rc = futex(&w, FUTEX_WAIT_BITSET | FUTEX_PRIVATE_FLAG, 0, &ts, FUTEX_BITSET_MATCH_ANY);
  long ms = ms_since(&t0);
  if (rc != -1 || errno != ETIMEDOUT) fail("rc=%ld errno=%d %s, want -1 ETIMEDOUT", rc, errno, strerror(errno));
  if (ms > 1000) fail("returned after %ld ms, want at once", ms);
  ok();
}

// A bitset of 0 matches nothing, and Linux refuses it: EINVAL, for WAIT_BITSET and WAKE_BITSET.
static void zero_bitset(void) {
  uint32_t w = 0;
  long rc = futex(&w, FUTEX_WAIT_BITSET | FUTEX_PRIVATE_FLAG, 0, NULL, 0);
  if (rc != -1 || errno != EINVAL) fail("WAIT_BITSET rc=%ld errno=%d %s, want -1 EINVAL", rc, errno, strerror(errno));
  rc = futex(&w, FUTEX_WAKE_BITSET | FUTEX_PRIVATE_FLAG, 1, NULL, 0);
  if (rc != -1 || errno != EINVAL) fail("WAKE_BITSET rc=%ld errno=%d %s, want -1 EINVAL", rc, errno, strerror(errno));
  ok();
}

static uint32_t g_word;
static volatile int g_rc = 99, g_err, g_started;
static uint32_t g_mask = FUTEX_BITSET_MATCH_ANY;
static int g_timed;

// The waiter: one FUTEX_WAIT_BITSET on g_word (0) with g_mask, a 10 s deadline if g_timed, else none.
static void *waiter(void *arg) {
  (void)arg;
  struct timespec ts = after_ms(CLOCK_MONOTONIC, 10000);
  __atomic_store_n(&g_started, 1, __ATOMIC_SEQ_CST);
  long rc = futex(&g_word, FUTEX_WAIT_BITSET | FUTEX_PRIVATE_FLAG, 0, g_timed ? &ts : NULL, g_mask);
  g_err = errno;
  g_rc = (int)rc;
  return 0;
}

static void start_waiter(pthread_t *th, uint32_t mask, int timed) {
  g_word = 0;
  g_rc = 99;
  g_started = 0;
  g_mask = mask;
  g_timed = timed;
  if (pthread_create(th, 0, waiter, 0)) fail("pthread_create");
  while (!__atomic_load_n(&g_started, __ATOMIC_SEQ_CST)) usleep(1000);
  usleep(100000);
}

// The word stays 0, so only a wake can return the waiter: a wake that finds no one yet (the thread is slow to reach
// its wait) returns 0 and is tried again, every 100 ms for up to 5 s. The wake that finds it must say 1.
static long wake_until_woken(int wakeop, uint32_t mask) {
  long n = 0;
  for (int i = 0; i < 50 && !n; i++) {
    n = futex(&g_word, wakeop | FUTEX_PRIVATE_FLAG, 1, NULL, mask);
    if (!n) usleep(100000);
  }
  return n;
}

static void join_woken(pthread_t th, long n, const struct timespec *t0) {
  pthread_join(th, 0);
  long ms = ms_since(t0);
  if (n != 1) fail("the wake woke %ld, want 1 (the waiter returned %d errno %d)", n, g_rc, g_err);
  if (g_rc != 0) fail("the waiter returned %d errno %d %s, want 0", g_rc, g_err, strerror(g_err));
  if (ms > 8000) fail("the waiter came back after %ld ms, want soon after the wake", ms);
}

// A waiter with a 10 s deadline is woken by FUTEX_WAKE (abseil's Poke), or by FUTEX_WAKE_BITSET: it returns 0 well
// before its deadline. The word is not changed, so the waiter cannot return for any reason but the wake.
static void wake(int wakeop, uint32_t mask) {
  pthread_t th;
  struct timespec t0;
  clock_gettime(CLOCK_MONOTONIC, &t0);
  start_waiter(&th, mask, 1);
  join_woken(th, wake_until_woken(wakeop, mask), &t0);
  ok();
}

static void wake_plain(void) { wake(FUTEX_WAKE, FUTEX_BITSET_MATCH_ANY); }
static void wake_bitset(void) { wake(FUTEX_WAKE_BITSET, FUTEX_BITSET_MATCH_ANY); }
// A waiter on bit 0x1 is woken by a WAKE_BITSET on bit 0x1.
static void wake_narrow(void) { wake(FUTEX_WAKE_BITSET, 0x1); }

// A waiter on bit 0x2 is not woken by a WAKE_BITSET on bit 0x1: each of 3 such wakes, 100 ms apart, wakes 0 and the
// waiter goes on waiting. A WAKE_BITSET on 0x2 then wakes it.
static void wake_other_bit(void) {
  pthread_t th;
  struct timespec t0;
  clock_gettime(CLOCK_MONOTONIC, &t0);
  start_waiter(&th, 0x2, 1);
  for (int i = 0; i < 3; i++) {
    long n = futex(&g_word, FUTEX_WAKE_BITSET | FUTEX_PRIVATE_FLAG, 1, NULL, 0x1);
    if (n != 0) fail("WAKE_BITSET 0x1 woke %ld, want 0 (the waiter is on 0x2)", n);
    usleep(100000);
    if (g_rc != 99) fail("the waiter on 0x2 returned %d errno %d %s after a wake on 0x1, want it still waiting", g_rc,
                         g_err, strerror(g_err));
  }
  join_woken(th, wake_until_woken(FUTEX_WAKE_BITSET, 0x2), &t0);
  ok();
}

static volatile int g_alarms;
static void on_alarm(int sig) { (void)sig; g_alarms++; }

static void sa_restart_alarm(void) {
  struct sigaction sa;
  memset(&sa, 0, sizeof(sa));
  sa.sa_handler = on_alarm;
  sa.sa_flags = SA_RESTART;
  sigemptyset(&sa.sa_mask);
  if (sigaction(SIGALRM, &sa, 0)) fail("sigaction");
  g_alarms = 0;
}

static void alarm_in_ms(long ms) {
  struct itimerval it = {{0, 0}, {ms / 1000, (ms % 1000) * 1000}};
  if (setitimer(ITIMER_REAL, &it, 0)) fail("setitimer");
}

// A timed wait interrupted by a signal whose handler has SA_RESTART is not restarted: Linux returns EINTR once the
// handler has run (the kernel's restart block is not taken when a handler runs). `op` and `ts` name the wait: an
// absolute deadline (FUTEX_WAIT_BITSET) or a relative timeout (FUTEX_WAIT), 5 s either way; the alarm comes at 200 ms.
static void eintr(int op, const struct timespec *ts) {
  uint32_t w = 0;
  struct timespec t0;
  sa_restart_alarm();
  clock_gettime(CLOCK_MONOTONIC, &t0);
  alarm_in_ms(200);
  long rc = futex(&w, op | FUTEX_PRIVATE_FLAG, 0, ts, FUTEX_BITSET_MATCH_ANY);
  int err = errno;
  long ms = ms_since(&t0);
  signal(SIGALRM, SIG_DFL);
  if (g_alarms != 1) fail("the handler ran %d times, want 1", g_alarms);
  if (rc != -1 || err != EINTR) fail("rc=%ld errno=%d %s after %ld ms, want -1 EINTR", rc, err, strerror(err), ms);
  if (ms > 3000) fail("returned after %ld ms, want soon after the alarm at 200", ms);
  ok();
}

static void eintr_absolute(void) {
  struct timespec ts = after_ms(CLOCK_MONOTONIC, 5000);
  eintr(FUTEX_WAIT_BITSET, &ts);
}

static void eintr_relative(void) {
  struct timespec ts = {5, 0};
  eintr(FUTEX_WAIT, &ts);
}

// An untimed wait is restarted after a handler with SA_RESTART: the waiter takes the signal, runs the handler and
// goes on waiting, and a wake still returns it with 0.
static void restart_untimed(void) {
  pthread_t th;
  struct timespec t0;
  sa_restart_alarm();
  clock_gettime(CLOCK_MONOTONIC, &t0);
  start_waiter(&th, FUTEX_BITSET_MATCH_ANY, 0);
  pthread_kill(th, SIGALRM);
  for (int i = 0; i < 300 && !g_alarms; i++) usleep(10000);
  usleep(200000);
  if (g_alarms != 1) fail("the handler ran %d times, want 1", g_alarms);
  if (g_rc != 99) fail("the untimed waiter returned %d errno %d %s after the handler, want it still waiting", g_rc,
                       g_err, strerror(g_err));
  join_woken(th, wake_until_woken(FUTEX_WAKE, FUTEX_BITSET_MATCH_ANY), &t0);
  signal(SIGALRM, SIG_DFL);
  ok();
}

static volatile int g_usr1;
static void on_usr1_slow(int sig) { (void)sig; g_usr1++; usleep(400000); }

static volatile int g_rc2 = 99, g_err2;
static void *waiter2(void *arg) {
  (void)arg;
  struct timespec ts = after_ms(CLOCK_MONOTONIC, 3000);
  long rc = futex(&g_word, FUTEX_WAIT_BITSET | FUTEX_PRIVATE_FLAG, 0, &ts, FUTEX_BITSET_MATCH_ANY);
  g_err2 = errno;
  g_rc2 = (int)rc;
  return 0;
}

// A timed waiter takes a SA_RESTART signal whose handler runs 400 ms, and a FUTEX_WAKE of 1 is sent at once. Linux
// either woke it (the wake says 1, the waiter returns 0 after the handler) or the signal came first (0, EINTR):
// either way no wake is lost. A second waiter, which comes 100 ms later while the first is still in its handler, is
// then woken by the next FUTEX_WAKE of 1. (A wake counted for a waiter that left with EINTR must not be kept back
// from the next waiter: the second wake must wake it.)
static void wake_in_handler(void) {
  pthread_t th, th2;
  struct sigaction sa;
  memset(&sa, 0, sizeof(sa));
  sa.sa_handler = on_usr1_slow;
  sa.sa_flags = SA_RESTART;
  sigemptyset(&sa.sa_mask);
  if (sigaction(SIGUSR1, &sa, 0)) fail("sigaction");
  g_usr1 = 0;
  g_rc2 = 99;
  start_waiter(&th, FUTEX_BITSET_MATCH_ANY, 1);
  pthread_kill(th, SIGUSR1);
  long n1 = futex(&g_word, FUTEX_WAKE | FUTEX_PRIVATE_FLAG, 1, NULL, 0);
  usleep(100000);
  if (pthread_create(&th2, 0, waiter2, 0)) fail("pthread_create");
  pthread_join(th, 0);
  int rc1 = g_rc, err1 = g_err;
  usleep(200000);
  long n2 = 0;
  for (int i = 0; i < 20 && !n2; i++) {
    n2 = futex(&g_word, FUTEX_WAKE | FUTEX_PRIVATE_FLAG, 1, NULL, 0);
    if (!n2) usleep(100000);
  }
  pthread_join(th2, 0);
  signal(SIGUSR1, SIG_DFL);
  if (g_usr1 != 1) fail("the handler ran %d times, want 1", g_usr1);
  if (!(n1 == 1 && rc1 == 0) && !(n1 == 0 && rc1 == -1 && err1 == EINTR))
    fail("the first wake woke %ld and the first waiter returned %d errno %d %s, want 1 and 0 (or 0 and EINTR)", n1,
         rc1, err1, strerror(err1));
  if (n2 != 1 || g_rc2 != 0)
    fail("the second wake woke %ld and the second waiter returned %d errno %d %s, want 1 and 0", n2, g_rc2, g_err2,
         strerror(g_err2));
  ok();
}

int main(void) {
  static const struct { const char *name; void (*fn)(void); } cases[] = {
    {"mismatch", mismatch}, {"monotonic", monotonic}, {"realtime", realtime}, {"past", past},
    {"zero-bitset", zero_bitset}, {"wake", wake_plain}, {"wake-bitset", wake_bitset},
    {"wake-narrow", wake_narrow}, {"wake-other-bit", wake_other_bit}, {"eintr-absolute", eintr_absolute},
    {"eintr-relative", eintr_relative}, {"restart-untimed", restart_untimed}, {"wake-in-handler", wake_in_handler},
  };
  for (size_t i = 0; i < sizeof(cases) / sizeof(*cases); i++) {
    g_case = cases[i].name;
    cases[i].fn();
  }
  printf("futexbs: all ok\n");
  return 0;
}
