#pragma once
#include <windows.h>
#include <unknwn.h>

// CLSID {{guid1Braced}}
inline constexpr GUID CLSID_{{nameIdent}}Greeter = {{guid1Init}};
// IID {{guid2Braced}}
inline constexpr GUID IID_IGreeter = {{guid2Init}};
inline constexpr wchar_t kGreeterClsidString[] = L"{{guid1Braced}}";

// A minimal custom interface. Real projects describe interfaces in IDL
// (widl from MSYS2); a hand-written vtable keeps this sample self-contained.
struct IGreeter : public IUnknown {
    // Writes "Hello, <name>!" into buffer (capacity in characters).
    virtual HRESULT STDMETHODCALLTYPE Greet(const wchar_t* name, wchar_t* buffer, UINT capacity) = 0;
};
