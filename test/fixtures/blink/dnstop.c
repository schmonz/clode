// dnstop.c: one madvise(MADV_DONTNEED) over three adjacent pages, [private anonymous A][private file F][private
// anonymous B], each written first ('A', 'X' over the file's 'F', 'B'). Run twice: with fds free, then with every fd
// below the limit taken (the limit first lowered to at most 4096, so filling it is quick). Prints the state after each:
//   <case>: rc=<rc> errno=<name> first=zeroed|kept file=file|kept last=zeroed|kept
// Linux's madvise needs no fd, so both cases discard all three (rc=0, first=zeroed file=file last=zeroed). A Blink
// whose DONTNEED of a private file page needs a host fd (patch 0018 on NetBSD: a pipe) cannot do F once the host has
// none free; Linux, refusing a mapping (an mlock()ed one: EINVAL), stops there: A stays discarded, F and B are kept.
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/resource.h>
#include <unistd.h>
static const char *name(int e) {
  return e == 0 ? "0" : e == EINVAL ? "EINVAL" : e == EAGAIN ? "EAGAIN" : e == ENOMEM ? "ENOMEM" : strerror(e);
}
static void one(const char *what, int fd, int fill) {
  unsigned char *p = mmap(0, 3 * 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (p == MAP_FAILED) { perror("mmap"); exit(2); }
  if (mmap(p + 4096, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_FIXED, fd, 0) != p + 4096) {
    perror("mmap file"); exit(2);
  }
  memset(p, 'A', 4096);
  memset(p + 4096, 'X', 4096);
  memset(p + 8192, 'B', 4096);
  static int fds[4096];
  int n = 0;
  if (fill) {
    struct rlimit r;
    if (getrlimit(RLIMIT_NOFILE, &r)) { perror("getrlimit"); exit(2); }
    if (r.rlim_cur > 4096) {
      r.rlim_cur = 4096;
      if (setrlimit(RLIMIT_NOFILE, &r)) { perror("setrlimit"); exit(2); }
    }
    while (n < 4096 && (fds[n] = open("/dev/null", O_RDONLY)) != -1) ++n;
  }
  errno = 0;
  int rc = madvise(p, 3 * 4096, MADV_DONTNEED);
  int e = rc ? errno : 0;
  while (n) close(fds[--n]);
  printf("%s: rc=%d errno=%s first=%s file=%s last=%s\n", what, rc, name(e), p[0] ? "kept" : "zeroed",
         p[4096] == 'F' ? "file" : p[4096] == 'X' ? "kept" : "other", p[8192] ? "kept" : "zeroed");
  fflush(stdout);
  munmap(p, 3 * 4096);
}
int main(void) {
  char path[] = "/tmp/dnstop.XXXXXX", page[4096];
  int fd = mkstemp(path);
  if (fd == -1) { perror("mkstemp"); return 2; }
  unlink(path);
  memset(page, 'F', sizeof(page));
  if (write(fd, page, sizeof(page)) != sizeof(page)) { perror("write"); return 2; }
  one("free-fds", fd, 0);
  one("no-fds", fd, 1);
  return 0;
}
