// lockatomic.c: is a locked instruction atomic against the other locked instructions on the same operand? (Patches
// 0047 to 0051.) One thread adds 2 to a quadword N times with `lock addq`; the other changes its lowest bit N times with
// the instruction under test, an even number of times in all. On x86 no change is lost, so it ends as 2N. Blink does
// some of these with the host's atomics and some under a lock of its own, and those know nothing of each other.
// "word": the operand is aligned. "line": it crosses a cache line. "page": it crosses a page, where Blink under -m works
// on a copy. (cmpxchg16b faults unless it's aligned.) Prints "PLACE NAME: L of R rounds lost something" for each, and
// exits 1 if any did. "xor" on an aligned word is the control: Blink always had that right.
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <sys/mman.h>
typedef uint64_t u64;
typedef u64 __attribute__((aligned(1))) w64;
enum { N = 50000, ROUNDS = 5 };
static volatile w64 *w;
static pthread_barrier_t go;
static void *adder(void *arg) {
  (void)arg;
  pthread_barrier_wait(&go);
  for (int i = 0; i < N; i++) asm volatile("lock addq $2,%0" : "+m"(*w)::"cc");
  return 0;
}
static void xor1(void) { asm volatile("lock xorq $1,%0" : "+m"(*w)::"cc"); }
static void incdec(void) { asm volatile("lock incq %0; lock decq %0" : "+m"(*w)::"cc"); }
static void xadd(void) {
  u64 a = 1, b = -1;
  asm volatile("lock xaddq %1,%0; lock xaddq %2,%0" : "+m"(*w), "+r"(a), "+r"(b)::"cc");
}
static void btc(void) { asm volatile("lock btcq $0,%0" : "+m"(*w)::"cc"); }
static void btsbtr(void) { asm volatile("lock btsq $0,%0; lock btrq $0,%0" : "+m"(*w)::"cc"); }
static void cmpxchg(void) {
  uint8_t ok;
  do {
    u64 o = *w;
    asm volatile("lock cmpxchgq %2,%0; sete %1" : "+m"(*w), "=q"(ok) : "r"(o ^ 1), "a"(o) : "cc");
  } while (!ok);
}
static void cmpxchg8b(void) {
  uint8_t ok;
  do {
    u64 o = *w, n = o ^ 1;
    asm volatile("lock cmpxchg8b %0; sete %1" : "+m"(*w), "=q"(ok) : "a"((uint32_t)o), "d"((uint32_t)(o >> 32)),
                 "b"((uint32_t)n), "c"((uint32_t)(n >> 32)) : "cc");
  } while (!ok);
}
static void cmpxchg16b(void) {
  uint8_t ok;
  do {
    u64 o = w[0], h = w[1];
    asm volatile("lock cmpxchg16b %0; sete %1" : "+m"(*(volatile u64(*)[2])w), "=q"(ok), "+a"(o), "+d"(h)
                 : "b"(o ^ 1), "c"(h + 1) : "cc");
  } while (!ok);
}
int main(void) {
  static const struct { const char *name; void (*f)(void); } t[] = {{"xor", xor1}, {"inc-dec", incdec}, {"xadd", xadd},
      {"btc", btc}, {"bts-btr", btsbtr}, {"cmpxchg", cmpxchg}, {"cmpxchg8b", cmpxchg8b}, {"cmpxchg16b", cmpxchg16b}};
  static const struct { const char *name; int at; } place[] = {{"word", 64}, {"line", 61}, {"page", 4093}};
  char *pg = mmap(0, 8192, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  int bad = 0;
  if (pg == MAP_FAILED) return 2;
  pthread_barrier_init(&go, 0, 2);
  for (int p = 0; p < 3; p++) {
    w = (volatile w64 *)(pg + place[p].at);
    for (unsigned k = 0; k < sizeof t / sizeof *t - !!p; k++) {
      int lost = 0;
      for (int r = 0; r < ROUNDS; r++) {
        pthread_t th;
        w[0] = 0;
        w[1] = 0;
        if (pthread_create(&th, 0, adder, 0)) return 2;
        pthread_barrier_wait(&go);
        for (int i = 0; i < N; i++) t[k].f();
        pthread_join(th, 0);
        lost += w[0] != 2ull * N;
      }
      printf("%s %s: %d of %d rounds lost something\n", place[p].name, t[k].name, lost, ROUNDS);
      bad |= lost;
    }
  }
  // a cmpxchg8b that fails loads edx:eax, which clears the upper halves of rdx and rax
  u64 a = ~0ull, d = ~0ull;
  w[0] = 0x0000000200000001;
  asm volatile("lock cmpxchg8b %0" : "+m"(w[0]), "+a"(a), "+d"(d) : "b"(0), "c"(0) : "cc");
  printf("cmpxchg8b that fails: rax=%llx rdx=%llx\n", (unsigned long long)a, (unsigned long long)d);
  return bad || a != 1 || d != 2;
}
