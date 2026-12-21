
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>
static int bad;
static void check(const char *what, const unsigned char *p, int c) {
  for (int i = 0; i < 4096; ++i)
    if (p[i] != c) { printf("%s: byte %d is %#x, want %#x\n", what, i, p[i], c); bad = 1; return; }
  printf("%s: ok\n", what);
}
int main(void) {
  unsigned char *a, *s, *f;
  int fd;
  char path[] = "dontneed.XXXXXX";
  a = mmap(0, 3 * 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  memset(a, 0xab, 3 * 4096);
  if (madvise(a + 4096, 4096, MADV_DONTNEED)) { perror("madvise"); return 2; }
  check("anon-private-advised", a + 4096, 0);
  check("anon-private-before", a, 0xab);
  check("anon-private-after", a + 8192, 0xab);
  s = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
  memset(s, 0xcd, 4096);
  madvise(s, 4096, MADV_DONTNEED);
  check("anon-shared", s, 0xcd);
  if ((fd = mkstemp(path)) == -1) { perror("mkstemp"); return 2; }
  unlink(path);
  memset(a, 'F', 4096);
  if (write(fd, a, 4096) != 4096) { perror("write"); return 2; }
  f = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE, fd, 0);
  memset(f, 'X', 4096);
  madvise(f, 4096, MADV_DONTNEED);
  check("file-private", f, 'F');
  return bad;
}
