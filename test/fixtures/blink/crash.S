
    .globl _start
    .text
_start:
    movl $97, %eax             /* getrlimit(RLIMIT_CORE, &lim) */
    movl $4, %edi
    leaq lim(%rip), %rsi
    syscall
    movq lim(%rip), %rax
    orq  lim+8(%rip), %rax
    leaq zero(%rip), %rsi
    testq %rax, %rax
    jz   say
    leaq some(%rip), %rsi
say:
    movl $1, %eax
    movl $1, %edi
    movl $7, %edx
    syscall
    movl $39, %eax             /* getpid */
    syscall
    movl %eax, %edi
    movl $11, %esi             /* SIGSEGV */
    movl $62, %eax             /* kill */
    syscall
    movl $60, %eax
    movl $3, %edi
    syscall
    .data
lim:  .quad 0, 0
zero: .ascii "core 0\n"
some: .ascii "core 1\n"
