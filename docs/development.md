# 开发、打包与跨平台验证

[返回项目介绍](../README.md)

## 联机支持

「联机」入口位于「版本管理」下方。「SFMCL联机」使用配套的 EasyTier 节点和 8 位字母或数字邀请码，房主填写房间名称与游戏中对局域网开放的端口后创建，好友查询邀请码再加入。房主心跳由桌面会话负责，切换页面不会中断；关闭房间或退出启动器时注销邀请码并释放本实例网络进程。

「陶瓦联机」使用 Terracotta v0.4.2。房主在 Minecraft 中对局域网开放世界，再点「创建房间」，即可复制完整的 `U/XXXX-XXXX-XXXX-XXXX` 邀请码。好友粘贴陶瓦码直接加入，可从游戏内的陶瓦联机大厅进入世界，也可在启动器中点「启动并连接」。

「自定义」使用完整长邀请码。「共享EasyTier节点」可填写 TCP / UDP / WSS 节点，WSS 未填写端口时使用 443。Windows、Linux x64 和 ARM64 可用「Cloudflare Tunnel + 本机EasyTier」建立自定义房间。两种自定义模式均采用免虚拟网卡代理，组件按需下载和校验。Linux x64 和 ARM64 也支持 SFMCL 联机和陶瓦联机。

Intel Mac 和 Apple Silicon 的开发构建已接入 SFMCL 联机、陶瓦联机、自定义共享 EasyTier 节点和 Cloudflare Tunnel 建房，原生会话待验收。

## 从源码运行

克隆仓库后，在仓库根目录启动：

```powershell
git clone https://github.com/Turing158/SFMCL-Transformed.git
cd SFMCL-Transformed
.\dev.cmd
```

开发入口会检查环境、按需执行 `npm ci`，再启动 Tauri 与 Vite。其他常用选项：

```powershell
.\dev.cmd -Check                       # 只检查开发环境
.\dev.cmd -Web                         # 仅预览浏览器界面
.\dev.cmd -Port 1430                   # 使用其他开发端口
.\dev.cmd -DataDir D:\SFMCLTDevData      # 指定开发配置目录
.\dev.cmd -InstallDependencies         # 重新执行 npm ci
```

脚本兼容 Windows PowerShell 5.1，可从任意工作目录调用。`npm run desktop` 使用同一入口；`npm run dev` 提供浏览器预览，文件操作、安装和游戏启动需要 Tauri 桌面环境。

默认开发端口为 `1420`。通过 `dev.cmd` / `dev.ps1` 启动时，若端口已被占用或被 Windows 保留，脚本会在其后的 99 个端口内寻找可用端口，显示实际端口，并同步 Vite 和 Tauri 的访问地址；`-Port` 指定优先尝试的端口。

开发实例默认使用根目录的 `.runtime/dev-data/`。已有的 `SFMCL_T_DATA_DIR` 会保留，也可用 `-DataDir` 覆盖；相对路径以仓库根目录为基准。

## 渠道凭据

维护者可用 `--import-channel` 导入当前用户的渠道配置。传入 UTF-8 普通文件的路径，上限为 64 KiB。`littleskin` 和 `curseforge` 文件分别包含单行 Client ID 或 API Key。`playtogether` 使用包含 `api_url` 和可选 `shared_node_urls` 的 JSON。命令校验本地格式，返回码 0 表示已保存。下面以 Linux 安装版为例，macOS 使用应用包内 `Contents/MacOS` 下的可执行文件，Windows 使用安装的 EXE。

```sh
sfmcl-t --import-channel littleskin ./client-id.txt
sfmcl-t --import-channel curseforge ./curseforge-key.txt
sfmcl-t --import-channel playtogether ./multiplayer.json
```

Microsoft Client ID 的默认值可通过 `SFMCL_T_MICROSOFT_CLIENT_ID` 设置。

LittleSkin OAuth 的 Client ID 由当前用户的开发版和安装版共用。Windows 从 `%LOCALAPPDATA%/SFMCL-T/service-credentials/littleskin.dat` 读取 DPAPI 密文，Linux 和 macOS 从系统凭据库读取。用户无需填写 Client ID，也不需要 Client Secret。应用必须先按 [LittleSkin 设备代码流文档](https://manual.littlesk.in/advanced/oauth2/device-authorization-grant) 注册并获批白名单，回调地址为 `https://open.littleskin.cn/oauth/callback`，申请范围为 `Yggdrasil.PlayerProfiles.Read Yggdrasil.MinecraftToken.Create offline_access`。本实现由启动器选择角色，不申请与读取权限冲突的 `Yggdrasil.PlayerProfiles.Select`。测试模式只允许应用创建者授权，公开使用前需申请解除测试模式。

协议按 [OAuth for Yggdrasil](https://manual.littlesk.in/feature/oauth-for-yggdrasil) 并结合线上接口实现；角色集合使用线上部署的 `sessionserver/session/minecraft/profile`（单数）路径，OpenAPI 文档中的复数 `/profiles` 路径目前返回 HTTP 404。接口错误会注明失败步骤和 HTTP 状态，已知 OAuth 错误还会显示错误码；不会输出服务端可能包含凭据的原始错误文本。`npm run test:yggdrasil` 覆盖密码和 OAuth 界面流程；Rust 测试使用本机模拟服务覆盖授权、轮询、取消、角色绑定、令牌轮换与加密持久化，并模拟线上对复数路径的 404 响应。真实 LittleSkin 授权需要有效的白名单 Client ID 和用户在浏览器中的操作。

CurseForge API Key 由 Rust 后端读取。开发环境可通过 `SFMCL_T_CURSEFORGE_API_KEY` 提供，或从本机的旧版 StarFallMCL 项目导入：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File SFMCL-T/scripts/import-curseforge-credential.ps1 -StarFallRoot D:\Projects\StarFall-Minecraft-Launcher
```

导入脚本验证凭据后，以 Windows DPAPI 密文保存到 `%LOCALAPPDATA%/SFMCL-T/service-credentials/curseforge.dat`，供当前用户的开发版和安装版共用。

配置目录、Microsoft Client ID 与 CurseForge Key 均兼容旧版 `TMCL_` 环境变量；非空的 `SFMCL_T_` 值优先。CurseForge 按环境变量、Windows 旧配置中的密钥、当前用户的渠道凭据依次读取。Windows 也兼容旧版 CurseForge 渠道目录。

凭据不写入源码、前端包或发布程序，相关本地文件已由 `.gitignore` 排除。面向公众提供统一渠道时，可将服务密钥保存在服务端并代理请求；客户端 DPAPI 用于本机保护，无法阻止当前 Windows 用户或管理员主动提取凭据。

## 构建发布包

统一入口是仓库根目录的 `node build.mjs`，也可以在 `SFMCL-T/` 内运行 `npm run package`。产物写入根目录的 `release/`。

### Windows

默认生成 x64 和 x86 两种架构的安装版、单文件版，共四个文件。

```powershell
.\build.ps1                            # 两个架构，各生成安装版和单文件版
.\build.ps1 -Architecture x86          # 仅生成 x86 的两种包
.\build.ps1 -Architecture x64          # 仅生成 x64 的两种包
.\build.ps1 installer -Architecture x86 # x86 安装版
.\build.ps1 single -Architecture x86    # x86 单文件 EXE
.\build.ps1 single -NoExeCompression    # 跳过 UPX 压缩
.\build.ps1 -Check                     # 只检查打包环境
```

| 模式 | 输出文件 | 说明 |
| --- | --- | --- |
| `installer` | `SFMCL-T_v<版本>_<架构>_installer.exe` | NSIS 安装包；检测系统 WebView2，缺少时可下载安装。 |
| `single` | `SFMCL-T_v<版本>_<架构>.exe` | 前端嵌入 EXE，使用系统 WebView2；默认通过 UPX 压缩。 |

版本号前统一带 `v`，单文件版省略类型后缀，例如 `SFMCL-T_v1.1.0_x86.exe`。`<架构>` 为 `x64` 或 `x86`。可通过 `rustup target add x86_64-pc-windows-msvc i686-pc-windows-msvc` 准备两个 Rust 目标，Windows SDK 也需包含对应架构的库。

也可调用 `build.ps1 -Mode <模式> -Architecture <架构>`，或在 `SFMCL-T/` 内运行 `npm run package`、`npm run package:x86`、`npm run package:x64`。`npm run package:installer -- -Architecture x86` 和 `npm run package:single -- -Architecture x86` 可分别生成 x86 安装版和单文件版。

打包工具缓存位于 `.runtime/packaging/`；UPX 会按需下载并校验，后续可复用缓存。Tauri 会准备 NSIS 安装工具。Java 由使用者另行安装。

为兼容 x86，当前使用带有 C 调用约定修正的本地 `unrar_sys` 依赖，说明与许可见 [UnRAR 兼容补丁](../SFMCL-T/vendor/unrar-sys/PATCHES.md)。

### Linux 和 macOS 测试包

在目标架构的宿主上准备 Node.js 20.19+ 或 22.12+、npm、Rust 1.90+ 和 Cargo。Ubuntu 24.04 使用以下依赖。

```sh
sudo apt-get update
sudo apt-get install -y build-essential pkg-config libwebkit2gtk-4.1-dev \
  libayatana-appindicator3-dev librsvg2-dev libssl-dev libdbus-1-dev libxdo-dev file \
  gstreamer1.0-tools gstreamer1.0-plugins-base gstreamer1.0-plugins-good
node build.mjs --check
node build.mjs                 # 生成 deb 安装包，也可显式指定 deb
```

macOS 安装 Xcode Command Line Tools，Apple Silicon 使用原生 arm64 工具链。在仓库根目录执行以下命令。

```sh
node build.mjs --check
node build.mjs dmg
```

可添加 `--arch x64` 或 `--arch arm64` 核对当前宿主。Linux 仅生成 `SFMCL-T_v<版本>_linux_<架构>.deb` 安装包，macOS 仅生成 `SFMCL-T_v<版本>_macos_<架构>.dmg`，最低系统版本配置为 14.0。仅 Windows 保留单文件版；后续打包不再生成 Linux AppImage 或 macOS ZIP。每份 Linux／macOS 安装包附带同名 `.sha256` 文件，在 `release/` 内用 `shasum -a 256 -c <包名>.sha256` 校验。

Linux 界面使用系统中文字体。deb 将 `fonts-noto-cjk` 列为推荐包。安装 deb 时若跳过了推荐包，界面中文字显示为方框，可运行 `sudo apt install fonts-noto-cjk` 并重启启动器。

Linux 媒体验收使用系统 GStreamer 媒体框架，需要上述 GStreamer 工具、base 和 good 插件包。

Ubuntu 安装或覆盖升级时，用 `sudo apt install ./SFMCL-T_v<版本>_linux_<架构>.deb` 安装已校验的同架构包。回退前退出启动器和游戏，备份启动器资料及游戏目录，再用 `sudo apt install --allow-downgrades ./<上一版文件名>.deb` 安装此前验证的包。

Linux 安装后可从应用菜单打开 SFMCL-T，也可在终端输入小写命令 `sfmcl-t`（程序路径为 `/usr/bin/sfmcl-t`）。此命令名用于后续重新打包的 DEB；已有旧包仍使用 `SFMCL-T`。

手动工作流 **Native desktop test packages** 覆盖四种宿主。它先核对程序架构、图标、辅助 JAR 和 UnRAR 许可并归档安装包与校验和，再从安装位置启动应用。Ubuntu 作业安装 deb，在独立的 X11 会话和全新配置中检查首次引导、重启、窗口最大化与还原、设置和原生文件夹选择器。macOS 作业将 DMG 内的应用复制到临时 Applications 目录，卸载镜像后通过 Launch Services 启动两次。设置与选择器的检查需要测试进程已有辅助功能权限。缺少权限时，作业保留窗口和退出记录，并报告该项未通过。测试附件只归档当前系统与架构的安装包及校验文件，桌面记录单独上传。 [工作流](../.github/workflows/native-desktop.yml)

维护者可在 GitHub Actions 手动运行 **macOS signed distribution**，生成 Intel 和 Apple Silicon 的签名候选包。在 `macos-distribution` 环境的 Secrets 中配置 Base64 编码的 Developer ID Application 证书与私钥（PKCS#12，`APPLE_CERTIFICATE`）、导出密码（`APPLE_CERTIFICATE_PASSWORD`），以及 App Store Connect 团队 API 密钥的 ID（`APPLE_API_KEY`）、Issuer ID（`APPLE_API_ISSUER`）和原始 .p8 文本（`APPLE_API_KEY_P8`）。将预期开发者团队 ID 存入仓库变量 `APPLE_TEAM_ID`。每种架构在另一台 Mac 上复验签名、公证票据、Gatekeeper 和 SHA-256。通过后，Actions 产物 `SFMCL-T-macos-<架构>-verified` 包含可供发布的 DMG 与同名校验文件。 [签名与验收工作流](../.github/workflows/macos-distribution.yml)

在本地复查时，先在 `SFMCL-T/` 安装 npm 依赖，再从仓库根目录运行对应命令。X11 检查需要 WebKitWebDriver、xdotool 和 scrot。Wayland 检查需要 WebKitWebDriver、Sway 和 grim，会启动独立的无头 Sway 会话。Ubuntu x64 的测试工作流会运行这两项检查。每次复查使用新的证据目录。

```sh
node SFMCL-T/scripts/check-native-desktop.mjs /usr/bin/sfmcl-t .runtime/evidence/native-desktop/deb-run-1
dbus-run-session -- bash SFMCL-T/scripts/check-native-wayland.sh /usr/bin/sfmcl-t .runtime/evidence/native-desktop/wayland-deb-run-1
xcrun swift SFMCL-T/scripts/check-macos-desktop.swift /Applications/SFMCL-T.app .runtime/evidence/native-desktop/dmg-run-1 --require-accessibility
```

多屏缩放检查需要额外安装 `python3-pyatspi` 和 `at-spi2-core`，使用两个独立的 Sway 虚拟输出，覆盖 100%、150%、200% 缩放、跨屏移动、断开与重新连接输出、原生选择器及重启后配置保留。报告同时记录合成器倍率、GTK 缓冲倍率和可点击控件的边界；GTK3 在 150% 输出上使用整数缓冲倍率，由合成器缩小。Linux 文件选择器在显示前按父窗口当前屏幕限制尺寸，检查包含打开中文路径、选择目录、保存目标和取消。此检查使用软件渲染，物理显示器、硬件 GPU 和托盘恢复需另行验收。Linux 双架构工作流会对安装后的 deb 程序运行此项。

```sh
dbus-run-session -- bash SFMCL-T/scripts/check-native-wayland.sh /usr/bin/sfmcl-t .runtime/evidence/native-desktop/monitors-deb-run-1 monitors
```

开发时可用 `SFMCL_TEST_MONITOR_SCOPE=critical` 只验主屏 100%、副屏 200%、文件操作及单主屏重启；`SFMCL_TEST_DESKTOP_ONCE=1` 可将通用桌面检查限制为一次启动。这些选项用于已有完整平台记录后的定向回归，报告按实际范围统计，发布前工作流保持默认完整检查。

Linux 托盘恢复可复用已安装程序运行以下定向检查。需要 WebKitWebDriver、Xvfb、Openbox、xdotool、xprop（Ubuntu 的 `x11-utils`）、`python3-dbus`、`python3-gi` 和 JDK 17 或更新版本的 `java`、`javac`、`jar`。脚本创建私有 D-Bus 会话与 StatusNotifier 宿主，通过真实 AppIndicator 菜单恢复窗口，并检查 JVM 正常退出和宿主退出后的自动恢复、无宿主时的最小化降级、界面快照和 JVM 连续运行。Java 测试程序只用于启动生命周期；物理托盘面板和真实游戏仍按对应环境验收。`JAVA_HOME` 可指定测试运行时；已有编译产物可通过 `SFMCL_TEST_TRAY_FIXTURE` 指定 `TrayLifecycle.java` 的 JAR，省略现场编译。已有其他恢复记录时，`SFMCL_TEST_TRAY_SCOPE=fallback` 可只补跑无宿主降级；默认检查全部四项。 私有协议宿主还支持 `SFMCL_TEST_TRAY_DELAY_QUERY=1`：在主窗口收起后将一次宿主属性查询延迟 2 秒，确认不会误恢复窗口，再继续常规恢复检查。 配合 `SFMCL_TEST_TRAY_SCOPE=launch` 时，这次延迟发生在游戏启动的宿主探测中，只验收主窗口收起和托盘菜单恢复。

```sh
bash SFMCL-T/scripts/check-native-tray.sh /usr/bin/sfmcl-t .runtime/evidence/native-desktop/tray-deb-run-1
```

Ubuntu 的实际 GNOME 托盘扩展可用下面的入口检查。额外需要 `gnome-shell`、`gnome-shell-extension-appindicator`、`gnome-screenshot`、`python3-pyatspi`、`at-spi2-core`、`dbus-x11` 和 `gjs`。脚本创建独立的无头 GNOME Wayland 会话，通过辅助功能接口定位控件，用 Mutter 虚拟鼠标打开桌面图标菜单，再确认「显示启动器」获得键盘焦点后按回车恢复，随后验证 JVM 退出恢复和停用扩展后的自动恢复。保存面板菜单截图、扩展状态、实际进程的 Wayland 环境和窗口重建记录。依然使用软件渲染与 Java 生命周期测试程序。

```sh
bash SFMCL-T/scripts/check-gnome-tray.sh /usr/bin/sfmcl-t .runtime/evidence/native-desktop/gnome-tray-deb-run-1
```

加上 `minecraft` 可运行真实 Minecraft 1.20.1 与托盘的组合检查（Ubuntu x64 的 QEMU／GNOME 已分别通过面板菜单恢复和正常退出后的自动恢复），额外需要 `xwayland`、`xdotool`、`openbox`、`xauth` 和 Java 17。启动器使用原生 Wayland，游戏使用 GNOME 会话中的独立 XWayland 窗口，由 Openbox 管理游戏窗口。两次启动均在启动器主窗口销毁后实际进入平坦世界并检查 F2 地形截图，分别验证面板菜单恢复和正常关闭游戏后的自动恢复；正常关窗使用经过 JVM 窗口归属校验的 `WM_DELETE_WINDOW`，并检查任务成功和存档日志。`SFMCL_TEST_GAME_CLIENT_COPY` 可指定此前安装的客户端副本，脚本仍核对 Mojang 客户端 SHA-1；省略时通过正式安装流程准备客户端。此模式使用软件渲染、2 区块视距和 10 FPS 上限。本次虚拟机菜单复验在测试 JVM 中关闭了分层编译。慢速模拟机可设 `SFMCL_TEST_RECOVERY_GAME_NICE=19` 降低当前测试 JVM 的线程优先级，或设 `SFMCL_TEST_TRAY_GAME_CPUS=2,3` 限制其 CPU 范围；脚本记录实际设置，常规验收不启用。

```sh
JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64 SFMCL_TEST_REQUIRE_DEFAULT_JVM=1 \
  bash SFMCL-T/scripts/check-gnome-tray.sh /usr/bin/sfmcl-t .runtime/evidence/native-desktop/gnome-tray-minecraft-run-1 minecraft
```

定向补验可将最后一个参数设为 `minecraft-menu` 或 `minecraft-exit`，分别检查面板菜单恢复和游戏正常退出后的自动恢复。每次将报告写入该场景独立的证据目录。

在普通用户的 Linux 图形会话中，还可用以下脚本核验安装包使用的 WebKit 媒体运行库。需要 WebKitWebDriver 和上述 GStreamer 工具及插件。脚本先验证真实启动器与 IPC，再打开仅监听本机的合成媒体页，检查 WebM VP8 视频的解码像素及 WAV 音频的播放时间；全程静音，不代表扬声器、其他编码或产品媒体功能已验收。

```sh
node SFMCL-T/scripts/check-native-media.mjs /usr/bin/sfmcl-t .runtime/evidence/native-desktop/media-deb-1
```

也可用无头 GNOME Shell 验证禁用 XWayland 且无托盘服务时的桌面行为。需要 WebKitWebDriver、`gnome-shell`、`gnome-screenshot` 和 `python3-pyatspi`。脚本在独立的 D-Bus 会话中运行，通过 AT-SPI 识别并取消原生目录选择器，检查窗口最大化和还原。

```sh
bash SFMCL-T/scripts/check-gnome-wayland.sh /usr/bin/sfmcl-t .runtime/evidence/native-desktop/gnome-deb-run-1
```

在已通过 GDM 登录的普通用户 GNOME Wayland 桌面中，可直接检查当前会话。脚本要求活跃且未锁定的 `seat0`，支持密码登录和自动登录，临时调整的空闲与辅助功能设置会在退出时恢复。

```sh
bash SFMCL-T/scripts/check-gnome-login.sh /usr/bin/sfmcl-t .runtime/evidence/native-desktop/gnome-login-deb-1
```

维护者还可在临时桌面用户中验证 PAM 登录密钥环的跨注销保留。安装 `libpam-gnome-keyring`、`libsecret-tools`、WebKitWebDriver 和 `python3-pyatspi`，通过 GDM 密码框登录并启用 GTK 辅助功能接口。使用同一工作目录和证据目录运行两阶段检查；`seed` 后正常注销，等旧用户总线退出，再输入密码登录并运行 `resume`。脚本使用本地合成账号服务，验证账号密文、渠道值和刷新令牌，成功结束后删除本轮测试凭据及工作目录。

```sh
gsettings set org.gnome.desktop.interface toolkit-accessibility true
GDK_BACKEND=wayland node SFMCL-T/scripts/check-login-keyring.mjs /usr/bin/sfmcl-t /tmp/sfmcl-login-check .runtime/evidence/native-desktop/login-keyring seed
# 正常注销并通过 GDM 密码框重新登录后，在相同仓库目录运行：
GDK_BACKEND=wayland node SFMCL-T/scripts/check-login-keyring.mjs /usr/bin/sfmcl-t /tmp/sfmcl-login-check .runtime/evidence/native-desktop/login-keyring resume
```

要复查 GNOME 中的 Minecraft，将 `JAVA_HOME` 指向同架构的 JDK 17，并安装 XWayland 和 xdotool。第三个参数选 `vanilla` 或 `fabric`。启动器通过原生 Wayland 打开，游戏使用 Mutter 管理的 XWayland。若无头 Mutter 的 X11 显示无法响应，可安装 Openbox、xauth 和提供 `mcookie` 的 util-linux，在第二种模式下复测。此时游戏运行在单独的 XWayland 窗口内。

```sh
bash SFMCL-T/scripts/check-gnome-wayland.sh /usr/bin/sfmcl-t .runtime/evidence/native-desktop/gnome-world-1 vanilla
SFMCL_TEST_GNOME_ROOTFUL=1 bash SFMCL-T/scripts/check-gnome-wayland.sh /usr/bin/sfmcl-t .runtime/evidence/native-desktop/gnome-rootful-world-1 vanilla
```

在尚未安装 SFMCL-T 的临时 Ubuntu 虚拟机中，可用同架构的两个 deb 验证覆盖升级、回退、彻底卸载和重新安装。使用普通用户的 X11 会话，准备 WebKitWebDriver、xdotool 和可执行软件包操作的 `sudo`。脚本会核对桌面入口、依赖以及角色、实例设置和存档，结束时卸载测试包。

```sh
dbus-run-session -- node SFMCL-T/scripts/check-debian-upgrade.mjs /path/to/previous.deb /path/to/candidate.deb .runtime/evidence/native-desktop/debian-upgrade --application-upgrade
```

`--application-upgrade` 要求运行中的应用版本与包版本一致，且升级时应用版本和主程序哈希均发生变化。仅验证 Debian 修订版生命周期时可省略。报告只有在完整验收和临时资料清理成功后才记录 `passed: true`。

历史 AppImage 的升级验收脚本继续保留，供已有归档包复查；后续打包入口不再生成 AppImage。在同一类 X11 会话中，可用两份历史 AppImage 验证跨版本打开和回退。测试沿用同一份用户资料，检查离线角色、游戏目录、实例设置和存档，并确认每次退出后 FUSE 挂载均已释放。

```sh
dbus-run-session -- node SFMCL-T/scripts/check-appimage-upgrade.mjs /path/to/SFMCL-T_v1.1.0_linux_x64.AppImage /path/to/SFMCL-T_v1.1.1-rc.1_linux_x64.AppImage .runtime/evidence/native-desktop/appimage-upgrade
```

在 Ubuntu x64 或 ARM64 的 X11 会话中，将 `JAVA_HOME` 指向同架构的 JDK 17。以下命令分别安装 Minecraft 1.20.1 的原版、Fabric、Quilt、Forge 或 NeoForge，用离线角色进入世界、保存游戏内截图，再重启启动器接管并结束同一游戏进程。Quilt 固定为 0.30.2，另核对加载器 JAR 的 SHA-256、入口类和实际启动日志。首次安装需要访问 Minecraft 和对应加载器的下载服务。

```sh
node SFMCL-T/scripts/check-game-world.mjs /usr/bin/sfmcl-t .runtime/evidence/native-desktop/vanilla-run-1 vanilla
node SFMCL-T/scripts/check-game-world.mjs /usr/bin/sfmcl-t .runtime/evidence/native-desktop/fabric-run-1 fabric
node SFMCL-T/scripts/check-game-world.mjs /usr/bin/sfmcl-t .runtime/evidence/native-desktop/quilt-run-1 quilt
node SFMCL-T/scripts/check-game-world.mjs /usr/bin/sfmcl-t .runtime/evidence/native-desktop/forge-run-1 forge
node SFMCL-T/scripts/check-game-world.mjs /usr/bin/sfmcl-t .runtime/evidence/native-desktop/neoforge-run-1 neoforge
```

将 `JAVA_HOME` 改为同架构的 JDK 21 后，可用 `java21` 检查 Minecraft 1.21.1 的安装、入世和重启接管。Linux ARM64 会补齐清单遗漏的 LWJGL 3.3.3 原生库；仅使用已固定上游哈希的构件，包含 FreeType。

```sh
node SFMCL-T/scripts/check-game-world.mjs /usr/bin/sfmcl-t .runtime/evidence/native-desktop/java21-run-1 java21
```

验证默认 JVM 配置时设置 `SFMCL_TEST_REQUIRE_DEFAULT_JVM=1`，并清空 `JAVA_TOOL_OPTIONS`、`JDK_JAVA_OPTIONS`、`_JAVA_OPTIONS`。脚本会拒绝环境变量注入和额外 JVM 设置；Linux 报告还记录实际 Java 程序的 SHA-256 与 JIT 覆盖参数。原生工作流的 Java 21 游戏检查已启用此要求。

慢速 Linux 模拟环境可设置 `SFMCL_TEST_RECOVERY_GAME_NICE=19`：确认地形后，降低本轮测试 JVM 线程的调度优先级，为第二次启动器启动留出 CPU 时间。该选项只影响测试进程，报告会记录，JVM 参数保持不变；常规 CI 不启用。

单独复测启动和接管时，可将 `SFMCL_TEST_GAME_CLIENT_COPY` 指向同架构、同加载器的已安装测试游戏根目录。脚本将实例复制到临时目录，重新核对客户端 SHA-1，并在报告里记录使用了副本。安装处理器的执行结果见首次安装报告。可设置 `SFMCL_TEST_LAUNCHER_VERSION` 强制核对运行中的启动器版本；报告同时保存启动器文件的 SHA-256、两次启动是否重试，以及临时资料清理结果。在 QEMU 软件仿真中，可设置 `SFMCL_TEST_TIMEOUT_SCALE=6`，延长验收脚本等待任务和 WebDriver 响应的时间。

也可在安装 Sway、XWayland 和 xdotool 后通过独立的 Wayland 会话复查。第三个参数选 `vanilla` 或 `fabric`。脚本核对启动器的原生 Wayland 窗口和 Minecraft 1.20.1 的 XWayland 窗口。复测可将 `SFMCL_TEST_GAME_SHARED_FILES` 指向已有的同架构 Minecraft 目录，复用 `assets` 和 `libraries`，游戏实例仍由启动器重新安装。

```sh
dbus-run-session -- bash SFMCL-T/scripts/check-native-wayland.sh /usr/bin/sfmcl-t .runtime/evidence/native-desktop/wayland-world-1 vanilla
```

## 验证

以下命令在 `SFMCL-T/` 内执行：

```powershell
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
npm test
npm run build
```

前端单元测试通过 `npm test` 运行；像素几何检查包含在 `npm run build` 中，也可单独运行 `npm run check:corners`。

x86 工作区测试可运行 `cargo test --workspace --target i686-pc-windows-msvc --locked`。构建安装包后，`npm run test:packaging` 验证两个架构的环境检测及注册表视图，也可加 `-- -Architecture x86` 或 `-- -Architecture x64` 选择架构。

界面验证脚本通常使用 `http://127.0.0.1:4180` 的生产预览，可通过 `SFMCL_T_UI_URL` 修改地址。先在一个终端启动预览，再在另一个终端执行检查：

```powershell
# 终端一：已执行 npm run build
npm run preview -- --port 4180

# 终端二
npm run test:notices
npm run test:versions
npm run test:resources
npm run test:modpacks
npm run test:modpack-export
```

桌面验证脚本通过 CDP 连接测试实例，会创建测试角色、下载游戏或测试文件，请使用独立数据目录。验证产物统一写入根目录的 `.runtime/`。`npm run test:packaging` 需先构建安装包。

Microsoft 真人授权、令牌刷新与正版启动仍待完整实测；已验证的游戏与加载器样本也不代表所有历史组合均已覆盖。
