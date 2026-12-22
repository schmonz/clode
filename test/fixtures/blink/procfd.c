// procfd.c DIR LINK — patch 0028: readlink() of the guest's own /proc/self/fd/N names the file fd N is open on, as
// Linux's procfs does, with symlinks resolved. DIR is an absolute path with no symlinks in it; LINK a symlink to DIR.
// Prints "<case>: ok" for each case, or what it got, and exits 1 if any case failed.
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

static int failed;

// readlink() of /proc/self/fd/<fd> (or /proc/<pid>/fd/<fd> when pid is not 0) must give `want`.
static void check(const char *what, int fd, int pid, const char *want) {
  char link[64], got[4096];
  ssize_t n;
  if (fd == -1) {
    printf("%s: open failed: %s\n", what, strerror(errno));
    failed = 1;
    return;
  }
  if (pid) snprintf(link, sizeof(link), "/proc/%d/fd/%d", pid, fd);
  else snprintf(link, sizeof(link), "/proc/self/fd/%d", fd);
  n = readlink(link, got, sizeof(got) - 1);
  if (n == -1) {
    printf("%s: readlink(%s) failed: %s\n", what, link, strerror(errno));
    failed = 1;
    return;
  }
  got[n] = 0;
  if (strcmp(got, want)) {
    printf("%s: got %s, want %s\n", what, got, want);
    failed = 1;
    return;
  }
  printf("%s: ok\n", what);
}

int main(int argc, char *argv[]) {
  char file[4096], got[8];
  int dirfd, fd;
  ssize_t n;
  if (argc != 3) {
    fprintf(stderr, "usage: procfd DIR LINK\n");
    return 2;
  }
  snprintf(file, sizeof(file), "%s/f", argv[1]);
  if ((fd = open(file, O_CREAT | O_WRONLY | O_TRUNC, 0644)) == -1 || close(fd)) {
    printf("create %s failed: %s\n", file, strerror(errno));
    return 1;
  }
  dirfd = open(argv[1], O_RDONLY | O_DIRECTORY);
  check("dir", dirfd, 0, argv[1]);
  check("dir-by-pid", dirfd, getpid(), argv[1]);
  check("file", open(file, O_RDONLY), 0, file);
  check("openat", openat(dirfd, "f", O_RDONLY), 0, file);
  check("through-symlink", open(argv[2], O_RDONLY | O_DIRECTORY), 0, argv[1]);
  // a buffer too small gets the first bytes, as readlink() truncates
  snprintf(file, sizeof(file), "/proc/self/fd/%d", dirfd);
  n = readlink(file, got, 2);
  if (n != 2 || memcmp(got, argv[1], 2)) printf("short: got %zd bytes\n", n), failed = 1;
  else printf("short: ok\n");
  // an fd that is not open: no such link
  n = readlink("/proc/self/fd/999", got, sizeof(got));
  if (n != -1 || errno != ENOENT) printf("not-open: got %zd (%s)\n", n, strerror(errno)), failed = 1;
  else printf("not-open: ok\n");
  return failed;
}
