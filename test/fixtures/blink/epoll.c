// epoll.c: the Linux epoll interface, as a guest's event loop uses it, and eventfd2 polled through it. Each case is a
// function that prints "<case>: ok", or "<case>: FAIL ..." and exits 1 at the first case that fails. The last line
// is "epoll: all ok". Built static; it must print the same natively on Linux (the cases state Linux's answers).
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/epoll.h>
#include <sys/resource.h>
#include <arpa/inet.h>
#include <netinet/in.h>
#include <sys/eventfd.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <sys/time.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#ifndef SYS_epoll_pwait2
#define SYS_epoll_pwait2 441
#endif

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

static void must(int ok, const char *what) {
  if (!ok) fail("%s (errno %d %s)", what, errno, strerror(errno));
}

static void ok(void) { printf("%s: ok\n", g_case); fflush(stdout); }

static int newep(void) {
  int ep = epoll_create1(0);
  must(ep != -1, "epoll_create1");
  return ep;
}

static void add(int ep, int fd, uint32_t events, uint64_t data) {
  struct epoll_event ev = {.events = events, .data.u64 = data};
  must(!epoll_ctl(ep, EPOLL_CTL_ADD, fd, &ev), "epoll_ctl ADD");
}

static void mod(int ep, int fd, uint32_t events, uint64_t data) {
  struct epoll_event ev = {.events = events, .data.u64 = data};
  must(!epoll_ctl(ep, EPOLL_CTL_MOD, fd, &ev), "epoll_ctl MOD");
}

// One wait that must return exactly one event, with these bits and this data.
static void want1(int ep, int timeout, uint32_t events, uint64_t data, const char *what) {
  struct epoll_event ev[4];
  int n = epoll_wait(ep, ev, 4, timeout);
  if (n != 1) fail("%s: epoll_wait returned %d (errno %d), want 1", what, n, n == -1 ? errno : 0);
  if (ev[0].events != events) fail("%s: events %#x, want %#x", what, ev[0].events, events);
  if (ev[0].data.u64 != data) fail("%s: data %#llx, want %#llx", what, (unsigned long long)ev[0].data.u64,
                                   (unsigned long long)data);
}

static void want0(int ep, int timeout, const char *what) {
  struct epoll_event ev[4];
  int n = epoll_wait(ep, ev, 4, timeout);
  if (n != 0) fail("%s: epoll_wait returned %d (errno %d, events %#x), want 0", what, n, n == -1 ? errno : 0,
                   n > 0 ? ev[0].events : 0);
}

static void ctlerr2(int ep, int op, int fd, uint32_t events, int want, const char *what) {
  struct epoll_event ev = {.events = events, .data.u64 = 1};
  int rc = epoll_ctl(ep, op, fd, &ev);
  if (rc != -1 || errno != want) fail("%s: rc=%d errno=%d, want -1 errno=%d", what, rc, rc ? errno : 0, want);
}

static void ctlerr(int ep, int op, int fd, int want, const char *what) {
  ctlerr2(ep, op, fd, EPOLLIN, want, what);
}

static void put(int fd) { must(write(fd, "x", 1) == 1, "write"); }

static double now(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return ts.tv_sec * 1e3 + ts.tv_nsec / 1e6;
}

static void case_pipe_in(void) {
  int p[2], ep = newep();
  must(!pipe(p), "pipe");
  add(ep, p[0], EPOLLIN, 0x1122334455667788ull);
  want0(ep, 0, "empty pipe");
  put(p[1]);
  want1(ep, 1000, EPOLLIN, 0x1122334455667788ull, "after a write");
  close(p[0]), close(p[1]);
  must(!close(ep), "close(epfd)");
  ok();
}

static void case_socket_out(void) {
  int s[2], ep = newep();
  must(!socketpair(AF_UNIX, SOCK_STREAM, 0, s), "socketpair");
  add(ep, s[0], EPOLLOUT, 2);
  want1(ep, 1000, EPOLLOUT, 2, "writable socket");
  close(s[0]), close(s[1]), close(ep);
  ok();
}

// Linux: a socket whose peer shut down its writing side is IN|RDHUP; once the peer is closed, also HUP. A pipe whose
// writer is closed is HUP alone (nothing to read).
static void case_rdhup_hup(void) {
  int s[2], p[2], ep = newep();
  must(!socketpair(AF_UNIX, SOCK_STREAM, 0, s), "socketpair");
  add(ep, s[0], EPOLLIN | EPOLLRDHUP, 3);
  want0(ep, 0, "idle socket");
  must(!shutdown(s[1], SHUT_WR), "shutdown");
  want1(ep, 1000, EPOLLIN | EPOLLRDHUP, 3, "peer shut down writing");
  close(s[1]);
  want1(ep, 1000, EPOLLIN | EPOLLRDHUP | EPOLLHUP, 3, "peer closed");
  must(!pipe(p), "pipe");
  add(ep, p[0], EPOLLIN, 4);
  close(p[1]);
  close(s[0]);
  want1(ep, 1000, EPOLLHUP, 4, "pipe writer closed");
  close(p[0]), close(ep);
  ok();
}

static void case_mod(void) {
  int s[2], ep = newep();
  must(!socketpair(AF_UNIX, SOCK_STREAM, 0, s), "socketpair");
  add(ep, s[0], EPOLLIN, 5);
  want0(ep, 0, "nothing to read");
  mod(ep, s[0], EPOLLOUT, 6);
  want1(ep, 1000, EPOLLOUT, 6, "after MOD to OUT");
  close(s[0]), close(s[1]), close(ep);
  ok();
}

static void case_del(void) {
  int p[2], ep = newep();
  must(!pipe(p), "pipe");
  put(p[1]);
  add(ep, p[0], EPOLLIN, 7);
  must(!epoll_ctl(ep, EPOLL_CTL_DEL, p[0], 0), "epoll_ctl DEL");
  want0(ep, 0, "after DEL");
  close(p[0]), close(p[1]), close(ep);
  ok();
}

static void case_errnos(void) {
  int p[2], f, ep = newep();
  struct epoll_event ev[1];
  char path[] = "epoll.XXXXXX";
  must(!pipe(p), "pipe");
  add(ep, p[0], EPOLLIN, 8);
  ctlerr(ep, EPOLL_CTL_ADD, p[0], EEXIST, "ADD twice");
  ctlerr(ep, EPOLL_CTL_DEL, p[1], ENOENT, "DEL of an unregistered fd");
  ctlerr(ep, EPOLL_CTL_MOD, p[1], ENOENT, "MOD of an unregistered fd");
  ctlerr(ep, EPOLL_CTL_ADD, 1000, EBADF, "ADD of a closed fd");
  ctlerr(1000, EPOLL_CTL_ADD, p[0], EBADF, "a closed epfd");
  ctlerr(p[1], EPOLL_CTL_ADD, p[0], EINVAL, "an epfd that is a pipe");
  ctlerr(ep, EPOLL_CTL_ADD, ep, EINVAL, "an epfd added to itself");
  ctlerr(ep, 99, p[0], EINVAL, "op 99");
  must((f = mkstemp(path)) != -1, "mkstemp");
  unlink(path);
  ctlerr(ep, EPOLL_CTL_ADD, f, EPERM, "a regular file");
  if (epoll_wait(ep, ev, 0, 0) != -1 || errno != EINVAL) fail("maxevents 0: want EINVAL");
  if (epoll_wait(p[0], ev, 1, 0) != -1 || errno != EINVAL) fail("epoll_wait on a pipe: want EINVAL");
  if (epoll_create(0) != -1 || errno != EINVAL) fail("epoll_create(0): want EINVAL");
  close(f), close(p[0]), close(p[1]), close(ep);
  ok();
}

static void case_oneshot(void) {
  int p[2], ep = newep();
  must(!pipe(p), "pipe");
  put(p[1]);
  add(ep, p[0], EPOLLIN | EPOLLONESHOT, 9);
  want1(ep, 1000, EPOLLIN, 9, "first wait");
  want0(ep, 0, "until MOD, even with data left");
  put(p[1]);
  want0(ep, 0, "until MOD, even after another write");
  mod(ep, p[0], EPOLLIN | EPOLLONESHOT, 10);
  want1(ep, 1000, EPOLLIN, 10, "after MOD");
  want0(ep, 0, "disarmed again");
  close(p[0]), close(p[1]), close(ep);
  ok();
}

static void case_et(void) {
  int p[2], ep = newep();
  must(!pipe(p), "pipe");
  add(ep, p[0], EPOLLIN | EPOLLET, 11);
  put(p[1]);
  want1(ep, 1000, EPOLLIN, 11, "first write");
  want0(ep, 0, "unread data, no new write");
  put(p[1]);
  want1(ep, 1000, EPOLLIN, 11, "second write");
  want0(ep, 0, "again no new write");
  close(p[0]), close(p[1]), close(ep);
  ok();
}

static void case_timeouts(void) {
  int p[2], ep, n;
  double t0, ms;
  struct epoll_event ev[1];
  struct timespec ts = {0, 50 * 1000 * 1000};
  must((ep = epoll_create1(EPOLL_CLOEXEC)) != -1, "epoll_create1(EPOLL_CLOEXEC)");
  if (fcntl(ep, F_GETFD) != FD_CLOEXEC) fail("EPOLL_CLOEXEC: FD_CLOEXEC is not set");
  must(!pipe(p), "pipe");
  add(ep, p[0], EPOLLIN, 12);
  t0 = now();
  want0(ep, 0, "timeout 0");
  if ((ms = now() - t0) > 1000) fail("timeout 0 took %.0f ms", ms);
  t0 = now();
  want0(ep, 50, "timeout 50");
  if ((ms = now() - t0) < 50) fail("timeout 50 returned after %.1f ms", ms);
  t0 = now();
  n = syscall(SYS_epoll_pwait2, ep, ev, 1, &ts, 0, 8);
  if (n != 0) fail("epoll_pwait2 50 ms returned %d (errno %d)", n, errno);
  if ((ms = now() - t0) < 50) fail("epoll_pwait2 50 ms returned after %.1f ms", ms);
  close(p[0]), close(p[1]), close(ep);
  ok();
}

static void case_eventfd(void) {
  int e, ep = newep();
  uint64_t v;
  must((e = eventfd(3, EFD_CLOEXEC | EFD_NONBLOCK)) != -1, "eventfd");
  if (fcntl(e, F_GETFD) != FD_CLOEXEC) fail("EFD_CLOEXEC: FD_CLOEXEC is not set");
  add(ep, e, EPOLLIN, 13);
  v = 4;
  must(write(e, &v, 8) == 8, "write 4");
  want1(ep, 1000, EPOLLIN, 13, "after a write");
  must(read(e, &v, 8) == 8, "read");
  if (v != 7) fail("read %llu, want the sum 7", (unsigned long long)v);
  want0(ep, 0, "after the read");
  if (read(e, &v, 8) != -1 || errno != EAGAIN) fail("read of a zero counter: want EAGAIN");
  close(e);
  must((e = eventfd(2, EFD_SEMAPHORE | EFD_NONBLOCK)) != -1, "eventfd(EFD_SEMAPHORE)");
  add(ep, e, EPOLLIN, 14);
  want1(ep, 1000, EPOLLIN, 14, "semaphore at 2");
  must(read(e, &v, 8) == 8, "semaphore read 1");
  if (v != 1) fail("semaphore read %llu, want 1", (unsigned long long)v);
  must(read(e, &v, 8) == 8, "semaphore read 2");
  if (v != 1) fail("semaphore second read %llu, want 1", (unsigned long long)v);
  if (read(e, &v, 8) != -1 || errno != EAGAIN) fail("semaphore at 0: want EAGAIN");
  want0(ep, 0, "semaphore at 0");
  close(e), close(ep);
  ok();
}

// Review Focus 1: a registered fd is closed and its number reused before the next wait.
static void case_reuse(void) {
  int p[2], q[2], num, ep = newep();
  must(!pipe(p), "pipe");
  put(p[1]);
  num = p[0];
  add(ep, num, EPOLLIN, 0xdead);
  must(!close(num), "close");
  must(!pipe(q), "pipe");
  put(q[1]);
  must(dup2(q[0], num) == num, "dup2");
  want0(ep, 0, "the new file at the old number");
  add(ep, num, EPOLLIN, 0xbeef);
  want1(ep, 1000, EPOLLIN, 0xbeef, "the new file, registered");
  close(q[0]), close(q[1]), close(p[1]);
  // the same, but dup2() lands on the registered number with no close() first
  must(!pipe(q), "pipe");
  put(q[1]);
  must(dup2(q[0], num) == num, "dup2 onto a registered fd");
  want0(ep, 0, "the file dup2()ed onto a registered number");
  add(ep, num, EPOLLIN, 0xcafe);
  want1(ep, 1000, EPOLLIN, 0xcafe, "the dup2()ed file, registered");
  close(num), close(q[0]), close(q[1]), close(ep);
  ok();
}

// Linux: a pipe whose reader has gone is writable and in error (a write would get EPIPE), and EPOLLERR is reported
// even though only EPOLLOUT was asked for.
static void case_pipe_err(void) {
  int p[2], ep = newep();
  must(!pipe(p), "pipe");
  add(ep, p[1], EPOLLOUT, 17);
  want1(ep, 1000, EPOLLOUT, 17, "reader alive");
  close(p[0]);
  want1(ep, 1000, EPOLLOUT | EPOLLERR, 17, "reader closed");
  close(p[1]), close(ep);
  ok();
}

// Linux: a TCP connect() refused by a closed loopback port ends with the socket in error and closed both ways:
// EPOLLOUT|EPOLLERR|EPOLLHUP for a socket registered for EPOLLOUT alone.
static void case_socket_err(void) {
  int l, s, rc, ep = newep();
  struct sockaddr_in sa;
  socklen_t n = sizeof(sa);
  memset(&sa, 0, sizeof(sa));
  sa.sin_family = AF_INET;
  sa.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  must((l = socket(AF_INET, SOCK_STREAM, 0)) != -1, "socket");
  must(!bind(l, (struct sockaddr *)&sa, sizeof(sa)), "bind");
  must(!getsockname(l, (struct sockaddr *)&sa, &n), "getsockname");
  close(l);  // never listened: the port refuses
  must((s = socket(AF_INET, SOCK_STREAM | SOCK_NONBLOCK, 0)) != -1, "socket");
  rc = connect(s, (struct sockaddr *)&sa, sizeof(sa));
  if (rc != -1 || errno != EINPROGRESS) fail("connect: rc=%d errno=%d, want EINPROGRESS", rc, rc ? errno : 0);
  add(ep, s, EPOLLOUT, 18);
  want1(ep, 1000, EPOLLOUT | EPOLLERR | EPOLLHUP, 18, "connection refused");
  close(s), close(ep);
  ok();
}

static void case_exclusive_mod(void) {
  int p[2], ep = newep();
  must(!pipe(p), "pipe");
  add(ep, p[0], EPOLLIN, 19);
  ctlerr2(ep, EPOLL_CTL_MOD, p[0], EPOLLIN | EPOLLEXCLUSIVE, EINVAL, "MOD with EPOLLEXCLUSIVE");
  close(p[0]), close(p[1]), close(ep);
  ok();
}

static void case_devnull(void) {
  int f, ep = newep();
  must((f = open("/dev/null", O_RDONLY)) != -1, "open /dev/null");
  ctlerr(ep, EPOLL_CTL_ADD, f, EPERM, "ADD of /dev/null");
  close(f), close(ep);
  ok();
}

static volatile sig_atomic_t g_alarms;
static void onalrm(int sig) { ++g_alarms; }

static void arm(int ms) {
  struct itimerval it = {{0, 0}, {0, ms * 1000}};
  must(!setitimer(ITIMER_REAL, &it, 0), "setitimer");
}

// Review Focus 2: a signal during a blocking wait, and the pwait sigmask.
static void case_signal(void) {
  int p[2], n, i, ep = newep();
  struct epoll_event ev[1];
  struct sigaction sa;
  sigset_t mask;
  memset(&sa, 0, sizeof(sa));
  sa.sa_handler = onalrm;  // no SA_RESTART: Linux never restarts epoll_wait anyway
  must(!sigaction(SIGALRM, &sa, 0), "sigaction");
  must(!pipe(p), "pipe");
  add(ep, p[0], EPOLLIN, 15);
  g_alarms = 0;
  arm(50);
  n = epoll_wait(ep, ev, 1, -1);
  if (n != -1 || errno != EINTR) fail("epoll_wait(-1) with SIGALRM: returned %d errno %d, want EINTR", n, errno);
  if (g_alarms != 1) fail("after EINTR the handler ran %d times, want 1", g_alarms);
  g_alarms = 0;
  arm(50);
  n = epoll_pwait(ep, ev, 1, -1, 0);
  if (n != -1 || errno != EINTR) fail("epoll_pwait(-1, no mask) with SIGALRM: returned %d errno %d", n, errno);
  if (g_alarms != 1) fail("epoll_pwait: the handler ran %d times, want 1", g_alarms);
  g_alarms = 0;
  sigemptyset(&mask);
  sigaddset(&mask, SIGALRM);
  arm(50);
  n = epoll_pwait(ep, ev, 1, 300, &mask);
  if (n != 0) fail("epoll_pwait with SIGALRM masked: returned %d errno %d, want 0 (timeout)", n, n ? errno : 0);
  for (i = 0; i < 100 && !g_alarms; ++i) usleep(10000);
  if (g_alarms != 1) fail("the SIGALRM held by the pwait mask ran %d times afterwards, want 1", g_alarms);
  close(p[0]), close(p[1]), close(ep);
  ok();
}

// Review Focus 3: more ready fds than maxevents. Each wait reports 3 of the 8; within 3 waits all 8 are seen.
static void case_many(void) {
  int p[8][2], i, j, n, seen = 0, ep = newep();
  struct epoll_event ev[3];
  for (i = 0; i < 8; ++i) {
    must(!pipe(p[i]), "pipe");
    put(p[i][1]);
    add(ep, p[i][0], EPOLLIN, 100 + i);
  }
  for (j = 0; j < 3; ++j) {
    n = epoll_wait(ep, ev, 3, 0);
    if (n != 3) fail("wait %d returned %d, want 3", j, n);
    for (i = 0; i < n; ++i) {
      if (ev[i].events != EPOLLIN || ev[i].data.u64 < 100 || ev[i].data.u64 > 107)
        fail("wait %d: events %#x data %llu", j, ev[i].events, (unsigned long long)ev[i].data.u64);
      seen |= 1 << (ev[i].data.u64 - 100);
    }
  }
  if (seen != 0xff) fail("3 waits saw fds %#x, want all 8 (0xff)", seen);
  for (i = 0; i < 8; ++i) close(p[i][0]), close(p[i][1]);
  close(ep);
  ok();
}

// An epoll fd lives on in a forked child, with its registrations.
static void case_fork(void) {
  int p[2], st, ep = newep();
  pid_t pid;
  must(!pipe(p), "pipe");
  add(ep, p[0], EPOLLIN, 16);
  put(p[1]);
  must((pid = fork()) != -1, "fork");
  if (!pid) {
    struct epoll_event ev[1];
    int n = epoll_wait(ep, ev, 1, 1000);
    _exit(n == 1 && ev[0].events == EPOLLIN && ev[0].data.u64 == 16 ? 0 : 10 + (n == -1 ? errno % 100 : n));
  }
  must(waitpid(pid, &st, 0) == pid, "waitpid");
  if (!WIFEXITED(st) || WEXITSTATUS(st)) fail("child: wait status %#x (exit 10 + n, or 10 + errno)", st);
  want1(ep, 1000, EPOLLIN, 16, "parent after the child");
  close(p[0]), close(p[1]), close(ep);
  ok();
}

// Many registered fds: 1000 dup()s of one idle pipe's read end, plus one more pipe. With all 1001 ready, every wait
// must give distinct fds with their data, and within 3 waits every one of them (a wait may give fewer than are ready,
// as in "maxevents"; Linux gives all 1001 at once); after DEL and MOD, the right half with the new data. The timings
// (stderr) show the cost of epoll_ctl() and of a wait with this many registrations (patch 0016 looks up each kevent's
// fd in its interest list). Linux keeps a dup()ed fd's registration until the file's last fd closes, so this case
// never close()s one to test it.
#define kManyFds   1000
#define kManyWaits 200
// The fd limit the case needs: its fds are stdio, the epoll, 2 pipes and the 1000 dup()s, so the highest is about
// 1007, and 1016 leaves 8 numbers spare above it while fitting under the common soft limit of 1024.
#define kManyLimit (kManyFds + 16)
static unsigned char g_seen[100000 + kManyFds];

// One wait with up to kManyFds + 24 events; each must be EPOLLIN with a data below 100000 + kManyFds that this wait
// has not given already. Marks g_seen, and returns how many events it gave.
static int wait_many(int ep, int j) {
  static struct epoll_event ev[kManyFds + 24];
  static unsigned char once[sizeof(g_seen)];
  int i, n = epoll_wait(ep, ev, kManyFds + 24, 1000);
  if (n <= 0) fail("wait %d returned %d (errno %d), want some of the ready fds", j, n, n == -1 ? errno : 0);
  memset(once, 0, sizeof(once));
  for (i = 0; i < n; ++i) {
    if (ev[i].events != EPOLLIN || ev[i].data.u64 >= sizeof(g_seen) || once[ev[i].data.u64]++)
      fail("wait %d: events %#x data %llu (out of range, or twice)", j, ev[i].events,
           (unsigned long long)ev[i].data.u64);
    g_seen[ev[i].data.u64] = 1;
  }
  return n;
}

// Whether g_seen has exactly the data given: i for i in [lo, kManyFds) step `step` (i + add), and kManyFds.
static int seen_just(int lo, int step, int add) {
  static unsigned char want[sizeof(g_seen)];
  int i;
  memset(want, 0, sizeof(want));
  for (i = lo; i < kManyFds; i += step) want[add + i] = 1;
  want[kManyFds] = 1;
  return !memcmp(want, g_seen, sizeof(g_seen));
}

static void case_many_fds(void) {
  static int fd[kManyFds];
  int a[2], b[2], i, j, ep = newep();
  long events;
  double t0, tadd, tone, tall;
  struct rlimit rl;
  must(!getrlimit(RLIMIT_NOFILE, &rl), "getrlimit");
  if (rl.rlim_cur < kManyLimit) {
    rl.rlim_cur = rl.rlim_max < kManyLimit ? rl.rlim_max : kManyLimit;
    must(!setrlimit(RLIMIT_NOFILE, &rl), "setrlimit");
  }
  if (rl.rlim_cur < kManyLimit)
    fail("RLIMIT_NOFILE is %llu (hard limit), want %d", (unsigned long long)rl.rlim_cur, kManyLimit);
  must(!pipe(a), "pipe");
  must(!pipe(b), "pipe");
  t0 = now();
  for (i = 0; i < kManyFds; ++i) {
    must((fd[i] = dup(a[0])) != -1, "dup");
    add(ep, fd[i], EPOLLIN, i);
  }
  tadd = now() - t0;
  add(ep, b[0], EPOLLIN, kManyFds);
  want0(ep, 0, "1001 idle fds");
  put(b[1]);
  t0 = now();
  for (j = 0; j < kManyWaits; ++j) want1(ep, 1000, EPOLLIN, kManyFds, "1 ready of 1001");
  tone = now() - t0;
  put(a[1]);
  memset(g_seen, 0, sizeof(g_seen));
  for (j = 0; j < 3; ++j) wait_many(ep, j);
  if (!seen_just(0, 1, 0)) fail("3 waits with all 1001 ready did not give each of them");
  t0 = now();
  for (events = j = 0; j < kManyWaits; ++j) events += wait_many(ep, j);
  tall = now() - t0;
  for (i = 0; i < kManyFds; i += 2) must(!epoll_ctl(ep, EPOLL_CTL_DEL, fd[i], 0), "epoll_ctl DEL");
  for (i = 1; i < kManyFds; i += 2) mod(ep, fd[i], EPOLLIN, 100000 + i);
  memset(g_seen, 0, sizeof(g_seen));
  for (j = 0; j < 3; ++j) wait_many(ep, j);
  if (!seen_just(1, 2, 100000)) fail("after DEL of the even half and MOD of the odd: not just the odd, new data");
  for (i = 0; i < kManyFds; ++i) close(fd[i]);
  close(a[0]), close(a[1]), close(b[0]), close(b[1]), close(ep);
  fprintf(stderr, "many-fds: %d ADDs %.1f ms; %d waits for 1 ready of %d %.1f ms; %d waits for all %d ready "
          "%.1f ms (%ld events)\n", kManyFds, tadd, kManyWaits, kManyFds + 1, tone, kManyWaits, kManyFds + 1, tall,
          events);
  ok();
}

static int g_argc;
static char **g_argv;

// The name is set before the case runs, so a failure in its first line (epoll_create1) is named too. With arguments,
// only the cases they name run (to time one case).
static void run(const char *name, void (*f)(void)) {
  int i;
  for (i = 1; i < g_argc && strcmp(g_argv[i], name); ++i) {
  }
  if (g_argc > 1 && i == g_argc) return;
  g_case = name;
  f();
}

int main(int argc, char *argv[]) {
  g_argc = argc;
  g_argv = argv;
  setvbuf(stdout, 0, _IOLBF, 0);
  run("pipe-in", case_pipe_in);
  run("socket-out", case_socket_out);
  run("rdhup-hup", case_rdhup_hup);
  run("mod-in-to-out", case_mod);
  run("del", case_del);
  run("errnos", case_errnos);
  run("oneshot", case_oneshot);
  run("edge-triggered", case_et);
  run("timeouts", case_timeouts);
  run("fd-reuse", case_reuse);
  run("signal", case_signal);
  run("maxevents", case_many);
  run("fork", case_fork);
  run("pipe-reader-gone", case_pipe_err);
  run("socket-error", case_socket_err);
  run("exclusive-mod", case_exclusive_mod);
  run("dev-null", case_devnull);
  run("many-fds", case_many_fds);
  run("eventfd", case_eventfd);
  printf(argc > 1 ? "epoll: selected ok\n" : "epoll: all ok\n");
  return 0;
}
