/* mmap(NULL, argv[1] bytes, PROT_READ|PROT_WRITE, MAP_SHARED|MAP_ANONYMOUS), touch both ends, print "mapped"
   (exit 0), or "nomap" (exit 1) if the mmap fails. argv[1] is a decimal byte count. */
.globl _start
.text
_start:
 movq 16(%rsp),%rsi
 xorl %r12d,%r12d
1: movzbl (%rsi),%eax
 subl $48,%eax
 cmpl $9,%eax
 ja 2f
 imulq $10,%r12,%r12
 addq %rax,%r12
 incq %rsi
 jmp 1b
2: movl $9,%eax
 xorl %edi,%edi
 movq %r12,%rsi
 movl $3,%edx
 movl $0x21,%r10d
 movq $-1,%r8
 xorl %r9d,%r9d
 syscall
 cmpq $-4096,%rax
 ja fail
 movb $1,(%rax)
 leaq -1(%r12),%rcx
 movb $1,(%rax,%rcx)
 leaq ok(%rip),%rsi
 movl $7,%edx
 xorl %ebx,%ebx
 jmp out
fail:
 leaq bad(%rip),%rsi
 movl $6,%edx
 movl $1,%ebx
out:
 movl $1,%eax
 movl $1,%edi
 syscall
 movl $60,%eax
 movl %ebx,%edi
 syscall
.section .rodata
ok: .ascii "mapped\n"
bad: .ascii "nomap\n"
