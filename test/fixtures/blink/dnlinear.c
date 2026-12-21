
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>
int main(void) {
  static const unsigned char ret7[] = {0xb8, 7, 0, 0, 0, 0xc3}, ret42[] = {0xb8, 42, 0, 0, 0, 0xc3};
  unsigned char buf[4096] = {0}, *f, *p;
  char path[] = "dnlinear.XXXXXX";
  int fd, i, r, e, bad = 0;
  long sum = 0;
  if ((fd = mkstemp(path)) == -1) { perror("mkstemp"); return 2; }
  unlink(path);
  memcpy(buf, ret7, sizeof(ret7));
  if (write(fd, buf, 4096) != 4096) { perror("write"); return 2; }
  f = mmap(0, 4096, PROT_READ | PROT_WRITE | PROT_EXEC, MAP_PRIVATE, fd, 0);
  if (f == MAP_FAILED) { perror("mmap"); return 2; }
  memcpy(f, ret42, sizeof(ret42));  // the private copy now returns 42
  for (i = 0; i < 100000; ++i) sum += ((int (*)(void))f)();
  if (sum != 4200000) { printf("jit-reset: before: sum %ld\n", sum); bad = 1; }
  if (madvise(f, 4096, MADV_DONTNEED)) { perror("madvise"); return 2; }
  r = ((int (*)(void))f)();  // the file's code again
  if (r == 7) printf("jit-reset: ok\n"); else { printf("jit-reset: got %d, want 7\n", r); bad = 1; }
  p = mmap(0, 3 * 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  memset(p, 0xab, 3 * 4096);
  munmap(p + 4096, 4096);
  errno = 0;
  r = madvise(p, 3 * 4096, MADV_DONTNEED);
  e = errno;
  printf("hole: rc=%d errno=%s first=%#x last=%#x\n", r, e == ENOMEM ? "ENOMEM" : "other", p[0], p[8192]);
  // a DONTNEED over a large never-mapped range (above Blink's guest stack, below a native mmap base) must touch
  // nothing: in linear mode it lands on Blink's own memory
  errno = 0;
  r = madvise((void *)0x500000000000, 0x280000000000, MADV_DONTNEED);
  e = errno;
  printf("unmapped: rc=%d errno=%s\n", r, e == ENOMEM ? "ENOMEM" : "other");
  printf("alive\n");
  return bad;
}
