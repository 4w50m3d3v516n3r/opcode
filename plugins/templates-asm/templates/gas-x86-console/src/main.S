/* {{name}}: GAS x86 (32-bit) console program. cdecl: arguments on the stack,
   the caller removes them; C symbols carry a leading underscore on Win32;
   ebx, esi, edi and ebp are preserved. Build with the x86 architecture
   (MSYS2 MINGW32). */

{{#gasSyntax_intel}}
    .intel_syntax noprefix
    .section .rdata,"dr"
hello:   .asciz "Hello from {{name}} (GAS x86, Intel syntax)!\n"
fmt_sum: .asciz "sum(1..%d) = %d\n"

    .text
/* int __cdecl sum_to(int n) */
    .globl _sum_to
_sum_to:
    mov ecx, [esp + 4]
    xor eax, eax
    test ecx, ecx
    jle 2f
1:  add eax, ecx
    dec ecx
    jnz 1b
2:  ret

    .globl _main
_main:
    push ebp
    mov ebp, esp
    push ebx
    and esp, -16              /* 16-byte aligned stack for the calls */
    sub esp, 16
    mov dword ptr [esp], offset hello
    call _printf
    mov ebx, 10
    mov [esp], ebx
    call _sum_to
    mov dword ptr [esp], offset fmt_sum
    mov [esp + 4], ebx
    mov [esp + 8], eax
    call _printf
    xor eax, eax
    lea esp, [ebp - 4]
    pop ebx
    pop ebp
    ret
{{/gasSyntax_intel}}
{{#gasSyntax_att}}
    .section .rdata,"dr"
hello:   .asciz "Hello from {{name}} (GAS x86, AT&T syntax)!\n"
fmt_sum: .asciz "sum(1..%d) = %d\n"

    .text
/* int __cdecl sum_to(int n) */
    .globl _sum_to
_sum_to:
    movl 4(%esp), %ecx
    xorl %eax, %eax
    testl %ecx, %ecx
    jle 2f
1:  addl %ecx, %eax
    decl %ecx
    jnz 1b
2:  ret

    .globl _main
_main:
    pushl %ebp
    movl %esp, %ebp
    pushl %ebx
    andl $-16, %esp           /* 16-byte aligned stack for the calls */
    subl $16, %esp
    movl $hello, (%esp)
    call _printf
    movl $10, %ebx
    movl %ebx, (%esp)
    call _sum_to
    movl $fmt_sum, (%esp)
    movl %ebx, 4(%esp)
    movl %eax, 8(%esp)
    call _printf
    xorl %eax, %eax
    leal -4(%ebp), %esp
    popl %ebx
    popl %ebp
    ret
{{/gasSyntax_att}}
