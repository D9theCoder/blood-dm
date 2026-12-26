#include "bus_linux.h"

#include <stdio.h>

static _Thread_local const char *bdm_address;

const char *bdm_linux_desktop_test_address(void) { return bdm_address; }

/* An empty address means that there is no bus. The text lives as long as the program. */
void bdm_linux_desktop_test_bus(const uint8_t *address, size_t len) {
    bdm_address = strndup((const char *)address, len);
}

DBusConnection *bdm_linux_desktop_connect(const char *address) {
    if (address == NULL) address = getenv("DBUS_SESSION_BUS_ADDRESS");
    char usual[256];
    const char *folder = getenv("XDG_RUNTIME_DIR");
    if (address == NULL && folder != NULL && folder[0] == '/' &&
        snprintf(usual, sizeof(usual), "unix:path=%s/bus", folder) < (int)sizeof(usual)) {
        address = usual;
    }
    /* Without an address libdbus would start a bus of its own, where nobody listens. */
    if (address == NULL || address[0] == 0 || !dbus_threads_init_default()) return NULL;
    /* libdbus sends with MSG_NOSIGNAL, so it needs no change for the whole process. */
    dbus_connection_set_change_sigpipe(FALSE);
    /* A connection of our own. The shared one of libdbus would end the program when the bus goes away. */
    DBusConnection *bus = dbus_connection_open_private(address, NULL);
    if (bus == NULL) return NULL;
    dbus_connection_set_exit_on_disconnect(bus, FALSE);
    if (!dbus_bus_register(bus, NULL)) bdm_linux_desktop_disconnect(&bus);
    if (bus != NULL) dbus_connection_set_exit_on_disconnect(bus, FALSE);
    return bus;
}

void bdm_linux_desktop_disconnect(DBusConnection **bus) {
    if (*bus == NULL) return;
    dbus_connection_close(*bus);
    dbus_connection_unref(*bus);
    *bus = NULL;
}

DBusMessage *bdm_linux_desktop_ask(DBusConnection *bus, DBusMessage *call, int wait_ms, char *error, size_t room) {
    if (error != NULL) error[0] = 0;
    if (call == NULL) return NULL;
    DBusError why;
    dbus_error_init(&why);
    DBusMessage *reply = dbus_connection_send_with_reply_and_block(bus, call, wait_ms, &why);
    dbus_message_unref(call);
    if (reply == NULL && error != NULL) snprintf(error, room, "%s", why.name != NULL ? why.name : "");
    dbus_error_free(&why);
    return reply;
}
