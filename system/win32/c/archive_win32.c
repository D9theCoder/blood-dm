#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "text_win32.h"

/* Windows has libarchive since 2018, for tar.exe and later for Explorer. The program tar.exe itself leaves out files
   whose names do not fit into the old code page, so this calls the library. */

typedef wchar_t bdm_char;

#define BDM_ARCHIVE_OK 0
#define BDM_ARCHIVE_EOF 1
#define BDM_ARCHIVE_WARN (-20)
#define BDM_KIND_MASK 0170000
#define BDM_KIND_FILE 0100000
#define BDM_KIND_FOLDER 0040000
#define BDM_BLOCK (1u << 18)

typedef struct {
    void *(*open)(void);
    int (*close)(void *);
    int (*file)(void *, const bdm_char *, size_t);
    int (*next)(void *, void **);
    int64_t (*read)(void *, void *, size_t);
    const char *(*error)(void *);
    const bdm_char *(*name)(void *);
    const bdm_char *(*hardlink)(void *);
    int64_t (*size)(void *);
    int (*size_known)(void *);
    unsigned (*type)(void *);
    unsigned (*perm)(void *);
    int (*encrypted)(void *);
    int (*options)(void *, const char *);
    int (*(formats[6]))(void *);
    int (*(filters[6]))(void *);
} bdm_library;

typedef struct {
    void *archive;
    void *entry;
} bdm_reader;

static const char *const bdm_formats[] = {"7zip", "rar", "rar5", "tar", "gnutar", "zip"};
static const char *const bdm_filters[] = {"bzip2", "compress", "gzip", "lzma", "xz", "zstd"};
static bdm_library bdm_lib;
static int bdm_lib_good;
static INIT_ONCE bdm_lib_once = INIT_ONCE_STATIC_INIT;

static void *bdm_symbol(HMODULE from, const char *name) { return (void *)(uintptr_t)GetProcAddress(from, name); }

static BOOL CALLBACK bdm_load(PINIT_ONCE once, PVOID parameter, PVOID *context) {
    (void)once;
    (void)parameter;
    (void)context;
    /* Only the one of Windows itself. */
    HMODULE from = LoadLibraryExW(L"archiveint.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (from == NULL) return TRUE;
    bdm_library l = {0};
    int good = 1;
#define BDM_GET(field, name) good = good && (*(void **)&l.field = bdm_symbol(from, "archive_" name)) != NULL
    BDM_GET(open, "read_new");
    BDM_GET(close, "read_free");
    BDM_GET(options, "read_set_options");
    BDM_GET(file, "read_open_filename_w");
    BDM_GET(next, "read_next_header");
    BDM_GET(read, "read_data");
    BDM_GET(error, "error_string");
    BDM_GET(name, "entry_pathname_w");
    BDM_GET(hardlink, "entry_hardlink_w");
    BDM_GET(size, "entry_size");
    BDM_GET(size_known, "entry_size_is_set");
    BDM_GET(type, "entry_filetype");
    BDM_GET(perm, "entry_perm");
    BDM_GET(encrypted, "entry_is_encrypted");
#undef BDM_GET
    char name[64];
    /* An old library knows fewer kinds. */
    for (size_t i = 0; i < 6; i++) {
        snprintf(name, sizeof(name), "archive_read_support_format_%s", bdm_formats[i]);
        *(void **)&l.formats[i] = bdm_symbol(from, name);
        snprintf(name, sizeof(name), "archive_read_support_filter_%s", bdm_filters[i]);
        *(void **)&l.filters[i] = bdm_symbol(from, name);
    }
    bdm_lib = l;
    bdm_lib_good = good;
    return TRUE;
}

static void bdm_prepare(void *archive) {
    for (size_t i = 0; i < 6; i++) {
        if (bdm_lib.formats[i] != NULL) bdm_lib.formats[i](archive);
        if (bdm_lib.filters[i] == NULL) continue;
        /* For a filter that it was built without, the library would run a program from the PATH. */
        void *probe = bdm_lib.open();
        if (probe == NULL) continue;
        if (bdm_lib.filters[i](probe) == BDM_ARCHIVE_OK) bdm_lib.filters[i](archive);
        bdm_lib.close(probe);
    }
    /* Most tar files come from Linux. Without this, Windows takes their names for its old code page. */
    bdm_lib.options(archive, "tar:hdrcharset=UTF-8");
}

/* The last error of the library. The answer is its length. */
uint64_t bdm_system_archive_error(uint64_t handle, uint8_t *out, size_t room) {
    const char *text = bdm_lib.error(((bdm_reader *)(uintptr_t)handle)->archive);
    size_t len = text == NULL ? 0 : strlen(text);
    if (len > room) len = room;
    if (len > 0) memcpy(out, text, len);
    return len;
}

/* Full path with \\?\ prefix when >= 240 UTF-16 units so archives deep in the tree open. Caller frees *out. */
static uint32_t bdm_archive_path(const uint8_t *text, size_t len, wchar_t **out) {
    wchar_t *wide = NULL;
    uint32_t code = bdm_wide(text, len, &wide);
    if (code != 0) return code;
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
    free(wide);
    if (got == 0 || got >= need) {
        free(buffer);
        return got == 0 ? GetLastError() : ERROR_INVALID_NAME;
    }
    const wchar_t *prefix = L"";
    if (got >= 240 && wcsncmp(full, L"\\\\?\\", 4) != 0 && wcsncmp(full, L"\\\\.\\", 4) != 0) {
        if (wcsncmp(full, L"\\\\", 2) == 0) {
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

/* Answers 0 when the system has no library for archives, 1 when it is open, and 2 when it cannot be read. */
uint32_t bdm_system_archive_open(const uint8_t *path, size_t len, uint64_t *handle) {
    *handle = 0;
    InitOnceExecuteOnce(&bdm_lib_once, bdm_load, NULL, NULL);
    if (!bdm_lib_good) return 0;
    wchar_t *wide = NULL;
    if (bdm_archive_path(path, len, &wide) != 0) return 2;
    bdm_reader *reader = calloc(1, sizeof(*reader));
    if (reader != NULL) reader->archive = bdm_lib.open();
    int good = reader != NULL && reader->archive != NULL;
    if (good) {
        bdm_prepare(reader->archive);
        good = bdm_lib.file(reader->archive, wide, BDM_BLOCK) >= BDM_ARCHIVE_WARN;
    }
    free(wide);
    if (good) {
        *handle = (uint64_t)(uintptr_t)reader;
        return 1;
    }
    if (reader != NULL && reader->archive != NULL) bdm_lib.close(reader->archive);
    free(reader);
    return 2;
}

void bdm_system_archive_close(uint64_t handle) {
    bdm_reader *reader = (bdm_reader *)(uintptr_t)handle;
    bdm_lib.close(reader->archive);
    free(reader);
}

/* Writes a name as UTF-8. 0 when there is none, or when it is too long. */
static int bdm_put(const wchar_t *text, uint8_t *out, size_t room, uint64_t *used) {
    if (text == NULL || text[0] == 0) return 0;
    int bytes = WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, text, (int)wcslen(text), (char *)out, (int)room, NULL, NULL);
    if (bytes <= 0) return 0;
    *used = (uint64_t)bytes;
    return 1;
}

/* Goes to the next entry. Answers 0 at the end, 1 for a file, 2 for a folder, 3 for a second name of the file `other`,
   4 for something else, 5 for an entry with a password, 6 for a broken archive, and 7 for a name that cannot be used. */
uint32_t bdm_system_archive_next(uint64_t handle, uint8_t *name, size_t room, uint64_t *name_len, uint8_t *other,
                                  size_t other_room, uint64_t *other_len, uint64_t *size, uint32_t *mode) {
    bdm_reader *reader = (bdm_reader *)(uintptr_t)handle;
    *name_len = *other_len = *size = 0;
    *mode = 0;
    uint32_t kind = 6;
    int code = bdm_lib.next(reader->archive, &reader->entry);
    if (code == BDM_ARCHIVE_EOF) {
        kind = 0;
    } else if (code >= BDM_ARCHIVE_WARN) {
        unsigned type = bdm_lib.type(reader->entry) & BDM_KIND_MASK;
        const bdm_char *same = bdm_lib.hardlink(reader->entry);
        *mode = bdm_lib.perm(reader->entry);
        if (bdm_lib.size_known(reader->entry) && bdm_lib.size(reader->entry) > 0) *size = (uint64_t)bdm_lib.size(reader->entry);
        if (!bdm_put(bdm_lib.name(reader->entry), name, room, name_len)) kind = 7;
        else if (same != NULL) kind = bdm_put(same, other, other_room, other_len) ? 3 : 7;
        else if (type == BDM_KIND_FOLDER) kind = 2;
        else if (type != BDM_KIND_FILE) kind = 4;
        else kind = bdm_lib.encrypted(reader->entry) > 0 ? 5 : 1;
    }
    return kind;
}

/* The next bytes of the file from `next`. Answers 0 when it works, also at the end, where `got` is 0. */
uint32_t bdm_system_archive_read(uint64_t handle, uint8_t *data, size_t room, uint64_t *got) {
    *got = 0;
    int64_t n = bdm_lib.read(((bdm_reader *)(uintptr_t)handle)->archive, data, room);
    if (n < 0) return 1;
    *got = (uint64_t)n;
    return 0;
}
