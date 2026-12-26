#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/random.h>
#include <sys/stat.h>
#include <unistd.h>

#define BDM_OTHERS (S_IRWXG | S_IRWXO)
#define BDM_OTHERS_WRITE (S_IWGRP | S_IWOTH)

/* A path in two parts, so that both the check and the use mean the same folder. */
typedef struct {
    char folder[PATH_MAX];
    char name[NAME_MAX + 1];
} bdm_place;

static uint32_t bdm_split(const uint8_t *text, size_t len, bdm_place *out) {
    if (len == 0) return ENOENT;
    /* A NUL would silently cut the path short and open another file. */
    if (memchr(text, 0, len) != NULL) return EINVAL;
    const uint8_t *slash = memrchr(text, '/', len);
    size_t folder = slash == NULL ? 0 : (size_t)(slash - text) + 1;
    if (len == folder) return EISDIR;
    if (folder >= PATH_MAX || len - folder > NAME_MAX) return ENAMETOOLONG;
    if (folder == 0) strcpy(out->folder, ".");
    else snprintf(out->folder, sizeof(out->folder), "%.*s", (int)folder, (const char *)text);
    snprintf(out->name, sizeof(out->name), "%.*s", (int)(len - folder), (const char *)text + folder);
    return 0;
}

/* Who can write to the folder can put another file in the place of ours. Access lists count too, because Linux shows
   them in the rights of the group. */
static int bdm_open_to_others(const struct stat *folder) {
    return (folder->st_uid != geteuid() && folder->st_uid != 0) || (folder->st_mode & BDM_OTHERS_WRITE) != 0;
}

uint32_t bdm_linux_vault_read(const uint8_t *path, size_t path_len, uint8_t *data, size_t len, uint64_t *got,
                              uint32_t *exposed) {
    *got = 0;
    *exposed = 0;
    bdm_place place;
    uint32_t code = bdm_split(path, path_len, &place);
    if (code != 0) return code;
    int folder = open(place.folder, O_PATH | O_DIRECTORY | O_CLOEXEC);
    if (folder < 0) return (uint32_t)errno;
    int file = openat(folder, place.name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_NOCTTY | O_CLOEXEC);
    if (file < 0) code = (uint32_t)errno;
    if (code == ELOOP) *exposed = 1;

    struct stat info, around;
    if (code == 0 && (fstat(file, &info) != 0 || fstat(folder, &around) != 0)) code = (uint32_t)errno;
    if (code == 0) {
        *exposed = !S_ISREG(info.st_mode) || info.st_uid != geteuid() || (info.st_mode & BDM_OTHERS) != 0 ||
                   bdm_open_to_others(&around);
    }
    while (code == 0 && !*exposed && *got < len) {
        ssize_t now = read(file, data + *got, len - (size_t)*got);
        if (now == 0) break;
        if (now > 0) *got += (uint64_t)now;
        else if (errno != EINTR) code = (uint32_t)errno;
    }
    if (file >= 0) (void)close(file);
    (void)close(folder);
    return code;
}

/* A folder that others can write to becomes private when it is ours: with the usual settings of some systems, a new
   folder belongs to a group too. */
static uint32_t bdm_folder(const char *path, int *out) {
    if (mkdir(path, 0700) != 0 && errno != EEXIST) return (uint32_t)errno;
    int folder = open(path, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    if (folder < 0) return (uint32_t)errno;
    struct stat info;
    uint32_t code = fstat(folder, &info) == 0 ? 0 : (uint32_t)errno;
    if (code == 0 && bdm_open_to_others(&info)) {
        code = info.st_uid != geteuid() ? EPERM : fchmod(folder, 0700) == 0 ? 0 : (uint32_t)errno;
    }
    if (code != 0) (void)close(folder);
    else *out = folder;
    return code;
}

static uint32_t bdm_fill(int file, const uint8_t *data, size_t len) {
    /* The mask of the program may have taken rights away. */
    if (fchmod(file, 0600) != 0) return (uint32_t)errno;
    size_t done = 0;
    while (done < len) {
        ssize_t now = write(file, data + done, len - done);
        if (now > 0) done += (size_t)now;
        else if (now == 0) return EIO;
        else if (errno != EINTR) return (uint32_t)errno;
    }
    return fsync(file) == 0 ? 0 : (uint32_t)errno;
}

uint32_t bdm_linux_vault_write(const uint8_t *path, size_t path_len, const uint8_t *data, size_t len) {
    bdm_place place;
    uint32_t code = bdm_split(path, path_len, &place);
    if (code != 0) return code;
    int folder = -1;
    code = bdm_folder(place.folder, &folder);
    if (code != 0) return code;

    uint64_t mark = 0;
    char temp[40];
    ssize_t rnd;
    do rnd = getrandom(&mark, sizeof(mark), 0);
    while (rnd < 0 && errno == EINTR);
    if (rnd != (ssize_t)sizeof(mark)) code = EIO;
    snprintf(temp, sizeof(temp), ".%016llx.tmp", (unsigned long long)mark);
    /* O_EXCL: a file that somebody put there first would keep its own access rights. */
    int file = code == 0 ? openat(folder, temp, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600) : -1;
    if (code == 0 && file < 0) code = (uint32_t)errno;
    if (file >= 0) {
        code = bdm_fill(file, data, len);
        if (close(file) != 0 && code == 0 && errno != EINTR) code = (uint32_t)errno;
        if (code == 0 && renameat(folder, temp, folder, place.name) != 0) code = (uint32_t)errno;
        if (code != 0) (void)unlinkat(folder, temp, 0);
        /* The new name survives a power loss then. A file system that cannot do this has no other way. */
        else (void)fsync(folder);
    }
    (void)close(folder);
    return code;
}
