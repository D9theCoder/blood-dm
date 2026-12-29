#include "bus_linux.h"

#include <poll.h>
#include <stdio.h>
#include <sys/eventfd.h>

#define BDM_EVENTS 16u
#define BDM_SAID 8u
#define BDM_ASK_MS 3000
#define BDM_CLOSE_MS 5000
/* A service that does not answer now may do so later. */
#define BDM_RETRY_MS 30000

#define BDM_WATCHER "org.kde.StatusNotifierWatcher"
#define BDM_WATCHER_PATH "/StatusNotifierWatcher"
#define BDM_ITEM "org.kde.StatusNotifierItem"
#define BDM_ITEM_PATH "/StatusNotifierItem"
#define BDM_MENU "com.canonical.dbusmenu"
#define BDM_MENU_PATH "/MenuBar"
#define BDM_NOTES "org.freedesktop.Notifications"
#define BDM_NOTES_PATH "/org/freedesktop/Notifications"
#define BDM_PROPERTIES "org.freedesktop.DBus.Properties"

/* The same numbers as in desktop.blood. They are also the ids in the menu, and 5 and 6 are its lines. */
enum { BDM_OPEN = 1, BDM_PAUSE = 2, BDM_RESUME = 3, BDM_QUIT = 4, BDM_LINE = 5, BDM_LINE_2 = 6, BDM_YES = 7, BDM_LOOK = 8 };
enum { BDM_CAN_PAUSE = 1, BDM_CAN_RESUME = 2 };

typedef struct {
    pthread_mutex_t lock;
    pthread_t thread;
    int started;
    int wake; /* eventfd */
    int closing;
    int changed; /* `tip` or `offers` */
    uint32_t offers;
    uint32_t there;
    uint32_t count;
    uint32_t events[BDM_EVENTS];
    char *tip;
    /* The next notification. */
    char *title;
    char *text;
    /* The question that `ask` left for the thread, and whether `unask` took the last one back. */
    char *ask_title;
    char *ask_text;
    char *ask_yes;
    int unasked;
    /* What `progress` said last: `state` as in desktop.blood, and whether the thread has told the desktop. */
    uint32_t state;
    uint32_t permille;
    int moved;
    const char *address;
    /* For the thread only. */
    DBusConnection *bus;
    char name[64];
    uint32_t revision;
    uint32_t menu; /* the offers that the desktop knows */
    int marks;     /* whether notifications take markup: -1 when nobody has asked yet */
    uint32_t said[BDM_SAID];
    uint32_t said_count;
    uint32_t asked; /* the notification with the question */
} bdm_tray;

static bdm_tray *bdm_tray_of(uint64_t tray) { return (bdm_tray *)(uintptr_t)tray; }

static void bdm_tray_push(bdm_tray *t, uint32_t event) {
    pthread_mutex_lock(&t->lock);
    if (t->count < BDM_EVENTS) t->events[t->count++] = event;
    pthread_mutex_unlock(&t->lock);
}

static uint32_t bdm_tray_offers(bdm_tray *t) {
    pthread_mutex_lock(&t->lock);
    uint32_t offers = t->offers;
    pthread_mutex_unlock(&t->lock);
    return offers;
}

static void bdm_send(bdm_tray *t, DBusMessage *message) {
    if (message == NULL) return;
    dbus_connection_send(t->bus, message, NULL);
    dbus_message_unref(message);
}

/* The pictures as a(iiay): the bytes of a pixel are alpha, red, green, blue. */
static void bdm_add_pictures(DBusMessageIter *to, int any) {
    DBusMessageIter list;
    dbus_message_iter_open_container(to, DBUS_TYPE_ARRAY, "(iiay)", &list);
    for (size_t i = 0; any && i < bdm_linux_desktop_icon_count; i++) {
        const bdm_picture *icon = &bdm_linux_desktop_icons[i];
        /* No tray is that large. */
        if (icon->size > 64) continue;
        int count = icon->size * icon->size;
        uint8_t *bytes = malloc((size_t)count * 4);
        if (bytes == NULL) continue;
        for (int at = 0; at < count * 4; at++) bytes[at] = (uint8_t)(icon->pixels[at / 4] >> (24 - at % 4 * 8));
        DBusMessageIter one, data;
        dbus_int32_t size = icon->size;
        dbus_message_iter_open_container(&list, DBUS_TYPE_STRUCT, NULL, &one);
        dbus_message_iter_append_basic(&one, DBUS_TYPE_INT32, &size);
        dbus_message_iter_append_basic(&one, DBUS_TYPE_INT32, &size);
        dbus_message_iter_open_container(&one, DBUS_TYPE_ARRAY, "y", &data);
        dbus_message_iter_append_fixed_array(&data, DBUS_TYPE_BYTE, &bytes, count * 4);
        dbus_message_iter_close_container(&one, &data);
        dbus_message_iter_close_container(&list, &one);
        free(bytes);
    }
    dbus_message_iter_close_container(to, &list);
}

/* The icon is a set of pictures and no name, so it needs no icon theme that knows us. */
static const char *const bdm_item_names[] = {"Category", "Id", "Title", "Status", "WindowId", "IconName", "IconPixmap",
                                             "OverlayIconName", "AttentionIconName", "ToolTip", "ItemIsMenu", "Menu"};

/* Adds the variant of one property of the icon. Answers 0 for an unknown one. */
static int bdm_add_item(bdm_tray *t, DBusMessageIter *to, const char *name) {
    const char *text = NULL;
    const char *path = BDM_MENU_PATH;
    dbus_bool_t no = FALSE;
    dbus_int32_t none = 0;
    DBusMessageIter box, tip;
    if (strcmp(name, "Category") == 0) text = "ApplicationStatus";
    if (strcmp(name, "Id") == 0 || strcmp(name, "Title") == 0) text = "blood-dm";
    if (strcmp(name, "Status") == 0) text = "Active";
    if (strcmp(name, "IconName") == 0 || strcmp(name, "OverlayIconName") == 0 || strcmp(name, "AttentionIconName") == 0) text = "";
    if (text != NULL) {
        bdm_add_variant(to, DBUS_TYPE_STRING, &text);
    } else if (strcmp(name, "WindowId") == 0) {
        bdm_add_variant(to, DBUS_TYPE_INT32, &none);
    } else if (strcmp(name, "ItemIsMenu") == 0) {
        bdm_add_variant(to, DBUS_TYPE_BOOLEAN, &no);
    } else if (strcmp(name, "Menu") == 0) {
        bdm_add_variant(to, DBUS_TYPE_OBJECT_PATH, &path);
    } else if (strcmp(name, "IconPixmap") == 0) {
        dbus_message_iter_open_container(to, DBUS_TYPE_VARIANT, "a(iiay)", &box);
        bdm_add_pictures(&box, 1);
        dbus_message_iter_close_container(to, &box);
    } else if (strcmp(name, "ToolTip") == 0) {
        const char *empty = "";
        dbus_message_iter_open_container(to, DBUS_TYPE_VARIANT, "(sa(iiay)ss)", &box);
        dbus_message_iter_open_container(&box, DBUS_TYPE_STRUCT, NULL, &tip);
        dbus_message_iter_append_basic(&tip, DBUS_TYPE_STRING, &empty);
        bdm_add_pictures(&tip, 0);
        pthread_mutex_lock(&t->lock);
        const char *words = t->tip != NULL ? t->tip : "blood-dm";
        dbus_message_iter_append_basic(&tip, DBUS_TYPE_STRING, &words);
        pthread_mutex_unlock(&t->lock);
        dbus_message_iter_append_basic(&tip, DBUS_TYPE_STRING, &empty);
        dbus_message_iter_close_container(&box, &tip);
        dbus_message_iter_close_container(to, &box);
    } else {
        return 0;
    }
    return 1;
}

static const char *const bdm_menu_names[] = {"Version", "TextDirection", "Status"};

static int bdm_add_menu(DBusMessageIter *to, const char *name) {
    const char *text = strcmp(name, "TextDirection") == 0 ? "ltr" : strcmp(name, "Status") == 0 ? "normal" : NULL;
    dbus_uint32_t version = 3;
    if (text != NULL) bdm_add_variant(to, DBUS_TYPE_STRING, &text);
    else if (strcmp(name, "Version") == 0) bdm_add_variant(to, DBUS_TYPE_UINT32, &version);
    else return 0;
    return 1;
}

static const char *bdm_label(int32_t id) {
    switch (id) {
        case BDM_OPEN: return "_Open blood-dm";
        case BDM_PAUSE: return "_Pause all";
        case BDM_RESUME: return "_Resume all";
        case BDM_QUIT: return "_Quit";
        default: return NULL;
    }
}

/* The dictionary of one entry of the menu. 0 is the menu itself. */
static void bdm_add_choice(DBusMessageIter *to, int32_t id) {
    DBusMessageIter all;
    const char *label = bdm_label(id);
    const char *kind = "separator";
    const char *folder = "submenu";
    dbus_message_iter_open_container(to, DBUS_TYPE_ARRAY, "{sv}", &all);
    if (id == 0) bdm_add_entry(&all, "children-display", DBUS_TYPE_STRING, &folder);
    else if (label != NULL) bdm_add_entry(&all, "label", DBUS_TYPE_STRING, &label);
    else bdm_add_entry(&all, "type", DBUS_TYPE_STRING, &kind);
    dbus_message_iter_close_container(to, &all);
}

/* The ids in their order. Answers how many. */
static int bdm_choices(uint32_t offers, int32_t *ids) {
    int count = 0;
    ids[count++] = BDM_OPEN;
    ids[count++] = BDM_LINE;
    if (offers & BDM_CAN_PAUSE) ids[count++] = BDM_PAUSE;
    if (offers & BDM_CAN_RESUME) ids[count++] = BDM_RESUME;
    if (offers != 0) ids[count++] = BDM_LINE_2;
    ids[count++] = BDM_QUIT;
    return count;
}

/* One entry with those inside of it, as (ia{sv}av). */
static void bdm_add_layout(DBusMessageIter *to, int32_t id, uint32_t offers, int depth) {
    DBusMessageIter one, inside;
    int32_t ids[8];
    dbus_message_iter_open_container(to, DBUS_TYPE_STRUCT, NULL, &one);
    dbus_message_iter_append_basic(&one, DBUS_TYPE_INT32, &id);
    bdm_add_choice(&one, id);
    dbus_message_iter_open_container(&one, DBUS_TYPE_ARRAY, "v", &inside);
    int count = id == 0 && depth != 0 ? bdm_choices(offers, ids) : 0;
    for (int i = 0; i < count; i++) {
        DBusMessageIter box;
        dbus_message_iter_open_container(&inside, DBUS_TYPE_VARIANT, "(ia{sv}av)", &box);
        bdm_add_layout(&box, ids[i], offers, 0);
        dbus_message_iter_close_container(&inside, &box);
    }
    dbus_message_iter_close_container(&one, &inside);
    dbus_message_iter_close_container(to, &one);
}

static const char bdm_item_xml[] =
    "<!DOCTYPE node PUBLIC \"-//freedesktop//DTD D-BUS Object Introspection 1.0//EN\" "
    "\"http://www.freedesktop.org/standards/dbus/1.0/introspect.dtd\"><node><interface name=\"" BDM_ITEM "\">"
    "<property name=\"Category\" type=\"s\" access=\"read\"/><property name=\"Id\" type=\"s\" access=\"read\"/>"
    "<property name=\"Title\" type=\"s\" access=\"read\"/><property name=\"Status\" type=\"s\" access=\"read\"/>"
    "<property name=\"WindowId\" type=\"i\" access=\"read\"/><property name=\"IconName\" type=\"s\" access=\"read\"/>"
    "<property name=\"IconPixmap\" type=\"a(iiay)\" access=\"read\"/>"
    "<property name=\"OverlayIconName\" type=\"s\" access=\"read\"/>"
    "<property name=\"AttentionIconName\" type=\"s\" access=\"read\"/>"
    "<property name=\"ToolTip\" type=\"(sa(iiay)ss)\" access=\"read\"/>"
    "<property name=\"ItemIsMenu\" type=\"b\" access=\"read\"/><property name=\"Menu\" type=\"o\" access=\"read\"/>"
    "<method name=\"Activate\"><arg type=\"i\" direction=\"in\"/><arg type=\"i\" direction=\"in\"/></method>"
    "<method name=\"SecondaryActivate\"><arg type=\"i\" direction=\"in\"/><arg type=\"i\" direction=\"in\"/></method>"
    "<method name=\"ContextMenu\"><arg type=\"i\" direction=\"in\"/><arg type=\"i\" direction=\"in\"/></method>"
    "<method name=\"Scroll\"><arg type=\"i\" direction=\"in\"/><arg type=\"s\" direction=\"in\"/></method>"
    "<signal name=\"NewToolTip\"/></interface><interface name=\"" BDM_PROPERTIES "\"/></node>";

static const char bdm_menu_xml[] =
    "<!DOCTYPE node PUBLIC \"-//freedesktop//DTD D-BUS Object Introspection 1.0//EN\" "
    "\"http://www.freedesktop.org/standards/dbus/1.0/introspect.dtd\"><node><interface name=\"" BDM_MENU "\">"
    "<property name=\"Version\" type=\"u\" access=\"read\"/><property name=\"TextDirection\" type=\"s\" access=\"read\"/>"
    "<property name=\"Status\" type=\"s\" access=\"read\"/>"
    "<method name=\"GetLayout\"><arg type=\"i\" direction=\"in\"/><arg type=\"i\" direction=\"in\"/>"
    "<arg type=\"as\" direction=\"in\"/><arg type=\"u\" direction=\"out\"/><arg type=\"(ia{sv}av)\" direction=\"out\"/></method>"
    "<method name=\"GetGroupProperties\"><arg type=\"ai\" direction=\"in\"/><arg type=\"as\" direction=\"in\"/>"
    "<arg type=\"a(ia{sv})\" direction=\"out\"/></method>"
    "<method name=\"GetProperty\"><arg type=\"i\" direction=\"in\"/><arg type=\"s\" direction=\"in\"/><arg type=\"v\" direction=\"out\"/></method>"
    "<method name=\"Event\"><arg type=\"i\" direction=\"in\"/><arg type=\"s\" direction=\"in\"/><arg type=\"v\" direction=\"in\"/>"
    "<arg type=\"u\" direction=\"in\"/></method>"
    "<method name=\"EventGroup\"><arg type=\"a(isvu)\" direction=\"in\"/><arg type=\"ai\" direction=\"out\"/></method>"
    "<method name=\"AboutToShow\"><arg type=\"i\" direction=\"in\"/><arg type=\"b\" direction=\"out\"/></method>"
    "<method name=\"AboutToShowGroup\"><arg type=\"ai\" direction=\"in\"/><arg type=\"ai\" direction=\"out\"/>"
    "<arg type=\"ai\" direction=\"out\"/></method>"
    "<signal name=\"LayoutUpdated\"><arg type=\"u\"/><arg type=\"i\"/></signal></interface>"
    "<interface name=\"" BDM_PROPERTIES "\"/></node>";

/* A choice in the menu, as (isvu) in `from`. */
static void bdm_chosen(bdm_tray *t, DBusMessageIter *from) {
    int32_t id = 0;
    const char *what = "";
    if (dbus_message_iter_get_arg_type(from) != DBUS_TYPE_INT32) return;
    dbus_message_iter_get_basic(from, &id);
    if (!dbus_message_iter_next(from) || dbus_message_iter_get_arg_type(from) != DBUS_TYPE_STRING) return;
    dbus_message_iter_get_basic(from, &what);
    if (strcmp(what, "clicked") == 0 && id >= BDM_OPEN && id <= BDM_QUIT) bdm_tray_push(t, (uint32_t)id);
}

/* Fills the answer to one call for the menu. Answers 0 for an unknown one. */
static int bdm_answer_menu(bdm_tray *t, DBusMessage *call, DBusMessage *reply) {
    const char *name = dbus_message_get_member(call);
    DBusMessageIter in, out, list;
    int any = dbus_message_iter_init(call, &in);
    dbus_message_iter_init_append(reply, &out);
    dbus_bool_t no = FALSE;
    if (strcmp(name, "GetLayout") == 0) {
        int32_t id = 0, depth = -1;
        if (any && dbus_message_iter_get_arg_type(&in) == DBUS_TYPE_INT32) dbus_message_iter_get_basic(&in, &id);
        if (any && dbus_message_iter_next(&in) && dbus_message_iter_get_arg_type(&in) == DBUS_TYPE_INT32) {
            dbus_message_iter_get_basic(&in, &depth);
        }
        dbus_message_iter_append_basic(&out, DBUS_TYPE_UINT32, &t->revision);
        bdm_add_layout(&out, id, t->menu, depth);
    } else if (strcmp(name, "GetGroupProperties") == 0) {
        int32_t ids[8];
        int count = bdm_choices(t->menu, ids);
        dbus_message_iter_open_container(&out, DBUS_TYPE_ARRAY, "(ia{sv})", &list);
        for (int i = 0; i < count; i++) {
            DBusMessageIter one;
            dbus_message_iter_open_container(&list, DBUS_TYPE_STRUCT, NULL, &one);
            dbus_message_iter_append_basic(&one, DBUS_TYPE_INT32, &ids[i]);
            bdm_add_choice(&one, ids[i]);
            dbus_message_iter_close_container(&list, &one);
        }
        dbus_message_iter_close_container(&out, &list);
    } else if (strcmp(name, "GetProperty") == 0) {
        int32_t id = 0;
        const char *key = "";
        if (!dbus_message_get_args(call, NULL, DBUS_TYPE_INT32, &id, DBUS_TYPE_STRING, &key, DBUS_TYPE_INVALID)) return 0;
        const char *label = strcmp(key, "label") == 0 ? bdm_label(id) : NULL;
        const char *value = label != NULL ? label : "";
        bdm_add_variant(&out, DBUS_TYPE_STRING, &value);
    } else if (strcmp(name, "Event") == 0) {
        if (any) bdm_chosen(t, &in);
    } else if (strcmp(name, "EventGroup") == 0) {
        if (any && dbus_message_iter_get_arg_type(&in) == DBUS_TYPE_ARRAY) {
            DBusMessageIter events;
            dbus_message_iter_recurse(&in, &events);
            for (; dbus_message_iter_get_arg_type(&events) == DBUS_TYPE_STRUCT; dbus_message_iter_next(&events)) {
                DBusMessageIter one;
                dbus_message_iter_recurse(&events, &one);
                bdm_chosen(t, &one);
            }
        }
        dbus_message_iter_open_container(&out, DBUS_TYPE_ARRAY, "i", &list);
        dbus_message_iter_close_container(&out, &list);
    } else if (strcmp(name, "AboutToShow") == 0) {
        dbus_message_iter_append_basic(&out, DBUS_TYPE_BOOLEAN, &no);
    } else if (strcmp(name, "AboutToShowGroup") == 0) {
        for (int i = 0; i < 2; i++) {
            dbus_message_iter_open_container(&out, DBUS_TYPE_ARRAY, "i", &list);
            dbus_message_iter_close_container(&out, &list);
        }
    } else {
        return 0;
    }
    return 1;
}

static int bdm_answer_item(bdm_tray *t, DBusMessage *call) {
    const char *name = dbus_message_get_member(call);
    if (strcmp(name, "Activate") == 0) bdm_tray_push(t, BDM_OPEN);
    /* The desktop shows our menu by itself, and the wheel has nothing to do. */
    else if (strcmp(name, "SecondaryActivate") != 0 && strcmp(name, "ContextMenu") != 0 && strcmp(name, "Scroll") != 0) return 0;
    return 1;
}

static int bdm_answer_properties(bdm_tray *t, DBusMessage *call, DBusMessage *reply, int menu) {
    const char *name = dbus_message_get_member(call);
    const char *interface = "", *key = "";
    DBusMessageIter out, all;
    dbus_message_iter_init_append(reply, &out);
    if (strcmp(name, "Get") == 0) {
        if (!dbus_message_get_args(call, NULL, DBUS_TYPE_STRING, &interface, DBUS_TYPE_STRING, &key, DBUS_TYPE_INVALID)) return 0;
        return menu ? bdm_add_menu(&out, key) : bdm_add_item(t, &out, key);
    }
    if (strcmp(name, "GetAll") != 0) return 0;
    size_t count = menu ? sizeof(bdm_menu_names) / sizeof(char *) : sizeof(bdm_item_names) / sizeof(char *);
    dbus_message_iter_open_container(&out, DBUS_TYPE_ARRAY, "{sv}", &all);
    for (size_t i = 0; i < count; i++) {
        DBusMessageIter entry;
        const char *one = menu ? bdm_menu_names[i] : bdm_item_names[i];
        dbus_message_iter_open_container(&all, DBUS_TYPE_DICT_ENTRY, NULL, &entry);
        dbus_message_iter_append_basic(&entry, DBUS_TYPE_STRING, &one);
        if (menu) bdm_add_menu(&entry, one);
        else bdm_add_item(t, &entry, one);
        dbus_message_iter_close_container(&all, &entry);
    }
    dbus_message_iter_close_container(&out, &all);
    return 1;
}

static void bdm_answer(bdm_tray *t, DBusMessage *call) {
    const char *path = dbus_message_get_path(call);
    const char *interface = dbus_message_get_interface(call);
    if (path == NULL) return;
    int menu = strcmp(path, BDM_MENU_PATH) == 0;
    int item = strcmp(path, BDM_ITEM_PATH) == 0;
    DBusMessage *reply = dbus_message_new_method_return(call);
    if (reply == NULL) return;
    int known = 0;
    if ((menu || item) && interface != NULL) {
        if (strcmp(interface, BDM_PROPERTIES) == 0) known = bdm_answer_properties(t, call, reply, menu);
        else if (dbus_message_is_method_call(call, "org.freedesktop.DBus.Introspectable", "Introspect")) {
            const char *xml = menu ? bdm_menu_xml : bdm_item_xml;
            known = dbus_message_append_args(reply, DBUS_TYPE_STRING, &xml, DBUS_TYPE_INVALID) != FALSE;
        } else if (menu && strcmp(interface, BDM_MENU) == 0) known = bdm_answer_menu(t, call, reply);
        else if (item && strcmp(interface, BDM_ITEM) == 0) known = bdm_answer_item(t, call);
    }
    if (!known) {
        dbus_message_unref(reply);
        reply = dbus_message_new_error(call, DBUS_ERROR_UNKNOWN_METHOD, "blood-dm has no such method");
    }
    if (dbus_message_get_no_reply(call)) {
        if (reply != NULL) dbus_message_unref(reply);
    } else {
        bdm_send(t, reply);
    }
}

static void bdm_set_there(bdm_tray *t, uint32_t there) {
    pthread_mutex_lock(&t->lock);
    t->there = there;
    pthread_mutex_unlock(&t->lock);
}

/* Whether somebody shows the icons that the watcher knows. */
static int bdm_is_shown(bdm_tray *t) {
    const char *interface = BDM_WATCHER, *key = "IsStatusNotifierHostRegistered";
    DBusMessage *call = dbus_message_new_method_call(BDM_WATCHER, BDM_WATCHER_PATH, BDM_PROPERTIES, "Get");
    if (call != NULL) dbus_message_append_args(call, DBUS_TYPE_STRING, &interface, DBUS_TYPE_STRING, &key, DBUS_TYPE_INVALID);
    DBusMessage *reply = bdm_linux_desktop_ask(t->bus, call, BDM_ASK_MS, NULL, 0);
    dbus_bool_t shown = FALSE;
    DBusMessageIter box, value;
    if (reply != NULL && dbus_message_iter_init(reply, &box) && dbus_message_iter_get_arg_type(&box) == DBUS_TYPE_VARIANT) {
        dbus_message_iter_recurse(&box, &value);
        if (dbus_message_iter_get_arg_type(&value) == DBUS_TYPE_BOOLEAN) dbus_message_iter_get_basic(&value, &shown);
    }
    if (reply != NULL) dbus_message_unref(reply);
    return shown != FALSE;
}

/* Gives the icon to the desktop. */
static int bdm_register(bdm_tray *t) {
    const char *name = t->name;
    DBusMessage *call = dbus_message_new_method_call(BDM_WATCHER, BDM_WATCHER_PATH, BDM_WATCHER, "RegisterStatusNotifierItem");
    if (call != NULL) {
        dbus_message_set_auto_start(call, FALSE);
        dbus_message_append_args(call, DBUS_TYPE_STRING, &name, DBUS_TYPE_INVALID);
    }
    DBusMessage *reply = bdm_linux_desktop_ask(t->bus, call, BDM_ASK_MS, NULL, 0);
    int known = reply != NULL;
    if (known) dbus_message_unref(reply);
    bdm_set_there(t, known && bdm_is_shown(t));
    return known;
}

/* What notifications of a server with markup may not hold as it is. The caller frees the result. */
static char *bdm_escaped(const char *text) {
    char *out = malloc(strlen(text) * 5 + 1);
    char *at = out;
    if (out == NULL) return NULL;
    for (; *text != 0; text++) {
        if (*text == '&') at = stpcpy(at, "&amp;");
        else if (*text == '<') at = stpcpy(at, "&lt;");
        else if (*text == '>') at = stpcpy(at, "&gt;");
        else *at++ = *text;
    }
    *at = 0;
    return out;
}

static int bdm_takes_marks(bdm_tray *t) {
    DBusMessage *reply = bdm_linux_desktop_ask(
        t->bus, dbus_message_new_method_call(BDM_NOTES, BDM_NOTES_PATH, BDM_NOTES, "GetCapabilities"), BDM_ASK_MS, NULL, 0);
    char **all = NULL;
    int count = 0, marks = 0;
    if (reply != NULL && dbus_message_get_args(reply, NULL, DBUS_TYPE_ARRAY, DBUS_TYPE_STRING, &all, &count, DBUS_TYPE_INVALID)) {
        for (int i = 0; i < count; i++) marks |= strcmp(all[i], "body-markup") == 0;
        dbus_free_string_array(all);
    }
    if (reply != NULL) dbus_message_unref(reply);
    return marks;
}

/* The icon as the hint "image-data", (iiibiiay) with the bytes red, green, blue, alpha. */
static void bdm_add_image(DBusMessageIter *hints) {
    const bdm_picture *icon = NULL;
    for (size_t i = 0; i < bdm_linux_desktop_icon_count; i++) {
        if (bdm_linux_desktop_icons[i].size == 64) icon = &bdm_linux_desktop_icons[i];
    }
    if (icon == NULL) return;
    int count = icon->size * icon->size * 4;
    uint8_t *bytes = malloc((size_t)count);
    if (bytes == NULL) return;
    for (int i = 0; i < count; i++) bytes[i] = (uint8_t)(icon->pixels[i / 4] >> (i % 4 == 3 ? 24 : 16 - i % 4 * 8));
    const char *key = "image-data";
    dbus_int32_t size = icon->size, row = icon->size * 4, bits = 8, channels = 4;
    dbus_bool_t alpha = TRUE;
    DBusMessageIter entry, box, image, data;
    dbus_message_iter_open_container(hints, DBUS_TYPE_DICT_ENTRY, NULL, &entry);
    dbus_message_iter_append_basic(&entry, DBUS_TYPE_STRING, &key);
    dbus_message_iter_open_container(&entry, DBUS_TYPE_VARIANT, "(iiibiiay)", &box);
    dbus_message_iter_open_container(&box, DBUS_TYPE_STRUCT, NULL, &image);
    dbus_message_iter_append_basic(&image, DBUS_TYPE_INT32, &size);
    dbus_message_iter_append_basic(&image, DBUS_TYPE_INT32, &size);
    dbus_message_iter_append_basic(&image, DBUS_TYPE_INT32, &row);
    dbus_message_iter_append_basic(&image, DBUS_TYPE_BOOLEAN, &alpha);
    dbus_message_iter_append_basic(&image, DBUS_TYPE_INT32, &bits);
    dbus_message_iter_append_basic(&image, DBUS_TYPE_INT32, &channels);
    dbus_message_iter_open_container(&image, DBUS_TYPE_ARRAY, "y", &data);
    dbus_message_iter_append_fixed_array(&data, DBUS_TYPE_BYTE, &bytes, count);
    dbus_message_iter_close_container(&image, &data);
    dbus_message_iter_close_container(&box, &image);
    dbus_message_iter_close_container(&entry, &box);
    dbus_message_iter_close_container(hints, &entry);
    free(bytes);
}

static void bdm_add_action(DBusMessageIter *list, const char *key, const char *words) {
    dbus_message_iter_append_basic(list, DBUS_TYPE_STRING, &key);
    dbus_message_iter_append_basic(list, DBUS_TYPE_STRING, &words);
}

/* Shows one notification and answers its number, or 0. The desktop decides about its sound and stays quiet while the
   user wants no disturbance. `yes` is NULL for one that only tells something. A question takes the place of the
   notification `replaces`, and stays until somebody answers it. */
static uint32_t bdm_tell(bdm_tray *t, const char *title, const char *text, const char *yes, dbus_uint32_t replaces) {
    if (t->marks < 0) t->marks = bdm_takes_marks(t);
    char *safe = t->marks ? bdm_escaped(text) : NULL;
    const char *body = safe != NULL ? safe : text;
    const char *app = "blood-dm", *icon = "", *sound = yes == NULL ? "complete-download" : "dialog-question";
    dbus_int32_t wait = yes == NULL ? -1 : 0;
    DBusMessage *call = dbus_message_new_method_call(BDM_NOTES, BDM_NOTES_PATH, BDM_NOTES, "Notify");
    if (call != NULL) {
        DBusMessageIter out, list;
        dbus_message_iter_init_append(call, &out);
        dbus_message_iter_append_basic(&out, DBUS_TYPE_STRING, &app);
        dbus_message_iter_append_basic(&out, DBUS_TYPE_UINT32, &replaces);
        dbus_message_iter_append_basic(&out, DBUS_TYPE_STRING, &icon);
        dbus_message_iter_append_basic(&out, DBUS_TYPE_STRING, &title);
        dbus_message_iter_append_basic(&out, DBUS_TYPE_STRING, &body);
        dbus_message_iter_open_container(&out, DBUS_TYPE_ARRAY, "s", &list);
        /* A click on the notification itself is this one. */
        bdm_add_action(&list, "default", "Open");
        /* Some desktops, GNOME among them, show no button for a click on the whole. */
        if (yes != NULL && yes[0] != 0) bdm_add_action(&list, "yes", yes);
        if (yes != NULL) bdm_add_action(&list, "look", "Open");
        dbus_message_iter_close_container(&out, &list);
        dbus_message_iter_open_container(&out, DBUS_TYPE_ARRAY, "{sv}", &list);
        bdm_add_entry(&list, "desktop-entry", DBUS_TYPE_STRING, &app);
        bdm_add_entry(&list, "sound-name", DBUS_TYPE_STRING, &sound);
        bdm_add_image(&list);
        dbus_message_iter_close_container(&out, &list);
        dbus_message_iter_append_basic(&out, DBUS_TYPE_INT32, &wait);
    }
    DBusMessage *reply = bdm_linux_desktop_ask(t->bus, call, BDM_ASK_MS, NULL, 0);
    dbus_uint32_t id = 0;
    if (reply != NULL && !dbus_message_get_args(reply, NULL, DBUS_TYPE_UINT32, &id, DBUS_TYPE_INVALID)) id = 0;
    if (reply != NULL) dbus_message_unref(reply);
    free(safe);
    return id;
}

static void bdm_take_back(bdm_tray *t) {
    if (t->asked == 0) return;
    DBusMessage *call = dbus_message_new_method_call(BDM_NOTES, BDM_NOTES_PATH, BDM_NOTES, "CloseNotification");
    if (call != NULL) {
        dbus_message_set_no_reply(call, TRUE);
        dbus_message_append_args(call, DBUS_TYPE_UINT32, &t->asked, DBUS_TYPE_INVALID);
    }
    bdm_send(t, call);
    t->asked = 0;
}

static void bdm_heard(bdm_tray *t, DBusMessage *signal) {
    dbus_uint32_t id = 0;
    const char *a = "", *b = "", *c = "";
    if (dbus_message_is_signal(signal, BDM_NOTES, "ActionInvoked") &&
        dbus_message_get_args(signal, NULL, DBUS_TYPE_UINT32, &id, DBUS_TYPE_STRING, &a, DBUS_TYPE_INVALID)) {
        /* Every program gets this signal for the notifications of all. */
        if (id != 0 && t->asked == id) {
            t->asked = 0;
            bdm_tray_push(t, strcmp(a, "yes") == 0 ? BDM_YES : BDM_LOOK);
        }
        for (uint32_t i = 0; i < BDM_SAID; i++) {
            if (id != 0 && t->said[i] == id) {
                t->said[i] = 0;
                bdm_tray_push(t, BDM_OPEN);
            }
        }
    } else if (dbus_message_is_signal(signal, "org.freedesktop.DBus", "NameOwnerChanged") &&
               dbus_message_get_args(signal, NULL, DBUS_TYPE_STRING, &a, DBUS_TYPE_STRING, &b, DBUS_TYPE_STRING, &c,
                                     DBUS_TYPE_INVALID)) {
        if (strcmp(a, BDM_NOTES) == 0) {
            t->marks = -1;
            t->asked = 0;
        }
        if (strcmp(a, BDM_WATCHER) == 0) {
            /* A new panel knows none of the old icons. */
            bdm_set_there(t, 0);
            if (c[0] != 0) bdm_register(t);
        }
    } else if (dbus_message_is_signal(signal, BDM_WATCHER, "StatusNotifierHostRegistered") ||
               dbus_message_is_signal(signal, BDM_WATCHER, "StatusNotifierHostUnregistered")) {
        bdm_set_there(t, bdm_is_shown(t));
    }
}

/* The launcher of Unity, which KDE and the usual docks of GNOME and others understand too. It has no unknown part. */
static void bdm_send_progress(bdm_tray *t, uint32_t state, uint32_t permille) {
    DBusMessage *signal = dbus_message_new_signal("/com/canonical/unity/launcherentry/1", "com.canonical.Unity.LauncherEntry", "Update");
    if (signal == NULL) return;
    const char *app = "application://blood-dm.desktop";
    double part = permille / 1000.0;
    dbus_bool_t visible = state == 2;
    DBusMessageIter out, all;
    dbus_message_iter_init_append(signal, &out);
    dbus_message_iter_append_basic(&out, DBUS_TYPE_STRING, &app);
    dbus_message_iter_open_container(&out, DBUS_TYPE_ARRAY, "{sv}", &all);
    bdm_add_entry(&all, "progress", DBUS_TYPE_DOUBLE, &part);
    bdm_add_entry(&all, "progress-visible", DBUS_TYPE_BOOLEAN, &visible);
    dbus_message_iter_close_container(&out, &all);
    bdm_send(t, signal);
}

/* Tells the desktop what is new since the last turn. */
static void bdm_update(bdm_tray *t) {
    pthread_mutex_lock(&t->lock);
    int changed = t->changed;
    t->changed = 0;
    char *title = t->title;
    char *text = t->text;
    t->title = t->text = NULL;
    char *ask_title = t->ask_title;
    char *ask_text = t->ask_text;
    char *ask_yes = t->ask_yes;
    int unasked = t->unasked;
    t->ask_title = t->ask_text = t->ask_yes = NULL;
    t->unasked = 0;
    int moved = t->moved;
    uint32_t state = t->state, permille = t->permille;
    t->moved = 0;
    pthread_mutex_unlock(&t->lock);
    if (moved) bdm_send_progress(t, state, permille);
    uint32_t offers = bdm_tray_offers(t);
    if (changed) bdm_send(t, dbus_message_new_signal(BDM_ITEM_PATH, BDM_ITEM, "NewToolTip"));
    if (offers != t->menu) {
        dbus_int32_t top = 0;
        t->menu = offers;
        t->revision++;
        DBusMessage *signal = dbus_message_new_signal(BDM_MENU_PATH, BDM_MENU, "LayoutUpdated");
        if (signal != NULL) {
            dbus_message_append_args(signal, DBUS_TYPE_UINT32, &t->revision, DBUS_TYPE_INT32, &top, DBUS_TYPE_INVALID);
        }
        bdm_send(t, signal);
    }
    if (title != NULL && text != NULL) t->said[t->said_count++ % BDM_SAID] = bdm_tell(t, title, text, NULL, 0);
    free(title);
    free(text);
    if (ask_title != NULL) t->asked = bdm_tell(t, ask_title, ask_text, ask_yes, t->asked);
    else if (unasked) bdm_take_back(t);
    free(ask_title);
    free(ask_text);
    free(ask_yes);
}

static void bdm_begin(bdm_tray *t) {
    static const char *const rules[] = {
        "type='signal',sender='org.freedesktop.DBus',member='NameOwnerChanged',arg0='" BDM_WATCHER "'",
        "type='signal',sender='org.freedesktop.DBus',member='NameOwnerChanged',arg0='" BDM_NOTES "'",
        "type='signal',sender='" BDM_WATCHER "',interface='" BDM_WATCHER "'",
        "type='signal',sender='" BDM_NOTES "',interface='" BDM_NOTES "',member='ActionInvoked'",
    };
    t->bus = bdm_linux_desktop_connect(t->address);
    if (t->bus == NULL) return;
    for (size_t i = 0; i < sizeof(rules) / sizeof(rules[0]); i++) dbus_bus_add_match(t->bus, rules[i], NULL);
    static int number;
    snprintf(t->name, sizeof(t->name), BDM_ITEM "-%d-%d", (int)getpid(), __atomic_add_fetch(&number, 1, __ATOMIC_RELAXED));
    dbus_bus_request_name(t->bus, t->name, DBUS_NAME_FLAG_DO_NOT_QUEUE, NULL);
    t->marks = -1;
    t->menu = bdm_tray_offers(t);
    bdm_register(t);
}

static void *bdm_tray_run(void *context) {
    bdm_tray *t = context;
    int64_t retry = 0;
    for (;;) {
        pthread_mutex_lock(&t->lock);
        int closing = t->closing;
        pthread_mutex_unlock(&t->lock);
        if (closing) break;
        if (t->bus == NULL && bdm_now_ms() >= retry) {
            bdm_begin(t);
            retry = bdm_now_ms() + BDM_RETRY_MS;
        }
        if (t->bus != NULL) {
            bdm_update(t);
            int alive = dbus_connection_read_write(t->bus, 0);
            DBusMessage *message;
            while ((message = dbus_connection_pop_message(t->bus)) != NULL) {
                int kind = dbus_message_get_type(message);
                if (kind == DBUS_MESSAGE_TYPE_METHOD_CALL) bdm_answer(t, message);
                if (kind == DBUS_MESSAGE_TYPE_SIGNAL) bdm_heard(t, message);
                dbus_message_unref(message);
            }
            dbus_connection_flush(t->bus);
            if (!alive) {
                bdm_set_there(t, 0);
                bdm_linux_desktop_disconnect(&t->bus);
                continue;
            }
        }
        struct pollfd fds[2] = {{t->wake, POLLIN, 0}, {-1, POLLIN, 0}};
        int64_t left = retry - bdm_now_ms();
        if (t->bus != NULL) dbus_connection_get_unix_fd(t->bus, &fds[1].fd);
        poll(fds, 2, t->bus != NULL ? -1 : left > 0 ? (int)left : 0);
        bdm_rest(t->wake);
    }
    bdm_linux_desktop_disconnect(&t->bus);
    return NULL;
}

/* Answers 0 when Linux is out of resources. */
uint64_t bdm_linux_desktop_tray_open(void) {
    bdm_tray *t = calloc(1, sizeof(*t));
    if (t == NULL) return 0;
    pthread_mutex_init(&t->lock, NULL);
    t->address = bdm_linux_desktop_test_address();
    t->wake = eventfd(0, EFD_CLOEXEC | EFD_NONBLOCK);
    if (t->wake < 0) {
        pthread_mutex_destroy(&t->lock);
        free(t);
        return 0;
    }
    return (uint64_t)(uintptr_t)t;
}

/* The icon comes a moment later. */
void bdm_linux_desktop_tray_show(uint64_t tray, const uint8_t *tip, size_t len, uint32_t offers) {
    bdm_tray *t = bdm_tray_of(tray);
    char *text = NULL;
    /* libdbus ends the program when it gets a text that is not UTF-8. */
    if (t == NULL || !bdm_text(tip, len, &text)) return;
    if (!dbus_validate_utf8(text, NULL)) {
        free(text);
        return;
    }
    pthread_mutex_lock(&t->lock);
    int new = t->tip == NULL || strcmp(t->tip, text) != 0;
    if (new) {
        char *old = t->tip;
        t->tip = text;
        text = old;
        t->changed = 1;
    }
    new |= t->offers != offers;
    t->offers = offers;
    if (!t->started) t->started = bdm_thread(&t->thread, bdm_tray_run, t) == 0;
    pthread_mutex_unlock(&t->lock);
    free(text);
    if (new) bdm_wake(t->wake);
}

void bdm_linux_desktop_tray_progress(uint64_t tray, uint32_t state, uint32_t permille) {
    bdm_tray *t = bdm_tray_of(tray);
    if (t == NULL) return;
    pthread_mutex_lock(&t->lock);
    int new = t->state != state || t->permille != permille;
    t->state = state;
    t->permille = permille;
    t->moved |= new;
    pthread_mutex_unlock(&t->lock);
    if (new) bdm_wake(t->wake);
}

void bdm_linux_desktop_tray_say(uint64_t tray, const uint8_t *title, size_t title_len, const uint8_t *text,
                                size_t text_len) {
    bdm_tray *t = bdm_tray_of(tray);
    char *head = NULL;
    char *body = NULL;
    if (t == NULL) return;
    if (bdm_text(title, title_len, &head) && bdm_text(text, text_len, &body) && dbus_validate_utf8(head, NULL) &&
        dbus_validate_utf8(body, NULL)) {
        pthread_mutex_lock(&t->lock);
        int started = t->started;
        if (started) {
            char *old_head = t->title;
            char *old_body = t->text;
            t->title = head;
            t->text = body;
            head = old_head;
            body = old_body;
        }
        pthread_mutex_unlock(&t->lock);
        if (started) bdm_wake(t->wake);
    }
    free(head);
    free(body);
}

/* The last call wins. The caller holds the lock. */
static void bdm_question(bdm_tray *t, char *title, char *text, char *yes) {
    free(t->ask_title);
    free(t->ask_text);
    free(t->ask_yes);
    t->ask_title = title;
    t->ask_text = text;
    t->ask_yes = yes;
    t->unasked = title == NULL;
    /* An answer to the question before is none to this one. */
    uint32_t kept = 0;
    for (uint32_t i = 0; i < t->count; i++) {
        if (t->events[i] != BDM_YES && t->events[i] != BDM_LOOK) t->events[kept++] = t->events[i];
    }
    t->count = kept;
}

void bdm_linux_desktop_tray_ask(uint64_t tray, const uint8_t *title, size_t title_len, const uint8_t *text, size_t text_len,
                                const uint8_t *yes, size_t yes_len) {
    bdm_tray *t = bdm_tray_of(tray);
    char *parts[3] = {NULL, NULL, NULL};
    if (t == NULL) return;
    if (bdm_text(title, title_len, &parts[0]) && bdm_text(text, text_len, &parts[1]) &&
        (yes_len == 0 ? (parts[2] = calloc(1, 1)) != NULL : bdm_text(yes, yes_len, &parts[2])) &&
        dbus_validate_utf8(parts[0], NULL) && dbus_validate_utf8(parts[1], NULL) && dbus_validate_utf8(parts[2], NULL)) {
        pthread_mutex_lock(&t->lock);
        int started = t->started;
        if (started) bdm_question(t, parts[0], parts[1], parts[2]);
        pthread_mutex_unlock(&t->lock);
        if (started) {
            bdm_wake(t->wake);
            return;
        }
    }
    for (int i = 0; i < 3; i++) free(parts[i]);
}

void bdm_linux_desktop_tray_unask(uint64_t tray) {
    bdm_tray *t = bdm_tray_of(tray);
    if (t == NULL) return;
    pthread_mutex_lock(&t->lock);
    int started = t->started;
    if (started) bdm_question(t, NULL, NULL, NULL);
    pthread_mutex_unlock(&t->lock);
    if (started) bdm_wake(t->wake);
}

uint32_t bdm_linux_desktop_tray_there(uint64_t tray) {
    bdm_tray *t = bdm_tray_of(tray);
    if (t == NULL) return 0;
    pthread_mutex_lock(&t->lock);
    uint32_t there = t->there;
    pthread_mutex_unlock(&t->lock);
    return there;
}

/* Takes the oldest event, or answers 0. */
uint32_t bdm_linux_desktop_tray_event(uint64_t tray) {
    bdm_tray *t = bdm_tray_of(tray);
    if (t == NULL) return 0;
    pthread_mutex_lock(&t->lock);
    uint32_t event = 0;
    if (t->count > 0) {
        event = t->events[0];
        t->count--;
        memmove(t->events, t->events + 1, t->count * sizeof(t->events[0]));
    }
    pthread_mutex_unlock(&t->lock);
    return event;
}

/* Must come last. */
void bdm_linux_desktop_tray_close(uint64_t tray) {
    bdm_tray *t = bdm_tray_of(tray);
    if (t == NULL) return;
    pthread_mutex_lock(&t->lock);
    t->closing = 1;
    pthread_mutex_unlock(&t->lock);
    bdm_wake(t->wake);
    /* The desktop hangs. The program ends soon, and the thread still uses this memory. */
    if (t->started && !bdm_join(t->thread, BDM_CLOSE_MS)) {
        pthread_detach(t->thread);
        return;
    }
    close(t->wake);
    pthread_mutex_destroy(&t->lock);
    free(t->tip);
    free(t->title);
    free(t->text);
    free(t->ask_title);
    free(t->ask_text);
    free(t->ask_yes);
    free(t);
}
