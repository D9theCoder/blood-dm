#ifndef BDM_DNS_H
#define BDM_DNS_H

#include <stddef.h>
#include <stdint.h>

/* Host lookups on the Windows thread pool. Only bdm_dns_close must not run together with another
 * call for the same handle. */

uint64_t bdm_dns_open(void);
/* Returns at once. A running lookup keeps the memory it needs until it ends. */
void bdm_dns_close(uint64_t handle);
void bdm_dns_lookup(uint64_t handle, const uint8_t *host, size_t host_len);
/* Writes one address per line and returns the length, or -1 when there is no answer yet. */
int64_t bdm_dns_get(uint64_t handle, const uint8_t *host, size_t host_len, uint8_t *text, size_t text_cap);
/* Contexts of the whole process that are still in memory, for leak tests. */
uint32_t bdm_dns_alive(void);

#endif
