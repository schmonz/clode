// preadv2.c FILE — patch 0029: preadv2 and pwritev2 follow the x86-64 Linux ABI, (fd, iov, iovcnt, pos_l, pos_h,
// flags): the flags are the sixth argument, a 64-bit kernel takes the offset from pos_l and ignores pos_h, and flags
// that cannot be honored for the file answer EOPNOTSUPP. Raw syscalls, so no libc wrapper decides what lands in which
// register. FILE is a path the guest may create, on a filesystem whose regular files Linux reads with RWF_NOWAIT (ext4
// does; overlayfs and tmpfs answer EOPNOTSUPP on Linux 5.15, so file-nowait fails natively there). Prints "<case>: ok"
// for each case, or what it got, and exits 1 if any case failed.
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/syscall.h>
#include <sys/uio.h>
#include <unistd.h>

#define RWF_HIPRI  0x01L
#define RWF_DSYNC  0x02L
#define RWF_SYNC   0x04L
#define RWF_NOWAIT 0x08L
// No RWF_* flag has this bit (Linux 5.15 defines 0x01 through 0x10); Linux answers EOPNOTSUPP.
#define UNKNOWN_RWF 0x40000000L

static int failed;

static void fail(const char *what, const char *want, long n, int e) {
  printf("%s: got %ld, want %s (errno %d %s)\n", what, n, want, e, strerror(e));
  failed = 1;
}

static void ok(const char *what) {
  printf("%s: ok\n", what);
}

static long rd(int fd, char *buf, long len, long pos_l, long pos_h, long flags) {
  struct iovec iov = {buf, (size_t)len};
  return syscall(SYS_preadv2, fd, &iov, 1L, pos_l, pos_h, flags);
}

static long wr(int fd, const char *buf, long len, long pos_l, long pos_h, long flags) {
  struct iovec iov = {(void *)buf, (size_t)len};
  return syscall(SYS_pwritev2, fd, &iov, 1L, pos_l, pos_h, flags);
}

// A pipe holding "hello" in p, and 0; or -1, the case failed.
static int hello_pipe(const char *what, int p[2]) {
  if (pipe(p)) {
    fail(what, "a pipe", -1, errno);
    return -1;
  }
  if (write(p[1], "hello", 5) != 5) {
    fail(what, "5 bytes written to the pipe", -1, errno);
    close(p[0]);
    close(p[1]);
    return -1;
  }
  return 0;
}

// preadv2 of a pipe holding "hello" at the current position, with pos_h and flags given: must read the five bytes.
static void pipe_read(const char *what, long pos_h, long flags) {
  int p[2];
  char buf[16] = {0};
  long n;
  if (hello_pipe(what, p)) return;
  errno = 0;
  n = rd(p[0], buf, sizeof(buf), -1, pos_h, flags);
  if (n != 5 || memcmp(buf, "hello", 5)) fail(what, "5 bytes \"hello\"", n, errno);
  else ok(what);
  close(p[0]);
  close(p[1]);
}

// preadv2 of a pipe holding "hello" at the current position, with pos_h and flags given: must fail EOPNOTSUPP.
static void pipe_refused(const char *what, long pos_h, long flags) {
  int p[2];
  char buf[16];
  long n;
  if (hello_pipe(what, p)) return;
  errno = 0;
  n = rd(p[0], buf, sizeof(buf), -1, pos_h, flags);
  if (n != -1 || errno != EOPNOTSUPP) fail(what, "-1 EOPNOTSUPP", n, errno);
  else ok(what);
  close(p[0]);
  close(p[1]);
}

// preadv2 of FILE (holding "0123456789") at pos_l 4 with pos_h and flags given: must read "456".
static void file_read(const char *what, int fd, long pos_h, long flags) {
  char buf[16] = {0};
  long n;
  errno = 0;
  n = rd(fd, buf, 3, 4, pos_h, flags);
  if (n != 3 || memcmp(buf, "456", 3)) fail(what, "3 bytes \"456\"", n, errno);
  else ok(what);
}

int main(int argc, char *argv[]) {
  int p[2], fd;
  char buf[16] = {0};
  long n;
  if (argc != 2) {
    fprintf(stderr, "usage: preadv2 FILE\n");
    return 2;
  }
  // the current position: pos_h -1, as offset -1 split in halves gives, then pos_h 0
  pipe_read("pipe-pos_h-minus-1", -1, 0);
  pipe_read("pipe-pos_h-0", 0, 0);
  // RWF_HIPRI only asks to poll; Linux reads the pipe
  pipe_read("pipe-hipri", -1, RWF_HIPRI);
  // flags Linux cannot honor: EOPNOTSUPP, the answer callers fall back on
  pipe_refused("unknown-flag", 0, UNKNOWN_RWF);
  // Bun's shape for a terminal: RWF_NOWAIT at the current position, pos_h -1; Linux 5.15 answers a pipe as a tty
  pipe_refused("pipe-nowait", -1, RWF_NOWAIT);
  // an offset on a pipe answers ESPIPE before the flags are looked at
  if (!hello_pipe("pipe-offset-espipe", p)) {
    errno = 0;
    n = rd(p[0], buf, 3, 4, 0, UNKNOWN_RWF);
    if (n != -1 || errno != ESPIPE) fail("pipe-offset-espipe", "-1 ESPIPE", n, errno);
    else ok("pipe-offset-espipe");
    close(p[0]);
    close(p[1]);
  }

  // pwritev2 to a pipe at the current position, pos_h -1
  if (pipe(p)) {
    fail("pwritev2-pipe", "a pipe", -1, errno);
  } else {
    errno = 0;
    n = wr(p[1], "world", 5, -1, -1, 0);
    if (n != 5) fail("pwritev2-pipe", "5", n, errno);
    else if ((n = read(p[0], buf, sizeof(buf))) != 5 || memcmp(buf, "world", 5))
      fail("pwritev2-pipe", "\"world\" read back", n, errno);
    else ok("pwritev2-pipe");
    close(p[0]);
    close(p[1]);
  }

  // a regular file at an explicit offset
  if ((fd = open(argv[1], O_CREAT | O_RDWR | O_TRUNC, 0644)) == -1) {
    fail("file", "FILE created", -1, errno);
    return 1;
  }
  if (write(fd, "0123456789", 10) != 10) {
    fail("file", "10 bytes written to FILE", -1, errno);
    return 1;
  }
  file_read("file-offset", fd, 0, 0);
  // pos_h is ignored: neither an offset of 4 GiB + 4 nor flags
  file_read("file-offset-pos_h-1", fd, 1, 0);
  // RWF_NOWAIT at an offset on a regular file reads it (0028 read the flags from pos_h, 0, and dropped them)
  file_read("file-nowait", fd, 0, RWF_NOWAIT);
  // a read ignores RWF_DSYNC and RWF_SYNC
  file_read("file-read-dsync", fd, 0, RWF_DSYNC);
  file_read("file-read-sync", fd, 0, RWF_SYNC);
  // RWF_NOWAIT on a write to a regular file: EOPNOTSUPP (Linux 5.15 on ext4, overlayfs and tmpfs alike)
  errno = 0;
  n = wr(fd, "xyz", 3, 4, 0, RWF_NOWAIT);
  if (n != -1 || errno != EOPNOTSUPP) fail("file-write-nowait", "-1 EOPNOTSUPP", n, errno);
  else ok("file-write-nowait");
  // pwritev2 with RWF_DSYNC at an offset: written (and synced)
  errno = 0;
  n = wr(fd, "abc", 3, 4, 0, RWF_DSYNC);
  if (n != 3) fail("file-dsync", "3", n, errno);
  else if ((n = pread(fd, buf, 3, 4)) != 3 || memcmp(buf, "abc", 3)) fail("file-dsync", "\"abc\" read back", n, errno);
  else ok("file-dsync");
  close(fd);

  // a bad fd (1000, never opened here) with flags: EBADF, the fd looked at first, as Linux does
  errno = 0;
  n = rd(1000, buf, 3, -1, -1, RWF_NOWAIT);
  if (n != -1 || errno != EBADF) fail("bad-fd", "-1 EBADF", n, errno);
  else ok("bad-fd");
  return failed;
}
