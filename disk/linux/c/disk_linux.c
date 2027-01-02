#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/random.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <sys/vfs.h>
#include <time.h>
#include <unistd.h>

#define BDM_MAX_CHUNK (1u << 30)
#define BDM_COPY_CHUNK (1u << 20)

#define BDM_TRY_SIZE (1u << 20)

/* MSDOS_SUPER_MAGIC of <linux/magic.h>, for every FAT. */
#define BDM_FS_FAT 0x4d44

static int bdm_fd(uint64_t file) { return (int)file; }

/* `out` has PATH_MAX bytes. */
static uint32_t bdm_path(const uint8_t *text, size_t len, char *out) {
    if (len == 0) return ENOENT;
    /* A NUL would silently cut the path short and open another file. */
    if (memchr(text, 0, len) != NULL) return EINVAL;
    if (len >= PATH_MAX) return ENAMETOOLONG;
    memcpy(out, text, len);
    out[len] = 0;
    return 0;
}

/* Makes the names in the folder of `path` survive a power loss. A file system that cannot do this has no other way,
   so a failure is no error. */
static void bdm_sync_folder(const char *path) {
    char folder[PATH_MAX];
    const char *slash = strrchr(path, '/');
    if (slash == NULL) strcpy(folder, ".");
    else snprintf(folder, sizeof(folder), "%.*s", slash == path ? 1 : (int)(slash - path), path);
    int fd = open(folder, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    if (fd < 0) return;
    (void)fsync(fd);
    (void)close(fd);
}

static uint32_t bdm_size(int fd, uint64_t *size) {
    struct stat now;
    if (fstat(fd, &now) != 0) return (uint32_t)errno;
    *size = (uint64_t)now.st_size;
    return 0;
}

/* Linux ends a program that passes its own limit of the file size (`ulimit -f`), so the limit is checked first. */
static uint32_t bdm_check_limit(uint64_t end) {
    struct rlimit limit;
    if (end > INT64_MAX) return EFBIG;
    if (getrlimit(RLIMIT_FSIZE, &limit) == 0 && limit.rlim_cur != RLIM_INFINITY && end > limit.rlim_cur) return EFBIG;
    return 0;
}

static uint32_t bdm_set_size(int fd, uint64_t size) {
    uint32_t code = bdm_check_limit(size);
    if (code != 0) return code;
    while (ftruncate(fd, (off_t)size) != 0) {
        if (errno != EINTR) return (uint32_t)errno;
    }
    return 0;
}

/* Two programs that write to one file would destroy it. A lock belongs to one open file, so this also refuses a second
   open in this program. A file system without locks gets none. */
static uint32_t bdm_lock(int fd) {
    if (flock(fd, LOCK_EX | LOCK_NB) == 0) return 0;
    return errno == EWOULDBLOCK ? ETXTBSY : 0;
}

/* Whether `path` still names the open file. Another program can move it away between the open and the lock. */
static int bdm_same_file(int fd, const char *path) {
    struct stat ours, there;
    return fstat(fd, &ours) == 0 && lstat(path, &there) == 0 && ours.st_dev == there.st_dev && ours.st_ino == there.st_ino;
}

uint32_t bdm_linux_disk_open(const uint8_t *text, size_t len, uint64_t *out) {
    char path[PATH_MAX];
    uint32_t code = bdm_path(text, len, path);
    if (code != 0) return code;
    for (int tries = 0; tries < 100; tries++) {
        const int flags = O_RDWR | O_CLOEXEC | O_NOFOLLOW | O_NOCTTY | O_NONBLOCK;
        int fd = open(path, flags);
        if (fd < 0 && errno == ENOENT) {
            fd = open(path, flags | O_CREAT | O_EXCL, 0666);
            if (fd < 0 && errno == EEXIST) continue;
            if (fd >= 0) bdm_sync_folder(path);
        }
        if (fd < 0) {
            if (errno == EINTR) continue;
            return (uint32_t)errno;
        }
        struct stat kind;
        code = fstat(fd, &kind) != 0 ? (uint32_t)errno : S_ISREG(kind.st_mode) ? bdm_lock(fd) : EISDIR;
        if (code == 0 && bdm_same_file(fd, path)) {
            *out = (uint64_t)fd;
            return 0;
        }
        (void)close(fd);
        if (code != 0) return code;
    }
    return EBUSY;
}

/* A file grows from `now` by a small gap here. A file system with sparse files stores nothing for that. */
static uint32_t bdm_try_gap(int fd, uint64_t now, uint32_t *sparse) {
    struct stat before, after;
    if (fstat(fd, &before) != 0) return (uint32_t)errno;
    uint32_t code = bdm_set_size(fd, now + BDM_TRY_SIZE);
    if (code != 0) return code;
    if (fstat(fd, &after) != 0) return (uint32_t)errno;
    *sparse = after.st_blocks - before.st_blocks < BDM_TRY_SIZE / 512 / 2;
    return *sparse ? 0 : bdm_set_size(fd, now);
}

uint32_t bdm_linux_disk_reserve(uint64_t file, uint64_t size, uint32_t *sparse) {
    int fd = bdm_fd(file);
    struct statfs system;
    uint64_t now = 0;
    *sparse = 1;
    uint32_t code = bdm_size(fd, &now);
    if (code != 0) return code;
    /* FAT would refuse a large file only after 4 GiB of work. */
    if (size > UINT32_MAX && fstatfs(fd, &system) == 0 && system.f_type == BDM_FS_FAT) return EFBIG;
    code = bdm_check_limit(size);
    if (code == 0 && size > now && size - now > BDM_TRY_SIZE) code = bdm_try_gap(fd, now, sparse);
    /* FAT and exFAT fill a gap with zeros, which can take minutes. So there the file grows as bytes arrive, and
       bdm_linux_disk_close sets the size. */
    return code == 0 && *sparse ? bdm_set_size(fd, size) : code;
}

uint32_t bdm_linux_disk_write(uint64_t file, uint64_t at, const uint8_t *data, size_t len) {
    if (len > INT64_MAX || at > INT64_MAX - len) return EFBIG;
    uint32_t code = bdm_check_limit(at + len);
    size_t done = 0;
    while (code == 0 && done < len) {
        size_t want = len - done > BDM_MAX_CHUNK ? BDM_MAX_CHUNK : len - done;
        ssize_t got = pwrite(bdm_fd(file), data + done, want, (off_t)(at + done));
        if (got > 0) done += (size_t)got;
        else if (got == 0) code = EIO;
        else if (errno != EINTR) code = (uint32_t)errno;
    }
    return code;
}

/* `got` is less than `len` only at the end of the file or on an error. */
uint32_t bdm_linux_disk_read(uint64_t file, uint64_t at, uint8_t *data, size_t len, uint64_t *got) {
    *got = 0;
    if (len > INT64_MAX || at > INT64_MAX - len) return EINVAL;
    while (*got < len) {
        size_t left = len - (size_t)*got;
        ssize_t now = pread(bdm_fd(file), data + *got, left > BDM_MAX_CHUNK ? BDM_MAX_CHUNK : left, (off_t)(at + *got));
        if (now == 0) break;
        if (now > 0) *got += (uint64_t)now;
        else if (errno != EINTR) return (uint32_t)errno;
    }
    return 0;
}

/* The size counts as data here, but not the times. */
static uint32_t bdm_sync(int fd) {
    while (fdatasync(fd) != 0) {
        if (errno != EINTR) return (uint32_t)errno;
    }
    return 0;
}

uint32_t bdm_linux_disk_flush(uint64_t file) { return bdm_sync(bdm_fd(file)); }

/* Grows the file to `size` first when it is shorter. The file is closed in every case. */
uint32_t bdm_linux_disk_close(uint64_t file, uint64_t size) {
    int fd = bdm_fd(file);
    uint32_t code = 0;
    if (size > 0) {
        uint64_t now = 0;
        code = bdm_size(fd, &now);
        if (code == 0 && now < size) code = bdm_set_size(fd, size);
    }
    /* A program that starts right now has a copy of the file until it runs, and that copy would keep the lock. */
    (void)flock(fd, LOCK_UN);
    if (close(fd) != 0 && code == 0 && errno != EINTR) code = (uint32_t)errno;
    return code;
}

/* Whether the file system does not know the call, in contrast to a refusal of this one file. */
static int bdm_unknown(uint32_t code) {
    return code == EINVAL || code == ENOSYS || code == EOPNOTSUPP || code == ENOTTY;
}

static uint32_t bdm_move_by_link(const char *from, const char *to) {
    if (link(from, to) != 0) return (uint32_t)errno;
    if (unlink(from) == 0) return 0;
    uint32_t code = (uint32_t)errno;
    (void)unlink(to);
    return code;
}

/* An empty file takes the name first, and the rename replaces only that one. */
static uint32_t bdm_move_by_claim(const char *from, const char *to) {
    struct stat source;
    if (lstat(from, &source) != 0) return (uint32_t)errno;
    int fd;
    do fd = open(to, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
    while (fd < 0 && errno == EINTR);
    if (fd < 0) return (uint32_t)errno;
    (void)close(fd);
    if (rename(from, to) == 0) return 0;
    uint32_t code = (uint32_t)errno;
    (void)unlink(to);
    return code;
}

/* Gives `from` the name `to` on the same file system. */
static uint32_t bdm_rename(const char *from, const char *to, uint32_t way) {
    uint32_t code = 0;
    if (way == 0) {
        code = renameat2(AT_FDCWD, from, AT_FDCWD, to, RENAME_NOREPLACE) == 0 ? 0 : (uint32_t)errno;
        if (!bdm_unknown(code)) return code;
    }
    if (way <= 1) {
        code = bdm_move_by_link(from, to);
        /* EPERM is the answer of a file system without links, and of Linux for the file of another user. */
        if (!bdm_unknown(code) && code != EPERM && code != EMLINK) return code;
    }
    return bdm_move_by_claim(from, to);
}

static uint32_t bdm_copy_bytes(int source, int target) {
    uint8_t *chunk = malloc(BDM_COPY_CHUNK);
    if (chunk == NULL) return ENOMEM;
    uint64_t at = 0;
    uint64_t got = 0;
    uint32_t code = 0;
    do {
        code = bdm_linux_disk_read((uint64_t)source, at, chunk, BDM_COPY_CHUNK, &got);
        if (code == 0) code = bdm_linux_disk_write((uint64_t)target, at, chunk, (size_t)got);
        at += got;
    } while (code == 0 && got == BDM_COPY_CHUNK);
    free(chunk);
    return code == 0 ? bdm_sync(target) : code;
}

/* Copies to a name of its own beside the target, so that a half copy never has the name of the finished file. */
static uint32_t bdm_move_by_copy(const char *from, const char *to, uint32_t way) {
    struct stat old;
    if (lstat(to, &old) == 0) return EEXIST;
    char work[PATH_MAX];
    const char *slash = strrchr(to, '/');
    int folder = slash == NULL ? 0 : (int)(slash - to) + 1;
    uint64_t mark = 0;
    ssize_t rnd;
    do rnd = getrandom(&mark, sizeof(mark), 0);
    while (rnd < 0 && errno == EINTR);
    if (rnd != (ssize_t)sizeof(mark)) return EIO;
    int len = snprintf(work, sizeof(work), "%.*s.%016llx.bloodpart", folder, to, (unsigned long long)mark);
    if (len >= (int)sizeof(work)) return ENAMETOOLONG;

    int source;
    do source = open(from, O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK);
    while (source < 0 && errno == EINTR);
    if (source < 0) return (uint32_t)errno;
    uint32_t code = fstat(source, &old) == 0 ? 0 : (uint32_t)errno;
    int target = -1;
    if (code == 0) {
        do target = open(work, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, old.st_mode & 0777);
        while (target < 0 && errno == EINTR);
        if (target < 0) code = (uint32_t)errno;
    }
    if (target >= 0) {
        code = bdm_copy_bytes(source, target);
        if (close(target) != 0 && code == 0 && errno != EINTR) code = (uint32_t)errno;
        if (code == 0) code = bdm_rename(work, to, way);
        if (code != 0) (void)unlink(work);
    }
    (void)close(source);
    if (code == 0 && unlink(from) != 0) {
        code = (uint32_t)errno;
        (void)unlink(to);
    }
    return code;
}

/* Answers EEXIST when `to` has a file already. `way` is 0, or for tests the first way to try: 1 a link, 2 an empty file
   that holds the name, 3 a copy. */
uint32_t bdm_linux_disk_move(const uint8_t *from_text, size_t from_len, const uint8_t *to_text, size_t to_len,
                             uint32_t way) {
    char from[PATH_MAX], to[PATH_MAX];
    uint32_t code = bdm_path(from_text, from_len, from);
    if (code == 0) code = bdm_path(to_text, to_len, to);
    if (code != 0) return code;
    code = way == 3 ? EXDEV : bdm_rename(from, to, way);
    if (code == EXDEV) code = bdm_move_by_copy(from, to, way == 3 ? 0 : way);
    if (code == 0) bdm_sync_folder(to);
    return code;
}

uint32_t bdm_linux_disk_remove(const uint8_t *text, size_t len) {
    char path[PATH_MAX];
    uint32_t code = bdm_path(text, len, path);
    return code == 0 && unlink(path) != 0 ? (uint32_t)errno : code;
}

/* The trash of freedesktop.org in `top`, which has a folder for the files and one for the notes about them. `top` has to
   exist, or be made by the caller. The note comes first and is made only once, so it also takes the name. */
static uint32_t bdm_trash_in(const char *top, const char *path, const char *from) {
    char files[PATH_MAX], notes[PATH_MAX], note[PATH_MAX], target[PATH_MAX];
    const char *slash = strrchr(path, '/');
    const char *name = slash == NULL ? path : slash + 1;
    if (snprintf(files, sizeof(files), "%s/files", top) >= (int)sizeof(files) ||
        snprintf(notes, sizeof(notes), "%s/info", top) >= (int)sizeof(notes)) return ENAMETOOLONG;
    if ((mkdir(files, 0700) != 0 && errno != EEXIST) || (mkdir(notes, 0700) != 0 && errno != EEXIST)) return (uint32_t)errno;
    int fd = -1;
    for (int i = 1; i < 10000 && fd < 0; i++) {
        char number[16] = "";
        if (i > 1) snprintf(number, sizeof(number), ".%d", i);
        if (snprintf(note, sizeof(note), "%s/%s%s.trashinfo", notes, name, number) >= (int)sizeof(note) ||
            snprintf(target, sizeof(target), "%s/%s%s", files, name, number) >= (int)sizeof(target)) return ENAMETOOLONG;
        struct stat old;
        if (lstat(target, &old) == 0) continue;
        do fd = open(note, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
        while (fd < 0 && errno == EINTR);
        if (fd < 0 && errno != EEXIST) return (uint32_t)errno;
    }
    if (fd < 0) return EEXIST;
    char when[32] = "";
    time_t now = time(NULL);
    struct tm local;
    if (localtime_r(&now, &local) != NULL) strftime(when, sizeof(when), "%Y-%m-%dT%H:%M:%S", &local);
    int bad = dprintf(fd, "[Trash Info]\nPath=") < 0;
    for (const char *at = from; !bad && *at != 0; at++) {
        unsigned char c = (unsigned char)*at;
        int plain = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || strchr("/-_.~", c) != NULL;
        bad = plain ? dprintf(fd, "%c", c) < 0 : dprintf(fd, "%%%02X", c) < 0;
    }
    if (!bad) bad = dprintf(fd, "\nDeletionDate=%s\n", when) < 0;
    uint32_t code = bad ? EIO : 0;
    if (close(fd) != 0 && code == 0) code = (uint32_t)errno;
    if (code == 0 && rename(path, target) != 0) code = (uint32_t)errno;
    if (code != 0) (void)unlink(note);
    return code;
}

/* The trash in the home folder for files on the same file system, and else `.Trash-<user>` at the top of the other one. */
uint32_t bdm_linux_disk_recycle(const uint8_t *text, size_t len) {
    char given[PATH_MAX], path[PATH_MAX], top[PATH_MAX];
    uint32_t code = bdm_path(text, len, given);
    if (code != 0) return code;
    struct stat file, folder;
    /* A link goes to the trash itself, and not what it points to. */
    if (lstat(given, &file) != 0) return (uint32_t)errno;
    if (given[0] == '/') strcpy(path, given);
    else {
        char here[PATH_MAX];
        if (getcwd(here, sizeof(here)) == NULL) return (uint32_t)errno;
        if (snprintf(path, sizeof(path), "%s/%s", here, given) >= (int)sizeof(path)) return ENAMETOOLONG;
    }
    const char *data = getenv("XDG_DATA_HOME");
    const char *home = getenv("HOME");
    int made = data != NULL && data[0] == '/' ? snprintf(top, sizeof(top), "%s/Trash", data)
               : home != NULL && home[0] == '/' ? snprintf(top, sizeof(top), "%s/.local/share/Trash", home) : 0;
    if (made >= (int)sizeof(top)) return ENAMETOOLONG;
    if (made > 0) {
        for (char *at = top + 1; ; at++) {
            if (*at != '/' && *at != 0) continue;
            char kept = *at;
            *at = 0;
            int failed = mkdir(top, 0700) != 0 && errno != EEXIST;
            *at = kept;
            if (failed || kept == 0) break;
        }
        if (stat(top, &folder) == 0 && folder.st_dev == file.st_dev) return bdm_trash_in(top, path, path);
    }
    /* Canonicalize the parent folder so symlinked directories (e.g. ~/Downloads -> /mnt/data/Downloads) place
       .Trash-<uid> at the real mount root instead of inside the symlinked subfolder. Keep the leaf untouched so
       symlinks themselves are trashed without dereferencing. */
    char real_path[PATH_MAX];
    const char *leaf = strrchr(path, '/');
    if (leaf != NULL) {
        char parent[PATH_MAX], canon[PATH_MAX];
        size_t plen = (size_t)(leaf - path);
        if (plen == 0) strcpy(parent, "/");
        else {
            memcpy(parent, path, plen);
            parent[plen] = 0;
        }
        if (realpath(parent, canon) != NULL) {
            int n = strcmp(canon, "/") == 0 ? snprintf(real_path, sizeof(real_path), "/%s", leaf + 1)
                                            : snprintf(real_path, sizeof(real_path), "%s/%s", canon, leaf + 1);
            if (n > 0 && n < (int)sizeof(real_path)) strcpy(path, real_path);
        }
    }
    strcpy(top, path);
    size_t end = 0;
    for (;;) {
        char *slash = strrchr(top, '/');
        if (slash == NULL) return EXDEV;
        *slash = 0;
        if (stat(top[0] == 0 ? "/" : top, &folder) != 0) return (uint32_t)errno;
        if (folder.st_dev != file.st_dev) break;
        end = strlen(top);
        if (end == 0) break;
    }
    if (end == 0) return EXDEV;
    char trash[PATH_MAX];
    if (snprintf(trash, sizeof(trash), "%.*s/.Trash-%u", (int)end, path, (unsigned)getuid()) >= (int)sizeof(trash)) return ENAMETOOLONG;
    if (mkdir(trash, 0700) != 0 && errno != EEXIST) return (uint32_t)errno;
    /* Somebody else could have put a link there. */
    if (lstat(trash, &folder) != 0 || !S_ISDIR(folder.st_mode) || folder.st_uid != getuid()) return EPERM;
    return bdm_trash_in(trash, path, path + end + 1);
}

uint32_t bdm_linux_disk_free_space(const uint8_t *text, size_t len, uint64_t *out) {
    char path[PATH_MAX];
    uint32_t code = bdm_path(text, len, path);
    if (code != 0) return code;
    struct statvfs volume;
    while (statvfs(path, &volume) != 0) {
        if (errno != EINTR) return (uint32_t)errno;
    }
    /* Some network and user space file systems say 0 for everything they do not know. */
    if (volume.f_blocks == 0) return ENOSYS;
    *out = (uint64_t)volume.f_bavail * volume.f_frsize;
    return 0;
}

uint32_t bdm_linux_disk_allocated(const uint8_t *text, size_t len, uint64_t *out) {
    char path[PATH_MAX];
    uint32_t code = bdm_path(text, len, path);
    if (code != 0) return code;
    struct stat now;
    if (lstat(path, &now) != 0) return (uint32_t)errno;
    *out = (uint64_t)now.st_blocks * 512;
    return 0;
}

/* Returns the length of the text, or 0 when Linux has none for this code. */
uint64_t bdm_linux_disk_message(uint32_t code, uint8_t *out, size_t len) {
    const char *text = code > INT_MAX ? NULL : strerrordesc_np((int)code);
    size_t size = text == NULL ? 0 : strlen(text);
    if (size > len) return 0;
    if (size > 0) memcpy(out, text, size);
    return size;
}
