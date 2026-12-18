# 游戏内离线皮肤

完成日期：2026-12-18。实现已完成，Windows x64 组件与界面验证通过；实际客户端入世截图及 Linux／macOS 原生运行待验。

在「角色管理」选择离线角色，点击「更换皮肤」，选择 64×64 或 64×32 PNG，预览并选择经典／纤细模型，点击「保存皮肤」。下次启动游戏生效。重置后恢复游戏默认皮肤；无自定义皮肤时不加载皮肤组件。皮肤只在本机客户端显示，不会向其他联机玩家分发，也不提供正版服务器认证。

离线角色的启动身份包含已保存皮肤路径和模型。启动时再次校验图片，将图片按 SHA-256 保存到游戏根目录 `.tmcl/offline-skin/skins`，并提取内置 Java agent 和固定版本 authlib-injector。组件和纹理都是可复用的运行资源，不属于一次性测试产物。两个游戏可以并行启动，更换、重置或改名不会覆盖已启动游戏使用的纹理快照。损坏的组件缓存会从内置资源恢复，首次使用无需联网下载。

Java agent 在游戏 JVM 内启动仅监听 `127.0.0.1` 的独立 HTTP 服务，使用系统分配端口和每次启动独立的路径，提供当前角色的 profile、名称查询及 PNG。每个 JVM 生成 RSA 密钥，对 texture 属性签名，将公钥和本地纹理白名单交给未经修改的 authlib-injector 1.2.8，由它处理游戏认证库的兼容与 URL 重定向。服务只返回当前角色，认证 join 请求返回 403。微软与第三方账号保持原有启动流程。

HTTP 服务及请求线程均为 daemon，退出钩子关闭服务；游戏自然结束时无需额外退出命令。服务位于游戏进程中，启动器退出不会停止皮肤加载。发行包内嵌两个 JAR，随平台桌面程序一起发布，运行目录同时保留 authlib-injector 的原始许可和来源说明。

验证记录：

- Rust 离线相关测试 11 项通过（另 1 项原有联网测试忽略）：角色配置重载、原始文件删除、改名、重置、模型、内容快照、损坏缓存恢复、无皮肤和在线账号不注入、JAR 校验及 Java 8 字节码。
- 游戏启动与第三方 authlib-injector 定向回归通过，桌面 `cargo check -p sfmcl-t` 通过。
- Java agent 重新构建得到相同 SHA-256。使用 Mojang 发布的 Minecraft 1.12.2／authlib 1.5.25／Java 8 和 Minecraft 1.21.1／authlib 6.0.54／Java 21 进行真实认证库测试。覆盖经典、纤细 64×64 和经典 64×32，检查签名、模型及 PNG 字节，陌生 UUID 不返回当前皮肤，认证请求被拒绝，进程自然退出。测试 JVM 配置不可用的外部代理，本地皮肤加载不依赖公网；仅测试依赖获取需要网络。
- 角色管理回归覆盖离线皮肤预览、模型、保存、取消文件选择和重置；正版皮肤、披风和改名回归通过。前端生产构建通过。
- 本轮 Rust 临时目录为 `SFMCL-T/target/tmp/offline-skin-rust-20261218`，Java 一次性构建和测试目录为 `.runtime/offline-skin-agent/build-*`、`test-*`，结束后清理；可复用测试依赖与验证汇总保留在 `.runtime/offline-skin-agent`。

重建 Java agent 使用 `npm run build:offline-skin-agent`，设置 `SFMCL_T_AGENT_JDK` 为 JDK 17+。认证库验证使用 `npm run test:offline-skin-agent`，另外设置 `SFMCL_T_SKIN_JAVA8` 和 `SFMCL_T_SKIN_JAVA21` 为相应 Java 运行环境目录。普通 Cargo 构建直接使用已提交的内置 JAR，无需安装 JDK。
