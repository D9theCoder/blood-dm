#define _GNU_SOURCE
#include <libgen.h>
#include <sys/wait.h>

#include "child_linux.h"
#include "text_linux.h"

/* Starts a program that lives on without us. `args` holds one text after the other, each with a NUL at its end.
   Answers 0 or an error number. */
uint32_t bdm_linux_system_launch(const uint8_t *path, size_t path_len, const uint8_t *args, size_t args_len) {
    char *program = NULL;
    char *folder = NULL;
    char **line = NULL;
    int failed[2] = {-1, -1};
    int null = -1;
    uint32_t code = bdm_text(path, path_len, &program);
    if (code == 0) code = bdm_text(path, path_len, &folder);
    if (code == 0) code = bdm_is_program(program);
    if (code == 0) code = bdm_line(program, args, args_len, &line);
    if (code == 0 && (null = open("/dev/null", O_RDWR | O_CLOEXEC)) < 0) code = (uint32_t)errno;
    if (code == 0 && pipe2(failed, O_CLOEXEC) != 0) code = (uint32_t)errno;
    const char *home = code == 0 ? dirname(folder) : NULL;
    pid_t first = code == 0 ? _Fork() : -1;
    if (code == 0 && first < 0) code = (uint32_t)errno;
    if (first == 0) {
        /* A session of its own, so that no terminal and no process group ends it together with us. The second fork
           gives it to init, and we need not wait for its end. */
        setsid();
        pid_t second = _Fork();
        if (second != 0) _exit(second < 0 ? 1 : 0);
        bdm_exec(program, line, home, null, null, null, failed[1]);
    }
    if (first > 0) {
        int status = 0;
        while (waitpid(first, &status, 0) < 0 && errno == EINTR) {}
        if (!WIFEXITED(status) || WEXITSTATUS(status) != 0) code = EAGAIN;
        bdm_shut(&failed[1]);
        if (code == 0) code = bdm_exec_error(failed[0]);
    }
    bdm_shut(&failed[0]);
    bdm_shut(&failed[1]);
    bdm_shut(&null);
    free(line);
    free(program);
    free(folder);
    return code;
}
