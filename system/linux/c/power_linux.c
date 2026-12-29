#define _GNU_SOURCE
#include <errno.h>
#include <spawn.h>
#include <stdint.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;

static uint32_t run_systemctl(const char *action) {
    const char *candidates[] = { "/bin/systemctl", "/usr/bin/systemctl" };
    for (size_t i = 0; i < 2; i++) {
        if (access(candidates[i], X_OK) != 0) continue;
        char *const argv[] = { (char *)candidates[i], (char *)action, NULL };
        pid_t pid = -1;
        if (posix_spawn(&pid, candidates[i], NULL, NULL, argv, environ) != 0) continue;
        int status = 0;
        while (waitpid(pid, &status, 0) < 0) {
            if (errno != EINTR) return 0u;
        }
        return (WIFEXITED(status) && WEXITSTATUS(status) == 0) ? 1u : 0u;
    }
    return 0u;
}

uint32_t bdm_linux_system_sleep(void) {
    return run_systemctl("suspend");
}

uint32_t bdm_linux_system_shutdown(void) {
    return run_systemctl("poweroff");
}
