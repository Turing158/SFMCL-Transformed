The native drag acceptance fixture uses these upstream protocol definitions:

- `wlr-virtual-pointer-unstable-v1.xml`: [swaywm/wlr-protocols](https://github.com/swaywm/wlr-protocols/blob/master/unstable/wlr-virtual-pointer-unstable-v1.xml), retrieved 2026-12-03.
- `virtual-keyboard-unstable-v1.xml`: [swaywm/wlroots](https://github.com/swaywm/wlroots/blob/master/protocol/virtual-keyboard-unstable-v1.xml), retrieved 2026-12-03.

Both files retain their upstream copyright and license notices. `check-native-wayland.sh` generates and compiles the client bindings in its disposable runtime directory. The helper supplies a complete input seat and sends real Wayland pointer events to the headless Sway compositor. The application and the GTK drag source remain separate native Wayland clients.

The helper also accepts `key <evdev-code> <0|1>` with the system XKB keymap. Native GLFW game acceptance keeps this device alive and uses Linux `KEY_F2` (60) for screenshots; a text injection tool's generated keymap does not preserve the scan codes GLFW uses for function keys. Set `SFMCL_TEST_WAYLAND_INPUT` to the compiled helper when using `SFMCL_TEST_NATIVE_WAYLAND_GAME=1`.

`check-native-wayland.sh <launcher> <evidence-directory> native-java21` builds this helper and runs Minecraft 1.21.1 with XWayland disabled. Set `JAVA_HOME` to Java 21 and run inside a D-Bus session. The game fixture uses 640×360, view distance 2 and a 10 FPS limit for software rendering; application and JVM defaults are unchanged. Set `SFMCL_TEST_REQUIRE_DEFAULT_JVM=1` to assert that no JVM option environment variables or JIT overrides are present. The check requires an F2 terrain image, then closes and reopens the launcher, verifies the same JVM and host are recovered, and ends that test game.
