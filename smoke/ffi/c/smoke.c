#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stddef.h>
#include <stdint.h>

typedef struct {
    uint32_t page_size;
    uint32_t allocation_granularity;
    uint64_t processors;
} bdm_smoke_host;

uint64_t bdm_smoke_sum(const uint8_t *data, size_t len) {
    uint64_t total = 0;
    for (size_t i = 0; i < len; i++) total += data[i];
    return total;
}

void bdm_smoke_fill(uint8_t *data, size_t len, uint8_t value) {
    for (size_t i = 0; i < len; i++) data[i] = value;
}

void bdm_smoke_host_info(bdm_smoke_host *out) {
    SYSTEM_INFO info;
    GetNativeSystemInfo(&info);
    out->page_size = info.dwPageSize;
    out->allocation_granularity = info.dwAllocationGranularity;
    out->processors = info.dwNumberOfProcessors;
}

/* Calls advapi32 so the smoke test proves a non-default Win32 import library links. */
int32_t bdm_smoke_user_name_len(void) {
    char name[257];
    DWORD len = sizeof(name);
    if (!GetUserNameA(name, &len)) return -(int32_t)GetLastError();
    return (int32_t)len - 1;
}
