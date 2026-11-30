/* {{name}}: GAS x64 console program with SEH unwind information.
   .S files go through the C preprocessor first, so #define and #include work.
   Win64 ABI: arguments in rcx, rdx, r8, r9; 32 bytes of shadow space; rsp
   16-byte aligned at calls; rbx, rbp, rsi, rdi, r12-r15 are preserved. */
#define EXIT_OK 0

{{#gasSyntax_intel}}
    .intel_syntax noprefix
    .section .rdata,"dr"
hello:   .asciz "Hello from {{name}} (GAS x64, Intel syntax)!\n"
fmt_sum: .asciz "sum(1..%d) = %d\n"

    .text
/* int sum_to(int n): a leaf function */
    .globl sum_to
    .def sum_to; .scl 2; .type 32; .endef
    .seh_proc sum_to
sum_to:
    .seh_endprologue
    xor eax, eax
    test ecx, ecx
    jle 2f
1:  add eax, ecx
    dec ecx
    jnz 1b
2:  ret
    .seh_endproc

    .globl main
    .def main; .scl 2; .type 32; .endef
    .seh_proc main
main:
    push rbx
    .seh_pushreg rbx
    sub rsp, 32
    .seh_stackalloc 32
    .seh_endprologue
    lea rcx, [rip + hello]
    call printf
    mov ebx, 10
    mov ecx, ebx
    call sum_to
    lea rcx, [rip + fmt_sum]
    mov edx, ebx
    mov r8d, eax
    call printf
    mov eax, EXIT_OK
    add rsp, 32
    pop rbx
    ret
    .seh_endproc
{{/gasSyntax_intel}}
{{#gasSyntax_att}}
    .section .rdata,"dr"
hello:   .asciz "Hello from {{name}} (GAS x64, AT&T syntax)!\n"
fmt_sum: .asciz "sum(1..%d) = %d\n"

    .text
/* int sum_to(int n): a leaf function */
    .globl sum_to
    .def sum_to; .scl 2; .type 32; .endef
    .seh_proc sum_to
sum_to:
    .seh_endprologue
    xorl %eax, %eax
    testl %ecx, %ecx
    jle 2f
1:  addl %ecx, %eax
    decl %ecx
    jnz 1b
2:  ret
    .seh_endproc

    .globl main
    .def main; .scl 2; .type 32; .endef
    .seh_proc main
main:
    pushq %rbx
    .seh_pushreg %rbx
    subq $32, %rsp
    .seh_stackalloc 32
    .seh_endprologue
    leaq hello(%rip), %rcx
    call printf
    movl $10, %ebx
    movl %ebx, %ecx
    call sum_to
    leaq fmt_sum(%rip), %rcx
    movl %ebx, %edx
    movl %eax, %r8d
    call printf
    movl $EXIT_OK, %eax
    addq $32, %rsp
    popq %rbx
    ret
    .seh_endproc
{{/gasSyntax_att}}
