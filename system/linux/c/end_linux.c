/* SIGTERM, SIGINT and SIGHUP as a wish to end: the end of the login session, Ctrl+C and a closed terminal. The app
   asks each turn and then ends as after Quit, so the queue saves where it is. A second one ends the program at once. */

#include <signal.h>
#include <stdint.h>
#include <string.h>

static volatile sig_atomic_t asked;

static void note(int number) {
    (void)number;
    asked = 1;
}

void bdm_linux_system_listen_for_end(void) {
    static const int numbers[] = {SIGTERM, SIGINT, SIGHUP};
    struct sigaction act;
    memset(&act, 0, sizeof(act));
    act.sa_handler = note;
    act.sa_flags = SA_RESTART | (int)SA_RESETHAND;
    sigemptyset(&act.sa_mask);
    for (size_t i = 0; i < sizeof(numbers) / sizeof(numbers[0]); i++) {
        struct sigaction old;
        /* nohup and a job in the background leave some of them ignored, and they stay so. */
        if (sigaction(numbers[i], NULL, &old) == 0 && old.sa_handler != SIG_IGN) sigaction(numbers[i], &act, NULL);
    }
}

uint32_t bdm_linux_system_asked_to_end(void) { return asked != 0; }

/* For tests: this process asks itself. */
void bdm_linux_system_test_ask(void) { raise(SIGTERM); }
