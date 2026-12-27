// denormal.c: does the guest's floating point see denormals, as x86's default MXCSR has it? (Patch 0043.) Each line's
// number is 1 when right. Exit 1 if any is 0.
#include <stdint.h>
#include <stdio.h>
#include <string.h>
typedef double V __attribute__((vector_size(16)));
int main(void) {
  volatile double tiny = 5e-324, zero = 0, two = 4.9406564584124654e-322;
  double r;
  uint64_t bits;
  int bad = 0, ok;
#define SAY(name, x) (ok = (x), bad |= !ok, printf("%s: %d\n", name, ok))
  SAY("5e-324 > 0", tiny > zero);
  SAY("5e-324 == 0 is false", !(tiny == zero));
  r = tiny + zero;
  memcpy(&bits, &r, 8);
  SAY("5e-324 + 0 stays", bits == 1);
  V a = {two, zero}, b = {tiny, tiny};
  asm volatile("minpd %1,%0" : "+x"(a) : "x"(b));
  memcpy(&bits, &a, 8);
  SAY("minpd of two denormals", bits == 1);
  asm volatile("cmpltsd %1,%0" : "+x"(a) : "x"((V){two, zero}));
  memcpy(&bits, &a, 8);
  SAY("cmpltsd of two denormals", bits == ~0ull);
  return bad;
}
