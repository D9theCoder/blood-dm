#include "bus_linux.h"

#include <stdatomic.h>
#include <stdio.h>

/* The keyring of the desktop, over the Secret Service API of freedesktop.org. GNOME, KDE and KeePassXC have one. */

#define BDM_SECRETS "org.freedesktop.secrets"
#define BDM_SECRETS_PATH "/org/freedesktop/secrets"
#define BDM_SERVICE "org.freedesktop.Secret.Service"
#define BDM_ITEM "org.freedesktop.Secret.Item"
#define BDM_COLLECTION "org.freedesktop.Secret.Collection"
#define BDM_PROMPT "org.freedesktop.Secret.Prompt"
/* The keyring may have to start first. */
#define BDM_KEYRING_MS 10000
/* So long the user has for the password of the keyring. */
#define BDM_USER_MS 120000

typedef struct {
    DBusConnection *bus;
    char *session;
    const atomic_bool *stop;
} bdm_keyring;

typedef struct {
    char **paths;
    size_t count;
} bdm_paths;

typedef struct {
    const char *address;
    atomic_bool stop;
} bdm_logins;

uint64_t bdm_linux_desktop_logins_open(void) {
    bdm_logins *logins = calloc(1, sizeof(*logins));
    if (logins == NULL) return 0;
    logins->address = bdm_linux_desktop_test_address();
    atomic_init(&logins->stop, 0);
    return (uint64_t)(uintptr_t)logins;
}

/* Ends a call on another thread that waits for the user, and every call after it. */
void bdm_linux_desktop_logins_stop(uint64_t handle) {
    if (handle != 0) atomic_store(&((bdm_logins *)(uintptr_t)handle)->stop, 1);
}

void bdm_linux_desktop_logins_close(uint64_t handle) { free((bdm_logins *)(uintptr_t)handle); }

static void bdm_free_paths(bdm_paths *paths) {
    for (size_t i = 0; i < paths->count; i++) free(paths->paths[i]);
    free(paths->paths);
    paths->paths = NULL;
    paths->count = 0;
}

static int bdm_add_path(bdm_paths *to, const char *path) {
    char **more = realloc(to->paths, (to->count + 1) * sizeof(char *));
    if (more == NULL) return 0;
    to->paths = more;
    more[to->count] = strdup(path);
    if (more[to->count] == NULL) return 0;
    to->count++;
    return 1;
}

/* Reads an array of object paths. */
static int bdm_read_paths(DBusMessageIter *at, bdm_paths *to) {
    if (dbus_message_iter_get_arg_type(at) != DBUS_TYPE_ARRAY ||
        dbus_message_iter_get_element_type(at) != DBUS_TYPE_OBJECT_PATH) {
        return 0;
    }
    DBusMessageIter one;
    for (dbus_message_iter_recurse(at, &one); dbus_message_iter_get_arg_type(&one) == DBUS_TYPE_OBJECT_PATH;
         dbus_message_iter_next(&one)) {
        const char *path = NULL;
        dbus_message_iter_get_basic(&one, &path);
        if (!bdm_add_path(to, path)) return 0;
    }
    return 1;
}

static void bdm_put_paths(DBusMessageIter *to, const bdm_paths *paths) {
    DBusMessageIter list;
    dbus_message_iter_open_container(to, DBUS_TYPE_ARRAY, "o", &list);
    for (size_t i = 0; i < paths->count; i++) {
        dbus_message_iter_append_basic(&list, DBUS_TYPE_OBJECT_PATH, &paths->paths[i]);
    }
    dbus_message_iter_close_container(to, &list);
}

static void bdm_put_pair(DBusMessageIter *list, const char *key, const char *value) {
    DBusMessageIter entry;
    dbus_message_iter_open_container(list, DBUS_TYPE_DICT_ENTRY, NULL, &entry);
    dbus_message_iter_append_basic(&entry, DBUS_TYPE_STRING, &key);
    dbus_message_iter_append_basic(&entry, DBUS_TYPE_STRING, &value);
    dbus_message_iter_close_container(list, &entry);
}

/* What our logins are found by. `place` and `user` may be NULL. */
static void bdm_put_attributes(DBusMessageIter *to, const char *owner, const char *place, const char *user) {
    DBusMessageIter list;
    dbus_message_iter_open_container(to, DBUS_TYPE_ARRAY, "{ss}", &list);
    bdm_put_pair(&list, "application", owner);
    if (place != NULL) bdm_put_pair(&list, "place", place);
    if (user != NULL) bdm_put_pair(&list, "user", user);
    dbus_message_iter_close_container(to, &list);
}

static DBusMessage *bdm_call(const char *path, const char *interface, const char *method) {
    return dbus_message_new_method_call(BDM_SECRETS, path, interface, method);
}

static DBusMessage *bdm_send(bdm_keyring *k, DBusMessage *call) {
    if (atomic_load(k->stop)) {
        if (call != NULL) dbus_message_unref(call);
        return NULL;
    }
    return bdm_linux_desktop_ask(k->bus, call, BDM_KEYRING_MS, NULL, 0);
}

static int bdm_open_keyring(const bdm_logins *logins, bdm_keyring *k) {
    k->stop = &logins->stop;
    k->session = NULL;
    k->bus = bdm_linux_desktop_connect(logins->address);
    if (k->bus == NULL) return 0;
    DBusMessage *call = bdm_call(BDM_SECRETS_PATH, BDM_SERVICE, "OpenSession");
    if (call == NULL) return 0;
    /* The bus belongs to the user, and "plain" is the way that every keyring knows. */
    const char *way = "plain";
    const char *nothing = "";
    DBusMessageIter args;
    dbus_message_iter_init_append(call, &args);
    dbus_message_iter_append_basic(&args, DBUS_TYPE_STRING, &way);
    bdm_add_variant(&args, DBUS_TYPE_STRING, &nothing);
    DBusMessage *reply = bdm_send(k, call);
    if (reply == NULL) return 0;
    DBusMessageIter at;
    if (dbus_message_iter_init(reply, &at) && dbus_message_iter_next(&at) &&
        dbus_message_iter_get_arg_type(&at) == DBUS_TYPE_OBJECT_PATH) {
        const char *path = NULL;
        dbus_message_iter_get_basic(&at, &path);
        k->session = strdup(path);
    }
    dbus_message_unref(reply);
    return k->session != NULL;
}

static void bdm_close_keyring(bdm_keyring *k) {
    free(k->session);
    k->session = NULL;
    /* The keyring ends the session together with the connection. */
    bdm_linux_desktop_disconnect(&k->bus);
}

/* Shows a dialog of the keyring and waits for the user. 1 when the user agreed. `result` may be NULL; else it gets the
   object path that the dialog made, and the caller frees it. */
static int bdm_prompt(bdm_keyring *k, const char *path, char **result) {
    if (strcmp(path, "/") == 0) return 1;
    dbus_bus_add_match(k->bus, "type='signal',interface='" BDM_PROMPT "',member='Completed'", NULL);
    DBusMessage *call = bdm_call(path, BDM_PROMPT, "Prompt");
    const char *window = "";
    if (call == NULL || !dbus_message_append_args(call, DBUS_TYPE_STRING, &window, DBUS_TYPE_INVALID)) {
        if (call != NULL) dbus_message_unref(call);
        return 0;
    }
    DBusMessage *reply = bdm_send(k, call);
    if (reply == NULL) return 0;
    dbus_message_unref(reply);
    int64_t until = bdm_now_ms() + BDM_USER_MS;
    int agreed = -1;
    while (agreed < 0 && !atomic_load(k->stop) && bdm_now_ms() < until) {
        DBusMessage *signal = dbus_connection_pop_message(k->bus);
        if (signal == NULL) {
            if (!dbus_connection_read_write(k->bus, 200)) return 0;
            continue;
        }
        DBusMessageIter at;
        if (dbus_message_is_signal(signal, BDM_PROMPT, "Completed") && dbus_message_has_path(signal, path) &&
            dbus_message_iter_init(signal, &at) && dbus_message_iter_get_arg_type(&at) == DBUS_TYPE_BOOLEAN) {
            dbus_bool_t dismissed = TRUE;
            dbus_message_iter_get_basic(&at, &dismissed);
            agreed = !dismissed;
            if (agreed && result != NULL && dbus_message_iter_next(&at) &&
                dbus_message_iter_get_arg_type(&at) == DBUS_TYPE_VARIANT) {
                DBusMessageIter inner;
                dbus_message_iter_recurse(&at, &inner);
                if (dbus_message_iter_get_arg_type(&inner) == DBUS_TYPE_OBJECT_PATH) {
                    const char *made = NULL;
                    dbus_message_iter_get_basic(&inner, &made);
                    free(*result);
                    *result = strdup(made);
                }
            }
        }
        dbus_message_unref(signal);
    }
    if (agreed >= 0 || dbus_connection_get_is_connected(k->bus) == FALSE) return agreed > 0;
    /* Nobody waits for this dialog any more. */
    call = bdm_call(path, BDM_PROMPT, "Dismiss");
    if (call != NULL) {
        dbus_message_set_no_reply(call, TRUE);
        dbus_connection_send(k->bus, call, NULL);
        dbus_connection_flush(k->bus);
        dbus_message_unref(call);
    }
    return 0;
}

static int bdm_unlock(bdm_keyring *k, const bdm_paths *locked) {
    if (locked->count == 0) return 1;
    DBusMessage *call = bdm_call(BDM_SECRETS_PATH, BDM_SERVICE, "Unlock");
    if (call == NULL) return 0;
    DBusMessageIter at;
    dbus_message_iter_init_append(call, &at);
    bdm_put_paths(&at, locked);
    DBusMessage *reply = bdm_send(k, call);
    if (reply == NULL) return 0;
    int good = 0;
    if (dbus_message_iter_init(reply, &at) && dbus_message_iter_next(&at) &&
        dbus_message_iter_get_arg_type(&at) == DBUS_TYPE_OBJECT_PATH) {
        const char *prompt = NULL;
        dbus_message_iter_get_basic(&at, &prompt);
        good = bdm_prompt(k, prompt, NULL);
    }
    dbus_message_unref(reply);
    return good;
}

/* Our logins, unlocked. `place` may be NULL for all. */
static int bdm_find(bdm_keyring *k, const char *owner, const char *place, bdm_paths *found) {
    DBusMessage *call = bdm_call(BDM_SECRETS_PATH, BDM_SERVICE, "SearchItems");
    if (call == NULL) return 0;
    DBusMessageIter at;
    dbus_message_iter_init_append(call, &at);
    bdm_put_attributes(&at, owner, place, NULL);
    DBusMessage *reply = bdm_send(k, call);
    if (reply == NULL) return 0;
    bdm_paths locked = {0};
    int good = dbus_message_iter_init(reply, &at) && bdm_read_paths(&at, found) && dbus_message_iter_next(&at) &&
               bdm_read_paths(&at, &locked) && bdm_unlock(k, &locked);
    for (size_t i = 0; good && i < locked.count; i++) good = bdm_add_path(found, locked.paths[i]);
    bdm_free_paths(&locked);
    dbus_message_unref(reply);
    return good;
}

static void bdm_put(const void *data, size_t len, uint8_t *out, size_t room, uint64_t *used) {
    if (*used + len + 1 <= room) {
        if (len > 0) memcpy(out + *used, data, len);
        out[*used + len] = 0;
    }
    *used += len + 1;
}

/* The place and the name of an item. The caller frees both. */
static int bdm_read_attributes(bdm_keyring *k, const char *item, char **place, char **user) {
    DBusMessage *call = bdm_call(item, "org.freedesktop.DBus.Properties", "Get");
    const char *interface = BDM_ITEM;
    const char *name = "Attributes";
    if (call == NULL ||
        !dbus_message_append_args(call, DBUS_TYPE_STRING, &interface, DBUS_TYPE_STRING, &name, DBUS_TYPE_INVALID)) {
        if (call != NULL) dbus_message_unref(call);
        return 0;
    }
    DBusMessage *reply = bdm_send(k, call);
    if (reply == NULL) return 0;
    DBusMessageIter at, box, list;
    if (dbus_message_iter_init(reply, &at) && dbus_message_iter_get_arg_type(&at) == DBUS_TYPE_VARIANT) {
        dbus_message_iter_recurse(&at, &box);
        if (dbus_message_iter_get_arg_type(&box) == DBUS_TYPE_ARRAY &&
            dbus_message_iter_get_element_type(&box) == DBUS_TYPE_DICT_ENTRY) {
            for (dbus_message_iter_recurse(&box, &list); dbus_message_iter_get_arg_type(&list) == DBUS_TYPE_DICT_ENTRY;
                 dbus_message_iter_next(&list)) {
                DBusMessageIter pair;
                const char *key = NULL;
                const char *value = NULL;
                dbus_message_iter_recurse(&list, &pair);
                if (dbus_message_iter_get_arg_type(&pair) != DBUS_TYPE_STRING) break;
                dbus_message_iter_get_basic(&pair, &key);
                if (!dbus_message_iter_next(&pair) || dbus_message_iter_get_arg_type(&pair) != DBUS_TYPE_STRING) break;
                dbus_message_iter_get_basic(&pair, &value);
                char **to = strcmp(key, "place") == 0 ? place : strcmp(key, "user") == 0 ? user : NULL;
                if (to != NULL && *to == NULL) *to = strdup(value);
            }
        }
    }
    dbus_message_unref(reply);
    return *place != NULL && *user != NULL;
}

/* Adds the login of one item to `out`. An item that cannot be read is left out. */
static void bdm_read_item(bdm_keyring *k, const char *item, uint8_t *out, size_t room, uint64_t *used) {
    char *place = NULL;
    char *user = NULL;
    DBusMessage *reply = NULL;
    if (bdm_read_attributes(k, item, &place, &user)) {
        DBusMessage *call = bdm_call(item, BDM_ITEM, "GetSecret");
        if (call != NULL && !dbus_message_append_args(call, DBUS_TYPE_OBJECT_PATH, &k->session, DBUS_TYPE_INVALID)) {
            dbus_message_unref(call);
            call = NULL;
        }
        if (call != NULL) reply = bdm_send(k, call);
    }
    DBusMessageIter at, parts, bytes;
    /* (oayays): the session, nothing for "plain", the secret and its type. */
    if (reply != NULL && dbus_message_has_signature(reply, "(oayays)") && dbus_message_iter_init(reply, &at)) {
        dbus_message_iter_recurse(&at, &parts);
        dbus_message_iter_next(&parts);
        dbus_message_iter_next(&parts);
        dbus_message_iter_recurse(&parts, &bytes);
        const uint8_t *secret = NULL;
        int len = 0;
        if (dbus_message_iter_get_arg_type(&bytes) == DBUS_TYPE_BYTE) {
            dbus_message_iter_get_fixed_array(&bytes, &secret, &len);
        }
        if (len == 0 || memchr(secret, 0, (size_t)len) == NULL) {
            bdm_put(place, strlen(place), out, room, used);
            bdm_put(user, strlen(user), out, room, used);
            bdm_put(secret, (size_t)len, out, room, used);
        }
    }
    if (reply != NULL) dbus_message_unref(reply);
    free(place);
    free(user);
}

/* All logins of `owner`: place, name and secret, each with a NUL behind it. Answers 0 for no keyring, 1 when `out` has
   them and 2 when they need `used` bytes of room. */
uint32_t bdm_linux_desktop_logins_all(uint64_t handle, const uint8_t *owner, size_t owner_len, uint8_t *out,
                                      size_t room, uint64_t *used) {
    *used = 0;
    char *name = NULL;
    if (handle == 0 || !bdm_text(owner, owner_len, &name)) return 0;
    bdm_keyring k;
    bdm_paths found = {0};
    int good = bdm_open_keyring((bdm_logins *)(uintptr_t)handle, &k) && bdm_find(&k, name, NULL, &found);
    for (size_t i = 0; good && i < found.count; i++) bdm_read_item(&k, found.paths[i], out, room, used);
    if (atomic_load(k.stop)) good = 0;
    bdm_free_paths(&found);
    bdm_close_keyring(&k);
    free(name);
    return !good ? 0 : *used > room ? 2 : 1;
}

/* The collection that new logins go into, unlocked. The caller frees it. NULL without one. */
static char *bdm_default_collection(bdm_keyring *k) {
    const char *alias = "default";
    char *path = NULL;
    DBusMessage *call = bdm_call(BDM_SECRETS_PATH, BDM_SERVICE, "ReadAlias");
    if (call == NULL) return NULL;
    dbus_message_append_args(call, DBUS_TYPE_STRING, &alias, DBUS_TYPE_INVALID);
    DBusMessage *reply = bdm_send(k, call);
    if (reply == NULL) return NULL;
    const char *known = NULL;
    if (dbus_message_get_args(reply, NULL, DBUS_TYPE_OBJECT_PATH, &known, DBUS_TYPE_INVALID)) path = strdup(known);
    dbus_message_unref(reply);
    if (path == NULL) return NULL;
    if (strcmp(path, "/") == 0) {
        /* A new user has none yet, and the keyring asks for a password for it. */
        call = bdm_call(BDM_SECRETS_PATH, BDM_SERVICE, "CreateCollection");
        if (call == NULL) {
            free(path);
            return NULL;
        }
        const char *label = "Default";
        DBusMessageIter args, list;
        dbus_message_iter_init_append(call, &args);
        dbus_message_iter_open_container(&args, DBUS_TYPE_ARRAY, "{sv}", &list);
        bdm_add_entry(&list, BDM_COLLECTION ".Label", DBUS_TYPE_STRING, &label);
        dbus_message_iter_close_container(&args, &list);
        dbus_message_iter_append_basic(&args, DBUS_TYPE_STRING, &alias);
        reply = bdm_send(k, call);
        const char *made = NULL;
        const char *prompt = NULL;
        int good = reply != NULL && dbus_message_get_args(reply, NULL, DBUS_TYPE_OBJECT_PATH, &made,
                                                          DBUS_TYPE_OBJECT_PATH, &prompt, DBUS_TYPE_INVALID);
        if (good) {
            free(path);
            path = strdup(made);
            good = path != NULL && bdm_prompt(k, prompt, &path) && path != NULL && strcmp(path, "/") != 0;
        }
        if (reply != NULL) dbus_message_unref(reply);
        if (!good) {
            free(path);
            return NULL;
        }
    }
    bdm_paths one = {&path, 1};
    if (!bdm_unlock(k, &one)) {
        free(path);
        return NULL;
    }
    return path;
}

static int bdm_create(bdm_keyring *k, const char *collection, const char *owner, const char *place, const char *user,
                      const uint8_t *secret, size_t len, char **created) {
    if (created != NULL) *created = NULL;
    DBusMessage *call = bdm_call(collection, BDM_COLLECTION, "CreateItem");
    if (call == NULL) return 0;
    char label[512];
    snprintf(label, sizeof(label), "blood-dm: %s", place);
    const char *shown = label;
    const char *key = BDM_ITEM ".Attributes";
    const char *type = "text/plain";
    dbus_bool_t replace = TRUE;
    int size = (int)len;
    const uint8_t *data = len > 0 ? secret : (const uint8_t *)"";
    DBusMessageIter args, list, entry, box, parts, bytes;
    dbus_message_iter_init_append(call, &args);
    dbus_message_iter_open_container(&args, DBUS_TYPE_ARRAY, "{sv}", &list);
    bdm_add_entry(&list, BDM_ITEM ".Label", DBUS_TYPE_STRING, &shown);
    dbus_message_iter_open_container(&list, DBUS_TYPE_DICT_ENTRY, NULL, &entry);
    dbus_message_iter_append_basic(&entry, DBUS_TYPE_STRING, &key);
    dbus_message_iter_open_container(&entry, DBUS_TYPE_VARIANT, "a{ss}", &box);
    bdm_put_attributes(&box, owner, place, user);
    dbus_message_iter_close_container(&entry, &box);
    dbus_message_iter_close_container(&list, &entry);
    dbus_message_iter_close_container(&args, &list);
    dbus_message_iter_open_container(&args, DBUS_TYPE_STRUCT, NULL, &parts);
    dbus_message_iter_append_basic(&parts, DBUS_TYPE_OBJECT_PATH, &k->session);
    dbus_message_iter_open_container(&parts, DBUS_TYPE_ARRAY, "y", &bytes);
    dbus_message_iter_close_container(&parts, &bytes);
    dbus_message_iter_open_container(&parts, DBUS_TYPE_ARRAY, "y", &bytes);
    dbus_message_iter_append_fixed_array(&bytes, DBUS_TYPE_BYTE, &data, size);
    dbus_message_iter_close_container(&parts, &bytes);
    dbus_message_iter_append_basic(&parts, DBUS_TYPE_STRING, &type);
    dbus_message_iter_close_container(&args, &parts);
    dbus_message_iter_append_basic(&args, DBUS_TYPE_BOOLEAN, &replace);
    DBusMessage *reply = bdm_send(k, call);
    if (reply == NULL) return 0;
    const char *item = NULL;
    const char *prompt = NULL;
    int good = dbus_message_get_args(reply, NULL, DBUS_TYPE_OBJECT_PATH, &item, DBUS_TYPE_OBJECT_PATH, &prompt,
                                     DBUS_TYPE_INVALID);
    if (good && created != NULL && item != NULL && strcmp(item, "/") != 0) *created = strdup(item);
    good = good && bdm_prompt(k, prompt, created);
    dbus_message_unref(reply);
    return good;
}

static int bdm_delete(bdm_keyring *k, const bdm_paths *items, const char *keep) {
    for (size_t i = 0; i < items->count; i++) {
        if (keep != NULL && strcmp(items->paths[i], keep) == 0) continue;
        DBusMessage *reply = bdm_send(k, bdm_call(items->paths[i], BDM_ITEM, "Delete"));
        const char *prompt = NULL;
        int good = reply != NULL && dbus_message_get_args(reply, NULL, DBUS_TYPE_OBJECT_PATH, &prompt, DBUS_TYPE_INVALID) &&
                   bdm_prompt(k, prompt, NULL);
        if (reply != NULL) dbus_message_unref(reply);
        if (!good) return 0;
    }
    return 1;
}

/* Answers 1 when the login is saved. */
uint32_t bdm_linux_desktop_logins_save(uint64_t handle, const uint8_t *owner, size_t owner_len, const uint8_t *place,
                                       size_t place_len, const uint8_t *user, size_t user_len, const uint8_t *secret,
                                       size_t secret_len) {
    char *texts[3] = {NULL, NULL, NULL};
    int good = handle != 0 && secret_len < 65536 && bdm_text(owner, owner_len, &texts[0]) &&
               bdm_text(place, place_len, &texts[1]) && bdm_text(user, user_len, &texts[2]);
    if (good) {
        bdm_keyring k;
        bdm_paths old = {0};
        char *collection = NULL;
        char *created = NULL;
        /* Create the replacement first so a failed write never destroys the existing saved login. */
        good = bdm_open_keyring((bdm_logins *)(uintptr_t)handle, &k) && bdm_find(&k, texts[0], texts[1], &old) &&
               (collection = bdm_default_collection(&k)) != NULL &&
               bdm_create(&k, collection, texts[0], texts[1], texts[2], secret, secret_len, &created);
        /* Without the name of the new one it could be the old one that the keyring wrote over, so the old ones stay. */
        if (good && created != NULL) (void)bdm_delete(&k, &old, created);
        free(created);
        free(collection);
        bdm_free_paths(&old);
        bdm_close_keyring(&k);
    }
    for (int i = 0; i < 3; i++) free(texts[i]);
    return good != 0;
}

/* Answers 1 when no login of the place is left. */
uint32_t bdm_linux_desktop_logins_forget(uint64_t handle, const uint8_t *owner, size_t owner_len, const uint8_t *place,
                                         size_t place_len) {
    char *texts[2] = {NULL, NULL};
    int good = handle != 0 && bdm_text(owner, owner_len, &texts[0]) && bdm_text(place, place_len, &texts[1]);
    if (good) {
        bdm_keyring k;
        bdm_paths old = {0};
        good = bdm_open_keyring((bdm_logins *)(uintptr_t)handle, &k) && bdm_find(&k, texts[0], texts[1], &old) &&
               bdm_delete(&k, &old, NULL);
        bdm_free_paths(&old);
        bdm_close_keyring(&k);
    }
    free(texts[0]);
    free(texts[1]);
    return good != 0;
}
