/* {{name}}: a Win32 GUI program in C. Per-monitor DPI aware (manifest), with a
   dark title bar when Windows uses dark mode. */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <dwmapi.h>
#include <tchar.h>

#include "resource.h"

#ifndef DWMWA_USE_IMMERSIVE_DARK_MODE
#define DWMWA_USE_IMMERSIVE_DARK_MODE 20
#endif

static const TCHAR kClassName[] = TEXT("{{nameIdent}}Window");

static BOOL SystemUsesDarkMode(void) {
    DWORD value = 1, size = sizeof value;
    /* AppsUseLightTheme = 0 means the user chose dark mode. */
    if (RegGetValue(HKEY_CURRENT_USER, TEXT("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize"),
                    TEXT("AppsUseLightTheme"), RRF_RT_REG_DWORD, NULL, &value, &size) != ERROR_SUCCESS)
        return FALSE;
    return value == 0;
}

static void ApplyTitleBarTheme(HWND hwnd) {
    BOOL dark = SystemUsesDarkMode();
    DwmSetWindowAttribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, &dark, sizeof dark);
}

static void Paint(HWND hwnd) {
    PAINTSTRUCT ps;
    HDC dc = BeginPaint(hwnd, &ps);
    RECT rc;
    GetClientRect(hwnd, &rc);
    int height = -MulDiv(16, (int)GetDpiForWindow(hwnd), 72);
    HFONT font = CreateFont(height, 0, 0, 0, FW_NORMAL, FALSE, FALSE, FALSE, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS,
                            CLIP_DEFAULT_PRECIS, CLEARTYPE_QUALITY, DEFAULT_PITCH, TEXT("Segoe UI"));
    HGDIOBJ old = SelectObject(dc, font);
    SetBkMode(dc, TRANSPARENT);
    DrawText(dc, TEXT("Hello from {{name}}"), -1, &rc, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
    SelectObject(dc, old);
    DeleteObject(font);
    EndPaint(hwnd, &ps);
}

static LRESULT CALLBACK WndProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
    switch (msg) {
    case WM_CREATE:
        ApplyTitleBarTheme(hwnd);
        return 0;
    case WM_SETTINGCHANGE:
        if (lParam && lstrcmp((LPCTSTR)lParam, TEXT("ImmersiveColorSet")) == 0)
            ApplyTitleBarTheme(hwnd);
        return 0;
    case WM_DPICHANGED: {
        const RECT *r = (const RECT *)lParam;
        SetWindowPos(hwnd, NULL, r->left, r->top, r->right - r->left, r->bottom - r->top,
                     SWP_NOZORDER | SWP_NOACTIVATE);
        return 0;
    }
    case WM_PAINT:
        Paint(hwnd);
        return 0;
    case WM_DESTROY:
        PostQuitMessage(0);
        return 0;
    }
    return DefWindowProc(hwnd, msg, wParam, lParam);
}

int WINAPI WinMain(HINSTANCE instance, HINSTANCE prev, LPSTR cmdLine, int show) {
    (void)prev;
    (void)cmdLine;
    WNDCLASSEX wc = {0};
    wc.cbSize = sizeof wc;
    wc.lpfnWndProc = WndProc;
    wc.hInstance = instance;
    wc.hIcon = LoadIcon(instance, MAKEINTRESOURCE(IDI_APP));
    wc.hIconSm = wc.hIcon;
    wc.hCursor = LoadCursor(NULL, IDC_ARROW);
    wc.hbrBackground = (HBRUSH)(COLOR_WINDOW + 1);
    wc.lpszClassName = kClassName;
    if (!RegisterClassEx(&wc))
        return 1;

    UINT dpi = GetDpiForSystem();
    HWND hwnd = CreateWindowEx(0, kClassName, TEXT("{{name}}"), WS_OVERLAPPEDWINDOW, CW_USEDEFAULT, CW_USEDEFAULT,
                               MulDiv(640, (int)dpi, 96), MulDiv(400, (int)dpi, 96), NULL, NULL, instance, NULL);
    if (!hwnd)
        return 1;
    ShowWindow(hwnd, show);
    UpdateWindow(hwnd);

    MSG msg;
    while (GetMessage(&msg, NULL, 0, 0) > 0) {
        TranslateMessage(&msg);
        DispatchMessage(&msg);
    }
    return (int)msg.wParam;
}
