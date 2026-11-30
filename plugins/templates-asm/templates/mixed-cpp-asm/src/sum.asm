; NASM half of the mixed C++/assembly sample (Win64 ABI).
;
; Arguments: rcx, rdx, r8, r9. Volatile: rax, rcx, rdx, r8-r11, xmm0-xmm5.
; Non-volatile (callee saves): rbx, rbp, rdi, rsi, r12-r15, xmm6-xmm15.
; At a call, rsp is 16-byte aligned and 32 bytes of shadow space are reserved.
default rel
section .text
global sum_i64_nasm, map_sum_nasm

; int64_t sum_i64_nasm(const int64_t *values (rcx), size_t count (rdx))
; A leaf function that does not touch the stack needs no unwind data.
sum_i64_nasm:
    xor eax, eax
    test rdx, rdx
    jz .done
.loop:
    add rax, [rcx]
    add rcx, 8
    dec rdx
    jnz .loop
.done:
    ret

; int64_t map_sum_nasm(const int64_t *values (rcx), size_t count (rdx),
;                      int64_t (*fn)(int64_t) (r8))
; Keeps its state in non-volatile registers across the calls to fn. The
; unwind data below (.pdata/.xdata) describes this prologue, so exceptions
; thrown by fn and debuggers can walk through this function.
map_sum_nasm:
    push rbx                ; values
.p1:
    push rsi                ; count
.p2:
    push rdi                ; fn
.p3:
    push r12                ; running sum
.p4:
    sub rsp, 40             ; 32 shadow + 8 to realign: 8 (return) + 32 + 40 = 80
.p5:
    mov rbx, rcx
    mov rsi, rdx
    mov rdi, r8
    xor r12d, r12d
    test rsi, rsi
    jz .done
.loop:
    mov rcx, [rbx]
    call rdi
    add r12, rax
    add rbx, 8
    dec rsi
    jnz .loop
.done:
    mov rax, r12
    add rsp, 40
    pop r12
    pop rdi
    pop rsi
    pop rbx
    ret
.end:

; Unwind information for map_sum_nasm (NASM has no SEH directives).
section .pdata rdata align=4
    dd map_sum_nasm wrt ..imagebase
    dd map_sum_nasm.end wrt ..imagebase
    dd map_sum_unwind wrt ..imagebase

section .xdata rdata align=8
map_sum_unwind:
    db 1                                ; version 1, no flags
    db map_sum_nasm.p5 - map_sum_nasm   ; prologue size
    db 5                                ; unwind codes
    db 0                                ; no frame register
    ; codes, last prologue instruction first: (offset, op | info << 4)
    db map_sum_nasm.p5 - map_sum_nasm, 0x42   ; UWOP_ALLOC_SMALL, (40 - 8) / 8 = 4
    db map_sum_nasm.p4 - map_sum_nasm, 0xC0   ; UWOP_PUSH_NONVOL r12
    db map_sum_nasm.p3 - map_sum_nasm, 0x70   ; UWOP_PUSH_NONVOL rdi
    db map_sum_nasm.p2 - map_sum_nasm, 0x60   ; UWOP_PUSH_NONVOL rsi
    db map_sum_nasm.p1 - map_sum_nasm, 0x30   ; UWOP_PUSH_NONVOL rbx
    dw 0                                ; pad to an even number of codes
