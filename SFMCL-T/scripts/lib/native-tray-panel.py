"""Locate GNOME panel controls with AT-SPI and click through Mutter's input API."""
import json
import os
from pathlib import Path
import subprocess
import sys
import time

import dbus
import pyatspi
from gi.repository import GLib

if not os.environ.get("SFMCL_TEST_GNOME_TRAY") or os.environ.get("SFMCL_TEST_PRIVATE_TRAY_BUS") != "1":
    raise SystemExit("Use check-gnome-tray.sh on its private session")

bus = dbus.SessionBus()
daemon = dbus.Interface(bus.get_object("org.freedesktop.DBus", "/org/freedesktop/DBus"), "org.freedesktop.DBus")
shell_pid = int(daemon.GetConnectionUnixProcessID("org.gnome.Shell"))


def walk(node, depth=0):
    if depth > 30:
        return
    yield node
    for child in node:
        yield from walk(child, depth + 1)


def controls():
    for application in pyatspi.Registry.getDesktop(0):
        if application.get_process_id() == shell_pid:
            yield from walk(application)


def action_for(node):
    try:
        return node.queryAction()
    except NotImplementedError:
        return None


def describe(node):
    action = action_for(node)
    try:
        rect = node.queryComponent().getExtents(pyatspi.DESKTOP_COORDS)
        bounds = {"x": rect.x, "y": rect.y, "width": rect.width, "height": rect.height}
    except NotImplementedError:
        bounds = None
    return {"name": node.name, "role": node.getRoleName(),
            "showing": node.getState().contains(pyatspi.STATE_SHOWING),
            "bounds": bounds,
            "actions": [action.getName(i) for i in range(action.nActions)] if action else []}


def indicator_name():
    properties = "org.freedesktop.DBus.Properties"
    watcher = bus.get_object("org.kde.StatusNotifierWatcher", "/StatusNotifierWatcher")
    entries = dbus.Interface(watcher, properties).Get("org.kde.StatusNotifierWatcher", "RegisteredStatusNotifierItems")
    names = []
    for entry in entries:
        service, path = str(entry).split("/", 1)
        item = bus.get_object(service.removesuffix("@"), "/" + path)
        values = dbus.Interface(item, properties).GetAll("org.kde.StatusNotifierItem")
        if values.get("Status") == "Active":
            names.append(str(values.get("IconAccessibleDesc") or values.get("Title") or ""))
    if len(names) != 1 or not names[0]:
        raise SystemExit("Expected one named active test indicator")
    return names[0]


def input_session():
    remote = "org.gnome.Mutter.RemoteDesktop"
    if int(daemon.GetConnectionUnixProcessID(remote)) != shell_pid:
        raise SystemExit("Input service does not belong to the private GNOME Shell")
    manager = dbus.Interface(bus.get_object(remote, "/org/gnome/Mutter/RemoteDesktop"), remote)
    session = dbus.Interface(bus.get_object(remote, manager.CreateSession()), remote + ".Session")
    session.Start()
    # Keep this one session throughout the menu interaction: starting/stopping
    # remote input adds/removes a sharing icon and relocates the open popup.
    time.sleep(0.5)
    return session


def leave_overview():
    shell = bus.get_object("org.gnome.Shell", "/org/gnome/Shell")
    properties = dbus.Interface(shell, "org.freedesktop.DBus.Properties")
    interface = "org.gnome.Shell"
    was_active = bool(properties.Get(interface, "OverviewActive"))
    if was_active:
        properties.Set(interface, "OverviewActive", dbus.Boolean(False))
        deadline = time.monotonic() + 10
        while properties.Get(interface, "OverviewActive"):
            if time.monotonic() >= deadline:
                raise SystemExit("GNOME did not leave Overview before opening the tray menu")
            time.sleep(0.2)
    return {"wasActive": was_active, "activeAtOpen": False}


def click(session, control):
    result = read_accessibility(lambda: describe(control))
    rect = result["bounds"]
    if not result["showing"] or not rect or min(rect["x"], rect["y"]) < 0 or min(rect["width"], rect["height"]) <= 0:
        raise SystemExit("GNOME panel control has invalid desktop bounds")
    x, y = rect["x"] + rect["width"] / 2, rect["y"] + rect["height"] / 2
    # The private compositor has one output at (0, 0). Clamp to its origin
    # before moving to AT-SPI's observed coordinates; never guess icon positions.
    session.NotifyPointerMotionRelative(-10000.0, -10000.0)
    time.sleep(0.15)
    session.NotifyPointerMotionRelative(float(x), float(y))
    time.sleep(0.15)
    session.NotifyPointerButton(272, True)
    time.sleep(0.1)
    session.NotifyPointerButton(272, False)
    time.sleep(0.2)
    result.update({"shellPid": shell_pid, "input": "Mutter RemoteDesktop pointer", "click": {"x": x, "y": y}})
    return result


control_index = None


def find_control(name, role=None):
    global control_index
    if control_index is None:
        index = {}
        for node in controls():
            index.setdefault(node.name.replace("_", ""), []).append(node)
        control_index = index
    # AT-SPI properties are IPC calls. Index the existing menu tree once, then
    # query only the live visibility and geometry of the requested controls.
    matches = [node for node in control_index.get(name.replace("_", ""), [])
               if node.getState().contains(pyatspi.STATE_SHOWING)
               and (role is None or node.getRoleName() == role)]
    if len(matches) > 1:
        raise SystemExit("Ambiguous GNOME panel control: " + name)
    return matches[0] if matches else None


def wait_control(name, role=None):
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        control = find_control(name, role)
        if control is not None:
            return control
        time.sleep(0.2)
    raise SystemExit("GNOME panel control did not appear: " + name)


def read_accessibility(operation):
    # GNOME can briefly miss an AT-SPI deadline while software-rendering Minecraft.
    # Retry reads only so a pointer click or key press is never dispatched twice.
    for attempt in range(3):
        try:
            return operation()
        except GLib.Error as error:
            if attempt == 2 or error.domain != "atspi_error" or "timeout" not in error.message.lower():
                raise
            time.sleep(0.5)


def focused_item(label):
    node = label
    for _ in range(4):
        node.clear_cache()
        if node.getState().contains(pyatspi.STATE_FOCUSED) and node.getRoleName() == "menu item":
            return describe(node)
        node = node.parent
        if node is None:
            break
    return None


def activate_menu(session, label):
    keys = []
    def key(name, value):
        session.NotifyKeyboardKeysym(dbus.UInt32(value), True)
        session.NotifyKeyboardKeysym(dbus.UInt32(value), False)
        keys.append(name)
        time.sleep(0.3)

    def wait_for_focus():
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            focused = read_accessibility(lambda: focused_item(label))
            if focused is not None:
                return focused
            time.sleep(0.2)
        return None

    # Move actual keyboard focus to the observed item before activating it.
    # This avoids Mutter's top-edge relative-pointer barrier in headless mode.
    focused = read_accessibility(lambda: focused_item(label))
    if focused is None:
        key("Down", 0xff54)
        focused = wait_for_focus()
    if focused is None:
        key("Up", 0xff52)
        focused = wait_for_focus()
    if focused is None:
        raise SystemExit("GNOME did not focus the show-launcher menu item")
    name = read_accessibility(lambda: label.name)
    key("Return", 0xff0d)
    return {"name": name, "input": "Mutter RemoteDesktop keyboard", "keys": keys,
            "focusedItem": focused, "shellPid": shell_pid}


mode = sys.argv[1]
if mode in ("extension-info", "disable"):
    extensions = dbus.Interface(bus.get_object("org.gnome.Shell", "/org/gnome/Shell"), "org.gnome.Shell.Extensions")
    uuid = os.environ["SFMCL_TEST_GNOME_TRAY"]
    if mode == "disable" and not extensions.DisableExtension(uuid):
        raise SystemExit("GNOME refused to disable the private test extension")
    info = extensions.GetExtensionInfo(uuid)
    print(json.dumps({"uuid": str(info["uuid"]), "name": str(info["name"]),
                      "state": int(info["state"]), "version": info.get("version"),
                      "shellPid": shell_pid}, ensure_ascii=False))
elif mode == "focus-launcher":
    owner = int(sys.argv[2])
    def launcher_active():
        for application in pyatspi.Registry.getDesktop(0):
            if application.get_process_id() != owner:
                continue
            for window in application:
                window.clear_cache()
                if window.name.startswith("SFMCL-T ·") and window.getState().contains(pyatspi.STATE_ACTIVE):
                    return True
        return False

    def wait_for_active_launcher():
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            if read_accessibility(launcher_active):
                return True
            time.sleep(0.2)
        return False

    switches = 0
    session = input_session()
    try:
        active = wait_for_active_launcher()
        while not active and switches < 3:
            session.NotifyKeyboardKeysym(dbus.UInt32(0xffe9), True)  # Alt
            session.NotifyKeyboardKeysym(dbus.UInt32(0xff09), True)  # Tab
            session.NotifyKeyboardKeysym(dbus.UInt32(0xff09), False)
            session.NotifyKeyboardKeysym(dbus.UInt32(0xffe9), False)
            switches += 1
            active = wait_for_active_launcher()
        if not active:
            raise SystemExit("Could not focus the test launcher through GNOME")
        print(json.dumps({"pid": owner, "active": True, "altTabSwitches": switches}))
    finally:
        session.Stop()
elif mode == "dump":
    print(json.dumps([describe(node) for node in controls() if node.name], ensure_ascii=False))
elif mode == "restore":
    screenshot = Path(sys.argv[2])
    progress = {}
    def checkpoint(name, value):
        progress[name] = value
        screenshot.with_suffix(".json").write_text(json.dumps(progress, ensure_ascii=False, indent=2))
    session = input_session()
    try:
        overview = leave_overview()
        checkpoint("overview", overview)
        indicator = indicator_name()
        opened = click(session, read_accessibility(lambda: wait_control(indicator, "menu")))
        checkpoint("panelOpened", opened)
        label = read_accessibility(lambda: wait_control("显示启动器"))
        menu = read_accessibility(lambda: describe(label))
        checkpoint("panelMenu", menu)
        subprocess.run(["gnome-screenshot", "-f", str(screenshot)], check=True, timeout=15)
        deadline = time.monotonic() + 15
        while not screenshot.exists() or screenshot.stat().st_size <= 8:
            if time.monotonic() > deadline:
                raise SystemExit("GNOME panel screenshot did not finish")
            time.sleep(0.1)
        activated = activate_menu(session, label)
        checkpoint("activation", activated)
        print(json.dumps({"overview": overview, "panelOpened": opened,
                          "panelMenu": menu, "activation": activated}, ensure_ascii=False))
    finally:
        session.Stop()
else:
    raise SystemExit("Expected extension-info, disable, focus-launcher, dump or restore")
