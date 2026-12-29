#define WIN32_LEAN_AND_MEAN
#define COBJMACROS
#include <windows.h>
#include <objbase.h>
#include <shellapi.h>
#include <shlobj.h>
#include <shobjidl.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "text_win32.h"

#define BDM_MAX_RUNNING 8

enum { BDM_OPEN, BDM_SHOW, BDM_PAGE, BDM_CHOOSE };
enum { BDM_NONE, BDM_CHOSEN, BDM_NOT_CHOSEN, BDM_MISSING, BDM_FAILED };

typedef struct bdm_event {
    struct bdm_event *next;
    uint32_t kind;
    size_t len;
    uint8_t text[];
} bdm_event;

/* Every running thread holds a reference, because a dialog can outlive the layer. */
typedef struct {
    SRWLOCK lock;
    uint32_t refs;
    int choosing;
    bdm_event *first;
    bdm_event *last;
} bdm_shell;

typedef struct {
    bdm_shell *shell;
    uint32_t action;
    uint32_t show;
    HWND owner;
    wchar_t *path;
    wchar_t *title;
    bdm_event *failure;
} bdm_job;

static bdm_event *bdm_event_new(uint32_t kind, const void *text, size_t len) {
    bdm_event *event = malloc(sizeof(bdm_event) + len);
    if (event == NULL) return NULL;
    event->next = NULL;
    event->kind = kind;
    event->len = len;
    if (len > 0) memcpy(event->text, text, len);
    return event;
}

static void bdm_shell_release(bdm_shell *shell) {
    AcquireSRWLockExclusive(&shell->lock);
    uint32_t left = --shell->refs;
    ReleaseSRWLockExclusive(&shell->lock);
    if (left > 0) return;
    while (shell->first != NULL) {
        bdm_event *next = shell->first->next;
        free(shell->first);
        shell->first = next;
    }
    free(shell);
}

static void bdm_shell_push(bdm_shell *shell, bdm_event *event) {
    if (event == NULL) return;
    AcquireSRWLockExclusive(&shell->lock);
    if (shell->last == NULL) shell->first = event;
    else shell->last->next = event;
    shell->last = event;
    ReleaseSRWLockExclusive(&shell->lock);
}

static void bdm_job_free(bdm_job *job) {
    free(job->path);
    free(job->title);
    free(job->failure);
    free(job);
}

/* A Win32 error code. */
static uint32_t bdm_shell_open_file(const bdm_job *job) {
    DWORD attributes = GetFileAttributesW(job->path);
    if (attributes == INVALID_FILE_ATTRIBUTES) return GetLastError();
    SHELLEXECUTEINFOW info = {.cbSize = sizeof(info)};
    /* The thread ends right after the call, so Windows must finish inside it. */
    info.fMask = SEE_MASK_NOASYNC;
    info.lpFile = job->path;
    info.nShow = (int)job->show;
    return ShellExecuteExW(&info) ? 0 : GetLastError();
}

/* The caller has checked that it is an HTTP or HTTPS address. */
static uint32_t bdm_shell_open_page(const bdm_job *job) {
    SHELLEXECUTEINFOW info = {.cbSize = sizeof(info)};
    info.fMask = SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI;
    info.lpFile = job->path;
    info.nShow = (int)job->show;
    return ShellExecuteExW(&info) ? 0 : GetLastError();
}

static size_t bdm_shell_wlen(const wchar_t *text) {
    size_t len = 0;
    while (text[len] != L'\0') len++;
    return len;
}

static int bdm_shell_wstarts(const wchar_t *text, const wchar_t *prefix) {
    size_t at = 0;
    while (prefix[at] != L'\0') {
        wchar_t c = text[at];
        wchar_t p = prefix[at];
        if (c == L'\0') return 0;
        if (c >= L'a' && c <= L'z') c = (wchar_t)(c - L'a' + L'A');
        if (p >= L'a' && p <= L'z') p = (wchar_t)(p - L'a' + L'A');
        if (c != p) return 0;
        at++;
    }
    return 1;
}

/* The path as `SHParseDisplayName` takes it: backslashes only, and no `\\?\` or `\\.\` prefix.
   Blood paths join with '/', which the file APIs accept but the shell namespace parser refuses
   (E_INVALIDARG), and a long-path prefix is refused the same way. `\\?\UNC\share` becomes
   `\\share`. The caller frees the result. */
static wchar_t *bdm_shell_display_path(const wchar_t *path) {
    const wchar_t *use = path;
    size_t lead = 0;
    if (bdm_shell_wstarts(path, L"\\\\?\\UNC\\") || bdm_shell_wstarts(path, L"\\\\.\\UNC\\")) {
        use = path + 8;
        lead = 2;
    } else if (bdm_shell_wstarts(path, L"\\\\?\\") || bdm_shell_wstarts(path, L"\\\\.\\")) {
        use = path + 4;
    }
    size_t len = bdm_shell_wlen(use);
    wchar_t *out = calloc(len + lead + 1, sizeof(wchar_t));
    if (out == NULL) return NULL;
    size_t at = 0;
    while (at < lead) out[at++] = L'\\';
    for (size_t i = 0; i < len; i++) {
        wchar_t c = use[i];
        out[at++] = c == L'/' ? L'\\' : c;
    }
    return out;
}

static uint32_t bdm_shell_show(const bdm_job *job) {
    if (GetFileAttributesW(job->path) == INVALID_FILE_ATTRIBUTES) return GetLastError();
    wchar_t *display = bdm_shell_display_path(job->path);
    if (display == NULL) return ERROR_NOT_ENOUGH_MEMORY;
    PIDLIST_ABSOLUTE item = NULL;
    HRESULT hr = SHParseDisplayName(display, NULL, &item, 0, NULL);
    free(display);
    if (SUCCEEDED(hr)) hr = SHOpenFolderAndSelectItems(item, 0, NULL, 0);
    ILFree(item);
    return SUCCEEDED(hr) ? 0 : ERROR_GEN_FAILURE;
}

/* NULL when the user chose no folder. */
static bdm_event *bdm_shell_choose(const bdm_job *job) {
    IFileOpenDialog *dialog = NULL;
    IShellItem *start = NULL;
    IShellItem *result = NULL;
    wchar_t *path = NULL;
    bdm_event *event = NULL;
    DWORD options = 0;

    if (FAILED(CoCreateInstance(&CLSID_FileOpenDialog, NULL, CLSCTX_INPROC_SERVER, &IID_IFileOpenDialog, (void **)&dialog)))
        return NULL;
    if (FAILED(IFileOpenDialog_GetOptions(dialog, &options)) ||
        FAILED(IFileOpenDialog_SetOptions(dialog, options | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST)))
        goto done;
    IFileOpenDialog_SetTitle(dialog, job->title);
    if (job->path != NULL) {
        wchar_t *display = bdm_shell_display_path(job->path);
        if (display != NULL && SUCCEEDED(SHCreateItemFromParsingName(display, NULL, &IID_IShellItem, (void **)&start)))
            IFileOpenDialog_SetFolder(dialog, start);
        free(display);
    }
    if (FAILED(IFileOpenDialog_Show(dialog, job->owner)) || FAILED(IFileOpenDialog_GetResult(dialog, &result)) ||
        FAILED(IShellItem_GetDisplayName(result, SIGDN_FILESYSPATH, &path)))
        goto done;

    int bytes = WideCharToMultiByte(CP_UTF8, 0, path, -1, NULL, 0, NULL, NULL);
    char *text = bytes > 1 ? malloc((size_t)bytes) : NULL;
    if (text != NULL && WideCharToMultiByte(CP_UTF8, 0, path, -1, text, bytes, NULL, NULL) == bytes)
        event = bdm_event_new(BDM_CHOSEN, text, (size_t)bytes - 1);
    free(text);

done:
    CoTaskMemFree(path);
    if (result != NULL) IShellItem_Release(result);
    if (start != NULL) IShellItem_Release(start);
    IFileOpenDialog_Release(dialog);
    return event;
}

static int bdm_is_missing(uint32_t code) {
    return code == ERROR_FILE_NOT_FOUND || code == ERROR_PATH_NOT_FOUND || code == ERROR_NOT_READY ||
           code == ERROR_BAD_NETPATH || code == ERROR_BAD_NET_NAME;
}

static DWORD WINAPI bdm_shell_run(void *argument) {
    bdm_job *job = argument;
    bdm_shell *shell = job->shell;
    HRESULT com = CoInitializeEx(NULL, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);

    if (job->action == BDM_CHOOSE) {
        bdm_event *event = SUCCEEDED(com) ? bdm_shell_choose(job) : NULL;
        if (event == NULL) {
            event = job->failure;
            job->failure = NULL;
        }
        AcquireSRWLockExclusive(&shell->lock);
        shell->choosing = 0;
        ReleaseSRWLockExclusive(&shell->lock);
        bdm_shell_push(shell, event);
    } else {
        uint32_t code = job->action == BDM_OPEN   ? bdm_shell_open_file(job)
                        : job->action == BDM_PAGE ? bdm_shell_open_page(job)
                                                  : bdm_shell_show(job);
        /* ERROR_CANCELLED: the user said no to a warning of Windows. */
        if (code != 0 && code != ERROR_CANCELLED) {
            if (bdm_is_missing(code)) job->failure->kind = BDM_MISSING;
            bdm_shell_push(shell, job->failure);
            job->failure = NULL;
        }
    }

    if (SUCCEEDED(com)) CoUninitialize();
    bdm_job_free(job);
    bdm_shell_release(shell);
    return 0;
}

uint64_t bdm_system_shell_open(void) {
    bdm_shell *shell = calloc(1, sizeof(*shell));
    if (shell == NULL) return 0;
    InitializeSRWLock(&shell->lock);
    shell->refs = 1;
    return (uint64_t)(uintptr_t)shell;
}

void bdm_system_shell_close(uint64_t handle) {
    if (handle != 0) bdm_shell_release((bdm_shell *)(uintptr_t)handle);
}

/* Takes `job` in every case. */
static uint32_t bdm_shell_start(bdm_shell *shell, bdm_job *job) {
    int choose = job->action == BDM_CHOOSE;
    AcquireSRWLockExclusive(&shell->lock);
    int free_place = shell->refs <= BDM_MAX_RUNNING && !(choose && shell->choosing);
    if (free_place) {
        shell->refs++;
        if (choose) shell->choosing = 1;
    }
    ReleaseSRWLockExclusive(&shell->lock);

    HANDLE thread = free_place ? CreateThread(NULL, 0, bdm_shell_run, job, 0, NULL) : NULL;
    if (thread != NULL) {
        CloseHandle(thread);
        return 1;
    }
    bdm_job_free(job);
    if (free_place) {
        AcquireSRWLockExclusive(&shell->lock);
        if (choose) shell->choosing = 0;
        ReleaseSRWLockExclusive(&shell->lock);
        bdm_shell_release(shell);
    }
    return 0;
}

/* `what` 0 opens the file, 1 selects it in its folder, 2 opens a web page in the browser. `show` is an SW_ value. Answers 1 when it started. */
uint32_t bdm_system_shell_file(uint64_t handle, uint32_t what, uint32_t show, const uint8_t *path, size_t len) {
    if (handle == 0) return 0;
    bdm_job *job = calloc(1, sizeof(*job));
    if (job == NULL) return 0;
    job->shell = (bdm_shell *)(uintptr_t)handle;
    job->action = what == 2 ? BDM_PAGE : what == 1 ? BDM_SHOW : BDM_OPEN;
    job->show = show;
    job->failure = bdm_event_new(BDM_FAILED, path, len);
    if (job->failure == NULL || bdm_wide(path, len, &job->path) != 0) {
        bdm_job_free(job);
        return 0;
    }
    return bdm_shell_start(job->shell, job);
}

uint32_t bdm_system_shell_choose(uint64_t handle, const uint8_t *title, size_t title_len, const uint8_t *start,
                                 size_t start_len) {
    if (handle == 0) return 0;
    bdm_job *job = calloc(1, sizeof(*job));
    if (job == NULL) return 0;
    job->shell = (bdm_shell *)(uintptr_t)handle;
    job->action = BDM_CHOOSE;
    job->failure = bdm_event_new(BDM_NOT_CHOSEN, NULL, 0);
    if (job->failure == NULL || bdm_wide(title, title_len, &job->title) != 0) {
        bdm_job_free(job);
        return 0;
    }
    /* Without a start folder Windows takes the last one. */
    (void)bdm_wide(start, start_len, &job->path);
    HWND front = GetForegroundWindow();
    DWORD process = 0;
    if (front != NULL && GetWindowThreadProcessId(front, &process) != 0 && process == GetCurrentProcessId())
        job->owner = front;
    return bdm_shell_start(job->shell, job);
}

/* As the user knows it from Explorer: a list of files that a paste copies. `text` has a line feed between two paths, which
   no path of Windows can hold. Answers how many files there are, or -1. */
int64_t bdm_system_shell_copy(const uint8_t *text, size_t len) {
    wchar_t *all = NULL;
    if (bdm_wide(text, len, &all) != 0) return -1;
    size_t room = wcslen(all) + 2;
    HGLOBAL memory = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, sizeof(DROPFILES) + room * sizeof(wchar_t));
    HGLOBAL effect = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, sizeof(DWORD));
    DROPFILES *head = memory != NULL ? GlobalLock(memory) : NULL;
    DWORD *copy = effect != NULL ? GlobalLock(effect) : NULL;
    int64_t count = -1;
    if (head == NULL || copy == NULL) goto done;
    count = 0;
    head->pFiles = sizeof(DROPFILES);
    head->fWide = TRUE;
    *copy = DROPEFFECT_COPY;
    wchar_t *to = (wchar_t *)(void *)(head + 1);
    for (wchar_t *at = all; at != NULL && *at != 0;) {
        wchar_t *end = wcschr(at, L'\n');
        if (end != NULL) *end = 0;
        wchar_t *path = bdm_shell_display_path(at);
        /* A path with a prefix can be shorter than what came in, and never longer. */
        if (path != NULL && GetFileAttributesW(at) != INVALID_FILE_ATTRIBUTES) {
            size_t units = wcslen(path) + 1;
            memcpy(to, path, units * sizeof(wchar_t));
            to += units;
            count++;
        }
        free(path);
        at = end != NULL ? end + 1 : NULL;
    }
done:
    if (head != NULL) GlobalUnlock(memory);
    if (copy != NULL) GlobalUnlock(effect);
    if (count > 0) {
        int open = 0;
        /* Another program can have it for a moment. */
        for (int i = 0; i < 10 && !(open = OpenClipboard(NULL)); i++) Sleep(10);
        if (open && EmptyClipboard() && SetClipboardData(CF_HDROP, memory) != NULL) {
            memory = NULL;
            if (SetClipboardData(RegisterClipboardFormatW(L"Preferred DropEffect"), effect) != NULL) effect = NULL;
        } else {
            count = -1;
        }
        if (open) CloseClipboard();
    }
    if (memory != NULL) GlobalFree(memory);
    if (effect != NULL) GlobalFree(effect);
    free(all);
    return count;
}

/* Answers the kind of the oldest event and removes it, or 0. */
uint32_t bdm_system_shell_event(uint64_t handle, uint8_t *text, size_t room, uint64_t *used) {
    *used = 0;
    if (handle == 0) return BDM_NONE;
    bdm_shell *shell = (bdm_shell *)(uintptr_t)handle;
    AcquireSRWLockExclusive(&shell->lock);
    bdm_event *event = shell->first;
    if (event != NULL) {
        shell->first = event->next;
        if (shell->first == NULL) shell->last = NULL;
    }
    ReleaseSRWLockExclusive(&shell->lock);
    if (event == NULL) return BDM_NONE;
    uint32_t kind = event->kind;
    if (event->len <= room) {
        if (event->len > 0) memcpy(text, event->text, event->len);
        *used = event->len;
    } else if (kind == BDM_CHOSEN) {
        kind = BDM_NOT_CHOSEN;
    }
    free(event);
    return kind;
}

uint32_t bdm_system_reduced_motion(void) {
    BOOL animations = TRUE;
    return SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION, 0, &animations, 0) && !animations;
}

/* For tests: exposes `bdm_shell_display_path` normalization without opening Explorer windows. */
uint32_t bdm_system_test_shell_display_path(const uint8_t *path, size_t len, uint8_t *out, size_t room, uint64_t *used) {
    *used = 0;
    wchar_t *wide = NULL;
    uint32_t code = bdm_wide(path, len, &wide);
    if (code != 0) return code;
    wchar_t *display = bdm_shell_display_path(wide);
    free(wide);
    if (display == NULL) return ERROR_NOT_ENOUGH_MEMORY;
    int bytes = WideCharToMultiByte(CP_UTF8, 0, display, -1, NULL, 0, NULL, NULL);
    if (bytes <= 1 || (size_t)(bytes - 1) > room) {
        free(display);
        return bytes <= 1 ? GetLastError() : ERROR_INSUFFICIENT_BUFFER;
    }
    int wrote = WideCharToMultiByte(CP_UTF8, 0, display, -1, (char *)out, (int)room, NULL, NULL);
    free(display);
    if (wrote <= 0) return GetLastError();
    *used = (uint64_t)(bytes - 1);
    return 0;
}
