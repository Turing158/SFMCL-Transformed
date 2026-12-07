"""Find the GTK launcher or cancel its native picker through AT-SPI."""

import json
import sys

import pyatspi


def matching_windows(title, owner):
    roles = (pyatspi.ROLE_FRAME, pyatspi.ROLE_DIALOG, pyatspi.ROLE_FILE_CHOOSER)
    for application in pyatspi.Registry.getDesktop(0):
        pid = application.get_process_id()
        if owner and pid != int(owner):
            continue
        for window in application:
            if window.getRole() in roles and window.name.startswith(title):
                if window.getState().contains(pyatspi.STATE_SHOWING):
                    yield pid, window


def cancel_picker(window):
    for child in window:
        if child.getRole() == pyatspi.ROLE_PUSH_BUTTON and child.name.lstrip("_") in ("Cancel", "取消"):
            return child.queryAction().doAction(0)
        if cancel_picker(child):
            return True
    return False


action, title, owner = sys.argv[1:]
windows = list(matching_windows(title, owner))
if action == "find":
    print(json.dumps(sorted({pid for pid, _ in windows})))
elif action == "cancel" and owner:
    print(json.dumps(len(windows) == 1 and cancel_picker(windows[0][1])))
else:
    sys.exit("Expected find or cancel for a specific process")
