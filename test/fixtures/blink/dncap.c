// Exercise the 64 held-file limit for direct private mappings. The first
// mapping is unlinked, the 65th keeps its path, and the 66th has its path
// replaced by a different inode before MADV_DONTNEED.
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>

int main(void) {
  enum { N = 66 };
  char paths[N][32], replacement[] = "/tmp/dncap-new.XXXXXX";
  unsigned char *pages[N], buf[4096];
  int fds[N], newfd, rc;
  memset(buf, 'F', sizeof(buf));
  for (int i = 0; i < N; ++i) {
    strcpy(paths[i], "/tmp/dncap.XXXXXX");
    if ((fds[i] = mkstemp(paths[i])) == -1 ||
        write(fds[i], buf, sizeof(buf)) != sizeof(buf)) {
      perror("create"); return 2;
    }
    pages[i] = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE, fds[i], 0);
    if (pages[i] == MAP_FAILED) { perror("mmap"); return 2; }
    pages[i][0] = 'X';
  }
  unlink(paths[0]);
  newfd = mkstemp(replacement);
  if (newfd == -1) { perror("replacement"); return 2; }
  memset(buf, 'N', sizeof(buf));
  if (write(newfd, buf, sizeof(buf)) != sizeof(buf) || close(newfd) ||
      rename(replacement, paths[65])) { perror("rename"); return 2; }

  if (madvise(pages[0], 4096, MADV_DONTNEED) || pages[0][0] != 'F') {
    printf("source: failed rc=%d byte=%#x\n", errno, pages[0][0]); return 1;
  }
  puts("source: ok");
  if (madvise(pages[64], 4096, MADV_DONTNEED) || pages[64][0] != 'F') {
    printf("fallback: failed rc=%d byte=%#x\n", errno, pages[64][0]); return 1;
  }
  puts("fallback: ok");
  rc = madvise(pages[65], 4096, MADV_DONTNEED);
  if ((rc && errno != EINVAL) || pages[65][0] == 'N') {
    printf("replaced: failed rc=%d errno=%d byte=%#x\n", rc, errno, pages[65][0]); return 1;
  }
  puts("replaced: ok");
  for (int i = 0; i < N; ++i) {
    munmap(pages[i], 4096);
    close(fds[i]);
    if (i) unlink(paths[i]);
  }
  return 0;
}
