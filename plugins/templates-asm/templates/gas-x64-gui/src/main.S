/* {{name}}: a Win32 GUI program in GAS x64 (Intel syntax). The C preprocessor
   supplies the Win32 constants (win32.h). A message box, then a window with
   a message loop; every function has SEH unwind information. */
#include "win32.h"

    .intel_syntax noprefix
    .section .rdata,"dr"
class_name: .asciz "{{nameIdent}}Window"
title:      .asciz "{{name}}"
msg_text:   .asciz "Hello from GAS! Click OK to open the window."
greeting:   .asciz "Hello from a GAS x64 window"

    .bss
    .p2align 4
wc:  .space WNDCLASSEXA_size
msg: .space MSG_size

    .text
/* int WinMain(HINSTANCE instance (rcx), HINSTANCE, LPSTR, int show (r9d)) */
    .globl WinMain
    .def WinMain; .scl 2; .type 32; .endef
    .seh_proc WinMain
WinMain:
    push rbx
    .seh_pushreg rbx
    push rsi
    .seh_pushreg rsi
    push rdi
    .seh_pushreg rdi
    sub rsp, 96                 /* shadow space + 8 stack arguments */
    .seh_stackalloc 96
    .seh_endprologue
    mov rbx, rcx
    mov esi, r9d

    /* 1. A message box. */
    xor ecx, ecx
    lea rdx, [rip + msg_text]
    lea r8, [rip + title]
    mov r9d, MB_OK | MB_ICONINFORMATION
    call MessageBoxA

    /* 2. Register the window class. */
    lea rdi, [rip + wc]
    mov dword ptr [rdi], WNDCLASSEXA_size
    mov dword ptr [rdi + WNDCLASSEX_style], CS_HREDRAW | CS_VREDRAW
    lea rax, [rip + WndProc]
    mov [rdi + WNDCLASSEX_wndproc], rax
    mov [rdi + WNDCLASSEX_instance], rbx
    xor ecx, ecx
    mov edx, IDC_ARROW
    call LoadCursorA
    mov [rdi + WNDCLASSEX_cursor], rax
    mov qword ptr [rdi + WNDCLASSEX_background], COLOR_WINDOW + 1
    lea rax, [rip + class_name]
    mov [rdi + WNDCLASSEX_classname], rax
    mov rcx, rdi
    call RegisterClassExA
    test eax, eax
    jz 3f

    /* 3. Create and show the window. */
    xor ecx, ecx
    lea rdx, [rip + class_name]
    lea r8, [rip + title]
    mov r9d, WS_OVERLAPPEDWINDOW
    mov dword ptr [rsp + 32], CW_USEDEFAULT
    mov dword ptr [rsp + 40], CW_USEDEFAULT
    mov dword ptr [rsp + 48], 640
    mov dword ptr [rsp + 56], 400
    mov qword ptr [rsp + 64], 0
    mov qword ptr [rsp + 72], 0
    mov [rsp + 80], rbx
    mov qword ptr [rsp + 88], 0
    call CreateWindowExA
    test rax, rax
    jz 3f
    mov rdi, rax
    mov rcx, rax
    mov edx, esi
    call ShowWindow
    mov rcx, rdi
    call UpdateWindow

    /* 4. The message loop. */
1:  lea rcx, [rip + msg]
    xor edx, edx
    xor r8d, r8d
    xor r9d, r9d
    call GetMessageA
    test eax, eax
    jle 2f
    lea rcx, [rip + msg]
    call TranslateMessage
    lea rcx, [rip + msg]
    call DispatchMessageA
    jmp 1b
2:  mov eax, dword ptr [rip + msg + MSG_wParam]
    jmp 4f
3:  mov eax, 1
4:  add rsp, 96
    pop rdi
    pop rsi
    pop rbx
    ret
    .seh_endproc

/* LRESULT WndProc(HWND (rcx), UINT msg (edx), WPARAM (r8), LPARAM (r9))
   Frame: [rsp+0] shadow, [rsp+32] 5th argument, [rsp+40] PAINTSTRUCT,
          [rsp+112] RECT, [rsp+128] HDC. */
    .def WndProc; .scl 3; .type 32; .endef
    .seh_proc WndProc
WndProc:
    push rbx
    .seh_pushreg rbx
    sub rsp, 144
    .seh_stackalloc 144
    .seh_endprologue
    cmp edx, WM_PAINT
    je 1f
    cmp edx, WM_DESTROY
    je 2f
    add rsp, 144
    pop rbx
    jmp DefWindowProcA          /* tail call with the same arguments */
2:  xor ecx, ecx
    call PostQuitMessage
    xor eax, eax
    jmp 9f
1:  mov rbx, rcx
    lea rdx, [rsp + 40]
    call BeginPaint
    mov [rsp + 128], rax
    mov rcx, rbx
    lea rdx, [rsp + 112]
    call GetClientRect
    mov rcx, [rsp + 128]
    lea rdx, [rip + greeting]
    mov r8d, -1
    lea r9, [rsp + 112]
    mov dword ptr [rsp + 32], DT_CENTER | DT_VCENTER | DT_SINGLELINE
    call DrawTextA
    mov rcx, rbx
    lea rdx, [rsp + 40]
    call EndPaint
    xor eax, eax
9:  add rsp, 144
    pop rbx
    ret
    .seh_endproc
