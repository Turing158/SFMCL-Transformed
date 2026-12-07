"""A separate GTK process offering native X11 or Wayland drag data."""
import json
import os
import pathlib
import sys

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
from gi.repository import Gdk, GLib, Gtk

wayland = os.environ.get("GDK_BACKEND") == "wayland"
if not wayland:
    gi.require_version("GdkX11", "3.0")
    from gi.repository import GdkX11

mime, payload, report_file = sys.argv[1:]
report = {"mime": mime, "pid": os.getpid(), "requests": [], "ended": False}
active_context = None


def save():
    temporary = pathlib.Path(report_file + ".tmp")
    temporary.write_text(json.dumps(report), encoding="utf-8")
    temporary.replace(report_file)


window = Gtk.Window(title="SFMCL native drag source")
window.set_default_size(230, 150)
if not wayland:
    window.move(10, 40)
source = Gtk.EventBox()
source.add(Gtk.Label(label="Drag test data"))
source.drag_source_set(
    Gdk.ModifierType.BUTTON1_MASK,
    [Gtk.TargetEntry.new(mime, Gtk.TargetFlags.OTHER_APP, 0)],
    Gdk.DragAction.COPY,
)


def requested(widget, context, selection, info, timestamp):
    selection.set(selection.get_target(), 8, payload.encode("utf-8"))
    report["requests"].append(selection.get_target().name())
    save()


def ended(widget, context):
    report["ended"] = True
    report["action"] = int(context.get_selected_action())
    save()


def begun(widget, context):
    global active_context
    active_context = context


def observe_action():
    if active_context is not None and not report["ended"]:
        action = int(active_context.get_selected_action())
        if report.get("selectedAction") != action:
            report["selectedAction"] = action
            report.setdefault("reportedActions", []).append(action)
            save()
    return True


def failed(widget, context, result):
    report["failure"] = int(result)
    save()
    return False


source.connect("drag-data-get", requested)
source.connect("drag-begin", begun)
source.connect("drag-end", ended)
source.connect("drag-failed", failed)
window.add(source)
window.connect("destroy", Gtk.main_quit)
window.show_all()


def ready():
    report["backend"] = Gdk.Display.get_default().__gtype__.name
    if not wayland:
        report["window"] = window.get_window().get_xid()
    save()
    return False


GLib.idle_add(ready)
GLib.timeout_add(100, observe_action)
Gtk.main()
