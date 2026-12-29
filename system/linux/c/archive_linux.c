#define _GNU_SOURCE
#include <dlfcn.h>
#include <locale.h>
#include <pthread.h>
#include <stdio.h>

#include "text_linux.h"

/* Most desktops have libarchive. It is loaded when somebody needs it, so blood-dm also starts without it. */

typedef char bdm_char;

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
static pthread_once_t bdm_lib_once = PTHREAD_ONCE_INIT;
/* The library translates names with the locale of its thread. */
static locale_t bdm_names;

static void *bdm_symbol(void *from, const char *name) { return dlsym(from, name); }

static void bdm_load(void) {
    void *from = dlopen("libarchive.so.13", RTLD_NOW | RTLD_LOCAL);
    if (from == NULL) return;
    bdm_names = newlocale(LC_CTYPE_MASK, "C.UTF-8", (locale_t)0);
    bdm_library l = {0};
    int good = 1;
#define BDM_GET(field, name) good = good && (*(void **)&l.field = bdm_symbol(from, "archive_" name)) != NULL
    BDM_GET(open, "read_new");
    BDM_GET(close, "read_free");
    BDM_GET(file, "read_open_filename");
    BDM_GET(next, "read_next_header");
    BDM_GET(read, "read_data");
    BDM_GET(error, "error_string");
    BDM_GET(name, "entry_pathname");
    BDM_GET(hardlink, "entry_hardlink");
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
}

/* The last error of the library. The answer is its length. */
uint64_t bdm_linux_system_archive_error(uint64_t handle, uint8_t *out, size_t room) {
    const char *text = bdm_lib.error(((bdm_reader *)(uintptr_t)handle)->archive);
    size_t len = text == NULL ? 0 : strlen(text);
    if (len > room) len = room;
    if (len > 0) memcpy(out, text, len);
    return len;
}

/* Answers 0 when the system has no library for archives, 1 when it is open, and 2 when it cannot be read. */
uint32_t bdm_linux_system_archive_open(const uint8_t *path, size_t len, uint64_t *handle) {
    *handle = 0;
    pthread_once(&bdm_lib_once, bdm_load);
    if (!bdm_lib_good) return 0;
    char *file = NULL;
    if (bdm_text(path, len, &file) != 0) return 2;
    bdm_reader *reader = calloc(1, sizeof(*reader));
    if (reader != NULL) reader->archive = bdm_lib.open();
    int good = reader != NULL && reader->archive != NULL;
    if (good) {
        bdm_prepare(reader->archive);
        locale_t before = bdm_names == (locale_t)0 ? (locale_t)0 : uselocale(bdm_names);
        good = bdm_lib.file(reader->archive, file, BDM_BLOCK) >= BDM_ARCHIVE_WARN;
        if (before != (locale_t)0) uselocale(before);
    }
    free(file);
    if (good) {
        *handle = (uint64_t)(uintptr_t)reader;
        return 1;
    }
    if (reader != NULL && reader->archive != NULL) bdm_lib.close(reader->archive);
    free(reader);
    return 2;
}

void bdm_linux_system_archive_close(uint64_t handle) {
    bdm_reader *reader = (bdm_reader *)(uintptr_t)handle;
    bdm_lib.close(reader->archive);
    free(reader);
}

/* Copies a name. 0 when there is none, or when it is too long. */
static int bdm_put(const char *text, uint8_t *out, size_t room, uint64_t *used) {
    size_t len = text == NULL ? 0 : strlen(text);
    if (len == 0 || len > room) return 0;
    memcpy(out, text, len);
    *used = len;
    return 1;
}

/* Goes to the next entry. Answers 0 at the end, 1 for a file, 2 for a folder, 3 for a second name of the file `other`,
   4 for something else, 5 for an entry with a password, 6 for a broken archive, and 7 for a name that cannot be used. */
uint32_t bdm_linux_system_archive_next(uint64_t handle, uint8_t *name, size_t room, uint64_t *name_len, uint8_t *other,
                                  size_t other_room, uint64_t *other_len, uint64_t *size, uint32_t *mode) {
    bdm_reader *reader = (bdm_reader *)(uintptr_t)handle;
    *name_len = *other_len = *size = 0;
    *mode = 0;
    locale_t before = bdm_names == (locale_t)0 ? (locale_t)0 : uselocale(bdm_names);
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
    if (before != (locale_t)0) uselocale(before);
    return kind;
}

/* The next bytes of the file from `next`. Answers 0 when it works, also at the end, where `got` is 0. */
uint32_t bdm_linux_system_archive_read(uint64_t handle, uint8_t *data, size_t room, uint64_t *got) {
    *got = 0;
    locale_t before = bdm_names == (locale_t)0 ? (locale_t)0 : uselocale(bdm_names);
    int64_t n = bdm_lib.read(((bdm_reader *)(uintptr_t)handle)->archive, data, room);
    if (before != (locale_t)0) uselocale(before);
    if (n < 0) return 1;
    *got = (uint64_t)n;
    return 0;
}
