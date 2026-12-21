// dnmany.c [N]: N (default 12000) separate one-page private mappings of the same file page, read-only and read-write
// in turn so that no two can be merged, then madvise(MADV_DONTNEED) on a written one and on every one. Under -m (and
// on hosts without linear memory) each is its own host mmap, so the host map has more than N entries.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>
int main(int argc, char *argv[]) {
  char path[] = "dnmany.XXXXXX";
  unsigned char buf[4096], **p;
  int fd, i, w, n = argc > 1 ? atoi(argv[1]) : 12000;
  if (n < 2) n = 2;
  w = (n - 1) & ~1;  // the last read-write one
  if ((fd = mkstemp(path)) == -1) { perror("mkstemp"); return 2; }
  unlink(path);
  memset(buf, 'F', 4096);
  if (write(fd, buf, 4096) != 4096) { perror("write"); return 2; }
  if (!(p = calloc(n, sizeof(*p)))) { perror("calloc"); return 2; }
  for (i = 0; i < n; ++i) {
    p[i] = mmap(0, 4096, i & 1 ? PROT_READ : PROT_READ | PROT_WRITE, MAP_PRIVATE, fd, 0);
    if (p[i] == MAP_FAILED) { printf("mmap #%d failed\n", i); return 2; }
  }
  for (i = 0; i < n; i += 2) p[i][0] = 'P';  // every read-write one has its own copy now
  if (madvise(p[w], 4096, MADV_DONTNEED)) { perror("madvise"); return 2; }
  if (p[w][0] != 'F') { printf("one: byte 0 is %#x, want 0x46\n", p[w][0]); return 1; }
  printf("one: ok\n");
  for (i = 0; i < n; ++i)
    if (madvise(p[i], 4096, MADV_DONTNEED)) { printf("madvise #%d failed\n", i); return 2; }
  for (i = 0; i < n; ++i)
    if (p[i][0] != 'F') { printf("all: #%d byte 0 is %#x, want 0x46\n", i, p[i][0]); return 1; }
  printf("all: ok %d\n", n);
  return 0;
}
