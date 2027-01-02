#define _GNU_SOURCE
#include <fcntl.h>
#include <limits.h>
#include <openssl/evp.h>
#include <pwd.h>
#include <stdio.h>
#include <sys/stat.h>
#include <sys/xattr.h>

#include "text_linux.h"

#define BDM_BLOCK (1u << 20)
#define BDM_CIPHER_PART (1u << 30)
#define BDM_AES_BLOCK 16u

/* Copies the text of `code`, without a NUL. Answers its length, or 0 when Linux has none for this code. */
uint64_t bdm_linux_system_message(uint32_t code, uint8_t *out, size_t len) {
    const char *text = code > INT_MAX ? NULL : strerrordesc_np((int)code);
    size_t size = text == NULL ? 0 : strlen(text);
    if (size == 0 || size > len) return 0;
    memcpy(out, text, size);
    return size;
}

static uint32_t bdm_give(const char *text, uint8_t *out, size_t len, uint64_t *used) {
    size_t size = strlen(text);
    if (size == 0 || size > len) return size == 0 ? ENOENT : ENAMETOOLONG;
    memcpy(out, text, size);
    *used = size;
    return 0;
}

/* The home folder from the user database, for a program without HOME. */
uint32_t bdm_linux_system_home(uint8_t *out, size_t len, uint64_t *used) {
    *used = 0;
    struct passwd entry, *found = NULL;
    char room[4096];
    int code = getpwuid_r(getuid(), &entry, room, sizeof(room), &found);
    if (code != 0) return (uint32_t)code;
    return found == NULL || found->pw_dir == NULL ? ENOENT : bdm_give(found->pw_dir, out, len, used);
}

/* The file of this program. */
uint32_t bdm_linux_system_own(uint8_t *out, size_t len, uint64_t *used) {
    *used = 0;
    char path[PATH_MAX + 1];
    ssize_t got = readlink("/proc/self/exe", path, sizeof(path) - 1);
    if (got <= 0) return got < 0 ? (uint32_t)errno : ENOENT;
    path[got] = 0;
    /* Linux adds this when an update has replaced the file while the program runs. */
    static const char gone[] = " (deleted)";
    size_t tail = sizeof(gone) - 1;
    struct stat there;
    if ((size_t)got > tail && strcmp(path + got - tail, gone) == 0 && lstat(path, &there) != 0) path[got - tail] = 0;
    return bdm_give(path, out, len, used);
}

typedef struct {
    int file;
    EVP_MD_CTX *hash;
    uint8_t block[BDM_BLOCK];
} bdm_digest;

static bdm_digest *bdm_digest_of(uint64_t digest) { return (bdm_digest *)(uintptr_t)digest; }

void bdm_linux_system_digest_close(uint64_t digest) {
    bdm_digest *d = bdm_digest_of(digest);
    if (d == NULL) return;
    EVP_MD_CTX_free(d->hash);
    bdm_shut(&d->file);
    free(d);
}

uint32_t bdm_linux_system_digest_open(const uint8_t *path, size_t path_len, uint64_t *out) {
    *out = 0;
    char *name = NULL;
    uint32_t code = bdm_text(path, path_len, &name);
    if (code != 0) return code;
    /* O_NONBLOCK: the open of a pipe would wait for a writer. */
    int file;
    do file = open(name, O_RDONLY | O_CLOEXEC | O_NOCTTY | O_NONBLOCK);
    while (file < 0 && errno == EINTR);
    if (file < 0) code = (uint32_t)errno;
    free(name);
    if (code != 0) return code;
    struct stat about;
    if (fstat(file, &about) != 0) code = (uint32_t)errno;
    else if (S_ISDIR(about.st_mode)) code = EISDIR;
    else if (!S_ISREG(about.st_mode)) code = EINVAL;
    bdm_digest *d = code == 0 ? malloc(sizeof(*d)) : NULL;
    if (d == NULL) {
        close(file);
        return code == 0 ? ENOMEM : code;
    }
    posix_fadvise(file, 0, 0, POSIX_FADV_SEQUENTIAL);
    d->file = file;
    d->hash = EVP_MD_CTX_new();
    if (d->hash == NULL || EVP_DigestInit_ex(d->hash, EVP_sha256(), NULL) != 1) {
        bdm_linux_system_digest_close((uint64_t)(uintptr_t)d);
        return ENOMEM;
    }
    *out = (uint64_t)(uintptr_t)d;
    return 0;
}

/* Hashes the next block. `got` is 0 at the end of the file. */
uint32_t bdm_linux_system_digest_step(uint64_t digest, uint64_t *got) {
    bdm_digest *d = bdm_digest_of(digest);
    *got = 0;
    ssize_t bytes;
    do bytes = read(d->file, d->block, BDM_BLOCK);
    while (bytes < 0 && errno == EINTR);
    if (bytes < 0) return (uint32_t)errno;
    *got = (uint64_t)bytes;
    return bytes == 0 || EVP_DigestUpdate(d->hash, d->block, (size_t)bytes) == 1 ? 0 : EIO;
}

uint32_t bdm_linux_system_digest_finish(uint64_t digest, uint8_t *out, size_t len) {
    if (len != (size_t)EVP_MD_get_size(EVP_sha256())) return EINVAL;
    return EVP_DigestFinal_ex(bdm_digest_of(digest)->hash, out, NULL) == 1 ? 0 : EIO;
}

/* AES-128-CBC in place. `used` is the length without the PKCS#7 padding. Answers 0 or an error number. */
uint32_t bdm_linux_system_decrypt(const uint8_t *key, size_t key_len, const uint8_t *iv, size_t iv_len, uint8_t *data,
                                  size_t len, uint64_t *used) {
    *used = 0;
    if (key_len != BDM_AES_BLOCK || iv_len != BDM_AES_BLOCK || len == 0 || len % BDM_AES_BLOCK != 0) return EINVAL;
    EVP_CIPHER_CTX *context = EVP_CIPHER_CTX_new();
    if (context == NULL) return ENOMEM;
    /* Without the padding of libcrypto, whose output would lag one block behind and overlap the input. */
    int good = EVP_DecryptInit_ex(context, EVP_aes_128_cbc(), NULL, key, iv) == 1 &&
               EVP_CIPHER_CTX_set_padding(context, 0) == 1;
    for (size_t at = 0; good && at < len;) {
        int part = len - at > BDM_CIPHER_PART ? (int)BDM_CIPHER_PART : (int)(len - at);
        int got = 0;
        good = EVP_DecryptUpdate(context, data + at, &got, data + at, part) == 1 && got == part;
        at += (size_t)part;
    }
    EVP_CIPHER_CTX_free(context);
    if (!good) return EIO;
    size_t padding = data[len - 1];
    if (padding == 0 || padding > BDM_AES_BLOCK) return EBADMSG;
    for (size_t i = len - padding; i < len; i++) {
        if (data[i] != padding) return EBADMSG;
    }
    *used = len - padding;
    return 0;
}

/* An empty value takes an old attribute away. */
static uint32_t bdm_attribute(const char *path, const char *name, const uint8_t *value, size_t len) {
    if (len > 0) return setxattr(path, name, value, len, 0) == 0 ? 0 : (uint32_t)errno;
    return removexattr(path, name) == 0 || errno == ENODATA ? 0 : (uint32_t)errno;
}

/* The names of freedesktop.org, which the browsers write too. */
uint32_t bdm_linux_system_mark(const uint8_t *path, size_t path_len, const uint8_t *url, size_t url_len,
                               const uint8_t *referrer, size_t referrer_len) {
    char *name = NULL;
    uint32_t code = bdm_text(path, path_len, &name);
    if (code != 0) return code;
    code = bdm_attribute(name, "user.xdg.origin.url", url, url_len);
    if (code == 0) code = bdm_attribute(name, "user.xdg.referrer.url", referrer, referrer_len);
    free(name);
    return code;
}

/* Writes to the terminal, pipe or file that the program was started with. */
uint32_t bdm_linux_system_say(const uint8_t *text, size_t len) {
    size_t done = 0;
    while (done < len) {
        ssize_t got = write(STDOUT_FILENO, text + done, len - done);
        if (got < 0 && errno == EINTR) continue;
        if (got <= 0) return 0;
        done += (size_t)got;
    }
    return 1;
}

/* For tests: reads one attribute of a file. */
uint32_t bdm_linux_system_test_attribute(const uint8_t *path, size_t path_len, const uint8_t *name, size_t name_len,
                                         uint8_t *out, size_t len, uint64_t *used) {
    *used = 0;
    char *file = NULL;
    char *key = NULL;
    uint32_t code = bdm_text(path, path_len, &file);
    if (code == 0) code = bdm_text(name, name_len, &key);
    if (code == 0) {
        ssize_t got = getxattr(file, key, out, len);
        if (got < 0) code = (uint32_t)errno;
        else *used = (uint64_t)got;
    }
    free(file);
    free(key);
    return code;
}
