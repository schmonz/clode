/* A musl guest for the packaged baude memory-choice test. */
.globl _start, L_partial, L_partial_second
.text
_start:
  mov $40, %edi
  mov $2, %esi
  call L_partial
  mov $1, %edi
  lea plain(%rip), %rsi
  mov $3, %edx
  cmp $42, %eax
  je print
  cmp $1042, %eax
  jne fail
  lea lifted(%rip), %rsi
  mov $5, %edx
print:
  mov $1, %eax
  syscall
  xor %edi, %edi
  jmp done
fail:
  mov $1, %edi
done:
  mov $60, %eax
  syscall
L_partial:
  mov %rdi, %rax
L_partial_second:
  add %rsi, %rax
  ret
.section .rodata
plain: .ascii "42\n"
lifted: .ascii "1042\n"
.section .note.GNU-stack,"",@progbits
