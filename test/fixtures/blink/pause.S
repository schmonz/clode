
    .globl _start
    .text
_start:
    cmpq $2, (%rsp)
    jge  hi
    movl $1, %eax
    movl $1, %edi
    leaq paused(%rip), %rsi
    movl $7, %edx
    syscall
    movl $34, %eax
    syscall
hi:
    movl $1, %eax
    movl $1, %edi
    leaq msg(%rip), %rsi
    movl $6, %edx
    syscall
    movl $60, %eax
    xorl %edi, %edi
    syscall
    .data
msg: .ascii "hello\n"
paused: .ascii "paused\n"
