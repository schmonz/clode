
    .globl _start
    .text
_start:
    movl $0x14c, %eax
    syscall
    movl $1, %eax
    movl $1, %edi
    leaq msg(%rip), %rsi
    movl $7, %edx
    syscall
    movl $60, %eax
    xorl %edi, %edi
    syscall
    .data
msg: .ascii "logged\n"
