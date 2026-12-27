#ifndef BDM_CURL_H
#define BDM_CURL_H

#include <stddef.h>
#include <stdint.h>

/* A polling layer over two curl multi handles. It never calls back into the caller. A context
 * may move between threads, but only one thread may use it at a time. */

enum { BDM_CURL_DEDICATED = 0, BDM_CURL_MULTIPLEXED = 1 };
enum { BDM_CURL_HEAD = 0, BDM_CURL_BODY = 1, BDM_CURL_DONE = 2, BDM_CURL_FAILED = 3 };

/* The order of transport.ErrorKind, after OK. */
enum {
    BDM_CURL_OK = 0,
    BDM_CURL_BAD_URL,
    BDM_CURL_RESOLVE,
    BDM_CURL_CONNECT,
    BDM_CURL_TLS,
    BDM_CURL_TIMEOUT,
    BDM_CURL_RESET,
    BDM_CURL_PROTOCOL
};

typedef struct {
    uint64_t id;
    uint32_t kind;
    /* HEAD: the status. FAILED: the error kind. */
    uint32_t code;
    /* BODY: the place in the data buffer. HEAD and FAILED: the place in the text buffer.
     * The text of a HEAD is the peer address and then the header lines. */
    uint64_t from;
    uint64_t len;
    /* HEAD: 10, 11, 20 or 30. */
    uint64_t http_version;
} bdm_curl_event;

uint64_t bdm_curl_open(void);
void bdm_curl_close(uint64_t handle);
/* How many idle connections the dedicated pool keeps. */
void bdm_curl_set_workers(uint64_t handle, uint32_t workers);
uint32_t bdm_curl_running(uint64_t handle, uint32_t pool);
uint64_t bdm_curl_buffered(uint64_t handle);
/* 1 when poll has nothing to do and nothing to tell: every request was cancelled or its end was reported. */
uint32_t bdm_curl_idle(uint64_t handle);

/* `headers` holds lines that each end in LF. No text may contain NUL. An empty if_range or
 * edge_ip means none, and an end of UINT64_MAX means open. Returns an error kind. */
uint32_t bdm_curl_start(uint64_t handle, uint64_t id, uint32_t pool,
                        const uint8_t *url, size_t url_len,
                        const uint8_t *headers, size_t headers_len,
                        uint32_t has_range, uint64_t start, uint64_t end,
                        const uint8_t *if_range, size_t if_range_len,
                        const uint8_t *edge_ip, size_t edge_ip_len,
                        uint32_t allow_compression);
/* Counts for the requests that start after it. An empty text means none. Returns an error kind. */
uint32_t bdm_curl_set_proxy(uint64_t handle, const uint8_t *proxy, size_t len);
/* For tests: speaks HTTP/2 to http URLs, without a word before it. */
void bdm_curl_test_http2(uint64_t handle, uint32_t on);
void bdm_curl_cancel(uint64_t handle, uint64_t id);
/* While `on` is not 0, poll announces no body bytes and no DONE for the request. */
void bdm_curl_hold(uint64_t handle, uint64_t id, uint32_t on);

/* Stores at most data_cap body bytes in data and their number in data_len. */
uint32_t bdm_curl_poll(uint64_t handle, uint32_t timeout_ms,
                       uint8_t *data, size_t data_cap,
                       bdm_curl_event *events, size_t events_cap,
                       uint8_t *text, size_t text_cap, uint64_t *data_len);

#endif
