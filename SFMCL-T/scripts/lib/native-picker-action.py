"""Activate a visible GTK picker button for one test process via AT-SPI."""
import json
import sys
import pyatspi

owner, title, action = sys.argv[1:]
labels = {
    "accept": ("选择", "保存", "Open", "Save", "Select"),
    "cancel": ("取消", "Cancel"),
    "replace": ("替换", "Replace"),
}[action]


def activate(node):
    state = node.getState()
    if (node.getRole() == pyatspi.ROLE_PUSH_BUTTON
            and node.name.lstrip("_") in labels
            and state.contains(pyatspi.STATE_SHOWING)
            and state.contains(pyatspi.STATE_ENABLED)):
        bounds = node.queryComponent().getExtents(pyatspi.DESKTOP_COORDS)
        return {"label": node.name, "bounds": [bounds.x, bounds.y, bounds.width, bounds.height],
                "activated": node.queryAction().doAction(0)}
    for child in node:
        found = activate(child)
        if found:
            return found


result = None
for application in pyatspi.Registry.getDesktop(0):
    if application.get_process_id() != int(owner):
        continue
    for window in application:
        if window.name == title and window.getState().contains(pyatspi.STATE_SHOWING):
            result = activate(window)
            if result:
                break
print(json.dumps(result))
