#define _GNU_SOURCE
#include <limits.h>
#include <poll.h>
#include <stdio.h>
#include <sys/prctl.h>
#include <sys/signalfd.h>
#include <sys/socket.h>
#include <sys/wait.h>

#include "child_linux.h"
#include "text_linux.h"

#define BDM_ERROR_ROOM (16u * 1024)
/* How long a pipe may stay open after its program and all its children are gone. */
#define BDM_PIPE_WAIT_MS 1000
#define BDM_KILL_WAIT_MS 5000

/* Each program has a keeper: a process of ours between it and us. Whatever the program starts belongs to the keeper,
   also what leaves its session, because Linux gives a process without a parent to the nearest one that asked for
   such. `life` is a socket between the keeper and us. Its end on our side closes with `close` or with our death, and
   then the keeper kills everything. Its end on the keeper's side closes when all is over. */
typedef struct {
    pid_t keeper;
    int life;
    int out;
    int err;
    int status; /* of the keeper, once it is gone */
    int gone;
    int64_t pipes_until; /* 0 while the keeper lives */
    size_t len;
    size_t next;
    uint8_t errors[BDM_ERROR_ROOM]; /* a ring with the newest bytes */
} bdm_run;

static bdm_run *bdm_run_of(uint64_t run) { return (bdm_run *)(uintptr_t)run; }

/* The functions of the keeper. It is a fork of a program with many threads that never becomes another one, so it
   may use system calls only. */

/* Kills all children, also those that come to the keeper when their parent dies. */
static void bdm_kill_all(pid_t *program) {
    int64_t until = bdm_now_ms() + BDM_KILL_WAIT_MS;
    while (bdm_now_ms() < until) {
        /* One line with the ids of the children. */
        char list[4096];
        int file = open("/proc/thread-self/children", O_RDONLY | O_CLOEXEC);
        ssize_t got = file < 0 ? 0 : read(file, list, sizeof(list));
        bdm_shut(&file);
        pid_t id = 0;
        for (ssize_t i = 0; i < got; i++) {
            if (list[i] >= '0' && list[i] <= '9') {
                id = id * 10 + (list[i] - '0');
            } else {
                if (id > 0) kill(id, SIGKILL);
                id = 0;
            }
        }
        /* Only kill a trailing PID if the buffer was not truncated mid-number. */
        if (id > 0 && got < (ssize_t)sizeof(list)) kill(id, SIGKILL);
        /* A kernel without that file. What left the process group stays alive there. */
        if (got <= 0 && *program > 0) kill(-*program, SIGKILL);
        pid_t ended;
        while ((ended = waitpid(-1, NULL, WNOHANG)) > 0) {
            if (ended == *program) *program = 0;
        }
        if (ended < 0 && errno == ECHILD) return;
        struct timespec moment = {0, 1000000};
        nanosleep(&moment, NULL);
    }
}

static _Noreturn void bdm_keep(const char *path, char **line, int null, int out, int err, int failed, int life) {
    prctl(PR_SET_CHILD_SUBREAPER, 1);
    /* No terminal, and nothing that is meant for our process group. */
    setsid();
    sigset_t all;
    sigfillset(&all);
    sigprocmask(SIG_SETMASK, &all, NULL);
    /* A parent that ignores this signal would hide the end of the program. */
    signal(SIGCHLD, SIG_DFL);
    pid_t own = getpid();
    pid_t program = _Fork();
    if (program == 0) {
        setpgid(0, 0);
        /* For the case that somebody kills the keeper. */
        prctl(PR_SET_PDEATHSIG, SIGKILL);
        if (getppid() != own) _exit(127);
        bdm_exec(path, line, "/", null, out, err, failed);
    }
    if (program < 0) {
        int code = errno;
        ssize_t told = write(failed, &code, sizeof(code));
        (void)told;
        _exit(127);
    }
    /* Everything of the app goes, above all its lock and its connection to the screen. */
    if (life != 3) dup3(life, 3, O_CLOEXEC);
    bdm_close_from(4);
    for (int i = 0; i < 3; i++) close(i);
    life = 3;
    sigset_t child;
    sigemptyset(&child);
    sigaddset(&child, SIGCHLD);
    int signals = signalfd(-1, &child, SFD_CLOEXEC | SFD_NONBLOCK);
    int code = -1;
    while (code < 0) {
        struct pollfd fds[2] = {{life, POLLIN, 0}, {signals, POLLIN, 0}};
        poll(fds, signals >= 0 ? 2 : 1, signals >= 0 ? -1 : 50);
        if (signals >= 0) {
            struct signalfd_siginfo about;
            while (read(signals, &about, sizeof(about)) > 0) {}
        }
        int status;
        pid_t ended;
        while ((ended = waitpid(-1, &status, WNOHANG)) > 0) {
            if (ended != program) continue;
            code = WIFEXITED(status) ? WEXITSTATUS(status) : 128 + WTERMSIG(status);
        }
        if (code < 0 && fds[0].revents != 0) code = 1;
        else if (code >= 0) program = 0;
    }
    bdm_kill_all(&program);
    _exit(code);
}

static void bdm_keep_newest(bdm_run *r, const uint8_t *from, size_t len) {
    for (size_t i = 0; i < len; i++) {
        r->errors[r->next] = from[i];
        r->next = (r->next + 1) % BDM_ERROR_ROOM;
    }
    r->len = r->len + len > BDM_ERROR_ROOM ? BDM_ERROR_ROOM : r->len + len;
}

/* Reads what stderr has now. */
static void bdm_read_errors(bdm_run *r) {
    uint8_t chunk[BDM_ERROR_ROOM];
    /* A bound, or a program that never stops could keep the caller here. */
    for (int i = 0; r->err >= 0 && i < 64; i++) {
        ssize_t got = read(r->err, chunk, sizeof(chunk));
        if (got > 0) bdm_keep_newest(r, chunk, (size_t)got);
        else if (got == 0 || (errno != EAGAIN && errno != EINTR)) bdm_shut(&r->err);
        else return;
    }
}

/* The keeper is gone, and with it everything that it kept. */
static void bdm_note_end(bdm_run *r) {
    if (r->gone) return;
    while (waitpid(r->keeper, &r->status, 0) < 0 && errno == EINTR) {}
    r->gone = 1;
    r->pipes_until = bdm_now_ms() + BDM_PIPE_WAIT_MS;
}

static uint32_t bdm_pipe(int *ours, int *theirs) {
    int ends[2];
    if (pipe2(ends, O_CLOEXEC) != 0) return (uint32_t)errno;
    *ours = ends[0];
    *theirs = ends[1];
    return fcntl(*ours, F_SETFL, O_NONBLOCK) == 0 ? 0 : (uint32_t)errno;
}

static uint32_t bdm_give_path(const char *path, uint8_t *out, size_t room, uint64_t *used) {
    size_t len = strlen(path);
    if (len > room) return ENAMETOOLONG;
    memcpy(out, path, len);
    *used = len;
    return 0;
}

/* Answers 0 and the path when `folder` has the program. */
static uint32_t bdm_try(const char *folder, size_t len, const char *name, uint8_t *out, size_t room, uint64_t *used) {
    char path[PATH_MAX];
    while (len > 1 && folder[len - 1] == '/') len--;
    if (len > INT_MAX) return ENAMETOOLONG;
    int size = snprintf(path, sizeof(path), "%.*s/%s", (int)len, folder, name);
    if (size < 0 || (size_t)size >= sizeof(path)) return ENAMETOOLONG;
    uint32_t code = bdm_is_program(path);
    return code != 0 ? code : bdm_give_path(path, out, room, used);
}

/* Looks beside our own program and then in the absolute folders of the PATH. An empty or a relative one would be the
   current folder, where a download could wait. */
uint32_t bdm_linux_system_program_find(const uint8_t *name, size_t name_len, uint8_t *out, size_t room, uint64_t *used) {
    *used = 0;
    char *file = NULL;
    uint32_t code = bdm_text(name, name_len, &file);
    if (code != 0) return code;
    code = ENOENT;
    char own[PATH_MAX];
    ssize_t got = readlink("/proc/self/exe", own, sizeof(own));
    while (got > 0 && own[got - 1] != '/') got--;
    if (got > 0) code = bdm_try(own, (size_t)got, file, out, room, used);
    const char *at = getenv("PATH");
    while (code != 0 && at != NULL && *at != 0) {
        size_t len = strcspn(at, ":");
        if (at[0] == '/') code = bdm_try(at, len, file, out, room, used);
        at += len;
        if (*at == ':') at++;
    }
    free(file);
    return code;
}

/* `args` holds one text after the other, each with a NUL at its end. */
uint32_t bdm_linux_system_program_start(const uint8_t *path, size_t path_len, const uint8_t *args, size_t args_len,
                                        uint64_t *run) {
    *run = 0;
    char *program = NULL;
    char **line = NULL;
    int null = -1, out = -1, err = -1;
    int failed[2] = {-1, -1}, life[2] = {-1, -1};
    bdm_run *r = calloc(1, sizeof(*r));
    if (r == NULL) return ENOMEM;
    r->life = r->out = r->err = -1;
    uint32_t code = bdm_text(path, path_len, &program);
    if (code == 0) code = bdm_is_program(program);
    if (code == 0) code = bdm_line(program, args, args_len, &line);
    if (code == 0) {
        do null = open("/dev/null", O_RDONLY | O_CLOEXEC);
        while (null < 0 && errno == EINTR);
        if (null < 0) code = (uint32_t)errno;
    }
    if (code == 0) code = bdm_pipe(&r->out, &out);
    if (code == 0) code = bdm_pipe(&r->err, &err);
    if (code == 0 && pipe2(failed, O_CLOEXEC) != 0) code = (uint32_t)errno;
    if (code == 0 && socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, life) != 0) code = (uint32_t)errno;
    if (code == 0) {
        r->keeper = _Fork();
        if (r->keeper == 0) {
            close(life[0]);
            bdm_keep(program, line, null, out, err, failed[1], life[1]);
        }
        if (r->keeper < 0) code = (uint32_t)errno;
    }
    bdm_shut(&null);
    bdm_shut(&out);
    bdm_shut(&err);
    bdm_shut(&failed[1]);
    bdm_shut(&life[1]);
    r->life = life[0];
    if (code == 0) {
        code = bdm_exec_error(failed[0]);
        if (code != 0) bdm_note_end(r);
    }
    bdm_shut(&failed[0]);
    free(line);
    free(program);
    if (code != 0) {
        bdm_shut(&r->life);
        bdm_shut(&r->out);
        bdm_shut(&r->err);
        free(r);
        return code;
    }
    *run = (uint64_t)(uintptr_t)r;
    return 0;
}

/* Waits up to `wait_ms` for output, and reads stderr meanwhile, or a full pipe would stop the program. */
uint32_t bdm_linux_system_program_read(uint64_t run, uint32_t wait_ms, uint8_t *data, size_t len, uint64_t *got) {
    bdm_run *r = bdm_run_of(run);
    *got = 0;
    int64_t until = bdm_now_ms() + wait_ms;
    for (;;) {
        bdm_read_errors(r);
        if (r->out >= 0 && len > 0) {
            ssize_t bytes = read(r->out, data, len);
            if (bytes > 0) {
                *got = (uint64_t)bytes;
                return 1;
            }
            if (bytes == 0 || (errno != EAGAIN && errno != EINTR)) bdm_shut(&r->out);
        }
        int64_t now = bdm_now_ms();
        /* A program of somebody else can have the other end of the pipe, and then its end would not come. */
        if (r->gone && now >= r->pipes_until) {
            bdm_shut(&r->out);
            bdm_shut(&r->err);
        }
        /* A program can close stdout long before it ends. */
        if (r->gone && r->out < 0) return 0;
        if (now >= until) return 1;
        struct pollfd fds[3] = {{r->out, POLLIN, 0}, {r->err, POLLIN, 0}, {r->gone ? -1 : r->life, POLLIN, 0}};
        int64_t left = r->gone && r->pipes_until < until ? r->pipes_until - now : until - now;
        poll(fds, 3, (int)left);
        if (fds[2].revents != 0) bdm_note_end(r);
    }
}

/* Must come last. */
uint32_t bdm_linux_system_program_close(uint64_t run, uint8_t *errors, size_t room, uint64_t *used) {
    bdm_run *r = bdm_run_of(run);
    *used = 0;
    bdm_read_errors(r);
    if (!r->gone) {
        shutdown(r->life, SHUT_WR);
        struct pollfd end = {r->life, POLLIN, 0};
        int64_t until = bdm_now_ms() + BDM_KILL_WAIT_MS;
        int woke = 0;
        while (woke == 0 && bdm_now_ms() < until) {
            /* What the program wrote last to stderr is often the reason why it failed. */
            bdm_read_errors(r);
            woke = poll(&end, 1, 20);
            if (woke < 0 && errno == EINTR) woke = 0;
        }
        /* A process that waits for a dead disk, for example. It dies when that wait is over. */
        if (woke == 0) kill(r->keeper, SIGKILL);
        bdm_note_end(r);
    }
    while (r->err >= 0 && bdm_now_ms() < r->pipes_until) {
        bdm_read_errors(r);
        struct pollfd rest = {r->err, POLLIN, 0};
        if (r->err >= 0) poll(&rest, 1, 20);
    }
    bdm_shut(&r->life);
    bdm_shut(&r->out);
    bdm_shut(&r->err);
    size_t len = r->len < room ? r->len : room;
    size_t from = (r->next + BDM_ERROR_ROOM - len) % BDM_ERROR_ROOM;
    for (size_t i = 0; i < len; i++) errors[i] = r->errors[(from + i) % BDM_ERROR_ROOM];
    *used = len;
    uint32_t code = WIFEXITED(r->status) ? (uint32_t)WEXITSTATUS(r->status) : 1;
    free(r);
    return code;
}

/* For tests: a process of ours starts the program, reads its first line and dies without a word. The line holds ids,
   and the answer is the last one. */
uint32_t bdm_linux_system_test_orphan(const uint8_t *path, size_t path_len, const uint8_t *args, size_t args_len) {
    int ends[2];
    if (pipe2(ends, O_CLOEXEC) != 0) return 0;
    pid_t child = fork();
    if (child == 0) {
        uint64_t run = 0, got = 0, len = 0;
        uint8_t text[256];
        if (bdm_linux_system_program_start(path, path_len, args, args_len, &run) == 0) {
            for (int i = 0; i < 100 && (len == 0 || text[len - 1] != '\n'); i++) {
                bdm_linux_system_program_read(run, 100, text + len, sizeof(text) - len, &got);
                len += got;
            }
        }
        ssize_t told = write(ends[1], text, len);
        (void)told;
        kill(getpid(), SIGKILL);
    }
    close(ends[1]);
    char line[256] = {0};
    ssize_t got = read(ends[0], line, sizeof(line) - 1);
    close(ends[0]);
    waitpid(child, NULL, 0);
    char *last = got > 0 ? strrchr(line, ' ') : NULL;
    return last == NULL ? 0 : (uint32_t)strtoul(last, NULL, 10);
}

/* For tests: the open file descriptors of this process. */
uint32_t bdm_linux_system_test_fds(void) {
    uint32_t count = 0;
    for (int fd = 0; fd < 1024; fd++) count += fcntl(fd, F_GETFD) >= 0;
    return count;
}
