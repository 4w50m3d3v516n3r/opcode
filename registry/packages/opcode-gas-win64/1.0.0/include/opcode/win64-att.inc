/* opcode-gas-win64 1.0.0 - Win64 function helpers for GNU as, AT&T syntax.
   MIT License, part of Opcode's assembly package registry.

   In a .S file (the C preprocessor runs first):

     #include "opcode/win64-att.inc"
     FUNC sum_scaled
         PROLOGUE 40, %rbx, %rsi    // pushes, subq $40, SEH directives
         ...                        // body
         EPILOGUE 40, %rbx, %rsi    // same list: addq, pops in reverse, ret
     ENDFUNC

   Every push and stack allocation is described with .seh_* directives, so
   debuggers and C++ exceptions can walk through the function. Keep rsp
   16-byte aligned at calls: 8 + 8 * pushes + size = multiple of 16, and the
   size includes 32 bytes of shadow space (SHADOW_SPACE). */
#ifndef OPCODE_GAS_WIN64_ATT_INC
#define OPCODE_GAS_WIN64_ATT_INC

#define SHADOW_SPACE 32

    .macro FUNC name
    .text
    .globl \name
    .def \name; .scl 2; .type 32; .endef
    .seh_proc \name
\name:
    .endm

    .macro ENDFUNC
    .seh_endproc
    .endm

    .macro OPCODE_PUSH regs:vararg
    .irp r, \regs
    pushq \r
    .seh_pushreg \r
    .endr
    .endm

    .macro PROLOGUE size, regs:vararg
    .ifnb \regs
    OPCODE_PUSH \regs
    .endif
    .if \size
    subq $\size, %rsp
    .seh_stackalloc \size
    .endif
    .seh_endprologue
    .endm

    /* Pops the registers in reverse order. */
    .macro OPCODE_POP_REVERSE first, rest:vararg
    .ifnb \rest
    OPCODE_POP_REVERSE \rest
    .endif
    popq \first
    .endm

    .macro EPILOGUE size, regs:vararg
    .if \size
    addq $\size, %rsp
    .endif
    .ifnb \regs
    OPCODE_POP_REVERSE \regs
    .endif
    ret
    .endm

    /* A leaf function: no calls, no stack changes. */
    .macro LEAF_FUNC name
    FUNC \name
    .seh_endprologue
    .endm

#endif
