; {{name}}: NASM x86 (32-bit) console program (-f win32, set by CMake).
; cdecl: arguments pushed right to left, the caller removes them; C symbols
; carry a leading underscore; ebx, esi, edi and ebp are preserved.
extern _printf
global _main

section .rdata
hello:   db "Hello from {{name}} (NASM x86)!", 10, 0
fmt_sum: db "sum(1..%d) = %d", 10, 0

section .text

; int __cdecl sum_to(int n)
_sum_to:
    mov ecx, [esp + 4]
    xor eax, eax
    test ecx, ecx
    jle .done
.loop:
    add eax, ecx
    dec ecx
    jnz .loop
.done:
    ret

_main:
    push ebx
    push hello
    call _printf
    add esp, 4

    mov ebx, 10
    push ebx
    call _sum_to
    add esp, 4

    push eax                ; the sum
    push ebx                ; n
    push fmt_sum
    call _printf
    add esp, 12

    xor eax, eax
    pop ebx
    ret
