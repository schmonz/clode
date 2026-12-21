
#include <stdio.h>
#include <stdlib.h>
#include <sys/mman.h>
int main(int argc, char **argv) {
  int unmap = atoi(argv[1]), lost = 0;
  char *p = mmap(0, 8192, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (p == MAP_FAILED) return 2;
  if (unmap) munmap(p + 4096, 4096);
  double *slot = (double *)(p + 4096 - 8);
  for (int i = 0; i < 20000; ++i) {
    double v = i, s = 1;
    __asm__ volatile("movsd %1,%0" : "=m"(*slot) : "x"(v));
    __asm__ volatile("addsd %1,%0" : "+x"(s) : "m"(*slot));
    if (s != v + 1) ++lost;
  }
  printf("lost=%d\n", lost);
  return lost != 0;
}
