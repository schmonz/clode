// futexkill.c: a process killed while its threads wait for futexes, or are in a futex call, takes nothing from the others of
// its family; a wake leaves the waiters of another process alone if the memory is private; and with memory that two processes
// share, whoever waits in one goes on when the other has changed the word. Each case prints a line that ends in 1 when right.
// The program ends itself with SIGKILL if a child hangs, since then exit() may hang too. (Patch 0057.)
#define _GNU_SOURCE
#include <errno.h>
#include <linux/futex.h>
#include <pthread.h>
#include <semaphore.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/mman.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
enum { KILLS = 100, WAITERS = 60, ROUNDS = 3 };
static int words[2 * WAITERS + 1], turn;
static pthread_mutex_t mu = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t cv = PTHREAD_COND_INITIALIZER;
static struct Shared {
  int word, ready;
  long count;
  sem_t sem;
  pthread_mutex_t mu;
} *shared;
static double now(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec + t.tv_nsec / 1e9;
}
static long futex(int *word, int op, int val, struct timespec *time) {
  return syscall(SYS_futex, word, op, val, time, 0, FUTEX_BITSET_MATCH_ANY);
}
static int say(const char *what, int right) {
  printf("%s: %d\n", what, right);
  fflush(stdout);
  return right;
}
// waits for a child for up to 10 s, and tells if it ended with 0
static int ended(int pid) {
  if (pid <= 0) return 0;
  int st = 0, got = 0;
  double start = now();
  while (!(got = waitpid(pid, &st, WNOHANG)) && now() - start < 10) usleep(200);
  if (got) return got == pid && !st;
  kill(pid, SIGKILL);
  waitpid(pid, 0, 0);
  return 0;
}
// a child waits to be killed, but not for ever
static void nap(void) {
  alarm(30);
  for (;;) pause();
}
static void hung(const char *what) {
  say(what, 0);
  kill(getpid(), SIGKILL);
}
static void *taketurns(void *arg) {
  for (long me = (long)arg;;) {
    pthread_mutex_lock(&mu);
    while (turn != me) pthread_cond_wait(&cv, &mu);
    turn = (me + 1) % 4;
    pthread_cond_broadcast(&cv);
    pthread_mutex_unlock(&mu);
  }
}
static void *waiter(void *arg) {
  __atomic_add_fetch(&shared->ready, 1, __ATOMIC_SEQ_CST);
  for (;;) futex(arg, FUTEX_WAIT, 0, 0);
}
// up to KILLS children, or as many as a slow host makes in a second
static int killbusy(void) {
  const char *what = "children killed in futex calls, and a new one ends";
  int i, pid;
  pthread_t th;
  double start = now();
  for (i = 0; i < KILLS && now() - start < 1; i++) {
    if (!(pid = fork())) {
      for (long k = 0; k < 4; k++) pthread_create(&th, 0, taketurns, (void *)k);
      nap();
    }
    if (pid < 0) return say(what, 0);
    usleep(3000 + i * 37 % 2000);
    kill(pid, SIGKILL);
    waitpid(pid, 0, 0);
    if (!(pid = fork())) _exit(0);
    if (pid < 0) return say(what, 0);
    if (!ended(pid)) {
      fprintf(stderr, "a child hung after %d kills\n", i + 1);
      hung(what);
    }
  }
  fprintf(stderr, "%d kills, %.3f s\n", i, now() - start);
  return say(what, 1);
}
static int killwaiting(void) {
  int i, k, pid;
  pthread_t th;
  double start;
  struct timespec ms = {0, 1000000};
  for (i = 0; i < 2; i++) {
    shared->ready = 0;
    if (!(pid = fork())) {
      for (k = 0; k < WAITERS; k++) pthread_create(&th, 0, waiter, &words[1 + i * WAITERS + k]);
      nap();
    }
    if (pid < 0) return say("children killed while 120 threads wait, and a wait times out", 0);
    start = now();
    while (__atomic_load_n(&shared->ready, __ATOMIC_SEQ_CST) < WAITERS && now() - start < 10) usleep(1000);
    usleep(50000);
    kill(pid, SIGKILL);
    waitpid(pid, 0, 0);
  }
  errno = 0;
  futex(&words[0], FUTEX_WAIT, 0, &ms);
  if (errno != ETIMEDOUT) perror("the wait");
  return say("children killed while 120 threads wait, and a wait times out", errno == ETIMEDOUT);
}
static int wakeother(void) {
  int woke, pid;
  struct timespec most = {5, 0};
  shared->ready = 0;
  if (!(pid = fork())) {
    shared->ready = 1;
    _exit(futex(&words[0], FUTEX_WAIT_PRIVATE, 0, &most) != -1);
  }
  if (pid < 0) return say("a wake of private memory wakes nobody in a child", 0);
  while (!__atomic_load_n(&shared->ready, __ATOMIC_SEQ_CST)) usleep(1000);
  usleep(100000);
  woke = futex(&words[0], FUTEX_WAKE_PRIVATE, 1, 0);
  kill(pid, SIGKILL);
  waitpid(pid, 0, 0);
  return say("a wake of private memory wakes nobody in a child", woke == 0);
}
// the parent changes the word, then wakes. a wait with a time limit has 20 s, much more than ended() allows
static int changed(const char *what, int op, int limit) {
  int i, pid, right = 1;
  double start, most = 0;
  for (i = 0; i < ROUNDS && right; i++) {
    shared->word = shared->ready = 0;
    if (!(pid = fork())) {
      struct timespec t = {0, 0};
      if (op != FUTEX_WAIT) clock_gettime(op & FUTEX_CLOCK_REALTIME ? CLOCK_REALTIME : CLOCK_MONOTONIC, &t);
      t.tv_sec += 20;
      __atomic_store_n(&shared->ready, 1, __ATOMIC_SEQ_CST);
      while (!__atomic_load_n(&shared->word, __ATOMIC_SEQ_CST))
        if (futex(&shared->word, op, 0, limit ? &t : 0) == -1 && errno != EAGAIN && errno != EINTR) _exit(1);
      _exit(0);
    }
    if (pid < 0) return say(what, 0);
    while (!__atomic_load_n(&shared->ready, __ATOMIC_SEQ_CST)) usleep(1000);
    usleep(20000 + i * 17000);
    __atomic_store_n(&shared->word, 1, __ATOMIC_SEQ_CST);
    start = now();
    futex(&shared->word, FUTEX_WAKE, 1, 0);
    right = ended(pid);
    if (now() - start > most) most = now() - start;
  }
  fprintf(stderr, "%s: at most %.3f s\n", what, most);
  return say(what, right);
}
// two processes add to a count under a mutex, or a semaphore, that they share
static int together(const char *what, int sem) {
  int i, k, pid[2], right = 1;
  enum { TIMES = 20 };
  shared->count = 0;
  for (k = 0; k < 2; k++) {
    if (!(pid[k] = fork())) {
      for (i = 0; i < TIMES; i++) {
        sem ? sem_wait(&shared->sem) : pthread_mutex_lock(&shared->mu);
        long was = shared->count;
        usleep(500);
        shared->count = was + 1;
        sem ? sem_post(&shared->sem) : pthread_mutex_unlock(&shared->mu);
      }
      _exit(0);
    }
    if (pid[k] < 0) {
      for (int j = 0; j < k; j++) ended(pid[j]);
      return say(what, 0);
    }
  }
  for (k = 0; k < 2; k++) right &= ended(pid[k]);
  return say(what, right && shared->count == 2 * TIMES);
}
int main(int argc, char **argv) {
  int right;
  pthread_mutexattr_t attr;
  shared = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
  pthread_mutexattr_init(&attr);
  pthread_mutexattr_setpshared(&attr, PTHREAD_PROCESS_SHARED);
  pthread_mutex_init(&shared->mu, &attr);
  sem_init(&shared->sem, 1, 1);
  if (argc > 1) return !killbusy();  // only that one
  right = wakeother();
  right &= changed("a shared word, FUTEX_WAIT", FUTEX_WAIT, 0);
  right &= changed("a shared word, FUTEX_WAIT with a time limit", FUTEX_WAIT, 1);
  right &= changed("a shared word, FUTEX_WAIT_BITSET", FUTEX_WAIT_BITSET, 0);
  right &= changed("a shared word, FUTEX_WAIT_BITSET with a deadline", FUTEX_WAIT_BITSET, 1);
  right &= changed("a shared word, FUTEX_WAIT_BITSET with a realtime deadline",
                   FUTEX_WAIT_BITSET | FUTEX_CLOCK_REALTIME, 1);
  right &= together("a shared mutex", 0);
  right &= together("a shared semaphore", 1);
  right &= killwaiting();
  right &= killbusy();
  return !right;
}
