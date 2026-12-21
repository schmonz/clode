
    .globl _start
    .text
_start:
    movq (%rsp), %r12          /* argc */
    leaq 8(%rsp), %r13         /* argv */
    movq $1, %r14
next:
    cmpq %r12, %r14
    jge done
    movq (%r13,%r14,8), %rsi
    xorl %edx, %edx
len:
    cmpb $0, (%rsi,%rdx)
    je write
    incq %rdx
    jmp len
write:
    movl $1, %eax
    movl $1, %edi
    syscall
    pushq $10
    movl $1, %eax
    movl $1, %edi
    movq %rsp, %rsi
    movl $1, %edx
    syscall
    popq %rax
    incq %r14
    jmp next
done:
    movl $60, %eax
    xorl %edi, %edi
    syscall
