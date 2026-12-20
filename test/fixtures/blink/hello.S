/* hello-x64-static: tiny static x86-64 Linux ELF for the Blink build test.
   No argument: write "hello\n". Any argument: call eventfd2(0, 0), write 8 bytes
   to it and read them back; print "efd ok\n" on success, "efd fail\n" otherwise.
   Built by the test with: cc -nostdlib -static -o hello-x64-static hello.S */
    .globl _start
    .text
_start:
    cmpq $2, (%rsp)
    jge  efd
    movl $1, %eax          /* write(1, hello, 6) */
    movl $1, %edi
    leaq hello(%rip), %rsi
    movl $6, %edx
    syscall
    jmp  exit0
efd:
    subq $64, %rsp
    movl $290, %eax        /* eventfd2(0, 0) */
    xorl %edi, %edi
    xorl %esi, %esi
    syscall
    testl %eax, %eax
    js   fail
    movl %eax, %ebx
    movq $1, 8(%rsp)
    movl $1, %eax          /* write(efd, &1, 8) */
    movl %ebx, %edi
    leaq 8(%rsp), %rsi
    movl $8, %edx
    syscall
    cmpq $8, %rax
    jne  fail
    movq $0, 16(%rsp)
    xorl %eax, %eax        /* read(efd, buf, 8) */
    movl %ebx, %edi
    leaq 16(%rsp), %rsi
    movl $8, %edx
    syscall
    cmpq $8, %rax
    jne  fail
    cmpq $1, 16(%rsp)
    jne  fail
    movl $1, %eax
    movl $1, %edi
    leaq ok(%rip), %rsi
    movl $7, %edx
    syscall
exit0:
    movl $60, %eax
    xorl %edi, %edi
    syscall
fail:
    movl $1, %eax
    movl $1, %edi
    leaq bad(%rip), %rsi
    movl $9, %edx
    syscall
    movl $60, %eax
    movl $1, %edi
    syscall
    .section .rodata
hello: .ascii "hello\n"
ok:    .ascii "efd ok\n"
bad:   .ascii "efd fail\n"
