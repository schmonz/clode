// procfddir.c DIR — patch 0030: a guest path /proc/self/fd/N/REST (also /proc/<its pid>/fd/, /proc/thread-self/fd/
// and /dev/fd/) names REST under the directory fd N is open on, as Linux's procfs does (fd/N is a link to it), on every
// host; a bare chdir("/proc/self/fd/N") is fchdir(N); a file opened that way is recorded by its name. DIR is an empty
// directory the guest may write in, named with no symlinks in it. Raw syscalls, so no libc decides which call the
// kernel (or Blink) sees. Each case prints "<case>: <rc> <errno>" (an fd an open returns prints as 0, after it is
// closed) and the program exits 1 if any differs from the value it carries, which is what Linux 5.15 answered natively
// (see test/runtimes/blink/blink-build.test.cjs, patch 0030).
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>

static int failed;
static char base[64]; // "/proc/self/fd/<dfd>"
static char bypid[64]; // "/proc/<pid>/fd/<dfd>"
static char buf[8192];

// base + "/" + rest, in one of four rotating buffers so a case may take two.
static const char *P(const char *pre, const char *rest) {
  static char b[4][8192];
  static int i;
  char *s = b[i++ & 3];
  snprintf(s, 8192, "%s/%s", pre, rest);
  return s;
}

// Checks one case: rc, and errno if rc is -1, against the values wanted.
static void check(const char *what, long rc, long want, int wanterr) {
  int err = rc == -1 ? errno : 0;
  printf("%s: %ld %d\n", what, rc, err);
  if (rc != want || err != wanterr) {
    printf("  %s: want %ld %d (got errno %s)\n", what, want, wanterr, strerror(err));
    failed = 1;
  }
}

#define CHECK(what, call, want, wanterr) \
  do {                                   \
    long rc_;                            \
    errno = 0;                           \
    rc_ = (call);                        \
    check(what, rc_, want, wanterr);        \
  } while (0)

// An open's fd, closed, as 0; -1 as -1.
static long opened(long fd) {
  if (fd >= 0) {
    close(fd);
    return 0;
  }
  return fd;
}

int main(int argc, char *argv[]) {
  struct stat st;
  int dfd, ffd, cwd, closed, d2;
  char other[4096], link[4096];
  long fd, n;
  const char *slash, *name;
  if (argc != 2) {
    fprintf(stderr, "usage: procfddir DIR\n");
    return 2;
  }
  if ((dfd = syscall(SYS_open, argv[1], O_RDONLY | O_DIRECTORY | O_CLOEXEC)) == -1 ||
      (cwd = syscall(SYS_open, ".", O_RDONLY | O_DIRECTORY | O_CLOEXEC)) == -1) {
    printf("open %s failed: %s\n", argv[1], strerror(errno));
    return 1;
  }
  snprintf(base, sizeof(base), "/proc/self/fd/%d", dfd);
  snprintf(bypid, sizeof(bypid), "/proc/%d/fd/%d", (int)getpid(), dfd);
  name = (slash = strrchr(argv[1], '/')) ? slash + 1 : argv[1];

  // create, write and rename through /proc/self/fd/<dfd>/
  errno = 0;
  fd = syscall(SYS_openat, AT_FDCWD, P(base, "x"), O_CREAT | O_WRONLY | O_TRUNC | O_CLOEXEC, 0644);
  check("openat-creat", fd >= 0 ? 0 : -1, 0, 0);
  if (fd >= 0) {
    CHECK("write", syscall(SYS_write, fd, "abc", 3), 3, 0);
    close(fd);
  } else {
    check("write", -2, 3, 0);  // not tried
  }
  CHECK("open", opened(syscall(SYS_open, P(base, "x"), O_RDONLY | O_CLOEXEC)), 0, 0);
  CHECK("rename", syscall(SYS_rename, P(base, "x"), P(base, "y")), 0, 0);
  CHECK("renameat", syscall(SYS_renameat, AT_FDCWD, P(base, "y"), AT_FDCWD, P(base, "x")), 0, 0);
  CHECK("renameat2", syscall(SYS_renameat2, AT_FDCWD, P(base, "x"), AT_FDCWD, P(base, "y"), 0), 0, 0);
  CHECK("y-is-there", syscall(SYS_newfstatat, dfd, "y", &st, 0) || st.st_size != 3 ? -1 : 0, 0, 0);

  // metadata
  memset(&st, 0, sizeof(st));
  CHECK("stat", syscall(SYS_stat, P(base, "y"), &st), 0, 0);
  CHECK("stat-size", st.st_size, 3, 0);
  CHECK("fstatat", syscall(SYS_newfstatat, AT_FDCWD, P(base, "y"), &st, AT_SYMLINK_NOFOLLOW), 0, 0);
  CHECK("access", syscall(SYS_access, P(base, "y"), R_OK | W_OK), 0, 0);
  CHECK("faccessat", syscall(SYS_faccessat, AT_FDCWD, P(base, "y"), R_OK, 0), 0, 0);
  CHECK("chmod", syscall(SYS_chmod, P(base, "y"), 0600), 0, 0);
  CHECK("fchmodat", syscall(SYS_fchmodat, AT_FDCWD, P(base, "y"), 0640, 0), 0, 0);
  CHECK("mode", syscall(SYS_newfstatat, dfd, "y", &st, 0) ? -1 : (long)(st.st_mode & 0777), 0640, 0);
  CHECK("utimensat", syscall(SYS_utimensat, AT_FDCWD, P(base, "y"), 0, 0), 0, 0);

  // links
  CHECK("symlinkat", syscall(SYS_symlinkat, "y", AT_FDCWD, P(base, "l")), 0, 0);
  CHECK("symlink", syscall(SYS_symlink, "y", P(base, "l2")), 0, 0);
  // the link's text, "y", is 1 byte; other text prints as -2
  errno = 0;
  n = syscall(SYS_readlink, P(base, "l"), buf, sizeof(buf));
  check("readlink", n == 1 && buf[0] == 'y' ? 1 : n == -1 ? -1 : -2, 1, 0);
  errno = 0;
  n = syscall(SYS_readlinkat, AT_FDCWD, P(base, "l2"), buf, sizeof(buf));
  check("readlinkat", n == 1 && buf[0] == 'y' ? 1 : n == -1 ? -1 : -2, 1, 0);
  CHECK("link", syscall(SYS_link, P(base, "y"), P(base, "h")), 0, 0);
  CHECK("linkat", syscall(SYS_linkat, AT_FDCWD, P(base, "y"), AT_FDCWD, P(base, "h2"), 0), 0, 0);
  CHECK("nlink", syscall(SYS_newfstatat, dfd, "y", &st, 0) ? -1 : (long)st.st_nlink, 3, 0);

  // directories
  CHECK("mkdir", syscall(SYS_mkdir, P(base, "d"), 0755), 0, 0);
  CHECK("mkdirat", syscall(SYS_mkdirat, AT_FDCWD, P(base, "d2"), 0755), 0, 0);
  CHECK("chdir", syscall(SYS_chdir, P(base, "d")), 0, 0);
  CHECK("chdir-landed", syscall(SYS_newfstatat, AT_FDCWD, "../y", &st, 0), 0, 0);
  CHECK("fchdir-back", syscall(SYS_fchdir, cwd), 0, 0);

  // removal
  CHECK("unlink", syscall(SYS_unlink, P(base, "h")), 0, 0);
  CHECK("unlinkat", syscall(SYS_unlinkat, AT_FDCWD, P(base, "h2"), 0), 0, 0);
  CHECK("unlinkat-symlink", syscall(SYS_unlinkat, AT_FDCWD, P(base, "l"), 0), 0, 0);
  CHECK("unlinkat-removedir", syscall(SYS_unlinkat, AT_FDCWD, P(base, "d"), AT_REMOVEDIR), 0, 0);
  CHECK("rmdir", syscall(SYS_rmdir, P(base, "d2")), 0, 0);
  CHECK("gone", syscall(SYS_newfstatat, dfd, "h", &st, 0), -1, ENOENT);

  // through /proc/<pid>/fd/<dfd>/
  CHECK("pid-open-creat", opened(syscall(SYS_open, P(bypid, "p"), O_CREAT | O_WRONLY | O_TRUNC | O_CLOEXEC, 0644)),
        0, 0);
  CHECK("pid-stat", syscall(SYS_stat, P(bypid, "p"), &st), 0, 0);
  CHECK("pid-rename", syscall(SYS_renameat, AT_FDCWD, P(bypid, "p"), AT_FDCWD, P(bypid, "q")), 0, 0);
  CHECK("pid-unlink", syscall(SYS_unlink, P(bypid, "q")), 0, 0);
  CHECK("pid-gone", syscall(SYS_newfstatat, dfd, "q", &st, 0), -1, ENOENT);

  // REST with "..": up from DIR and back down into it by name; and a doubled slash
  snprintf(buf, sizeof(buf), "../%s/y", name);
  CHECK("dotdot", syscall(SYS_stat, P(base, buf), &st), 0, 0);
  CHECK("double-slash", syscall(SYS_stat, P(base, "/y"), &st), 0, 0);

  // a dirfd-relative call whose path is the /proc one: the dirfd is ignored, as for any absolute path
  CHECK("dirfd-ignored", syscall(SYS_newfstatat, cwd, P(base, "y"), &st, 0), 0, 0);

  // negative: an fd that is not open, an fd on a regular file, a missing name
  closed = 900;
  while (fcntl(closed, F_GETFD) != -1) ++closed;
  snprintf(buf, sizeof(buf), "/proc/self/fd/%d", closed);
  CHECK("not-open-stat", syscall(SYS_stat, P(buf, "y"), &st), -1, ENOENT);
  CHECK("not-open-creat", opened(syscall(SYS_open, P(buf, "y"), O_CREAT | O_WRONLY | O_CLOEXEC, 0644)), -1, ENOENT);
  CHECK("not-open-rename", syscall(SYS_rename, P(base, "y"), P(buf, "z")), -1, ENOENT);
  // the other path relative to a dirfd that is not open: EBADF, not the ENOENT a closed fd/N answers
  CHECK("bad-dirfd-renameat", syscall(SYS_renameat, closed, "y", AT_FDCWD, P(base, "z")), -1, EBADF);
  CHECK("bad-dirfd-linkat", syscall(SYS_linkat, AT_FDCWD, P(base, "y"), closed, "z", 0), -1, EBADF);
  ffd = syscall(SYS_openat, dfd, "y", O_RDONLY | O_CLOEXEC);
  snprintf(buf, sizeof(buf), "/proc/self/fd/%d", ffd);
  CHECK("file-fd-stat", syscall(SYS_stat, P(buf, "z"), &st), -1, ENOTDIR);
  CHECK("file-fd-creat", opened(syscall(SYS_open, P(buf, "z"), O_CREAT | O_WRONLY | O_CLOEXEC, 0644)), -1, ENOTDIR);
  CHECK("missing", syscall(SYS_stat, P(base, "nope"), &st), -1, ENOENT);
  snprintf(buf, sizeof(buf), "/proc/self/fd/0%d", dfd);  // Linux spells no fd with a leading zero
  CHECK("leading-zero", syscall(SYS_stat, P(buf, "y"), &st), -1, ENOENT);

  // the other spellings Linux follows the same way: /proc/thread-self/fd/ and /dev/fd/ (a link to /proc/self/fd)
  snprintf(buf, sizeof(buf), "/proc/thread-self/fd/%d", dfd);
  CHECK("thread-self-stat", syscall(SYS_stat, P(buf, "y"), &st), 0, 0);
  snprintf(other, sizeof(other), "/dev/fd/%d", dfd);
  CHECK("devfd-stat", syscall(SYS_stat, P(other, "y"), &st), 0, 0);
  CHECK("devfd-rename", syscall(SYS_rename, P(other, "y"), P(other, "y2")), 0, 0);
  CHECK("thread-self-rename", syscall(SYS_rename, P(buf, "y2"), P(buf, "y")), 0, 0);

  // unlink of a directory: EISDIR, as Linux answers (a BSD kernel says EPERM, and Blink looks again)
  CHECK("unlink-dir-mkdir", syscall(SYS_mkdir, P(base, "ud"), 0755), 0, 0);
  CHECK("unlink-dir", syscall(SYS_unlink, P(base, "ud")), -1, EISDIR);
  CHECK("unlink-dir-rmdir", syscall(SYS_rmdir, P(base, "ud")), 0, 0);

  // a bare chdir("/proc/self/fd/N") is fchdir(N): the same with a trailing slash, by pid, and through /dev/fd/N
  CHECK("chdir-bare", syscall(SYS_chdir, base), 0, 0);
  CHECK("chdir-bare-landed", syscall(SYS_newfstatat, AT_FDCWD, "y", &st, 0), 0, 0);
  CHECK("chdir-bare-back", syscall(SYS_fchdir, cwd), 0, 0);
  CHECK("chdir-bare-slash", syscall(SYS_chdir, P(base, "")), 0, 0);
  CHECK("chdir-bare-slash-landed", syscall(SYS_newfstatat, AT_FDCWD, "y", &st, 0), 0, 0);
  CHECK("chdir-bare-slash-back", syscall(SYS_fchdir, cwd), 0, 0);
  CHECK("chdir-bare-pid", syscall(SYS_chdir, bypid), 0, 0);
  CHECK("chdir-bare-pid-landed", syscall(SYS_newfstatat, AT_FDCWD, "y", &st, 0), 0, 0);
  CHECK("chdir-bare-pid-back", syscall(SYS_fchdir, cwd), 0, 0);
  CHECK("chdir-bare-devfd", syscall(SYS_chdir, other), 0, 0);
  CHECK("chdir-bare-devfd-landed", syscall(SYS_newfstatat, AT_FDCWD, "y", &st, 0), 0, 0);
  CHECK("chdir-bare-devfd-back", syscall(SYS_fchdir, cwd), 0, 0);
  snprintf(buf, sizeof(buf), "/proc/self/fd/%d", closed);
  CHECK("chdir-bare-not-open", syscall(SYS_chdir, buf), -1, ENOENT);
  snprintf(buf, sizeof(buf), "/proc/self/fd/%d", ffd);
  CHECK("chdir-bare-file", syscall(SYS_chdir, buf), -1, ENOTDIR);

  // readlink of a file opened through /proc/self/fd/N/y, after N is closed, names DIR/y (DIR has no symlinks in it)
  d2 = syscall(SYS_open, argv[1], O_RDONLY | O_DIRECTORY | O_CLOEXEC);
  snprintf(buf, sizeof(buf), "/proc/self/fd/%d", d2);
  fd = syscall(SYS_open, P(buf, "y"), O_RDONLY | O_CLOEXEC);
  close(d2);
  snprintf(buf, sizeof(buf), "/proc/self/fd/%ld", fd);
  snprintf(other, sizeof(other), "%s/y", argv[1]);
  errno = 0;
  n = fd < 0 ? -1 : syscall(SYS_readlink, buf, link, sizeof(link) - 1);
  if (n >= 0) link[n] = 0;
  check("readlink-recorded", n < 0 ? -1 : strcmp(link, other) ? -2 : 0, 0, 0);
  if (n >= 0 && strcmp(link, other)) printf("  readlink-recorded: got %s, want %s\n", link, other);
  if (fd >= 0) close(fd);

  // a symlink's target text that is a /proc/self/fd path is kept as written
  snprintf(other, sizeof(other), "/proc/self/fd/%d/y", dfd);
  CHECK("symlink-text", syscall(SYS_symlinkat, other, AT_FDCWD, P(base, "ls")), 0, 0);
  errno = 0;
  n = syscall(SYS_readlink, P(base, "ls"), link, sizeof(link) - 1);
  if (n >= 0) link[n] = 0;
  check("symlink-text-kept", n < 0 ? -1 : strcmp(link, other) ? -2 : 0, 0, 0);
  CHECK("symlink-text-unlink", syscall(SYS_unlink, P(base, "ls")), 0, 0);

  // tidy
  CHECK("cleanup", syscall(SYS_unlinkat, dfd, "l2", 0) | syscall(SYS_unlinkat, dfd, "y", 0), 0, 0);
  return failed;
}
