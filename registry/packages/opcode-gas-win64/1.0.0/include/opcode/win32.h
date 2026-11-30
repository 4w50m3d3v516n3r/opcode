/* opcode-gas-win64 1.0.0 - common Win32 constants for .S files (plain
   numbers: GNU as does not accept the C suffixes of <winuser.h>).
   MIT License, part of Opcode's assembly package registry. */
#ifndef OPCODE_GAS_WIN32_H
#define OPCODE_GAS_WIN32_H

/* GetStdHandle */
#define STD_INPUT_HANDLE        -10
#define STD_OUTPUT_HANDLE       -11
#define STD_ERROR_HANDLE        -12

/* MessageBox */
#define MB_OK                   0x00000000
#define MB_OKCANCEL             0x00000001
#define MB_YESNO                0x00000004
#define MB_ICONERROR            0x00000010
#define MB_ICONQUESTION         0x00000020
#define MB_ICONWARNING          0x00000030
#define MB_ICONINFORMATION      0x00000040
#define IDOK                    1
#define IDCANCEL                2
#define IDYES                   6
#define IDNO                    7

/* Window styles and messages */
#define WS_OVERLAPPEDWINDOW     0x00CF0000
#define WS_VISIBLE              0x10000000
#define CW_USEDEFAULT           0x80000000
#define CS_VREDRAW              0x0001
#define CS_HREDRAW              0x0002
#define SW_SHOW                 5
#define SW_SHOWNORMAL           1
#define WM_CREATE               0x0001
#define WM_DESTROY              0x0002
#define WM_SIZE                 0x0005
#define WM_PAINT                0x000F
#define WM_CLOSE                0x0010
#define WM_QUIT                 0x0012
#define WM_KEYDOWN              0x0100
#define WM_COMMAND              0x0111
#define IDC_ARROW               32512
#define COLOR_WINDOW            5

/* Memory */
#define MEM_COMMIT              0x00001000
#define MEM_RESERVE             0x00002000
#define MEM_RELEASE             0x00008000
#define PAGE_READWRITE          0x04

/* Files */
#define GENERIC_READ            0x80000000
#define GENERIC_WRITE           0x40000000
#define FILE_SHARE_READ         0x00000001
#define CREATE_ALWAYS           2
#define OPEN_EXISTING           3
#define FILE_ATTRIBUTE_NORMAL   0x00000080

#endif
