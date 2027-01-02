#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shellapi.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "text_win32.h"

#define BDM_TRAY_CLASS L"blood-dm-tray"
#define BDM_TRAY_ICON 1u
#define BDM_TRAY_CALL (WM_APP + 1)
#define BDM_TRAY_UPDATE (WM_APP + 2)
#define BDM_TRAY_SAY (WM_APP + 3)
#define BDM_TRAY_EVENTS 16u
#define BDM_TRAY_WAIT_MS 5000

/* The same numbers as in win32.blood. */
enum { BDM_TRAY_OPEN = 1, BDM_TRAY_PAUSE = 2, BDM_TRAY_RESUME = 3, BDM_TRAY_QUIT = 4 };
enum { BDM_TRAY_CAN_PAUSE = 1, BDM_TRAY_CAN_RESUME = 2 };

/* The icon has a thread of its own: Explorer can block for seconds, and an open menu blocks as long as the user wants. */
typedef struct {
    SRWLOCK lock;
    HANDLE thread;
    HANDLE ready;
    HWND window;
    DWORD caller;
    UINT created;
    uint32_t offers;
    uint32_t there;
    uint32_t count;
    uint32_t events[BDM_TRAY_EVENTS];
    wchar_t tip[128];
    /* The next notification. */
    wchar_t title[64];
    wchar_t text[256];
    /* For the thread only. */
    HICON icon;
    wchar_t shown[128];
} bdm_tray;

static bdm_tray *bdm_tray_of(uint64_t tray) { return (bdm_tray *)(uintptr_t)tray; }

static void bdm_tray_push(bdm_tray *t, uint32_t event) {
    AcquireSRWLockExclusive(&t->lock);
    if (t->count < BDM_TRAY_EVENTS) t->events[t->count++] = event;
    DWORD caller = t->caller;
    ReleaseSRWLockExclusive(&t->lock);
    /* The thread of the main window sleeps until its next message. */
    PostThreadMessageW(caller, WM_NULL, 0, 0);
}

static void bdm_tray_set_there(bdm_tray *t, uint32_t there) {
    AcquireSRWLockExclusive(&t->lock);
    t->there = there;
    ReleaseSRWLockExclusive(&t->lock);
}

static NOTIFYICONDATAW bdm_tray_data(HWND window) {
    NOTIFYICONDATAW data = {0};
    data.cbSize = sizeof(data);
    data.hWnd = window;
    data.uID = BDM_TRAY_ICON;
    return data;
}

/* Adds the icon, or changes its text. Tries again with each call while the taskbar is not there. */
static void bdm_tray_update(bdm_tray *t, HWND window) {
    NOTIFYICONDATAW data = bdm_tray_data(window);
    AcquireSRWLockShared(&t->lock);
    uint32_t there = t->there;
    memcpy(data.szTip, t->tip, sizeof(t->tip));
    ReleaseSRWLockShared(&t->lock);
    if (there && wcscmp(data.szTip, t->shown) == 0) return;
    data.uFlags = NIF_TIP | NIF_SHOWTIP;
    if (there) {
        there = Shell_NotifyIconW(NIM_MODIFY, &data) != FALSE;
    }
    if (!there) {
        UINT dpi = GetDpiForWindow(window);
        int size = GetSystemMetricsForDpi(SM_CXSMICON, dpi == 0 ? USER_DEFAULT_SCREEN_DPI : dpi);
        data.hIcon = LoadImageW(GetModuleHandleW(NULL), MAKEINTRESOURCEW(1), IMAGE_ICON, size, size, LR_SHARED);
        if (data.hIcon == NULL) data.hIcon = LoadIconW(NULL, MAKEINTRESOURCEW(32512));
        t->icon = data.hIcon;
        data.uCallbackMessage = BDM_TRAY_CALL;
        data.uFlags |= NIF_ICON | NIF_MESSAGE;
        there = Shell_NotifyIconW(NIM_ADD, &data) != FALSE;
        /* Explorer can answer too late and still have added the icon. */
        if (!there) there = Shell_NotifyIconW(NIM_MODIFY, &data) != FALSE;
        if (there) {
            data.uVersion = NOTIFYICON_VERSION_4;
            Shell_NotifyIconW(NIM_SETVERSION, &data);
        }
    }
    if (there) memcpy(t->shown, data.szTip, sizeof(t->shown));
    bdm_tray_set_there(t, there);
}

/* Windows plays the sound of notifications with it, and shows nothing while the user does not want to be disturbed. */
static void bdm_tray_tell(bdm_tray *t, HWND window) {
    NOTIFYICONDATAW data = bdm_tray_data(window);
    AcquireSRWLockShared(&t->lock);
    uint32_t there = t->there;
    memcpy(data.szInfoTitle, t->title, sizeof(t->title));
    memcpy(data.szInfo, t->text, sizeof(t->text));
    ReleaseSRWLockShared(&t->lock);
    if (!there) return;
    data.uFlags = NIF_INFO;
    if (t->icon != NULL) {
        data.hBalloonIcon = t->icon;
        data.dwInfoFlags = NIIF_USER | NIIF_RESPECT_QUIET_TIME;
    } else {
        data.dwInfoFlags = NIIF_NONE | NIIF_RESPECT_QUIET_TIME;
    }
    Shell_NotifyIconW(NIM_MODIFY, &data);
}

static void bdm_tray_menu(bdm_tray *t, HWND window, int x, int y) {
    AcquireSRWLockShared(&t->lock);
    uint32_t offers = t->offers;
    ReleaseSRWLockShared(&t->lock);
    HMENU menu = CreatePopupMenu();
    if (menu == NULL) return;
    AppendMenuW(menu, MF_STRING, BDM_TRAY_OPEN, L"&Open blood-dm");
    AppendMenuW(menu, MF_SEPARATOR, 0, NULL);
    if (offers & BDM_TRAY_CAN_PAUSE) AppendMenuW(menu, MF_STRING, BDM_TRAY_PAUSE, L"&Pause all");
    if (offers & BDM_TRAY_CAN_RESUME) AppendMenuW(menu, MF_STRING, BDM_TRAY_RESUME, L"&Resume all");
    if (offers != 0) AppendMenuW(menu, MF_SEPARATOR, 0, NULL);
    AppendMenuW(menu, MF_STRING, BDM_TRAY_QUIT, L"&Quit");
    SetMenuDefaultItem(menu, BDM_TRAY_OPEN, FALSE);
    /* Without the foreground the menu does not close when the user clicks elsewhere. */
    SetForegroundWindow(window);
    TrackPopupMenuEx(menu, TPM_RIGHTBUTTON | (GetSystemMetrics(SM_MENUDROPALIGNMENT) ? TPM_RIGHTALIGN : TPM_LEFTALIGN), x, y,
                     window, NULL);
    PostMessageW(window, WM_NULL, 0, 0);
    DestroyMenu(menu);
}

static LRESULT CALLBACK bdm_tray_proc(HWND window, UINT message, WPARAM wide, LPARAM low) {
    if (message == WM_NCCREATE) {
        SetWindowLongPtrW(window, GWLP_USERDATA, (LONG_PTR)((CREATESTRUCTW *)low)->lpCreateParams);
        return DefWindowProcW(window, message, wide, low);
    }
    bdm_tray *t = (bdm_tray *)GetWindowLongPtrW(window, GWLP_USERDATA);
    if (t == NULL) return DefWindowProcW(window, message, wide, low);
    if (message == t->created && message != 0) {
        /* A new taskbar knows none of the old icons. */
        bdm_tray_set_there(t, 0);
        bdm_tray_update(t, window);
        return 0;
    }
    switch (message) {
        case BDM_TRAY_CALL:
            switch (LOWORD(low)) {
                case NIN_SELECT:
                case NIN_KEYSELECT:
                case NIN_BALLOONUSERCLICK:
                case WM_LBUTTONDBLCLK: bdm_tray_push(t, BDM_TRAY_OPEN); break;
                case WM_CONTEXTMENU: bdm_tray_menu(t, window, (short)LOWORD(wide), (short)HIWORD(wide)); break;
                default: break;
            }
            return 0;
        case BDM_TRAY_UPDATE: bdm_tray_update(t, window); return 0;
        case BDM_TRAY_SAY: bdm_tray_tell(t, window); return 0;
        case WM_COMMAND:
            if (LOWORD(wide) >= BDM_TRAY_OPEN && LOWORD(wide) <= BDM_TRAY_QUIT) bdm_tray_push(t, LOWORD(wide));
            return 0;
        case WM_CLOSE:
            EndMenu();
            DestroyWindow(window);
            return 0;
        case WM_DESTROY: {
            NOTIFYICONDATAW data = bdm_tray_data(window);
            Shell_NotifyIconW(NIM_DELETE, &data);
            bdm_tray_set_there(t, 0);
            PostQuitMessage(0);
            return 0;
        }
        default: return DefWindowProcW(window, message, wide, low);
    }
}

static DWORD WINAPI bdm_tray_run(void *context) {
    bdm_tray *t = context;
    WNDCLASSW class = {0};
    class.lpfnWndProc = bdm_tray_proc;
    class.hInstance = GetModuleHandleW(NULL);
    class.lpszClassName = BDM_TRAY_CLASS;
    RegisterClassW(&class);
    t->created = RegisterWindowMessageW(L"TaskbarCreated");
    /* Never shown, but no message-only window: Windows sends TaskbarCreated to top-level windows. */
    HWND window = CreateWindowExW(WS_EX_TOOLWINDOW, BDM_TRAY_CLASS, L"blood-dm tray", WS_POPUP, 0, 0, 0, 0, NULL, NULL,
                                  class.hInstance, t);
    if (window != NULL) ChangeWindowMessageFilterEx(window, t->created, MSGFLT_ALLOW, NULL);
    t->window = window;
    SetEvent(t->ready);
    if (window == NULL) return 0;
    MSG message;
    while (GetMessageW(&message, NULL, 0, 0) > 0) {
        TranslateMessage(&message);
        DispatchMessageW(&message);
    }
    return 0;
}

/* Answers 0 when Windows is out of resources. */
uint64_t bdm_system_tray_open(void) {
    bdm_tray *t = calloc(1, sizeof(*t));
    if (t == NULL) return 0;
    InitializeSRWLock(&t->lock);
    t->ready = CreateEventW(NULL, TRUE, FALSE, NULL);
    if (t->ready == NULL) {
        free(t);
        return 0;
    }
    return (uint64_t)(uintptr_t)t;
}

/* The caller is the thread that wakes up for events. The icon comes a moment later. */
void bdm_system_tray_show(uint64_t tray, const uint8_t *tip, size_t len, uint32_t offers) {
    bdm_tray *t = bdm_tray_of(tray);
    wchar_t *wide = NULL;
    if (t == NULL || bdm_wide(tip, len, &wide) != 0) return;
    AcquireSRWLockExclusive(&t->lock);
    wcsncpy_s(t->tip, 128, wide, _TRUNCATE);
    t->tip[127] = 0;
    t->offers = offers;
    t->caller = GetCurrentThreadId();
    ReleaseSRWLockExclusive(&t->lock);
    free(wide);
    if (t->thread == NULL) {
        t->thread = CreateThread(NULL, 0, bdm_tray_run, t, 0, NULL);
        if (t->thread == NULL) return;
        WaitForSingleObject(t->ready, INFINITE);
    }
    if (t->window != NULL) PostMessageW(t->window, BDM_TRAY_UPDATE, 0, 0);
}

/* Shows a notification beside the icon. Without the icon nothing happens. */
void bdm_system_tray_say(uint64_t tray, const uint8_t *title, size_t title_len, const uint8_t *text, size_t text_len) {
    bdm_tray *t = bdm_tray_of(tray);
    wchar_t *wide_title = NULL;
    wchar_t *wide_text = NULL;
    if (t == NULL || t->window == NULL) return;
    if (bdm_wide(title, title_len, &wide_title) == 0 && bdm_wide(text, text_len, &wide_text) == 0) {
        AcquireSRWLockExclusive(&t->lock);
        wcsncpy_s(t->title, 64, wide_title, _TRUNCATE);
        wcsncpy_s(t->text, 256, wide_text, _TRUNCATE);
        ReleaseSRWLockExclusive(&t->lock);
        PostMessageW(t->window, BDM_TRAY_SAY, 0, 0);
    }
    free(wide_title);
    free(wide_text);
}

uint32_t bdm_system_tray_there(uint64_t tray) {
    bdm_tray *t = bdm_tray_of(tray);
    if (t == NULL) return 0;
    AcquireSRWLockShared(&t->lock);
    uint32_t there = t->there;
    ReleaseSRWLockShared(&t->lock);
    return there;
}

/* Takes the oldest event, or answers 0. */
uint32_t bdm_system_tray_event(uint64_t tray) {
    bdm_tray *t = bdm_tray_of(tray);
    if (t == NULL) return 0;
    AcquireSRWLockExclusive(&t->lock);
    uint32_t event = 0;
    if (t->count > 0) {
        event = t->events[0];
        t->count--;
        memmove(t->events, t->events + 1, t->count * sizeof(t->events[0]));
    }
    ReleaseSRWLockExclusive(&t->lock);
    return event;
}

/* Must come last. */
void bdm_system_tray_close(uint64_t tray) {
    bdm_tray *t = bdm_tray_of(tray);
    if (t == NULL) return;
    if (t->thread != NULL) {
        if (t->window != NULL) PostMessageW(t->window, WM_CLOSE, 0, 0);
        DWORD ended = WaitForSingleObject(t->thread, BDM_TRAY_WAIT_MS);
        CloseHandle(t->thread);
        /* Explorer hangs. The program ends soon, and the thread still uses this memory. */
        if (ended != WAIT_OBJECT_0) return;
    }
    CloseHandle(t->ready);
    free(t);
}

/* For tests: what Windows sends for a click (0), for a new taskbar (1), for a click on a notification (3) and for a
   choice in the menu (10 and more).
   2 returns when the icon is up to date: a sent message overtakes the one that bdm_system_tray_show has posted. */
void bdm_system_test_tray(uint64_t tray, uint32_t what) {
    bdm_tray *t = bdm_tray_of(tray);
    if (t == NULL || t->window == NULL) return;
    if (what == 0) SendMessageW(t->window, BDM_TRAY_CALL, 0, MAKELPARAM(NIN_SELECT, BDM_TRAY_ICON));
    if (what == 1) SendMessageW(t->window, t->created, 0, 0);
    if (what == 2) SendMessageW(t->window, BDM_TRAY_UPDATE, 0, 0);
    if (what == 3) SendMessageW(t->window, BDM_TRAY_CALL, 0, MAKELPARAM(NIN_BALLOONUSERCLICK, BDM_TRAY_ICON));
    if (what >= 10) SendMessageW(t->window, WM_COMMAND, what - 10, 0);
}
