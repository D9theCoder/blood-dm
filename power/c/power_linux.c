#define _GNU_SOURCE
#include <dbus/dbus.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/eventfd.h>
#include <time.h>
#include <unistd.h>

/* One call on a bus. A program that hangs keeps only our own thread for so long. */
#define BDM_CALL_MS 1500
/* A desktop program that takes the request may start after us. */
#define BDM_RETRY_MS 30000
#define BDM_CLOSE_MS 5000
#define BDM_BATTERY_MS 2000

#define BDM_WHO "blood-dm"
#define BDM_WHY "Downloading files"
#define BDM_LOGIN "org.freedesktop.login1"
#define BDM_LOGIN_PATH "/org/freedesktop/login1"
#define BDM_LOGIN_MANAGER "org.freedesktop.login1.Manager"

/* What the desktops listen to. The first also lets the screen go dark. */
enum { BDM_NOBODY, BDM_POWER_MANAGER, BDM_SESSION_MANAGER };

typedef struct {
    pthread_mutex_t lock;
    pthread_t thread;
    int wake; /* eventfd */
    uint64_t holds;
    int closing;
    int answered; /* `suspend_done` was called, so the delay lock can go */
    int suspending;
    uint32_t state; /* for tests: BDM_HAS_ values */
    const char *system_bus;
    const char *session_bus;
    /* For the thread only. */
    DBusConnection *system;
    DBusConnection *session;
    int delay; /* the locks of logind end when these are closed. -1 without one */
    int idle;
    int asleep;
    uint32_t taker;
    uint32_t cookie;
} bdm_power;

enum { BDM_HAS_DELAY = 1, BDM_HAS_IDLE = 2, BDM_HAS_SESSION = 4 };

static _Thread_local uint64_t bdm_latest;
/* For tests: the buses of the next `open` on this thread. NULL stands for those of the PC. */
static _Thread_local const char *bdm_system_bus;
static _Thread_local const char *bdm_session_bus;

static bdm_power *bdm_context(uint64_t power) { return (bdm_power *)(uintptr_t)power; }

static int64_t bdm_now_ms(void) {
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    return (int64_t)now.tv_sec * 1000 + now.tv_nsec / 1000000;
}

static void bdm_wake(bdm_power *p) {
    uint64_t one = 1;
    ssize_t done = write(p->wake, &one, sizeof(one));
    (void)done;
}

/* A connection of our own. The shared one of libdbus would end the program when the bus goes away. */
static DBusConnection *bdm_connect(const char *address) {
    if (address == NULL || address[0] == 0) return NULL;
    DBusConnection *bus = dbus_connection_open_private(address, NULL);
    if (bus == NULL) return NULL;
    dbus_connection_set_exit_on_disconnect(bus, FALSE);
    if (!dbus_bus_register(bus, NULL)) {
        dbus_connection_close(bus);
        dbus_connection_unref(bus);
        return NULL;
    }
    dbus_connection_set_exit_on_disconnect(bus, FALSE);
    return bus;
}

static void bdm_disconnect(DBusConnection **bus) {
    if (*bus == NULL) return;
    dbus_connection_close(*bus);
    dbus_connection_unref(*bus);
    *bus = NULL;
}

static DBusConnection *bdm_connect_system(const char *address) {
    if (address == NULL) address = getenv("DBUS_SYSTEM_BUS_ADDRESS");
    return bdm_connect(address != NULL ? address : "unix:path=/run/dbus/system_bus_socket");
}

/* Without an address libdbus would start a bus of its own, where nobody listens. */
static DBusConnection *bdm_connect_session(const char *address) {
    if (address == NULL) address = getenv("DBUS_SESSION_BUS_ADDRESS");
    char usual[256];
    const char *folder = getenv("XDG_RUNTIME_DIR");
    if (address == NULL && folder != NULL && folder[0] == '/' &&
        snprintf(usual, sizeof(usual), "unix:path=%s/bus", folder) < (int)sizeof(usual)) {
        address = usual;
    }
    return bdm_connect(address);
}

static void bdm_shut(int *fd) {
    if (*fd >= 0) close(*fd);
    *fd = -1;
}

/* Asks logind for a lock. Answers a file descriptor or -1. */
static int bdm_inhibit(DBusConnection *bus, const char *what, const char *mode) {
    DBusMessage *call = dbus_message_new_method_call(BDM_LOGIN, BDM_LOGIN_PATH, BDM_LOGIN_MANAGER, "Inhibit");
    if (call == NULL) return -1;
    const char *who = BDM_WHO;
    const char *why = BDM_WHY;
    int fd = -1;
    DBusMessage *reply = NULL;
    if (dbus_message_append_args(call, DBUS_TYPE_STRING, &what, DBUS_TYPE_STRING, &who, DBUS_TYPE_STRING, &why,
                                 DBUS_TYPE_STRING, &mode, DBUS_TYPE_INVALID)) {
        reply = dbus_connection_send_with_reply_and_block(bus, call, BDM_CALL_MS, NULL);
    }
    dbus_message_unref(call);
    if (reply == NULL) return -1;
    if (!dbus_message_get_args(reply, NULL, DBUS_TYPE_UNIX_FD, &fd, DBUS_TYPE_INVALID)) fd = -1;
    dbus_message_unref(reply);
    return fd;
}

static DBusMessage *bdm_session_call(uint32_t taker, int begin) {
    DBusMessage *call =
        taker == BDM_POWER_MANAGER
            ? dbus_message_new_method_call("org.freedesktop.PowerManagement", "/org/freedesktop/PowerManagement/Inhibit",
                                           "org.freedesktop.PowerManagement.Inhibit", begin ? "Inhibit" : "UnInhibit")
            : dbus_message_new_method_call("org.gnome.SessionManager", "/org/gnome/SessionManager",
                                           "org.gnome.SessionManager", begin ? "Inhibit" : "Uninhibit");
    if (call != NULL) dbus_message_set_auto_start(call, FALSE);
    return call;
}

static int bdm_session_begin(bdm_power *p, uint32_t taker) {
    DBusMessage *call = bdm_session_call(taker, 1);
    if (call == NULL) return 0;
    const char *who = BDM_WHO;
    const char *why = BDM_WHY;
    /* 8 is "idle". 4, "suspend", would make GNOME ask for a password when the user suspends the PC by hand. */
    uint32_t window = 0, flags = 8;
    dbus_bool_t filled =
        taker == BDM_POWER_MANAGER
            ? dbus_message_append_args(call, DBUS_TYPE_STRING, &who, DBUS_TYPE_STRING, &why, DBUS_TYPE_INVALID)
            : dbus_message_append_args(call, DBUS_TYPE_STRING, &who, DBUS_TYPE_UINT32, &window, DBUS_TYPE_STRING, &why,
                                       DBUS_TYPE_UINT32, &flags, DBUS_TYPE_INVALID);
    DBusMessage *reply = filled ? dbus_connection_send_with_reply_and_block(p->session, call, BDM_CALL_MS, NULL) : NULL;
    dbus_message_unref(call);
    if (reply == NULL) return 0;
    if (dbus_message_get_args(reply, NULL, DBUS_TYPE_UINT32, &p->cookie, DBUS_TYPE_INVALID)) p->taker = taker;
    dbus_message_unref(reply);
    return p->taker != BDM_NOBODY;
}

static void bdm_session_end(bdm_power *p) {
    if (p->taker == BDM_NOBODY) return;
    DBusMessage *call = bdm_session_call(p->taker, 0);
    if (call != NULL) {
        dbus_message_set_no_reply(call, TRUE);
        if (dbus_message_append_args(call, DBUS_TYPE_UINT32, &p->cookie, DBUS_TYPE_INVALID) &&
            dbus_connection_send(p->session, call, NULL)) {
            dbus_connection_flush(p->session);
        }
        dbus_message_unref(call);
    }
    p->taker = BDM_NOBODY;
}

/* Brings the locks in line with `want`. Answers whether something is still missing. */
static int bdm_apply(bdm_power *p, int want, int answered) {
    if (!want) {
        bdm_shut(&p->delay);
        bdm_shut(&p->idle);
        bdm_session_end(p);
        return 0;
    }
    if (p->system == NULL) {
        p->system = bdm_connect_system(p->system_bus);
        if (p->system != NULL) {
            dbus_bus_add_match(p->system,
                               "type='signal',sender='" BDM_LOGIN "',interface='" BDM_LOGIN_MANAGER
                               "',member='PrepareForSleep'",
                               NULL);
        }
    }
    if (p->asleep) {
        if (answered) bdm_shut(&p->delay);
    } else if (p->system != NULL) {
        if (p->delay < 0) p->delay = bdm_inhibit(p->system, "sleep", "delay");
        /* "idle" and not "sleep": the user can still suspend the PC. */
        if (p->idle < 0) p->idle = bdm_inhibit(p->system, "idle", "block");
    }
    if (p->session == NULL) p->session = bdm_connect_session(p->session_bus);
    if (p->session != NULL && p->taker == BDM_NOBODY && !bdm_session_begin(p, BDM_POWER_MANAGER)) {
        bdm_session_begin(p, BDM_SESSION_MANAGER);
    }
    return p->delay < 0 || p->idle < 0 || p->taker == BDM_NOBODY;
}

/* Reads what waits. Answers 0 when the bus is gone. */
static int bdm_drain(bdm_power *p, DBusConnection *bus) {
    int alive = dbus_connection_read_write(bus, 0);
    DBusMessage *message = NULL;
    while ((message = dbus_connection_pop_message(bus)) != NULL) {
        dbus_bool_t starts = FALSE;
        if (dbus_message_is_signal(message, BDM_LOGIN_MANAGER, "PrepareForSleep") &&
            dbus_message_get_args(message, NULL, DBUS_TYPE_BOOLEAN, &starts, DBUS_TYPE_INVALID)) {
            p->asleep = starts != FALSE;
            pthread_mutex_lock(&p->lock);
            p->suspending = p->asleep && p->holds > 0;
            p->answered = 0;
            pthread_mutex_unlock(&p->lock);
        }
        dbus_message_unref(message);
    }
    return alive && dbus_connection_get_is_connected(bus);
}

static void *bdm_run(void *context) {
    bdm_power *p = context;
    int64_t retry = 0;
    int last = -1;
    for (;;) {
        pthread_mutex_lock(&p->lock);
        int closing = p->closing;
        int want = p->holds > 0 && !closing;
        int answered = p->answered;
        pthread_mutex_unlock(&p->lock);

        int asleep = p->asleep;
        int turn = want * 4 + answered * 2 + asleep;
        int64_t now = bdm_now_ms();
        if (turn != last || (retry != 0 && now >= retry)) {
            retry = bdm_apply(p, want, answered) ? bdm_now_ms() + BDM_RETRY_MS : 0;
            last = turn;
        }
        if (p->system != NULL && !bdm_drain(p, p->system)) {
            /* No bus, no word about the end of the suspend. */
            bdm_disconnect(&p->system);
            p->asleep = 0;
            pthread_mutex_lock(&p->lock);
            p->suspending = 0;
            pthread_mutex_unlock(&p->lock);
            retry = bdm_now_ms() + BDM_RETRY_MS;
        }
        if (p->session != NULL && !bdm_drain(p, p->session)) {
            bdm_disconnect(&p->session);
            p->taker = BDM_NOBODY;
            retry = bdm_now_ms() + BDM_RETRY_MS;
        }
        pthread_mutex_lock(&p->lock);
        p->state = (p->delay >= 0 ? BDM_HAS_DELAY : 0) | (p->idle >= 0 ? BDM_HAS_IDLE : 0) |
                   (p->taker != BDM_NOBODY ? BDM_HAS_SESSION : 0);
        pthread_mutex_unlock(&p->lock);
        if (closing) break;
        if (p->asleep != asleep) continue;

        struct pollfd fds[3] = {{p->wake, POLLIN, 0}, {-1, POLLIN, 0}, {-1, POLLIN, 0}};
        if (p->system != NULL) dbus_connection_get_unix_fd(p->system, &fds[1].fd);
        if (p->session != NULL) dbus_connection_get_unix_fd(p->session, &fds[2].fd);
        int64_t left = retry - bdm_now_ms();
        poll(fds, 3, retry == 0 || !want ? -1 : left > 0 ? (int)left : 0);
        uint64_t count = 0;
        ssize_t got = read(p->wake, &count, sizeof(count));
        (void)got;
    }
    bdm_disconnect(&p->system);
    bdm_disconnect(&p->session);
    return NULL;
}

/* Returns 0 only when memory, threads or descriptors ran out. Every other call accepts that 0 and does nothing. */
uint64_t bdm_power_linux_open(void) {
    bdm_latest = 0;
    bdm_power *p = calloc(1, sizeof(*p));
    if (p == NULL) return 0;
    p->delay = -1;
    p->idle = -1;
    p->system_bus = bdm_system_bus;
    p->session_bus = bdm_session_bus;
    p->wake = eventfd(0, EFD_CLOEXEC | EFD_NONBLOCK);
    if (p->wake < 0 || !dbus_threads_init_default()) {
        bdm_shut(&p->wake);
        free(p);
        return 0;
    }
    /* libdbus sends with MSG_NOSIGNAL, so it needs no change for the whole process. */
    dbus_connection_set_change_sigpipe(FALSE);
    pthread_mutex_init(&p->lock, NULL);
    /* Signals belong to the threads of the program. */
    sigset_t all, before;
    sigfillset(&all);
    pthread_sigmask(SIG_SETMASK, &all, &before);
    int code = pthread_create(&p->thread, NULL, bdm_run, p);
    pthread_sigmask(SIG_SETMASK, &before, NULL);
    if (code != 0) {
        bdm_shut(&p->wake);
        pthread_mutex_destroy(&p->lock);
        free(p);
        return 0;
    }
    bdm_latest = (uint64_t)(uintptr_t)p;
    return bdm_latest;
}

void bdm_power_linux_hold(uint64_t power) {
    bdm_power *p = bdm_context(power);
    if (p == NULL) return;
    pthread_mutex_lock(&p->lock);
    int first = p->holds++ == 0;
    pthread_mutex_unlock(&p->lock);
    if (first) bdm_wake(p);
}

void bdm_power_linux_release(uint64_t power) {
    bdm_power *p = bdm_context(power);
    if (p == NULL) return;
    pthread_mutex_lock(&p->lock);
    int last = p->holds > 0 && --p->holds == 0;
    pthread_mutex_unlock(&p->lock);
    if (last) bdm_wake(p);
}

uint32_t bdm_power_linux_suspending(uint64_t power) {
    bdm_power *p = bdm_context(power);
    if (p == NULL) return 0;
    pthread_mutex_lock(&p->lock);
    uint32_t suspending = p->suspending != 0;
    pthread_mutex_unlock(&p->lock);
    return suspending;
}

void bdm_power_linux_suspend_done(uint64_t power) {
    bdm_power *p = bdm_context(power);
    if (p == NULL) return;
    pthread_mutex_lock(&p->lock);
    /* An answer from before the suspend must not count. */
    int counts = p->suspending;
    p->suspending = 0;
    if (counts) p->answered = 1;
    pthread_mutex_unlock(&p->lock);
    if (counts) bdm_wake(p);
}

/* Must come last. */
void bdm_power_linux_close(uint64_t power) {
    bdm_power *p = bdm_context(power);
    if (p == NULL) return;
    pthread_mutex_lock(&p->lock);
    p->closing = 1;
    pthread_mutex_unlock(&p->lock);
    bdm_wake(p);
    struct timespec until;
    clock_gettime(CLOCK_REALTIME, &until);
    until.tv_sec += BDM_CLOSE_MS / 1000;
    /* A bus hangs. The program ends soon, and the thread still uses this memory. */
    if (pthread_timedjoin_np(p->thread, NULL, &until) != 0) {
        pthread_detach(p->thread);
        return;
    }
    bdm_shut(&p->wake);
    pthread_mutex_destroy(&p->lock);
    free(p);
}

/* The first line of `<folder>/<name>/<file>`, or an empty text. */
static void bdm_read_line(const char *folder, const char *name, const char *file, char *text, size_t room) {
    char path[512];
    text[0] = 0;
    if (snprintf(path, sizeof(path), "%s/%s/%s", folder, name, file) >= (int)sizeof(path)) return;
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    if (fd < 0) return;
    ssize_t got = read(fd, text, room - 1);
    close(fd);
    text[got > 0 ? got : 0] = 0;
    text[strcspn(text, "\n")] = 0;
}

/* Whether the PC runs on battery, from a folder like /sys/class/power_supply. */
uint32_t bdm_power_linux_battery_in(const uint8_t *folder, size_t len) {
    char root[256];
    if (len >= sizeof(root)) return 0;
    memcpy(root, folder, len);
    root[len] = 0;
    DIR *all = opendir(root);
    if (all == NULL) return 0;
    int plugged = 0, unplugged = 0, battery = 0, discharging = 0;
    struct dirent *entry;
    while (!plugged && (entry = readdir(all)) != NULL) {
        char type[32], text[32];
        if (entry->d_name[0] == '.') continue;
        /* The battery of a mouse, a keyboard or a headset. */
        bdm_read_line(root, entry->d_name, "scope", text, sizeof(text));
        if (strcmp(text, "Device") == 0) continue;
        bdm_read_line(root, entry->d_name, "type", type, sizeof(type));
        if (strcmp(type, "Battery") == 0) {
            battery = 1;
            bdm_read_line(root, entry->d_name, "status", text, sizeof(text));
            if (strcmp(text, "Discharging") == 0) discharging = 1;
        } else if (strcmp(type, "Mains") == 0 || strcmp(type, "USB") == 0) {
            bdm_read_line(root, entry->d_name, "online", text, sizeof(text));
            if (text[0] == '0') unplugged = 1;
            else if (text[0] != 0) plugged = 1;
        }
    }
    closedir(all);
    return !plugged && battery && (unplugged || discharging);
}

/* The state of a battery can take the firmware some time, and the caller asks several times a second. */
uint32_t bdm_power_linux_on_battery(void) {
    static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
    static int64_t asked;
    static uint32_t answer;
    static const char folder[] = "/sys/class/power_supply";
    pthread_mutex_lock(&lock);
    int64_t now = bdm_now_ms();
    if (asked == 0 || now - asked >= BDM_BATTERY_MS) {
        answer = bdm_power_linux_battery_in((const uint8_t *)folder, sizeof(folder) - 1);
        asked = now;
    }
    uint32_t on = answer;
    pthread_mutex_unlock(&lock);
    return on;
}

/* Returns 1 if /proc/net/route or /proc/net/ipv6_route has a default route with RTF_UP (0x1). */
uint32_t bdm_power_linux_online(void) {
    FILE *f = fopen("/proc/net/route", "r");
    if (f == NULL) return 1u;
    char line[512];
    uint32_t found = 0u;
    /* Skip header */
    if (fgets(line, sizeof(line), f) != NULL) {
        while (fgets(line, sizeof(line), f) != NULL) {
            char iface[64];
            unsigned long dest = 1ul, flags = 0ul;
            if (sscanf(line, "%63s %lx %*x %lx", iface, &dest, &flags) == 3) {
                if (dest == 0ul && (flags & 0x1ul) != 0ul && strcmp(iface, "lo") != 0) {
                    found = 1u;
                    break;
                }
            }
        }
    }
    fclose(f);
    if (found) return 1u;
    f = fopen("/proc/net/ipv6_route", "r");
    if (f == NULL) return 0u;
    while (fgets(line, sizeof(line), f) != NULL) {
        char dest[40], iface[64];
        unsigned int prefix = 128u;
        unsigned long flags = 0ul;
        /* Ignore loopback and RTF_REJECT (0x0200): kernels keep a default ::/0 reject route on lo even offline. */
        if (sscanf(line, "%39s %x %*s %*s %*s %*s %*x %*x %*x %lx %63s", dest, &prefix, &flags, iface) == 4) {
            if (prefix == 0u && (flags & 0x1ul) != 0ul && (flags & 0x0200ul) == 0ul && strcmp(iface, "lo") != 0) {
                found = 1u;
                break;
            }
        }
    }
    fclose(f);
    return found;
}

/* The functions below are for tests. */

uint64_t bdm_power_linux_latest(void) { return bdm_latest; }

uint32_t bdm_power_linux_state(uint64_t power) {
    bdm_power *p = bdm_context(power);
    if (p == NULL) return 0;
    pthread_mutex_lock(&p->lock);
    uint32_t state = p->state;
    pthread_mutex_unlock(&p->lock);
    return state;
}

/* An empty address means that there is no such bus. The texts live as long as the program. */
void bdm_power_linux_test_buses(const uint8_t *system, size_t system_len, const uint8_t *session, size_t session_len) {
    bdm_system_bus = strndup((const char *)system, system_len);
    bdm_session_bus = strndup((const char *)session, session_len);
}

uint32_t bdm_power_linux_fd_count(void) {
    uint32_t count = 0;
    DIR *all = opendir("/proc/self/fd");
    if (all == NULL) return 0;
    while (readdir(all) != NULL) count++;
    closedir(all);
    return count;
}
