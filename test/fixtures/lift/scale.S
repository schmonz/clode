// 256 functions of 256 register increments each, separated by NOPs.
// The final one-increment function puts this just over 65536 runs.
// Each increment uses LEA and preserves flags.
.text
.globl _start, L_first, L_last, L_end
_start:
  xor %eax,%eax
  lea L_first(%rip),%rdx
  lea L_last(%rip),%rcx
1:
  call *%rdx
  add $1025,%rdx
  cmp %rcx,%rdx
  jb 1b
  call L_last
  cmp $65537,%eax
  setne %dil
  movzbl %dil,%edi
  mov $60,%eax
  syscall
L_first:
.rept 256
  .rept 256
    lea 1(%rax),%eax
    nop
  .endr
  ret
.endr
L_last:
  lea 1(%rax),%eax
  ret
L_end:
.section .note.GNU-stack,"",@progbits
