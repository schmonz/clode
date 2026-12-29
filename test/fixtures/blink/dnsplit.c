// dnsplit.c: madvise(MADV_DONTNEED) of written private file pages after the mapping was mprotect()ed or partly
// munmap()ed. Linux: every advised page reads the file again ('F'), however the mapping was split. Cases, each on a
// fresh MAP_PRIVATE mapping of a file of 'F' whose first w pages (32, or 16 for 64 KiB) are written with 'X' first:
//   <size>-rw     no split (control), then DONTNEED of the w pages
//   <size>-ro     the whole mapping made read-only, then DONTNEED of the w pages
//   <size>-relro  pages w/4 to w/2-1 made read-only (as a loader's RELRO), then DONTNEED of the w pages
//   <size>-hole   page w/2 munmap()ed, then DONTNEED of pages 0 to w/2-1
// for a 2 MiB mapping (Blink's patch 0003 backs one of 1 MiB or more with one host mmap) and a 64 KiB one (one host
// mmap per page); and, as 2m-rofirst-<kind>, a 2 MiB mapping made read-only and then mprotect()ed read-write as a
// whole before the writes (on NetBSD patch 0018 keeps one host mmap for a read-only mapping). Prints "<case>: ok" or
// what it read. On stderr, informational: the host's map entries before and after each case, where /proc/self/map
// (NetBSD) can be read.
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>
static int fd, bad;
static char path[] = "/tmp/dnsplit.XXXXXX";
static int entries(void) {
  static char buf[1 << 20];
  int f = open("/proc/self/map", O_RDONLY), c = 0;
  if (f == -1) return -1;
  ssize_t n = read(f, buf, sizeof(buf));
  close(f);
  for (ssize_t i = 0; i < n; ++i) c += buf[i] == '\n';
  return n < 0 ? -1 : c;
}
static void one(const char *size, long len, const char *kind, int rofirst) {
  char what[64];
  snprintf(what, sizeof(what), "%s-%s%s", size, rofirst ? "rofirst-" : "", kind);
  unsigned char *p = mmap(0, len, rofirst ? PROT_READ : PROT_READ | PROT_WRITE, MAP_PRIVATE, fd, 0);
  if (p == MAP_FAILED) { perror("mmap"); exit(2); }
  if (rofirst && mprotect(p, len, PROT_READ | PROT_WRITE)) { perror("mprotect rw"); exit(2); }
  int w = len / 4096 < 32 ? len / 4096 : 32, n = w;
  memset(p, 'X', w * 4096L);
  int before = entries();
  if (!strcmp(kind, "replaced")) {
    char other[] = "/tmp/dnsplit-new.XXXXXX";
    int newfd = mkstemp(other);
    if (newfd == -1) { perror("mkstemp replacement"); exit(2); }
    char page[4096];
    memset(page, 'N', sizeof(page));
    if (write(newfd, page, sizeof(page)) != sizeof(page) || close(newfd) || rename(other, path)) {
      perror("rename replacement"); exit(2);
    }
  }
  if (!strcmp(kind, "ro") && mprotect(p, len, PROT_READ)) { perror("mprotect"); exit(2); }
  if (!strcmp(kind, "relro") && mprotect(p + w / 4 * 4096L, w / 4 * 4096L, PROT_READ)) { perror("mprotect"); exit(2); }
  if (!strcmp(kind, "hole")) {
    if (munmap(p + w / 2 * 4096L, 4096)) { perror("munmap"); exit(2); }
    n = w / 2;
  }
  if (madvise(p, n * 4096L, MADV_DONTNEED)) {
    printf("%s: madvise failed: %s\n", what, strerror(errno));
    bad = 1;
    return;
  }
  fprintf(stderr, "%s: host map entries %d before the split, %d after the DONTNEED\n", what, before, entries());
  for (int i = 0; i < n; ++i)
    for (int j = 0; j < 4096; ++j)
      if (p[i * 4096L + j] != 'F') {
        printf("%s: page %d byte %d is %#x, want 0x46\n", what, i, j, p[i * 4096L + j]);
        bad = 1;
        munmap(p, len);
        return;
      }
  printf("%s: ok\n", what);
  munmap(p, len);
}
int main(void) {
  char page[4096];
  if ((fd = mkstemp(path)) == -1) { perror("mkstemp"); return 2; }
  unlink(path);
  memset(page, 'F', sizeof(page));
  for (int i = 0; i < 512; ++i)
    if (write(fd, page, sizeof(page)) != sizeof(page)) { perror("write"); return 2; }
  static const char *const kinds[] = {"rw", "ro", "relro", "hole"};
  for (int k = 0; k < 4; ++k) one("2m", 2L << 20, kinds[k], 0);
  for (int k = 0; k < 4; ++k) one("64k", 64L << 10, kinds[k], 0);
  for (int k = 1; k < 4; ++k) one("2m", 2L << 20, kinds[k], 1);
  close(fd);
  strcpy(path, "/tmp/dnsplit.XXXXXX");
  if ((fd = mkstemp(path)) == -1) { perror("mkstemp replacement case"); return 2; }
  memset(page, 'F', sizeof(page));
  for (int i = 0; i < 512; ++i)
    if (write(fd, page, sizeof(page)) != sizeof(page)) { perror("write replacement case"); return 2; }
  one("2m", 2L << 20, "replaced", 0);
  close(fd);
  unlink(path);
  return bad;
}
