; {{name}}: a Win32 GUI program in NASM x64. Shows a message box, then a
; window with a message loop. The C runtime calls WinMain (WIN32 executable).
default rel

%define CS_VREDRAW          0x0001
%define CS_HREDRAW          0x0002
%define WS_OVERLAPPEDWINDOW 0x00CF0000
%define CW_USEDEFAULT       0x80000000
%define MB_OK               0x00
%define MB_ICONINFORMATION  0x40
%define IDC_ARROW           32512
%define COLOR_WINDOW        5
%define WM_DESTROY          0x0002
%define WM_PAINT            0x000F
%define DT_CENTER           0x01
%define DT_VCENTER          0x04
%define DT_SINGLELINE       0x20

extern MessageBoxW, RegisterClassExW, CreateWindowExW, ShowWindow, UpdateWindow
extern GetMessageW, TranslateMessage, DispatchMessageW, DefWindowProcW, PostQuitMessage
extern LoadCursorW, BeginPaint, EndPaint, GetClientRect, DrawTextW
global WinMain

section .rdata
class_name: dw __?utf16?__("{{nameIdent}}Window"), 0
title:      dw __?utf16?__("{{name}}"), 0
msg_text:   dw __?utf16?__("Hello from NASM! Click OK to open the window."), 0
greeting:   dw __?utf16?__("Hello from a NASM x64 window"), 0

section .bss
alignb 16
wc:  resb 80                ; WNDCLASSEXW
msg: resb 48                ; MSG

section .text

; int WinMain(HINSTANCE instance (rcx), HINSTANCE, LPSTR, int show (r9d))
WinMain:
    push rbx
    push rsi
    push rdi
    sub rsp, 96             ; shadow space + 8 stack arguments (CreateWindowExW)
    mov rbx, rcx            ; instance
    mov esi, r9d            ; show

    ; 1. A message box.
    xor ecx, ecx
    lea rdx, [msg_text]
    lea r8, [title]
    mov r9d, MB_OK | MB_ICONINFORMATION
    call MessageBoxW

    ; 2. Register the window class.
    lea rdi, [wc]
    mov dword [rdi], 80                       ; cbSize
    mov dword [rdi + 4], CS_HREDRAW | CS_VREDRAW
    lea rax, [WndProc]
    mov [rdi + 8], rax                        ; lpfnWndProc
    mov [rdi + 24], rbx                       ; hInstance
    xor ecx, ecx
    mov edx, IDC_ARROW
    call LoadCursorW
    mov [rdi + 40], rax                       ; hCursor
    mov qword [rdi + 48], COLOR_WINDOW + 1    ; hbrBackground
    lea rax, [class_name]
    mov [rdi + 64], rax                       ; lpszClassName
    mov rcx, rdi
    call RegisterClassExW
    test eax, eax
    jz .fail

    ; 3. Create and show the window.
    xor ecx, ecx                              ; dwExStyle
    lea rdx, [class_name]
    lea r8, [title]
    mov r9d, WS_OVERLAPPEDWINDOW
    mov dword [rsp + 32], CW_USEDEFAULT       ; x
    mov dword [rsp + 40], CW_USEDEFAULT       ; y
    mov dword [rsp + 48], 640                 ; width
    mov dword [rsp + 56], 400                 ; height
    mov qword [rsp + 64], 0                   ; parent
    mov qword [rsp + 72], 0                   ; menu
    mov [rsp + 80], rbx                       ; instance
    mov qword [rsp + 88], 0                   ; lpParam
    call CreateWindowExW
    test rax, rax
    jz .fail
    mov rdi, rax
    mov rcx, rax
    mov edx, esi
    call ShowWindow
    mov rcx, rdi
    call UpdateWindow

    ; 4. The message loop.
.loop:
    lea rcx, [msg]
    xor edx, edx
    xor r8d, r8d
    xor r9d, r9d
    call GetMessageW
    test eax, eax
    jle .done                                 ; 0: WM_QUIT, -1: error
    lea rcx, [msg]
    call TranslateMessage
    lea rcx, [msg]
    call DispatchMessageW
    jmp .loop
.done:
    mov eax, [msg + 16]                       ; WM_QUIT's wParam
    jmp .exit
.fail:
    mov eax, 1
.exit:
    add rsp, 96
    pop rdi
    pop rsi
    pop rbx
    ret

; LRESULT WndProc(HWND (rcx), UINT msg (edx), WPARAM (r8), LPARAM (r9))
; Frame: [rsp+0] shadow, [rsp+32] 5th argument, [rsp+40] PAINTSTRUCT (72),
;        [rsp+112] RECT (16), [rsp+128] HDC.
WndProc:
    push rbx
    sub rsp, 144
    cmp edx, WM_PAINT
    je .paint
    cmp edx, WM_DESTROY
    je .destroy
    add rsp, 144
    pop rbx
    jmp DefWindowProcW                        ; tail call with the same arguments
.destroy:
    xor ecx, ecx
    call PostQuitMessage
    xor eax, eax
    jmp .ret
.paint:
    mov rbx, rcx
    lea rdx, [rsp + 40]
    call BeginPaint
    mov [rsp + 128], rax
    mov rcx, rbx
    lea rdx, [rsp + 112]
    call GetClientRect
    mov rcx, [rsp + 128]
    lea rdx, [greeting]
    mov r8d, -1
    lea r9, [rsp + 112]
    mov dword [rsp + 32], DT_CENTER | DT_VCENTER | DT_SINGLELINE
    call DrawTextW
    mov rcx, rbx
    lea rdx, [rsp + 40]
    call EndPaint
    xor eax, eax
.ret:
    add rsp, 144
    pop rbx
    ret
