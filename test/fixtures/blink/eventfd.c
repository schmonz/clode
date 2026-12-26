// eventfd.c: eventfd2 as Linux's eventfd(2) gives it, the semantics an event loop (Bun, libuv) leans on: a 64-bit
// counter that write() adds to and read() returns and zeroes (EFD_SEMAPHORE: returns 1 and decrements); EFD_NONBLOCK,
// EFD_CLOEXEC; short reads and writes, UINT64_MAX and overflow refused; readiness through poll, ppoll, select and
// epoll (level and edge); a blocking read woken by another thread's write (EFD_SEMAPHORE too), interrupted by a
// signal, or restarted after one (SA_RESTART); a blocking write past the maximum woken by a read; the counter shared by
// dup() and across fork(); EFD_CLOEXEC across execve(), the other eventfd kept and still counting; writes from several
// threads at once. Each case is a function that prints "<case>: ok", or "<case>: FAIL ..." and exits 1 at the first
// case that fails. The last line is "eventfd: all ok". Built static; it must print the same natively on Linux (the
// cases state Linux's answers). argv[0] must name this program (the exec case runs it again).
// `eventfd-static maxpoll` instead prints poll()'s revents at the counter's maximum (Linux: POLLIN alone) and exits 0:
// a measurement, not a case (patch 0024's emulation cannot drop POLLOUT there).
// The blocking cases order their threads by sleeps (200 ms; 100 ms for block-restart's signal). Under load, a side that
// has not blocked yet when the other acts still gives the same answer (the read or write then just does not block, or
// the handler runs first), so those cases cannot fail or pass wrongly from it; they only test less.
// `eventfd-static write16` instead prints which of Linux's two answers a 16-byte write gets (see sizes): "write16: 8"
// (kernel 5.15) or "write16: EINVAL" (kernel 7.3), and exits 0: a measurement, not a case.
// `eventfd-static reuse` runs two other cases: a read blocked on an eventfd whose fd number another thread closes and
// reuses, or dup2()s a pipe onto, goes on with the eventfd it started on (Linux's answer; patch 0024). Where the host's
// own eventfd serves the guest these ask the host kernel, not Blink, so they are not in the main list.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/epoll.h>
#include <sys/eventfd.h>
#include <sys/select.h>
#include <sys/syscall.h>
#include <sys/time.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define MAXCOUNT 0xfffffffffffffffeull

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

static long ms_since(const struct timespec *t0) {
  struct timespec t1;
  clock_gettime(CLOCK_MONOTONIC, &t1);
  return (t1.tv_sec - t0->tv_sec) * 1000 + (t1.tv_nsec - t0->tv_nsec) / 1000000;
}

// The raw syscall, so the flags reach the kernel (or Blink) as given.
static int efd(unsigned initval, int flags) {
  int fd = syscall(SYS_eventfd2, initval, flags);
  if (fd == -1) fail("eventfd2(%u, %#x) (errno %d %s)", initval, flags, errno, strerror(errno));
  return fd;
}

static void put(int fd, uint64_t v) {
  ssize_t rc = write(fd, &v, 8);
  if (rc != 8) fail("write %llu: rc=%zd (errno %d %s), want 8", (unsigned long long)v, rc, errno, strerror(errno));
}

static uint64_t get(int fd) {
  uint64_t v = 0;
  ssize_t rc = read(fd, &v, 8);
  if (rc != 8) fail("read: rc=%zd (errno %d %s), want 8", rc, errno, strerror(errno));
  return v;
}

static void want_get(int fd, uint64_t want, const char *when) {
  uint64_t v = get(fd);
  if (v != want) fail("%s: read %llu, want %llu", when, (unsigned long long)v, (unsigned long long)want);
}

static void want_eagain_read(int fd, const char *when) {
  uint64_t v;
  ssize_t rc = read(fd, &v, 8);
  if (rc != -1 || errno != EAGAIN)
    fail("%s: read rc=%zd (v %llu, errno %d %s), want -1 EAGAIN", when, rc, (unsigned long long)v, errno,
         strerror(errno));
}

static short revents(int fd, short events, int timeout) {
  struct pollfd p = {fd, events, 0};
  int rc = poll(&p, 1, timeout);
  if (rc == -1) fail("poll (errno %d %s)", errno, strerror(errno));
  return rc ? p.revents : 0;
}

// The fd and its flags: O_RDWR always; EFD_CLOEXEC is FD_CLOEXEC, EFD_NONBLOCK is O_NONBLOCK; any other flag EINVAL.
static void create(void) {
  int fd = efd(0, 0), fl;
  must((fl = fcntl(fd, F_GETFL)) != -1, "F_GETFL");
  if ((fl & O_ACCMODE) != O_RDWR) fail("F_GETFL %#x, want O_RDWR", fl);
  if (fl & O_NONBLOCK) fail("F_GETFL %#x has O_NONBLOCK without EFD_NONBLOCK", fl);
  if (fcntl(fd, F_GETFD) != 0) fail("FD_CLOEXEC set without EFD_CLOEXEC");
  close(fd);
  fd = efd(0, EFD_CLOEXEC | EFD_NONBLOCK);
  if (fcntl(fd, F_GETFD) != FD_CLOEXEC) fail("EFD_CLOEXEC: FD_CLOEXEC is not set");
  if (!(fcntl(fd, F_GETFL) & O_NONBLOCK)) fail("EFD_NONBLOCK: O_NONBLOCK is not set");
  close(fd);
  int rc = syscall(SYS_eventfd2, 0, 0x2);
  if (rc != -1 || errno != EINVAL) fail("eventfd2(0, 0x2): rc=%d errno %d %s, want -1 EINVAL", rc, errno, strerror(errno));
  ok();
}

// write() adds, read() returns the sum and zeroes it; at zero a nonblocking read is EAGAIN. The initial value counts.
static void counter(void) {
  int fd = efd(5, EFD_NONBLOCK);
  put(fd, 3);
  put(fd, 4);
  want_get(fd, 12, "after initval 5 and writes of 3 and 4");
  want_eagain_read(fd, "at zero");
  put(fd, 1);
  want_get(fd, 1, "after a write of 1");
  close(fd);
  ok();
}

// EFD_SEMAPHORE: each read returns 1 and decrements, until zero.
static void semaphore(void) {
  int fd = efd(3, EFD_NONBLOCK | EFD_SEMAPHORE);
  for (int i = 0; i < 3; i++) want_get(fd, 1, "semaphore read");
  want_eagain_read(fd, "semaphore at zero");
  put(fd, 2);
  want_get(fd, 1, "after a write of 2, first");
  want_get(fd, 1, "after a write of 2, second");
  want_eagain_read(fd, "semaphore at zero again");
  close(fd);
  ok();
}

// A buffer under 8 bytes: EINVAL both ways. A read of over 8: 8 bytes moved, rc 8. A write of over 8 is Linux's
// either way: kernel 5.15 moves 8 bytes (rc 8), kernel 7.3 refuses it (-1 EINVAL) and the counter is unchanged
// (MEASURED natively: kernel 5.15 in patch 0024's Evidence; pet, kernel 7.3.9, 2026-12-24).
static void sizes(void) {
  int fd = efd(0, EFD_NONBLOCK);
  uint64_t big[2] = {6, 99};
  char small[4] = {0};
  ssize_t rc = write(fd, small, 4);
  if (rc != -1 || errno != EINVAL) fail("write of 4 bytes: rc=%zd errno %d, want -1 EINVAL", rc, errno);
  rc = write(fd, big, 16);
  if (rc == -1 && errno == EINVAL) {
    want_eagain_read(fd, "after a refused write of 16 bytes");
    put(fd, 6);
  } else if (rc != 8) {
    fail("write of 16 bytes: rc=%zd (errno %d), want 8 or -1 EINVAL", rc, errno);
  }
  rc = read(fd, small, 4);
  if (rc != -1 || errno != EINVAL) fail("read of 4 bytes: rc=%zd errno %d, want -1 EINVAL", rc, errno);
  big[0] = big[1] = 0;
  rc = read(fd, big, 16);
  if (rc != 8 || big[0] != 6 || big[1] != 0)
    fail("read of 16 bytes: rc=%zd [%llu %llu], want 8 [6 0]", rc, (unsigned long long)big[0],
         (unsigned long long)big[1]);
  close(fd);
  ok();
}

// UINT64_MAX is never a value: EINVAL. The counter's maximum is UINT64_MAX - 1: a write past it is EAGAIN on a
// nonblocking fd, and the counter keeps its value. A write of 0 adds nothing (and leaves it unreadable).
static void limits(void) {
  int fd = efd(0, EFD_NONBLOCK);
  uint64_t v = UINT64_MAX;
  ssize_t rc = write(fd, &v, 8);
  if (rc != -1 || errno != EINVAL) fail("write of UINT64_MAX: rc=%zd errno %d, want -1 EINVAL", rc, errno);
  put(fd, 0);
  want_eagain_read(fd, "after a write of 0");
  put(fd, MAXCOUNT - 1);
  put(fd, 1);
  v = 1;
  rc = write(fd, &v, 8);
  if (rc != -1 || errno != EAGAIN) fail("write past the maximum: rc=%zd errno %d, want -1 EAGAIN", rc, errno);
  want_get(fd, MAXCOUNT, "at the maximum");
  put(fd, 1);
  want_get(fd, 1, "after the maximum was read");
  close(fd);
  ok();
}

// poll(): POLLOUT while below the maximum, POLLIN while above zero.
static void poll_case(void) {
  int fd = efd(0, EFD_NONBLOCK);
  short r = revents(fd, POLLIN | POLLOUT, 0);
  if (r != POLLOUT) fail("at zero: revents %#x, want POLLOUT", r);
  put(fd, 2);
  r = revents(fd, POLLIN | POLLOUT, 0);
  if (r != (POLLIN | POLLOUT)) fail("at 2: revents %#x, want POLLIN|POLLOUT", r);
  get(fd);
  r = revents(fd, POLLIN, 0);
  if (r) fail("after the read: revents %#x, want none", r);
  close(fd);
  ok();
}

// ppoll() and select() see the same.
static void ppoll_select(void) {
  int fd = efd(0, EFD_NONBLOCK);
  struct timespec ts = {0, 0};
  struct pollfd p = {fd, POLLIN, 0};
  fd_set rd;
  struct timeval tv = {0, 0};
  int rc = ppoll(&p, 1, &ts, 0);
  if (rc != 0) fail("ppoll at zero: rc=%d revents %#x, want 0", rc, p.revents);
  FD_ZERO(&rd);
  FD_SET(fd, &rd);
  rc = select(fd + 1, &rd, 0, 0, &tv);
  if (rc != 0) fail("select at zero: rc=%d, want 0", rc);
  put(fd, 1);
  p.revents = 0;
  rc = ppoll(&p, 1, &ts, 0);
  if (rc != 1 || p.revents != POLLIN) fail("ppoll at 1: rc=%d revents %#x, want 1 POLLIN", rc, p.revents);
  FD_ZERO(&rd);
  FD_SET(fd, &rd);
  tv.tv_sec = 0, tv.tv_usec = 0;
  rc = select(fd + 1, &rd, 0, 0, &tv);
  if (rc != 1 || !FD_ISSET(fd, &rd)) fail("select at 1: rc=%d, want 1 with the fd set", rc);
  close(fd);
  ok();
}

static int epwait(int ep, int timeout, struct epoll_event *ev) {
  int rc = epoll_wait(ep, ev, 1, timeout);
  if (rc == -1) fail("epoll_wait (errno %d %s)", errno, strerror(errno));
  return rc;
}

// epoll, level-triggered: EPOLLIN with the guest's data while the counter is above zero, none after the read;
// EPOLLOUT asked for alone is there at once.
static void epoll_level(void) {
  int fd = efd(0, EFD_NONBLOCK | EFD_CLOEXEC), ep;
  struct epoll_event ev = {.events = EPOLLIN, .data.u64 = 0x1234567890abcdefull};
  must((ep = epoll_create1(EPOLL_CLOEXEC)) != -1, "epoll_create1");
  must(!epoll_ctl(ep, EPOLL_CTL_ADD, fd, &ev), "epoll_ctl ADD");
  if (epwait(ep, 0, &ev)) fail("at zero: an event %#x, want none", ev.events);
  put(fd, 9);
  if (epwait(ep, 1000, &ev) != 1 || ev.events != EPOLLIN || ev.data.u64 != 0x1234567890abcdefull)
    fail("after a write: events %#x data %#llx, want EPOLLIN and the data", ev.events,
         (unsigned long long)ev.data.u64);
  if (epwait(ep, 0, &ev) != 1) fail("level-triggered: the event is gone before the read");
  want_get(fd, 9, "read");
  if (epwait(ep, 0, &ev)) fail("after the read: an event %#x, want none", ev.events);
  ev.events = EPOLLOUT;
  must(!epoll_ctl(ep, EPOLL_CTL_MOD, fd, &ev), "epoll_ctl MOD EPOLLOUT");
  if (epwait(ep, 0, &ev) != 1 || ev.events != EPOLLOUT) fail("EPOLLOUT: events %#x, want EPOLLOUT", ev.events);
  close(ep);
  close(fd);
  ok();
}

// epoll, edge-triggered (as libuv and Bun register it): each write is a new edge, even while the counter is already
// above zero; with no write since the last wait, none.
static void epoll_edge(void) {
  int fd = efd(0, EFD_NONBLOCK), ep;
  struct epoll_event ev = {.events = EPOLLIN | EPOLLET, .data.u64 = 7};
  must((ep = epoll_create1(0)) != -1, "epoll_create1");
  must(!epoll_ctl(ep, EPOLL_CTL_ADD, fd, &ev), "epoll_ctl ADD");
  put(fd, 1);
  if (epwait(ep, 1000, &ev) != 1 || ev.events != EPOLLIN) fail("first write: events %#x, want EPOLLIN", ev.events);
  if (epwait(ep, 0, &ev)) fail("no new write: an event %#x, want none", ev.events);
  put(fd, 1);
  if (epwait(ep, 1000, &ev) != 1 || ev.events != EPOLLIN)
    fail("a second write while above zero: events %#x, want EPOLLIN", ev.events);
  want_get(fd, 2, "read");
  close(ep);
  close(fd);
  ok();
}

static int g_wfd;
static uint64_t g_wval;
static void *writer(void *arg) {
  usleep(200000);
  put(g_wfd, g_wval);
  return arg;
}

// A blocking read at zero waits for a write from another thread, then returns its value; a blocking epoll_wait
// does the same.
static void block_read(void) {
  pthread_t th;
  struct timespec t0;
  g_wfd = efd(0, 0);
  g_wval = 42;
  clock_gettime(CLOCK_MONOTONIC, &t0);
  if (pthread_create(&th, 0, writer, 0)) fail("pthread_create");
  want_get(g_wfd, 42, "the blocked read");
  long ms = ms_since(&t0);
  pthread_join(th, 0);
  if (ms < 150) fail("the read returned after %ld ms, before the write (want about 200)", ms);
  int ep;
  struct epoll_event ev = {.events = EPOLLIN, .data.u64 = 3};
  must((ep = epoll_create1(0)) != -1, "epoll_create1");
  must(!epoll_ctl(ep, EPOLL_CTL_ADD, g_wfd, &ev), "epoll_ctl ADD");
  g_wval = 5;
  if (pthread_create(&th, 0, writer, 0)) fail("pthread_create");
  if (epwait(ep, 5000, &ev) != 1 || ev.events != EPOLLIN) fail("blocking epoll_wait: events %#x, want EPOLLIN", ev.events);
  pthread_join(th, 0);
  want_get(g_wfd, 5, "after epoll_wait");
  close(ep);
  close(g_wfd);
  ok();
}

// EFD_SEMAPHORE: a blocking read at zero waits for a write, then returns 1 and leaves the rest.
static void semaphore_block(void) {
  pthread_t th;
  struct timespec t0;
  g_wfd = efd(0, EFD_SEMAPHORE);
  g_wval = 3;
  clock_gettime(CLOCK_MONOTONIC, &t0);
  if (pthread_create(&th, 0, writer, 0)) fail("pthread_create");
  want_get(g_wfd, 1, "the blocked semaphore read");
  long ms = ms_since(&t0);
  pthread_join(th, 0);
  if (ms < 150) fail("the read returned after %ld ms, before the write (want about 200)", ms);
  want_get(g_wfd, 1, "the second semaphore read");
  want_get(g_wfd, 1, "the third semaphore read");
  must(!fcntl(g_wfd, F_SETFL, O_NONBLOCK), "F_SETFL O_NONBLOCK");
  want_eagain_read(g_wfd, "after three reads of a write of 3");
  close(g_wfd);
  ok();
}

static uint64_t g_rval;
static void *reader(void *arg) {
  usleep(200000);
  g_rval = get(g_wfd);
  return arg;
}

// A blocking write that would pass the maximum waits until a read makes room, then adds its value.
static void block_write(void) {
  pthread_t th;
  struct timespec t0;
  g_wfd = efd(0, 0);
  put(g_wfd, MAXCOUNT);
  g_rval = 0;
  clock_gettime(CLOCK_MONOTONIC, &t0);
  if (pthread_create(&th, 0, reader, 0)) fail("pthread_create");
  put(g_wfd, 1);
  long ms = ms_since(&t0);
  pthread_join(th, 0);
  if (ms < 150) fail("the write returned after %ld ms, before the read (want about 200)", ms);
  if (g_rval != MAXCOUNT) fail("the read that made room got %llu, want the maximum", (unsigned long long)g_rval);
  want_get(g_wfd, 1, "the blocked write's value");
  close(g_wfd);
  ok();
}

static volatile sig_atomic_t g_alrm;
static void on_alrm(int sig) { (void)sig; g_alrm++; }

// A blocking read at zero, interrupted by a signal whose handler has no SA_RESTART: -1 EINTR.
static void block_eintr(void) {
  struct sigaction sa = {0};
  struct itimerval it = {{0, 0}, {0, 200000}};
  uint64_t v;
  int fd = efd(0, 0);
  sa.sa_handler = on_alrm;
  must(!sigaction(SIGALRM, &sa, 0), "sigaction");
  g_alrm = 0;
  must(!setitimer(ITIMER_REAL, &it, 0), "setitimer");
  ssize_t rc = read(fd, &v, 8);
  int e = errno;
  signal(SIGALRM, SIG_DFL);
  if (rc != -1 || e != EINTR || g_alrm != 1)
    fail("read rc=%zd errno %d %s, handler ran %d times, want -1 EINTR and 1", rc, e, strerror(e), (int)g_alrm);
  close(fd);
  ok();
}

static pthread_t g_main;
static void *kicker(void *arg) {
  usleep(100000);
  pthread_kill(g_main, SIGALRM);
  usleep(200000);
  put(g_wfd, 7);
  return arg;
}

// A blocking read at zero, interrupted by a signal whose handler has SA_RESTART: the handler runs and the read goes on
// waiting, then returns what a write gave it later.
static void block_restart(void) {
  struct sigaction sa = {0};
  struct timespec t0;
  pthread_t th;
  sa.sa_handler = on_alrm;
  sa.sa_flags = SA_RESTART;
  must(!sigaction(SIGALRM, &sa, 0), "sigaction");
  g_alrm = 0;
  g_wfd = efd(0, 0);
  g_main = pthread_self();
  clock_gettime(CLOCK_MONOTONIC, &t0);
  if (pthread_create(&th, 0, kicker, 0)) fail("pthread_create");
  want_get(g_wfd, 7, "the restarted read");
  long ms = ms_since(&t0);
  pthread_join(th, 0);
  signal(SIGALRM, SIG_DFL);
  if (g_alrm != 1) fail("the handler ran %d times, want 1", (int)g_alrm);
  if (ms < 250) fail("the read returned after %ld ms, before the write (want about 300)", ms);
  close(g_wfd);
  ok();
}

// fcntl(F_SETFL) turns O_NONBLOCK on and off after the fact.
static void setfl(void) {
  int fd = efd(0, 0);
  must(!fcntl(fd, F_SETFL, O_NONBLOCK), "F_SETFL O_NONBLOCK");
  want_eagain_read(fd, "after F_SETFL O_NONBLOCK");
  must(!fcntl(fd, F_SETFL, 0), "F_SETFL 0");
  g_wfd = fd;
  g_wval = 8;
  pthread_t th;
  if (pthread_create(&th, 0, writer, 0)) fail("pthread_create");
  want_get(fd, 8, "blocking again after F_SETFL 0");
  pthread_join(th, 0);
  close(fd);
  ok();
}

// dup() and dup2() share the counter; closing one leaves the other working.
static void dup_case(void) {
  int fd = efd(0, EFD_NONBLOCK), d, d2 = 100;
  must((d = dup(fd)) != -1, "dup");
  must(dup2(fd, d2) == d2, "dup2");
  put(d, 4);
  put(d2, 1);
  want_get(fd, 5, "read through the original");
  put(fd, 2);
  close(fd);
  want_get(d, 2, "read through the dup after the original's close");
  put(d2, 3);
  want_get(d, 3, "read through the dup of what dup2 wrote");
  close(d);
  close(d2);
  ok();
}

// fork(): the child and the parent share one counter. What the parent wrote before the fork the child reads (and the
// parent then finds zero); what the child writes the parent reads.
static void fork_case(void) {
  int fd = efd(0, EFD_NONBLOCK), st;
  pid_t pid;
  put(fd, 5);
  must((pid = fork()) != -1, "fork");
  if (!pid) {
    uint64_t v = 0;
    if (read(fd, &v, 8) != 8 || v != 5) _exit(2);
    v = 9;
    if (write(fd, &v, 8) != 8) _exit(3);
    _exit(0);
  }
  must(waitpid(pid, &st, 0) == pid, "waitpid");
  if (!WIFEXITED(st) || WEXITSTATUS(st)) fail("the child exited %#x (2: read, 3: write)", st);
  want_get(fd, 9, "what the child wrote");
  want_eagain_read(fd, "after the child's value");
  close(fd);
  ok();
}

static const char *g_self;

// In the program execve() started: a (EFD_CLOEXEC) is gone, b is open, not close-on-exec, and still the eventfd.
static int exec_child(int a, int b) {
  uint64_t v = 0;
  if (fcntl(a, F_GETFD) != -1 || errno != EBADF) return 2;
  if (fcntl(b, F_GETFD) != 0) return 3;
  if (read(b, &v, 8) != 8 || v != 11) return 5;
  v = 12;
  if (write(b, &v, 8) != 8) return 6;
  return 0;
}

// execve(): an EFD_CLOEXEC eventfd is closed, another one stays, with its counter, and still counts.
static void exec_cloexec(void) {
  int a = efd(0, EFD_CLOEXEC), b = efd(0, EFD_NONBLOCK), st;
  char sa[16], sb[16];
  pid_t pid;
  put(b, 11);
  snprintf(sa, sizeof(sa), "%d", a);
  snprintf(sb, sizeof(sb), "%d", b);
  must((pid = fork()) != -1, "fork");
  if (!pid) {
    execl(g_self, g_self, "exec-child", sa, sb, (char *)0);
    _exit(4);
  }
  must(waitpid(pid, &st, 0) == pid, "waitpid");
  if (!WIFEXITED(st) || WEXITSTATUS(st))
    fail("the exec'd child exited %#x (2: the EFD_CLOEXEC fd is still open, 3: the other is gone or close-on-exec, "
         "5: its read, 6: its write, 4: the exec)", st);
  want_get(b, 12, "what the exec'd child wrote");
  close(a);
  close(b);
  ok();
}

#define NTHREADS 4
#define NWRITES 2000
static int g_tfd;
static void *adder(void *arg) {
  for (int i = 0; i < NWRITES; i++) put(g_tfd, 1);
  return arg;
}

// Several threads write 1 at once while the main thread reads: no write lost or counted twice.
static void threads(void) {
  pthread_t th[NTHREADS];
  uint64_t sum = 0, v;
  g_tfd = efd(0, EFD_NONBLOCK);
  for (int i = 0; i < NTHREADS; i++)
    if (pthread_create(th + i, 0, adder, 0)) fail("pthread_create");
  struct timespec t0;
  clock_gettime(CLOCK_MONOTONIC, &t0);
  while (sum < NTHREADS * NWRITES && ms_since(&t0) < 60000) {
    if (read(g_tfd, &v, 8) == 8) sum += v;
    else if (errno == EAGAIN) revents(g_tfd, POLLIN, 100);
    else fail("read (errno %d %s)", errno, strerror(errno));
  }
  for (int i = 0; i < NTHREADS; i++) pthread_join(th[i], 0);
  if (read(g_tfd, &v, 8) == 8) sum += v;
  if (sum != NTHREADS * NWRITES) fail("read %llu in all, want %d", (unsigned long long)sum, NTHREADS * NWRITES);
  close(g_tfd);
  ok();
}

static int g_bfd, g_bready[2];
static volatile int g_bdone;
static ssize_t g_brc;
static int g_berr;
static uint64_t g_bval;
static void *blocked_reader(void *arg) {
  uint64_t v = 0;
  char c = 'r';
  if (write(g_bready[1], &c, 1) != 1) fail("write to the ready pipe (errno %d %s)", errno, strerror(errno));
  g_brc = read(g_bfd, &v, 8);
  g_berr = errno;
  g_bval = v;
  __atomic_store_n(&g_bdone, 1, __ATOMIC_SEQ_CST);
  return arg;
}

// A read blocked on fd while another thread closes fd and puts a pipe at its number (close then pipe, or dup2 onto
// it), with bytes in the pipe, then writes 5 through a dup: Linux's read goes on with the eventfd it started on and
// returns 5; it never reads the pipe. The reader says it is about to read through a pipe, and the main thread waits
// for that (10 s at most) and then 200 ms more before it changes the number: what is left to timing is only that the
// reader gets from its write() into the read() within those 200 ms. If it did not, the case fails (the read sees the
// pipe, or EBADF); it never passes wrongly.
static void reuse(int by_dup2) {
  int fd, d, p[2];
  char c;
  pthread_t th;
  struct timespec t0;
  struct pollfd rp;
  must(!pipe(g_bready), "pipe (ready)");
  fd = efd(0, 0);
  must((d = dup(fd)) != -1, "dup");
  g_bfd = fd;
  g_bdone = 0;
  if (pthread_create(&th, 0, blocked_reader, 0)) fail("pthread_create");
  rp.fd = g_bready[0];
  rp.events = POLLIN;
  rp.revents = 0;
  if (poll(&rp, 1, 10000) != 1 || read(g_bready[0], &c, 1) != 1) fail("the reader did not start in 10 s");
  usleep(200000);
  if (by_dup2) {
    must(!pipe(p), "pipe");
    must(dup2(p[0], fd) == fd, "dup2 of the pipe onto the blocked fd");
  } else {
    must(!close(fd), "close of the blocked fd");
    must(!pipe(p), "pipe");
    if (p[0] != fd) must(dup2(p[0], fd) == fd, "dup2 of the pipe onto the closed fd");
  }
  if (p[0] != fd) close(p[0]);
  must(write(p[1], "PIPEDATA", 8) == 8, "write to the pipe");
  if (__atomic_load_n(&g_bdone, __ATOMIC_SEQ_CST)) fail("the read returned before the write through the dup");
  put(d, 5);
  clock_gettime(CLOCK_MONOTONIC, &t0);
  while (!__atomic_load_n(&g_bdone, __ATOMIC_SEQ_CST) && ms_since(&t0) < 10000) usleep(10000);
  if (!__atomic_load_n(&g_bdone, __ATOMIC_SEQ_CST)) fail("the blocked read did not return in 10 s");
  pthread_join(th, 0);
  if (g_brc != 8 || g_bval != 5)
    fail("the blocked read: rc=%zd value %#llx (errno %d %s), want 8 and 5 (%#llx is the pipe's bytes)", g_brc,
         (unsigned long long)g_bval, g_berr, strerror(g_berr), 0x4154414445504950ull);
  close(fd);
  close(d);
  close(p[1]);
  close(g_bready[0]);
  close(g_bready[1]);
  ok();
}

static void maxpoll(void) {
  int fd = efd(0, EFD_NONBLOCK);
  put(fd, MAXCOUNT);
  printf("maxpoll: revents %#x at the maximum (POLLIN %#x, POLLOUT %#x)\n", revents(fd, POLLIN | POLLOUT, 0), POLLIN,
         POLLOUT);
}

static void write16(void) {
  int fd = efd(0, EFD_NONBLOCK);
  uint64_t big[2] = {6, 99};
  ssize_t rc = write(fd, big, 16);
  if (rc == -1 && errno == EINVAL) printf("write16: EINVAL\n");
  else if (rc == -1) printf("write16: -1 errno %d\n", errno);
  else printf("write16: %zd\n", rc);
}

int main(int argc, char *argv[]) {
  static const struct { const char *name; void (*fn)(void); } cases[] = {
    {"create", create}, {"counter", counter}, {"semaphore", semaphore}, {"sizes", sizes}, {"limits", limits},
    {"poll", poll_case}, {"ppoll-select", ppoll_select}, {"epoll-level", epoll_level}, {"epoll-edge", epoll_edge},
    {"block-read", block_read}, {"semaphore-block", semaphore_block}, {"block-write", block_write},
    {"block-eintr", block_eintr}, {"block-restart", block_restart}, {"setfl", setfl}, {"dup", dup_case},
    {"fork", fork_case}, {"exec-cloexec", exec_cloexec}, {"threads", threads},
  };
  g_self = argv[0];
  if (argc == 4 && !strcmp(argv[1], "exec-child")) return exec_child(atoi(argv[2]), atoi(argv[3]));
  g_case = "maxpoll";
  if (argc > 1 && !strcmp(argv[1], "maxpoll")) return maxpoll(), 0;
  g_case = "write16";
  if (argc > 1 && !strcmp(argv[1], "write16")) return write16(), 0;
  if (argc > 1 && !strcmp(argv[1], "reuse")) {
    g_case = "reuse-close";
    reuse(0);
    g_case = "reuse-dup2";
    reuse(1);
    printf("reuse: all ok\n");
    return 0;
  }
  for (size_t i = 0; i < sizeof(cases) / sizeof(*cases); i++) {
    g_case = cases[i].name;
    cases[i].fn();
  }
  printf("eventfd: all ok\n");
  return 0;
}
