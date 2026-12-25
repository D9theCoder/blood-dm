#ifndef BDM_SYSTEM_TEXT_H
#define BDM_SYSTEM_TEXT_H

#include <errno.h>
#include <pthread.h>
#include <signal.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

/* The caller frees *out. Answers 0 or an error number. */
static inline uint32_t bdm_text(const uint8_t *text, size_t len, char **out) {
    /* A NUL would silently cut the text short and name something else. */
    if (len == 0 || memchr(text, 0, len) != NULL) return EINVAL;
    char *copy = malloc(len + 1);
    if (copy == NULL) return ENOMEM;
    memcpy(copy, text, len);
    copy[len] = 0;
    *out = copy;
    return 0;
}

static inline int64_t bdm_now_ms(void) {
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    return (int64_t)now.tv_sec * 1000 + now.tv_nsec / 1000000;
}

static inline void bdm_shut(int *fd) {
    if (*fd >= 0) close(*fd);
    *fd = -1;
}

/* Signals belong to the threads of the program, so a thread of ours gets none. */
static inline int bdm_thread(pthread_t *thread, void *(*run)(void *), void *context) {
    sigset_t all, before;
    sigfillset(&all);
    pthread_sigmask(SIG_SETMASK, &all, &before);
    int code = pthread_create(thread, NULL, run, context);
    pthread_sigmask(SIG_SETMASK, &before, NULL);
    return code;
}

/* Strict UTF-8: no overlong forms, no surrogates, nothing above U+10FFFF. */
static inline int bdm_is_utf8(const uint8_t *text, size_t len) {
    size_t at = 0;
    while (at < len) {
        uint8_t first = text[at];
        size_t more = first < 0x80 ? 0 : first >= 0xc2 && first < 0xe0 ? 1 : first >= 0xe0 && first < 0xf0 ? 2 : 3;
        if (more == 3 && (first < 0xf0 || first > 0xf4)) return 0;
        if (len - at <= more) return 0;
        for (size_t i = 1; i <= more; i++) {
            if ((text[at + i] & 0xc0) != 0x80) return 0;
        }
        uint8_t second = more > 0 ? text[at + 1] : 0;
        if ((first == 0xe0 && second < 0xa0) || (first == 0xed && second >= 0xa0) || (first == 0xf0 && second < 0x90) ||
            (first == 0xf4 && second >= 0x90)) {
            return 0;
        }
        at += more + 1;
    }
    return 1;
}

#endif
