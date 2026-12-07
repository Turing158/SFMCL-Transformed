// Provide a complete headless seat and deliver native Wayland pointer/key input.
#define _GNU_SOURCE
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <time.h>
#include <unistd.h>
#include <wayland-client.h>
#include <xkbcommon/xkbcommon.h>
#include "virtual-pointer-client.h"
#include "virtual-keyboard-client.h"

static struct zwlr_virtual_pointer_manager_v1 *manager;
static struct zwp_virtual_keyboard_manager_v1 *keyboard_manager;
static struct wl_seat *seat;

static void capabilities(void *data, struct wl_seat *object, uint32_t value) {
    (void)data;
    (void)object;
    (void)value;
}

static const struct wl_seat_listener seat_listener = {.capabilities = capabilities};

static void global(void *data, struct wl_registry *registry, uint32_t name,
                   const char *interface, uint32_t version) {
    (void)data;
    (void)version;
    if (strcmp(interface, zwlr_virtual_pointer_manager_v1_interface.name) == 0) {
        manager = wl_registry_bind(registry, name,
            &zwlr_virtual_pointer_manager_v1_interface, 1);
    } else if (strcmp(interface, zwp_virtual_keyboard_manager_v1_interface.name) == 0) {
        keyboard_manager = wl_registry_bind(registry, name,
            &zwp_virtual_keyboard_manager_v1_interface, 1);
    } else if (strcmp(interface, wl_seat_interface.name) == 0 && !seat) {
        seat = wl_registry_bind(registry, name, &wl_seat_interface, 1);
        wl_seat_add_listener(seat, &seat_listener, NULL);
    }
}

static void removed(void *data, struct wl_registry *registry, uint32_t name) {
    (void)data;
    (void)registry;
    (void)name;
}

int main(void) {
    struct wl_display *display = wl_display_connect(NULL);
    if (!display) return 1;
    struct wl_registry *registry = wl_display_get_registry(display);
    const struct wl_registry_listener listener = {global, removed};
    wl_registry_add_listener(registry, &listener, NULL);
    if (wl_display_roundtrip(display) < 0 || !manager || !keyboard_manager || !seat) {
        fprintf(stderr, "Compositor has no virtual pointer, keyboard or seat\n");
        wl_display_disconnect(display);
        return 1;
    }
    struct zwlr_virtual_pointer_v1 *pointer =
        zwlr_virtual_pointer_manager_v1_create_virtual_pointer(manager, seat);
    struct xkb_context *context = xkb_context_new(XKB_CONTEXT_NO_FLAGS);
    if (!context) return 1;
    struct xkb_keymap *keymap = xkb_keymap_new_from_names(context, NULL, XKB_KEYMAP_COMPILE_NO_FLAGS);
    if (!keymap) return 1;
    char *keys = xkb_keymap_get_as_string(keymap, XKB_KEYMAP_FORMAT_TEXT_V1);
    if (!keys) return 1;
    size_t length = strlen(keys) + 1;
    int fd = memfd_create("sfmcl-test-keymap", MFD_CLOEXEC);
    if (fd < 0 || write(fd, keys, length) != (ssize_t)length) return 1;
    struct zwp_virtual_keyboard_v1 *keyboard =
        zwp_virtual_keyboard_manager_v1_create_virtual_keyboard(keyboard_manager, seat);
    zwp_virtual_keyboard_v1_keymap(keyboard, WL_KEYBOARD_KEYMAP_FORMAT_XKB_V1, fd, (uint32_t)length);
    zwp_virtual_keyboard_v1_modifiers(keyboard, 0, 0, 0, 0);
    close(fd);
    free(keys);
    xkb_keymap_unref(keymap);
    xkb_context_unref(context);
    if (!pointer || wl_display_roundtrip(display) < 0) {
        wl_display_disconnect(display);
        return 1;
    }
    puts("ready");
    fflush(stdout);
    char command[128];
    while (fgets(command, sizeof(command), stdin)) {
        struct timespec now;
        clock_gettime(CLOCK_MONOTONIC, &now);
        uint32_t time = (uint32_t)(now.tv_sec * 1000 + now.tv_nsec / 1000000);
        unsigned x, y, width, height, key, pressed;
        if (sscanf(command, "move %u %u %u %u", &x, &y, &width, &height) == 4) {
            zwlr_virtual_pointer_v1_motion_absolute(pointer, time, x, y, width, height);
        } else if (strcmp(command, "press\n") == 0 || strcmp(command, "release\n") == 0) {
            zwlr_virtual_pointer_v1_button(pointer, time, 0x110,
                command[0] == 'p' ? WL_POINTER_BUTTON_STATE_PRESSED : WL_POINTER_BUTTON_STATE_RELEASED);
        } else if (sscanf(command, "key %u %u", &key, &pressed) == 2 && key <= 255 && pressed <= 1) {
            zwp_virtual_keyboard_v1_key(keyboard, time, key, pressed);
        } else {
            fprintf(stderr, "Invalid pointer or key command\n");
            wl_display_disconnect(display);
            return 1;
        }
        zwlr_virtual_pointer_v1_frame(pointer);
        if (wl_display_roundtrip(display) < 0) break;
        puts("ok");
        fflush(stdout);
    }
    zwlr_virtual_pointer_v1_destroy(pointer);
    zwp_virtual_keyboard_v1_destroy(keyboard);
    wl_display_flush(display);
    wl_display_disconnect(display);
    return 0;
}
