// mugrun.c: file and shared mappings kept right through mprotect(), MAP_FIXED, munmap() and fork(), the guest calls
// whose host calls Blink's patch 0021 joins into runs of adjacent pages. Each case prints "<case>: ok" or what it
// read. The file is 4 MiB (Blink's patch 0003 backs a mapping of 1 MiB or more with one host mmap), page i holding
// the byte 'A' + i % 26 at every offset:
//   ro-again     a MAP_PRIVATE PROT_READ mapping made PROT_READ again as a whole: every page reads the file
//   rw-middle    pages 256-511 made read-write and their first bytes written, then all made read-only again: those
//                pages keep the writes, the others read the file, and the file itself is unchanged
//   fixed-over   an anonymous MAP_FIXED mapping over pages 512-767: zeros there, the file at 255 and 768
//   hole         pages 600-699 munmap()ed (inside fixed-over's anonymous pages): a read of page 650 faults, pages
//                599 and 700 still read zeros; then the file's pages 800-899 munmap()ed one at a time, from the last:
//                a read of page 850 faults, pages 799 and 900 read the file
//   none         pages 1000-1009 PROT_NONE (a read faults), then PROT_READ again: the file
//   alternate    pages 0-63 made read-write and read-only in turn (even ones read-write), the even ones written:
//                reads right, a write to an odd page faults
//   fork         a child writes a private copy of the mapping and exits; the parent's mapping is unchanged
//   shared       a 2 MiB MAP_SHARED mapping made read-only, then read-write, page 3 written; the file has the write;
//                then its middle 1 MiB munmap()ed: the rest reads right
// With the argument "churn MIB", it only maps MIB MiB of the file (extended) read-only, makes it read-only again,
// maps anonymous memory over its first half and munmap()s it all, then prints "churned": a guest whose host calls
// the Blink tests count.
// With the argument "mprotect-fail", it maps two adjacent one-page mappings of the file, a MAP_SHARED one through a
// read-only fd (it may never be made writable) and a MAP_PRIVATE one after it, mprotect()s both read-write as one
// range, then writes the private page. It prints, for each order in which the two were mapped (the host may place
// their host pages in either order), "mprotect-fail <order>: mprotect <rc> <errno>, private page write <ok|SIGSEGV>".
// Linux refuses the call (EACCES) at the shared page, the first in the range, so the private page stays read-only and
// the write faults. Blink's -m page walk sets the guest protection of every page in the range and the host one of
// each page that takes it, so the private page is writable there (Blink's behavior since a46517e, not Linux's).
#include <errno.h>
#include <fcntl.h>
#include <setjmp.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/wait.h>
#include <unistd.h>
#define PAGES 1024
#define PG 4096L
static int fd, bad;
static unsigned char *p;
static sigjmp_buf jb;
static void onsegv(int sig) { siglongjmp(jb, 1); }
static unsigned char want(long page) { return 'A' + page % 26; }
// 1 if reading (or, with w, writing) byte 0 of page i faults
static int faults(long i, int w) {
  if (sigsetjmp(jb, 1)) return 1;
  if (w) ((volatile unsigned char *)p)[i * PG] = 'w';
  else (void)((volatile unsigned char *)p)[i * PG];
  return 0;
}
// 1 if pages [a,b) all read c (c < 0: the file's byte), printing the first that does not
static int reads(const char *what, long a, long b, int c) {
  for (long i = a; i < b; ++i)
    for (long j = 0; j < PG; j += 512)
      if (p[i * PG + j] != (c < 0 ? want(i) : c)) {
        printf("%s: page %ld byte %ld is %#x, want %#x\n", what, i, j, p[i * PG + j], c < 0 ? want(i) : c);
        bad = 1;
        return 0;
      }
  return 1;
}
static void must(int ok, const char *what) {
  if (!ok) { perror(what); exit(2); }
}
static void file(const char *path, long pages) {
  static unsigned char buf[PG];
  must((fd = open(path, O_RDWR | O_CREAT | O_TRUNC, 0600)) != -1, "open");
  unlink(path);
  for (long i = 0; i < pages; ++i) {
    memset(buf, want(i), PG);
    must(write(fd, buf, PG) == PG, "write");
  }
}
static void mprotectfail(int fdrw, int fdro, const char *order) {
  unsigned char *x = mmap(0, 2 * PG, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  must(x != MAP_FAILED, "mmap");
  for (const char *o = order; *o; ++o) {
    if (*o == 's') must(mmap(x, PG, PROT_READ, MAP_SHARED | MAP_FIXED, fdro, PG) == x, "mmap shared");
    else must(mmap(x + PG, PG, PROT_READ, MAP_PRIVATE | MAP_FIXED, fdrw, 0) == x + PG, "mmap private");
  }
  int r = mprotect(x, 2 * PG, PROT_READ | PROT_WRITE), e = r ? errno : 0;
  p = x;
  printf("mprotect-fail %s: mprotect %d %d, private page write %s\n", order, r, e, faults(1, 1) ? "SIGSEGV" : "ok");
  must(!munmap(x, 2 * PG), "munmap");
}
static void churn(long mib) {
  long len = mib << 20;
  file("mugrun.tmp", 1);
  must(!ftruncate(fd, len), "ftruncate");
  must((p = mmap(0, len, PROT_READ, MAP_PRIVATE, fd, 0)) != MAP_FAILED, "mmap");
  must(!mprotect(p, len, PROT_READ), "mprotect");
  must(mmap(p, len / 2, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0) == p, "mmap fixed");
  must(!munmap(p, len), "munmap");
  printf("churned\n");
}
int main(int argc, char **argv) {
  struct sigaction sa = {0};
  sa.sa_handler = onsegv;
  sigaction(SIGSEGV, &sa, 0);
  sigaction(SIGBUS, &sa, 0);
  if (argc == 2 && !strcmp(argv[1], "mprotect-fail")) {
    static unsigned char buf[2 * PG];
    int ro;
    memset(buf, 'F', sizeof(buf));
    must((fd = open("mugrun.tmp", O_RDWR | O_CREAT | O_TRUNC, 0600)) != -1, "open");
    must(write(fd, buf, sizeof(buf)) == sizeof(buf), "write");
    must((ro = open("mugrun.tmp", O_RDONLY)) != -1, "open read-only");
    unlink("mugrun.tmp");
    mprotectfail(fd, ro, "ps");
    mprotectfail(fd, ro, "sp");
    return 0;
  }
  if (argc == 3 && !strcmp(argv[1], "churn")) {
    churn(atol(argv[2]));
    return 0;
  }
  file("mugrun.tmp", PAGES);
  must((p = mmap(0, PAGES * PG, PROT_READ, MAP_PRIVATE, fd, 0)) != MAP_FAILED, "mmap");

  must(!mprotect(p, PAGES * PG, PROT_READ), "mprotect");
  if (reads("ro-again", 0, PAGES, -1)) printf("ro-again: ok\n");

  must(!mprotect(p + 256 * PG, 256 * PG, PROT_READ | PROT_WRITE), "mprotect");
  for (long i = 256; i < 512; ++i) p[i * PG] = 'x';
  must(!mprotect(p, PAGES * PG, PROT_READ), "mprotect");
  {
    int ok = reads("rw-middle", 0, 256, -1) && reads("rw-middle", 512, PAGES, -1);
    for (long i = 256; ok && i < 512; ++i)
      if (p[i * PG] != 'x' || p[i * PG + 1] != want(i)) {
        printf("rw-middle: page %ld reads %#x %#x, want 0x78 %#x\n", i, p[i * PG], p[i * PG + 1], want(i));
        ok = 0, bad = 1;
      }
    unsigned char c;
    for (long i = 256; ok && i < 512; ++i)
      if (pread(fd, &c, 1, i * PG) != 1 || c != want(i)) {
        printf("rw-middle: the file's page %ld reads %#x, want %#x\n", i, c, want(i));
        ok = 0, bad = 1;
      }
    if (ok) printf("rw-middle: ok\n");
  }

  must(mmap(p + 512 * PG, 256 * PG, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0) ==
           p + 512 * PG, "mmap fixed");
  if (reads("fixed-over", 255, 256, -1) && reads("fixed-over", 512, 768, 0) && reads("fixed-over", 768, 769, -1))
    printf("fixed-over: ok\n");

  must(!munmap(p + 600 * PG, 100 * PG), "munmap");
  for (long i = 899; i >= 800; --i) must(!munmap(p + i * PG, PG), "munmap");
  if (!faults(650, 0) || !faults(850, 0)) {
    printf("hole: a read of page %d did not fault\n", faults(650, 0) ? 850 : 650);
    bad = 1;
  } else if (reads("hole", 599, 600, 0) && reads("hole", 700, 701, 0) && reads("hole", 799, 800, -1) &&
             reads("hole", 900, 901, -1)) {
    printf("hole: ok\n");
  }

  must(!mprotect(p + 1000 * PG, 10 * PG, PROT_NONE), "mprotect");
  if (!faults(1005, 0)) {
    printf("none: a read of page 1005 did not fault\n");
    bad = 1;
  } else {
    must(!mprotect(p + 1000 * PG, 10 * PG, PROT_READ), "mprotect");
    if (reads("none", 999, 1011, -1)) printf("none: ok\n");
  }

  for (long i = 0; i < 64; ++i) must(!mprotect(p + i * PG, PG, i & 1 ? PROT_READ : PROT_READ | PROT_WRITE), "mprotect");
  for (long i = 0; i < 64; i += 2) p[i * PG + 7] = 'e';
  {
    int ok = 1;
    for (long i = 0; ok && i < 64; ++i)
      if (p[i * PG + 7] != (i & 1 ? want(i) : 'e') || p[i * PG] != want(i)) {
        printf("alternate: page %ld reads %#x %#x\n", i, p[i * PG], p[i * PG + 7]);
        ok = 0, bad = 1;
      }
    if (ok && !faults(33, 1)) {
      printf("alternate: a write to page 33 did not fault\n");
      ok = 0, bad = 1;
    }
    if (ok) printf("alternate: ok\n");
  }

  {
    int pid = fork(), st;
    must(pid != -1, "fork");
    if (!pid) {
      must(!mprotect(p, 64 * PG, PROT_READ | PROT_WRITE), "mprotect");
      memset(p, 'c', 64 * PG);
      _exit(0);
    }
    must(waitpid(pid, &st, 0) == pid && WIFEXITED(st) && !WEXITSTATUS(st), "child");
    int ok = 1;
    for (long i = 0; ok && i < 64; ++i)
      if (p[i * PG] != want(i)) {
        printf("fork: page %ld reads %#x, want %#x\n", i, p[i * PG], want(i));
        ok = 0, bad = 1;
      }
    if (ok && reads("fork", 64, 256, -1)) printf("fork: ok\n");
  }
  must(!munmap(p, PAGES * PG), "munmap");
  close(fd);

  file("mugrun.tmp", 512);
  must((p = mmap(0, 512 * PG, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0)) != MAP_FAILED, "mmap");
  must(!mprotect(p, 512 * PG, PROT_READ), "mprotect");
  must(!mprotect(p, 512 * PG, PROT_READ | PROT_WRITE), "mprotect");
  p[3 * PG] = 's';
  must(!msync(p, 512 * PG, MS_SYNC), "msync");
  {
    unsigned char c = 0;
    int ok = pread(fd, &c, 1, 3 * PG) == 1 && c == 's';
    if (!ok) printf("shared: the file's page 3 reads %#x, want 0x73\n", c), bad = 1;
    must(!munmap(p + 128 * PG, 256 * PG), "munmap");
    if (ok && reads("shared", 0, 3, -1) && reads("shared", 4, 128, -1) && reads("shared", 384, 512, -1))
      printf("shared: ok\n");
  }
  return bad;
}
