; Registry sample: opcode-nasm-win64 (FUNC/PUSH_NONVOL/ALLOC_STACK/ENDFUNC)
%include "opcode/win64.inc"
%include "opcode/win32.inc"
default rel
extern puts

FUNC main
    PUSH_NONVOL rbx
    ALLOC_STACK 32
    END_PROLOGUE
    lea rcx, [msg]
    call puts
    mov ebx, STD_OUTPUT_HANDLE
    neg ebx
    lea eax, [rbx - 11]
    EPILOGUE
ENDFUNC

section .rdata
msg: db "Hello from opcode-nasm-win64", 0
