#include "{{name}}.h"

#include <windows.h>

int {{nameIdent}}_add(int a, int b) { return a + b; }

const char *{{nameIdent}}_version(void) { return "{{name}} 1.0"; }

BOOL WINAPI DllMain(HINSTANCE instance, DWORD reason, LPVOID reserved) {
    (void)reserved;
    if (reason == DLL_PROCESS_ATTACH)
        DisableThreadLibraryCalls(instance);
    return TRUE;
}
