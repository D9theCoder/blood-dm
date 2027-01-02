#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <wincred.h>

#include "text_win32.h"

/* Writes `text` as UTF-8 with a NUL behind it when there is room. `used` counts the bytes in any case. */
static void bdm_put_wide(const wchar_t *text, uint8_t *out, size_t room, uint64_t *used) {
    int bytes = WideCharToMultiByte(CP_UTF8, 0, text, -1, NULL, 0, NULL, NULL);
    if (bytes <= 0) {
        /* Always emit a NUL terminator so the 3-tuple framing stays aligned. */
        if (*used < room) out[*used] = 0;
        (*used)++;
        return;
    }
    if (*used + (uint64_t)bytes <= room) WideCharToMultiByte(CP_UTF8, 0, text, -1, (char *)out + *used, bytes, NULL, NULL);
    *used += (uint64_t)bytes;
}

/* All logins whose name starts with `prefix`: place, user and secret, each with a NUL behind it. Answers 0 or a Win32
   error code. ERROR_INSUFFICIENT_BUFFER: `used` says how much room they need. */
uint32_t bdm_system_logins_all(const uint8_t *prefix, size_t prefix_len, uint8_t *out, size_t room, uint64_t *used) {
    *used = 0;
    wchar_t *wide = NULL;
    uint32_t code = bdm_wide(prefix, prefix_len, &wide);
    if (code != 0) return code;
    size_t start = wcslen(wide);
    wchar_t *filter = calloc(start + 2, sizeof(wchar_t));
    CREDENTIALW **list = NULL;
    DWORD count = 0;
    if (filter == NULL) {
        code = ERROR_NOT_ENOUGH_MEMORY;
    } else {
        memcpy(filter, wide, start * sizeof(wchar_t));
        filter[start] = L'*';
        if (!CredEnumerateW(filter, 0, &count, &list)) code = GetLastError();
        if (code == ERROR_NOT_FOUND) code = 0;
    }
    for (DWORD i = 0; i < count; i++) {
        const CREDENTIALW *one = list[i];
        if (one->Type == CRED_TYPE_GENERIC && wcslen(one->TargetName) > start &&
            (one->CredentialBlobSize == 0 || memchr(one->CredentialBlob, 0, one->CredentialBlobSize) == NULL)) {
            bdm_put_wide(one->TargetName + start, out, room, used);
            bdm_put_wide(one->UserName != NULL ? one->UserName : L"", out, room, used);
            uint64_t size = one->CredentialBlobSize;
            if (*used + size + 1 <= room) {
                if (size > 0) memcpy(out + *used, one->CredentialBlob, size);
                out[*used + size] = 0;
            }
            *used += size + 1;
        }
        if (one->CredentialBlobSize > 0) SecureZeroMemory(one->CredentialBlob, one->CredentialBlobSize);
    }
    if (list != NULL) CredFree(list);
    free(filter);
    free(wide);
    return code == 0 && *used > room ? ERROR_INSUFFICIENT_BUFFER : code;
}

uint32_t bdm_system_logins_save(const uint8_t *name, size_t name_len, const uint8_t *user, size_t user_len,
                                const uint8_t *secret, size_t secret_len) {
    if (secret_len > CRED_MAX_CREDENTIAL_BLOB_SIZE) return ERROR_INVALID_PARAMETER;
    wchar_t *wide_name = NULL;
    wchar_t *wide_user = NULL;
    uint32_t code = bdm_wide(name, name_len, &wide_name);
    if (code == 0) code = bdm_wide(user, user_len, &wide_user);
    if (code == 0) {
        CREDENTIALW one = {0};
        one.Type = CRED_TYPE_GENERIC;
        one.TargetName = wide_name;
        one.UserName = wide_user;
        one.CredentialBlob = (BYTE *)(uintptr_t)secret;
        one.CredentialBlobSize = (DWORD)secret_len;
        /* This user on this PC, also after a new start. */
        one.Persist = CRED_PERSIST_LOCAL_MACHINE;
        if (!CredWriteW(&one, 0)) code = GetLastError();
    }
    free(wide_name);
    free(wide_user);
    return code;
}

/* A login that is not there counts as forgotten. */
uint32_t bdm_system_logins_forget(const uint8_t *name, size_t name_len) {
    wchar_t *wide = NULL;
    uint32_t code = bdm_wide(name, name_len, &wide);
    if (code != 0) return code;
    if (!CredDeleteW(wide, CRED_TYPE_GENERIC, 0)) code = GetLastError();
    free(wide);
    return code == ERROR_NOT_FOUND ? 0 : code;
}
