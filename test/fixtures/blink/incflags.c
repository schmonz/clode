// INC propagates a carry out of the low nibble into AF and preserves CF.
#include <stdint.h>
#include <stdio.h>

#define CHECK(suffix, operand, constraint)                                      \
  do {                                                                         \
    uint64_t value = i, flags;                                                 \
    __asm__ volatile("bt $0,%2; inc" suffix " " operand "; pushfq; pop %0"      \
                     : "=r"(flags), constraint(value) : "r"(carry) : "cc");    \
    if ((flags & 17) != (carry | ((i & 15) == 15 ? 16 : 0))) ++wrong;         \
  } while (0)

int main(void) {
  unsigned wrong = 0;
  for (unsigned i = 0; i < 512; ++i) {
    for (unsigned carry = 0; carry < 2; ++carry) {
      CHECK("b", "%b1", "+q");
      CHECK("w", "%w1", "+r");
      CHECK("l", "%k1", "+r");
      CHECK("q", "%1", "+r");
      CHECK("b", "%1", "+m");
      CHECK("w", "%1", "+m");
      CHECK("l", "%1", "+m");
      CHECK("q", "%1", "+m");
    }
  }
  printf("inc: %u of 8192 wrong\n", wrong);
  return wrong != 0;
}
