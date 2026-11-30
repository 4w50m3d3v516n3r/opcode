// {{name}}: a Windows service.
//   {{name}} install | uninstall | start | stop   manage the service (administrator)
//   {{name}} --console [--once]                  run the work loop in this console
//   (no arguments)                              started by the service control manager
#include <cstdio>
#include <cstring>

#include "service.hpp"

namespace {
HANDLE g_consoleStop = nullptr;

BOOL WINAPI OnCtrl(DWORD) {
    SetEvent(g_consoleStop);
    return TRUE;
}

int Usage() {
    std::printf(
        "usage: {{name}} install | uninstall | start | stop\n"
        "       {{name}} --console [--once]\n");
    return 2;
}
}  // namespace

int main(int argc, char** argv) {
    if (argc >= 2) {
        const char* cmd = argv[1];
        if (!std::strcmp(cmd, "install")) return svc::Install();
        if (!std::strcmp(cmd, "uninstall")) return svc::Uninstall();
        if (!std::strcmp(cmd, "start")) return svc::Start();
        if (!std::strcmp(cmd, "stop")) return svc::Stop();
        if (!std::strcmp(cmd, "--console")) {
            const bool once = argc >= 3 && !std::strcmp(argv[2], "--once");
            g_consoleStop = CreateEventW(nullptr, TRUE, FALSE, nullptr);
            SetConsoleCtrlHandler(OnCtrl, TRUE);
            std::printf("{{name}}: running in the console%s\n", once ? " (one tick)" : "; press Ctrl+C to stop");
            svc::Run(g_consoleStop, once, true);
            std::printf("{{name}}: stopped\n");
            return 0;
        }
        return Usage();
    }
    if (!svc::Dispatch()) {
        if (GetLastError() == ERROR_FAILED_SERVICE_CONTROLLER_CONNECT) return Usage();
        return 1;
    }
    return 0;
}
