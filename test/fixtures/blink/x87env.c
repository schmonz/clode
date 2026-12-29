// x87env.c: fnstenv's 28 bytes and fnsave's 108, stored across the end of a page. (Patch 0045.) Blink put what crossed
// a page through a buffer of 10 bytes on its own stack. The bytes around the operand must stay as they were.
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
typedef uint8_t u8;
int main(void) {
  int bad = 0;
  u8 *pg = mmap(0, 8192, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0), want[108];
  if (pg == MAP_FAILED) return 2;
  for (int save = 0; save < 2; save++) {
    int n = save ? 108 : 28, wrong = 0;
    for (int at = 0; at <= n; at++) {  // from wholly in the second page to wholly in the first
      u8 *p = pg + 4096 - at;
      for (int same = 1; same >= 0; same--) {  // first within a page, to know what's right
        u8 *q = same ? pg + 1024 : p;
        memset(q - 16, 0xa5, n + 32);
        if (save) asm volatile("fninit; fld1; fldpi; fnsave (%0)" :: "r"(q) : "memory");
        else asm volatile("fninit; fld1; fldpi; fnstenv (%0); fninit" :: "r"(q) : "memory");
        memset(q + 12, 0, 16);  // where the last instruction and operand were: not the same for both
        if (same) memcpy(want, q, n);
        else if (memcmp(want, q, n)) wrong++;
        for (int i = 0; i < 16; i++) if (q[-1 - i] != 0xa5 || q[n + i] != 0xa5) { wrong++; break; }
      }
    }
    printf("%s: %d of %d places wrong\n", save ? "fnsave" : "fnstenv", wrong, n + 1);
    bad |= wrong;
  }
  return bad != 0;
}
