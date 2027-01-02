#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdint.h>
#include <stdlib.h>
#include <wchar.h>

#include "text_win32.h"

/* Starts a program that lives on without us. Answers 0 or a Win32 error code. */
uint32_t bdm_system_launch(const uint8_t *path, size_t path_len, const uint8_t *line, size_t line_len) {
    wchar_t *program = NULL;
    wchar_t *command = NULL;
    wchar_t *folder = NULL;
    uint32_t code = bdm_wide(path, path_len, &program);
    if (code == 0) code = bdm_wide(line, line_len, &command);
    if (code == 0) code = bdm_wide(path, path_len, &folder);
    if (code == 0) {
        wchar_t *back = wcsrchr(folder, L'\\');
        wchar_t *fwd = wcsrchr(folder, L'/');
        wchar_t *end = (back != NULL && (fwd == NULL || back > fwd)) ? back : fwd;
        if (end == NULL) {
            code = ERROR_INVALID_NAME;
        } else {
            end[1] = 0;
        }
    }
    if (code == 0) {
        /* Without this flag, Windows can copy our own standard handles into a console program, even when nothing is
           inherited. The other end of these pipes would then never see their end. */
        STARTUPINFOW start = {0};
        start.cb = sizeof(start);
        start.dwFlags = STARTF_USESTDHANDLES;
        PROCESS_INFORMATION made = {0};
        /* CREATE_NO_WINDOW hides a console only. The windows of the program are shown. */
        DWORD flags = CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP;
        BOOL started = CreateProcessW(program, command, NULL, NULL, FALSE, flags | CREATE_BREAKAWAY_FROM_JOB, NULL,
                                      folder, &start, &made);
        /* A job can forbid that its programs leave it. */
        if (!started && GetLastError() == ERROR_ACCESS_DENIED) {
            started = CreateProcessW(program, command, NULL, NULL, FALSE, flags, NULL, folder, &start, &made);
        }
        if (started) {
            /* The user has just clicked in the browser, so the new window may come to the front. */
            AllowSetForegroundWindow(made.dwProcessId);
            CloseHandle(made.hThread);
            CloseHandle(made.hProcess);
        } else {
            code = GetLastError();
        }
    }
    free(program);
    free(command);
    free(folder);
    return code;
}
