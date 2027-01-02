#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

#include "text_win32.h"

#define BDM_OUTPUT_ROOM (256u * 1024)
#define BDM_ERROR_ROOM (16u * 1024)
#define BDM_CHUNK (32u * 1024)
#define BDM_PIPE_ROOM (64u * 1024)
/* How long a pipe may stay open after its program and all its children are gone. */
#define BDM_PIPE_WAIT_MS 1000
#define BDM_KILL_WAIT_MS 5000

/* stdout fills `data` from the front and waits when it is full. stderr is a ring with the newest bytes. */
typedef struct {
    struct bdm_run *run;
    HANDLE pipe;
    HANDLE thread;
    uint8_t *data;
    size_t room;
    size_t len;
    size_t next;
    BOOL ring;
} bdm_stream;

typedef struct bdm_run {
    SRWLOCK lock;
    CONDITION_VARIABLE space;
    HANDLE ready; /* manual-reset event: stdout has bytes or is at its end */
    HANDLE process;
    HANDLE job;
    BOOL out_ended;
    BOOL closing;
    bdm_stream out;
    bdm_stream err;
} bdm_run;

static bdm_run *bdm_run_of(uint64_t run) { return (bdm_run *)(uintptr_t)run; }

static void bdm_keep_newest(bdm_stream *s, const uint8_t *from, size_t len) {
    for (size_t i = 0; i < len; i++) {
        s->data[s->next] = from[i];
        s->next = (s->next + 1) % s->room;
    }
    s->len = s->len + len > s->room ? s->room : s->len + len;
}

static DWORD WINAPI bdm_drain(void *context) {
    bdm_stream *s = context;
    bdm_run *r = s->run;
    uint8_t chunk[BDM_CHUNK];
    DWORD got = 0;
    BOOL closing = FALSE;
    while (!closing && ReadFile(s->pipe, chunk, sizeof(chunk), &got, NULL)) {
        AcquireSRWLockExclusive(&r->lock);
        if (s->ring) {
            bdm_keep_newest(s, chunk, got);
        } else {
            while (!r->closing && s->len + got > s->room) SleepConditionVariableSRW(&r->space, &r->lock, INFINITE, 0);
            if (!r->closing) {
                memcpy(s->data + s->len, chunk, got);
                s->len += got;
                SetEvent(r->ready);
            }
        }
        closing = r->closing;
        ReleaseSRWLockExclusive(&r->lock);
    }
    if (!s->ring) {
        AcquireSRWLockExclusive(&r->lock);
        r->out_ended = TRUE;
        SetEvent(r->ready);
        ReleaseSRWLockExclusive(&r->lock);
    }
    return 0;
}

static BOOL bdm_is_file(const wchar_t *path) {
    DWORD attributes = GetFileAttributesW(path);
    return attributes != INVALID_FILE_ATTRIBUTES && (attributes & FILE_ATTRIBUTE_DIRECTORY) == 0;
}

static BOOL bdm_is_absolute(const wchar_t *path, size_t len) {
    BOOL drive = len >= 3 && ((path[0] >= L'a' && path[0] <= L'z') || (path[0] >= L'A' && path[0] <= L'Z')) &&
                 path[1] == L':' && (path[2] == L'\\' || path[2] == L'/');
    return drive || (len >= 2 && path[0] == L'\\' && path[1] == L'\\');
}

/* Answers 0 and the path when `folder` has the file. */
static uint32_t bdm_try(const wchar_t *folder, size_t len, const wchar_t *name, uint8_t *out, size_t room,
                        uint64_t *used) {
    while (len > 0 && (folder[len - 1] == L'\\' || folder[len - 1] == L'/')) len--;
    size_t units = len + wcslen(name) + 2;
    wchar_t *path = calloc(units, sizeof(wchar_t));
    if (path == NULL) return ERROR_NOT_ENOUGH_MEMORY;
    memcpy(path, folder, len * sizeof(wchar_t));
    path[len] = L'\\';
    memcpy(path + len + 1, name, wcslen(name) * sizeof(wchar_t));
    uint32_t code = ERROR_FILE_NOT_FOUND;
    if (bdm_is_file(path)) {
        int bytes = WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, path, (int)units - 1, (char *)out, (int)room,
                                        NULL, NULL);
        code = bytes > 0 ? 0 : GetLastError();
        *used = bytes > 0 ? (uint64_t)bytes : 0;
    }
    free(path);
    return code;
}

uint32_t bdm_system_program_find(const uint8_t *name, size_t name_len, uint8_t *out, size_t room, uint64_t *used) {
    *used = 0;
    if (room > INT32_MAX) return ERROR_INVALID_PARAMETER;
    wchar_t *file = NULL;
    uint32_t code = bdm_wide(name, name_len, &file);
    if (code != 0) return code;
    code = ERROR_FILE_NOT_FOUND;

    const DWORD longest = 32768;
    wchar_t *own = calloc(longest, sizeof(wchar_t));
    if (own != NULL) {
        DWORD len = GetModuleFileNameW(NULL, own, longest);
        while (len > 0 && own[len - 1] != L'\\') len--;
        if (len > 0) code = bdm_try(own, len, file, out, room, used);
        free(own);
    }

    DWORD need = code == 0 ? 0 : GetEnvironmentVariableW(L"PATH", NULL, 0);
    wchar_t *list = need == 0 ? NULL : calloc(need, sizeof(wchar_t));
    if (list != NULL && GetEnvironmentVariableW(L"PATH", list, need) < need) {
        wchar_t *at = list;
        while (code != 0 && *at != 0) {
            size_t len = wcscspn(at, L";");
            wchar_t *from = at;
            size_t inner = len;
            /* Some installers put quotes around a folder. */
            if (inner >= 2 && from[0] == L'"' && from[inner - 1] == L'"') {
                from++;
                inner -= 2;
            }
            if (bdm_is_absolute(from, inner)) code = bdm_try(from, inner, file, out, room, used);
            at += len;
            if (*at == L';') at++;
        }
    }
    free(list);
    free(file);
    return code;
}

/* Only `theirs` can be inherited. */
static uint32_t bdm_pipe(HANDLE *ours, HANDLE *theirs) {
    if (!CreatePipe(ours, theirs, NULL, BDM_PIPE_ROOM)) return GetLastError();
    return SetHandleInformation(*theirs, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) ? 0 : GetLastError();
}

static void bdm_shut(HANDLE *handle) {
    if (*handle != NULL && *handle != INVALID_HANDLE_VALUE) CloseHandle(*handle);
    *handle = NULL;
}

/* Starts the process inside the job, with no other handle than the three in `standard`. */
static uint32_t bdm_launch(bdm_run *r, const wchar_t *path, wchar_t *line, HANDLE *standard) {
    SIZE_T size = 0;
    InitializeProcThreadAttributeList(NULL, 2, 0, &size);
    LPPROC_THREAD_ATTRIBUTE_LIST list = malloc(size);
    if (list == NULL) return ERROR_NOT_ENOUGH_MEMORY;
    if (!InitializeProcThreadAttributeList(list, 2, 0, &size)) {
        uint32_t code = GetLastError();
        free(list);
        return code;
    }
    uint32_t code = 0;
    if (!UpdateProcThreadAttribute(list, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, standard, 3 * sizeof(HANDLE), NULL,
                                   NULL) ||
        !UpdateProcThreadAttribute(list, 0, PROC_THREAD_ATTRIBUTE_JOB_LIST, &r->job, sizeof(HANDLE), NULL, NULL)) {
        code = GetLastError();
    }
    if (code == 0) {
        STARTUPINFOEXW start = {0};
        start.StartupInfo.cb = sizeof(start);
        start.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        start.StartupInfo.hStdInput = standard[0];
        start.StartupInfo.hStdOutput = standard[1];
        start.StartupInfo.hStdError = standard[2];
        start.lpAttributeList = list;
        /* The program's own folder, because Windows also looks for DLLs in the current one. */
        wchar_t folder[MAX_PATH] = {0};
        const wchar_t *back = wcsrchr(path, L'\\');
        const wchar_t *fwd = wcsrchr(path, L'/');
        const wchar_t *end = (back != NULL && (fwd == NULL || back > fwd)) ? back : fwd;
        size_t len = end == NULL ? 0 : (size_t)(end - path) + 1;
        if (len >= MAX_PATH) len = 0;
        memcpy(folder, path, len * sizeof(wchar_t));
        PROCESS_INFORMATION made = {0};
        if (CreateProcessW(path, line, NULL, NULL, TRUE, CREATE_NO_WINDOW | EXTENDED_STARTUPINFO_PRESENT, NULL,
                           len > 0 ? folder : NULL, &start.StartupInfo, &made)) {
            CloseHandle(made.hThread);
            r->process = made.hProcess;
        } else {
            code = GetLastError();
        }
    }
    DeleteProcThreadAttributeList(list);
    free(list);
    return code;
}

static uint32_t bdm_listen(bdm_run *r, bdm_stream *s, size_t room, BOOL ring) {
    s->run = r;
    s->room = room;
    s->ring = ring;
    s->data = malloc(room);
    if (s->data == NULL) return ERROR_NOT_ENOUGH_MEMORY;
    s->thread = CreateThread(NULL, 0, bdm_drain, s, 0, NULL);
    return s->thread != NULL ? 0 : GetLastError();
}

/* Kills the program and its children, and waits until Windows has closed their files. */
static void bdm_kill(bdm_run *r) {
    if (r->process == NULL) return;
    TerminateJobObject(r->job, 1);
    uint64_t deadline = GetTickCount64() + BDM_KILL_WAIT_MS;
    WaitForSingleObject(r->process, BDM_KILL_WAIT_MS);
    JOBOBJECT_BASIC_ACCOUNTING_INFORMATION now;
    while (QueryInformationJobObject(r->job, JobObjectBasicAccountingInformation, &now, sizeof(now), NULL) &&
           now.ActiveProcesses > 0 && GetTickCount64() < deadline) {
        Sleep(1);
    }
}

/* Ends a thread that reads. A program of somebody else can have inherited the other end of the pipe by accident,
   and then the end of the pipe would not come. */
static void bdm_join(HANDLE thread, DWORD wait_ms) {
    if (thread == NULL) return;
    DWORD woke = WaitForSingleObject(thread, wait_ms);
    while (woke == WAIT_TIMEOUT) {
        CancelSynchronousIo(thread);
        woke = WaitForSingleObject(thread, 10);
    }
}

static uint32_t bdm_end(bdm_run *r) {
    bdm_kill(r);
    /* What the program wrote last to stderr is often the reason why it failed. */
    bdm_join(r->err.thread, BDM_PIPE_WAIT_MS);
    AcquireSRWLockExclusive(&r->lock);
    r->closing = TRUE;
    WakeAllConditionVariable(&r->space);
    ReleaseSRWLockExclusive(&r->lock);
    bdm_join(r->out.thread, 0);
    DWORD code = 1;
    if (r->process != NULL) GetExitCodeProcess(r->process, &code);
    return code;
}

static void bdm_run_free(bdm_run *r) {
    bdm_stream *streams[2] = {&r->out, &r->err};
    for (int i = 0; i < 2; i++) {
        bdm_shut(&streams[i]->thread);
        bdm_shut(&streams[i]->pipe);
        free(streams[i]->data);
    }
    bdm_shut(&r->ready);
    bdm_shut(&r->process);
    bdm_shut(&r->job);
    free(r);
}

uint32_t bdm_system_program_start(const uint8_t *path, size_t path_len, const uint8_t *line, size_t line_len,
                                  uint64_t *run) {
    *run = 0;
    wchar_t *wide_path = NULL;
    wchar_t *wide_line = NULL;
    uint32_t code = bdm_wide(path, path_len, &wide_path);
    if (code == 0) code = bdm_wide(line, line_len, &wide_line);
    bdm_run *r = code == 0 ? calloc(1, sizeof(*r)) : NULL;
    if (r == NULL) {
        free(wide_path);
        free(wide_line);
        return code == 0 ? ERROR_NOT_ENOUGH_MEMORY : code;
    }
    InitializeSRWLock(&r->lock);
    InitializeConditionVariable(&r->space);

    HANDLE standard[3] = {NULL, NULL, NULL};
    SECURITY_ATTRIBUTES inherit = {sizeof(inherit), NULL, TRUE};
    r->ready = CreateEventW(NULL, TRUE, FALSE, NULL);
    r->job = CreateJobObjectW(NULL, NULL);
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = {0};
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if (r->ready == NULL || r->job == NULL ||
        !SetInformationJobObject(r->job, JobObjectExtendedLimitInformation, &limits, sizeof(limits))) {
        code = GetLastError();
    }
    if (code == 0) {
        standard[0] = CreateFileW(L"NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, &inherit, OPEN_EXISTING, 0,
                                  NULL);
        if (standard[0] == INVALID_HANDLE_VALUE) code = GetLastError();
    }
    if (code == 0) code = bdm_pipe(&r->out.pipe, &standard[1]);
    if (code == 0) code = bdm_pipe(&r->err.pipe, &standard[2]);
    if (code == 0) code = bdm_launch(r, wide_path, wide_line, standard);
    for (int i = 0; i < 3; i++) bdm_shut(&standard[i]);
    if (code == 0) code = bdm_listen(r, &r->out, BDM_OUTPUT_ROOM, FALSE);
    if (code == 0) code = bdm_listen(r, &r->err, BDM_ERROR_ROOM, TRUE);
    free(wide_path);
    free(wide_line);
    if (code != 0) {
        bdm_end(r);
        bdm_run_free(r);
        return code;
    }
    *run = (uint64_t)(uintptr_t)r;
    return 0;
}

uint32_t bdm_system_program_read(uint64_t run, uint32_t wait_ms, uint8_t *data, size_t len, uint64_t *got) {
    bdm_run *r = bdm_run_of(run);
    *got = 0;
    HANDLE events[2] = {r->ready, r->process};
    DWORD woke = WaitForMultipleObjects(2, events, FALSE, wait_ms);
    if (woke == WAIT_OBJECT_0 + 1) {
        /* A child that lives on would keep the pipe open. */
        bdm_kill(r);
        if (WaitForSingleObject(r->ready, BDM_PIPE_WAIT_MS) == WAIT_TIMEOUT) bdm_join(r->out.thread, 0);
    }
    AcquireSRWLockExclusive(&r->lock);
    size_t part = r->out.len < len ? r->out.len : len;
    if (part > 0) {
        memcpy(data, r->out.data, part);
        memmove(r->out.data, r->out.data + part, r->out.len - part);
        r->out.len -= part;
        *got = part;
        WakeAllConditionVariable(&r->space);
    }
    BOOL drained = r->out_ended && r->out.len == 0;
    if (r->out.len == 0 && !r->out_ended) ResetEvent(r->ready);
    ReleaseSRWLockExclusive(&r->lock);
    /* A program can close stdout long before it ends. */
    return !drained || WaitForSingleObject(r->process, wait_ms) == WAIT_TIMEOUT;
}

uint32_t bdm_system_program_close(uint64_t run, uint8_t *errors, size_t len, uint64_t *used) {
    bdm_run *r = bdm_run_of(run);
    uint32_t code = bdm_end(r);
    bdm_stream *s = &r->err;
    size_t part = s->len < len ? s->len : len;
    for (size_t i = 0; i < part; i++) errors[i] = s->data[(s->next + s->room - part + i) % s->room];
    *used = part;
    bdm_run_free(r);
    return code;
}

/* For tests: the open handles of this process. */
uint32_t bdm_system_test_handles(void) {
    DWORD count = 0;
    return GetProcessHandleCount(GetCurrentProcess(), &count) ? count : 0;
}
