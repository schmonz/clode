// handmask.c: a signal handler that runs while its thread is in a blocking call must itself be able to wait for a
// signal. Thread A blocks in a call (each case below); the main thread sends it SIGUSR1 (tgkill); A's SIGUSR1 handler
// (no SA_RESTART, sa_mask holding SIGUSR2) marks that it runs and waits in sigsuspend() with a mask that lets only
// SIGUSR2 through; the main thread then sends A SIGUSR2, whose handler marks it. Linux: the sigsuspend returns, the
// SIGUSR1 handler returns, and the call ends with EINTR (nanosleep, read and the polls) at once. This is the
// suspend/resume handshake JavaScriptCore runs on a thread it stops for a collection, measured in Claude Code under
// Blink: the stopped thread was in epoll_pwait2. For each case "<call>: ok", or "<call>: FAIL ..." and exit 1 at the
// first case that fails (a thread that never wakes is reported after 3 s, not waited for). The last line is
// "handmask: all ok". A number argument runs that case alone. Built static; it must print the same natively on Linux.
#define _GNU_SOURCE
#include <errno.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/epoll.h>
#include <sys/select.h>
#include <sys/syscall.h>
#include <time.h>
#include <unistd.h>

static volatile sig_atomic_t in_usr1, got_usr2, out_usr1;
static volatile int a_tid, a_done, a_rc, a_errno;
static int g_case;
static int pipefd[2], epfd;
static const char *const kNames[] = {"epoll_wait", "epoll_pwait", "ppoll", "poll", "pselect6", "select",
                                     "nanosleep", "read", "sigsuspend"};
#define NCASES (int)(sizeof(kNames) / sizeof(kNames[0]))

static void on_usr2(int s) { (void)s; got_usr2 = 1; }
static void on_usr1(int s) {
  (void)s;
  sigset_t only2;
  sigfillset(&only2);
  sigdelset(&only2, SIGUSR2);
  in_usr1 = 1;
  while (!got_usr2) sigsuspend(&only2);
  out_usr1 = 1;
}

static void *thread_a(void *arg) {
  (void)arg;
  struct epoll_event ev;
  struct timespec ts = {10, 0};
  struct timeval tv = {10, 0};
  struct pollfd pfd = {pipefd[0], POLLIN, 0};
  sigset_t none, cur;
  fd_set rd;
  char c;
  int rc = 0;
  sigemptyset(&none);
  pthread_sigmask(SIG_SETMASK, 0, &cur);
  a_tid = syscall(SYS_gettid);
  switch (g_case) {
    case 0: rc = epoll_wait(epfd, &ev, 1, 10000); break;
    case 1: rc = epoll_pwait(epfd, &ev, 1, 10000, &cur); break;
    case 2: rc = ppoll(&pfd, 1, &ts, &cur); break;
    case 3: rc = poll(&pfd, 1, 10000); break;
    case 4: FD_ZERO(&rd); FD_SET(pipefd[0], &rd); rc = pselect(pipefd[0] + 1, &rd, 0, 0, &ts, &cur); break;
    case 5: FD_ZERO(&rd); FD_SET(pipefd[0], &rd); rc = select(pipefd[0] + 1, &rd, 0, 0, &tv); break;
    case 6: rc = nanosleep(&ts, 0); break;
    case 7: rc = read(pipefd[0], &c, 1); break;
    case 8: rc = sigsuspend(&none); break;
  }
  a_errno = errno;
  a_rc = rc;
  a_done = 1;
  return 0;
}

static int waitfor(volatile sig_atomic_t *flag, int ms) {
  for (int i = 0; i < ms && !*flag; i++) usleep(1000);
  return *flag;
}

int main(int argc, char **argv) {
  int first = argc > 1 ? atoi(argv[1]) : 0, last = argc > 1 ? first + 1 : NCASES;
  struct sigaction sa;
  memset(&sa, 0, sizeof(sa));
  sa.sa_handler = on_usr1;
  sigaddset(&sa.sa_mask, SIGUSR2);
  sigaction(SIGUSR1, &sa, 0);
  memset(&sa, 0, sizeof(sa));
  sa.sa_handler = on_usr2;
  sigaction(SIGUSR2, &sa, 0);
  if (pipe(pipefd) || (epfd = epoll_create1(0)) == -1) { printf("setup: FAIL %s\n", strerror(errno)); return 1; }
  struct epoll_event ev = {EPOLLIN, {0}};
  epoll_ctl(epfd, EPOLL_CTL_ADD, pipefd[0], &ev);
  for (g_case = first; g_case < last; g_case++) {
    pthread_t a;
    in_usr1 = got_usr2 = out_usr1 = 0;
    a_tid = a_done = 0;
    pthread_create(&a, 0, thread_a, 0);
    while (!a_tid) usleep(1000);
    usleep(100000);  // A is in its call
    syscall(SYS_tgkill, getpid(), a_tid, SIGUSR1);
    if (!waitfor(&in_usr1, 3000)) { printf("%s: FAIL the SIGUSR1 handler did not run in 3 s\n", kNames[g_case]); return 1; }
    usleep(50000);  // the handler is in its sigsuspend
    syscall(SYS_tgkill, getpid(), a_tid, SIGUSR2);
    if (!waitfor(&got_usr2, 3000)) {
      printf("%s: FAIL the handler's sigsuspend was not woken by SIGUSR2 in 3 s\n", kNames[g_case]);
      fflush(stdout);
      _exit(1);
    }
    if (!waitfor(&out_usr1, 3000) || !waitfor((volatile sig_atomic_t *)&a_done, 3000)) {
      printf("%s: FAIL the call did not end in 3 s after its handler was woken\n", kNames[g_case]);
      fflush(stdout);
      _exit(1);
    }
    pthread_join(a, 0);
    if (a_rc != -1 || a_errno != EINTR) {
      printf("%s: FAIL the call returned %d (errno %d), want -1 EINTR\n", kNames[g_case], a_rc, a_errno);
      return 1;
    }
    printf("%s: ok\n", kNames[g_case]);
  }
  if (argc < 2) printf("handmask: all ok\n");
  return 0;
}
