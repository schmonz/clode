/* netbsdnote.S: a static x86-64 Linux program that carries a NetBSD ABI note (patch 0022's fixtures).
   It writes "netbsdnote ran\n" and exits 0. The note is an allocated SHT_NOTE section, so the linker puts it in a
   PT_NOTE program header, where a NetBSD program carries its .note.netbsd.ident: owner "NetBSD", type 1
   (NT_NETBSD_IDENT), desc a 4-byte version (__NetBSD_Version__ 1101000000, NetBSD 11.1).
   Built three ways (test/baude-fixtures.cjs):
     netbsdnote-static        the NetBSD ident note alone.
     netbsdnote-multi-static  -DMULTI: a GNU ABI note (owner "GNU", type 1, NT_GNU_ABI_TAG: Linux 3.2.0) first and
                              the NetBSD note after it, in one section, so in that order in one PT_NOTE: the owner,
                              not the type, must decide, and the note need not be the first.
     badnote-static           -DBADNOTE: a NetBSD type 1 note whose descsz is hand-set to 0xfffffffd. Its desc
                              runs past the PT_NOTE's end and past the end of the file (the whole file is a few KiB),
                              and 0xfffffffd rounded up to 4 is 2^32, which is 0 in 32-bit arithmetic: a walker that
                              trusts the size, or rounds it in 32 bits, reads past the file or finds the note
                              whole. Patch 0022 takes a note only when all of it lies within its PT_NOTE and the
                              file, so this one is no NetBSD note and the program is emulated like any Linux one.
     netbsdnote-align8-static -DALIGN8: an 8-aligned note section, so the linker gives it a PT_NOTE of its own with
                              p_align 8, holding a GNU property note (owner "GNU", type 5, NT_GNU_PROPERTY_TYPE_0,
                              16-byte desc) and then the NetBSD note. In an 8-aligned segment a note's desc starts at
                              its header (12) plus name rounded up to 8 together, and the next note at desc + descsz
                              rounded up to 8: the GNU note is 32 bytes, the NetBSD one 32 (desc at 24). A walker that
                              rounds the name alone to 8 (12 + 8 = 20, not 16) misses the NetBSD note.
   cc -nostdlib -static [-DMULTI|-DBADNOTE|-DALIGN8] -o OUT netbsdnote.S */
    .globl _start
    .text
_start:
    movl $1, %eax          /* write(1, msg, 15) */
    movl $1, %edi
    leaq msg(%rip), %rsi
    movl $15, %edx
    syscall
    movl $60, %eax         /* exit(0) */
    xorl %edi, %edi
    syscall
    .section .rodata
msg: .ascii "netbsdnote ran\n"

#ifdef ALIGN8
    .section .note.netbsdnote8, "a", @note
    .p2align 3
    .long 4                /* namesz: "GNU\0" */
    .long 16               /* descsz */
    .long 5                /* NT_GNU_PROPERTY_TYPE_0 */
    .asciz "GNU"           /* 12 + 4 = 16: the desc starts here, already 8-aligned */
    .long 0xc0000002       /* GNU_PROPERTY_X86_FEATURE_1_AND */
    .long 4                /* pr_datasz */
    .long 0                /* no features */
    .long 0                /* pad to 8 */
    .long 7                /* namesz: "NetBSD\0" (this note starts at 32) */
    .long 4                /* descsz */
    .long 1                /* NT_NETBSD_IDENT */
    .asciz "NetBSD"        /* 12 + 7 = 19, rounded up to 8: the desc at 24 */
    .p2align 3
    .long 1101000000
    .p2align 3
#else
    .section .note.netbsdnote, "a", @note
    .p2align 2
#endif
#if defined(MULTI) && !defined(ALIGN8)
    .long 4                /* namesz: "GNU\0" */
    .long 16               /* descsz */
    .long 1                /* NT_GNU_ABI_TAG */
    .asciz "GNU"
    .long 0, 3, 2, 0       /* ELF_NOTE_OS_LINUX, 3.2.0 */
#endif
#ifndef ALIGN8
    .long 7                /* namesz: "NetBSD\0" */
#ifdef BADNOTE
    .long 0xfffffffd       /* descsz, hand-set: far past the PT_NOTE and the file */
#else
    .long 4                /* descsz */
#endif
    .long 1                /* NT_NETBSD_IDENT */
    .asciz "NetBSD"
    .p2align 2
    .long 1101000000
#endif
