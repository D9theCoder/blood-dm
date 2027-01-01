#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <bcrypt.h>
#include <initguid.h>
#include <knownfolders.h>
#include <objbase.h>
#include <shlobj.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

#include "text_win32.h"

#define BDM_LONG_PATH 240
#define BDM_BLOCK (1u << 20)
#define BDM_CIPHER_PART (1u << 30)

static const wchar_t bdm_zone[] = L":Zone.Identifier";

static int bdm_starts(const wchar_t *text, const wchar_t *prefix) {
    return wcsncmp(text, prefix, wcslen(prefix)) == 0;
}

/* The full path, with room for the stream name. The caller frees *out. */
static uint32_t bdm_path(const uint8_t *text, size_t len, wchar_t **out) {
    wchar_t *wide = NULL;
    uint32_t code = bdm_wide(text, len, &wide);
    if (code != 0) return code;

    /* Room for the longest prefix, `\\?\UNC\`, in front of the full path. */
    const size_t room = 8;
    DWORD need = GetFullPathNameW(wide, 0, NULL, NULL);
    wchar_t *buffer = need == 0 ? NULL : calloc(room + need + wcslen(bdm_zone), sizeof(wchar_t));
    if (buffer == NULL) {
        code = need == 0 ? GetLastError() : ERROR_NOT_ENOUGH_MEMORY;
        free(wide);
        return code;
    }
    wchar_t *full = buffer + room;
    DWORD got = GetFullPathNameW(wide, need, full, NULL);
    if (got == 0 || got >= need) code = got == 0 ? GetLastError() : ERROR_INVALID_NAME;
    free(wide);
    if (code != 0) {
        free(buffer);
        return code;
    }

    const wchar_t *prefix = L"";
    if (got >= BDM_LONG_PATH && !bdm_starts(full, L"\\\\?\\") && !bdm_starts(full, L"\\\\.\\")) {
        if (bdm_starts(full, L"\\\\")) {
            prefix = L"\\\\?\\UNC\\";
            full += 2;
            got -= 2;
        } else {
            prefix = L"\\\\?\\";
        }
    }
    size_t prefix_len = wcslen(prefix);
    memmove(buffer + prefix_len, full, ((size_t)got + 1) * sizeof(wchar_t));
    memcpy(buffer, prefix, prefix_len * sizeof(wchar_t));
    *out = buffer;
    return 0;
}

/* `which`: 0 Downloads, 1 LocalAppData, 2 the user's profile as the environment gives it. */
uint32_t bdm_system_folder(uint32_t which, uint8_t *out, size_t len, uint64_t *used) {
    *used = 0;
    if (len > INT32_MAX) return ERROR_INVALID_PARAMETER;
    wchar_t *known = NULL;
    wchar_t *own = NULL;
    uint32_t code = 0;
    if (which == 2) {
        DWORD need = GetEnvironmentVariableW(L"USERPROFILE", NULL, 0);
        if (need == 0) return ERROR_ENVVAR_NOT_FOUND;
        own = calloc(need, sizeof(wchar_t));
        if (own == NULL) return ERROR_NOT_ENOUGH_MEMORY;
        DWORD got = GetEnvironmentVariableW(L"USERPROFILE", own, need);
        if (got == 0 || got >= need) code = ERROR_ENVVAR_NOT_FOUND;
    } else if (which == 3) {
        const DWORD room = 32768;
        own = calloc(room, sizeof(wchar_t));
        if (own == NULL) return ERROR_NOT_ENOUGH_MEMORY;
        DWORD got = GetModuleFileNameW(NULL, own, room);
        if (got == 0 || got >= room) code = ERROR_PATH_NOT_FOUND;
    } else {
        HRESULT result = SHGetKnownFolderPath(which == 0 ? &FOLDERID_Downloads : &FOLDERID_LocalAppData,
                                              KF_FLAG_DEFAULT, NULL, &known);
        if (FAILED(result)) code = (uint32_t)result;
    }
    if (code == 0) {
        const wchar_t *path = own != NULL ? own : known;
        int bytes = WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, path, (int)wcslen(path), (char *)out, (int)len,
                                        NULL, NULL);
        if (bytes > 0) *used = (uint64_t)bytes;
        else code = path[0] == 0 ? ERROR_PATH_NOT_FOUND : GetLastError();
    }
    CoTaskMemFree(known);
    free(own);
    return code;
}

typedef struct {
    HANDLE file;
    BCRYPT_HASH_HANDLE hash;
    uint8_t block[BDM_BLOCK];
} bdm_digest;

static bdm_digest *bdm_digest_of(uint64_t digest) { return (bdm_digest *)(uintptr_t)digest; }

void bdm_system_digest_close(uint64_t digest) {
    bdm_digest *d = bdm_digest_of(digest);
    if (d == NULL) return;
    if (d->hash != NULL) BCryptDestroyHash(d->hash);
    if (d->file != INVALID_HANDLE_VALUE) CloseHandle(d->file);
    free(d);
}

uint32_t bdm_system_digest_open(const uint8_t *path, size_t path_len, uint64_t *out) {
    *out = 0;
    wchar_t *wide = NULL;
    uint32_t code = bdm_path(path, path_len, &wide);
    if (code != 0) return code;
    bdm_digest *d = malloc(sizeof(*d));
    if (d == NULL) {
        free(wide);
        return ERROR_NOT_ENOUGH_MEMORY;
    }
    d->hash = NULL;
    d->file = CreateFileW(wide, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, FILE_FLAG_SEQUENTIAL_SCAN, NULL);
    if (d->file == INVALID_HANDLE_VALUE) code = GetLastError();
    free(wide);
    if (code == 0) code = (uint32_t)BCryptCreateHash(BCRYPT_SHA256_ALG_HANDLE, &d->hash, NULL, 0, NULL, 0, 0);
    if (code != 0) {
        bdm_system_digest_close((uint64_t)(uintptr_t)d);
        return code;
    }
    *out = (uint64_t)(uintptr_t)d;
    return 0;
}

/* Hashes the next block. `got` is 0 at the end of the file. */
uint32_t bdm_system_digest_step(uint64_t digest, uint64_t *got) {
    bdm_digest *d = bdm_digest_of(digest);
    DWORD bytes = 0;
    *got = 0;
    if (!ReadFile(d->file, d->block, BDM_BLOCK, &bytes, NULL)) return GetLastError();
    *got = bytes;
    return bytes == 0 ? 0 : (uint32_t)BCryptHashData(d->hash, d->block, bytes, 0);
}

uint32_t bdm_system_digest_finish(uint64_t digest, uint8_t *out, size_t len) {
    if (len > UINT32_MAX) return ERROR_INVALID_PARAMETER;
    return (uint32_t)BCryptFinishHash(bdm_digest_of(digest)->hash, out, (ULONG)len, 0);
}

/* AES-128-CBC in place, without a look at the padding. */
uint32_t bdm_system_decrypt(const uint8_t *key, size_t key_len, const uint8_t *iv, size_t iv_len, uint8_t *data,
                            size_t len) {
    UCHAR chain[16];
    DWORD size = 0;
    ULONG got = 0;
    if (key_len != 16 || iv_len != sizeof(chain) || len % sizeof(chain) != 0) return ERROR_INVALID_PARAMETER;
    uint32_t code = (uint32_t)BCryptGetProperty(BCRYPT_AES_CBC_ALG_HANDLE, BCRYPT_OBJECT_LENGTH, (PUCHAR)&size,
                                                sizeof(size), &got, 0);
    if (code != 0) return code;
    /* Our own memory, so that it is certain that the expanded key is wiped. */
    UCHAR *object = malloc(size);
    if (object == NULL) return ERROR_NOT_ENOUGH_MEMORY;
    BCRYPT_KEY_HANDLE handle = NULL;
    code = (uint32_t)BCryptGenerateSymmetricKey(BCRYPT_AES_CBC_ALG_HANDLE, &handle, object, size, (PUCHAR)key, 16, 0);
    if (code == 0) {
        memcpy(chain, iv, sizeof(chain));
        /* BCryptDecrypt leaves the IV for the next call in `chain`. */
        for (size_t at = 0; code == 0 && at < len; at += got) {
            ULONG part = len - at > BDM_CIPHER_PART ? BDM_CIPHER_PART : (ULONG)(len - at);
            code = (uint32_t)BCryptDecrypt(handle, data + at, part, NULL, chain, sizeof(chain), data + at, part, &got,
                                           0);
            if (code == 0 && got != part) code = ERROR_INVALID_DATA;
        }
        BCryptDestroyKey(handle);
    }
    SecureZeroMemory(object, size);
    free(object);
    return code;
}

uint32_t bdm_system_mark(const uint8_t *path, size_t path_len, const uint8_t *text, size_t len) {
    if (len > INT32_MAX) return ERROR_INVALID_PARAMETER;
    wchar_t *wide = NULL;
    uint32_t code = bdm_path(path, path_len, &wide);
    if (code != 0) return code;

    /* Opening a stream for writing would create a missing file, so the file itself is opened first. */
    HANDLE file = CreateFileW(wide, FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_EXISTING, 0,
                              NULL);
    if (file == INVALID_HANDLE_VALUE) {
        code = GetLastError();
        free(wide);
        return code;
    }
    memcpy(wide + wcslen(wide), bdm_zone, sizeof(bdm_zone));
    HANDLE stream = CreateFileW(wide, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    if (stream == INVALID_HANDLE_VALUE) {
        code = GetLastError();
    } else {
        DWORD done = 0;
        if (!WriteFile(stream, text, (DWORD)len, &done, NULL)) code = GetLastError();
        else if (done != len) code = ERROR_WRITE_FAULT;
        CloseHandle(stream);
        if (code != 0) DeleteFileW(wide);
    }
    CloseHandle(file);
    free(wide);
    return code;
}

/* For tests: reads the `Zone.Identifier` stream of an existing file via Win32 (`std.sys.Fs` rejects ADS paths). */
uint32_t bdm_system_test_read_mark(const uint8_t *path, size_t path_len, uint8_t *out, size_t len, uint64_t *used) {
    *used = 0;
    if (len > INT32_MAX) return ERROR_INVALID_PARAMETER;
    wchar_t *wide = NULL;
    uint32_t code = bdm_path(path, path_len, &wide);
    if (code != 0) return code;
    memcpy(wide + wcslen(wide), bdm_zone, sizeof(bdm_zone));
    HANDLE stream = CreateFileW(wide, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_EXISTING,
                                FILE_ATTRIBUTE_NORMAL, NULL);
    free(wide);
    if (stream == INVALID_HANDLE_VALUE) return GetLastError();
    size_t total = 0;
    while (total < len) {
        DWORD got = 0;
        if (!ReadFile(stream, out + total, (DWORD)(len - total), &got, NULL)) {
            code = GetLastError();
            break;
        }
        if (got == 0) break;
        total += (size_t)got;
    }
    if (code == 0 && total == len) {
        uint8_t extra = 0;
        DWORD got = 0;
        if (ReadFile(stream, &extra, 1, &got, NULL) && got > 0) code = ERROR_INSUFFICIENT_BUFFER;
    }
    CloseHandle(stream);
    if (code == 0) *used = (uint64_t)total;
    return code;
}
