#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <powrprof.h>
#include <stdint.h>

static BOOL enable_shutdown_privilege(void) {
    HANDLE token = NULL;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY, &token)) {
        return FALSE;
    }
    TOKEN_PRIVILEGES tp;
    ZeroMemory(&tp, sizeof(tp));
    if (!LookupPrivilegeValueW(NULL, L"SeShutdownPrivilege", &tp.Privileges[0].Luid)) {
        CloseHandle(token);
        return FALSE;
    }
    tp.PrivilegeCount = 1;
    tp.Privileges[0].Attributes = SE_PRIVILEGE_ENABLED;
    SetLastError(ERROR_SUCCESS);
    BOOL adjusted = AdjustTokenPrivileges(token, FALSE, &tp, 0, NULL, NULL);
    DWORD err = GetLastError();
    CloseHandle(token);
    return adjusted && err == ERROR_SUCCESS;
}

uint32_t bdm_system_sleep(void) {
    if (!enable_shutdown_privilege()) return 0u;
    return SetSuspendState(FALSE, FALSE, FALSE) ? 1u : 0u;
}

uint32_t bdm_system_shutdown(void) {
    if (!enable_shutdown_privilege()) return 0u;
    return ExitWindowsEx(EWX_SHUTDOWN | EWX_POWEROFF,
                         SHTDN_REASON_MAJOR_OTHER | SHTDN_REASON_MINOR_OTHER | SHTDN_REASON_FLAG_PLANNED) ? 1u : 0u;
}
