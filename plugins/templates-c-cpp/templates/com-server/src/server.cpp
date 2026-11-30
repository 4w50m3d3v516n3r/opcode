// {{name}}: a minimal in-process COM server (mingw-w64 headers only).
#include <atomic>
#include <cwchar>
#include <new>
#include <string>

#include "greeter.h"

namespace {

std::atomic<long> g_objects{0};
std::atomic<long> g_locks{0};
HMODULE g_module = nullptr;

class Greeter final : public IGreeter {
public:
    Greeter() { ++g_objects; }
    ~Greeter() { --g_objects; }

    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void** ppv) override {
        if (!ppv) return E_POINTER;
        if (riid == IID_IUnknown || riid == IID_IGreeter) {
            *ppv = static_cast<IGreeter*>(this);
            AddRef();
            return S_OK;
        }
        *ppv = nullptr;
        return E_NOINTERFACE;
    }
    ULONG STDMETHODCALLTYPE AddRef() override { return ++refs_; }
    ULONG STDMETHODCALLTYPE Release() override {
        const ULONG n = --refs_;
        if (n == 0) delete this;
        return n;
    }
    HRESULT STDMETHODCALLTYPE Greet(const wchar_t* name, wchar_t* buffer, UINT capacity) override {
        if (!name || !buffer || capacity == 0) return E_INVALIDARG;
        const int n = std::swprintf(buffer, capacity, L"Hello, %ls! (from the {{name}} COM server)", name);
        return n < 0 ? HRESULT_FROM_WIN32(ERROR_INSUFFICIENT_BUFFER) : S_OK;
    }

private:
    std::atomic<ULONG> refs_{1};
};

class Factory final : public IClassFactory {
public:
    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void** ppv) override {
        if (!ppv) return E_POINTER;
        if (riid == IID_IUnknown || riid == IID_IClassFactory) {
            *ppv = static_cast<IClassFactory*>(this);
            AddRef();
            return S_OK;
        }
        *ppv = nullptr;
        return E_NOINTERFACE;
    }
    ULONG STDMETHODCALLTYPE AddRef() override { return 2; }  // static lifetime
    ULONG STDMETHODCALLTYPE Release() override { return 1; }
    HRESULT STDMETHODCALLTYPE CreateInstance(IUnknown* outer, REFIID riid, void** ppv) override {
        if (outer) return CLASS_E_NOAGGREGATION;
        auto* g = new (std::nothrow) Greeter();
        if (!g) return E_OUTOFMEMORY;
        const HRESULT hr = g->QueryInterface(riid, ppv);
        g->Release();
        return hr;
    }
    HRESULT STDMETHODCALLTYPE LockServer(BOOL lock) override {
        lock ? ++g_locks : --g_locks;
        return S_OK;
    }
};

Factory g_factory;

std::wstring ClsidKey() { return std::wstring(L"Software\\Classes\\CLSID\\") + kGreeterClsidString; }

LSTATUS SetString(HKEY key, const wchar_t* name, const std::wstring& value) {
    return RegSetValueExW(key, name, 0, REG_SZ, reinterpret_cast<const BYTE*>(value.c_str()),
                          static_cast<DWORD>((value.size() + 1) * sizeof(wchar_t)));
}

}  // namespace

extern "C" BOOL WINAPI DllMain(HINSTANCE instance, DWORD reason, LPVOID) {
    if (reason == DLL_PROCESS_ATTACH) {
        g_module = instance;
        DisableThreadLibraryCalls(instance);
    }
    return TRUE;
}

STDAPI DllGetClassObject(REFCLSID clsid, REFIID riid, void** ppv) {
    if (clsid != CLSID_{{nameIdent}}Greeter) return CLASS_E_CLASSNOTAVAILABLE;
    return g_factory.QueryInterface(riid, ppv);
}

STDAPI DllCanUnloadNow() { return g_objects == 0 && g_locks == 0 ? S_OK : S_FALSE; }

// Per-user registration (HKCU\Software\Classes), so no administrator rights.
STDAPI DllRegisterServer() {
    wchar_t path[MAX_PATH];
    if (!GetModuleFileNameW(g_module, path, MAX_PATH)) return HRESULT_FROM_WIN32(GetLastError());
    HKEY clsid = nullptr;
    HKEY inproc = nullptr;
    LSTATUS s = RegCreateKeyExW(HKEY_CURRENT_USER, ClsidKey().c_str(), 0, nullptr, 0, KEY_WRITE, nullptr, &clsid, nullptr);
    if (s == ERROR_SUCCESS) s = SetString(clsid, nullptr, L"{{name}} Greeter");
    if (s == ERROR_SUCCESS)
        s = RegCreateKeyExW(clsid, L"InprocServer32", 0, nullptr, 0, KEY_WRITE, nullptr, &inproc, nullptr);
    if (s == ERROR_SUCCESS) s = SetString(inproc, nullptr, path);
    if (s == ERROR_SUCCESS) s = SetString(inproc, L"ThreadingModel", L"Both");
    if (inproc) RegCloseKey(inproc);
    if (clsid) RegCloseKey(clsid);
    return HRESULT_FROM_WIN32(s);
}

STDAPI DllUnregisterServer() {
    const LSTATUS s = RegDeleteTreeW(HKEY_CURRENT_USER, ClsidKey().c_str());
    return s == ERROR_SUCCESS || s == ERROR_FILE_NOT_FOUND ? S_OK : HRESULT_FROM_WIN32(s);
}
