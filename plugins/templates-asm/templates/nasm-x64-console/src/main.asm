; {{name}}: NASM x64 console program, linked by GCC against the C runtime.
;
; Win64 calling convention: integer arguments in rcx, rdx, r8, r9; the caller
; reserves 32 bytes of shadow space and keeps rsp 16-byte aligned at every
; call; rbx, rbp, rsi, rdi and r12-r15 must be preserved.
default rel

extern printf
global main

section .rdata
hello:   db "Hello from {{name}} (NASM x64)!", 10, 0
fmt_sum: db "sum(1..%d) = %d", 10, 0

section .text

; int sum_to(int n): 1 + 2 + ... + n (a leaf function: no stack frame)
sum_to:
    xor eax, eax
    test ecx, ecx
    jle .done
.loop:
    add eax, ecx
    dec ecx
    jnz .loop
.done:
    ret

main:
    push rbx                ; preserved register; also realigns rsp to 16
    sub rsp, 32             ; shadow space for the calls below

    lea rcx, [hello]
    call printf

    mov ebx, 10
    mov ecx, ebx
    call sum_to

    lea rcx, [fmt_sum]
    mov edx, ebx            ; %d: n
    mov r8d, eax            ; %d: the sum
    call printf

    xor eax, eax            ; return 0
    add rsp, 32
    pop rbx
    ret
