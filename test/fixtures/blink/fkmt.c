// fkmt.c: a child of a program with threads runs, and ends, whatever the other threads were doing at the fork: sleeping and
// waking, or in a system call that takes one of Blink's locks. By fork() and by posix_spawn(). Each case prints a line that
// ends in 1 when right; the program exits 1 if one is wrong. (Patch 0056.)
#define _GNU_SOURCE
#include <signal.h>
#include <pthread.h>
#include <spawn.h>
#include <stdio.h>
#include <sys/mman.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
enum { THREADS = 4, FORKS = 100 };
extern char **environ;
static char *self;
static volatile int quit;
static volatile sig_atomic_t child, hung;
static double now(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec + t.tv_nsec / 1e9;
}
static void calls(void) { munmap(mmap(0, 65536, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0), 65536); }
static void *sleeper(void *arg) {
  while (!quit) usleep(1000);
  return 0;
}
static void *mapper(void *arg) {
  while (!quit) calls();
  return 0;
}
static void toolong(int sig) {
  hung = 1;
  if (child > 0) kill(child, SIGKILL);  // it doesn't get to any other signal
}
// up to FORKS children one after the other, or as many as a slow host makes in half a second, until one takes over 10 s
static int test(const char *what, void *thread(void *), int spawn) {
  int i, st, failed = 0;
  double start;
  pthread_t th[THREADS];
  quit = 0;
  for (i = 0; i < THREADS; i++) pthread_create(&th[i], 0, thread, 0);
  usleep(20000);
  start = now();
  for (i = 0; i < FORKS && !hung && now() - start < .5; i++) {
    int pid;
    if (spawn) {
      char *args[] = {self, "child", 0};
      if (posix_spawn(&pid, self, 0, 0, args, environ)) {
        printf("%s: posix_spawn failed\n", what);
        failed = 1;
        break;
      }
    } else if (!(pid = fork())) {
      calls();
      _exit(7);
    }
    if (pid < 0) {
      printf("%s: fork failed\n", what);
      failed = 1;
      break;
    }
    child = pid;
    alarm(10);
    while (waitpid(pid, &st, 0) == -1) {
    }
    alarm(0);
    child = 0;
    if (!hung && !(WIFEXITED(st) && WEXITSTATUS(st) == 7)) return printf("%s: child %d ended with %#x\n", what, i + 1, st), 0;
  }
  fprintf(stderr, "%s: %d children, %.3f s%s\n", what, i, now() - start, hung ? ", the last one hung" : "");
  quit = 1;
  printf("%s: %d\n", what, !hung && !failed);
  fflush(stdout);
  if (hung) _exit(1);
  for (i = 0; i < THREADS; i++) pthread_join(th[i], 0);
  return !hung && !failed;
}
int main(int argc, char **argv) {
  if (argc > 1) return calls(), 7;
  self = argv[0];
  signal(SIGALRM, toolong);
  int right = test("fork while threads sleep and wake", sleeper, 0);
  right &= test("posix_spawn while threads sleep and wake", sleeper, 1);
  right &= test("fork while threads map memory", mapper, 0);
  right &= test("posix_spawn while threads map memory", mapper, 1);
  return !right;
}
