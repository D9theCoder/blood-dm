#define _GNU_SOURCE
#include <arpa/inet.h>
#include <locale.h>
#include <netdb.h>
#include <pthread.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/socket.h>
#include <time.h>

#include "bdm_dns.h"

#define MAX_ADDRESSES 16
#define KEEP_MS 60000
#define MAX_HOST 1024
#define MAX_ENTRIES 256
/* A lookup can block for seconds. The others wait for a thread. */
#define MAX_THREADS 16

typedef struct entry {
    struct entry *next;
    int started;
    int done;
    uint64_t done_at;
    size_t text_len;
    char text[MAX_ADDRESSES * (INET6_ADDRSTRLEN + 1)];
    size_t host_len;
    uint8_t host[MAX_HOST];
} entry;

/* The owner holds one reference and every thread holds one. */
typedef struct {
    atomic_int refs;
    pthread_mutex_t lock;
    /* These need the lock. */
    int closed;
    int threads;
    entry *first;
} context;

static atomic_uint alive;
static pthread_once_t utf8_once = PTHREAD_ONCE_INIT;
static locale_t utf8;

static void make_utf8(void) { utf8 = newlocale(LC_CTYPE_MASK, "C.UTF-8", (locale_t)0); }

static context *from_handle(uint64_t handle) { return (context *)(uintptr_t)handle; }

/* Counts the time that the computer sleeps too: it may wake up in another network. */
static uint64_t now_ms(void) {
    struct timespec now;
    clock_gettime(CLOCK_BOOTTIME, &now);
    return (uint64_t)now.tv_sec * 1000 + (uint64_t)now.tv_nsec / 1000000;
}

static void unref(context *ctx) {
    if (atomic_fetch_sub(&ctx->refs, 1) != 1) return;
    while (ctx->first) {
        entry *e = ctx->first;
        ctx->first = e->next;
        free(e);
    }
    pthread_mutex_destroy(&ctx->lock);
    free(ctx);
    atomic_fetch_sub(&alive, 1);
}

/* Needs the lock. */
static entry *find(context *ctx, const uint8_t *host, size_t len) {
    for (entry *e = ctx->first; e; e = e->next) {
        if (e->host_len == len && strncasecmp((const char *)e->host, (const char *)host, len) == 0) return e;
    }
    return NULL;
}

static int expired(const entry *e) { return e->done && now_ms() - e->done_at >= KEEP_MS; }

static size_t resolve(const entry *e, char *text, size_t cap) {
    char host[MAX_HOST + 1];
    memcpy(host, e->host, e->host_len);
    host[e->host_len] = 0;

    struct addrinfo hints = {0};
    hints.ai_family = AF_UNSPEC;
    hints.ai_socktype = SOCK_STREAM;
    hints.ai_flags = AI_ADDRCONFIG | AI_IDN;
    struct addrinfo *list = NULL;
    if (getaddrinfo(host, NULL, &hints, &list) != 0) return 0;

    char seen[MAX_ADDRESSES][INET6_ADDRSTRLEN];
    size_t count = 0;
    size_t used = 0;
    for (struct addrinfo *at = list; at && count < MAX_ADDRESSES; at = at->ai_next) {
        const void *raw;
        if (at->ai_family == AF_INET) raw = &((struct sockaddr_in *)at->ai_addr)->sin_addr;
        else if (at->ai_family == AF_INET6) raw = &((struct sockaddr_in6 *)at->ai_addr)->sin6_addr;
        else continue;
        if (!inet_ntop(at->ai_family, raw, seen[count], INET6_ADDRSTRLEN)) continue;
        size_t same = 0;
        while (same < count && strcmp(seen[same], seen[count]) != 0) same++;
        size_t len = strlen(seen[count]);
        if (same < count || used + len + 1 > cap) continue;
        memcpy(text + used, seen[count], len);
        text[used + len] = '\n';
        used += len + 1;
        count++;
    }
    freeaddrinfo(list);
    return used;
}

/* The oldest name without a thread. Needs the lock. */
static entry *next_waiting(context *ctx) {
    entry *found = NULL;
    for (entry *e = ctx->first; e; e = e->next) {
        if (!e->started) found = e;
    }
    return found;
}

/* One thread looks names up until none waits. Lookups that still wait end here after a close. */
static void *run(void *arg) {
    context *ctx = arg;
    /* getaddrinfo reads a name in the character set of the thread. */
    pthread_once(&utf8_once, make_utf8);
    if (utf8) uselocale(utf8);
    pthread_mutex_lock(&ctx->lock);
    for (;;) {
        /* The entry stays valid: one is only removed when it is done, or with the last reference. */
        entry *e = ctx->closed ? NULL : next_waiting(ctx);
        if (!e) break;
        e->started = 1;
        pthread_mutex_unlock(&ctx->lock);
        char text[sizeof(e->text)];
        size_t len = resolve(e, text, sizeof(text));
        pthread_mutex_lock(&ctx->lock);
        memcpy(e->text, text, len);
        e->text_len = len;
        e->done_at = now_ms();
        e->done = 1;
    }
    ctx->threads--;
    pthread_mutex_unlock(&ctx->lock);
    unref(ctx);
    return NULL;
}

uint64_t bdm_dns_open(void) {
    context *ctx = calloc(1, sizeof(*ctx));
    if (!ctx) return 0;
    if (pthread_mutex_init(&ctx->lock, NULL) != 0) {
        free(ctx);
        return 0;
    }
    atomic_store(&ctx->refs, 1);
    atomic_fetch_add(&alive, 1);
    return (uint64_t)(uintptr_t)ctx;
}

void bdm_dns_close(uint64_t handle) {
    context *ctx = from_handle(handle);
    if (!ctx) return;
    pthread_mutex_lock(&ctx->lock);
    ctx->closed = 1;
    pthread_mutex_unlock(&ctx->lock);
    unref(ctx);
}

/* Needs the lock. Drops expired entries and caps total entries by evicting oldest completed entries. */
static size_t trim_entries(context *ctx) {
    size_t count = 0;
    entry **at = &ctx->first;
    while (*at) {
        entry *e = *at;
        if (expired(e)) {
            *at = e->next;
            free(e);
        } else {
            count++;
            at = &e->next;
        }
    }
    while (count >= MAX_ENTRIES) {
        entry **victim = NULL;
        for (entry **p = &ctx->first; *p; p = &(*p)->next) {
            if ((*p)->done) victim = p;
        }
        if (!victim) break;
        entry *old = *victim;
        *victim = old->next;
        free(old);
        count--;
    }
    return count;
}

/* Needs the lock. Returns 0 when no thread will take the new entry. */
static int submit(context *ctx) {
    if (ctx->threads == MAX_THREADS) return 1;
    pthread_attr_t detached;
    if (pthread_attr_init(&detached) != 0) return ctx->threads > 0;
    pthread_attr_setdetachstate(&detached, PTHREAD_CREATE_DETACHED);
    /* A signal such as Ctrl+C belongs to the threads of the program. */
    sigset_t all, old;
    sigfillset(&all);
    pthread_sigmask(SIG_BLOCK, &all, &old);
    pthread_t thread;
    atomic_fetch_add(&ctx->refs, 1);
    int started = pthread_create(&thread, &detached, run, ctx) == 0;
    pthread_sigmask(SIG_SETMASK, &old, NULL);
    pthread_attr_destroy(&detached);
    if (started) ctx->threads++;
    else atomic_fetch_sub(&ctx->refs, 1);
    return ctx->threads > 0;
}

void bdm_dns_lookup(uint64_t handle, const uint8_t *host, size_t host_len) {
    context *ctx = from_handle(handle);
    if (!ctx || host_len > MAX_HOST) return;
    pthread_mutex_lock(&ctx->lock);
    size_t count = trim_entries(ctx);
    entry *e = (find(ctx, host, host_len) || count >= MAX_ENTRIES) ? NULL : calloc(1, sizeof(*e));
    if (e) {
        if (host_len) memcpy(e->host, host, host_len);
        e->host_len = host_len;
        e->next = ctx->first;
        ctx->first = e;
        /* An empty name would give the addresses of this PC, and a NUL would cut the name short. */
        int valid = host_len > 0 && memchr(host, 0, host_len) == NULL;
        if (!valid || !submit(ctx)) {
            e->started = 1;
            e->done_at = now_ms();
            e->done = 1;
        }
    }
    pthread_mutex_unlock(&ctx->lock);
}

int64_t bdm_dns_get(uint64_t handle, const uint8_t *host, size_t host_len, uint8_t *text, size_t text_cap) {
    context *ctx = from_handle(handle);
    /* These never get an entry, so a caller must not wait for them. */
    if (!ctx || host_len > MAX_HOST) return 0;
    int64_t len = -1;
    pthread_mutex_lock(&ctx->lock);
    entry *e = find(ctx, host, host_len);
    if (e && e->done && !expired(e)) {
        len = e->text_len <= text_cap ? (int64_t)e->text_len : 0;
        if (len) memcpy(text, e->text, (size_t)len);
    }
    pthread_mutex_unlock(&ctx->lock);
    return len;
}

uint32_t bdm_dns_alive(void) { return atomic_load(&alive); }
