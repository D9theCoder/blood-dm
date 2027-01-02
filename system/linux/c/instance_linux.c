#define _GNU_SOURCE
#include <fcntl.h>
#include <poll.h>
#include <stdio.h>
#include <sys/eventfd.h>
#include <sys/file.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>

#include "text_linux.h"

#define BDM_MAX_MESSAGE 32768u
#define BDM_MAX_WAITING 64u
#define BDM_FORWARD_MS 2000
/* Shorter than BDM_FORWARD_MS, so that one silent client does not make the next one fail. */
#define BDM_CLIENT_MS 1000
#define BDM_RETRY_MS 20

typedef struct {
    uint8_t *text;
    uint32_t len;
} bdm_message;

typedef struct {
    pthread_mutex_t lock;
    char *lock_name; /* NULL without a folder for it */
    struct sockaddr_un address;
    int claimed;
    int held;   /* the file with the lock, which Linux gives back when the process ends in any way */
    int socket; /* -1 without a server */
    int stop;   /* eventfd */
    pthread_t thread;
    bdm_message waiting[BDM_MAX_WAITING];
    uint32_t first;
    uint32_t count;
} bdm_instance;

static bdm_instance *bdm_instance_of(uint64_t instance) { return (bdm_instance *)(uintptr_t)instance; }

/* Whether only this user can change what is in the folder. */
static int bdm_is_ours(const char *folder, int follow) {
    struct stat about;
    int ok = follow ? stat(folder, &about) == 0 : lstat(folder, &about) == 0;
    return ok && S_ISDIR(about.st_mode) && about.st_uid == geteuid() && (about.st_mode & (S_IWGRP | S_IWOTH)) == 0;
}

/* The folder for sockets of this user. Without the one of the login a private folder in /tmp has to do.
   `spare` is what the names in it need. */
static int bdm_runtime(char *folder, size_t room, size_t spare) {
    const char *usual = getenv("XDG_RUNTIME_DIR");
    if (usual != NULL && usual[0] == '/' && strlen(usual) + spare < room && bdm_is_ours(usual, 1)) {
        strcpy(folder, usual);
        return 1;
    }
    int len = snprintf(folder, room, "/tmp/blood-dm-%u", (unsigned)geteuid());
    if (len < 0 || (size_t)len + spare >= room) return 0;
    /* Somebody else can have made it first, and then it does not count. */
    return (mkdir(folder, 0700) == 0 || errno == EEXIST) && bdm_is_ours(folder, 0);
}

static int bdm_left(int64_t deadline) {
    int64_t left = deadline - bdm_now_ms();
    return left <= 0 ? 0 : (int)left;
}

/* Waits until `fd` is ready. `stop` may be -1. */
static int bdm_ready(int fd, short what, int stop, int ms) {
    struct pollfd fds[2] = {{fd, what, 0}, {stop, POLLIN, 0}};
    int got;
    do got = poll(fds, 2, ms);
    while (got < 0 && errno == EINTR);
    return got > 0 && fds[1].revents == 0;
}

/* Moves exactly `len` bytes: into `into`, or out of `from` when `into` is NULL. */
static int bdm_transfer(int fd, int stop, int64_t deadline, void *into, const void *from, size_t len) {
    size_t done = 0;
    while (done < len) {
        ssize_t got = into != NULL ? recv(fd, (uint8_t *)into + done, len - done, 0)
                                   : send(fd, (const uint8_t *)from + done, len - done, MSG_NOSIGNAL);
        if (got > 0) {
            done += (size_t)got;
        } else if (got == 0) {
            return 0;
        } else if (errno == EAGAIN) {
            if (!bdm_ready(fd, into != NULL ? POLLIN : POLLOUT, stop, bdm_left(deadline))) return 0;
        } else if (errno != EINTR) {
            return 0;
        }
    }
    return 1;
}

/* Whether the process at the other end runs as this user. */
static int bdm_same_user(int fd) {
    struct ucred who;
    socklen_t size = sizeof(who);
    return getsockopt(fd, SOL_SOCKET, SO_PEERCRED, &who, &size) == 0 && who.uid == geteuid();
}

/* Takes ownership of `text` when it answers 1. */
static uint8_t bdm_put(bdm_instance *s, uint8_t *text, uint32_t len) {
    pthread_mutex_lock(&s->lock);
    uint8_t taken = s->count < BDM_MAX_WAITING;
    if (taken) {
        bdm_message *slot = &s->waiting[(s->first + s->count) % BDM_MAX_WAITING];
        slot->text = text;
        slot->len = len;
        s->count++;
    }
    pthread_mutex_unlock(&s->lock);
    return taken;
}

/* One client: a 4-byte length, the text, then one byte back that is 1 when the message was taken. */
static void bdm_serve_client(bdm_instance *s, int client) {
    int64_t deadline = bdm_now_ms() + BDM_CLIENT_MS;
    uint32_t len = 0;
    if (!bdm_same_user(client) || !bdm_transfer(client, s->stop, deadline, &len, NULL, sizeof(len)) ||
        len > BDM_MAX_MESSAGE) {
        return;
    }
    uint8_t *text = malloc(len == 0 ? 1 : len);
    if (text == NULL) return;
    if (!bdm_transfer(client, s->stop, deadline, text, NULL, len) || !bdm_is_utf8(text, len)) {
        free(text);
        return;
    }
    uint8_t answer = bdm_put(s, text, len);
    if (!answer) free(text);
    bdm_transfer(client, s->stop, deadline, NULL, &answer, 1);
}

static void *bdm_serve(void *context) {
    bdm_instance *s = context;
    while (!bdm_ready(s->stop, POLLIN, -1, 0)) {
        if (!bdm_ready(s->socket, POLLIN, s->stop, -1)) continue;
        int client = accept4(s->socket, NULL, NULL, SOCK_CLOEXEC | SOCK_NONBLOCK);
        if (client >= 0) {
            bdm_serve_client(s, client);
            close(client);
        } else {
            /* Out of descriptors, for example. */
            bdm_ready(s->stop, POLLIN, -1, BDM_RETRY_MS);
        }
    }
    return NULL;
}

/* Returns 0 only when memory or descriptors ran out. `name` is the base of the file names. */
uint64_t bdm_linux_system_open(const uint8_t *name, size_t len) {
    char *base = NULL;
    if (bdm_text(name, len, &base) != 0) return 0;
    bdm_instance *s = calloc(1, sizeof(*s));
    if (s != NULL) {
        pthread_mutex_init(&s->lock, NULL);
        s->held = -1;
        s->socket = -1;
        s->address.sun_family = AF_UNIX;
        s->stop = eventfd(0, EFD_CLOEXEC | EFD_NONBLOCK);
        char folder[sizeof(s->address.sun_path)];
        const size_t spare = len + sizeof("/.lock");
        if (bdm_runtime(folder, sizeof(folder), spare)) {
            snprintf(s->address.sun_path, sizeof(s->address.sun_path), "%s/%s.sock", folder, base);
            if (asprintf(&s->lock_name, "%s/%s.lock", folder, base) < 0) s->lock_name = NULL;
        }
        if (s->stop < 0) {
            free(s->lock_name);
            free(s);
            s = NULL;
        }
    }
    free(base);
    return (uint64_t)(uintptr_t)s;
}

/* The caller holds the lock. Without a socket this process still counts as the first one. */
static void bdm_listen(bdm_instance *s) {
    s->socket = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
    if (s->socket < 0) return;
    /* We have the lock, so a socket that is there belongs to a program that crashed. */
    unlink(s->address.sun_path);
    int bound = 0;
    if (fchmod(s->socket, 0600) != 0 ||
        (bound = (bind(s->socket, (const struct sockaddr *)&s->address, sizeof(s->address)) == 0), !bound) ||
        chmod(s->address.sun_path, 0600) != 0 || listen(s->socket, SOMAXCONN) != 0 ||
        bdm_thread(&s->thread, bdm_serve, s) != 0) {
        if (bound) unlink(s->address.sun_path);
        bdm_shut(&s->socket);
    }
}

uint32_t bdm_linux_system_claim(uint64_t instance) {
    bdm_instance *s = bdm_instance_of(instance);
    /* Better two windows than an app that does not start. */
    if (s == NULL) return 1;
    pthread_mutex_lock(&s->lock);
    if (!s->claimed) {
        int file = -1;
        if (s->lock_name != NULL) {
            do file = open(s->lock_name, O_RDWR | O_CREAT | O_CLOEXEC | O_NOFOLLOW, 0600);
            while (file < 0 && errno == EINTR);
        }
        if (file >= 0 && flock(file, LOCK_EX | LOCK_NB) != 0 && errno == EWOULDBLOCK) {
            close(file);
        } else {
            s->held = file;
            s->claimed = 1;
            if (file >= 0) bdm_listen(s);
        }
    }
    uint32_t claimed = s->claimed != 0;
    pthread_mutex_unlock(&s->lock);
    return claimed;
}

static int bdm_connect(const struct sockaddr_un *address, int64_t deadline) {
    for (;;) {
        int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
        if (fd < 0) return -1;
        if (connect(fd, (const struct sockaddr *)address, sizeof(*address)) == 0) return fd;
        int code = errno;
        close(fd);
        /* A first process that has just started has the lock a moment before it has the socket. */
        if (code != ENOENT && code != ECONNREFUSED && code != EAGAIN && code != EINTR) return -1;
        if (bdm_left(deadline) == 0) return -1;
        poll(NULL, 0, BDM_RETRY_MS);
    }
}

uint32_t bdm_linux_system_forward(uint64_t instance, const uint8_t *text, size_t len) {
    bdm_instance *s = bdm_instance_of(instance);
    if (s == NULL || s->lock_name == NULL || len > BDM_MAX_MESSAGE) return 0;
    int64_t deadline = bdm_now_ms() + BDM_FORWARD_MS;
    int fd = bdm_connect(&s->address, deadline);
    if (fd < 0) return 0;
    uint8_t answer = 0;
    uint32_t size = (uint32_t)len;
    if (!bdm_same_user(fd) || !bdm_transfer(fd, -1, deadline, NULL, &size, sizeof(size)) ||
        !bdm_transfer(fd, -1, deadline, NULL, text, size) || !bdm_transfer(fd, -1, deadline, &answer, NULL, 1)) {
        answer = 0;
    }
    close(fd);
    return answer == 1;
}

/* Copies the oldest message and answers 1, or answers 0 when none waits. */
uint32_t bdm_linux_system_take(uint64_t instance, uint8_t *out, size_t len, uint64_t *used) {
    *used = 0;
    bdm_instance *s = bdm_instance_of(instance);
    if (s == NULL || len < BDM_MAX_MESSAGE) return 0;
    pthread_mutex_lock(&s->lock);
    bdm_message message = {0};
    uint32_t any = s->count > 0;
    if (any) {
        message = s->waiting[s->first];
        s->first = (s->first + 1) % BDM_MAX_WAITING;
        s->count--;
    }
    pthread_mutex_unlock(&s->lock);
    if (any) memcpy(out, message.text, message.len);
    *used = message.len;
    free(message.text);
    return any;
}

void bdm_linux_system_close(uint64_t instance) {
    bdm_instance *s = bdm_instance_of(instance);
    if (s == NULL) return;
    uint64_t one = 1;
    ssize_t told = write(s->stop, &one, sizeof(one));
    (void)told;
    if (s->socket >= 0) {
        pthread_join(s->thread, NULL);
        /* Before the lock goes: a new first process makes its own socket as soon as it has the lock. */
        unlink(s->address.sun_path);
        bdm_shut(&s->socket);
    }
    /* The file stays. Without it two processes could each lock a file of their own. */
    bdm_shut(&s->held);
    bdm_shut(&s->stop);
    for (uint32_t i = 0; i < s->count; i++) free(s->waiting[(s->first + i) % BDM_MAX_WAITING].text);
    pthread_mutex_destroy(&s->lock);
    free(s->lock_name);
    free(s);
}
