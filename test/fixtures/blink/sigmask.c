// sigmask.c: the signal mask a call swaps in for its duration, and the restore on the way out, for ppoll, pselect6
// and rt_sigsuspend (raw syscalls, an 8-byte kernel sigset). For each call, four cases:
//   unblock          SIGALRM blocked by sigprocmask; the call's mask unblocks it; the alarm fires during the call:
//                    EINTR, the handler ran once before the call returned, and never again.
//   pending-unblock  as unblock, but SIGALRM is already pending (raise) when the call starts: EINTR at once.
//   held             SIGALRM not blocked by sigprocmask; the call's mask blocks it; the alarm fires during the call:
//                    no EINTR from it (ppoll and pselect6 time out with 0; rt_sigsuspend is ended by a SIGUSR1 from a
//                    child), and the SIGALRM runs exactly once on the way out, with no further syscall (a spin).
//   pending-held     SIGALRM blocked by sigprocmask and pending before the call; the call's mask blocks it too: no
//                    EINTR from it; it runs only at the sigprocmask unblock after the call, exactly once.
//   einval           (ppoll, pselect6) a timeout with tv_nsec of 1e9 and a mask that blocks SIGALRM: -1 EINVAL, and
//                    the process mask is as before the call (the call's mask is not left behind).
//   efault           (ppoll, pselect6) as einval, with a timeout pointer that is not mapped (address 8): -1 EFAULT, and
//                    the process mask is as before the call.
// Each case prints "<call> <case>: ok", or "<call> <case>: FAIL ..." and exits 1 at the first case that fails. The
// last line is "sigmask: all ok". Built static; it must print the same natively on Linux (the cases state Linux's
// answers).
#define _GNU_SOURCE
#include <errno.h>
#include <signal.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/syscall.h>
#include <sys/time.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

static const char *g_call, *g_case;

static void fail(const char *fmt, ...) {
  va_list va;
  printf("%s %s: FAIL ", g_call, g_case);
  va_start(va, fmt);
  vprintf(fmt, va);
  va_end(va);
  printf("\n");
  exit(1);
}

static void must(int ok, const char *what) {
  if (!ok) fail("%s (errno %d %s)", what, errno, strerror(errno));
}

static volatile sig_atomic_t g_alarms, g_usr1s;
static void onalrm(int sig) { (void)sig; ++g_alarms; }
static void onusr1(int sig) { (void)sig; ++g_usr1s; }

#define ALRM ((uint64_t)1 << (SIGALRM - 1))

static void arm(int ms) {
  struct itimerval it = {{0, 0}, {0, ms * 1000}};
  must(!setitimer(ITIMER_REAL, &it, 0), "setitimer");
}

// The process mask: SIGALRM blocked or not, everything else unblocked.
static void procmask(int block) {
  sigset_t s;
  sigemptyset(&s);
  if (block) sigaddset(&s, SIGALRM);
  must(!sigprocmask(SIG_SETMASK, &s, 0), "sigprocmask");
}

// Waits for a pending, deliverable SIGALRM with no syscall in between: Linux runs it on the way out of the call.
static void spin(void) {
  for (long i = 0; i < 20000000 && !g_alarms; ++i) __asm__ volatile("" ::: "memory");
}

static long ms_since(const struct timespec *t0) {
  struct timespec t1;
  clock_gettime(CLOCK_MONOTONIC, &t1);
  return (t1.tv_sec - t0->tv_sec) * 1000 + (t1.tv_nsec - t0->tv_nsec) / 1000000;
}

// A child that sends the parent SIGUSR1 after `ms`, then waits to be killed: it ends a sigsuspend that holds SIGALRM.
static pid_t g_child;
static void usr1_after(int ms) {
  pid_t parent = getpid();
  must((g_child = fork()) != -1, "fork");
  if (!g_child) {
    usleep(ms * 1000);
    kill(parent, SIGUSR1);
    for (;;) pause();
  }
}
static void reap(void) {
  if (!g_child) return;
  kill(g_child, SIGKILL);
  waitpid(g_child, 0, 0);
  g_child = 0;
}

// The call under test, with `mask` for its duration: ppoll and pselect6 wait at most `ms` (and no fds), rt_sigsuspend
// waits for a signal. Returns the raw result; errno as the call left it.
enum call { PPOLL, PSELECT6, SIGSUSPEND };
// ms == -1: a timeout of {0, 1000000000}, which is invalid; ms == -2: a timeout pointer that is not mapped.
static long call(enum call c, uint64_t mask, int ms) {
  struct timespec ts = {ms / 1000, (ms % 1000) * 1000000L};
  if (ms < 0) ts.tv_sec = 0, ts.tv_nsec = 1000000000;
  struct { const uint64_t *set; size_t size; } ps = {&mask, 8};
  struct timespec *tsp = ms == -2 ? (struct timespec *)8 : &ts;
  switch (c) {
    case PPOLL: return syscall(SYS_ppoll, 0, 0, tsp, &mask, 8);
    case PSELECT6: return syscall(SYS_pselect6, 0, 0, 0, 0, tsp, &ps);
    default: return syscall(SYS_rt_sigsuspend, &mask, 8);
  }
}

static void ok(void) { printf("%s %s: ok\n", g_call, g_case); }

static void unblock(enum call c, int pending) {
  struct timespec t0;
  long rc;
  int e;
  procmask(1);
  g_alarms = 0;
  if (pending) {
    must(!raise(SIGALRM), "raise");
    if (g_alarms) fail("the handler ran while SIGALRM was blocked");
  } else {
    arm(50);
  }
  clock_gettime(CLOCK_MONOTONIC, &t0);
  rc = call(c, 0, 5000);
  e = errno;
  long ms = ms_since(&t0);
  if (rc != -1 || e != EINTR) fail("returned %ld errno %d %s, want -1 EINTR", rc, e, strerror(e));
  if (g_alarms != 1) fail("the handler had run %d times when the call returned, want 1", g_alarms);
  if (ms > 3000) fail("returned after %ld ms, want soon after the alarm", ms);
  procmask(0);
  spin();
  if (g_alarms != 1) fail("after the unblock the handler had run %d times, want 1", g_alarms);
  ok();
}

static void held(enum call c) {
  long rc;
  int e;
  procmask(0);
  g_alarms = g_usr1s = 0;
  if (c == SIGSUSPEND) usr1_after(300);  // before the alarm is armed: a slow fork must not eat its 50 ms
  arm(50);
  // the alarm must land in the call, under its mask: one that ran before it would pass this case falsely
  if (g_alarms) fail("the alarm ran %d times before the call started, want 0", g_alarms);
  rc = call(c, ALRM, 300);
  e = errno;
  spin();
  reap();
  if (c == SIGSUSPEND) {
    if (rc != -1 || e != EINTR || g_usr1s != 1)
      fail("returned %ld errno %d %s with %d SIGUSR1s, want -1 EINTR after 1", rc, e, strerror(e), g_usr1s);
  } else if (rc != 0) {
    fail("returned %ld errno %d %s, want 0 (the timeout; SIGALRM was masked)", rc, e, strerror(e));
  }
  if (g_alarms != 1) fail("the SIGALRM held by the call's mask ran %d times on the way out, want 1", g_alarms);
  usleep(100000);
  if (g_alarms != 1) fail("later the handler had run %d times, want 1", g_alarms);
  ok();
}

static void pending_held(enum call c) {
  long rc;
  int e;
  procmask(1);
  g_alarms = g_usr1s = 0;
  must(!raise(SIGALRM), "raise");
  if (c == SIGSUSPEND) usr1_after(100);
  rc = call(c, ALRM, 100);
  e = errno;
  reap();
  if (c == SIGSUSPEND) {
    if (rc != -1 || e != EINTR || g_usr1s != 1)
      fail("returned %ld errno %d %s with %d SIGUSR1s, want -1 EINTR after 1", rc, e, strerror(e), g_usr1s);
  } else if (rc != 0) {
    fail("returned %ld errno %d %s, want 0 (the timeout; SIGALRM was masked)", rc, e, strerror(e));
  }
  if (g_alarms) fail("the handler ran %d times while SIGALRM was blocked, want 0", g_alarms);
  procmask(0);
  spin();
  if (g_alarms != 1) fail("after the unblock the handler had run %d times, want 1", g_alarms);
  usleep(100000);
  if (g_alarms != 1) fail("later the handler had run %d times, want 1", g_alarms);
  ok();
}

// A timeout the call refuses (ms -1: EINVAL, ms -2: EFAULT), with a mask that blocks SIGALRM.
static void badtimeout(enum call c, int ms, int want) {
  long rc;
  int e;
  sigset_t now;
  procmask(0);
  rc = call(c, ALRM, ms);
  e = errno;
  if (rc != -1 || e != want) fail("returned %ld errno %d %s, want -1 %s", rc, e, strerror(e), strerror(want));
  must(!sigprocmask(SIG_SETMASK, 0, &now), "sigprocmask query");
  if (sigismember(&now, SIGALRM)) fail("SIGALRM is blocked after the call: its mask was left behind");
  ok();
}

static void run(enum call c, const char *name) {
  g_call = name;
  g_case = "unblock", unblock(c, 0);
  g_case = "pending-unblock", unblock(c, 1);
  g_case = "held", held(c);
  g_case = "pending-held", pending_held(c);
  if (c != SIGSUSPEND) g_case = "einval", badtimeout(c, -1, EINVAL);
  if (c != SIGSUSPEND) g_case = "efault", badtimeout(c, -2, EFAULT);
}

int main(void) {
  struct sigaction sa;
  setvbuf(stdout, 0, _IOLBF, 0);
  memset(&sa, 0, sizeof(sa));
  sa.sa_handler = onalrm;  // no SA_RESTART: none of these calls restart anyway
  g_call = "setup", g_case = "sigaction";
  must(!sigaction(SIGALRM, &sa, 0), "sigaction SIGALRM");
  sa.sa_handler = onusr1;
  must(!sigaction(SIGUSR1, &sa, 0), "sigaction SIGUSR1");
  run(PPOLL, "ppoll");
  run(PSELECT6, "pselect6");
  run(SIGSUSPEND, "sigsuspend");
  printf("sigmask: all ok\n");
  return 0;
}
