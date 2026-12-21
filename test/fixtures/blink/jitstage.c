// jitstage.c: threads keep making new JIT code, so Blink retires its blocks again and again, and keep re-running the
// code they made recently, whose paths jump straight into older paths. The first HUB functions are hubs:
// `body: add $imm,%rax...; ret`. Every other function f is `entry: xor %eax,%eax; add $imm,%rax...; jmp body(f % HUB)`.
// The hubs are called before each chunk of entries, so an entry's path is made while its hub's is installed, and
// Connect() makes its jmp a direct jump into the hub's block. A hub made just after a retirement sits in the oldest
// block, which is the first one handed out after the next retirement. If an entry's path is installed just after a
// retirement took its hub's block, re-running it jumps into that block once it is handed out again (patch 0015, on
// hosts without rwx memory).
// argv: [threads=4] [rounds=4] [functions=4096]. Exit 0 = every sum right; 1 = wrong sums (counted); a crash is a
// signal. Built -mno-red-zone: a hub is called from inline asm.
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#define FUNCSZ 512
#define NADD 40
#define HUB 16
#define CHUNK 32
#define RECENT 2048
static unsigned char *code;
static unsigned long *want;
static long nfunc, rounds;
static unsigned char *fn(long f) { return code + f * FUNCSZ; }
static unsigned long call_hub(long h) {
  unsigned long r = 0;
  asm volatile("call *%1" : "+a"(r) : "r"(fn(h)) : "memory", "cc");
  return r;
}
static unsigned long call_entry(long f) { return ((unsigned long (*)(void))fn(f))(); }
static void *worker(void *arg) {
  long t = (long)arg, bad = 0, n = nfunc - HUB, r, i, k, h, f;
  for (r = 0; r < rounds; ++r) {
    for (i = 0; i < n; i += CHUNK) {
      for (h = 0; h < HUB; ++h) bad += call_hub(h) != want[h];
      for (k = i; k < i + CHUNK && k < n; ++k) {  // new code
        f = HUB + (k + t * n / 4) % n;
        bad += call_entry(f) != want[f];
      }
      for (k = i > RECENT ? i - RECENT : 0; k < i; ++k) {  // recent code
        f = HUB + (k + t * n / 4) % n;
        bad += call_entry(f) != want[f];
      }
    }
  }
  return (void *)bad;
}
int main(int argc, char **argv) {
  long nthr = argc > 1 ? atol(argv[1]) : 4, f, j, bad = 0;
  pthread_t th[64];
  void *res;
  unsigned char *p;
  unsigned imm;
  rounds = argc > 2 ? atol(argv[2]) : 4;
  nfunc = argc > 3 ? atol(argv[3]) : 4096;
  if (nthr < 1 || nthr > 64 || rounds < 1 || nfunc <= HUB) { fprintf(stderr, "bad arguments\n"); return 2; }
  code = mmap(0, nfunc * FUNCSZ, PROT_READ | PROT_WRITE | PROT_EXEC, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  want = calloc(nfunc, sizeof(*want));
  if (code == MAP_FAILED || !want) { perror("alloc"); return 2; }
  for (f = 0; f < nfunc; ++f) {
    p = fn(f);
    if (f >= HUB) *p++ = 0x31, *p++ = 0xc0;  // xor %eax,%eax
    for (j = 0; j < NADD; ++j) {
      imm = (unsigned)(f * 131 + j * 7 + 1) & 0x7fffffff;
      *p++ = 0x48, *p++ = 0x05, memcpy(p, &imm, 4), p += 4;  // add $imm,%rax
      want[f] += imm;
    }
    if (f < HUB) {
      *p++ = 0xc3;  // ret
    } else {
      *p++ = 0xe9;  // jmp hub
      imm = (unsigned)(fn(f % HUB) - (p + 4));
      memcpy(p, &imm, 4), p += 4;
      want[f] += want[f % HUB];
    }
  }
  for (f = 0; f < nthr; ++f) {
    if (pthread_create(th + f, 0, worker, (void *)f)) { perror("pthread_create"); return 2; }
  }
  for (f = 0; f < nthr; ++f) {
    pthread_join(th[f], &res);
    bad += (long)res;
  }
  printf("threads=%ld rounds=%ld functions=%ld wrong=%ld\n", nthr, rounds, nfunc, bad);
  return bad != 0;
}
