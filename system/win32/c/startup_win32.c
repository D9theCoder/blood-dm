#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "text_win32.h"

#define BDM_MAX_VALUE 33000u

/* The caller frees both. */
static uint32_t bdm_names(const uint8_t *key, size_t key_len, const uint8_t *name, size_t name_len, wchar_t **wide_key,
                          wchar_t **wide_name) {
    uint32_t code = bdm_wide(key, key_len, wide_key);
    if (code != 0) return code;
    code = bdm_wide(name, name_len, wide_name);
    if (code != 0) {
        free(*wide_key);
        *wide_key = NULL;
    }
    return code;
}

/* Reads a text value under HKEY_CURRENT_USER. Answers 0 or a Win32 error code. */
uint32_t bdm_system_registry_read(const uint8_t *key, size_t key_len, const uint8_t *name, size_t name_len, uint8_t *out,
                                  size_t len, uint64_t *used) {
    *used = 0;
    wchar_t *wide_key = NULL;
    wchar_t *wide_name = NULL;
    uint32_t code = bdm_names(key, key_len, name, name_len, &wide_key, &wide_name);
    if (code != 0) return code;
    DWORD size = BDM_MAX_VALUE * sizeof(wchar_t);
    wchar_t *value = malloc(size);
    code = value == NULL ? ERROR_NOT_ENOUGH_MEMORY
                         : (uint32_t)RegGetValueW(HKEY_CURRENT_USER, wide_key, wide_name, RRF_RT_REG_SZ, NULL, value, &size);
    if (code == 0 && value[0] != 0) {
        int bytes = WideCharToMultiByte(CP_UTF8, 0, value, -1, (char *)out, (int)len, NULL, NULL);
        if (bytes > 0) *used = (uint64_t)bytes - 1;
        else code = GetLastError();
    }
    free(value);
    free(wide_key);
    free(wide_name);
    return code;
}

uint32_t bdm_system_registry_write(const uint8_t *key, size_t key_len, const uint8_t *name, size_t name_len,
                                   const uint8_t *text, size_t len) {
    wchar_t *wide_key = NULL;
    wchar_t *wide_name = NULL;
    wchar_t *wide = NULL;
    uint32_t code = bdm_names(key, key_len, name, name_len, &wide_key, &wide_name);
    if (code != 0) return code;
    code = bdm_wide(text, len, &wide);
    if (code == 0) {
        code = (uint32_t)RegSetKeyValueW(HKEY_CURRENT_USER, wide_key, wide_name, REG_SZ, wide,
                                         (DWORD)((wcslen(wide) + 1) * sizeof(wchar_t)));
    }
    free(wide);
    free(wide_key);
    free(wide_name);
    return code;
}

/* A value that is not there counts as removed. */
uint32_t bdm_system_registry_remove(const uint8_t *key, size_t key_len, const uint8_t *name, size_t name_len) {
    wchar_t *wide_key = NULL;
    wchar_t *wide_name = NULL;
    uint32_t code = bdm_names(key, key_len, name, name_len, &wide_key, &wide_name);
    if (code != 0) return code;
    code = (uint32_t)RegDeleteKeyValueW(HKEY_CURRENT_USER, wide_key, wide_name);
    free(wide_key);
    free(wide_name);
    return code == ERROR_FILE_NOT_FOUND ? 0 : code;
}

/* Task Manager keeps its own switch for each program: a binary value whose first byte is odd when the user turned the
   program off there. */
uint32_t bdm_system_startup_blocked(const uint8_t *key, size_t key_len, const uint8_t *name, size_t name_len) {
    wchar_t *wide_key = NULL;
    wchar_t *wide_name = NULL;
    if (bdm_names(key, key_len, name, name_len, &wide_key, &wide_name) != 0) return 0;
    BYTE value[64] = {0};
    DWORD size = sizeof(value);
    LSTATUS code = RegGetValueW(HKEY_CURRENT_USER, wide_key, wide_name, RRF_RT_REG_BINARY, NULL, value, &size);
    free(wide_key);
    free(wide_name);
    return code == ERROR_SUCCESS && size > 0 && (value[0] & 1) != 0;
}

/* Writes to the pipe or file that this program got, or else to the console that it was started from: a windowed
   program has none of its own. */
uint32_t bdm_system_say(const uint8_t *text, size_t len) {
    HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
    HANDLE console = INVALID_HANDLE_VALUE;
    if (out == NULL || out == INVALID_HANDLE_VALUE || GetFileType(out) == FILE_TYPE_UNKNOWN) {
        AttachConsole(ATTACH_PARENT_PROCESS);
        console = CreateFileW(L"CONOUT$", GENERIC_WRITE, FILE_SHARE_WRITE, NULL, OPEN_EXISTING, 0, NULL);
        out = console;
    }
    DWORD done = 0;
    uint32_t good = out != INVALID_HANDLE_VALUE && WriteFile(out, text, (DWORD)len, &done, NULL) && done == len;
    if (console != INVALID_HANDLE_VALUE) CloseHandle(console);
    return good;
}
