// A private anonymous page must read as zero after MADV_DONTNEED.
#define _GNU_SOURCE
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>
int main(void) {
  long size = sysconf(_SC_PAGESIZE);
  if (size < 1) return 2;
  char *p = mmap(0, size, PROT_READ | PROT_WRITE,
                 MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (p == MAP_FAILED) return 2;
  memset(p, 0x58, size);
  if (madvise(p, size, MADV_DONTNEED)) return 2;
  int right = p[0] == 0 && p[size - 1] == 0;
  printf("anon-private: %s\n", right ? "ok" : "FAIL");
  munmap(p, size);
  return !right;
}
