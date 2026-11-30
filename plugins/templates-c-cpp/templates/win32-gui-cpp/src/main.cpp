// {{name}}: a Win32 GUI program in C++. Per-monitor DPI aware (manifest), with
// a dark title bar when Windows uses dark mode.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <dwmapi.h>

#include "resource.h"

namespace {

constexpr DWORD kUseImmersiveDarkMode = 20;  // DWMWA_USE_IMMERSIVE_DARK_MODE
constexpr const TCHAR* kClassName = TEXT("{{nameIdent}}Window");

bool SystemUsesDarkMode() {
    DWORD value = 1;
    DWORD size = sizeof value;
    // AppsUseLightTheme = 0 means the user chose dark mode.
    if (RegGetValue(HKEY_CURRENT_USER, TEXT("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize"),
                    TEXT("AppsUseLightTheme"), RRF_RT_REG_DWORD, nullptr, &value, &size) != ERROR_SUCCESS)
        return false;
    return value == 0;
}

void ApplyTitleBarTheme(HWND hwnd) {
    BOOL dark = SystemUsesDarkMode();
    DwmSetWindowAttribute(hwnd, kUseImmersiveDarkMode, &dark, sizeof dark);
}

class MainWindow {
public:
    bool Create(HINSTANCE instance, int show) {
        WNDCLASSEX wc{};
        wc.cbSize = sizeof wc;
        wc.lpfnWndProc = &MainWindow::Proc;
        wc.hInstance = instance;
        wc.hIcon = LoadIcon(instance, MAKEINTRESOURCE(IDI_APP));
        wc.hIconSm = wc.hIcon;
        wc.hCursor = LoadCursor(nullptr, IDC_ARROW);
        wc.hbrBackground = reinterpret_cast<HBRUSH>(COLOR_WINDOW + 1);
        wc.lpszClassName = kClassName;
        if (!RegisterClassEx(&wc)) return false;
        const int dpi = static_cast<int>(GetDpiForSystem());
        hwnd_ = CreateWindowEx(0, kClassName, TEXT("{{name}}"), WS_OVERLAPPEDWINDOW, CW_USEDEFAULT, CW_USEDEFAULT,
                               MulDiv(640, dpi, 96), MulDiv(400, dpi, 96), nullptr, nullptr, instance, this);
        if (!hwnd_) return false;
        ShowWindow(hwnd_, show);
        UpdateWindow(hwnd_);
        return true;
    }

private:
    static LRESULT CALLBACK Proc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
        if (msg == WM_NCCREATE) {
            auto* cs = reinterpret_cast<CREATESTRUCT*>(lParam);
            SetWindowLongPtr(hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(cs->lpCreateParams));
        }
        auto* self = reinterpret_cast<MainWindow*>(GetWindowLongPtr(hwnd, GWLP_USERDATA));
        return self ? self->Handle(hwnd, msg, wParam, lParam) : DefWindowProc(hwnd, msg, wParam, lParam);
    }

    LRESULT Handle(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
        switch (msg) {
        case WM_CREATE:
            ApplyTitleBarTheme(hwnd);
            return 0;
        case WM_SETTINGCHANGE:
            if (lParam && lstrcmp(reinterpret_cast<LPCTSTR>(lParam), TEXT("ImmersiveColorSet")) == 0)
                ApplyTitleBarTheme(hwnd);
            return 0;
        case WM_DPICHANGED: {
            const auto* r = reinterpret_cast<const RECT*>(lParam);
            SetWindowPos(hwnd, nullptr, r->left, r->top, r->right - r->left, r->bottom - r->top,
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

    static void Paint(HWND hwnd) {
        PAINTSTRUCT ps;
        HDC dc = BeginPaint(hwnd, &ps);
        RECT rc;
        GetClientRect(hwnd, &rc);
        const int height = -MulDiv(16, static_cast<int>(GetDpiForWindow(hwnd)), 72);
        HFONT font = CreateFont(height, 0, 0, 0, FW_NORMAL, FALSE, FALSE, FALSE, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS,
                                CLIP_DEFAULT_PRECIS, CLEARTYPE_QUALITY, DEFAULT_PITCH, TEXT("Segoe UI"));
        HGDIOBJ old = SelectObject(dc, font);
        SetBkMode(dc, TRANSPARENT);
        DrawText(dc, TEXT("Hello from {{name}}"), -1, &rc, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
        SelectObject(dc, old);
        DeleteObject(font);
        EndPaint(hwnd, &ps);
    }

    HWND hwnd_ = nullptr;
};

}  // namespace

int WINAPI WinMain(HINSTANCE instance, HINSTANCE, LPSTR, int show) {
    MainWindow window;
    if (!window.Create(instance, show)) return 1;
    MSG msg{};
    while (GetMessage(&msg, nullptr, 0, 0) > 0) {
        TranslateMessage(&msg);
        DispatchMessage(&msg);
    }
    return static_cast<int>(msg.wParam);
}
