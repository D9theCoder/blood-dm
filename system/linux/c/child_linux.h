#ifndef BDM_SYSTEM_CHILD_H
#define BDM_SYSTEM_CHILD_H

/* What a new process does before it becomes another program. The program has many threads, so between the fork and
   the exec only system calls are allowed: another thread can hold the lock of malloc for ever. */

#include <fcntl.h>
#include <sys/stat.h>
#include <sys/syscall.h>

#include "text_linux.h"

/* 0 when `path` is the full path of a file that this user may run. */
static inline uint32_t bdm_is_program(const char *path) {
    struct stat about;
    if (path[0] != '/') return EINVAL;
    if (stat(path, &about) != 0) return (uint32_t)errno;
    if (!S_ISREG(about.st_mode)) return EACCES;
    return access(path, X_OK) == 0 ? 0 : (uint32_t)errno;
}

/* The arguments as `execv` wants them, inside of `args`. The caller frees *out only. */
static inline uint32_t bdm_line(char *program, const uint8_t *args, size_t len, char ***out) {
    if (len > 0 && args[len - 1] != 0) return EINVAL;
    size_t count = 0;
    for (size_t i = 0; i < len; i++) count += args[i] == 0;
    char **line = calloc(count + 2, sizeof(char *));
    if (line == NULL) return ENOMEM;
    line[0] = program;
    size_t from = 0;
    for (size_t i = 1; i <= count; i++) {
        line[i] = (char *)(uintptr_t)(args + from);
        from += strlen(line[i]) + 1;
    }
    *out = line;
    return 0;
}

/* Signals as at the start of a program. The parent can have blocked or ignored some. */
static inline void bdm_plain_signals(void) {
    struct sigaction usual = {0};
    usual.sa_handler = SIG_DFL;
    for (int i = 1; i < NSIG; i++) sigaction(i, &usual, NULL);
    sigset_t none;
    sigemptyset(&none);
    sigprocmask(SIG_SETMASK, &none, NULL);
}

/* Closes every descriptor from `from` on. */
static inline void bdm_close_from(int from) {
#ifdef SYS_close_range
    if (syscall(SYS_close_range, (unsigned)from, ~0u, 0u) == 0) return;
#endif
    long most = sysconf(_SC_OPEN_MAX);
    for (int fd = from; fd < (most < 0 ? 65536 : (int)most); fd++) close(fd);
}

/* Becomes the program, with these three descriptors and no other. An error goes to `failed` as its number. */
static inline _Noreturn void bdm_exec(const char *program, char **line, const char *folder, int in, int out, int err,
                                      int failed) {
    int fds[4] = {in, out, err, failed};
    int code = 0;
    /* First out of the way of 0 to 3: a parent without standard descriptors can have given these numbers away. */
    for (int i = 0; i < 4 && code == 0; i++) {
        fds[i] = fcntl(fds[i], F_DUPFD_CLOEXEC, 16);
        if (fds[i] < 0) code = errno;
    }
    for (int i = 0; i < 3 && code == 0; i++) {
        if (dup2(fds[i], i) < 0) code = errno;
    }
    if (code == 0) {
        if (dup3(fds[3], 3, O_CLOEXEC) < 0) code = errno;
        else failed = 3;
    }
    if (code == 0) {
        bdm_close_from(4);
        bdm_plain_signals();
        if (chdir(folder) != 0) code = errno;
    }
    if (code == 0) {
        execv(program, line);
        code = errno;
    }
    ssize_t told = write(failed, &code, sizeof(code));
    (void)told;
    _exit(127);
}

/* Waits for the exec at the other end of the pipe. 0 when it worked, because that closes the pipe. */
static inline uint32_t bdm_exec_error(int failed) {
    int code = 0;
    ssize_t got;
    do got = read(failed, &code, sizeof(code));
    while (got < 0 && errno == EINTR);
    return got == (ssize_t)sizeof(code) ? (uint32_t)code : 0;
}

#endif
