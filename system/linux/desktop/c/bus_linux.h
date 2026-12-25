#ifndef BDM_DESKTOP_BUS_H
#define BDM_DESKTOP_BUS_H

/* What the C code of this package shares: a session bus of its own for each thread, and messages. Include it first. */

#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif
#include <dbus/dbus.h>
#include <errno.h>
#include <pthread.h>
#include <signal.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

/* From the C code of `system.linux`. */
uint32_t bdm_linux_system_program_find(const uint8_t *name, size_t name_len, uint8_t *out, size_t room, uint64_t *used);
uint32_t bdm_linux_system_program_start(const uint8_t *path, size_t path_len, const uint8_t *args, size_t args_len,
                                        uint64_t *run);
uint32_t bdm_linux_system_program_read(uint64_t run, uint32_t wait_ms, uint8_t *data, size_t len, uint64_t *got);
uint32_t bdm_linux_system_program_close(uint64_t run, uint8_t *errors, size_t room, uint64_t *used);
uint32_t bdm_linux_system_launch_and_look(const char *path, const uint8_t *args, size_t args_len, int wait_ms,
                                          uint32_t *result);

/* The size of a picture and its pixels: 0xAARRGGBB, from the top left. */
typedef struct {
    int size;
    const uint32_t *pixels;
} bdm_picture;

/* Written by tools/make-icons.py. */
extern const bdm_picture bdm_linux_desktop_icons[];
extern const size_t bdm_linux_desktop_icon_count;

/* For tests: the bus of the next `open` on this thread. NULL stands for that of the user. */
const char *bdm_linux_desktop_test_address(void);

/* NULL without a bus. `address` may be NULL. */
DBusConnection *bdm_linux_desktop_connect(const char *address);
void bdm_linux_desktop_disconnect(DBusConnection **bus);
/* Sends `call`, which it takes, and waits for the answer. NULL on an error, whose name goes to `error` when that is
   not NULL. */
DBusMessage *bdm_linux_desktop_ask(DBusConnection *bus, DBusMessage *call, int wait_ms, char *error, size_t room);
/* Our window on X11, with the title or, when `title` is NULL, any. 0 without one. */
uint32_t bdm_linux_desktop_x11_window(const char *title);
/* Adds "WAYLAND_DISPLAY=..." when the programs that we start need another value than our own. */
const char *bdm_linux_desktop_screen(void);

/* The caller frees *out. */
static inline int bdm_text(const uint8_t *text, size_t len, char **out) {
    /* A NUL would silently cut the text short and name something else. */
    if (len == 0 || memchr(text, 0, len) != NULL) return 0;
    *out = strndup((const char *)text, len);
    return *out != NULL;
}

static inline int64_t bdm_now_ms(void) {
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    return (int64_t)now.tv_sec * 1000 + now.tv_nsec / 1000000;
}

static inline void bdm_wake(int fd) {
    uint64_t one = 1;
    ssize_t done = write(fd, &one, sizeof(one));
    (void)done;
}

static inline void bdm_rest(int fd) {
    uint64_t count;
    ssize_t done = read(fd, &count, sizeof(count));
    (void)done;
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

/* Waits up to `ms` for the end of a thread. */
static inline int bdm_join(pthread_t thread, int ms) {
    struct timespec until;
    clock_gettime(CLOCK_REALTIME, &until);
    until.tv_sec += ms / 1000;
    return pthread_timedjoin_np(thread, NULL, &until) == 0;
}

/* Adds a variant with one simple value. */
static inline void bdm_add_variant(DBusMessageIter *to, int type, const void *value) {
    char name[2] = {(char)type, 0};
    DBusMessageIter box;
    dbus_message_iter_open_container(to, DBUS_TYPE_VARIANT, name, &box);
    dbus_message_iter_append_basic(&box, type, value);
    dbus_message_iter_close_container(to, &box);
}

/* Adds one entry of a dictionary a{sv} with a simple value. */
static inline void bdm_add_entry(DBusMessageIter *to, const char *key, int type, const void *value) {
    DBusMessageIter entry;
    dbus_message_iter_open_container(to, DBUS_TYPE_DICT_ENTRY, NULL, &entry);
    dbus_message_iter_append_basic(&entry, DBUS_TYPE_STRING, &key);
    bdm_add_variant(&entry, type, value);
    dbus_message_iter_close_container(to, &entry);
}

#endif
