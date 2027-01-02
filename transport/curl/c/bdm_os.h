#ifndef BDM_OS_H
#define BDM_OS_H

/* What bdm_curl.c needs from the system beside libcurl. */

#include <curl/curl.h>
#include <stdint.h>

#ifdef _WIN32

static INIT_ONCE global_once = INIT_ONCE_STATIC_INIT;

static BOOL CALLBACK global_start(PINIT_ONCE once, PVOID arg, PVOID *out) {
    (void)once;
    (void)arg;
    (void)out;
    return curl_global_init(CURL_GLOBAL_DEFAULT) == CURLE_OK;
}

/* Starts libcurl once for the whole program. Returns 0 when that failed. */
static int os_start(void) { return InitOnceExecuteOnce(&global_once, global_start, NULL, NULL) != 0; }

static uint64_t os_now_ms(void) { return GetTickCount64(); }

static void os_sleep_ms(uint32_t ms) { Sleep(ms); }

/* NULL: no naps. Sleep would round a nap up to a system tick of about 16 ms. */
typedef HANDLE os_timer;

static os_timer os_timer_open(void) {
    return CreateWaitableTimerExW(NULL, NULL, CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, TIMER_ALL_ACCESS);
}

static void os_timer_close(os_timer timer) {
    if (timer) CloseHandle(timer);
}

static void os_nap(os_timer timer, uint32_t ms) {
    LARGE_INTEGER due;
    due.QuadPart = -10000LL * ms;
    if (timer && SetWaitableTimer(timer, &due, 0, NULL, NULL, FALSE)) WaitForSingleObject(timer, ms * 10);
}

static void os_zero(void *p, size_t n) {
    if (p && n > 0) SecureZeroMemory(p, n);
}

static int os_same_text(const char *a, const char *b, size_t len) { return _strnicmp(a, b, len) == 0; }

typedef int os_text;

static os_text os_text_begin(void) { return 0; }

static void os_text_end(os_text old) { (void)old; }

#else

#include <locale.h>
#include <pthread.h>
#include <strings.h>
#include <time.h>

static pthread_once_t global_once = PTHREAD_ONCE_INIT;
static int global_ready;
static locale_t global_utf8;

static void global_start(void) {
    global_ready = curl_global_init(CURL_GLOBAL_DEFAULT) == CURLE_OK;
    global_utf8 = newlocale(LC_CTYPE_MASK, "C.UTF-8", (locale_t)0);
}

/* Starts libcurl once for the whole program. Returns 0 when that failed. */
static int os_start(void) { return pthread_once(&global_once, global_start) == 0 && global_ready; }

/* Counts the time that the computer sleeps too, as Windows does. */
static uint64_t os_now_ms(void) {
    struct timespec now;
    clock_gettime(CLOCK_BOOTTIME, &now);
    return (uint64_t)now.tv_sec * 1000 + (uint64_t)now.tv_nsec / 1000000;
}

/* A signal can end it early, and no caller minds. */
static void os_sleep_ms(uint32_t ms) {
    struct timespec time = {ms / 1000, (long)(ms % 1000) * 1000000};
    nanosleep(&time, NULL);
}

typedef int os_timer;

static os_timer os_timer_open(void) { return 0; }

static void os_timer_close(os_timer timer) { (void)timer; }

static void os_nap(os_timer timer, uint32_t ms) {
    (void)timer;
    os_sleep_ms(ms);
}

static void os_zero(void *p, size_t n) {
    if (p && n > 0) explicit_bzero(p, n);
}

static int os_same_text(const char *a, const char *b, size_t len) { return strncasecmp(a, b, len) == 0; }

/* libcurl reads a host name such as `bücher.example` in the character set of the thread, which is ASCII until a
   program sets another one. */
typedef locale_t os_text;

static os_text os_text_begin(void) { return global_utf8 ? uselocale(global_utf8) : (locale_t)0; }

static void os_text_end(os_text old) {
    if (old) uselocale(old);
}

#endif

#endif
