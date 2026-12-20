// addcf.c: is CF right after a JIT-compiled `add`/`adc` with a sign-extended negative immediate?
// loop32: claude 2.1.353's countdown (`add $0xffffffff,%r15d; jb`, 41 83 c7 ff) must run exactly 3 times.
// The setc variants compare CF against a C reference for many x. Each runs 100000 times so the JIT compiles it.
// Exit 0 = all right; 1 = some wrong (printed).
#include <stdio.h>
#include <stdint.h>
__attribute__((noinline)) long loop32(void) { long trips = 0;
  asm volatile("mov $2,%%r15d\n1:\n\tinc %0\n\tcmp $1000,%0\n\tjae 2f\n\tadd $0xffffffff,%%r15d\n\tjb 1b\n2:"
               : "+r"(trips) :: "r15", "cc"); return trips; }
#define CF(name, T, insn, pre) \
  __attribute__((noinline)) int name(T x) { unsigned char c; \
    asm volatile(pre insn "\n\tsetc %1" : "+r"(x), "=r"(c) :: "cc"); return c; }
CF(add32, uint32_t, "add $-1,%k0", "")        // 83 /0 ff: Blink sign-extends the imm to 64 bits
CF(add32b, uint32_t, "add $-16,%k0", "")
CF(add16, uint16_t, "add $-1,%w0", "")        // 66 83 /0 ff
CF(add8, uint8_t, "add $-1,%b0", "")          // 80 /0 ff
CF(adc32, uint32_t, "adc $-1,%k0", "clc\n\t") // 83 /2 ff, carry in = 0
static int want(uint64_t x, uint64_t imm, int bits) {
  uint64_t m = (1ull << bits) - 1;
  return ((x & m) + (imm & m)) > m;
}
int main(void) {
  long bad = 0, w;
  w = 0;
  for (int i = 0; i < 100000; ++i) w += loop32() != 3;
  printf("loop32: %ld of 100000 wrong\n", w);
  bad += w;
  static const uint32_t xs[] = {0, 1, 2, 15, 16, 17, 0x7f, 0x80, 0xff, 0x100, 0xffff, 0x10000, 0x7fffffff, 0xffffffff};
  const unsigned nx = sizeof xs / sizeof *xs;
  for (int k = 0; k < 5; ++k) {
    static const char *names[] = {"add32", "add32b", "add16", "add8", "adc32"};
    static const uint64_t imms[] = {(uint64_t)-1, (uint64_t)-16, (uint64_t)-1, (uint64_t)-1, (uint64_t)-1};
    static const int bits[] = {32, 32, 16, 8, 32};
    w = 0;
    for (int i = 0; i < 100000; ++i) {
      uint32_t x = xs[i % nx];
      int got;
      switch (k) {
        case 0: got = add32(x); break;
        case 1: got = add32b(x); break;
        case 2: got = add16(x); break;
        case 3: got = add8(x); break;
        default: got = adc32(x); break;
      }
      int exp = want(x, imms[k], bits[k]);
      if (got != exp && w++ < 2) printf("  %s x=%#x CF=%d want %d\n", names[k], x, got, exp);
    }
    printf("%s: %ld of 100000 wrong\n", names[k], w);
    bad += w;
  }
  return bad != 0;
}
