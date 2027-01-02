#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <windows.h>
#else
#define _GNU_SOURCE
#include <sys/select.h>
#endif
#include <curl/curl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "bdm_curl.h"
#include "bdm_os.h"

/* CURLOPT_PROTOCOLS_STR is the newest part that has no other way. */
#if !CURL_AT_LEAST_VERSION(7, 85, 0)
#error "transport.curl needs libcurl 7.85.0 or newer"
#endif

#define RING_BYTES ((size_t)1024 * 1024)
/* Also the most that a paused transfer keeps outside its ring. */
#define RECEIVE_BYTES (256L * 1024L)
#define HELD_BYTES ((size_t)256 * 1024)
#define TOTAL_BYTES ((uint64_t)64 * 1024 * 1024)
#define MAX_HEAD ((size_t)64 * 1024)
#define MAX_PEER 64
#define MAX_WAITFDS 256
#define SECOND_POOL_WAIT_MS 10
#define H3_HOSTS 16
#define H1_HOSTS 16
#define MAX_HOST 256
#define MAX_PLACE (MAX_HOST + 8)
/* A QUIC transfer that is given up after this long without a byte counts as a failure of QUIC. */
#define H3_SILENCE_MS 3000
/* A round costs about the same for one packet as for many. When several transfers bring only a few
 * packets in a round, the sockets may fill for NAP_MS before the next one. A single transfer never
 * waits: on a fast line its socket buffer would be full long before. */
#define TRICKLE_BYTES ((uint64_t)16 * 1024)
#define NAP_MS 2

typedef struct context context;

/* What one poll hands out. */
typedef struct {
    bdm_curl_event *events;
    size_t cap;
    size_t count;
    /* Transfers with a run, each of which needs one more event. */
    size_t runs;
    uint8_t *text;
    size_t text_cap;
    size_t text_len;
    uint8_t *data;
    size_t data_cap;
    size_t data_len;
} output;

typedef struct transfer {
    struct transfer *next;
    context *owner;
    CURL *easy;
    struct curl_slist *headers;
    struct curl_slist *connect_to;
    uint64_t id;
    uint32_t pool;

    uint8_t *ring;
    size_t ring_at;
    size_t ring_len;
    /* Bytes of this poll that went straight into its data buffer. */
    size_t run_from;
    size_t run_len;
    int paused;
    int held;

    char *head;
    size_t head_len;
    size_t head_cap;
    int head_ready;
    int head_sent;
    int head_too_large;
    long status;
    uint32_t http_version;

    /* The host of an https URL on port 443, else empty. */
    char host[MAX_HOST];
    int asked_h3;
    /* host:port, or empty for a URL that curl refuses anyway. */
    char place[MAX_PLACE];
    /* The server can choose HTTP/2. */
    int can_h2;
    int downgraded;
    uint64_t heard_at;

    int finished;
    /* Its last event is out. */
    int reported;
    uint32_t error;
    char peer[MAX_PEER];
    char detail[CURL_ERROR_SIZE];
} transfer;

struct context {
    /* NULL: no proxy of our own. */
    char *proxy;
    CURLM *multi[2];
    CURLSH *share;
    uint32_t running[2];
    transfer *first;
    uint64_t buffered;
    /* Set only while a poll runs. */
    output *out;
    os_timer timer;
    int trickle;
    /* Hosts that offered HTTP/3. To try it anywhere else delays each new connection, because curl
     * gives QUIC a head start over TCP. */
    char h3_hosts[H3_HOSTS][MAX_HOST];
    size_t h3_next;
    /* Places whose HTTP/2 or HTTP/3 broke. They get HTTP/1.1 from then on. */
    char h1_places[H1_HOSTS][MAX_PLACE];
    size_t h1_next;
    int test_http2;
    /* What this build of libcurl speaks. */
    int has_h2;
    int has_h3;
    struct curl_waitfd fds[MAX_WAITFDS];
};

static context *from_handle(uint64_t handle) { return (context *)(uintptr_t)handle; }

static uint32_t error_kind(CURLcode code) {
    switch (code) {
    case CURLE_OK:
        return BDM_CURL_OK;
    case CURLE_URL_MALFORMAT:
    case CURLE_UNSUPPORTED_PROTOCOL:
        return BDM_CURL_BAD_URL;
    case CURLE_COULDNT_RESOLVE_HOST:
        return BDM_CURL_RESOLVE;
    case CURLE_COULDNT_RESOLVE_PROXY:
    case CURLE_COULDNT_CONNECT:
        return BDM_CURL_CONNECT;
    case CURLE_SSL_CONNECT_ERROR:
    case CURLE_PEER_FAILED_VERIFICATION:
    case CURLE_SSL_ENGINE_NOTFOUND:
    case CURLE_SSL_ENGINE_SETFAILED:
    case CURLE_SSL_ENGINE_INITFAILED:
    case CURLE_SSL_CERTPROBLEM:
    case CURLE_SSL_CIPHER:
    case CURLE_SSL_CACERT_BADFILE:
    case CURLE_SSL_SHUTDOWN_FAILED:
    case CURLE_SSL_CRL_BADFILE:
    case CURLE_SSL_ISSUER_ERROR:
    case CURLE_SSL_PINNEDPUBKEYNOTMATCH:
    case CURLE_SSL_INVALIDCERTSTATUS:
    case CURLE_SSL_CLIENTCERT:
    case CURLE_USE_SSL_FAILED:
        return BDM_CURL_TLS;
    case CURLE_OPERATION_TIMEDOUT:
        return BDM_CURL_TIMEOUT;
    case CURLE_PARTIAL_FILE:
    case CURLE_RECV_ERROR:
    case CURLE_SEND_ERROR:
    case CURLE_GOT_NOTHING:
    case CURLE_HTTP2:
    case CURLE_HTTP2_STREAM:
    case CURLE_HTTP3:
    case CURLE_QUIC_CONNECT_ERROR:
        return BDM_CURL_RESET;
    default:
        return BDM_CURL_PROTOCOL;
    }
}

static char *find_h3(context *ctx, const char *host) {
    for (size_t i = 0; *host && i < H3_HOSTS; i++) {
        if (strcmp(ctx->h3_hosts[i], host) == 0) return ctx->h3_hosts[i];
    }
    return NULL;
}

/* Alt-Svc: h3=":443"; ma=86400. Another port or host would need an address of its own. */
static void note_offer(transfer *t, const char *line, size_t len) {
    static const char name[] = "alt-svc:";
    static const char offer[] = "h3=\":443\"";
    if (!t->owner->has_h3 || !*t->host || len < sizeof(name) - 1 || !os_same_text(line, name, sizeof(name) - 1)) return;
    for (size_t i = sizeof(name) - 1; i + sizeof(offer) - 1 <= len; i++) {
        if (memcmp(line + i, offer, sizeof(offer) - 1) != 0) continue;
        if (!find_h3(t->owner, t->host)) {
            snprintf(t->owner->h3_hosts[t->owner->h3_next], MAX_HOST, "%s", t->host);
            t->owner->h3_next = (t->owner->h3_next + 1) % H3_HOSTS;
        }
        return;
    }
}

/* UDP may work badly on this network, so the next requests to the host use TCP. */
static void forget_h3(transfer *t) {
    char *known = t->asked_h3 ? find_h3(t->owner, t->host) : NULL;
    if (known) *known = 0;
}

static int is_h1(const context *ctx, const char *place) {
    for (size_t i = 0; *place && i < H1_HOSTS; i++) {
        if (strcmp(ctx->h1_places[i], place) == 0) return 1;
    }
    return 0;
}

static void remember_h1(const transfer *t) {
    context *ctx = t->owner;
    if (!*t->place || is_h1(ctx, t->place)) return;
    snprintf(ctx->h1_places[ctx->h1_next], MAX_PLACE, "%s", t->place);
    ctx->h1_next = (ctx->h1_next + 1) % H1_HOSTS;
}

static bdm_curl_event *emit(output *out, const transfer *t, uint32_t kind) {
    bdm_curl_event *ev = &out->events[out->count++];
    memset(ev, 0, sizeof(*ev));
    ev->id = t->id;
    ev->kind = kind;
    return ev;
}

static void put_text(output *out, const char *text, size_t len) {
    if (len) memcpy(out->text + out->text_len, text, len);
    out->text_len += len;
}

static void emit_body(output *out, const transfer *t, size_t from, size_t len) {
    bdm_curl_event *ev = emit(out, t, BDM_CURL_BODY);
    ev->from = from;
    ev->len = len;
}

/* 0: no room for it in this poll. */
static int emit_head(transfer *t, output *out) {
    size_t peer = strlen(t->peer);
    size_t need = peer + 1 + t->head_len;
    if (out->count + out->runs >= out->cap || out->text_cap - out->text_len < need) return 0;
    bdm_curl_event *ev = emit(out, t, BDM_CURL_HEAD);
    ev->code = (uint32_t)t->status;
    ev->http_version = t->http_version;
    ev->from = out->text_len;
    ev->len = need;
    put_text(out, t->peer, peer);
    put_text(out, "\n", 1);
    put_text(out, t->head, t->head_len);
    t->head_sent = 1;
    return 1;
}

/* The usual way of body bytes: one copy, and no memory of their own. Not for bytes that have to wait
 * for earlier ones in the ring or for a release. */
static int put_direct(transfer *t, const char *data, size_t len) {
    output *out = t->owner->out;
    if (!out || t->held || t->ring_len || out->data_cap - out->data_len < len) return 0;
    if (!t->head_sent && (!t->head_ready || !emit_head(t, out))) return 0;
    if (t->run_len && t->run_from + t->run_len != out->data_len) {
        if (out->count + out->runs >= out->cap) return 0;
        emit_body(out, t, t->run_from, t->run_len);
        t->run_len = 0;
        out->runs--;
    }
    if (!t->run_len) {
        if (out->count + out->runs >= out->cap) return 0;
        out->runs++;
        t->run_from = out->data_len;
    }
    memcpy(out->data + out->data_len, data, len);
    t->run_len += len;
    out->data_len += len;
    return 1;
}

static size_t on_body(char *data, size_t size, size_t count, void *user) {
    transfer *t = user;
    size_t len = size * count;
    if (len > RING_BYTES) return CURL_WRITEFUNC_ERROR;
    t->heard_at = os_now_ms();
    if (len == 0 || put_direct(t, data, len)) return len;
    size_t limit = t->held ? HELD_BYTES : RING_BYTES;
    if (t->ring_len + len > limit || t->owner->buffered + len > TOTAL_BYTES) {
        t->paused = 1;
        return CURL_WRITEFUNC_PAUSE;
    }
    if (!t->ring) {
        t->ring = malloc(RING_BYTES);
        if (!t->ring) return CURL_WRITEFUNC_ERROR;
    }
    size_t at = (t->ring_at + t->ring_len) % RING_BYTES;
    size_t part = RING_BYTES - at < len ? RING_BYTES - at : len;
    memcpy(t->ring + at, data, part);
    memcpy(t->ring, data + part, len - part);
    t->ring_len += len;
    t->owner->buffered += len;
    return len;
}

static uint32_t version_number(long version) {
    switch (version) {
    case CURL_HTTP_VERSION_1_0:
        return 10;
    case CURL_HTTP_VERSION_1_1:
        return 11;
    case CURL_HTTP_VERSION_2_0:
        return 20;
    case CURL_HTTP_VERSION_3:
        return 30;
    default:
        return 0;
    }
}

static size_t on_header(char *data, size_t size, size_t count, void *user) {
    transfer *t = user;
    size_t len = size * count;
    /* What follows the head is a trailer. */
    if (t->head_ready) return len;
    if (len >= 5 && memcmp(data, "HTTP/", 5) == 0) {
        t->head_len = 0;
        return len;
    }
    if (len == 0 || data[0] == '\r' || data[0] == '\n') {
        curl_easy_getinfo(t->easy, CURLINFO_RESPONSE_CODE, &t->status);
        if (t->status >= 200) {
            long version = 0;
            const char *peer = NULL;
            curl_easy_getinfo(t->easy, CURLINFO_HTTP_VERSION, &version);
            curl_easy_getinfo(t->easy, CURLINFO_PRIMARY_IP, &peer);
            t->http_version = version_number(version);
            if (peer) snprintf(t->peer, sizeof(t->peer), "%s", peer);
            t->head_ready = 1;
            /* Only an answer over HTTP/1.1 shows that the newer version was the reason. */
            if (t->downgraded) remember_h1(t);
        }
        return len;
    }
    note_offer(t, data, len);
    /* The peer address and its LF share the text buffer with the head. */
    if (t->head_len + len + MAX_PEER > MAX_HEAD) {
        t->head_too_large = 1;
        return CURL_WRITEFUNC_ERROR;
    }
    if (t->head_len + len > t->head_cap) {
        size_t cap = t->head_cap ? t->head_cap * 2 : 2048;
        while (cap < t->head_len + len) cap *= 2;
        char *grown = realloc(t->head, cap);
        if (!grown) return CURL_WRITEFUNC_ERROR;
        t->head = grown;
        t->head_cap = cap;
    }
    memcpy(t->head + t->head_len, data, len);
    t->head_len += len;
    return len;
}

static void detach(transfer *t) {
    if (!t->easy) return;
    curl_multi_remove_handle(t->owner->multi[t->pool], t->easy);
    curl_easy_cleanup(t->easy);
    t->easy = NULL;
    t->owner->running[t->pool]--;
}

static void release(transfer *t) {
    detach(t);
    t->owner->buffered -= t->ring_len;
    curl_slist_free_all(t->headers);
    curl_slist_free_all(t->connect_to);
    free(t->ring);
    free(t->head);
    free(t);
}

/* Some servers and middleboxes break HTTP/2 or HTTP/3 and serve HTTP/1.1 well. Returns 1 when the
 * request runs again. */
static int downgrade(transfer *t, CURLcode code) {
    context *ctx = t->owner;
    int broken = code == CURLE_HTTP2 || code == CURLE_HTTP2_STREAM || code == CURLE_HTTP3 || code == CURLE_QUIC_CONNECT_ERROR;
    int cut = 0;
    if (t->can_h2 && (code == CURLE_RECV_ERROR || code == CURLE_SEND_ERROR || code == CURLE_GOT_NOTHING)) {
        /* A server that does not know HTTP/2 can close at once, and then the reset comes before its answer. An old
         * connection can end at any time, so that says nothing. */
        long connects = 0;
        curl_easy_getinfo(t->easy, CURLINFO_NUM_CONNECTS, &connects);
        cut = connects > 0;
    }
    if (!broken && !cut) return 0;
    if (broken && t->head_ready) remember_h1(t);
    if (t->downgraded || t->head_ready || t->head_too_large) return 0;
    t->downgraded = 1;
    forget_h3(t);
    t->asked_h3 = 0;
    t->head_len = 0;
    t->detail[0] = 0;
    t->heard_at = os_now_ms();
    curl_multi_remove_handle(ctx->multi[t->pool], t->easy);
    return curl_easy_setopt(t->easy, CURLOPT_HTTP_VERSION, (long)CURL_HTTP_VERSION_1_1) == CURLE_OK &&
           curl_easy_setopt(t->easy, CURLOPT_FRESH_CONNECT, 1L) == CURLE_OK &&
           curl_multi_add_handle(ctx->multi[t->pool], t->easy) == CURLM_OK;
}

static void finish(transfer *t, CURLcode code) {
    if (t->finished || downgrade(t, code)) return;
    t->finished = 1;
    t->error = error_kind(code);
    if (t->head_too_large) {
        snprintf(t->detail, sizeof(t->detail), "response head too large");
    } else if (code != CURLE_OK && !t->detail[0]) {
        snprintf(t->detail, sizeof(t->detail), "%s", curl_easy_strerror(code));
    } else if (code == CURLE_OK && !t->head_ready) {
        t->error = BDM_CURL_PROTOCOL;
        snprintf(t->detail, sizeof(t->detail), "no response head");
    }
    if (code != CURLE_OK) forget_h3(t);
    detach(t);
}

static char *copy_text(const uint8_t *text, size_t len) {
    char *copy = malloc(len + 1);
    if (!copy) return NULL;
    if (len) memcpy(copy, text, len);
    copy[len] = 0;
    return copy;
}

static int append(struct curl_slist **list, const char *line) {
    struct curl_slist *grown = curl_slist_append(*list, line);
    if (!grown) return 0;
    *list = grown;
    return 1;
}

/* CURLOPT_CONNECT_TO and not CURLOPT_RESOLVE: only here does curl compare the address when it
 * looks for an idle connection. TLS still uses the host name of the URL. */
static int set_address(transfer *t, const char *url, const char *ip) {
    CURLU *parts = curl_url();
    char *host = NULL;
    char *port = NULL;
    int ok = parts != NULL;
    /* curl reports a bad URL itself when the request runs. */
    if (ok && curl_url_set(parts, CURLUPART_URL, url, 0) == CURLUE_OK &&
        curl_url_get(parts, CURLUPART_HOST, &host, 0) == CURLUE_OK &&
        curl_url_get(parts, CURLUPART_PORT, &port, CURLU_DEFAULT_PORT) == CURLUE_OK) {
        int v6 = strchr(ip, ':') != NULL;
        size_t cap = strlen(host) + strlen(ip) + 2 * strlen(port) + 8;
        char *line = malloc(cap);
        ok = line != NULL;
        if (ok) {
            /* Some versions of curl compare the ASCII form of a name such as `bücher.example`, and others do not. An
             * empty name means every host, and this request has only one. */
            const unsigned char *any = (const unsigned char *)host;
            while (*any && *any < 0x80) any++;
            snprintf(line, cap, "%s:%s:%s%s%s:%s", *any ? "" : host, port, v6 ? "[" : "", ip, v6 ? "]" : "", port);
            ok = append(&t->connect_to, line) &&
                 curl_easy_setopt(t->easy, CURLOPT_CONNECT_TO, t->connect_to) == CURLE_OK;
            free(line);
        }
    }
    curl_free(host);
    curl_free(port);
    curl_url_cleanup(parts);
    return ok;
}

/* HTTP/3 for a host that offered it. curl goes on over TCP when QUIC does not connect. */
static int set_version(transfer *t, const char *url) {
    CURLU *parts = curl_url();
    char *scheme = NULL;
    char *host = NULL;
    char *port = NULL;
    int secure = 0;
    if (parts && curl_url_set(parts, CURLUPART_URL, url, 0) == CURLUE_OK &&
        curl_url_get(parts, CURLUPART_SCHEME, &scheme, 0) == CURLUE_OK &&
        curl_url_get(parts, CURLUPART_HOST, &host, 0) == CURLUE_OK && strlen(host) < MAX_HOST &&
        curl_url_get(parts, CURLUPART_PORT, &port, CURLU_DEFAULT_PORT) == CURLUE_OK) {
        snprintf(t->place, sizeof(t->place), "%s:%s", host, port);
        secure = strcmp(scheme, "https") == 0;
        if (secure && strcmp(port, "443") == 0) snprintf(t->host, sizeof(t->host), "%s", host);
    }
    curl_free(scheme);
    curl_free(host);
    curl_free(port);
    curl_url_cleanup(parts);
    int plain = is_h1(t->owner, t->place);
    t->asked_h3 = !plain && t->pool == BDM_CURL_DEDICATED && find_h3(t->owner, t->host) != NULL;
    long version = plain || !t->owner->has_h2 ? CURL_HTTP_VERSION_1_1 : t->asked_h3 ? CURL_HTTP_VERSION_3 : CURL_HTTP_VERSION_2TLS;
    if (!plain && t->owner->test_http2) version = CURL_HTTP_VERSION_2_PRIOR_KNOWLEDGE;
    t->can_h2 = !plain && t->owner->has_h2 && (secure || t->owner->test_http2);
    return curl_easy_setopt(t->easy, CURLOPT_HTTP_VERSION, version) == CURLE_OK;
}

static int set_headers(transfer *t, char *lines, const char *if_range, int allow_compression) {
    char *line = lines;
    while (*line) {
        char *end = strchr(line, '\n');
        if (end) *end = 0;
        if (*line && !append(&t->headers, line)) return 0;
        if (!end) break;
        line = end + 1;
    }
    if (*if_range) {
        size_t cap = strlen(if_range) + 16;
        char *text = malloc(cap);
        if (!text) return 0;
        snprintf(text, cap, "If-Range: %s", if_range);
        int ok = append(&t->headers, text);
        free(text);
        if (!ok) return 0;
    }
    if (!allow_compression && !append(&t->headers, "Accept-Encoding: identity")) return 0;
    return !t->headers || curl_easy_setopt(t->easy, CURLOPT_HTTPHEADER, t->headers) == CURLE_OK;
}

static int set_options(transfer *t, const char *url, int allow_compression) {
    CURL *e = t->easy;
    /* Backends that always use the Windows certificate store ignore this one, and so does OpenSSL on Linux: the libcurl
     * of a distribution knows where the certificates of the system are. */
    curl_easy_setopt(e, CURLOPT_SSL_OPTIONS, (long)CURLSSLOPT_NATIVE_CA);
    return curl_easy_setopt(e, CURLOPT_URL, url) == CURLE_OK &&
           curl_easy_setopt(e, CURLOPT_PROTOCOLS_STR, "http,https") == CURLE_OK &&
           curl_easy_setopt(e, CURLOPT_FOLLOWLOCATION, 0L) == CURLE_OK &&
           curl_easy_setopt(e, CURLOPT_NOSIGNAL, 1L) == CURLE_OK &&
           set_version(t, url) &&
           curl_easy_setopt(e, CURLOPT_SSL_VERIFYPEER, 1L) == CURLE_OK &&
           curl_easy_setopt(e, CURLOPT_SSL_VERIFYHOST, 2L) == CURLE_OK &&
           curl_easy_setopt(e, CURLOPT_CONNECTTIMEOUT_MS, 15000L) == CURLE_OK &&
           curl_easy_setopt(e, CURLOPT_TCP_KEEPALIVE, 1L) == CURLE_OK &&
           curl_easy_setopt(e, CURLOPT_BUFFERSIZE, RECEIVE_BYTES) == CURLE_OK &&
           curl_easy_setopt(e, CURLOPT_SUPPRESS_CONNECT_HEADERS, 1L) == CURLE_OK &&
           (!allow_compression || curl_easy_setopt(e, CURLOPT_ACCEPT_ENCODING, "") == CURLE_OK) &&
           curl_easy_setopt(e, CURLOPT_PIPEWAIT, t->pool == BDM_CURL_MULTIPLEXED ? 1L : 0L) == CURLE_OK &&
           curl_easy_setopt(e, CURLOPT_SHARE, t->owner->share) == CURLE_OK &&
           curl_easy_setopt(e, CURLOPT_ERRORBUFFER, t->detail) == CURLE_OK &&
           curl_easy_setopt(e, CURLOPT_PRIVATE, t) == CURLE_OK &&
           curl_easy_setopt(e, CURLOPT_WRITEFUNCTION, on_body) == CURLE_OK &&
           curl_easy_setopt(e, CURLOPT_WRITEDATA, t) == CURLE_OK &&
           curl_easy_setopt(e, CURLOPT_HEADERFUNCTION, on_header) == CURLE_OK &&
           curl_easy_setopt(e, CURLOPT_HEADERDATA, t) == CURLE_OK;
}

uint64_t bdm_curl_open(void) {
    if (!os_start()) return 0;
    context *ctx = calloc(1, sizeof(*ctx));
    if (!ctx) return 0;
    ctx->timer = os_timer_open();
    int features = curl_version_info(CURLVERSION_NOW)->features;
    ctx->has_h2 = (features & CURL_VERSION_HTTP2) != 0;
    ctx->has_h3 = (features & CURL_VERSION_HTTP3) != 0;
    ctx->multi[0] = curl_multi_init();
    ctx->multi[1] = curl_multi_init();
    ctx->share = curl_share_init();
    if (!ctx->multi[0] || !ctx->multi[1] || !ctx->share ||
        curl_multi_setopt(ctx->multi[0], CURLMOPT_PIPELINING, (long)CURLPIPE_NOTHING) != CURLM_OK ||
        curl_multi_setopt(ctx->multi[1], CURLMOPT_PIPELINING, (long)CURLPIPE_MULTIPLEX) != CURLM_OK ||
        curl_share_setopt(ctx->share, CURLSHOPT_SHARE, CURL_LOCK_DATA_DNS) != CURLSHE_OK ||
        curl_share_setopt(ctx->share, CURLSHOPT_SHARE, CURL_LOCK_DATA_SSL_SESSION) != CURLSHE_OK) {
        bdm_curl_close((uint64_t)(uintptr_t)ctx);
        return 0;
    }
    return (uint64_t)(uintptr_t)ctx;
}

static void free_secret(char *text) {
    if (!text) return;
    os_zero(text, strlen(text));
    free(text);
}

void bdm_curl_close(uint64_t handle) {
    context *ctx = from_handle(handle);
    if (!ctx) return;
    while (ctx->first) {
        transfer *t = ctx->first;
        ctx->first = t->next;
        release(t);
    }
    for (int i = 0; i < 2; i++) {
        if (ctx->multi[i]) curl_multi_cleanup(ctx->multi[i]);
    }
    if (ctx->share) curl_share_cleanup(ctx->share);
    os_timer_close(ctx->timer);
    free_secret(ctx->proxy);
    free(ctx);
}

void bdm_curl_set_workers(uint64_t handle, uint32_t workers) {
    curl_multi_setopt(from_handle(handle)->multi[BDM_CURL_DEDICATED], CURLMOPT_MAXCONNECTS, (long)workers);
}

uint32_t bdm_curl_running(uint64_t handle, uint32_t pool) {
    return pool < 2 ? from_handle(handle)->running[pool] : 0;
}

uint64_t bdm_curl_buffered(uint64_t handle) { return from_handle(handle)->buffered; }

uint32_t bdm_curl_idle(uint64_t handle) { return from_handle(handle)->first == NULL; }

uint32_t bdm_curl_start(uint64_t handle, uint64_t id, uint32_t pool,
                        const uint8_t *url, size_t url_len,
                        const uint8_t *headers, size_t headers_len,
                        uint32_t has_range, uint64_t start, uint64_t end,
                        const uint8_t *if_range, size_t if_range_len,
                        const uint8_t *edge_ip, size_t edge_ip_len,
                        uint32_t allow_compression) {
    context *ctx = from_handle(handle);
    if (!ctx || pool >= 2 || (has_range && end != UINT64_MAX && end <= start)) return BDM_CURL_PROTOCOL;
    transfer *t = calloc(1, sizeof(*t));
    if (!t) return BDM_CURL_PROTOCOL;
    t->owner = ctx;
    t->id = id;
    t->pool = pool;
    t->easy = curl_easy_init();
    t->heard_at = os_now_ms();

    char *url_text = copy_text(url, url_len);
    char *header_text = copy_text(headers, headers_len);
    char *if_range_text = copy_text(if_range, if_range_len);
    char *ip_text = copy_text(edge_ip, edge_ip_len);
    os_text old = os_text_begin();
    int ok = t->easy && url_text && header_text && if_range_text && ip_text &&
             set_options(t, url_text, (int)allow_compression) &&
             set_headers(t, header_text, if_range_text, (int)allow_compression);
    if (ok && ctx->proxy) {
        /* Requests to this PC itself never leave it. */
        ok = curl_easy_setopt(t->easy, CURLOPT_PROXY, ctx->proxy) == CURLE_OK &&
             curl_easy_setopt(t->easy, CURLOPT_NOPROXY, "localhost,127.0.0.1,::1") == CURLE_OK;
    } else if (ok && *ip_text) {
        ok = set_address(t, url_text, ip_text);
    }
    if (ok && has_range) {
        char range[48];
        if (end == UINT64_MAX) snprintf(range, sizeof(range), "%llu-", (unsigned long long)start);
        else snprintf(range, sizeof(range), "%llu-%llu", (unsigned long long)start, (unsigned long long)(end - 1));
        ok = curl_easy_setopt(t->easy, CURLOPT_RANGE, range) == CURLE_OK;
    }
    ok = ok && curl_multi_add_handle(ctx->multi[pool], t->easy) == CURLM_OK;
    os_text_end(old);
    free(url_text);
    free(header_text);
    free(if_range_text);
    free(ip_text);
    if (!ok) {
        curl_easy_cleanup(t->easy);
        t->easy = NULL;
        release(t);
        return BDM_CURL_PROTOCOL;
    }
    ctx->running[pool]++;
    transfer **last = &ctx->first;
    while (*last) last = &(*last)->next;
    *last = t;
    return BDM_CURL_OK;
}

uint32_t bdm_curl_set_proxy(uint64_t handle, const uint8_t *proxy, size_t len) {
    context *ctx = from_handle(handle);
    char *text = NULL;
    if (len > 0) {
        text = copy_text(proxy, len);
        if (!text) return BDM_CURL_PROTOCOL;
    }
    free_secret(ctx->proxy);
    ctx->proxy = text;
    return BDM_CURL_OK;
}

void bdm_curl_test_http2(uint64_t handle, uint32_t on) { from_handle(handle)->test_http2 = on != 0; }

void bdm_curl_cancel(uint64_t handle, uint64_t id) {
    for (transfer **at = &from_handle(handle)->first; *at; at = &(*at)->next) {
        transfer *t = *at;
        if (t->id == id) {
            *at = t->next;
            if (!t->finished && !t->held && !t->paused && os_now_ms() - t->heard_at > H3_SILENCE_MS) forget_h3(t);
            release(t);
            return;
        }
    }
}

void bdm_curl_hold(uint64_t handle, uint64_t id, uint32_t on) {
    for (transfer *t = from_handle(handle)->first; t; t = t->next) {
        if (t->id == id) t->held = on != 0;
    }
}

static void drive(context *ctx) {
    for (transfer *t = ctx->first; t; t = t->next) {
        /* A held ring does not drain: to continue here would only pause again, in a busy loop. */
        if (t->paused && !t->held && t->easy && t->ring_len < RING_BYTES / 2 && ctx->buffered < TOTAL_BYTES / 2) {
            /* This can call on_body, which may pause again. */
            t->paused = 0;
            CURLcode code = curl_easy_pause(t->easy, CURLPAUSE_CONT);
            if (code != CURLE_OK) finish(t, code);
        }
    }
    for (int i = 0; i < 2; i++) {
        if (!ctx->running[i]) continue;
        int running = 0;
        int left = 0;
        CURLMcode failed = curl_multi_perform(ctx->multi[i], &running);
        CURLMsg *msg;
        while ((msg = curl_multi_info_read(ctx->multi[i], &left)) != NULL) {
            if (msg->msg != CURLMSG_DONE) continue;
            transfer *t = NULL;
            CURLcode code = msg->data.result;
            curl_easy_getinfo(msg->easy_handle, CURLINFO_PRIVATE, &t);
            if (t) finish(t, code);
        }
        if (failed != CURLM_OK) {
            for (transfer *t = ctx->first; t; t = t->next) {
                if ((int)t->pool == i && t->easy) {
                    snprintf(t->detail, sizeof(t->detail), "%s", curl_multi_strerror(failed));
                    finish(t, CURLE_FAILED_INIT);
                }
            }
        }
    }
}

/* The sockets that `multi` waits for. Returns 0 when it cannot say. */
static int wait_fds(CURLM *multi, struct curl_waitfd *fds, unsigned int *count) {
#if CURL_AT_LEAST_VERSION(8, 8, 0)
    return curl_multi_waitfds(multi, fds, MAX_WAITFDS, count) == CURLM_OK;
#else
    /* The older way knows only sockets below FD_SETSIZE. Linux gives a program no higher ones by default. */
    fd_set in, out, bad;
    int last = -1;
    FD_ZERO(&in);
    FD_ZERO(&out);
    FD_ZERO(&bad);
    if (curl_multi_fdset(multi, &in, &out, &bad, &last) != CURLM_OK || last < 0) return 0;
    *count = 0;
    for (int fd = 0; fd <= last; fd++) {
        int events = (FD_ISSET(fd, &in) ? CURL_WAIT_POLLIN : 0) | (FD_ISSET(fd, &out) ? CURL_WAIT_POLLOUT : 0);
        if (!events) continue;
        if (*count == MAX_WAITFDS) return 0;
        fds[(*count)++] = (struct curl_waitfd){.fd = fd, .events = (short)events};
    }
    return 1;
#endif
}

static void wait_ready(context *ctx, int timeout_ms) {
    CURLM *first = ctx->multi[ctx->running[0] ? 0 : 1];
    unsigned int count = 0;
    if (ctx->running[0] && ctx->running[1]) {
        CURLM *second = ctx->multi[1];
        long due = -1;
        if (!wait_fds(second, ctx->fds, &count)) {
            count = 0;
            if (timeout_ms > SECOND_POOL_WAIT_MS) timeout_ms = SECOND_POOL_WAIT_MS;
        }
        curl_multi_timeout(second, &due);
        if (due >= 0 && due < timeout_ms) timeout_ms = (int)due;
        /* A finished DNS lookup may wake only its own multi handle, not a wait on the other one. */
        for (transfer *t = ctx->first; t; t = t->next) {
            if (t->pool == 1 && t->easy && !t->head_ready && timeout_ms > SECOND_POOL_WAIT_MS) {
                timeout_ms = SECOND_POOL_WAIT_MS;
            }
        }
    }
    if (curl_multi_poll(first, ctx->fds, count, timeout_ms, NULL) != CURLM_OK) os_sleep_ms(1);
}

/* Moves as much of the ring into the data buffer as fits. */
static void drain(transfer *t, output *out) {
    size_t len = out->data_cap - out->data_len;
    if (len > t->ring_len) len = t->ring_len;
    if (t->held || !t->head_sent || !len || out->count == out->cap) return;
    size_t part = RING_BYTES - t->ring_at < len ? RING_BYTES - t->ring_at : len;
    memcpy(out->data + out->data_len, t->ring + t->ring_at, part);
    memcpy(out->data + out->data_len + part, t->ring, len - part);
    emit_body(out, t, out->data_len, len);
    out->data_len += len;
    t->ring_at = (t->ring_at + len) % RING_BYTES;
    t->ring_len -= len;
    /* From the front again, so that a ring which never fills touches only a part of its memory. */
    if (!t->ring_len) t->ring_at = 0;
    t->owner->buffered -= len;
}

static void emit_run(transfer *t, output *out) {
    if (!t->run_len) return;
    emit_body(out, t, t->run_from, t->run_len);
    t->run_len = 0;
    out->runs--;
}

/* Returns 1 when the transfer has nothing more to say. */
static int collect(transfer *t, output *out) {
    if (t->head_ready && !t->head_sent && !emit_head(t, out)) return 0;
    drain(t, out);
    if (!t->finished || out->count == out->cap) return 0;
    /* A failure does not wait for the release. The bytes still in the ring are dropped then. */
    if (t->held ? t->error == BDM_CURL_OK : t->ring_len != 0) return 0;
    if (t->error == BDM_CURL_OK) {
        emit(out, t, BDM_CURL_DONE);
        return 1;
    }
    size_t len = strlen(t->detail);
    if (out->text_cap - out->text_len < len) return 0;
    bdm_curl_event *ev = emit(out, t, BDM_CURL_FAILED);
    ev->code = t->error;
    ev->from = out->text_len;
    ev->len = len;
    put_text(out, t->detail, len);
    return 1;
}

static void sweep(context *ctx) {
    transfer **at = &ctx->first;
    while (*at) {
        transfer *t = *at;
        if (t->reported) {
            *at = t->next;
            release(t);
        } else {
            at = &t->next;
        }
    }
}

/* Puts the first transfer last, so that a full output does not starve the later ones. */
static void rotate(context *ctx) {
    transfer *t = ctx->first;
    if (!t || !t->next) return;
    ctx->first = t->next;
    t->next = NULL;
    transfer *last = ctx->first;
    while (last->next) last = last->next;
    last->next = t;
}

uint32_t bdm_curl_poll(uint64_t handle, uint32_t timeout_ms,
                       uint8_t *data, size_t data_cap,
                       bdm_curl_event *events, size_t events_cap,
                       uint8_t *text, size_t text_cap, uint64_t *data_len) {
    context *ctx = from_handle(handle);
    output out = {events, events_cap, 0, 0, text, text_cap, 0, data, data_cap, 0};
    uint64_t deadline = os_now_ms() + timeout_ms;
    if (ctx->trickle && timeout_ms > NAP_MS) os_nap(ctx->timer, NAP_MS);
    /* What did not fit last time goes first. Then its transfer can use the direct way again. */
    for (transfer *t = ctx->first; t; t = t->next) drain(t, &out);
    ctx->out = &out;
    os_text old = os_text_begin();
    for (;;) {
        drive(ctx);
        for (transfer *t = ctx->first; t; t = t->next) emit_run(t, &out);
        for (transfer *t = ctx->first; t; t = t->next) t->reported = collect(t, &out);
        if (out.count) break;
        uint64_t now = os_now_ms();
        if (now >= deadline) break;
        wait_ready(ctx, (int)(deadline - now));
    }
    os_text_end(old);
    ctx->out = NULL;
    rotate(ctx);
    sweep(ctx);
    *data_len = out.data_len;
    ctx->trickle = out.data_len > 0 && out.data_len < TRICKLE_BYTES && ctx->running[0] + ctx->running[1] > 1;
    return (uint32_t)out.count;
}
