// dnfork.c: madvise(MADV_DONTNEED) on private and shared pages after a fork, in the parent and in the child, before
// and after either side writes. Linux: a private file page reads the file again, a private anonymous page reads
// zeros, a shared page keeps its bytes, and the advice never reaches the other process. Prints "<case>: ok" per check.
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/wait.h>
#include <unistd.h>
static int fd, bad;
static void say(const char *fmt, ...) {
  char b[256];
  va_list va;
  va_start(va, fmt);
  int n = vsnprintf(b, sizeof(b), fmt, va);
  va_end(va);
  if (write(1, b, n) != n) _exit(9);
}
static int check(const char *what, const unsigned char *p, int c) {
  for (int i = 0; i < 4096; ++i)
    if (p[i] != c) { say("%s: byte %d is %#x, want %#x\n", what, i, p[i], c); return bad = 1; }
  say("%s: ok\n", what);
  return 0;
}
// one page: 'f' private file (the file holds 'F'), 'a' private anonymous, 's' shared file, 'S' shared anonymous
static unsigned char *page(int kind, int fill) {
  unsigned char *p;
  if (kind == 'f') p = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE, fd, 0);
  else if (kind == 's') p = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 4096);
  else if (kind == 'S') p = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
  else p = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (p == MAP_FAILED) { perror("mmap"); exit(2); }
  memset(p, fill, 4096);
  return p;
}
static void dontneed(unsigned char *p) {
  if (madvise(p, 4096, MADV_DONTNEED)) { perror("madvise"); _exit(2); }
}
static int discarded(int kind) { return kind == 'f' ? 'F' : 0; }
static void reap(pid_t pid) {
  int ws;
  if (waitpid(pid, &ws, 0) != pid || !WIFEXITED(ws)) { say("child died: %#x\n", ws); bad = 1; return; }
  if (WEXITSTATUS(ws)) bad = 1;
}
// The child advises (after writing 'C' if `wr`); the parent keeps its 'P'. `ro`: the page is read-only by then.
static void child_advises(int kind, const char *name, int wr, int ro) {
  char what[96];
  unsigned char *p = page(kind, 'P');
  if (ro && mprotect(p, 4096, PROT_READ)) { perror("mprotect"); exit(2); }
  pid_t pid = fork();
  if (pid == -1) { perror("fork"); exit(2); }
  if (!pid) {
    if (wr) memset(p, 'C', 4096);
    dontneed(p);
    snprintf(what, sizeof(what), "%s: child", name);
    if (check(what, p, discarded(kind))) _exit(1);
    if (!ro) {  // the page is still usable
      memset(p, 'Z', 4096);
      snprintf(what, sizeof(what), "%s: child rewrites", name);
      if (check(what, p, 'Z')) _exit(1);
    }
    _exit(0);
  }
  reap(pid);
  snprintf(what, sizeof(what), "%s: parent keeps", name);
  check(what, p, 'P');
}
// The parent advises while the child is alive (after writing 'Q' if `wr`); the child keeps its 'P'.
static void parent_advises(int kind, const char *name, int wr, int ro) {
  char what[96], c;
  int go[2];
  unsigned char *p = page(kind, 'P');
  if (ro && mprotect(p, 4096, PROT_READ)) { perror("mprotect"); exit(2); }
  if (pipe(go)) { perror("pipe"); exit(2); }
  pid_t pid = fork();
  if (pid == -1) { perror("fork"); exit(2); }
  if (!pid) {
    if (read(go[0], &c, 1) != 1) _exit(3);
    snprintf(what, sizeof(what), "%s: child keeps", name);
    _exit(check(what, p, 'P'));
  }
  if (wr) memset(p, 'Q', 4096);
  dontneed(p);
  snprintf(what, sizeof(what), "%s: parent", name);
  check(what, p, discarded(kind));
  if (!ro) {
    memset(p, 'Z', 4096);
    snprintf(what, sizeof(what), "%s: parent rewrites", name);
    check(what, p, 'Z');
  }
  if (write(go[1], "g", 1) != 1) exit(2);
  reap(pid);
  close(go[0]); close(go[1]);
}
// The parent advises after its child has exited.
static void parent_after_exit(int kind, const char *name) {
  char what[96];
  unsigned char *p = page(kind, 'P');
  pid_t pid = fork();
  if (pid == -1) { perror("fork"); exit(2); }
  if (!pid) _exit(0);
  reap(pid);
  dontneed(p);
  snprintf(what, sizeof(what), "%s: parent", name);
  check(what, p, discarded(kind));
}
// A shared page keeps its bytes when the child advises, in the child and in the parent.
static void shared(int kind, const char *name) {
  char what[96];
  unsigned char *p = page(kind, 'P');
  pid_t pid = fork();
  if (pid == -1) { perror("fork"); exit(2); }
  if (!pid) {
    dontneed(p);
    snprintf(what, sizeof(what), "%s: child", name);
    _exit(check(what, p, 'P'));
  }
  reap(pid);
  dontneed(p);
  snprintf(what, sizeof(what), "%s: parent", name);
  check(what, p, 'P');
}
int main(void) {
  char path[] = "dnfork.XXXXXX";
  unsigned char buf[8192];
  if ((fd = mkstemp(path)) == -1) { perror("mkstemp"); return 2; }
  unlink(path);
  memset(buf, 'F', 4096);
  memset(buf + 4096, 'G', 4096);
  if (write(fd, buf, 8192) != 8192) { perror("write"); return 2; }
  child_advises('f', "file child-no-write", 0, 0);
  child_advises('f', "file child-wrote", 1, 0);
  child_advises('f', "file read-only child-no-write", 0, 1);
  parent_advises('f', "file parent-child-alive", 0, 0);
  parent_advises('f', "file parent-wrote-child-alive", 1, 0);
  parent_advises('f', "file read-only parent-child-alive", 0, 1);
  parent_after_exit('f', "file parent-child-exited");
  child_advises('a', "anon child-no-write", 0, 0);
  child_advises('a', "anon child-wrote", 1, 0);
  parent_advises('a', "anon parent-child-alive", 0, 0);
  parent_advises('a', "anon parent-wrote-child-alive", 1, 0);
  parent_after_exit('a', "anon parent-child-exited");
  shared('s', "shared-file");
  shared('S', "shared-anon");
  say("done\n");
  return bad;
}
