#define WIN32_LEAN_AND_MEAN
#define COBJMACROS
#include <windows.h>
#include <objbase.h>
#include <sddl.h>
#include <shobjidl.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

#include "text_win32.h"

#define BDM_MAX_MESSAGE 32768u
#define BDM_MAX_WAITING 64u
#define BDM_FORWARD_MS 2000
/* Shorter than BDM_FORWARD_MS, so that one silent client does not make the next one fail. */
#define BDM_CLIENT_MS 1000
#define BDM_RETRY_MS 20

typedef struct {
    uint8_t *text;
    uint32_t len;
} bdm_message;

typedef struct {
    SRWLOCK lock;
    wchar_t *mutex_name;
    wchar_t *pipe_name;
    BOOL claimed;
    HANDLE mutex;
    HANDLE pipe; /* INVALID_HANDLE_VALUE without a server */
    HANDLE stop; /* manual-reset event */
    HANDLE thread;
    bdm_message waiting[BDM_MAX_WAITING];
    uint32_t first;
    uint32_t count;
} bdm_instance;

static bdm_instance *bdm_instance_of(uint64_t instance) { return (bdm_instance *)(uintptr_t)instance; }

/* The caller frees *out. */
static uint32_t bdm_user(HANDLE process, TOKEN_USER **out) {
    HANDLE token = NULL;
    if (!OpenProcessToken(process, TOKEN_QUERY, &token)) return GetLastError();
    DWORD need = 0;
    uint32_t code = 0;
    GetTokenInformation(token, TokenUser, NULL, 0, &need);
    TOKEN_USER *user = need == 0 ? NULL : malloc(need);
    if (user == NULL) code = need == 0 ? GetLastError() : ERROR_NOT_ENOUGH_MEMORY;
    else if (!GetTokenInformation(token, TokenUser, user, need, &need)) code = GetLastError();
    CloseHandle(token);
    if (code != 0) free(user);
    else *out = user;
    return code;
}

/* 1 only when it is certain that process `pid` runs as the current user. */
uint32_t bdm_system_same_user(uint32_t pid) {
    HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
    if (process == NULL) return 0;
    TOKEN_USER *theirs = NULL;
    TOKEN_USER *ours = NULL;
    uint32_t same = bdm_user(process, &theirs) == 0 && bdm_user(GetCurrentProcess(), &ours) == 0 &&
                    EqualSid(theirs->User.Sid, ours->User.Sid);
    free(theirs);
    free(ours);
    CloseHandle(process);
    return same;
}

/* Access for the current user only. The caller calls LocalFree on *out. */
static uint32_t bdm_private(PSECURITY_DESCRIPTOR *out) {
    TOKEN_USER *user = NULL;
    uint32_t code = bdm_user(GetCurrentProcess(), &user);
    if (code != 0) return code;
    wchar_t *sid = NULL;
    if (!ConvertSidToStringSidW(user->User.Sid, &sid)) code = GetLastError();
    free(user);
    if (code != 0) return code;
    wchar_t sddl[SECURITY_MAX_SID_STRING_CHARACTERS + 32];
    int len = swprintf(sddl, sizeof(sddl) / sizeof(sddl[0]), L"D:P(A;;FA;;;%ls)", sid);
    LocalFree(sid);
    if (len <= 0) return ERROR_INVALID_SID;
    return ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl, SDDL_REVISION_1, out, NULL) ? 0 : GetLastError();
}

/* Waits for overlapped I/O that just started. `stop` may be NULL. After the return the I/O is over in every case. */
static uint32_t bdm_finish(HANDLE pipe, OVERLAPPED *op, BOOL started, HANDLE stop, DWORD ms, DWORD *got) {
    if (!started && GetLastError() != ERROR_IO_PENDING) return GetLastError();
    HANDLE events[2] = {op->hEvent, stop};
    DWORD woke = WaitForMultipleObjects(stop != NULL ? 2 : 1, events, FALSE, ms);
    if (woke != WAIT_OBJECT_0) {
        CancelIoEx(pipe, op);
        GetOverlappedResult(pipe, op, got, TRUE);
        return woke == WAIT_TIMEOUT ? ERROR_TIMEOUT : ERROR_OPERATION_ABORTED;
    }
    return GetOverlappedResult(pipe, op, got, TRUE) ? 0 : GetLastError();
}

static DWORD bdm_left(uint64_t deadline) {
    uint64_t now = GetTickCount64();
    return now >= deadline ? 0 : (DWORD)(deadline - now);
}

/* Moves exactly `len` bytes: into `into`, or out of `from` when `into` is NULL. */
static uint32_t bdm_transfer(HANDLE pipe, HANDLE event, HANDLE stop, uint64_t deadline, void *into, const void *from,
                             DWORD len) {
    DWORD done = 0;
    while (done < len) {
        OVERLAPPED op = {0};
        op.hEvent = event;
        BOOL started = into != NULL ? ReadFile(pipe, (uint8_t *)into + done, len - done, NULL, &op)
                                    : WriteFile(pipe, (const uint8_t *)from + done, len - done, NULL, &op);
        DWORD got = 0;
        uint32_t code = bdm_finish(pipe, &op, started, stop, bdm_left(deadline), &got);
        if (code != 0) return code;
        if (got == 0) return ERROR_NO_DATA;
        done += got;
    }
    return 0;
}

/* Takes ownership of `text` when it answers 1. */
static uint8_t bdm_put(bdm_instance *s, uint8_t *text, uint32_t len) {
    AcquireSRWLockExclusive(&s->lock);
    uint8_t taken = s->count < BDM_MAX_WAITING;
    if (taken) {
        bdm_message *slot = &s->waiting[(s->first + s->count) % BDM_MAX_WAITING];
        slot->text = text;
        slot->len = len;
        s->count++;
    }
    ReleaseSRWLockExclusive(&s->lock);
    return taken;
}

/* One client: a 4-byte length, the text, then one byte back that is 1 when the message was taken. */
static void bdm_serve_client(bdm_instance *s, HANDLE event) {
    uint64_t deadline = GetTickCount64() + BDM_CLIENT_MS;
    uint32_t len = 0;
    if (bdm_transfer(s->pipe, event, s->stop, deadline, &len, NULL, sizeof(len)) != 0 || len > BDM_MAX_MESSAGE) return;
    uint8_t *text = malloc(len == 0 ? 1 : len);
    if (text == NULL) return;
    if (bdm_transfer(s->pipe, event, s->stop, deadline, text, NULL, len) != 0 ||
        (len > 0 && MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)text, (int)len, NULL, 0) == 0)) {
        free(text);
        return;
    }
    uint8_t answer = bdm_put(s, text, len);
    if (!answer) free(text);
    if (bdm_transfer(s->pipe, event, s->stop, deadline, NULL, &answer, 1) != 0) return;
    /* A disconnect throws away what the client has not read, so the client hangs up first. */
    bdm_transfer(s->pipe, event, s->stop, deadline, &answer, NULL, 1);
}

static DWORD WINAPI bdm_serve(void *context) {
    bdm_instance *s = context;
    HANDLE event = CreateEventW(NULL, TRUE, FALSE, NULL);
    if (event == NULL) return 0;
    while (WaitForSingleObject(s->stop, 0) != WAIT_OBJECT_0) {
        OVERLAPPED op = {0};
        op.hEvent = event;
        DWORD got = 0;
        BOOL started = ConnectNamedPipe(s->pipe, &op);
        uint32_t code = bdm_finish(s->pipe, &op, started, s->stop, INFINITE, &got);
        if (code == 0 || code == ERROR_PIPE_CONNECTED) bdm_serve_client(s, event);
        /* ERROR_NO_DATA: the client has already gone. */
        else if (code != ERROR_NO_DATA) WaitForSingleObject(s->stop, BDM_RETRY_MS);
        DisconnectNamedPipe(s->pipe);
    }
    CloseHandle(event);
    return 0;
}

static wchar_t *bdm_join(const wchar_t *prefix, const wchar_t *name, const wchar_t *suffix) {
    size_t units = wcslen(prefix) + wcslen(name) + wcslen(suffix) + 1;
    wchar_t *out = calloc(units, sizeof(wchar_t));
    if (out != NULL) swprintf(out, units, L"%ls%ls%ls", prefix, name, suffix);
    return out;
}

/* Returns 0 only when memory or handles ran out. */
uint64_t bdm_system_open(const uint8_t *name, size_t len) {
    wchar_t *wide = NULL;
    if (bdm_wide(name, len, &wide) != 0) return 0;
    DWORD session = 0;
    wchar_t suffix[16];
    bdm_instance *s = NULL;
    /* Pipe names are shared by all sessions of the PC. */
    if (ProcessIdToSessionId(GetCurrentProcessId(), &session) && swprintf(suffix, 16, L"-%lu", session) > 0) {
        s = calloc(1, sizeof(*s));
    }
    if (s != NULL) {
        InitializeSRWLock(&s->lock);
        s->pipe = INVALID_HANDLE_VALUE;
        s->mutex_name = bdm_join(L"Local\\", wide, L"");
        s->pipe_name = bdm_join(L"\\\\.\\pipe\\", wide, suffix);
        s->stop = CreateEventW(NULL, TRUE, FALSE, NULL);
        if (s->mutex_name == NULL || s->pipe_name == NULL || s->stop == NULL) {
            free(s->mutex_name);
            free(s->pipe_name);
            if (s->stop != NULL) CloseHandle(s->stop);
            free(s);
            s = NULL;
        }
    }
    free(wide);
    return (uint64_t)(uintptr_t)s;
}

/* The caller holds the lock. Without a pipe this process still counts as the first one. */
static void bdm_listen(bdm_instance *s) {
    SECURITY_ATTRIBUTES access = {sizeof(access), NULL, FALSE};
    if (bdm_private(&access.lpSecurityDescriptor) != 0) return;
    s->pipe = CreateNamedPipeW(s->pipe_name, PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | FILE_FLAG_FIRST_PIPE_INSTANCE,
                               PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS, 1,
                               1, BDM_MAX_MESSAGE + sizeof(uint32_t), 0, &access);
    LocalFree(access.lpSecurityDescriptor);
    if (s->pipe == INVALID_HANDLE_VALUE) return;
    s->thread = CreateThread(NULL, 0, bdm_serve, s, 0, NULL);
    if (s->thread == NULL) {
        CloseHandle(s->pipe);
        s->pipe = INVALID_HANDLE_VALUE;
    }
}

uint32_t bdm_system_claim(uint64_t instance) {
    bdm_instance *s = bdm_instance_of(instance);
    /* Better two windows than an app that does not start. */
    if (s == NULL) return 1;
    AcquireSRWLockExclusive(&s->lock);
    if (!s->claimed) {
        HANDLE mutex = CreateMutexW(NULL, FALSE, s->mutex_name);
        DWORD code = GetLastError();
        if (mutex != NULL && code == ERROR_ALREADY_EXISTS) {
            CloseHandle(mutex);
        } else if (mutex != NULL || code != ERROR_ACCESS_DENIED) {
            /* Access denied means that it exists, for example because the first process runs elevated. */
            s->mutex = mutex;
            s->claimed = TRUE;
            bdm_listen(s);
        }
    }
    uint32_t claimed = s->claimed != FALSE;
    ReleaseSRWLockExclusive(&s->lock);
    return claimed;
}

static HANDLE bdm_connect(const wchar_t *name, uint64_t deadline) {
    for (;;) {
        /* Identification: the server can see who calls but cannot act as this user. */
        HANDLE pipe = CreateFileW(name, GENERIC_READ | GENERIC_WRITE, 0, NULL, OPEN_EXISTING,
                                  FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, NULL);
        if (pipe != INVALID_HANDLE_VALUE) return pipe;
        DWORD code = GetLastError();
        /* A first process that has just started has the mutex a moment before it has the pipe. */
        if (code != ERROR_PIPE_BUSY && code != ERROR_FILE_NOT_FOUND) return INVALID_HANDLE_VALUE;
        if (bdm_left(deadline) == 0) return INVALID_HANDLE_VALUE;
        Sleep(BDM_RETRY_MS);
    }
}

uint32_t bdm_system_forward(uint64_t instance, const uint8_t *text, size_t len) {
    bdm_instance *s = bdm_instance_of(instance);
    if (s == NULL || len > BDM_MAX_MESSAGE) return 0;
    uint64_t deadline = GetTickCount64() + BDM_FORWARD_MS;
    HANDLE event = CreateEventW(NULL, TRUE, FALSE, NULL);
    if (event == NULL) return 0;
    uint8_t answer = 0;
    HANDLE pipe = bdm_connect(s->pipe_name, deadline);
    if (pipe != INVALID_HANDLE_VALUE) {
        ULONG server = 0;
        uint32_t size = (uint32_t)len;
        if (GetNamedPipeServerProcessId(pipe, &server) && bdm_system_same_user(server)) {
            /* Windows refuses this when this process may not take the foreground itself. The message still counts. */
            AllowSetForegroundWindow(server);
            if (bdm_transfer(pipe, event, NULL, deadline, NULL, &size, sizeof(size)) != 0 ||
                bdm_transfer(pipe, event, NULL, deadline, NULL, text, size) != 0 ||
                bdm_transfer(pipe, event, NULL, deadline, &answer, NULL, 1) != 0) {
                answer = 0;
            }
        }
        CloseHandle(pipe);
    }
    CloseHandle(event);
    return answer == 1;
}

/* Copies the oldest message and answers 1, or answers 0 when none waits. */
uint32_t bdm_system_take(uint64_t instance, uint8_t *out, size_t len, uint64_t *used) {
    *used = 0;
    bdm_instance *s = bdm_instance_of(instance);
    if (s == NULL || len < BDM_MAX_MESSAGE) return 0;
    AcquireSRWLockExclusive(&s->lock);
    bdm_message message = {0};
    uint32_t any = s->count > 0;
    if (any) {
        message = s->waiting[s->first];
        s->first = (s->first + 1) % BDM_MAX_WAITING;
        s->count--;
    }
    ReleaseSRWLockExclusive(&s->lock);
    if (any) memcpy(out, message.text, message.len);
    *used = message.len;
    free(message.text);
    return any;
}

void bdm_system_close(uint64_t instance) {
    bdm_instance *s = bdm_instance_of(instance);
    if (s == NULL) return;
    SetEvent(s->stop);
    if (s->thread != NULL) {
        WaitForSingleObject(s->thread, INFINITE);
        CloseHandle(s->thread);
    }
    /* The pipe goes first: a new first process creates its own pipe as soon as it has the mutex. */
    if (s->pipe != INVALID_HANDLE_VALUE) CloseHandle(s->pipe);
    if (s->mutex != NULL) CloseHandle(s->mutex);
    CloseHandle(s->stop);
    for (uint32_t i = 0; i < s->count; i++) free(s->waiting[(s->first + i) % BDM_MAX_WAITING].text);
    free(s->mutex_name);
    free(s->pipe_name);
    free(s);
}

typedef struct {
    const wchar_t *title;
    wchar_t *text;
    int units;
    HWND found;
    HWND hidden;
} bdm_search;

static BOOL CALLBACK bdm_match(HWND window, LPARAM context) {
    bdm_search *search = (bdm_search *)context;
    DWORD owner = 0;
    GetWindowThreadProcessId(window, &owner);
    if (owner != GetCurrentProcessId()) return TRUE;
    /* GetWindowTextW would send a message and wait for the thread of the window. */
    InternalGetWindowText(window, search->text, search->units);
    if (wcscmp(search->text, search->title) != 0) return TRUE;
    if (!IsWindowVisible(window)) {
        search->hidden = window;
        return TRUE;
    }
    search->found = window;
    return FALSE;
}

/* The window of this process with exactly this title. A visible one comes first. */
static HWND bdm_find_window(const uint8_t *title, size_t len) {
    wchar_t *wide = NULL;
    if (bdm_wide(title, len, &wide) != 0) return 0;
    /* One unit more than the title, so that a longer title does not look equal. */
    int units = (int)wcslen(wide) + 2;
    bdm_search search = {wide, calloc((size_t)units, sizeof(wchar_t)), units, NULL, NULL};
    if (search.text != NULL) EnumWindows(bdm_match, (LPARAM)&search);
    free(search.text);
    free(wide);
    return search.found != NULL ? search.found : search.hidden;
}

/* Windows lets a program take the front only when the user has just used it. After a download in the browser that is the
   browser, which cannot pass its right on, so this thread shares the input of the front window for this one step. */
static void bdm_take_front(HWND window) {
    SetForegroundWindow(window);
    HWND front = GetForegroundWindow();
    if (front == NULL || front == window || IsHungAppWindow(front)) return;
    DWORD own = GetCurrentThreadId();
    DWORD win_thread = GetWindowThreadProcessId(window, NULL);
    DWORD other = GetWindowThreadProcessId(front, NULL);
    if (other == 0 || other == win_thread || win_thread != own || !AttachThreadInput(own, other, TRUE)) return;
    BringWindowToTop(window);
    SetForegroundWindow(window);
    AttachThreadInput(own, other, FALSE);
}

uint32_t bdm_system_show_window(const uint8_t *title, size_t len) {
    HWND window = bdm_find_window(title, len);
    if (window == NULL) return 0;
    if (IsIconic(window)) ShowWindow(window, SW_RESTORE);
    else if (!IsWindowVisible(window)) ShowWindow(window, SW_SHOW);
    bdm_take_front(window);
    return 1;
}

uint64_t bdm_system_front(const uint8_t *title, size_t len) {
    HWND front = GetForegroundWindow();
    return front == NULL || front == bdm_find_window(title, len) ? 0 : (uint64_t)(uintptr_t)front;
}

uint32_t bdm_system_give_front(const uint8_t *title, size_t len, uint64_t window) {
    HWND own = bdm_find_window(title, len), back = (HWND)(uintptr_t)window;
    if (own == NULL || GetForegroundWindow() != own) return 0;
    if (back == NULL || !IsWindow(back) || !IsWindowVisible(back) || IsIconic(back)) return 0;
    return SetForegroundWindow(back) != FALSE;
}

/* Windows shows its own picture for a window class without an icon, even when the program has one. */
uint32_t bdm_system_show_icon(const uint8_t *title, size_t len) {
    HWND window = bdm_find_window(title, len);
    if (window == NULL) return 0;
    UINT dpi = GetDpiForWindow(window);
    const struct { WPARAM kind; int size; } icons[] = {{ICON_SMALL, SM_CXSMICON}, {ICON_BIG, SM_CXICON}};
    uint32_t shown = 0;
    for (int i = 0; i < 2; i++) {
        int size = GetSystemMetricsForDpi(icons[i].size, dpi);
        HANDLE icon = LoadImageW(GetModuleHandleW(NULL), MAKEINTRESOURCEW(1), IMAGE_ICON, size, size, LR_SHARED);
        if (icon == NULL) continue;
        SendMessageW(window, WM_SETICON, icons[i].kind, (LPARAM)icon);
        shown++;
    }
    return shown == 2;
}

/* The taskbar belongs to the thread of the window, and so does this object. */
uint32_t bdm_system_progress(const uint8_t *title, size_t len, uint32_t state, uint32_t permille) {
    static __thread ITaskbarList3 *bar;
    static __thread int tried;
    HWND window = bdm_find_window(title, len);
    if (window == NULL) return ERROR_INVALID_WINDOW_HANDLE;
    if (!tried) {
        tried = 1;
        (void)CoInitializeEx(NULL, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
        if (FAILED(CoCreateInstance(&CLSID_TaskbarList, NULL, CLSCTX_INPROC_SERVER, &IID_ITaskbarList3, (void **)&bar))) bar = NULL;
        if (bar != NULL && FAILED(ITaskbarList3_HrInit(bar))) {
            ITaskbarList3_Release(bar);
            bar = NULL;
        }
    }
    if (bar == NULL) return ERROR_NOT_SUPPORTED;
    HRESULT hr = ITaskbarList3_SetProgressState(bar, window, state == 0 ? TBPF_NOPROGRESS : state == 1 ? TBPF_INDETERMINATE : TBPF_NORMAL);
    if (SUCCEEDED(hr) && state == 2) hr = ITaskbarList3_SetProgressValue(bar, window, permille, 1000);
    return SUCCEEDED(hr) ? 0 : ERROR_GEN_FAILURE;
}

/* The functions below are for tests. */

/* Outside the screen and without the focus. */
uint64_t bdm_system_test_window(const uint8_t *title, size_t len) {
    wchar_t *wide = NULL;
    if (bdm_wide(title, len, &wide) != 0) return 0;
    HWND window = CreateWindowExW(WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, L"STATIC", wide, WS_OVERLAPPEDWINDOW, -30000,
                                  -30000, 200, 100, NULL, NULL, NULL, NULL);
    free(wide);
    if (window != NULL) ShowWindow(window, SW_SHOWMINNOACTIVE);
    return (uint64_t)(uintptr_t)window;
}

uint32_t bdm_system_test_minimized(uint64_t window) { return IsIconic((HWND)(uintptr_t)window) != FALSE; }

uint32_t bdm_system_test_hide(uint64_t window) {
    ShowWindow((HWND)(uintptr_t)window, SW_HIDE);
    return IsWindowVisible((HWND)(uintptr_t)window) == FALSE;
}

void bdm_system_test_window_close(uint64_t window) { DestroyWindow((HWND)(uintptr_t)window); }
