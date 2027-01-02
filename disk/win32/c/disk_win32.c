#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <objbase.h>
#include <shellapi.h>
#include <shobjidl.h>
#include <winioctl.h>

#ifndef FOFX_RECYCLEONDELETE
#define FOFX_RECYCLEONDELETE 0x00080000UL
#endif
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

#define BDM_LONG_PATH 240
#define BDM_MAX_CHUNK (1u << 30)

static HANDLE bdm_handle(uint64_t file) { return (HANDLE)(uintptr_t)file; }

static int bdm_starts(const wchar_t *text, const wchar_t *prefix) {
    return wcsncmp(text, prefix, wcslen(prefix)) == 0;
}

/* The caller frees *out. */
static uint32_t bdm_wide(const uint8_t *text, size_t len, wchar_t **out) {
    if (len == 0) return ERROR_PATH_NOT_FOUND;
    /* A NUL would silently cut the path short and open another file. */
    if (len > INT32_MAX || memchr(text, 0, len) != NULL) return ERROR_INVALID_NAME;
    int units = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)text, (int)len, NULL, 0);
    if (units <= 0) return GetLastError();
    wchar_t *wide = malloc(((size_t)units + 1) * sizeof(wchar_t));
    if (wide == NULL) return ERROR_NOT_ENOUGH_MEMORY;
    if (MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)text, (int)len, wide, units) != units) {
        uint32_t code = GetLastError();
        free(wide);
        return code;
    }
    wide[units] = 0;
    *out = wide;
    return 0;
}

/* The caller frees *out. */
static uint32_t bdm_path(const uint8_t *text, size_t len, wchar_t **out) {
    wchar_t *wide = NULL;
    uint32_t code = bdm_wide(text, len, &wide);
    if (code != 0) return code;

    /* Room for the longest prefix, `\\?\UNC\`, in front of the full path. */
    const size_t room = 8;
    DWORD need = GetFullPathNameW(wide, 0, NULL, NULL);
    wchar_t *buffer = need == 0 ? NULL : malloc((room + need) * sizeof(wchar_t));
    if (buffer == NULL) {
        code = need == 0 ? GetLastError() : ERROR_NOT_ENOUGH_MEMORY;
        free(wide);
        return code;
    }
    wchar_t *full = buffer + room;
    DWORD got = GetFullPathNameW(wide, need, full, NULL);
    if (got == 0 || got >= need) {
        code = got == 0 ? GetLastError() : ERROR_INVALID_NAME;
        free(wide);
        free(buffer);
        return code;
    }
    free(wide);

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

static uint32_t bdm_size(HANDLE file, uint64_t *size) {
    LARGE_INTEGER now;
    if (!GetFileSizeEx(file, &now)) return GetLastError();
    *size = (uint64_t)now.QuadPart;
    return 0;
}

static uint32_t bdm_set_size(HANDLE file, uint64_t size) {
    if (size > INT64_MAX) return ERROR_FILE_TOO_LARGE;
    FILE_END_OF_FILE_INFO end;
    end.EndOfFile.QuadPart = (LONGLONG)size;
    return SetFileInformationByHandle(file, FileEndOfFileInfo, &end, sizeof(end)) ? 0 : GetLastError();
}

uint32_t bdm_disk_open(const uint8_t *path, size_t path_len, uint64_t *out) {
    wchar_t *wide = NULL;
    uint32_t code = bdm_path(path, path_len, &wide);
    if (code != 0) return code;
    HANDLE file = CreateFileW(wide, GENERIC_READ | GENERIC_WRITE | DELETE, FILE_SHARE_READ | FILE_SHARE_DELETE,
                              NULL, OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OVERLAPPED, NULL);
    if (file == INVALID_HANDLE_VALUE) code = GetLastError();
    else *out = (uint64_t)(uintptr_t)file;
    free(wide);
    return code;
}

static uint32_t bdm_mark_sparse(HANDLE file, uint32_t *sparse) {
    OVERLAPPED op = {0};
    op.hEvent = CreateEventW(NULL, TRUE, FALSE, NULL);
    if (op.hEvent == NULL) return GetLastError();
    DWORD got = 0;
    uint32_t code = 0;
    if (!DeviceIoControl(file, FSCTL_SET_SPARSE, NULL, 0, NULL, 0, NULL, &op)) code = GetLastError();
    if (code == ERROR_IO_PENDING) code = GetOverlappedResult(file, &op, &got, TRUE) ? 0 : GetLastError();
    CloseHandle(op.hEvent);
    *sparse = code == 0;
    return code == ERROR_INVALID_FUNCTION || code == ERROR_NOT_SUPPORTED ? 0 : code;
}

uint32_t bdm_disk_reserve(uint64_t file, uint64_t size, uint32_t *sparse) {
    HANDLE handle = bdm_handle(file);
    uint32_t code = bdm_mark_sparse(handle, sparse);
    if (code != 0) return code;
    if (*sparse) return bdm_set_size(handle, size);

    /* Without sparse support (exFAT, FAT32) a size set up front makes the first high-offset write fill the whole
       gap with zeros, which can take minutes. So the file grows as bytes arrive, and bdm_disk_close sets the size.
       FAT32 would then refuse a large file only after 4 GiB of work, so that limit is checked here. */
    wchar_t system[MAX_PATH + 1];
    if (size > UINT32_MAX &&
        GetVolumeInformationByHandleW(handle, NULL, 0, NULL, NULL, NULL, system, MAX_PATH + 1) &&
        bdm_starts(system, L"FAT")) {
        return ERROR_FILE_TOO_LARGE;
    }
    uint64_t now = 0;
    code = bdm_size(handle, &now);
    if (code != 0 || size >= now) return code;
    return bdm_set_size(handle, size);
}

/* One event waits here between transfers, so that most of them need no new one. */
static HANDLE volatile spare_event;

static HANDLE bdm_take_event(void) {
    HANDLE event = InterlockedExchangePointer((PVOID volatile *)&spare_event, NULL);
    return event != NULL ? event : CreateEventW(NULL, TRUE, FALSE, NULL);
}

static void bdm_give_event(HANDLE event) {
    HANDLE old = InterlockedExchangePointer((PVOID volatile *)&spare_event, event);
    if (old != NULL) CloseHandle(old);
}

/* Moves up to `len` bytes; `done` is less than `len` only at the end of the file or on an error. */
static uint32_t bdm_transfer(HANDLE file, uint64_t at, uint8_t *into, const uint8_t *from, size_t len, uint64_t *done) {
    *done = 0;
    if (len == 0) return 0;
    if ((uint64_t)len > UINT64_MAX - at) return ERROR_INVALID_PARAMETER;
    HANDLE event = bdm_take_event();
    if (event == NULL) return GetLastError();
    uint32_t code = 0;
    while (*done < len) {
        uint64_t offset = at + *done;
        size_t left = len - (size_t)*done;
        DWORD want = left > BDM_MAX_CHUNK ? BDM_MAX_CHUNK : (DWORD)left;
        OVERLAPPED op = {0};
        op.Offset = (DWORD)offset;
        op.OffsetHigh = (DWORD)(offset >> 32);
        op.hEvent = event;
        BOOL ok = into != NULL ? ReadFile(file, into + *done, want, NULL, &op)
                               : WriteFile(file, from + *done, want, NULL, &op);
        DWORD got = 0;
        if (!ok) code = GetLastError();
        if (ok || code == ERROR_IO_PENDING) code = GetOverlappedResult(file, &op, &got, TRUE) ? 0 : GetLastError();
        if (code != 0) break;
        if (got == 0) {
            if (into == NULL) code = ERROR_WRITE_FAULT;
            break;
        }
        *done += got;
    }
    bdm_give_event(event);
    return code;
}

uint32_t bdm_disk_write(uint64_t file, uint64_t at, const uint8_t *data, size_t len) {
    uint64_t done = 0;
    return bdm_transfer(bdm_handle(file), at, NULL, data, len, &done);
}

uint32_t bdm_disk_read(uint64_t file, uint64_t at, uint8_t *data, size_t len, uint64_t *got) {
    uint32_t code = bdm_transfer(bdm_handle(file), at, data, NULL, len, got);
    return code == ERROR_HANDLE_EOF ? 0 : code;
}

uint32_t bdm_disk_flush(uint64_t file) {
    return FlushFileBuffers(bdm_handle(file)) ? 0 : GetLastError();
}

/* Grows the file to `size` first when it is shorter. The handle is closed in every case. */
uint32_t bdm_disk_close(uint64_t file, uint64_t size) {
    HANDLE handle = bdm_handle(file);
    uint32_t code = 0;
    if (size > 0) {
        uint64_t now = 0;
        code = bdm_size(handle, &now);
        if (code == 0 && now < size) code = bdm_set_size(handle, size);
    }
    if (!CloseHandle(handle) && code == 0) code = GetLastError();
    return code;
}

uint32_t bdm_disk_move(const uint8_t *from, size_t from_len, const uint8_t *to, size_t to_len) {
    wchar_t *source = NULL;
    wchar_t *target = NULL;
    uint32_t code = bdm_path(from, from_len, &source);
    if (code == 0) code = bdm_path(to, to_len, &target);
    if (code == 0 && !MoveFileExW(source, target, 0)) code = GetLastError();
    if (code == ERROR_NOT_SAME_DEVICE) {
        code = MoveFileExW(source, target, MOVEFILE_COPY_ALLOWED | MOVEFILE_WRITE_THROUGH) ? 0 : GetLastError();
    }
    free(source);
    free(target);
    return code;
}

uint32_t bdm_disk_remove(const uint8_t *path, size_t path_len) {
    wchar_t *wide = NULL;
    uint32_t code = bdm_path(path, path_len, &wide);
    if (code == 0 && !DeleteFileW(wide)) code = GetLastError();
    free(wide);
    return code;
}

/* Only a drive inside of the PC has a Recycle Bin. Using IFileOperation with FOFX_RECYCLEONDELETE ensures a disabled
   or full Recycle Bin returns an error instead of silently permanently deleting the file. */
uint32_t bdm_disk_recycle(const uint8_t *path, size_t path_len) {
    wchar_t *wide = NULL;
    uint32_t code = bdm_path(path, path_len, &wide);
    if (code != 0) return code;
    size_t units = wcslen(wide);
    wchar_t root[MAX_PATH] = {0};
    SHQUERYRBINFO bin = {.cbSize = sizeof(bin)};
    if (units >= BDM_LONG_PATH || bdm_starts(wide, L"\\\\") || !GetVolumePathNameW(wide, root, MAX_PATH) ||
        GetDriveTypeW(root) != DRIVE_FIXED || FAILED(SHQueryRecycleBinW(root, &bin))) {
        code = ERROR_NOT_SUPPORTED;
    } else if (GetFileAttributesW(wide) == INVALID_FILE_ATTRIBUTES) {
        code = GetLastError();
    } else {
        HRESULT com = CoInitializeEx(NULL, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
        IFileOperation *op = NULL;
        IShellItem *item = NULL;
        HRESULT hr = CoCreateInstance(&CLSID_FileOperation, NULL, CLSCTX_ALL, &IID_IFileOperation, (void **)&op);
        if (SUCCEEDED(hr)) hr = op->lpVtbl->SetOperationFlags(op, FOF_ALLOWUNDO | FOF_NO_UI | FOFX_RECYCLEONDELETE);
        if (SUCCEEDED(hr)) hr = SHCreateItemFromParsingName(wide, NULL, &IID_IShellItem, (void **)&item);
        if (SUCCEEDED(hr)) hr = op->lpVtbl->DeleteItem(op, item, NULL);
        if (SUCCEEDED(hr)) hr = op->lpVtbl->PerformOperations(op);
        BOOL aborted = FALSE;
        if (SUCCEEDED(hr)) op->lpVtbl->GetAnyOperationsAborted(op, &aborted);
        if (item != NULL) item->lpVtbl->Release(item);
        if (op != NULL) op->lpVtbl->Release(op);
        if (SUCCEEDED(com)) CoUninitialize();
        if (FAILED(hr) || aborted) code = ERROR_NOT_SUPPORTED;
    }
    free(wide);
    return code;
}

uint32_t bdm_disk_free_space(const uint8_t *dir, size_t dir_len, uint64_t *out) {
    wchar_t *wide = NULL;
    uint32_t code = bdm_path(dir, dir_len, &wide);
    if (code != 0) return code;
    ULARGE_INTEGER available;
    if (GetDiskFreeSpaceExW(wide, &available, NULL, NULL)) *out = available.QuadPart;
    else code = GetLastError();
    free(wide);
    return code;
}

uint32_t bdm_disk_allocated(const uint8_t *path, size_t path_len, uint64_t *out) {
    wchar_t *wide = NULL;
    uint32_t code = bdm_path(path, path_len, &wide);
    if (code != 0) return code;
    DWORD high = 0;
    SetLastError(0);
    DWORD low = GetCompressedFileSizeW(wide, &high);
    if (low == INVALID_FILE_SIZE) code = GetLastError();
    if (code == 0) *out = ((uint64_t)high << 32) | low;
    free(wide);
    return code;
}

/* Returns the length of the UTF-8 text, or 0 when Windows has none for this code. */
uint64_t bdm_disk_message(uint32_t code, uint8_t *out, size_t len) {
    wchar_t text[512];
    DWORD units = FormatMessageW(FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS, NULL, code, 0, text,
                                 512, NULL);
    while (units > 0 && (text[units - 1] == L'\r' || text[units - 1] == L'\n' || text[units - 1] == L' ')) units--;
    if (units == 0 || len > INT32_MAX) return 0;
    int bytes = WideCharToMultiByte(CP_UTF8, 0, text, (int)units, (char *)out, (int)len, NULL, NULL);
    return bytes > 0 ? (uint64_t)bytes : 0;
}
