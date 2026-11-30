#include "service.hpp"

#include <cstdio>
#include <string>

namespace svc {
namespace {

SERVICE_STATUS_HANDLE g_handle = nullptr;
SERVICE_STATUS g_status{};
HANDLE g_stop = nullptr;

void Report(DWORD state, DWORD exitCode = NO_ERROR, DWORD waitHint = 0) {
    static DWORD checkpoint = 1;
    g_status.dwServiceType = SERVICE_WIN32_OWN_PROCESS;
    g_status.dwCurrentState = state;
    g_status.dwWin32ExitCode = exitCode;
    g_status.dwWaitHint = waitHint;
    g_status.dwControlsAccepted = state == SERVICE_START_PENDING ? 0 : SERVICE_ACCEPT_STOP | SERVICE_ACCEPT_SHUTDOWN;
    g_status.dwCheckPoint = (state == SERVICE_RUNNING || state == SERVICE_STOPPED) ? 0 : checkpoint++;
    SetServiceStatus(g_handle, &g_status);
}

// The service control handler: Stop and Shutdown signal the worker.
DWORD WINAPI Handler(DWORD control, DWORD, LPVOID, LPVOID) {
    switch (control) {
    case SERVICE_CONTROL_STOP:
    case SERVICE_CONTROL_SHUTDOWN:
        Report(SERVICE_STOP_PENDING, NO_ERROR, 5000);
        SetEvent(g_stop);
        return NO_ERROR;
    case SERVICE_CONTROL_INTERROGATE:
        return NO_ERROR;
    default:
        return ERROR_CALL_NOT_IMPLEMENTED;
    }
}

void WINAPI ServiceMain(DWORD, LPWSTR*) {
    g_handle = RegisterServiceCtrlHandlerExW(kName, Handler, nullptr);
    if (!g_handle) return;
    Report(SERVICE_START_PENDING, NO_ERROR, 3000);
    g_stop = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    Report(SERVICE_RUNNING);
    Log(EVENTLOG_INFORMATION_TYPE, L"started");
    Run(g_stop, false, false);
    Log(EVENTLOG_INFORMATION_TYPE, L"stopped");
    CloseHandle(g_stop);
    Report(SERVICE_STOPPED);
}

struct Scm {
    SC_HANDLE manager = nullptr;
    SC_HANDLE service = nullptr;
    ~Scm() {
        if (service) CloseServiceHandle(service);
        if (manager) CloseServiceHandle(manager);
    }
};

int Fail(const char* what) {
    DWORD e = GetLastError();
    if (e == ERROR_ACCESS_DENIED)
        std::fprintf(stderr, "%s: access denied. Run this command as administrator.\n", what);
    else
        std::fprintf(stderr, "%s failed (error %lu).\n", what, e);
    return 1;
}

bool Open(Scm& s, DWORD access) {
    s.manager = OpenSCManagerW(nullptr, nullptr, SC_MANAGER_CONNECT);
    if (!s.manager) return false;
    s.service = OpenServiceW(s.manager, kName, access);
    return s.service != nullptr;
}

}  // namespace

void Log(WORD type, const wchar_t* message) {
    HANDLE source = RegisterEventSourceW(nullptr, kName);
    if (!source) return;
    const wchar_t* strings[] = {message};
    ReportEventW(source, type, 0, 0x1000, nullptr, 1, 0, strings, nullptr);
    DeregisterEventSource(source);
}

void Run(HANDLE stop, bool once, bool console) {
    for (unsigned tick = 1;; ++tick) {
        if (console) {
            std::printf("{{name}}: working (tick %u)\n", tick);
            std::fflush(stdout);
        }
        if (once || WaitForSingleObject(stop, 2000) == WAIT_OBJECT_0) break;
    }
}

bool Dispatch() {
    SERVICE_TABLE_ENTRYW table[] = {{const_cast<LPWSTR>(kName), ServiceMain}, {nullptr, nullptr}};
    return StartServiceCtrlDispatcherW(table) != FALSE;
}

int Install() {
    wchar_t path[MAX_PATH];
    GetModuleFileNameW(nullptr, path, MAX_PATH);
    const std::wstring command = L"\"" + std::wstring(path) + L"\"";
    Scm s;
    s.manager = OpenSCManagerW(nullptr, nullptr, SC_MANAGER_CREATE_SERVICE);
    if (!s.manager) return Fail("Opening the service manager");
    s.service = CreateServiceW(s.manager, kName, kDisplayName, SERVICE_ALL_ACCESS, SERVICE_WIN32_OWN_PROCESS,
                               SERVICE_DEMAND_START, SERVICE_ERROR_NORMAL, command.c_str(), nullptr, nullptr,
                               nullptr, nullptr, nullptr);
    if (!s.service) return Fail("Installing the service");
    std::printf("Installed. Start it with: {{name}} start\n");
    return 0;
}

int Uninstall() {
    Scm s;
    if (!Open(s, SERVICE_STOP | DELETE | SERVICE_QUERY_STATUS)) return Fail("Opening the service");
    SERVICE_STATUS status;
    ControlService(s.service, SERVICE_CONTROL_STOP, &status);
    if (!DeleteService(s.service)) return Fail("Removing the service");
    std::printf("Removed.\n");
    return 0;
}

int Start() {
    Scm s;
    if (!Open(s, SERVICE_START)) return Fail("Opening the service");
    if (!StartServiceW(s.service, 0, nullptr)) return Fail("Starting the service");
    std::printf("Started.\n");
    return 0;
}

int Stop() {
    Scm s;
    if (!Open(s, SERVICE_STOP)) return Fail("Opening the service");
    SERVICE_STATUS status;
    if (!ControlService(s.service, SERVICE_CONTROL_STOP, &status)) return Fail("Stopping the service");
    std::printf("Stop requested.\n");
    return 0;
}

}  // namespace svc
