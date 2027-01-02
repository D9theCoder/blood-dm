#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <iphlpapi.h>
#include <powrprof.h>
#include <stdint.h>
#include <stdlib.h>

/* Windows suspends 2 seconds after the announcement, with or without an answer. */
#define BDM_SUSPEND_WAIT_MS 1900

typedef struct {
    SRWLOCK lock;
    CONDITION_VARIABLE idle;
    HANDLE request;      /* NULL when Windows refused it */
    HANDLE answered;     /* manual-reset event */
    HPOWERNOTIFY notify; /* NULL when Windows refused it */
    uint64_t holds;
    uint32_t waiting; /* callbacks that still use `answered` */
    BOOL set;
    BOOL suspending;
} bdm_power;

static __declspec(thread) uint64_t bdm_latest;

static bdm_power *bdm_context(uint64_t power) { return (bdm_power *)(uintptr_t)power; }

/* Runs on a Windows thread, so it must not call into Blood. */
static ULONG CALLBACK bdm_on_power(PVOID context, ULONG type, PVOID setting) {
    (void)setting;
    bdm_power *p = context;
    AcquireSRWLockExclusive(&p->lock);
    if (type == PBT_APMSUSPEND && p->holds > 0) {
        p->suspending = TRUE;
        p->waiting++;
        ResetEvent(p->answered);
        ReleaseSRWLockExclusive(&p->lock);
        WaitForSingleObject(p->answered, BDM_SUSPEND_WAIT_MS);
        AcquireSRWLockExclusive(&p->lock);
        p->waiting--;
        WakeAllConditionVariable(&p->idle);
    } else if (type == PBT_APMRESUMEAUTOMATIC || type == PBT_APMRESUMESUSPEND) {
        p->suspending = FALSE;
        SetEvent(p->answered);
    }
    ReleaseSRWLockExclusive(&p->lock);
    return ERROR_SUCCESS;
}

/* Returns 0 only when memory or handles ran out. Every other call accepts that 0 and does nothing. */
uint64_t bdm_power_open(void) {
    bdm_latest = 0;
    bdm_power *p = calloc(1, sizeof(*p));
    if (p == NULL) return 0;
    InitializeSRWLock(&p->lock);
    InitializeConditionVariable(&p->idle);
    p->answered = CreateEventW(NULL, TRUE, FALSE, NULL);
    if (p->answered == NULL) {
        free(p);
        return 0;
    }

    static wchar_t reason[] = L"Downloading files";
    REASON_CONTEXT why = {0};
    why.Version = POWER_REQUEST_CONTEXT_VERSION;
    why.Flags = POWER_REQUEST_CONTEXT_SIMPLE_STRING;
    why.Reason.SimpleReasonString = reason;
    HANDLE request = PowerCreateRequest(&why);
    p->request = request == INVALID_HANDLE_VALUE ? NULL : request;

    DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS callback = {bdm_on_power, p};
    HPOWERNOTIFY notify = NULL;
    if (PowerRegisterSuspendResumeNotification(DEVICE_NOTIFY_CALLBACK, &callback, &notify) == ERROR_SUCCESS) {
        p->notify = notify;
    }
    bdm_latest = (uint64_t)(uintptr_t)p;
    return bdm_latest;
}

/* The caller holds the lock. */
static void bdm_clear(bdm_power *p) {
    if (p->set) PowerClearRequest(p->request, PowerRequestSystemRequired);
    p->set = FALSE;
}

void bdm_power_hold(uint64_t power) {
    bdm_power *p = bdm_context(power);
    if (p == NULL) return;
    AcquireSRWLockExclusive(&p->lock);
    if (p->holds++ == 0 && p->request != NULL) p->set = PowerSetRequest(p->request, PowerRequestSystemRequired);
    ReleaseSRWLockExclusive(&p->lock);
}

void bdm_power_release(uint64_t power) {
    bdm_power *p = bdm_context(power);
    if (p == NULL) return;
    AcquireSRWLockExclusive(&p->lock);
    if (p->holds > 0 && --p->holds == 0) bdm_clear(p);
    ReleaseSRWLockExclusive(&p->lock);
}

uint32_t bdm_power_suspending(uint64_t power) {
    bdm_power *p = bdm_context(power);
    if (p == NULL) return 0;
    AcquireSRWLockShared(&p->lock);
    uint32_t suspending = p->suspending != FALSE;
    ReleaseSRWLockShared(&p->lock);
    return suspending;
}

void bdm_power_suspend_done(uint64_t power) {
    bdm_power *p = bdm_context(power);
    if (p == NULL) return;
    AcquireSRWLockExclusive(&p->lock);
    p->suspending = FALSE;
    SetEvent(p->answered);
    ReleaseSRWLockExclusive(&p->lock);
}

void bdm_power_close(uint64_t power) {
    bdm_power *p = bdm_context(power);
    if (p == NULL) return;
    AcquireSRWLockExclusive(&p->lock);
    p->holds = 0;
    p->suspending = FALSE;
    bdm_clear(p);
    SetEvent(p->answered);
    ReleaseSRWLockExclusive(&p->lock);

    /* Without the lock: a callback that needs it may be running, and the unregister call may wait for it. */
    if (p->notify != NULL) PowerUnregisterSuspendResumeNotification(p->notify);

    /* Windows does not document that wait, so callbacks that already started are counted here too. */
    AcquireSRWLockExclusive(&p->lock);
    while (p->waiting > 0) SleepConditionVariableSRW(&p->idle, &p->lock, INFINITE, 0);
    ReleaseSRWLockExclusive(&p->lock);

    if (p->request != NULL) CloseHandle(p->request);
    CloseHandle(p->answered);
    free(p);
}

uint32_t bdm_power_on_battery(void) {
    SYSTEM_POWER_STATUS status;
    return GetSystemPowerStatus(&status) && status.ACLineStatus == 0;
}

/* Uses GetBestInterface / GetBestInterfaceEx to check whether Windows has an IPv4 or IPv6 route to the internet. */
uint32_t bdm_power_online(void) {
    DWORD idx = 0;
    if (GetBestInterface(0x01010101u, &idx) == NO_ERROR) return 1u;
    SOCKADDR_IN6 v6 = {0};
    v6.sin6_family = AF_INET6;
    /* 2606:4700:4700::1111 */
    static const unsigned char target[16] = {
        0x26, 0x06, 0x47, 0x00, 0x47, 0x00, 0x00, 0x00,
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x11, 0x11
    };
    memcpy(&v6.sin6_addr, target, sizeof(target));
    return GetBestInterfaceEx((struct sockaddr *)&v6, &idx) == NO_ERROR ? 1u : 0u;
}

/* The functions below are for tests. */

uint64_t bdm_power_latest(void) { return bdm_latest; }

uint32_t bdm_power_is_set(uint64_t power) {
    bdm_power *p = bdm_context(power);
    if (p == NULL) return 0;
    AcquireSRWLockShared(&p->lock);
    uint32_t set = p->set != FALSE;
    ReleaseSRWLockShared(&p->lock);
    return set;
}

uint32_t bdm_power_is_registered(uint64_t power) {
    bdm_power *p = bdm_context(power);
    return p != NULL && p->notify != NULL;
}

void bdm_power_notify(uint64_t power, uint32_t type) {
    bdm_power *p = bdm_context(power);
    if (p != NULL) bdm_on_power(p, type, NULL);
}

uint32_t bdm_power_handle_count(void) {
    DWORD count = 0;
    return GetProcessHandleCount(GetCurrentProcess(), &count) ? count : 0;
}
