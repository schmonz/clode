// bench.c: a CPU-bound guest for comparing Blink's JIT with its interpreter: an LCG + xorshift mix over n steps
// (argv[1], default 200000000), whose sum is printed, so a wrong JIT can't look fast. From the plan 2b NetBSD spike.
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
int main(int argc, char **argv) {
  uint64_t n = argc > 1 ? strtoull(argv[1], 0, 10) : 200000000ull, x = 88172645463325252ull, s = 0;
  for (uint64_t i = 0; i < n; ++i) {
    x = x * 6364136223846793005ull + 1442695040888963407ull;
    x ^= x >> 29;
    s += x & 0xffff;
  }
  printf("n=%llu s=%llu\n", (unsigned long long)n, (unsigned long long)s);
  return 0;
}
