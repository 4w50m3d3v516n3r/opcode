; NASMX sample: PROC/INVOKE with the C runtime, linked by GCC (win64)
%include 'nasmx.inc'
%include 'win32/windows.inc'

IMPORT puts, ptrdiff_t str
IMPORT GetTickCount

global main

[section .text]
proc main, ptrdiff_t argc, ptrdiff_t argv
locals none
    invoke puts, szHello
    invoke GetTickCount
    return 0
endproc

[section .data]
    szHello: db "Hello from NASMX", 0
