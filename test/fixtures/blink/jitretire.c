
#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#define NFUNC 8192
#define FUNCSZ 1024
#define ROUNDS 4
static atomic_int stop;
static void *spinner(void *arg) {
  unsigned long x = 1, sum = 0, n = 0, y = 1, s2 = 0, i;
  (void)arg;
  while (!atomic_load_explicit(&stop, memory_order_relaxed)) {
    x = x * 6364136223846793005ul + 1442695040888963407ul;
    sum += x >> 33;
    ++n;
  }
  for (i = 0; i < n; ++i) {
    y = y * 6364136223846793005ul + 1442695040888963407ul;
    s2 += y >> 33;
  }
  return (void *)(unsigned long)(sum == s2 && n > 0);
}
int main(void) {
  unsigned char *code, *p;
  unsigned long want = 0, got = 0, r;
  pthread_t th;
  void *ok;
  int f, j, k;
  code = mmap(0, (unsigned long)NFUNC * FUNCSZ, PROT_READ | PROT_WRITE | PROT_EXEC,
              MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (code == MAP_FAILED) { perror("mmap"); return 2; }
  for (f = 0; f < NFUNC; ++f) {  // f(): rax = 0; rax += imm, many times; ret
    p = code + (unsigned long)f * FUNCSZ;
    *p++ = 0x31, *p++ = 0xc0;  // xor %eax,%eax
    for (j = 0; p + 7 < code + (unsigned long)(f + 1) * FUNCSZ; ++j) {
      unsigned imm = (unsigned)(f * 131 + j * 7) & 0x7fffffff;
      *p++ = 0x48, *p++ = 0x05;  // add $imm,%rax
      memcpy(p, &imm, 4), p += 4;
      want += imm;
    }
    *p++ = 0xc3;  // ret
  }
  want *= ROUNDS;
  if (pthread_create(&th, 0, spinner, 0)) { perror("pthread_create"); return 2; }
  for (k = 0; k < ROUNDS; ++k) {
    for (f = 0; f < NFUNC; ++f) {
      r = ((unsigned long (*)(void))(code + (unsigned long)f * FUNCSZ))();
      got += r;
    }
  }
  atomic_store(&stop, 1);
  pthread_join(th, &ok);
  printf("calls=%s spinner=%s\n", got == want ? "ok" : "BAD", ok ? "ok" : "BAD");
  return !(got == want && ok);
}
