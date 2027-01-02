<div align="center">

<img src="docs/assets/sfmcl-t.png" alt="SFMCL-T" width="96" height="96" />

# SFMCL-T

**用像素风界面管理 Minecraft，准备好下一次冒险。**

StarFall Minecraft Launcher-Transformed · 基于 Rust、Tauri 2 和 React 的 Minecraft Java 版启动器

<p>
  <img src="https://img.shields.io/badge/%E8%B7%A8%E5%B9%B3%E5%8F%B0-Windows%20%7C%20Linux%20%7C%20macOS-0078D4?style=flat-square" alt="跨平台 Windows | Linux | macOS" />
  <img src="https://img.shields.io/badge/版本-1.1.4-4C8BF5?style=flat-square" alt="版本 1.1.4" />
  <img src="https://img.shields.io/badge/核心-Rust-DEA584?style=flat-square" alt="Rust 核心" />
  <img src="https://img.shields.io/badge/界面-Tauri%202%20%2B%20React-24C8D8?style=flat-square" alt="Tauri 2 + React" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/许可-MIT-2EA043?style=flat-square" alt="MIT License" /></a>
</p>

[快速上手](#快速上手) · [从源码运行](docs/development.md#从源码运行) · [构建发布包](docs/development.md#构建发布包) · [问题反馈](https://github.com/Turing158/SFMCL-Transformed/issues)

</div>

---

## 这是什么？

SFMCL-T 是 [StarFall Minecraft Launcher](https://github.com/Turing158/StarFall-Minecraft-Launcher) 的 Rust / Tauri 重写版本。它将原项目的角色、版本、资源和下载工作流程等大部分原代码逻辑保留，添加和重写了原本启动器的样式和功能，将启动器的功能和样式更实用和方便。

界面采用 Minecraft 像素风控件，支持浅色、深色和跟随系统主题，以及森林绿、Puce、Ebony 三种配色。游戏文件保存在你选择的本地目录中，启动器配置与账号凭据单独保存。

## 它能帮你做什么

| | 能力 | 说明 |
| :---: | --- | --- |
| 👤 | **管理角色** | 支持离线角色、Microsoft 设备授权和第三方 Yggdrasil 登录；支持角色切换与皮肤预览，微软账号可上传/重置皮肤、切换官方披风和修改游戏名。 |
| 🎮 | **安装与启动游戏** | 管理多个游戏目录，搜索、选择和收藏版本，从首页底部启动区启动或结束游戏。 |
| 🧩 | **安装加载器** | 支持 Forge、NeoForge、Fabric、Quilt、OptiFine 和 LiteLoader；可选择兼容的 Forge + OptiFine 组合，或为 Fabric 附带 Fabric API。 |
| 📦 | **导入整合包** | 从 Modrinth / CurseForge 安装整合包，或导入本地压缩包与完整客户端目录；支持拖入窗口安装。 |
| ↻ | **更新整合包** | 版本右键菜单或管理弹窗的「更新」操作可自动查找 Modrinth / CurseForge 在线版本，匹配后直接检查变化；未匹配时进入三步本地更新。保留个人内容、处理文件冲突并备份恢复，旧实例在线匹配后自动恢复清单。 |
| 🔎 | **查找社区资源** | 搜索、筛选和下载模组、材质包、光影与数据包，查看项目详情、文件版本和前置依赖。 |
| 🗂️ | **管理本地资源** | 启用或禁用模组，查看材质包与存档信息，包括种子、游戏规则、游戏模式和天气。 |
| ⬇️ | **管理下载** | 查看下载进度与日志，暂停、继续或重试文件下载；按来源提供的大小与哈希校验文件。 |
| ☕ | **配置游戏环境** | 扫描或手动添加 Java，设置内存、游戏目录隔离、窗口与启动参数，按版本覆盖全局设置。 |
| 🎨 | **调整界面** | 切换主题与背景，配置 Markdown 公告；切换主页面时保留搜索、草稿和滚动位置。 |

## 快速上手

**1. 启动应用**

使用已构建的 Windows x64 / x86 程序。x64 版适用于 Windows 10 / 11 64 位系统；x86 版适用于 Windows 10 32 位系统，也可在 64 位 Windows 上运行：

| 形式 | 启动方式 | WebView2 环境 |
| --- | --- | --- |
| 安装版 | 运行安装程序，再打开 SFMCL-T。 | 缺少环境时，安装器可联网下载并安装。 |
| 单文件版 | 直接运行 `SFMCL-T_v<版本>_<架构>.exe`。 | 需要系统已安装 WebView2 Runtime。 |

从源码启动或生成这些文件，见下文的[开发](#给开发者)与[打包](docs/development.md#构建发布包)说明。Minecraft 需要的 Java 要自行准备。

**2. 添加角色与游戏版本**

在「角色管理」点击「登录」，从展开的列表中选择离线登录、Microsoft 登录、LittleSkin登录或第三方登录。进入登录页面后，可通过顶部返回按钮回到角色管理。随后在「版本管理」添加游戏所在的外层文件夹，安装 Minecraft 与需要的加载器。

第三方账号可在「角色管理 → 登录 → 第三方登录」填写验证服务器地址、站点账号和密码，例如 `https://littleskin.cn/api/yggdrasil`。支持兼容 authlib-injector 的 Yggdrasil API，以及通过 `X-Authlib-Injector-API-Location` 自动发现 API 的站点网址；Blessing Skin 站点须安装相应 Yggdrasil 插件。远程服务使用 HTTPS，本机测试服务可使用 HTTP。

进入「角色管理 → 登录 → LittleSkin登录」后，启动器通过 OAuth 设备代码流获取授权码并打开浏览器。授权后自动读取角色列表，单角色自动添加，多角色由用户选择。支持取消、拒绝、过期重试和轮询降速。切换登录方式或离开页面会取消未完成的授权。Rust 后端通过系统凭据库加密保存 OAuth 访问令牌、刷新令牌与 Minecraft 令牌，前端不接收这些凭据。刷新角色或启动游戏时会续期授权并获取 Minecraft 令牌。

如果旧版本提示尚未配置 LittleSkin 浏览器登录，请更新到已配置的发行版。也可进入「第三方登录」，在「验证服务器地址」下拉列表中选择 LittleSkin，使用站点账号和密码登录。

单角色账号自动添加，多角色账号需选择一个角色；密码不会保存，令牌由当前系统用户的凭据库保护。不同验证站点的角色独立保存。第三方角色启动前会刷新登录，并自动下载、校验和缓存 authlib-injector 1.2.8；首次启动需要联网下载组件。皮肤、披风和名称请通过「打开验证站点」修改，再点击角色旁的刷新登录按钮同步。此类账号适用于单人游戏及采用对应验证服务的服务器，不能代替 Microsoft 正版认证。

*选中正版角色后，可在启动器内上传 PNG 皮肤并选择经典或纤细模型、恢复默认皮肤、切换账号已有的官方披风，或修改 Java 版游戏名。改名前会检查资格和名称是否可用；通常每 30 天可修改一次，正版 UUID 保持不变。操作成功后会同步角色资料和预览，登录凭据过期时会自动尝试刷新。*


**3. 配置 Java，开始游戏**

在「设置 → 全局设置」扫描 Java，或从已安装 JDK 的 `bin` 文件夹手动选择可执行文件。Windows 使用 `java.exe` 或 `javaw.exe`，Linux 和 macOS 使用 `java`。列表会显示探测到的版本、架构和路径。在「角色管理」选好角色并调整游戏设置后，回到首页，在底部选择版本，点击「开始游戏」。启动器设置、全局设置和版本独立设置的修改都会自动保存。

| 游戏示例 | 常用 Java 版本 |
| --- | --- |
| Minecraft 1.12.2 / LiteLoader | Java 8 |
| Minecraft 1.20.1 | Java 17 |
| 较新的 Minecraft 版本 | 根据游戏版本元数据选择，通常需要 Java 21 等环境。 |

启动器会自动识别 Java 的实际版本和架构，按游戏版本要求选择 Java，并为选中的 JVM 加载对应架构的 LWJGL 原生库。若旧版游戏只提供 x64 库，ARM64 Java 启动前会显示缺少的库。此时可选择支持 ARM64 的游戏版本，或在系统能运行 x64 程序时，为该实例选择 x64 Java。

Linux 和 macOS 的开发版本也已接入后台宿主。同一配置档重新打开启动器后，可以继续查看运行实例的任务日志，或单独结束所选游戏及其同组子进程。启动前和退出后命令默认使用 `sh`，安装可执行的 `pwsh` 后可选 PowerShell。从 Windows 导入的 CMD 脚本会保留原文，并提示更换脚本语法。

## 版本与游戏设置

版本管理支持卡片和列表两种布局，可搜索版本、切换游戏目录、收藏常用版本，并进入本地资源或游戏设置。更多操作中可重命名版本、打开版本或 native 目录、更换图标、补全资源和删除版本。

在「版本管理 → 游戏设置」中，以下四组配置可以分别选择「全局」或「独立」：

- Java；
- 内存与游戏目录；
- 游戏窗口；
- 高级启动参数。

切到「独立」后，该组使用当前版本自己的配置；切回「全局」后会跟随全局设置，原独立值仍保留，再次开启即可恢复。版本设置保存在对应目录的 `.tmcl/settings.json`，不同游戏目录下的同名版本互不影响。

Java 扫描会检查 `JAVA_HOME`、`PATH` 和已配置的路径。Windows 还检查注册表和厂商安装目录。Linux 会检查 `/usr/lib/jvm`、`/usr/local/lib/jvm` 和 `/usr/java`，并解析 alternatives 链接。macOS 会查询 `/usr/libexec/java_home`，同时查找用户和系统的 `Library/Java/JavaVirtualMachines`。扫描与手动添加后的列表立即保存，删除已选项会恢复自动选择。

「设置 → 启动器设置 → 下载 → 下载源策略」可选择「速度优先（推荐）」「官网优先」或「镜像优先」，修改后自动保存。速度优先会自动测速，在官网和镜像中选择当前较快的可用源；官网优先会先尝试官方源。Minecraft 本体、加载器和社区资源均使用所选策略，失败或校验不通过时切换备用源。已加入 BMCLAPI、Forge 官方仓库、NeoForge 官方仓库与 CDN、Fabric 镜像、MC Mirror、MCIM 和腾讯 Maven 镜像；文件哈希校验保持不变，详见 [下载源说明](docs/download-sources.md)。

启动器更新包、联机组件和整合包中的 GitHub 公开文件统一优先尝试五个 GitHub 加速源。启动器按测速结果换源，全部加速源下载失败或校验未通过后才请求官方地址。

## 整合包与社区资源

### 安装整合包

在「资源中心 → 整合包」搜索 Modrinth 或 CurseForge 项目，选择文件后可「安装整合包」或「下载到文件夹」。

本地整合包可通过版本管理中的「导入整合包」选择，也可将单个压缩包或客户端目录拖入桌面窗口。识别成功后会打开已填好包信息的安装设置。

| 项目 | 支持范围 |
| --- | --- |
| 压缩格式 | MRPACK、ZIP、7Z、RAR、TAR、TAR.GZ |
| 整合包格式 | Modrinth、CurseForge、MCBBS、MultiMC / Prism，以及完整客户端目录 |
| 安装流程 | 识别清单、安装 Minecraft 与加载器、校验下载文件、合并覆盖文件 |
| 游戏目录 | 整合包默认使用独立游戏目录。 |
| 可选文件 | 默认跳过，可在安装设置中选择。 |

整合包安装失败或取消后会清理临时实例。安装过程中的文件下载可暂停、继续或重试；退出启动器后，需要重新发起整合包安装。

### 制作与导出整合包

在版本管理中打开版本的「更多操作」，或右键版本，选择「制作整合包」。填写名称、版本、作者和简介，选择文件并检查资源来源后，可导出 Modrinth `.mrpack` 或 CurseForge `.zip`。制作配置可保存，供下次继续使用。

默认选择已启用模组、配置和脚本；材质包、光影、存档、截图及个人游戏设置按需勾选。扫描使用版本实际生效的游戏目录，共享目录会显示提示。游戏运行依赖、账号配置、凭据、日志和临时文件会被排除。

导出前后会校验源文件、清单及覆盖文件，源内容变化时要求重新检查。导出在后台运行，可在制作页面或下载中心取消；完成后可打开所在文件夹。失败或取消会清理临时归档，保留已有目标文件。请将整合包保存到游戏目录以外。

### 下载与管理资源

资源中心提供模组、材质包、光影和数据包的搜索、分类、版本筛选、详情与下载。安装资源时，请根据详情中的前置依赖提示准备所需组件。

## 下载、外观与公告

下载中心可查看任务、文件进度和日志。侧栏任务摘要默认始终显示，可在「设置 → 启动器设置 → 下载 → 侧栏下载任务」选择「下载时」「始终」或「关闭」；点击摘要可进入下载中心。关闭应用时会先暂停并保存下载任务。

设置中还可调整下载并发数与缓存文件夹。缓存路径修改后会自动保存并用于新任务，已有任务继续使用原目录；文件下载完成后自动清理对应缓存。

外观设置支持主题、配色、纯色背景、本地图片和网络图片。默认背景模式读取配置目录中的 `bg.png` / `bg.jpg`，也支持 `bg.jpeg`。

「设置 → 启动器设置 → 背景」提供独立背景卡片，可调整遮罩透明度（0–100%）与背景虚化程度（0–30 px）。调整自动保存，只影响内容区域的背景，文字和卡片保持清晰；默认透明度为 35%，虚化为 0 px。

「角色管理」左侧预览皮肤，右侧可切换「卡片」和「列表」来选择角色。进入登录页后，右栏空间足够时，登录表单水平和垂直居中。

「设置 → 启动器设置 → 角色管理 · 皮肤预览」可选择默认预览方式（正面、背面或 3D）、3D 预览帧数（1–144，默认 30）、3D 预览背景（当前场景、纯色、本地图片或网络图片）和 3D 默认动作。背景图加载失败时回退到当前场景。纯色与自定义背景只影响 3D 预览，2D 画面继续使用当前视图的默认场景。

在「编辑布局 → 添加组件 → 折叠公告」中可填写标题和 Markdown 正文。也可在配置目录中手动创建 `Notices.json` 来定义本地公告。

```json
[
  {
    "title": "欢迎回来",
    "content": "**准备好下一次冒险。**"
  },
  {
    "title": "整合包说明",
    "source": "modpack-notes.md"
  }
]
```

公告支持 Markdown、图片与链接；`source` 可引用 Markdown 文件。修改后可在首页的布局编辑模式中刷新公告。

## 数据存储

在「设置 → 启动器设置 → 本地数据」点击路径旁的文件夹图标，即可打开当前应用数据目录。Windows 新安装的默认目录如下。Linux 测试版使用 `$XDG_DATA_HOME/com.sfmcl-t.minecraft-launcher`（默认位于 `~/.local/share`）。macOS 测试版使用 `~/Library/Application Support/com.sfmcl-t.minecraft-launcher`。

```text
%AppData%/com.sfmcl-t.minecraft-launcher/
├── settings.json      # 全局设置与当前角色、版本选择
├── players.json       # 角色列表
├── credentials.dat    # 当前系统用户保护的账号凭据
├── skins/             # 本地角色皮肤
├── downloads/         # 下载任务记录
│   └── cache/         # 默认下载缓存
├── webview/           # WebView 用户数据
├── Notices.json       # 可自行创建的公告配置
├── HiddenNotices.json # 首页逐条公告的隐藏状态
└── bg.png / bg.jpg    # 可自行放入的默认背景
```

游戏文件保存在所选游戏文件夹中：

首次使用时，单文件版的默认游戏文件夹为当前 EXE 所在文件夹，游戏数据写入其 `.minecraft/`；安装版仍默认使用系统应用数据目录。已保存的游戏目录配置继续沿用。

```text
<所选游戏文件夹>/
└── .minecraft/
    ├── assets/
    ├── libraries/
    └── versions/
        └── <版本名>/
            ├── <版本名>.json
            ├── <版本名>.jar
            └── .tmcl/settings.json
```

开启游戏目录隔离后，模组、存档等使用对应的 `versions/<版本名>/` 目录。备份时应一并保留应用配置与游戏目录；应用数据备份只收录配置目录内的文件，外部游戏和存档需要单独备份。

本地数据设置支持以下操作：

- **更改路径**：选择空文件夹后，启动器关闭并迁移全部本地数据。文件校验通过后启用新路径、调整数据中的内部文件路径并清理旧目录；新路径会被记住，重新启动后继续使用。
- **备份数据**：保存带文件清单及 SHA-256 校验的 ZIP 备份，包括设置、角色、皮肤、凭据、下载数据和 WebView 数据。为确保文件完整，备份期间会自动关闭启动器，完成后重新打开。
- **还原数据**：选择本启动器生成的 ZIP 备份，校验后还原到当前本地数据目录。替换前会保留当前数据副本，完成后可在设置中打开该副本；还原中断时会在下次启动恢复原数据。

游戏、下载、安装或登录任务仍在运行时，需要先结束任务再迁移、备份或还原。Windows 沿用当前用户的 DPAPI。Linux 测试版使用桌面 Secret Service，macOS 测试版使用用户钥匙串。每个新 Unix 配置档首次保存在线账号时会创建独立的 AES-256-GCM 密钥，密钥保存在系统凭据库，配置目录和备份 ZIP 只携带加密的令牌文件。密钥环锁定时仍可使用离线角色，解锁后可以重试在线操作。

还原预览会检查备份中的账号凭据。同一用户持有原密钥时可以恢复登录。无法解密时可取消并解锁重试，也可确认跳过凭据，保留角色资料后重新登录。跨系统还原会重建内置浏览器会话、重映射备份内路径，将指向外部位置的下载记录单独保存在 `downloads/foreign-records-*`。原 ZIP 与还原前的配置副本均会保留。 旧版 ZIP 缺少来源系统标记时按路径格式识别。Linux 与 macOS 间还原这种旧包时，请手动核对外部目录。

Linux 和 macOS 的全新默认配置将下载缓存放在系统缓存目录的 `com.sfmcl-t.minecraft-launcher/downloads` 下（Linux 默认为 `~/.cache`，macOS 为 `~/Library/Caches`）。已有的配置内缓存、独立配置目录和手选缓存继续使用原位置。

可通过 `SFMCL_T_DATA_DIR` 指定独立配置目录；在设置中迁移后，会优先使用该实例记住的新路径。若新配置目录尚不存在、旧版 `com.tmcl.minecraft-launcher` 目录已经存在，启动器会沿用旧目录。原有 `.tmcl/`、`tmcl-downloads/` 和下载断点格式继续兼容。

## 给开发者

当前源码位于 `SFMCL-T/`，桌面开发与打包入口位于仓库根目录。下文的 `npm`、`cargo` 命令在 `SFMCL-T/` 内执行，`dev.ps1` 与 `build.ps1` 在根目录执行：

```text
SFMCL-Transformed/
├── README.md
├── dev.ps1                    # 开发入口
├── build.mjs                  # 根据宿主系统打包
├── build.ps1                  # Windows 打包及 PowerShell 入口
├── SFMCL-T/
│   ├── src/                  # React / TypeScript 界面
│   ├── public/               # 静态资源
│   ├── crates/launcher-core/  # Rust 核心：账号、安装、启动、资源与下载
│   ├── src-tauri/            # Tauri 桌面应用与 IPC 接口
│   ├── scripts/              # 构建辅助与验证脚本
│   └── tests/fixtures/        # 测试数据
├── .runtime/                 # 本地开发数据、工具缓存与验证产物
└── release/                  # 本机打包输出
```

### 开发环境

- Windows 10 / 11 x64；
- [Node.js](https://nodejs.org/) 20.19+ 或 22.12+；
- [Rust](https://rustup.rs/) 1.90+ MSVC 工具链（当前锁定的依赖要求），x64 打包需要 `x86_64-pc-windows-msvc` 目标，x86 打包需要 `i686-pc-windows-msvc` 目标；
- Windows PowerShell 5.1 或更高版本；
- [Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) 的「使用 C++ 的桌面开发」工作负载及 Windows 10 / 11 SDK；
- [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)：桌面开发时需要，构建发布包时无需预先安装系统环境。

完整的源码运行、渠道配置、打包和跨平台验证说明见[开发文档](docs/development.md)。

### 打包服务配置

Windows 的单文件版和安装版优先使用下表中的构建变量。变量为空时，`build.ps1` 从当前用户已导入的三个服务渠道读取配置，CurseForge 也兼容旧版 TMCL 的渠道文件。Linux 和 macOS 在构建前设置对应变量。运行 `node build.mjs --check` 可查看各项是否就绪，缺少的渠道会给出提示。

| 服务 | 构建变量 | 值 | GitHub Actions |
| --- | --- | --- | --- |
| LittleSkin | `SFMCL_T_LITTLESKIN_CLIENT_ID` | 已获准向普通用户开放[设备代码流](https://manual.littlesk.in/advanced/oauth2/device-authorization-grant)的公开数字 Client ID | 同名仓库变量 |
| SFMCL 联机 | `SFMCL_T_PLAYTOGETHER_CONFIG` | 与 `--import-channel playtogether` 相同的 JSON，包含 HTTPS 根地址 `api_url`，可选 `fallback_api_urls` 和 `shared_node_urls` 数组 | 同名 Secret |
| CurseForge | `SFMCL_T_BUNDLED_CURSEFORGE_API_KEY` | 用于发行的单行 API Key | 同名 Secret |

启动器优先使用本机配置，缺失时使用包内默认值。`SFMCL_T_CURSEFORGE_API_KEY` 和 `TMCL_CURSEFORGE_API_KEY` 仅用于运行时覆盖。打包范围限于表中的三个渠道，用户账号和登录令牌留在本机。发行程序和本地编译缓存中的配置可以被读取，请仅使用允许分发的服务值，密钥保存在渠道存储或构建环境中。

## 许可与致谢

- 项目采用 [MIT License](LICENSE)。RAR 解压使用 UnRAR，其使用与分发条款见 [UNRAR-LICENSE.txt](UNRAR-LICENSE.txt)；随附 Pixelify Sans 字体的许可见 [OFL 声明](SFMCL-T/public/assets/players/PixelifySans-OFL.txt)。
- 模组与整合包中文名称数据使用 [HMCL](https://github.com/HMCL-dev/HMCL) 的 `mod.csv` 和 `modpack.csv`，原始数据来自 [MC 百科](https://www.mcmod.cn/)。感谢 HMCL 维护者及 MC 百科贡献者，保留文件原有版权声明并记录引用版本。
- 感谢 [StarFall Minecraft Launcher](https://github.com/Turing158/StarFall-Minecraft-Launcher) 提供原有实现与资源参考，以及 [Modrinth](https://modrinth.com/) 和 [CurseForge](https://www.curseforge.com/minecraft) 提供社区资源服务。
- 感谢 [LINUX DO](https://linux.do/) 社区提供的技术交流环境。

---

<div align="center">

**选好角色与版本，开始你的下一次冒险。**

</div>
