// futexbs.c: futex(FUTEX_WAIT_BITSET), as abseil's FutexWaiter and Bun use it: an absolute deadline on
// CLOCK_MONOTONIC, or on CLOCK_REALTIME with FUTEX_CLOCK_REALTIME. Each case is a function that prints "<case>: ok",
// or "<case>: FAIL ..." and exits 1 at the first case that fails. The last line is "futexbs: all ok". Built static;
// it must print the same natively on Linux (the cases state Linux's answers).
#define _GNU_SOURCE
#include <errno.h>
#include <linux/futex.h>
#include <pthread.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/syscall.h>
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
static volatile int g_rc = 99, g_err;
static uint32_t g_mask = FUTEX_BITSET_MATCH_ANY;

static void *waiter(void *arg) {
  int op = (int)(intptr_t)arg;
  struct timespec ts = after_ms(CLOCK_MONOTONIC, 10000);
  long rc;
  do rc = futex(&g_word, op, 0, &ts, g_mask);
  while (rc == -1 && errno == EAGAIN && !__atomic_load_n(&g_word, __ATOMIC_SEQ_CST));
  g_err = errno;
  g_rc = (int)rc;
  return 0;
}

// A waiter with a 10 s deadline is woken by FUTEX_WAKE (abseil's Poke), or by FUTEX_WAKE_BITSET: it returns 0 well
// before its deadline.
static void wake(int wakeop, uint32_t mask) {
  pthread_t th;
  struct timespec t0;
  g_word = 0;
  g_rc = 99;
  g_mask = mask;
  clock_gettime(CLOCK_MONOTONIC, &t0);
  if (pthread_create(&th, 0, waiter, (void *)(intptr_t)(FUTEX_WAIT_BITSET | FUTEX_PRIVATE_FLAG))) fail("pthread_create");
  usleep(200000);
  __atomic_store_n(&g_word, 1, __ATOMIC_SEQ_CST);
  long n = futex(&g_word, wakeop | FUTEX_PRIVATE_FLAG, 1, NULL, mask);
  pthread_join(th, 0);
  long ms = ms_since(&t0);
  if (n != 1) fail("the wake woke %ld, want 1 (the waiter returned %d errno %d)", n, g_rc, g_err);
  if (g_rc != 0) fail("the waiter returned %d errno %d %s, want 0", g_rc, g_err, strerror(g_err));
  if (ms > 5000) fail("the waiter came back after %ld ms, want soon after the wake", ms);
  ok();
}

static void wake_plain(void) { wake(FUTEX_WAKE, FUTEX_BITSET_MATCH_ANY); }
static void wake_bitset(void) { wake(FUTEX_WAKE_BITSET, FUTEX_BITSET_MATCH_ANY); }
// A waiter on bit 0x1 is woken by a WAKE_BITSET on bit 0x1: the narrow-bitset branch (Linux and Blink agree here; a
// non-matching bitset is not tested, since Blink keeps no bitset per waiter and wakes it anyway).
static void wake_narrow(void) { wake(FUTEX_WAKE_BITSET, 0x1); }

int main(void) {
  static const struct { const char *name; void (*fn)(void); } cases[] = {
    {"mismatch", mismatch}, {"monotonic", monotonic}, {"realtime", realtime}, {"past", past},
    {"zero-bitset", zero_bitset}, {"wake", wake_plain}, {"wake-bitset", wake_bitset},
    {"wake-narrow", wake_narrow},
  };
  for (size_t i = 0; i < sizeof(cases) / sizeof(*cases); i++) {
    g_case = cases[i].name;
    cases[i].fn();
  }
  printf("futexbs: all ok\n");
  return 0;
}
