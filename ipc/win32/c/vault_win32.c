#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <aclapi.h>
#include <bcrypt.h>
#include <sddl.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

#define BDM_LONG_PATH 240
#define BDM_TEMP_ROOM 48

/* The full path, with room for a temporary suffix. The caller frees *out. */
static uint32_t bdm_path(const uint8_t *text, size_t len, wchar_t **out) {
    if (len == 0) return ERROR_PATH_NOT_FOUND;
    /* A NUL would silently cut the path short and open another file. */
    if (len > INT32_MAX || memchr(text, 0, len) != NULL) return ERROR_INVALID_NAME;
    int units = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)text, (int)len, NULL, 0);
    if (units <= 0) return GetLastError();
    wchar_t *wide = calloc((size_t)units + 1, sizeof(wchar_t));
    if (wide == NULL) return ERROR_NOT_ENOUGH_MEMORY;
    uint32_t code = 0;
    wchar_t *full = NULL;
    if (MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)text, (int)len, wide, units) != units) {
        code = GetLastError();
    } else {
        const size_t prefix = 4;
        DWORD need = GetFullPathNameW(wide, 0, NULL, NULL);
        full = need == 0 ? NULL : calloc(prefix + need + BDM_TEMP_ROOM, sizeof(wchar_t));
        if (full == NULL) {
            code = need == 0 ? GetLastError() : ERROR_NOT_ENOUGH_MEMORY;
        } else {
            DWORD got = GetFullPathNameW(wide, need, full + prefix, NULL);
            if (got == 0 || got >= need) code = got == 0 ? GetLastError() : ERROR_INVALID_NAME;
            else if (got >= BDM_LONG_PATH && full[prefix] != L'\\') memcpy(full, L"\\\\?\\", prefix * sizeof(wchar_t));
            else memmove(full, full + prefix, ((size_t)got + 1) * sizeof(wchar_t));
        }
    }
    free(wide);
    if (code != 0) free(full);
    else *out = full;
    return code;
}

/* The caller frees *out. */
static uint32_t bdm_user(TOKEN_USER **out) {
    HANDLE token = NULL;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return GetLastError();
    DWORD need = 0;
    uint32_t code = 0;
    GetTokenInformation(token, TokenUser, NULL, 0, &need);
    TOKEN_USER *user = need == 0 ? NULL : malloc(need);
    if (user == NULL) code = need == 0 ? GetLastError() : ERROR_NOT_ENOUGH_MEMORY;
    else if (!GetTokenInformation(token, TokenUser, user, need, &need)) code = GetLastError();
    CloseHandle(token);
    if (code != 0) free(user);
    else *out = user;
    return code;
}

/* Access for the current user only, with no entries from the folder. The caller calls LocalFree on *out. */
static uint32_t bdm_private(PSECURITY_DESCRIPTOR *out) {
    TOKEN_USER *user = NULL;
    uint32_t code = bdm_user(&user);
    if (code != 0) return code;
    wchar_t *sid = NULL;
    if (!ConvertSidToStringSidW(user->User.Sid, &sid)) code = GetLastError();
    free(user);
    if (code != 0) return code;
    wchar_t sddl[2 * SECURITY_MAX_SID_STRING_CHARACTERS + 32];
    /* The owner can always change the access rights, and an elevated process would make it Administrators. */
    int len = swprintf(sddl, sizeof(sddl) / sizeof(sddl[0]), L"O:%lsD:P(A;;FA;;;%ls)", sid, sid);
    LocalFree(sid);
    if (len <= 0) return ERROR_INVALID_SID;
    return ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl, SDDL_REVISION_1, out, NULL) ? 0 : GetLastError();
}

static int bdm_trusted(PSID sid, PSID user) {
    return sid != NULL && IsValidSid(sid) &&
           (EqualSid(sid, user) || IsWellKnownSid(sid, WinLocalSystemSid) ||
            IsWellKnownSid(sid, WinBuiltinAdministratorsSid));
}

static uint32_t bdm_exposed(HANDLE file, uint32_t *exposed) {
    TOKEN_USER *user = NULL;
    uint32_t code = bdm_user(&user);
    if (code != 0) return code;
    PSID owner = NULL;
    PACL dacl = NULL;
    PSECURITY_DESCRIPTOR descriptor = NULL;
    code = GetSecurityInfo(file, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION, &owner, NULL,
                           &dacl, NULL, &descriptor);
    if (code == 0) {
        /* No DACL at all means access for everybody. */
        *exposed = dacl == NULL || !bdm_trusted(owner, user->User.Sid);
        for (DWORD i = 0; !*exposed && i < dacl->AceCount; i++) {
            void *entry = NULL;
            if (!GetAce(dacl, i, &entry)) {
                *exposed = 1;
                break;
            }
            BYTE type = ((ACE_HEADER *)entry)->AceType;
            if (type == ACCESS_DENIED_ACE_TYPE) continue;
            *exposed = type != ACCESS_ALLOWED_ACE_TYPE ||
                       !bdm_trusted(&((ACCESS_ALLOWED_ACE *)entry)->SidStart, user->User.Sid);
        }
    }
    if (descriptor != NULL) LocalFree(descriptor);
    free(user);
    return code;
}

uint32_t bdm_vault_read(const uint8_t *path, size_t path_len, uint8_t *data, size_t len, uint64_t *got,
                        uint32_t *exposed) {
    *got = 0;
    *exposed = 0;
    wchar_t *wide = NULL;
    uint32_t code = bdm_path(path, path_len, &wide);
    if (code != 0) return code;
    HANDLE file = CreateFileW(wide, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_DELETE, NULL, OPEN_EXISTING,
                              FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT, NULL);
    if (file == INVALID_HANDLE_VALUE) code = GetLastError();
    free(wide);
    if (code != 0) return code;

    BY_HANDLE_FILE_INFORMATION info;
    if (!GetFileInformationByHandle(file, &info)) code = GetLastError();
    else if (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) *exposed = 1;
    else code = bdm_exposed(file, exposed);

    while (code == 0 && !*exposed && *got < len) {
        size_t left = len - (size_t)*got;
        DWORD now = 0;
        if (!ReadFile(file, data + *got, left > (1u << 30) ? 1u << 30 : (DWORD)left, &now, NULL)) code = GetLastError();
        if (now == 0) break;
        *got += now;
    }
    CloseHandle(file);
    return code;
}

static uint32_t bdm_fill(HANDLE file, const uint8_t *data, size_t len) {
    DWORD done = 0;
    if (len > INT32_MAX) return ERROR_FILE_TOO_LARGE;
    if (!WriteFile(file, data, (DWORD)len, &done, NULL)) return GetLastError();
    if (done != len) return ERROR_WRITE_FAULT;
    return FlushFileBuffers(file) ? 0 : GetLastError();
}

uint32_t bdm_vault_write(const uint8_t *path, size_t path_len, const uint8_t *data, size_t len) {
    wchar_t *target = NULL;
    wchar_t *temp = NULL;
    PSECURITY_DESCRIPTOR descriptor = NULL;
    uint32_t code = bdm_path(path, path_len, &target);
    if (code == 0) code = bdm_path(path, path_len, &temp);
    if (code == 0) code = bdm_private(&descriptor);
    if (code == 0) {
        size_t end = wcslen(temp);
        SECURITY_ATTRIBUTES access = {sizeof(access), descriptor, FALSE};
        HANDLE file = INVALID_HANDLE_VALUE;
        for (int attempt = 0; attempt < 8; attempt++) {
            uint64_t mark = 0;
            if (BCryptGenRandom(NULL, (PUCHAR)&mark, sizeof(mark), BCRYPT_USE_SYSTEM_PREFERRED_RNG) != 0) {
                mark = ((uint64_t)GetTickCount64() << 16) ^ (uint64_t)attempt;
            }
            swprintf(temp + end, BDM_TEMP_ROOM, L".%lx.%016llx.tmp", GetCurrentProcessId(),
                     (unsigned long long)mark);
            /* CREATE_NEW: a file that somebody put there first would keep its own access rights. */
            file = CreateFileW(temp, GENERIC_WRITE, 0, &access, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, NULL);
            if (file != INVALID_HANDLE_VALUE) break;
            code = GetLastError();
            if (code != ERROR_FILE_EXISTS) break;
        }
        if (file != INVALID_HANDLE_VALUE) {
            code = bdm_fill(file, data, len);
            if (!CloseHandle(file) && code == 0) code = GetLastError();
            if (code == 0 && !MoveFileExW(temp, target, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) {
                code = GetLastError();
            }
            if (code != 0) DeleteFileW(temp);
        }
    }
    if (descriptor != NULL) LocalFree(descriptor);
    free(temp);
    free(target);
    return code;
}
