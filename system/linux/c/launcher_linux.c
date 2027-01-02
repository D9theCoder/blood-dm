#define _GNU_SOURCE
#include <libgen.h>
#include <poll.h>
#include <sys/wait.h>

#include "child_linux.h"
#include "text_linux.h"

/* Waits for the program and tells `ended` its exit code. It is a fork that never becomes another program. */
static _Noreturn void bdm_watch(pid_t program, int ended) {
    if (ended != 0) dup2(ended, 0);
    bdm_close_from(1);
    /* Nobody listens any more when the program runs for long. */
    signal(SIGPIPE, SIG_IGN);
    int status = 0;
    pid_t got;
    do got = waitpid(program, &status, 0);
    while (got < 0 && errno == EINTR);
    int code = got > 0 && WIFEXITED(status) ? WEXITSTATUS(status) : 1;
    ssize_t told = write(0, &code, sizeof(code));
    (void)told;
    _exit(0);
}

/* Starts a program that lives on without us. `args` holds one text after the other, each with a NUL at its end.
   When it ends within `wait_ms`, `result` gets its exit code. Answers 0 or an error number. */
static uint32_t bdm_detach(const uint8_t *path, size_t path_len, const uint8_t *args, size_t args_len, int wait_ms,
                           uint32_t *result) {
    char *program = NULL;
    char *folder = NULL;
    char **line = NULL;
    int failed[2] = {-1, -1}, ended[2] = {-1, -1};
    int null = -1;
    *result = 0;
    uint32_t code = bdm_text(path, path_len, &program);
    if (code == 0) code = bdm_text(path, path_len, &folder);
    if (code == 0) code = bdm_is_program(program);
    if (code == 0) code = bdm_line(program, args, args_len, &line);
    if (code == 0) {
        do null = open("/dev/null", O_RDWR | O_CLOEXEC);
        while (null < 0 && errno == EINTR);
        if (null < 0) code = (uint32_t)errno;
    }
    if (code == 0 && pipe2(failed, O_CLOEXEC) != 0) code = (uint32_t)errno;
    if (code == 0 && wait_ms > 0 && pipe2(ended, O_CLOEXEC) != 0) code = (uint32_t)errno;
    const char *home = code == 0 ? dirname(folder) : NULL;
    pid_t first = code == 0 ? _Fork() : -1;
    if (code == 0 && first < 0) code = (uint32_t)errno;
    if (first == 0) {
        /* A session of its own, so that no terminal and no process group ends it together with us. The second fork
           gives it to init, and we need not wait for its end. */
        setsid();
        pid_t second = _Fork();
        if (second != 0) _exit(second < 0 ? 1 : 0);
        if (wait_ms > 0) {
            signal(SIGCHLD, SIG_DFL);
            pid_t third = _Fork();
            if (third < 0) {
                int err = errno;
                ssize_t told = write(failed[1], &err, sizeof(err));
                (void)told;
                _exit(1);
            }
            if (third > 0) bdm_watch(third, ended[1]);
        }
        bdm_exec(program, line, home, null, null, null, failed[1]);
    }
    if (first > 0) {
        int status = 0;
        while (waitpid(first, &status, 0) < 0 && errno == EINTR) {}
        if (!WIFEXITED(status) || WEXITSTATUS(status) != 0) code = EAGAIN;
        bdm_shut(&failed[1]);
        bdm_shut(&ended[1]);
        if (code == 0) code = bdm_exec_error(failed[0]);
        struct pollfd end = {ended[0], POLLIN, 0};
        int last = 0;
        if (code == 0 && wait_ms > 0 && poll(&end, 1, wait_ms) > 0 && read(ended[0], &last, sizeof(last)) == sizeof(last)) {
            *result = (uint32_t)last;
        }
    }
    for (int i = 0; i < 2; i++) {
        bdm_shut(&failed[i]);
        bdm_shut(&ended[i]);
    }
    bdm_shut(&null);
    free(line);
    free(program);
    free(folder);
    return code;
}

uint32_t bdm_linux_system_launch(const uint8_t *path, size_t path_len, const uint8_t *args, size_t args_len) {
    uint32_t result = 0;
    return bdm_detach(path, path_len, args, args_len, 0, &result);
}

/* For the C code of `system.linux.desktop`: as above, but it waits a moment for the exit code. */
uint32_t bdm_linux_system_launch_and_look(const char *path, const uint8_t *args, size_t args_len, int wait_ms,
                                          uint32_t *result) {
    return bdm_detach((const uint8_t *)path, strlen(path), args, args_len, wait_ms, result);
}
