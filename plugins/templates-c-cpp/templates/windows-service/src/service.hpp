#pragma once
#include <windows.h>

namespace svc {

inline constexpr wchar_t kName[] = L"{{name}}";
inline constexpr wchar_t kDisplayName[] = L"{{name}} (Opcode sample service)";

// The service's work: runs until `stop` is signalled; `once` stops after one tick.
void Run(HANDLE stop, bool once, bool console);

// Event log (Application log, source = service name).
void Log(WORD type, const wchar_t* message);

// Service control manager entry point (StartServiceCtrlDispatcher).
bool Dispatch();

int Install();
int Uninstall();
int Start();
int Stop();

}  // namespace svc
