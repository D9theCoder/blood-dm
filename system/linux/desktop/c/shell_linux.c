#include "bus_linux.h"

#include <fcntl.h>
#include <limits.h>
#include <libgen.h>
#include <poll.h>
#include <stdio.h>
#include <strings.h>
#include <sys/stat.h>

#define BDM_MAX_RUNNING 8
/* A file manager may have to start first. */
#define BDM_ASK_MS 20000
/* `xdg-open` mostly ends at once. When it does not, a browser runs in it, and all is well. */
#define BDM_OPENER_MS 15000

#define BDM_PORTAL "org.freedesktop.portal.Desktop"
#define BDM_PORTAL_PATH "/org/freedesktop/portal/desktop"
#define BDM_REQUEST "org.freedesktop.portal.Request"

/* The same numbers as in desktop.blood. */
enum { BDM_FILE, BDM_FOLDER, BDM_PAGE, BDM_CHOOSE };
enum { BDM_NONE, BDM_CHOSEN, BDM_NOT_CHOSEN, BDM_MISSING, BDM_FAILED, BDM_NO_DIALOG };

typedef struct bdm_event {
    struct bdm_event *next;
    uint32_t kind;
    size_t len;
    uint8_t text[];
} bdm_event;

/* Every running thread holds a reference, because a dialog can outlive the layer. */
typedef struct {
    pthread_mutex_t lock;
    uint32_t refs;
    int choosing;
    const char *address;
    const char *opener; /* for tests: the only program that opens things, or an empty text for none */
    bdm_event *first;
    bdm_event *last;
} bdm_shell;

typedef struct {
    bdm_shell *shell;
    uint32_t action;
    char *path;
    char *title;
} bdm_job;

static _Thread_local const char *bdm_test_opener;

static void bdm_shell_release(bdm_shell *shell) {
    pthread_mutex_lock(&shell->lock);
    uint32_t left = --shell->refs;
    pthread_mutex_unlock(&shell->lock);
    if (left > 0) return;
    while (shell->first != NULL) {
        bdm_event *next = shell->first->next;
        free(shell->first);
        shell->first = next;
    }
    pthread_mutex_destroy(&shell->lock);
    free(shell);
}

static void bdm_push(bdm_shell *shell, uint32_t kind, const char *text) {
    size_t len = strlen(text);
    bdm_event *event = malloc(sizeof(bdm_event) + len);
    if (event == NULL) return;
    event->next = NULL;
    event->kind = kind;
    event->len = len;
    memcpy(event->text, text, len);
    pthread_mutex_lock(&shell->lock);
    if (shell->last == NULL) shell->first = event;
    else shell->last->next = event;
    shell->last = event;
    pthread_mutex_unlock(&shell->lock);
}

/* The path as a file:// address. The caller frees it. */
static char *bdm_address(const char *path) {
    static const char hex[] = "0123456789ABCDEF";
    char *out = malloc(strlen(path) * 3 + sizeof("file://"));
    if (out == NULL) return NULL;
    char *at = stpcpy(out, "file://");
    for (const uint8_t *from = (const uint8_t *)path; *from != 0; from++) {
        int plain = (*from >= 'a' && *from <= 'z') || (*from >= 'A' && *from <= 'Z') || (*from >= '0' && *from <= '9') ||
                    strchr("/-._~", *from) != NULL;
        if (plain) {
            *at++ = (char)*from;
        } else {
            *at++ = '%';
            *at++ = hex[*from >> 4];
            *at++ = hex[*from & 15];
        }
    }
    *at = 0;
    return out;
}

static int bdm_digit(char c) {
    return c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1;
}

/* The path of a file:// address, or NULL. The caller frees it. */
static char *bdm_path(const char *address) {
    if (strncmp(address, "file:///", 8) != 0) return NULL;
    char *out = strdup(address + 7);
    if (out == NULL) return NULL;
    char *to = out;
    for (const char *from = out; *from != 0; from++) {
        int high = from[0] == '%' ? bdm_digit(from[1]) : -1;
        int low = high >= 0 ? bdm_digit(from[2]) : -1;
        if (low >= 0) {
            *to++ = (char)(high * 16 + low);
            from += 2;
        } else {
            *to++ = *from;
        }
    }
    *to = 0;
    return out;
}

/* Whether opening the file could run it. The mark of the web warns nobody on Linux, so the user sees such a file in
   its folder instead, and starts it there. Non-executable source scripts (.py, .sh, etc.) still open in the user's
   editor rather than being blanket-blocked. */
static int bdm_runs(const char *path, mode_t mode) {
    static const char *const endings[] = {".desktop", ".jar", ".exe", ".msi", ".appimage", ".run"};
    static const char *const sources[] = {".sh", ".bash", ".zsh", ".py", ".rb", ".pl", ".js", ".ts", ".mjs", ".cjs", ".php", ".lua", ".awk"};
    const char *name = strrchr(path, '/');
    const char *dot = strrchr(name != NULL ? name : path, '.');
    for (size_t i = 0; dot != NULL && i < sizeof(endings) / sizeof(endings[0]); i++) {
        if (strcasecmp(dot, endings[i]) == 0) return 1;
    }
    int is_source = 0;
    for (size_t i = 0; dot != NULL && i < sizeof(sources) / sizeof(sources[0]); i++) {
        if (strcasecmp(dot, sources[i]) == 0) {
            is_source = 1;
            break;
        }
    }
    char start[64] = {0};
    int file;
    do file = open(path, O_RDONLY | O_CLOEXEC | O_NONBLOCK);
    while (file < 0 && errno == EINTR);
    if (file < 0) return 0;
    ssize_t got;
    do got = read(file, start, sizeof(start) - 1);
    while (got < 0 && errno == EINTR);
    close(file);
    if (got >= 4 && memcmp(start, "\177ELF", 4) == 0) return 1;
    if (got >= 2 && strstr(start, "[Desktop Entry]") != NULL) return 1;
    if (got >= 2 && memcmp(start, "#!", 2) == 0) {
        /* Non-executable source scripts open safely in an editor; executable or extensionless #! files show in folder. */
        if (is_source && (mode & 0111) == 0) return 0;
        return 1;
    }
    return 0;
}

/* The arguments of a program that may need another WAYLAND_DISPLAY than we have. `env` sets it then, and `program`
   gets the file to start. Every text gets a NUL at its end. The caller frees the result. */
static uint8_t *bdm_arguments(char *program, size_t room, const char *const *args, size_t count, size_t *len) {
    const char *screen = bdm_linux_desktop_screen();
    char env[PATH_MAX];
    uint64_t used = 0;
    int through = screen[0] != 0 && bdm_linux_system_program_find((const uint8_t *)"env", 3, (uint8_t *)env, sizeof(env) - 1, &used) == 0;
    size_t need = strlen(screen) + strlen(program) + 2;
    for (size_t i = 0; i < count; i++) need += strlen(args[i]) + 1;
    uint8_t *out = malloc(need);
    if (out == NULL) return NULL;
    char *at = (char *)out;
    if (through) {
        env[used] = 0;
        at = stpcpy(at, screen) + 1;
        at = stpcpy(at, program) + 1;
        snprintf(program, room, "%s", env);
    }
    for (size_t i = 0; i < count; i++) at = stpcpy(at, args[i]) + 1;
    *len = (size_t)(at - (char *)out);
    return out;
}

static int bdm_find_program(const char *name, char *path, size_t room) {
    uint64_t used = 0;
    if (bdm_linux_system_program_find((const uint8_t *)name, strlen(name), (uint8_t *)path, room - 1, &used) != 0) return 0;
    path[used] = 0;
    return 1;
}

/* Gives a file, a folder or a page to the program that the user chose for it. Answers an event kind, or -1 when this
   PC has no `xdg-open`. */
static int bdm_xdg_open(const bdm_shell *shell, const char *what) {
    char program[PATH_MAX];
    if (shell->opener != NULL) snprintf(program, sizeof(program), "%s", shell->opener);
    else if (!bdm_find_program("xdg-open", program, sizeof(program))) return -1;
    if (program[0] == 0) return -1;
    size_t len = 0;
    uint8_t *args = bdm_arguments(program, sizeof(program), &what, 1, &len);
    uint32_t result = 0;
    uint32_t code = args == NULL ? ENOMEM : bdm_linux_system_launch_and_look(program, args, len, BDM_OPENER_MS, &result);
    free(args);
    if (code != 0) return BDM_FAILED;
    /* 2 is a file that is not there. */
    return result == 0 ? BDM_NONE : result == 2 ? BDM_MISSING : BDM_FAILED;
}

/* The same through the portal, for a system without `xdg-open`. `file` is -1 for a page. */
static int bdm_portal_open(DBusConnection *bus, const char *page, int file) {
    if (bus == NULL) return BDM_FAILED;
    const char *window = "";
    DBusMessage *call = dbus_message_new_method_call(BDM_PORTAL, BDM_PORTAL_PATH, "org.freedesktop.portal.OpenURI",
                                                     file >= 0 ? "OpenFile" : "OpenURI");
    if (call != NULL) {
        DBusMessageIter out, options;
        dbus_message_iter_init_append(call, &out);
        dbus_message_iter_append_basic(&out, DBUS_TYPE_STRING, &window);
        if (file >= 0) dbus_message_iter_append_basic(&out, DBUS_TYPE_UNIX_FD, &file);
        else dbus_message_iter_append_basic(&out, DBUS_TYPE_STRING, &page);
        dbus_message_iter_open_container(&out, DBUS_TYPE_ARRAY, "{sv}", &options);
        dbus_message_iter_close_container(&out, &options);
    }
    DBusMessage *reply = bdm_linux_desktop_ask(bus, call, BDM_ASK_MS, NULL, 0);
    if (reply == NULL) return BDM_FAILED;
    dbus_message_unref(reply);
    return BDM_NONE;
}

static int bdm_missing(int code) { return code == ENOENT || code == ENOTDIR || code == ENXIO || code == ENODEV || code == EHOSTDOWN; }

static int bdm_show(const bdm_shell *shell, DBusConnection *bus, const char *path);

static int bdm_open(const bdm_shell *shell, DBusConnection *bus, const char *path) {
    struct stat about;
    if (stat(path, &about) != 0) return bdm_missing(errno) ? BDM_MISSING : BDM_FAILED;
    if (S_ISREG(about.st_mode) && bdm_runs(path, about.st_mode)) return bdm_show(shell, bus, path);
    int done = bdm_xdg_open(shell, path);
    if (done >= 0) return done;
    int file = open(path, O_RDONLY | O_CLOEXEC | O_NONBLOCK);
    done = file >= 0 ? bdm_portal_open(bus, NULL, file) : BDM_FAILED;
    if (file >= 0) close(file);
    return done;
}

/* Selects the file in the file manager, or else opens its folder. */
static int bdm_show(const bdm_shell *shell, DBusConnection *bus, const char *path) {
    struct stat about;
    if (lstat(path, &about) != 0) return bdm_missing(errno) ? BDM_MISSING : BDM_FAILED;
    char *address = bdm_address(path);
    DBusMessage *call = bus == NULL || address == NULL
                            ? NULL
                            : dbus_message_new_method_call("org.freedesktop.FileManager1", "/org/freedesktop/FileManager1",
                                                           "org.freedesktop.FileManager1", "ShowItems");
    char error[128] = "";
    if (call != NULL) {
        const char *start = "";
        const char **list = (const char **)&address;
        dbus_message_append_args(call, DBUS_TYPE_ARRAY, DBUS_TYPE_STRING, &list, 1, DBUS_TYPE_STRING, &start, DBUS_TYPE_INVALID);
        DBusMessage *reply = bdm_linux_desktop_ask(bus, call, BDM_ASK_MS, error, sizeof(error));
        /* A slow file manager still opens its window. */
        int done = reply != NULL || strcmp(error, DBUS_ERROR_NO_REPLY) == 0;
        if (reply != NULL) dbus_message_unref(reply);
        if (done) {
            free(address);
            return BDM_NONE;
        }
    }
    free(address);
    char *copy = strdup(path);
    int done = copy == NULL ? BDM_FAILED : bdm_xdg_open(shell, dirname(copy));
    free(copy);
    return done < 0 ? BDM_FAILED : done;
}

static int bdm_page(const bdm_shell *shell, DBusConnection *bus, const char *page) {
    int done = bdm_xdg_open(shell, page);
    return done >= 0 ? done : bdm_portal_open(bus, page, -1);
}

/* The first path in the answer of the folder dialog. The caller frees it. */
static char *bdm_first_path(DBusMessageIter *results) {
    DBusMessageIter all;
    dbus_message_iter_recurse(results, &all);
    for (; dbus_message_iter_get_arg_type(&all) == DBUS_TYPE_DICT_ENTRY; dbus_message_iter_next(&all)) {
        DBusMessageIter entry, box, list;
        const char *key = "";
        dbus_message_iter_recurse(&all, &entry);
        dbus_message_iter_get_basic(&entry, &key);
        if (strcmp(key, "uris") != 0 || !dbus_message_iter_next(&entry)) continue;
        dbus_message_iter_recurse(&entry, &box);
        if (dbus_message_iter_get_arg_type(&box) != DBUS_TYPE_ARRAY) continue;
        dbus_message_iter_recurse(&box, &list);
        if (dbus_message_iter_get_arg_type(&list) != DBUS_TYPE_STRING) continue;
        dbus_message_iter_get_basic(&list, &key);
        return bdm_path(key);
    }
    return NULL;
}

/* The folder dialog of the desktop. Answers an event kind, or -1 when the portal has none. */
static int bdm_portal_choose(DBusConnection *bus, const bdm_job *job, char **chosen) {
    if (bus == NULL) return -1;
    static int number;
    char token[32], window[32] = "", handle[256];
    snprintf(token, sizeof(token), "blood_dm_%d", __atomic_add_fetch(&number, 1, __ATOMIC_RELAXED));
    /* With our window the dialog stands in front of it. Wayland has no such number. */
    uint32_t ours = bdm_linux_desktop_x11_window(NULL);
    if (ours != 0) snprintf(window, sizeof(window), "x11:%x", ours);
    /* The answer can come before the reply, so we listen first. */
    const char *self = dbus_bus_get_unique_name(bus);
    if (self == NULL || self[0] == 0) return -1;
    dbus_bus_add_match(bus, "type='signal',sender='" BDM_PORTAL "',interface='" BDM_REQUEST "',member='Response'", NULL);
    snprintf(handle, sizeof(handle), BDM_PORTAL_PATH "/request/%s/%s", self + 1, token);
    for (char *at = handle; *at != 0; at++) {
        if (*at == '.') *at = '_';
    }
    DBusMessage *call = dbus_message_new_method_call(BDM_PORTAL, BDM_PORTAL_PATH, "org.freedesktop.portal.FileChooser", "OpenFile");
    if (call == NULL) return -1;
    DBusMessageIter out, options;
    const char *parent = window, *title = job->title, *word = token;
    dbus_bool_t yes = TRUE;
    dbus_message_iter_init_append(call, &out);
    dbus_message_iter_append_basic(&out, DBUS_TYPE_STRING, &parent);
    dbus_message_iter_append_basic(&out, DBUS_TYPE_STRING, &title);
    dbus_message_iter_open_container(&out, DBUS_TYPE_ARRAY, "{sv}", &options);
    bdm_add_entry(&options, "handle_token", DBUS_TYPE_STRING, &word);
    bdm_add_entry(&options, "modal", DBUS_TYPE_BOOLEAN, &yes);
    bdm_add_entry(&options, "directory", DBUS_TYPE_BOOLEAN, &yes);
    if (job->path != NULL) {
        /* A path is bytes with a NUL at the end, because it need not be UTF-8. */
        const char *key = "current_folder";
        const char *bytes = job->path;
        DBusMessageIter entry, box, data;
        dbus_message_iter_open_container(&options, DBUS_TYPE_DICT_ENTRY, NULL, &entry);
        dbus_message_iter_append_basic(&entry, DBUS_TYPE_STRING, &key);
        dbus_message_iter_open_container(&entry, DBUS_TYPE_VARIANT, "ay", &box);
        dbus_message_iter_open_container(&box, DBUS_TYPE_ARRAY, "y", &data);
        dbus_message_iter_append_fixed_array(&data, DBUS_TYPE_BYTE, &bytes, (int)strlen(bytes) + 1);
        dbus_message_iter_close_container(&box, &data);
        dbus_message_iter_close_container(&entry, &box);
        dbus_message_iter_close_container(&options, &entry);
    }
    dbus_message_iter_close_container(&out, &options);
    DBusMessage *reply = bdm_linux_desktop_ask(bus, call, BDM_ASK_MS, NULL, 0);
    if (reply == NULL) return -1;
    /* An old portal chooses the name of the request itself. */
    const char *path = NULL;
    if (dbus_message_get_args(reply, NULL, DBUS_TYPE_OBJECT_PATH, &path, DBUS_TYPE_INVALID)) {
        snprintf(handle, sizeof(handle), "%s", path);
    }
    dbus_message_unref(reply);
    /* Wait up to 5 minutes so a wedged portal cannot permanently disable the folder picker. */
    int kind = BDM_NONE;
    int64_t deadline = bdm_now_ms() + 300000;
    while (kind == BDM_NONE) {
        DBusMessage *message = dbus_connection_pop_message(bus);
        if (message == NULL) {
            int64_t left = deadline - bdm_now_ms();
            if (left <= 0 || !dbus_connection_read_write(bus, left > 1000 ? 1000 : (int)left)) return BDM_NOT_CHOSEN;
            continue;
        }
        DBusMessageIter in;
        if (dbus_message_is_signal(message, BDM_REQUEST, "Response") && dbus_message_has_path(message, handle) &&
            dbus_message_iter_init(message, &in) && dbus_message_iter_get_arg_type(&in) == DBUS_TYPE_UINT32) {
            dbus_uint32_t code = 2;
            dbus_message_iter_get_basic(&in, &code);
            if (code == 0 && dbus_message_iter_next(&in)) *chosen = bdm_first_path(&in);
            /* 1 is the user, 2 is a portal that could not show the dialog. */
            kind = *chosen != NULL ? BDM_CHOSEN : code == 2 ? -1 : BDM_NOT_CHOSEN;
        }
        dbus_message_unref(message);
    }
    return kind;
}

/* The dialog of a small program of GNOME or KDE. It ends together with us. Answers -1 without one. */
static int bdm_program_choose(const bdm_job *job, char **chosen) {
    char program[PATH_MAX], folder[PATH_MAX + 16];
    const char *start = job->path != NULL ? job->path : "/";
    uint8_t *args = NULL;
    size_t len = 0;
    if (bdm_find_program("kdialog", program, sizeof(program))) {
        const char *list[] = {"--title", job->title, "--getexistingdirectory", start};
        args = bdm_arguments(program, sizeof(program), list, 4, &len);
    } else if (bdm_find_program("zenity", program, sizeof(program))) {
        /* The stroke at the end opens the folder instead of its parent. */
        snprintf(folder, sizeof(folder), "--filename=%s/", start);
        const char *list[] = {"--file-selection", "--directory", "--title", job->title, folder};
        args = bdm_arguments(program, sizeof(program), list, 5, &len);
    }
    uint64_t run = 0, got = 0, used = 0;
    uint32_t code = args == NULL ? ENOENT : bdm_linux_system_program_start((const uint8_t *)program, strlen(program), args, len, &run);
    free(args);
    if (code != 0) return -1;
    char text[PATH_MAX + 2];
    size_t size = 0;
    while (bdm_linux_system_program_read(run, 1000, (uint8_t *)text + size, sizeof(text) - 1 - size, &got) != 0) {
        size += got;
        /* Longer than any path. */
        if (size == sizeof(text) - 1) break;
    }
    uint8_t errors[1];
    code = bdm_linux_system_program_close(run, errors, sizeof(errors), &used);
    text[size] = 0;
    text[strcspn(text, "\n")] = 0;
    if (code != 0 || text[0] != '/') return BDM_NOT_CHOSEN;
    *chosen = strdup(text);
    return *chosen != NULL ? BDM_CHOSEN : BDM_NOT_CHOSEN;
}

static void bdm_job_free(bdm_job *job) {
    free(job->path);
    free(job->title);
    free(job);
}

static void *bdm_shell_run(void *context) {
    bdm_job *job = context;
    bdm_shell *shell = job->shell;
    DBusConnection *bus = bdm_linux_desktop_connect(shell->address);
    if (job->action == BDM_CHOOSE) {
        char *chosen = NULL;
        int kind = bdm_portal_choose(bus, job, &chosen);
        if (kind < 0 && (shell->opener == NULL || shell->opener[0] != 0)) kind = bdm_program_choose(job, &chosen);
        if (kind < 0) kind = BDM_NO_DIALOG;
        pthread_mutex_lock(&shell->lock);
        shell->choosing = 0;
        pthread_mutex_unlock(&shell->lock);
        bdm_push(shell, (uint32_t)kind, chosen != NULL ? chosen : "");
        free(chosen);
    } else {
        int kind = job->action == BDM_FILE   ? bdm_open(shell, bus, job->path)
                   : job->action == BDM_PAGE ? bdm_page(shell, bus, job->path)
                                             : bdm_show(shell, bus, job->path);
        if (kind != BDM_NONE) bdm_push(shell, (uint32_t)kind, job->path);
    }
    bdm_linux_desktop_disconnect(&bus);
    bdm_job_free(job);
    bdm_shell_release(shell);
    return NULL;
}

uint64_t bdm_linux_desktop_shell_open(void) {
    bdm_shell *shell = calloc(1, sizeof(*shell));
    if (shell == NULL) return 0;
    pthread_mutex_init(&shell->lock, NULL);
    shell->refs = 1;
    shell->address = bdm_linux_desktop_test_address();
    shell->opener = bdm_test_opener;
    return (uint64_t)(uintptr_t)shell;
}

void bdm_linux_desktop_shell_close(uint64_t handle) {
    if (handle != 0) bdm_shell_release((bdm_shell *)(uintptr_t)handle);
}

/* Takes `job` in every case. */
static uint32_t bdm_shell_start(bdm_shell *shell, bdm_job *job) {
    int choose = job->action == BDM_CHOOSE;
    pthread_mutex_lock(&shell->lock);
    int free_place = shell->refs <= BDM_MAX_RUNNING && !(choose && shell->choosing);
    if (free_place) {
        shell->refs++;
        if (choose) shell->choosing = 1;
    }
    pthread_mutex_unlock(&shell->lock);
    pthread_t thread;
    if (free_place && bdm_thread(&thread, bdm_shell_run, job) == 0) {
        pthread_detach(thread);
        return 1;
    }
    bdm_job_free(job);
    if (free_place) {
        pthread_mutex_lock(&shell->lock);
        if (choose) shell->choosing = 0;
        pthread_mutex_unlock(&shell->lock);
        bdm_shell_release(shell);
    }
    return 0;
}

/* `what` 0 opens the file, 1 selects it in its folder, 2 opens a web page in the browser. Answers 1 when it started. */
uint32_t bdm_linux_desktop_shell_file(uint64_t handle, uint32_t what, const uint8_t *path, size_t len) {
    if (handle == 0) return 0;
    bdm_job *job = calloc(1, sizeof(*job));
    if (job == NULL) return 0;
    job->shell = (bdm_shell *)(uintptr_t)handle;
    job->action = what == 2 ? BDM_PAGE : what == 1 ? BDM_FOLDER : BDM_FILE;
    if (!bdm_text(path, len, &job->path) || !dbus_validate_utf8(job->path, NULL)) {
        bdm_job_free(job);
        return 0;
    }
    return bdm_shell_start(job->shell, job);
}

uint32_t bdm_linux_desktop_shell_choose(uint64_t handle, const uint8_t *title, size_t title_len, const uint8_t *start,
                                        size_t start_len) {
    if (handle == 0) return 0;
    bdm_job *job = calloc(1, sizeof(*job));
    if (job == NULL) return 0;
    job->shell = (bdm_shell *)(uintptr_t)handle;
    job->action = BDM_CHOOSE;
    if (!bdm_text(title, title_len, &job->title) || !dbus_validate_utf8(job->title, NULL)) {
        bdm_job_free(job);
        return 0;
    }
    /* Without a start folder the dialog takes the last one. */
    if (!bdm_text(start, start_len, &job->path)) job->path = NULL;
    return bdm_shell_start(job->shell, job);
}

/* Answers the kind of the oldest event and removes it, or 0. */
uint32_t bdm_linux_desktop_shell_event(uint64_t handle, uint8_t *text, size_t room, uint64_t *used) {
    *used = 0;
    if (handle == 0) return BDM_NONE;
    bdm_shell *shell = (bdm_shell *)(uintptr_t)handle;
    pthread_mutex_lock(&shell->lock);
    bdm_event *event = shell->first;
    if (event != NULL) {
        shell->first = event->next;
        if (shell->first == NULL) shell->last = NULL;
    }
    pthread_mutex_unlock(&shell->lock);
    if (event == NULL) return BDM_NONE;
    uint32_t kind = event->kind;
    if (event->len <= room) {
        memcpy(text, event->text, event->len);
        *used = event->len;
    } else if (kind == BDM_CHOSEN) {
        kind = BDM_NOT_CHOSEN;
    }
    free(event);
    return kind;
}

/* For tests: the program that the next `open` on this thread takes for `xdg-open`. An empty path stands for a PC that
   has neither that nor a program with a folder dialog. */
void bdm_linux_desktop_test_opener(const uint8_t *path, size_t len) { bdm_test_opener = strndup((const char *)path, len); }
