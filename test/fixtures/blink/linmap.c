// Direct-memory mappings and faults, checked against native Linux first.
#define _GNU_SOURCE
#include <errno.h>
#include <setjmp.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/wait.h>
#include <unistd.h>

enum { PG = 4096 };
static sigjmp_buf jump;
static volatile sig_atomic_t fault_code;
static volatile uintptr_t fault_addr;
static void fault(int signo, siginfo_t *info, void *context) {
  fault_code = info->si_code;
  fault_addr = (uintptr_t)info->si_addr;
  siglongjmp(jump, 1);
}
static int say(const char *name, int right) {
  if (right) printf("%s: ok\n", name);
  else printf("%s: FAIL errno=%d fault_code=%d fault_addr=%#lx\n",
              name, errno, fault_code, (unsigned long)fault_addr);
  return !right;
}
static int check_fault(volatile char *addr, int write, int code) {
  fault_code = 0;
  fault_addr = 0;
  if (!sigsetjmp(jump, 1)) {
    if (write) *addr = 1;
    else (void)*addr;
    return 0;
  }
  return fault_code == code && fault_addr == (uintptr_t)addr;
}
int main(int argc, char **argv) {
  int bad = 0, fd, status;
  char *p, *q;
  char file[] = "/tmp/linmap.XXXXXX";
  struct sigaction sa = {0};
  if (argc > 1) return strcmp(argv[1], "child") != 0;
  p = mmap(0, 32ULL << 30, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE, -1, 0);
  q = mmap(0, 1ULL << 30, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  int reserve = p != MAP_FAILED && q != MAP_FAILED;
  if (reserve) {
    q[0] = 1;
    q[(1ULL << 30) - PG] = 2;
    reserve = q[0] == 1 && q[(1ULL << 30) - PG] == 2;
  }
  bad += say("reserve", reserve);
  if (p != MAP_FAILED) munmap(p, 32ULL << 30);
  if (q != MAP_FAILED) munmap(q, 1ULL << 30);

  fd = mkstemp(file);
  p = mmap(0, 4 * PG, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  int bss = fd >= 0 && p != MAP_FAILED;
  if (bss) {
    char page[PG];
    memset(page, 7, sizeof(page));
    for (int i = 0; i < 3; i++) if (write(fd, page, PG) != PG) bss = 0;
    p[3 * PG] = 9;
    if (bss) bss = mmap(p, 3 * PG, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_FIXED, fd, 0) == p;
    if (bss) bss = mmap(p + 2 * PG, 0x800, PROT_READ | PROT_WRITE,
                         MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0) == p + 2 * PG;
    if (bss) bss = p[2 * PG] == 0 && p[3 * PG] == 9;
  }
  bad += say("bss-tail", bss);
  if (p != MAP_FAILED) munmap(p, 4 * PG);
  if (fd >= 0) { close(fd); unlink(file); }

  p = mmap((void *)0, PG, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0);
  bad += say("null-guard", p == 0 || (p == MAP_FAILED && errno == EPERM));
  if (p == 0) munmap(p, PG);

  sa.sa_sigaction = fault;
  sa.sa_flags = SA_SIGINFO;
  sigemptyset(&sa.sa_mask);
  sigaction(SIGSEGV, &sa, 0);
  p = mmap(0, PG, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  int prot = p != MAP_FAILED && mprotect(p, PG, PROT_READ) == 0;
  if (prot) prot = check_fault(p, 1, SEGV_ACCERR);
  bad += say("prot-fault", prot);
  if (p != MAP_FAILED) munmap(p, PG);
  bad += say("unmapped-fault", check_fault((char *)0x123456789000ULL, 0, SEGV_MAPERR));

  pid_t child = fork();
  if (child == 0) { execl(argv[0], argv[0], "child", (char *)0); _exit(127); }
  int exec_right = child > 0 && waitpid(child, &status, 0) == child && WIFEXITED(status) && WEXITSTATUS(status) == 0;
  bad += say("exec-xstack", exec_right);
  return !!bad;
}
