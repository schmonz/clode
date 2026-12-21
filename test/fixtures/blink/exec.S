
    .globl _start
    .text
_start:
    movq (%rsp), %rcx
    leaq 16(%rsp), %rsi
    movq (%rsi), %rdi
    leaq 16(%rsp,%rcx,8), %rdx
    movl $59, %eax
    syscall
    movl $60, %eax
    movl $127, %edi
    syscall
