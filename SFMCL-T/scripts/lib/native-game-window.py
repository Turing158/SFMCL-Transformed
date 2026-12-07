"""Inspect a real Minecraft frame or send WM_DELETE_WINDOW to its owned X11 window."""
import ctypes as c
import json
import os
import sys

if sys.argv[1] != "terrain" and os.environ.get("SFMCL_TEST_PRIVATE_TRAY_BUS") != "1":
    raise SystemExit("Use the private GNOME tray acceptance session")

if sys.argv[1] == "terrain":
    import gi
    gi.require_version("GdkPixbuf", "2.0")
    from gi.repository import GdkPixbuf
    image = GdkPixbuf.Pixbuf.new_from_file(sys.argv[2]).scale_simple(80, 45, GdkPixbuf.InterpType.BILINEAR)
    pixels, stride, channels = image.get_pixels(), image.get_rowstride(), image.get_n_channels()
    def rgb(x, y):
        offset = y * stride + x * channels
        return pixels[offset:offset + 3]
    grass = sum(g >= 24 and g > r * 1.12 and g > b * 1.15
                for y in range(26, 34) for x in range(4, 28) for r, g, b in [rgb(x, y)])
    sky = sum(b >= 150 and g >= 100 and b > r * 1.15 and b > g * 1.05
              for y in range(4, 10) for x in range(4, 28) for r, g, b in [rgb(x, y)])
    print(json.dumps({"grass": grass, "blueSky": sky, "terrain": grass >= 48 and sky >= 100}))
elif sys.argv[1] == "close":
    # Unlike xdotool windowclose (XDestroyWindow), this requests the normal GLFW
    # close handler, allowing Minecraft to save its world and exit with code 0.
    window, expected_pid = map(int, sys.argv[2:4])
    x = c.CDLL("libX11.so.6")
    x.XOpenDisplay.argtypes, x.XOpenDisplay.restype = [c.c_char_p], c.c_void_p
    x.XInternAtom.argtypes, x.XInternAtom.restype = [c.c_void_p, c.c_char_p, c.c_int], c.c_ulong
    x.XGetWindowProperty.argtypes = [c.c_void_p, c.c_ulong, c.c_ulong, c.c_long, c.c_long,
                                    c.c_int, c.c_ulong, c.POINTER(c.c_ulong), c.POINTER(c.c_int),
                                    c.POINTER(c.c_ulong), c.POINTER(c.c_ulong), c.POINTER(c.c_void_p)]
    x.XGetWMProtocols.argtypes = [c.c_void_p, c.c_ulong, c.POINTER(c.POINTER(c.c_ulong)), c.POINTER(c.c_int)]
    x.XSendEvent.argtypes = [c.c_void_p, c.c_ulong, c.c_int, c.c_long, c.c_void_p]
    x.XFlush.argtypes = x.XCloseDisplay.argtypes = [c.c_void_p]
    x.XFree.argtypes = [c.c_void_p]
    class Data(c.Union):
        _fields_ = [("b", c.c_char * 20), ("s", c.c_short * 10), ("l", c.c_long * 5)]
    class Message(c.Structure):
        _fields_ = [("type", c.c_int), ("serial", c.c_ulong), ("send_event", c.c_int),
                    ("display", c.c_void_p), ("window", c.c_ulong), ("message_type", c.c_ulong),
                    ("format", c.c_int), ("data", Data)]
    class Event(c.Union):
        _fields_ = [("message", Message), ("pad", c.c_long * 24)]
    display = x.XOpenDisplay(None)
    if not display:
        raise SystemExit("Cannot open the test XWayland display")
    try:
        actual_type, fmt, count, remaining, value = c.c_ulong(), c.c_int(), c.c_ulong(), c.c_ulong(), c.c_void_p()
        pid_atom = x.XInternAtom(display, b"_NET_WM_PID", False)
        status = x.XGetWindowProperty(display, window, pid_atom, 0, 1, False, 6,
                                     c.byref(actual_type), c.byref(fmt), c.byref(count), c.byref(remaining), c.byref(value))
        try:
            assert status == 0 and fmt.value == 32 and count.value == 1 and value.value
            assert c.cast(value, c.POINTER(c.c_ulong))[0] == expected_pid, "Window does not belong to the test JVM"
        finally:
            if value.value:
                x.XFree(value)
        protocols, length = c.POINTER(c.c_ulong)(), c.c_int()
        delete = x.XInternAtom(display, b"WM_DELETE_WINDOW", False)
        assert x.XGetWMProtocols(display, window, c.byref(protocols), c.byref(length))
        try:
            assert delete in protocols[:length.value], "Game does not support normal window close"
        finally:
            x.XFree(protocols)
        event = Event()
        event.message = Message(33, 0, True, display, window,
                                x.XInternAtom(display, b"WM_PROTOCOLS", False), 32, Data())
        event.message.data.l[0] = delete
        assert x.XSendEvent(display, window, False, 0, c.byref(event))
        x.XFlush(display)
        print(json.dumps({"window": window, "pid": expected_pid, "method": "WM_DELETE_WINDOW"}))
    finally:
        x.XCloseDisplay(display)
else:
    raise SystemExit("Expected terrain or close")
