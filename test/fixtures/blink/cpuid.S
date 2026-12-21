.globl _start
.text
_start:
 movl $1,%eax
 xorl %ecx,%ecx
 cpuid
 shrl $28,%ecx
 andl $1,%ecx
 movl %ecx,%r12d
 movl $7,%eax
 xorl %ecx,%ecx
 cpuid
 shrl $5,%ebx
 andl $1,%ebx
 leal (%rbx,%r12,2),%ebx
 addb $48,%bl
 movb %bl,-1(%rsp)
 movl $1,%eax
 movl $1,%edi
 leaq -1(%rsp),%rsi
 movl $1,%edx
 syscall
 movl $60,%eax
 xorl %edi,%edi
 syscall
