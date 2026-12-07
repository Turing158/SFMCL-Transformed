"""Disposable StatusNotifier host and DBusMenu client for native integration tests.

Run only on the private dbus-run-session bus created by check-native-tray.sh.
This exercises the real application's D-Bus interface, not a physical panel.
"""
import json
import os
import sys
import signal
import time
import dbus
import dbus.service
from dbus.mainloop.glib import DBusGMainLoop
from gi.repository import GLib

if os.environ.get("SFMCL_TEST_PRIVATE_TRAY_BUS") != "1":
    raise SystemExit("Use check-native-tray.sh with a private D-Bus session")
DBusGMainLoop(set_as_default=True)
bus = dbus.SessionBus()
interface = "org.kde.StatusNotifierWatcher"
properties = "org.freedesktop.DBus.Properties"


class Watcher(dbus.service.Object):
    def __init__(self):
        self.items = []
        self.delayed_queries = 0
        self.name = dbus.service.BusName(interface, bus, do_not_queue=True)
        super().__init__(bus, "/StatusNotifierWatcher")

    @dbus.service.method(interface, in_signature="s", sender_keyword="sender")
    def RegisterStatusNotifierItem(self, service, sender):
        entry = sender + service if service.startswith("/") else service + "/StatusNotifierItem"
        if entry not in self.items:
            self.items.append(entry)
            self.StatusNotifierItemRegistered(entry)

    @dbus.service.method(interface, in_signature="s")
    def RegisterStatusNotifierHost(self, service):
        pass

    @dbus.service.signal(interface, signature="s")
    def StatusNotifierItemRegistered(self, entry):
        pass

    @dbus.service.method(properties, in_signature="ss", out_signature="v")
    def Get(self, requested_interface, name):
        if name == "IsStatusNotifierHostRegistered" and self.delayed_queries:
            self.delayed_queries -= 1
            time.sleep(2)
            print("DELAYED_HOST_QUERY", flush=True)
        return self.GetAll(requested_interface)[name]

    @dbus.service.method(properties, in_signature="s", out_signature="a{sv}")
    def GetAll(self, requested_interface):
        if requested_interface != interface:
            raise dbus.exceptions.DBusException("Unknown interface")
        return {"RegisteredStatusNotifierItems": dbus.Array(self.items, signature="s"),
                "IsStatusNotifierHostRegistered": dbus.Boolean(True),
                "ProtocolVersion": dbus.Int32(0)}


def registered():
    watcher = bus.get_object(interface, "/StatusNotifierWatcher")
    return dbus.Interface(watcher, properties).Get(interface, "RegisteredStatusNotifierItems")


def describe():
    result = []
    for entry in registered():
        name, object_path = str(entry).split("/", 1)
        # GNOME AppIndicators separates the bus name and object path with '@'.
        # Other StatusNotifier hosts concatenate them directly.
        name = name.removesuffix("@")
        try:
            item = bus.get_object(name, "/" + object_path)
            values = dbus.Interface(item, properties).GetAll("org.kde.StatusNotifierItem")
        except dbus.DBusException:
            continue
        result.append({"service": name, "path": "/" + object_path,
                       "id": str(values.get("Id", "")), "status": str(values.get("Status", "")),
                       "menu": str(values.get("Menu", "")), "title": str(values.get("Title", ""))})
    return result


def menu_entries(node):
    result = [{"id": int(node[0]), "label": str(node[1].get("label", ""))}]
    for child in node[2]:
        result.extend(menu_entries(child))
    return result


mode = sys.argv[1]
if mode == "serve":
    watcher = Watcher()
    if os.environ.get("SFMCL_TEST_TRAY_DELAY_QUERY") == "1":
        delay_count = int(os.environ.get("SFMCL_TEST_TRAY_DELAY_COUNT", "1"))
        if not 1 <= delay_count <= 5:
            raise SystemExit("Expected 1 to 5 delayed host queries")
        def arm_query_delay():
            watcher.delayed_queries = delay_count
            return True
        GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGUSR1, arm_query_delay)
    print("READY", flush=True)
    GLib.MainLoop().run()
elif mode == "inspect":
    print(json.dumps(describe()))
elif mode == "show":
    active = [item for item in describe() if item["status"] == "Active"]
    if len(active) != 1:
        raise SystemExit("Expected exactly one active test indicator")
    item = active[0]
    menu = dbus.Interface(bus.get_object(item["service"], item["menu"]), "com.canonical.dbusmenu")
    revision, layout = menu.GetLayout(0, -1, dbus.Array([], signature="s"))
    entry = next(entry for entry in menu_entries(layout) if entry["label"].replace("_", "") == "显示启动器")
    menu.Event(entry["id"], "clicked", dbus.String(""), dbus.UInt32(0))
    print(json.dumps({"activated": entry, "indicator": item, "revision": int(revision)}))
else:
    raise SystemExit("Expected serve, inspect or show")
