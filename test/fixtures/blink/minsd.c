// minsd.c: does Blink JIT a RIP-relative SSE scalar load to the right address? Each variant loops past the JIT
// threshold and checks the value it loaded. Exit 0 = every load right; 1 = a wrong value (printed); SIGSEGV = fault.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
static const double K[4] __attribute__((aligned(16))) = {2.5, 1e300, -1e300, 42.0};
static long word;
__attribute__((noinline)) double plain(double x) {        // minsd K(%rip),x
  asm volatile("minsd %1,%0" : "+x"(x) : "m"(K[0]));
  return x;
}
__attribute__((noinline)) double aftercas(double x) {     // lock cmpxchg; minsd K(%rip),x
  long old = 0, nw = 0;
  asm volatile("lock cmpxchgq %2,%1\n\tminsd %4,%0" : "+x"(x), "+m"(word), "+r"(nw), "+a"(old) : "m"(K[0])
               : "memory", "cc");
  return x;
}
__attribute__((noinline)) double addsd(double x) {        // addsd K(%rip),x, another sd op
  asm volatile("addsd %1,%0" : "+x"(x) : "m"(K[3]));
  return x;
}
int main(int argc, char **argv) {
  const char *v = argc > 1 ? argv[1] : "plain";
  long n = argc > 2 ? atol(argv[2]) : 200000, bad = 0;
  for (long i = 0; i < n; ++i) {
    double x = (double)(i % 5), want, got;
    if (!strcmp(v, "plain")) { got = plain(x); want = x < 2.5 ? x : 2.5; }
    else if (!strcmp(v, "aftercas")) { word = 0; got = aftercas(x); want = x < 2.5 ? x : 2.5; }
    else { got = addsd(x); want = x + 42.0; }
    if (got != want) { if (bad++ < 3) printf("%s i=%ld x=%g got=%g want=%g\n", v, i, x, got, want); }
  }
  printf("%s: %ld of %ld wrong\n", v, bad, n);
  return bad != 0;
}
