#ifndef BDM_SYSTEM_TEXT_H
#define BDM_SYSTEM_TEXT_H

#include <windows.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

/* The caller frees *out. */
static inline uint32_t bdm_wide(const uint8_t *text, size_t len, wchar_t **out) {
    /* A NUL would silently cut the text short and name something else. */
    if (len == 0 || len > INT32_MAX || memchr(text, 0, len) != NULL) return ERROR_INVALID_NAME;
    int units = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)text, (int)len, NULL, 0);
    if (units <= 0) return GetLastError();
    wchar_t *wide = calloc((size_t)units + 1, sizeof(wchar_t));
    if (wide == NULL) return ERROR_NOT_ENOUGH_MEMORY;
    if (MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)text, (int)len, wide, units) != units) {
        uint32_t code = GetLastError();
        free(wide);
        return code;
    }
    *out = wide;
    return 0;
}

#endif
