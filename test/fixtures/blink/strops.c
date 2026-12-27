// strops.c: three results that Blink's string and masked moves got wrong on every host. (Patch 0048.)
// scas: the flags are those of al - (%rdi), not of (%rdi) - al. lodsl: clears the upper half of rax. maskmovdqu
// across the end of a page: the bytes whose mask bit is clear stay as they were. Prints a line each, 1 when right.
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
int main(void) {
  int bad = 0, ok;
#define SAY(name, x) (ok = (x), bad |= !ok, printf("%s: %d\n", name, ok))
  static uint8_t two = 2;
  static uint32_t word = 0x89abcdef;
  uint8_t cf, sf;
  void *p = &two;
  asm volatile("scasb; setc %0; sets %1" : "=&q"(cf), "=&q"(sf), "+D"(p) : "a"(1) : "cc", "memory");
  SAY("scasb, 1 against 2, borrows", cf == 1 && sf == 1);
  p = &two;
  asm volatile("scasb; setc %0; sets %1" : "=&q"(cf), "=&q"(sf), "+D"(p) : "a"(3) : "cc", "memory");
  SAY("scasb, 3 against 2, doesn't", cf == 0 && sf == 0);
  uint64_t a = ~0ull;
  p = &word;
  asm volatile("lodsl" : "+a"(a), "+S"(p) :: "memory");
  SAY("lodsl clears the upper half of rax", a == 0x89abcdef);
  uint8_t *pg = mmap(0, 8192, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0), data[16], mask[16];
  if (pg == MAP_FAILED) return 2;
  int wrong = 0;
  for (int i = 0; i < 16; i++) data[i] = i + 1, mask[i] = i % 3 ? 0 : 0x80;
  for (int at = 0; at <= 16; at++) {
    uint8_t *q = pg + 4096 - at;
    memset(q - 8, 0xa5, 32);
    asm volatile("movdqu %1,%%xmm0; movdqu %2,%%xmm1; maskmovdqu %%xmm1,%%xmm0" :: "D"(q), "m"(data), "m"(mask)
                 : "xmm0", "xmm1", "memory");
    for (int i = -8; i < 24; i++) wrong += q[i] != (i >= 0 && i < 16 && i % 3 == 0 ? i + 1 : 0xa5);
  }
  SAY("maskmovdqu across a page", !wrong);
  return bad;
}
