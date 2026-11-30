/* Registry sample: opcode-gas-win64 (Intel syntax) */
#include "opcode/win64-intel.inc"
#include "opcode/win32.h"
    .intel_syntax noprefix
    .section .rdata,"dr"
msg: .asciz "Hello from opcode-gas-win64"
FUNC main
    PROLOGUE 32, rbx
    lea rcx, [rip + msg]
    call puts
    mov ebx, -STD_OUTPUT_HANDLE
    lea eax, [rbx - 11]
    EPILOGUE 32, rbx
ENDFUNC
