// dntrunc.c: madvise(MADV_DONTNEED) on a private file page that was read, then cut off by ftruncate(). Linux: the
// call returns 0 (the page has no private copy, so there is nothing to discard), the page below EOF still reads the
// file, and a later read of the cut-off page gets SIGBUS. Done for a read-write and a read-only mapping.
#include <errno.h>
#include <setjmp.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>
static sigjmp_buf jb;
static void onbus(int sig) { siglongjmp(jb, sig); }
static int bad;
static void one(const char *name, int prot) {
  char path[] = "dntrunc.XXXXXX";
  unsigned char buf[8192];
  volatile unsigned char *f;
  int fd, rc, e, sig;
  if ((fd = mkstemp(path)) == -1) { perror("mkstemp"); _exit(2); }
  unlink(path);
  memset(buf, 'F', sizeof(buf));
  if (write(fd, buf, sizeof(buf)) != sizeof(buf)) { perror("write"); _exit(2); }
  f = mmap(0, 8192, prot, MAP_PRIVATE, fd, 0);
  if (f == MAP_FAILED) { perror("mmap"); _exit(2); }
  if (f[0] != 'F' || f[4096] != 'F') { printf("%s: before: not the file\n", name); bad = 1; return; }
  if (ftruncate(fd, 4096)) { perror("ftruncate"); _exit(2); }
  fflush(stdout);
  if ((sig = sigsetjmp(jb, 1))) {  // Linux never signals here
    printf("%s: madvise raised signal %d\n", name, sig);
    bad = 1;
    return;
  }
  errno = 0;
  rc = madvise((void *)f, 8192, MADV_DONTNEED);
  e = errno;
  printf("%s: madvise rc=%d errno=%d\n", name, rc, rc ? e : 0);
  if (rc) bad = 1;
  printf("%s: below eof %s\n", name, f[0] == 'F' ? "ok" : "WRONG");
  if (f[0] != 'F') bad = 1;
  fflush(stdout);
  if (!(sig = sigsetjmp(jb, 1))) {
    unsigned char c = f[4096];
    printf("%s: past eof read %#x, want SIGBUS\n", name, c);
    bad = 1;
  } else {
    printf("%s: past eof %s\n", name, sig == SIGBUS ? "SIGBUS" : "another signal");
    if (sig != SIGBUS) bad = 1;
  }
  munmap((void *)f, 8192);
  close(fd);
}
int main(void) {
  struct sigaction sa;
  setvbuf(stdout, 0, _IONBF, 0);  // each line is out before the next step, even if Blink then hangs
  memset(&sa, 0, sizeof(sa));
  sa.sa_handler = onbus;
  sigaction(SIGBUS, &sa, 0);
  sigaction(SIGSEGV, &sa, 0);
  one("read-write", PROT_READ | PROT_WRITE);
  one("read-only", PROT_READ);
  printf("alive\n");
  return bad;
}
