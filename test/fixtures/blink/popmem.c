// popmem.c: `pop 8(%rsp)`: the address of a popped operand is made from the value rsp has after the pop. (Patch 0044.)
// f(v, w, out): with 24 bytes of frame, stores v at 0(%rsp), pushes w, pops it to 8(%rsp), and gives back the frame.
#include <stdio.h>
void f(unsigned long, unsigned long, unsigned long *);
asm(".text\n.globl f\nf:\n\tsub $24,%rsp\n\tmovq $0x77,16(%rsp)\n\tmovq $0x66,8(%rsp)\n\tmov %rdi,(%rsp)\n\tpush %rsi\n"
    "\tpop 8(%rsp)\n\tpop (%rdx)\n\tpop 8(%rdx)\n\tpop 16(%rdx)\n\tret\n");
int main(void) {
  unsigned long o[3];
  f(0x1111, 0x2222, o);
  printf("%lx %lx %lx\n", o[0], o[1], o[2]);
  return !(o[0] == 0x1111 && o[1] == 0x2222 && o[2] == 0x77);
}
