#include "bus_linux.h"

#include <poll.h>
#include <stdatomic.h>
#include <stdio.h>
#include <sys/eventfd.h>
#include <wayland-client.h>
#include <xcb/xcb.h>

#define BDM_ASK_MS 3000
#define BDM_CLOSE_MS 5000
#define BDM_PORTAL "org.freedesktop.portal.Desktop"
#define BDM_PORTAL_PATH "/org/freedesktop/portal/desktop"
#define BDM_SETTINGS "org.freedesktop.portal.Settings"

/* What the desktops call their switch for animations, through the portal. */
enum { BDM_REDUCED, BDM_ANIMATIONS, BDM_DURATION, BDM_KEYS };
static const char *const bdm_keys[BDM_KEYS][2] = {
    /* The one for all desktops: 1 asks for less motion. */
    {"org.freedesktop.appearance", "reduced-motion"},
    /* GNOME and those that share its settings. */
    {"org.gnome.desktop.interface", "enable-animations"},
    /* KDE: a factor for every duration, where 0 is "Instant". */
    {"org.kde.kdeglobals.KDE", "AnimationDurationFactor"},
};

typedef struct {
    pthread_t thread;
    int started;
    int stop; /* eventfd */
    const char *address;
    atomic_int reduced;
    /* For the thread only: what each key asks for. */
    int wants[BDM_KEYS];
} bdm_look;

/* The Wayland display that we do not use ourselves, as "WAYLAND_DISPLAY=...", or an empty text. */
static char bdm_other_screen[300];

/* The desktop puts a window on a layer above all others when the window asks for it. */
static atomic_int bdm_has_layers;

const char *bdm_linux_desktop_screen(void) { return bdm_other_screen; }

/* Whether a value of the portal asks for less motion. Older portals pack it into one variant more. */
static int bdm_asks(int key, DBusMessageIter *value) {
    DBusMessageIter inner = *value;
    while (dbus_message_iter_get_arg_type(&inner) == DBUS_TYPE_VARIANT) {
        DBusMessageIter next;
        dbus_message_iter_recurse(&inner, &next);
        inner = next;
    }
    int type = dbus_message_iter_get_arg_type(&inner);
    DBusBasicValue got = {0};
    if (type != DBUS_TYPE_BOOLEAN && type != DBUS_TYPE_UINT32 && type != DBUS_TYPE_INT32 && type != DBUS_TYPE_DOUBLE &&
        type != DBUS_TYPE_STRING) {
        return 0;
    }
    dbus_message_iter_get_basic(&inner, &got);
    if (key == BDM_REDUCED) return type == DBUS_TYPE_UINT32 && got.u32 == 1;
    if (key == BDM_ANIMATIONS) return type == DBUS_TYPE_BOOLEAN && !got.bool_val;
    double factor = type == DBUS_TYPE_STRING ? strtod(got.str, NULL)
                    : type == DBUS_TYPE_DOUBLE ? got.dbl
                    : type == DBUS_TYPE_INT32  ? got.i32
                                               : 1.0;
    return factor <= 0.0 && !(type == DBUS_TYPE_STRING && got.str[0] == 0);
}

static void bdm_look_tell(bdm_look *l) {
    int reduced = 0;
    for (int i = 0; i < BDM_KEYS; i++) reduced |= l->wants[i];
    atomic_store(&l->reduced, reduced);
}

static void bdm_look_read(bdm_look *l, DBusConnection *bus) {
    for (int i = 0; i < BDM_KEYS; i++) {
        DBusMessage *call = dbus_message_new_method_call(BDM_PORTAL, BDM_PORTAL_PATH, BDM_SETTINGS, "Read");
        if (call == NULL) return;
        dbus_message_append_args(call, DBUS_TYPE_STRING, &bdm_keys[i][0], DBUS_TYPE_STRING, &bdm_keys[i][1],
                                 DBUS_TYPE_INVALID);
        DBusMessage *reply = bdm_linux_desktop_ask(bus, call, BDM_ASK_MS, NULL, 0);
        l->wants[i] = 0;
        DBusMessageIter value;
        if (reply != NULL && dbus_message_iter_init(reply, &value)) l->wants[i] = bdm_asks(i, &value);
        if (reply != NULL) dbus_message_unref(reply);
        bdm_look_tell(l);
    }
}

static void bdm_look_changed(bdm_look *l, DBusMessage *message) {
    DBusMessageIter part;
    const char *names[2] = {NULL, NULL};
    if (!dbus_message_iter_init(message, &part)) return;
    for (int i = 0; i < 2; i++) {
        if (dbus_message_iter_get_arg_type(&part) != DBUS_TYPE_STRING) return;
        dbus_message_iter_get_basic(&part, &names[i]);
        dbus_message_iter_next(&part);
    }
    for (int i = 0; i < BDM_KEYS; i++) {
        if (strcmp(names[0], bdm_keys[i][0]) == 0 && strcmp(names[1], bdm_keys[i][1]) == 0) {
            l->wants[i] = bdm_asks(i, &part);
        }
    }
    bdm_look_tell(l);
}

static void *bdm_look_run(void *context) {
    bdm_look *l = context;
    DBusConnection *bus = bdm_linux_desktop_connect(l->address);
    if (bus == NULL) return NULL;
    dbus_bus_add_match(bus, "type='signal',sender='" BDM_PORTAL "',interface='" BDM_SETTINGS "',member='SettingChanged'", NULL);
    bdm_look_read(l, bus);
    int alive = 1;
    while (alive) {
        DBusMessage *message;
        alive = dbus_connection_read_write(bus, 0);
        while ((message = dbus_connection_pop_message(bus)) != NULL) {
            if (dbus_message_is_signal(message, BDM_SETTINGS, "SettingChanged")) bdm_look_changed(l, message);
            dbus_message_unref(message);
        }
        struct pollfd fds[2] = {{l->stop, POLLIN, 0}, {-1, POLLIN, 0}};
        dbus_connection_get_unix_fd(bus, &fds[1].fd);
        if (alive) poll(fds, 2, -1);
        if (fds[0].revents != 0) break;
    }
    bdm_linux_desktop_disconnect(&bus);
    return NULL;
}

enum { BDM_TITLES = 1, BDM_LAYERS = 2 };

static void bdm_global(void *found, struct wl_registry *registry, uint32_t name, const char *what, uint32_t version) {
    (void)registry;
    (void)name;
    (void)version;
    if (strcmp(what, "zxdg_decoration_manager_v1") == 0) *(int *)found |= BDM_TITLES;
    if (strcmp(what, "zwlr_layer_shell_v1") == 0) *(int *)found |= BDM_LAYERS;
}

static void bdm_global_gone(void *found, struct wl_registry *registry, uint32_t name) {
    (void)found;
    (void)registry;
    (void)name;
}

/* What the desktop does for Wayland windows: draws their title bars, which GNOME leaves to each program, and has layers. */
static int bdm_offers(void) {
    static const struct wl_registry_listener listener = {bdm_global, bdm_global_gone};
    struct wl_display *display = wl_display_connect(NULL);
    if (display == NULL) return BDM_TITLES;
    int found = 0;
    struct wl_registry *registry = wl_display_get_registry(display);
    if (registry == NULL || wl_registry_add_listener(registry, &listener, &found) != 0 ||
        wl_display_roundtrip(display) < 0) {
        found = BDM_TITLES;
    }
    if (registry != NULL) wl_registry_destroy(registry);
    wl_display_disconnect(display);
    return found;
}

/* `ui` draws no title bar, so without one from the desktop nobody could move or close the window with the mouse.
   Every such desktop also has X11, where it draws one. */
static void bdm_choose_screen(void) {
    const char *wayland = getenv("WAYLAND_DISPLAY");
    const char *x11 = getenv("DISPLAY");
    /* A socket that somebody hands over works only once. */
    if (getenv("WAYLAND_SOCKET") != NULL) return;
    if (wayland == NULL || wayland[0] == 0) return;
    int offers = bdm_offers();
    if ((offers & BDM_TITLES) != 0 || x11 == NULL || x11[0] == 0) {
        atomic_store(&bdm_has_layers, (offers & BDM_LAYERS) != 0);
        return;
    }
    if (snprintf(bdm_other_screen, sizeof(bdm_other_screen), "WAYLAND_DISPLAY=%s", wayland) >= (int)sizeof(bdm_other_screen)) {
        bdm_other_screen[0] = 0;
        return;
    }
    unsetenv("WAYLAND_DISPLAY");
}

/* Call it before the first window opens and before another thread could read the environment. */
uint64_t bdm_linux_desktop_look_open(void) {
    bdm_look *l = calloc(1, sizeof(*l));
    if (l == NULL) return 0;
    if (bdm_linux_desktop_test_address() == NULL) bdm_choose_screen();
    l->address = bdm_linux_desktop_test_address();
    l->stop = eventfd(0, EFD_CLOEXEC | EFD_NONBLOCK);
    if (l->stop < 0) {
        free(l);
        return 0;
    }
    l->started = bdm_thread(&l->thread, bdm_look_run, l) == 0;
    return (uint64_t)(uintptr_t)l;
}

uint32_t bdm_linux_desktop_look_reduced(uint64_t look) {
    bdm_look *l = (bdm_look *)(uintptr_t)look;
    return l != NULL && atomic_load(&l->reduced) != 0;
}

uint32_t bdm_linux_desktop_look_layers(void) { return atomic_load(&bdm_has_layers) != 0; }

/* Must come last. */
void bdm_linux_desktop_look_close(uint64_t look) {
    bdm_look *l = (bdm_look *)(uintptr_t)look;
    if (l == NULL) return;
    bdm_wake(l->stop);
    /* The portal hangs. The program ends soon, and the thread still uses this memory. */
    if (l->started && !bdm_join(l->thread, BDM_CLOSE_MS)) {
        pthread_detach(l->thread);
        return;
    }
    close(l->stop);
    free(l);
}

/* The functions below are for X11. On Wayland a program cannot do this to its window: the icon comes from the
   .desktop file whose name is the app id, and only the user brings a window to the front. */

static xcb_atom_t bdm_atom(xcb_connection_t *x, const char *name) {
    xcb_intern_atom_reply_t *reply = xcb_intern_atom_reply(x, xcb_intern_atom(x, 0, (uint16_t)strlen(name), name), NULL);
    xcb_atom_t atom = reply != NULL ? reply->atom : XCB_ATOM_NONE;
    free(reply);
    return atom;
}

/* `title` may be NULL. */
static int bdm_is_ours(xcb_connection_t *x, xcb_window_t window, xcb_atom_t pid_name, xcb_atom_t title_name,
                       const char *title) {
    xcb_get_property_reply_t *pid =
        xcb_get_property_reply(x, xcb_get_property(x, 0, window, pid_name, XCB_ATOM_CARDINAL, 0, 1), NULL);
    int ours = pid != NULL && xcb_get_property_value_length(pid) == 4 &&
               *(const uint32_t *)xcb_get_property_value(pid) == (uint32_t)getpid();
    free(pid);
    if (!ours || title == NULL) return ours;
    xcb_get_property_reply_t *name =
        xcb_get_property_reply(x, xcb_get_property(x, 0, window, title_name, XCB_GET_PROPERTY_TYPE_ANY, 0, 1024), NULL);
    ours = name != NULL && (size_t)xcb_get_property_value_length(name) == strlen(title) &&
           memcmp(xcb_get_property_value(name), title, strlen(title)) == 0;
    free(name);
    return ours;
}

/* The caller disconnects. NULL on Wayland and without a screen. */
static xcb_connection_t *bdm_screen(xcb_window_t *root) {
    const char *wayland = getenv("WAYLAND_DISPLAY");
    const char *x11 = getenv("DISPLAY");
    /* A desktop with Wayland would start its X11 server for this. */
    if ((wayland != NULL && wayland[0] != 0) || x11 == NULL || x11[0] == 0) return NULL;
    int number = 0;
    xcb_connection_t *x = xcb_connect(NULL, &number);
    if (xcb_connection_has_error(x)) {
        xcb_disconnect(x);
        return NULL;
    }
    xcb_screen_iterator_t screens = xcb_setup_roots_iterator(xcb_get_setup(x));
    for (; screens.rem > 1 && number > 0; number--) xcb_screen_next(&screens);
    *root = screens.data->root;
    return x;
}

/* Looks at the window and those in it. A window manager puts ours into a frame of its own. */
static xcb_window_t bdm_search(xcb_connection_t *x, xcb_window_t from, xcb_atom_t pid_name, xcb_atom_t title_name,
                               const char *title, int depth) {
    xcb_query_tree_reply_t *tree = xcb_query_tree_reply(x, xcb_query_tree(x, from), NULL);
    if (tree == NULL) return XCB_WINDOW_NONE;
    xcb_window_t *children = xcb_query_tree_children(tree);
    int count = xcb_query_tree_children_length(tree);
    xcb_window_t found = XCB_WINDOW_NONE;
    for (int i = 0; found == XCB_WINDOW_NONE && i < count; i++) {
        if (bdm_is_ours(x, children[i], pid_name, title_name, title)) found = children[i];
        else if (depth > 0) found = bdm_search(x, children[i], pid_name, title_name, title, depth - 1);
    }
    free(tree);
    return found;
}

static xcb_window_t bdm_find(xcb_connection_t *x, xcb_window_t root, const char *title) {
    return bdm_search(x, root, bdm_atom(x, "_NET_WM_PID"), bdm_atom(x, "_NET_WM_NAME"), title, 2);
}

uint32_t bdm_linux_desktop_x11_window(const char *title) {
    xcb_window_t root = XCB_WINDOW_NONE;
    xcb_connection_t *x = bdm_screen(&root);
    if (x == NULL) return 0;
    xcb_window_t window = bdm_find(x, root, title);
    xcb_disconnect(x);
    return window;
}

/* Asks the window manager to put `window` in front, with the keyboard. */
static void bdm_to_front(xcb_connection_t *x, xcb_window_t root, xcb_window_t window) {
    xcb_client_message_event_t ask = {0};
    ask.response_type = XCB_CLIENT_MESSAGE;
    ask.format = 32;
    ask.window = window;
    ask.type = bdm_atom(x, "_NET_ACTIVE_WINDOW");
    /* 2 is a request of the user, who has just clicked in the browser, on the tray or in a menu. With 1, the
       window manager would compare times that we do not know and only let the window blink. */
    ask.data.data32[0] = 2;
    xcb_send_event(x, 0, root, XCB_EVENT_MASK_SUBSTRUCTURE_NOTIFY | XCB_EVENT_MASK_SUBSTRUCTURE_REDIRECT, (const char *)&ask);
    /* The answer to any question shows that the server has the request. */
    free(xcb_get_input_focus_reply(x, xcb_get_input_focus(x), NULL));
}

/* The window with the keyboard, of any program. */
static xcb_window_t bdm_front(xcb_connection_t *x, xcb_window_t root) {
    xcb_get_property_reply_t *got = xcb_get_property_reply(
        x, xcb_get_property(x, 0, root, bdm_atom(x, "_NET_ACTIVE_WINDOW"), XCB_ATOM_WINDOW, 0, 1), NULL);
    xcb_window_t window = got != NULL && xcb_get_property_value_length(got) == 4
                              ? *(const xcb_window_t *)xcb_get_property_value(got) : XCB_WINDOW_NONE;
    free(got);
    return window;
}

/* Answers 0 when it is the one with this title. */
uint64_t bdm_linux_desktop_front(const uint8_t *title, size_t len) {
    char *text = NULL;
    xcb_window_t root = XCB_WINDOW_NONE;
    if (!bdm_text(title, len, &text)) return 0;
    xcb_connection_t *x = bdm_screen(&root);
    xcb_window_t front = x == NULL ? XCB_WINDOW_NONE : bdm_front(x, root);
    if (front != XCB_WINDOW_NONE && front == bdm_find(x, root, text)) front = XCB_WINDOW_NONE;
    free(text);
    if (x != NULL) xcb_disconnect(x);
    return front;
}

/* Most window managers do this by themselves when a window closes, but some take the next one of the same program. */
uint32_t bdm_linux_desktop_give_front(const uint8_t *title, size_t len, uint64_t window) {
    char *text = NULL;
    xcb_window_t root = XCB_WINDOW_NONE;
    if (window == 0 || window > UINT32_MAX || !bdm_text(title, len, &text)) return 0;
    xcb_connection_t *x = bdm_screen(&root);
    xcb_window_t ours = x == NULL ? XCB_WINDOW_NONE : bdm_find(x, root, text);
    free(text);
    uint32_t given = 0;
    if (ours != XCB_WINDOW_NONE && bdm_front(x, root) == ours) {
        /* The other program can be gone by now. */
        xcb_get_window_attributes_reply_t *there =
            xcb_get_window_attributes_reply(x, xcb_get_window_attributes(x, (xcb_window_t)window), NULL);
        given = there != NULL && there->map_state != XCB_MAP_STATE_UNMAPPED;
        free(there);
    }
    if (given) bdm_to_front(x, root, (xcb_window_t)window);
    if (x != NULL) xcb_disconnect(x);
    return given;
}

/* Restores our window when it is minimized and puts it in front. A hidden one has to be shown by `ui` first. */
uint32_t bdm_linux_desktop_show_window(const uint8_t *title, size_t len) {
    char *text = NULL;
    xcb_window_t root = XCB_WINDOW_NONE;
    if (!bdm_text(title, len, &text)) return 0;
    xcb_connection_t *x = bdm_screen(&root);
    xcb_window_t window = x == NULL ? XCB_WINDOW_NONE : bdm_find(x, root, text);
    free(text);
    if (window != XCB_WINDOW_NONE) bdm_to_front(x, root, window);
    if (x != NULL) xcb_disconnect(x);
    return window != XCB_WINDOW_NONE;
}

uint32_t bdm_linux_desktop_show_icon(const uint8_t *title, size_t len) {
    char *text = NULL;
    xcb_window_t root = XCB_WINDOW_NONE;
    if (!bdm_text(title, len, &text)) return 0;
    xcb_connection_t *x = bdm_screen(&root);
    xcb_window_t window = x == NULL ? XCB_WINDOW_NONE : bdm_find(x, root, text);
    free(text);
    if (window != XCB_WINDOW_NONE) {
        xcb_atom_t name = bdm_atom(x, "_NET_WM_ICON");
        uint8_t mode = XCB_PROP_MODE_REPLACE;
        for (size_t i = 0; i < bdm_linux_desktop_icon_count; i++) {
            const bdm_picture *icon = &bdm_linux_desktop_icons[i];
            uint32_t size[2] = {(uint32_t)icon->size, (uint32_t)icon->size};
            xcb_change_property(x, mode, window, name, XCB_ATOM_CARDINAL, 32, 2, size);
            mode = XCB_PROP_MODE_APPEND;
            xcb_change_property(x, mode, window, name, XCB_ATOM_CARDINAL, 32, size[0] * size[0], icon->pixels);
        }
        free(xcb_get_input_focus_reply(x, xcb_get_input_focus(x), NULL));
    }
    if (x != NULL) xcb_disconnect(x);
    return window != XCB_WINDOW_NONE;
}

static int bdm_has_value(xcb_connection_t *x, xcb_window_t window, const char *property, uint32_t wanted, int only_first,
                         int *there) {
    xcb_get_property_reply_t *got = xcb_get_property_reply(
        x, xcb_get_property(x, 0, window, bdm_atom(x, property), XCB_GET_PROPERTY_TYPE_ANY, 0, 64), NULL);
    if (got == NULL) return 0;
    *there = 1;
    int count = got->format == 32 ? xcb_get_property_value_length(got) / 4 : 0;
    if (only_first && count > 1) count = 1;
    int found = 0;
    for (int i = 0; i < count; i++) found |= ((const uint32_t *)xcb_get_property_value(got))[i] == wanted;
    free(got);
    return found;
}

/* The app asks four times a second, so the connection and the window are kept. */
uint32_t bdm_linux_desktop_is_minimized(const uint8_t *title, size_t len) {
    static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
    static xcb_connection_t *x;
    static xcb_window_t window;
    static xcb_window_t root;
    static char *cached_title;
    pthread_mutex_lock(&lock);
    if (x != NULL && xcb_connection_has_error(x)) {
        xcb_disconnect(x);
        x = NULL;
    }
    if (x == NULL) {
        window = XCB_WINDOW_NONE;
        x = bdm_screen(&root);
    }
    char *text = NULL;
    if (bdm_text(title, len, &text)) {
        if (cached_title == NULL || strcmp(cached_title, text) != 0) {
            free(cached_title);
            cached_title = strdup(text);
            window = XCB_WINDOW_NONE;
        }
        if (x != NULL && window == XCB_WINDOW_NONE) window = bdm_find(x, root, text);
    }
    free(text);
    uint32_t minimized = 0;
    if (window != XCB_WINDOW_NONE) {
        int there = 0;
        /* 3 is the iconic state of the ICCCM. The hidden state is the one of today, and some set only one of them. */
        minimized = bdm_has_value(x, window, "WM_STATE", 3, 1, &there) ||
                    bdm_has_value(x, window, "_NET_WM_STATE", bdm_atom(x, "_NET_WM_STATE_HIDDEN"), 0, &there);
        if (!there) window = XCB_WINDOW_NONE;
    }
    pthread_mutex_unlock(&lock);
    return minimized;
}

/* The window manager has already taken a minimized window off the screen, so it does not notice when `ui` does the same,
   and would keep an entry for it. The ICCCM has this message for that. */
void bdm_linux_desktop_withdraw(const uint8_t *title, size_t len) {
    if (!bdm_linux_desktop_is_minimized(title, len)) return;
    char *text = NULL;
    xcb_window_t root = XCB_WINDOW_NONE;
    if (!bdm_text(title, len, &text)) return;
    xcb_connection_t *x = bdm_screen(&root);
    xcb_window_t window = x == NULL ? XCB_WINDOW_NONE : bdm_find(x, root, text);
    free(text);
    if (window != XCB_WINDOW_NONE) {
        /* Every event is sent as 32 bytes. */
        union { xcb_unmap_notify_event_t event; char bytes[32]; } gone;
        memset(&gone, 0, sizeof(gone));
        gone.event.response_type = XCB_UNMAP_NOTIFY;
        gone.event.event = root;
        gone.event.window = window;
        xcb_send_event(x, 0, root, XCB_EVENT_MASK_SUBSTRUCTURE_NOTIFY | XCB_EVENT_MASK_SUBSTRUCTURE_REDIRECT, gone.bytes);
        free(xcb_get_input_focus_reply(x, xcb_get_input_focus(x), NULL));
    }
    if (x != NULL) xcb_disconnect(x);
}
