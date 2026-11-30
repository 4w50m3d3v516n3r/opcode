// Registers {{name}}.dll for the current user, creates its object through
// COM, calls it, then unregisters it again.
#include <cstdio>

#include "greeter.h"

namespace {
using DllFn = HRESULT(STDAPICALLTYPE*)();

DllFn Entry(HMODULE dll, const char* name) {
    return reinterpret_cast<DllFn>(reinterpret_cast<void*>(GetProcAddress(dll, name)));
}

void Print(const wchar_t* text) {
    char utf8[512];
    WideCharToMultiByte(CP_UTF8, 0, text, -1, utf8, sizeof utf8, nullptr, nullptr);
    std::puts(utf8);
}
}  // namespace

int main() {
    HMODULE dll = LoadLibraryW(L"{{name}}.dll");
    if (!dll) {
        std::fprintf(stderr, "{{name}}.dll not found next to the client\n");
        return 1;
    }
    DllFn reg = Entry(dll, "DllRegisterServer");
    DllFn unreg = Entry(dll, "DllUnregisterServer");
    if (!reg || !unreg || FAILED(reg())) {
        std::fprintf(stderr, "registration failed\n");
        return 1;
    }
    int rc = 1;
    if (SUCCEEDED(CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED))) {
        IGreeter* greeter = nullptr;
        HRESULT hr = CoCreateInstance(CLSID_{{nameIdent}}Greeter, nullptr, CLSCTX_INPROC_SERVER, IID_IGreeter,
                                      reinterpret_cast<void**>(&greeter));
        if (SUCCEEDED(hr)) {
            wchar_t text[256];
            if (SUCCEEDED(greeter->Greet(L"COM", text, 256))) {
                Print(text);
                rc = 0;
            }
            greeter->Release();
        } else {
            std::fprintf(stderr, "CoCreateInstance failed: 0x%08lx\n", static_cast<unsigned long>(hr));
        }
        CoUninitialize();
    }
    unreg();
    FreeLibrary(dll);
    return rc;
}
