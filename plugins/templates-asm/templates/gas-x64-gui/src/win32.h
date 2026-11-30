/* Win32 constants for the C preprocessor. <winuser.rh> has many of them, but
   with C suffixes (0x00C00000L) that GNU as does not accept. */
#pragma once
#define CS_VREDRAW          0x0001
#define CS_HREDRAW          0x0002
#define WS_OVERLAPPEDWINDOW 0x00CF0000
#define CW_USEDEFAULT       0x80000000
#define MB_OK               0x00
#define MB_ICONINFORMATION  0x40
#define IDC_ARROW           32512
#define COLOR_WINDOW        5
#define WM_DESTROY          0x0002
#define WM_PAINT            0x000F
#define DT_CENTER           0x01
#define DT_VCENTER          0x04
#define DT_SINGLELINE       0x20

/* x64 structure layouts */
#define WNDCLASSEXA_size        80
#define WNDCLASSEX_style         4
#define WNDCLASSEX_wndproc       8
#define WNDCLASSEX_instance     24
#define WNDCLASSEX_cursor       40
#define WNDCLASSEX_background   48
#define WNDCLASSEX_classname    64
#define MSG_size                48
#define MSG_wParam              16
