#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <stdlib.h>
#include <string.h>

#include "bdm_dns.h"

#define MAX_ADDRESSES 16
#define KEEP_MS 60000
#define MAX_HOST 1024
#define MAX_ENTRIES 256
#define MAX_THREADS 16

typedef struct entry {
    struct entry *next;
    int started;
    int done;
    ULONGLONG done_at;
    size_t text_len;
    char text[MAX_ADDRESSES * (INET6_ADDRSTRLEN + 1)];
    size_t host_len;
    uint8_t host[MAX_HOST];
} entry;

/* The owner holds one reference and every worker callback holds one. */
typedef struct {
    volatile LONG refs;
    volatile LONG closed;
    SRWLOCK lock;
    int threads;
    entry *first;
} context;

static volatile LONG alive;

static context *from_handle(uint64_t handle) { return (context *)(uintptr_t)handle; }

static void unref(context *ctx) {
    if (InterlockedDecrement(&ctx->refs) != 0) return;
    while (ctx->first) {
        entry *e = ctx->first;
        ctx->first = e->next;
        free(e);
    }
    free(ctx);
    WSACleanup();
    InterlockedDecrement(&alive);
}

/* Needs the lock. */
static entry *find(context *ctx, const uint8_t *host, size_t len) {
    for (entry *e = ctx->first; e; e = e->next) {
        if (e->host_len == len && _memicmp(e->host, host, len) == 0) return e;
    }
    return NULL;
}

static int expired(const entry *e) { return e->done && GetTickCount64() - e->done_at >= KEEP_MS; }

static size_t resolve(const entry *e, char *text, size_t cap) {
    wchar_t host[MAX_HOST + 1];
    int wide = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)e->host, (int)e->host_len, host, MAX_HOST);
    if (wide <= 0) return 0;
    host[wide] = 0;

    ADDRINFOW hints = {0};
    hints.ai_family = AF_UNSPEC;
    hints.ai_socktype = SOCK_STREAM;
    hints.ai_flags = AI_ADDRCONFIG;
    ADDRINFOW *list = NULL;
    if (GetAddrInfoW(host, NULL, &hints, &list) != 0) return 0;

    char seen[MAX_ADDRESSES][INET6_ADDRSTRLEN];
    size_t count = 0;
    size_t used = 0;
    for (ADDRINFOW *at = list; at && count < MAX_ADDRESSES; at = at->ai_next) {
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
    FreeAddrInfoW(list);
    return used;
}

/* The oldest name without a worker. Needs the lock. */
static entry *next_waiting(context *ctx) {
    entry *found = NULL;
    for (entry *e = ctx->first; e; e = e->next) {
        if (!e->started) found = e;
    }
    return found;
}

static void CALLBACK run(PTP_CALLBACK_INSTANCE instance, PVOID arg) {
    context *ctx = arg;
    /* A lookup can block for seconds, so the pool may start more threads. */
    CallbackMayRunLong(instance);
    AcquireSRWLockExclusive(&ctx->lock);
    for (;;) {
        entry *e = ctx->closed ? NULL : next_waiting(ctx);
        if (!e) break;
        e->started = 1;
        ReleaseSRWLockExclusive(&ctx->lock);
        char text[sizeof(e->text)];
        size_t len = resolve(e, text, sizeof(text));
        AcquireSRWLockExclusive(&ctx->lock);
        memcpy(e->text, text, len);
        e->text_len = len;
        e->done_at = GetTickCount64();
        e->done = 1;
    }
    ctx->threads--;
    ReleaseSRWLockExclusive(&ctx->lock);
    unref(ctx);
}

uint64_t bdm_dns_open(void) {
    WSADATA data;
    if (WSAStartup(MAKEWORD(2, 2), &data) != 0) return 0;
    context *ctx = calloc(1, sizeof(*ctx));
    if (!ctx) {
        WSACleanup();
        return 0;
    }
    ctx->refs = 1;
    InitializeSRWLock(&ctx->lock);
    InterlockedIncrement(&alive);
    return (uint64_t)(uintptr_t)ctx;
}

void bdm_dns_close(uint64_t handle) {
    context *ctx = from_handle(handle);
    if (!ctx) return;
    InterlockedExchange(&ctx->closed, 1);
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

/* Needs the lock. Returns 0 when no worker will take the new entry. */
static int submit(context *ctx) {
    if (ctx->threads >= MAX_THREADS) return 1;
    InterlockedIncrement(&ctx->refs);
    if (TrySubmitThreadpoolCallback(run, ctx, NULL)) {
        ctx->threads++;
        return 1;
    }
    InterlockedDecrement(&ctx->refs);
    return ctx->threads > 0;
}

void bdm_dns_lookup(uint64_t handle, const uint8_t *host, size_t host_len) {
    context *ctx = from_handle(handle);
    if (!ctx || host_len > MAX_HOST) return;
    AcquireSRWLockExclusive(&ctx->lock);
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
            e->done_at = GetTickCount64();
            e->done = 1;
        }
    }
    ReleaseSRWLockExclusive(&ctx->lock);
}

int64_t bdm_dns_get(uint64_t handle, const uint8_t *host, size_t host_len, uint8_t *text, size_t text_cap) {
    context *ctx = from_handle(handle);
    /* These never get an entry, so a caller must not wait for them. */
    if (!ctx || host_len > MAX_HOST) return 0;
    int64_t len = -1;
    AcquireSRWLockShared(&ctx->lock);
    entry *e = find(ctx, host, host_len);
    if (e && e->done && !expired(e)) {
        len = e->text_len <= text_cap ? (int64_t)e->text_len : 0;
        if (len) memcpy(text, e->text, (size_t)len);
    }
    ReleaseSRWLockShared(&ctx->lock);
    return len;
}

uint32_t bdm_dns_alive(void) { return (uint32_t)InterlockedCompareExchange(&alive, 0, 0); }
