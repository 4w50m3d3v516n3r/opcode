; opcode-nasm-win64 1.0.0 - Win64 function helpers for NASM with SEH unwind
; data, so debuggers and C++ exceptions can walk through NASM functions.
; MIT License, part of Opcode's assembly package registry.
;
;   %include "opcode/win64.inc"
;
;   FUNC sum_scaled              ; global label; starts recording the prologue
;       PUSH_NONVOL rbx          ; push + UWOP_PUSH_NONVOL
;       PUSH_NONVOL rsi
;       ALLOC_STACK 40           ; sub rsp + UWOP_ALLOC_SMALL/LARGE
;       END_PROLOGUE
;       ...                      ; body (may call other functions)
;       EPILOGUE                 ; add rsp, pops in reverse order, ret
;   ENDFUNC                      ; emits .pdata/.xdata for the function
;
; Leaf functions (no calls, no stack changes) can use LEAF_FUNC/ENDFUNC.
; Keep rsp 16-byte aligned at calls: 8 (return address) + 8 per push +
; ALLOC_STACK must be a multiple of 16, and ALLOC_STACK includes the
; 32 bytes of shadow space (SHADOW_SPACE) for the functions you call.

%ifndef OPCODE_NASM_WIN64_INC
%define OPCODE_NASM_WIN64_INC

%define SHADOW_SPACE 32

; Register numbers used by Win64 unwind codes.
%macro OPCODE_REGNUM 1
  %ifidni %1, rax
    %assign __opcode_reg 0
  %elifidni %1, rcx
    %assign __opcode_reg 1
  %elifidni %1, rdx
    %assign __opcode_reg 2
  %elifidni %1, rbx
    %assign __opcode_reg 3
  %elifidni %1, rsp
    %assign __opcode_reg 4
  %elifidni %1, rbp
    %assign __opcode_reg 5
  %elifidni %1, rsi
    %assign __opcode_reg 6
  %elifidni %1, rdi
    %assign __opcode_reg 7
  %elifidni %1, r8
    %assign __opcode_reg 8
  %elifidni %1, r9
    %assign __opcode_reg 9
  %elifidni %1, r10
    %assign __opcode_reg 10
  %elifidni %1, r11
    %assign __opcode_reg 11
  %elifidni %1, r12
    %assign __opcode_reg 12
  %elifidni %1, r13
    %assign __opcode_reg 13
  %elifidni %1, r14
    %assign __opcode_reg 14
  %elifidni %1, r15
    %assign __opcode_reg 15
  %else
    %error "PUSH_NONVOL: not a 64-bit general-purpose register"
  %endif
%endmacro

%macro FUNC 1
  %push opcode_func
  %define %$name %1
  %assign %$ncodes 0
  %assign %$nslots 0
  %assign %$npush 0
  %assign %$alloc 0
  %assign %$prolog 0
  global %1
  %1:
%endmacro

%macro LEAF_FUNC 1
  FUNC %1
%endmacro

%macro PUSH_NONVOL 1
  push %1
  %$after%[%$ncodes]:
  OPCODE_REGNUM %1
  %assign %$code%[%$ncodes] (__opcode_reg << 4)         ; UWOP_PUSH_NONVOL = 0
  %assign %$big%[%$ncodes] -1
  %define %$pushed%[%$npush] %1
  %assign %$npush %$npush + 1
  %assign %$ncodes %$ncodes + 1
  %assign %$nslots %$nslots + 1
%endmacro

%macro ALLOC_STACK 1
  %if (%1) % 8 != 0 || (%1) < 8
    %error "ALLOC_STACK: the size must be a positive multiple of 8"
  %endif
  sub rsp, %1
  %$after%[%$ncodes]:
  %if (%1) <= 128
    %assign %$code%[%$ncodes] ((((%1) - 8) / 8) << 4) | 2  ; UWOP_ALLOC_SMALL
    %assign %$big%[%$ncodes] -1
    %assign %$nslots %$nslots + 1
  %else
    %assign %$code%[%$ncodes] 1                            ; UWOP_ALLOC_LARGE, info 0
    %assign %$big%[%$ncodes] (%1) / 8
    %assign %$nslots %$nslots + 2
  %endif
  %assign %$alloc %$alloc + (%1)
  %assign %$ncodes %$ncodes + 1
%endmacro

%macro END_PROLOGUE 0
  %$endprolog:
  %assign %$prolog 1
%endmacro

%macro EPILOGUE 0
  %if %$alloc
    add rsp, %$alloc
  %endif
  %assign %%i %$npush
  %rep %$npush
    %assign %%i %%i - 1
    pop %$pushed%[%%i]
  %endrep
  ret
%endmacro

%macro ENDFUNC 0
  %$end:
  [section .pdata rdata align=4]
    dd %$name wrt ..imagebase
    dd %$end wrt ..imagebase
    dd %$unwind wrt ..imagebase
  [section .xdata rdata align=8]
  %$unwind:
    db 1                                   ; version 1, no flags
  %if %$prolog
    db %$endprolog - %$name                ; prologue size
  %else
    db 0
  %endif
    db %$nslots                            ; unwind code slots
    db 0                                   ; no frame register
  %assign %%i %$ncodes
  %rep %$ncodes
    %assign %%i %%i - 1
    db %$after%[%%i] - %$name, %$code%[%%i]
    %if %$big%[%%i] >= 0
      dw %$big%[%%i]
    %endif
  %endrep
  %if %$nslots % 2
    dw 0                                   ; keep the code array 4-byte aligned
  %endif
  __?SECT?__
  %pop
%endmacro

%endif
