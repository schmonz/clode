// lockholder.c: a locked instruction whose operand isn't aligned, against processes that stop or die in the middle of
// one. x86 loses no update to a process that's stopped, and waits for no process that's dead. Each case prints a line that
// ends in 1 when right; the program exits 1 if one is wrong. (Patch 0047.)   lockholder [CASE...]
//   stopped   a child that its parent stops, and which it starts again after an instruction of its own
//   group     a child that's stopped by one of its process group, and started again 1.5 s later. a timer runs at 10 kHz
//   child, sibling, grandchild   one that's killed and that nobody has waited for. its parent, sibling, or grandparent goes on
//   bystander a process that needs none of the locks has one that's stopped in the middle in its family. it stops another
//             child, and dup2()s over every descriptor Blink may have for itself, and has to wait for neither
//   fds       as child and stopped, but the processes first close and reuse every descriptor there is
#define _GNU_SOURCE
#include <fcntl.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/syscall.h>
#include <sys/time.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
typedef uint64_t u64;
static int bad;
static struct Shared {
  char pad;
  volatile u64 word __attribute__((packed));  // off by one
  volatile u64 count, quit, worst, pid;
} *sh;
static double now(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec + t.tv_nsec / 1e9;
}
static double inc(void) {
  double t = now();
  asm volatile("lock incq %0" : "+m"(sh->word)::"cc");
  return now() - t;
}
static void say(const char *name, int ok) {
  printf("%s: %d\n", name, ok);
  fflush(stdout);
  bad |= !ok;
}
static void spin(void) {
  while (!sh->quit) {
    asm volatile("lock incq %0" : "+m"(sh->word)::"cc");
    ++sh->count;
  }
  _exit(0);
}
static void reset(void) {
  memset(sh, 0, sizeof *sh);
}
static void onalrm(int sig) {
  (void)sig;
}
static void fdstorm(void) {
  int fd;
  syscall(436, 3, ~0u, 0);  // close_range()
  for (fd = 3; fd < 200; fd++) dup2(1, fd);
  for (fd = 3; fd < 200; fd++) close(fd);
  for (fd = 120; fd < 140; fd++) dup2(1, fd);
}
static void Stopped(const char *name, int fds) {
  int i, pid, status;
  u64 mine = 0;
  reset();
  if (fds) fdstorm();
  if (!(pid = fork())) {
    if (fds) fdstorm();
    spin();
  }
  while (!sh->count) usleep(100);
  for (i = 0; i < 300; i++) {
    usleep(300 + i * 37 % 1000);
    kill(pid, SIGSTOP);
    waitpid(pid, &status, WUNTRACED);
    inc(), mine++;
    kill(pid, SIGCONT);
  }
  sh->quit = 1;
  waitpid(pid, 0, 0);
  say(name, sh->word == sh->count + mine);
}
static void stopped(void) {
  Stopped("a stopped process loses no update", 0);
}
static void group(void) {
  struct itimerval it = {{0, 100}, {0, 100}}, off = {{0, 0}, {0, 0}};
  int i, pid, waits = 0;
  u64 mine = 0, lost = 0;
  signal(SIGALRM, onalrm);
  for (i = 0; i < 40 && waits < 2; i++) {
    reset();
    if (!(pid = fork())) {
      setpgid(0, 0);
      if (!fork()) {  // stops the group, itself included
        while (!sh->count) usleep(100);
        usleep(500 + i * 37);
        kill(0, SIGSTOP);
        _exit(0);
      }
      spin();
    }
    setpgid(pid, pid);
    while (!sh->count) usleep(100);
    usleep(20000);
    int waker = fork();
    if (!waker) {
      usleep(1500000);
      kill(-pid, SIGCONT);  // first: on a 32-bit host this store may need the very lock
      sh->quit = 1;
      _exit(0);
    }
    setitimer(ITIMER_REAL, &it, 0);
    double t = inc();
    setitimer(ITIMER_REAL, &off, 0);
    mine = 1;
    if (t > .5) waits++;
    if (t <= .5) sh->quit = 1, kill(waker, SIGKILL), kill(-pid, SIGCONT);
    while (waitpid(pid, 0, 0) == -1);
    while (waitpid(waker, 0, 0) == -1);
    lost += sh->word != sh->count + mine;
  }
  fprintf(stderr, "group: waited for a stopped process %d times in %d\n", waits, i);
  say("a process stopped for long loses no update", !lost);
}
// Kills one of the family at any moment; then `who` has to get through one instruction, at once.
static void Killed(const char *name, int kind) {
  double t, worst = 0;
  int i, a, b;
  for (i = 0; i < 40 && worst < .5; i++) {
    reset();
    if (kind == 3) fdstorm();
    if (!(a = fork())) {
      if (kind == 3) fdstorm();
      if (kind == 2) {  // the one that's killed is its child
        if (!(b = fork())) spin();
        sh->pid = b;
        for (;;) pause();
      }
      spin();
    }
    while (!sh->count) usleep(100);
    usleep(500 + i * 37);
    if (kind == 2) {
      while (!sh->pid) usleep(100);
      kill(sh->pid, SIGKILL);
    } else {
      kill(a, SIGKILL);
    }
    usleep(3000);  // it's dead, and nobody has waited for it
    if (kind == 1) {
      if (!(b = fork())) {
        t = inc();
        sh->worst = t * 1e6;
        _exit(0);
      }
      waitpid(b, 0, 0);
      t = sh->worst / 1e6;
    } else {
      t = inc();
    }
    if (t > worst) worst = t;
    if (kind == 2) kill(a, SIGKILL);
    waitpid(a, 0, 0);
  }
  fprintf(stderr, "%s: longest wait %.3f s\n", name, worst);
  say(name, worst < .5);
}
static void child(void) {
  Killed("a killed child is waited for by nobody", 0);
}
static void sibling(void) {
  Killed("a killed sibling is waited for by nobody", 1);
}
static void grandchild(void) {
  Killed("a killed grandchild is waited for by nobody", 2);
}
static void bystander(void) {
  int i, a, b, waker, waits = 0;
  double t, worst = 0;
  for (i = 0; i < 40; i++) {
    reset();
    if (!(a = fork())) {
      setpgid(0, 0);
      if (!fork()) {  // stops the group, itself included
        while (!sh->count) usleep(100);
        usleep(500 + i * 37);
        kill(0, SIGSTOP);
        _exit(0);
      }
      spin();
    }
    setpgid(a, a);
    if (!(b = fork())) {
      for (;;) pause();
    }
    if (!(waker = fork())) {  // or it might wait for ever
      usleep(700000);
      kill(-a, SIGCONT);
      _exit(0);
    }
    while (!sh->count) usleep(100);
    usleep(20000);
    t = now();
    kill(b, SIGSTOP);
    for (int fd = 120; fd < 140; fd++) dup2(1, fd);
    t = now() - t;
    if (t > worst) worst = t;
    if (t > .3) waits++;
    kill(waker, SIGKILL);
    kill(b, SIGKILL);
    kill(-a, SIGCONT);
    kill(-a, SIGKILL);
    waitpid(waker, 0, 0);
    waitpid(b, 0, 0);
    waitpid(a, 0, 0);
  }
  fprintf(stderr, "bystander: longest wait %.3f s\n", worst);
  say("a stopped process holds up nobody who needs nothing of it", !waits);
}
static void fds(void) {
  Stopped("a stopped process that reused all descriptors loses no update", 1);
  Killed("a killed process that reused all descriptors is waited for by nobody", 3);
}
int main(int argc, char **argv) {
  static const struct { const char *name; void (*f)(void); } t[] = {{"stopped", stopped}, {"group", group}, {"child", child},
      {"sibling", sibling}, {"grandchild", grandchild}, {"bystander", bystander},
      {"fds", fds}};
  sh = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
  if (sh == MAP_FAILED) return 2;
  for (unsigned i = 0; i < sizeof t / sizeof *t; i++) {
    int run = argc < 2;
    for (int j = 1; j < argc; j++) run |= !strcmp(argv[j], t[i].name);
    if (run) t[i].f();
  }
  return bad;
}
