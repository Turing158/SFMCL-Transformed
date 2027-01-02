// Deterministic in-memory Tauri bridge for browser UI checks.
export function pixelAppFixture({
  components = false,
  persistJavaLists = false,
  javaPlatform,
  powershellAvailable,
} = {}) {
  const windowsJava = !javaPlatform || javaPlatform === "windows";
  const macJava = javaPlatform === "macos";
  const unixJdk = (major) =>
    macJava
      ? `/Library/Java/JavaVirtualMachines/测试 JDK ${major}.jdk/Contents/Home/bin/java`
      : `/usr/lib/jvm/测试 JDK ${major}/bin/java`;
  const settings = {
    schemaVersion: 1,
    gameDirs: [{ name: "像素工坊", path: "C:/Pixel-Test/Minecraft" }],
    activeDir: "C:/Pixel-Test/Minecraft",
    activeVersion: "1.21.4",
    activePlayer: "pixel-player",
    javaPath: "",
    javaPaths: windowsJava
      ? [
          "C:/Java/jdk-21/bin/javaw.exe",
          "C:/Very Long Java Installation Directory/Custom Minecraft Runtime/jdk-17/bin/javaw.exe",
        ]
      : [unixJdk(21), unixJdk(17)],
    autoMemory: true,
    memoryMb: 4096,
    isolation: true,
    fullscreen: false,
    width: 1280,
    height: 720,
    windowTitle: "",
    customInfo: "SFMCL-T",
    windowMode: "default",
    windowMonitor: "",
    windowX: 0,
    windowY: 0,
    launcherAction: "keep",
    restoreLauncher: true,
    preLaunchCommand: {
      enabled: false,
      shell: windowsJava ? "cmd" : "sh",
      command: "",
      workingDirectory: "",
      timeoutSeconds: 60,
      continueOnFailure: false,
    },
    postExitCommand: {
      enabled: false,
      shell: windowsJava ? "cmd" : "sh",
      command: "",
      workingDirectory: "",
      timeoutSeconds: 300,
      continueOnFailure: false,
    },
    serverEnabled: false,
    serverHost: "",
    serverPort: 25565,
    quickPlayEnabled: false,
    quickPlayWorld: "",
    processPriority: "normal",
    jvmArgsEnabled: false,
    jvmArgs: "",
    gameArgs: "",
    offlineLan: false,
    theme: "light",
    accent: "forest",
    customPalette: null,
    backgroundType: "none",
    background: "",
    hardwareAcceleration: true,
    homeCleanMode: true,
    homeNoticeLayout: "single",
    downloadTaskDisplay: components ? "always" : "off",
    minecraftDownloadSource: "auto",
    autoDownloadJava: true,
    downloadConcurrency: 8,
    downloadConnectionLimit: 16,
    downloadCacheDir: "",
    networkProxy: {
      mode: "system",
      protocol: "http",
      host: "127.0.0.1",
      port: 7890,
      username: "",
      password: "",
    },
    microsoftClientId: "",
    closeOnLaunch: false,
  };
  const data = {
    settings,
    ...(javaPlatform && {
      desktopCapabilities: {
        platform: javaPlatform,
        powershellAvailable,
        hideToTray: true,
        hardwareAccelerationSetting: windowsJava,
      },
    }),
    players: [
      {
        uuid: "pixel-player",
        name: "Alex",
        online: false,
        skin: "",
        slim: false,
      },
    ],
    dataDir: "C:/Pixel-Test",
    defaultDownloadCacheDir: "C:/Pixel-Test/downloads/cache",
    version: "1.0.4",
  };
  const versions = ["1.21.4", "1.20.1-Fabric"].map((id) => ({
    id,
    version: id.split("-")[0],
    kind: "release",
    loader: id.includes("Fabric") ? "Fabric" : "Vanilla",
    path: `${settings.activeDir}/.minecraft/versions/${id}`,
    javaMajor: 21,
    icon: "",
  }));
  const requests = [];
  const tasks = { downloads: [], jobs: [] };
  const delays = {};
  const failures = {};
  const versionSettings = {};
  const gameSettings = (value) =>
    Object.fromEntries(
      [
        "javaPath",
        "javaPaths",
        "autoMemory",
        "memoryMb",
        "isolation",
        "fullscreen",
        "width",
        "height",
        "windowTitle",
        "customInfo",
        "windowMode",
        "windowMonitor",
        "windowX",
        "windowY",
        "launcherAction",
        "restoreLauncher",
        "preLaunchCommand",
        "postExitCommand",
        "serverEnabled",
        "serverHost",
        "serverPort",
        "quickPlayEnabled",
        "quickPlayWorld",
        "processPriority",
        "jvmArgsEnabled",
        "jvmArgs",
        "gameArgs",
        "offlineLan",
      ].map((key) => [key, structuredClone(value[key])]),
    );
  const javaKey = (path) =>
    windowsJava ? path.replaceAll("\\", "/").toLowerCase() : path;
  const javaRuntime = (path) => {
    const major = Number(path.match(/jdk[- ](\d+)/i)?.[1] || 21);
    return {
      path,
      major,
      version: `${major}.0.1`,
      architecture: macJava ? "arm64" : "x64",
    };
  };
  const javaInventory = [
    ...settings.javaPaths,
    windowsJava ? "C:/Java/jdk-8/bin/java.exe" : unixJdk(8),
  ].map(javaRuntime);
  const snapshotKey = "pixel-test-java-settings";
  if (persistJavaLists && sessionStorage.getItem(snapshotKey)) {
    const saved = JSON.parse(sessionStorage.getItem(snapshotKey));
    data.settings = saved.settings;
    Object.assign(versionSettings, saved.versionSettings);
  }
  const persist = () => {
    if (persistJavaLists)
      sessionStorage.setItem(
        snapshotKey,
        JSON.stringify({ settings: data.settings, versionSettings }),
      );
  };
  if (components) {
    data.players.push({
      uuid: "steve-player",
      name: "Steve",
      online: false,
      skin: "",
      slim: false,
    });
    tasks.downloads = [
      ["minecraft", "Minecraft 1.21.4", "running"],
      ["fabric", "Fabric API", "paused"],
      ["world", "世界备份", "completed"],
      ["pack", "资源包下载", "failed"],
    ].map(([id, title, status]) => ({
      id,
      title,
      status,
      downloaded: status === "completed" ? 104857600 : 67108864,
      total: 104857600,
      unknownSize: false,
      completed: status === "completed" ? 80 : 51,
      failed: status === "failed" ? 1 : 0,
      fileCount: 80,
      speed: status === "running" ? 5242880 : 0,
      workers: status === "running" ? 8 : 0,
      steps: [],
      error: status === "failed" ? "连接暂时中断，可以继续下载。" : undefined,
    }));
    tasks.jobs = [
      {
        id: "install-job",
        title: "安装 Minecraft 1.21.4",
        status: "running",
        currentStep: 1,
        steps: [
          { name: "获取版本", status: "completed", detail: "1.21.4" },
          { name: "下载文件", status: "running", detail: "正在准备游戏资源" },
          { name: "验证安装", status: "queued", detail: "" },
        ],
        log: ["准备安装 Minecraft 1.21.4"],
      },
    ];
  }
  window.__pixelTest = {
    data,
    versions,
    requests,
    tasks,
    delays,
    failures,
    versionSettings,
    javaInventory,
    availableMemoryMb: 16384,
  };
  window.isTauri = true;
  window.__TAURI_INTERNALS__ = {
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { label: "main" },
    },
    transformCallback: () => 1,
    unregisterCallback: () => {},
    invoke: async (command, args) => {
      if (command === "startup_window") {
        (window.__pixelTest.startupPhases ??= []).push(args.phase);
        return;
      }
      if (command === "plugin:window|is_maximized") return false;
      if (command === "plugin:event|listen") return 1;
      if (command === "plugin:event|unlisten") return;
      if (command === "plugin:dialog|open") {
        window.__pixelTest.dialogOptions = args.options;
        return window.__pixelTest.pickedDirectory ?? null;
      }
      if (command !== "request")
        throw new Error(`Unexpected native operation: ${command}`);
      const { operation, payload = {} } = args;
      requests.push({ operation, payload: structuredClone(payload) });
      if (delays[operation]) {
        await new Promise((resolve) => setTimeout(resolve, delays[operation]));
      }
      if (failures[operation]) throw new Error(failures[operation]);
      switch (operation) {
        case "bootstrap":
          return structuredClone(data);
        case "game-directories.preview": {
          const root = payload.path.endsWith("/.minecraft")
            ? payload.path
            : payload.path + "/.minecraft";
          const path = root.slice(0, -"/.minecraft".length);
          const existing = data.settings.gameDirs.find((d) => d.path === path);
          return existing
            ? { kind: "registered", directory: existing }
            : {
                kind: "preview",
                root,
                versionCount: 2,
                readOnly: false,
                directory: { path, name: path.split("/").pop() },
              };
        }
        case "tasks":
          return structuredClone(tasks);
        case "jobs.cancel": {
          const job = tasks.jobs.find((job) => job.id === payload.id);
          if (job?.commandRuns?.postExit.status === "running") {
            job.commandRuns.postExit.status = "cancelled";
            job.commandRuns.postExit.error = "命令已取消";
            job.status = "completed";
          } else if (job) job.status = "cancelled";
          return null;
        }
        case "jobs.retry": {
          const job = tasks.jobs.find((item) => item.id === payload.id);
          if (!job?.clearable || job.status !== "failed" || !job.retry)
            throw new Error("只能重新发起已经结束的失败任务");
          job.clearable = false;
          job.status = "running";
          job.error = null;
          job.downloadId = null;
          job.currentStep = 0;
          job.steps.forEach((step, index) => {
            step.status = index ? "queued" : "running";
          });
          return job.id;
        }
        case "jobs.clear": {
          const job = tasks.jobs.find((item) => item.id === payload.id);
          if (job && !job.clearable) throw new Error("请先结束任务再清理记录");
          tasks.jobs = tasks.jobs.filter((item) => item.id !== payload.id);
          return true;
        }
        case "versions.list":
          return versions.map((version) => {
            const config = versionSettings[version.id];
            return {
              ...version,
              independentSettings:
                !!config &&
                !config.useGlobal &&
                (!config.independentGroups ||
                  Object.values(config.independentGroups).some(Boolean)),
              isolation:
                config &&
                !config.useGlobal &&
                (config.independentGroups?.memory ?? true)
                  ? config.settings.isolation
                  : data.settings.isolation,
            };
          });
        case "versions.favorites":
          return versions
            .filter((version) => version.favorite)
            .map((version) => ({
              ...version,
              directory: data.settings.activeDir,
              directoryName:
                data.settings.gameDirs.find(
                  (directory) => directory.path === data.settings.activeDir,
                )?.name || "游戏目录",
            }));
        case "versions.settings.get":
          return structuredClone(
            versionSettings[payload.id] || {
              useGlobal: true,
              settings: gameSettings(data.settings),
            },
          );
        case "versions.settings.save":
          versionSettings[payload.id] = structuredClone(payload.config);
          persist();
          return structuredClone(payload.config);
        case "settings.save":
          data.settings = structuredClone(payload);
          persist();
          return data.settings;
        case "system.memory":
          return { availableMb: window.__pixelTest.availableMemoryMb };
        case "system.monitors":
          return {
            supported: true,
            monitors: [
              { id: "display-1", primary: true, width: 1920, height: 1080 },
              { id: "display-2", primary: false, width: 2560, height: 1440 },
            ],
          };
        case "game.launch-options": {
          const id = payload.versionId || data.settings.activeVersion;
          const directory = `${payload.directory || data.settings.activeDir}/.minecraft${payload.isolation ? `/versions/${id}` : ""}`;
          return {
            supportsQuickPlay: id ? !id.startsWith("1.19") : null,
            directory,
            worlds: [
              { id: "My World", name: "我的世界" },
              { id: "Creative", name: "创造测试" },
            ],
          };
        }
        case "java.discover":
          return structuredClone(javaInventory);
        case "java.list":
          return (payload.paths || data.settings.javaPaths).map(javaRuntime);
        case "java.probe":
          return javaRuntime(payload.path);
        case "java.paths.save": {
          const target = payload.versionId
            ? (versionSettings[payload.versionId] ??= {
                useGlobal: true,
                settings: gameSettings(data.settings),
              }).settings
            : data.settings;
          target.javaPaths = [
            ...new Map(
              payload.paths
                .filter(
                  (path) =>
                    path.trim() &&
                    (!payload.removedPath ||
                      javaKey(path) !== javaKey(payload.removedPath)),
                )
                .map((path) => [javaKey(path), path]),
            ).values(),
          ];
          if (
            payload.removedPath &&
            javaKey(target.javaPath) === javaKey(payload.removedPath)
          )
            target.javaPath = "";
          persist();
          return structuredClone(target.javaPaths);
        }
        case "versions.detail": {
          const version = versions.find((version) => version.id === payload.id);
          const names = {
            Fabric: "net.fabricmc:fabric-loader:0.16.9",
            Forge: "net.minecraftforge:forge:1.21.4",
            NeoForge: "net.neoforged:neoforge:21.4",
            Quilt: "org.quiltmc:quilt-loader:0.26.0",
            OptiFine: "optifine:OptiFine:1.21.4",
            LiteLoader: "com.mumfrey:liteloader:1.12.2",
          };
          return {
            id: payload.id,
            clientVersion: version?.version ?? payload.id,
            libraries:
              version && names[version.loader]
                ? [{ name: names[version.loader] }]
                : [],
          };
        }
        case "versions.select": {
          const family = (loader) =>
            !loader || loader === "OptiFine" ? "Vanilla" : loader;
          const previous = family(
            versions.find(
              (version) => version.id === data.settings.activeVersion,
            )?.loader,
          );
          const next = family(
            versions.find((version) => version.id === payload.id)?.loader,
          );
          const room = window.__pixelTest.multiplayerStatus;
          const inRoom =
            room?.sessionId && room.role && room.state !== "preparing";
          if (!inRoom && previous !== next) {
            const config = versionSettings[payload.id];
            if (
              config &&
              !config.useGlobal &&
              (config.independentGroups?.advanced ?? true)
            ) {
              config.settings.offlineLan = false;
            } else {
              data.settings.offlineLan = false;
            }
          }
          if (payload.directory) data.settings.activeDir = payload.directory;
          data.settings.activeVersion = payload.id;
          persist();
          return structuredClone(data.settings);
        }
        case "versions.favorite":
          versions.find((version) => version.id === payload.id).favorite =
            payload.favorite;
          return true;
        case "players.select":
          data.settings.activePlayer = payload.id;
          return;
        case "downloads.cache.open":
          (window.__pixelTest.openedCacheDirectories ??= []).push(
            payload.path.trim() || data.defaultDownloadCacheDir,
          );
          return true;
        case "downloads.control": {
          if (payload.action === "clear") {
            tasks.downloads = tasks.downloads.filter(
              (item) => item.id !== payload.id,
            );
            return;
          }
          const download = tasks.downloads.find(
            (item) => item.id === payload.id,
          );
          if (download) {
            download.status =
              payload.action === "pause"
                ? "paused"
                : payload.action === "cancel"
                  ? "cancelled"
                  : "running";
            download.speed = download.status === "running" ? 1024 * 1024 : 0;
          }
          return;
        }
        case "players.skin":
          data.players[0].slim = payload.slim;
          return data.players[0];
        case "players.add":
          data.players.push({
            uuid: "new-player",
            name: payload.name,
            online: false,
            skin: "",
            slim: false,
          });
          return data.players.at(-1);
        case "notices.list":
          return [];
        case "home.content.get":
          return JSON.parse(
            localStorage.getItem("pixel-home-content") ||
              '{"schemaVersion":1,"widgets":[{"id":"builtin:notices","type":"notices","visible":true}]}',
          );
        case "home.content.save":
          localStorage.setItem("pixel-home-content", JSON.stringify(payload));
          return structuredClone(payload);
        case "notices.hidden":
        case "notices.visibility":
        case "notices.create":
        case "notices.delete":
          return [];
        case "notices.refresh":
          return { items: [], error: "" };
        case "manifest":
          return {
            versions: ["1.21.4", "1.20.1", "1.19.4"].map((id) => ({
              id,
              type: "release",
              releaseTime: "2026-01-01",
              url: "",
            })),
          };
        case "loaders":
          await new Promise((resolve) => setTimeout(resolve, 180));
          return [
            { kind: payload.kind, version: "0.16.9", metadata: {} },
            { kind: payload.kind, version: "0.16.10", metadata: {} },
          ];
        case "resources.categories":
          return [
            { id: "optimization", name: "性能优化" },
            { id: "worldgen", name: "世界生成" },
          ];
        case "resources.files":
          return [
            {
              id: "fabric-api",
              name: "Fabric API",
              version: "0.92.0",
              date: "2026-01-01",
              gameVersions: ["1.20.1"],
              loaders: ["fabric"],
              dependencies: [],
            },
          ];
        case "resources.local":
          return [];
        case "resources.detail":
          return {
            id: "sodium",
            source: "modrinth",
            title: "Sodium",
            description: "优化渲染性能，让方块世界更加流畅。",
            author: "Test",
            icon: "",
            downloads: 12000,
            categories: ["性能优化", "Fabric"],
            versions: ["1.20.1"],
            website: "https://modrinth.com/mod/sodium",
            body: "## 渲染优化\n提升帧率，保留原版的游戏体验。",
          };
        case "resources.search":
          return {
            total: 1,
            items: [
              {
                id: "sodium",
                source: "modrinth",
                title: "Sodium",
                description: "优化渲染性能，让方块世界更加流畅。",
                author: "Test",
                icon: "",
                downloads: 12000,
                categories: ["性能优化", "Fabric"],
                versions: ["1.20.1"],
                website: "",
                body: "",
              },
            ],
          };
        default:
          throw new Error(`Unexpected API operation: ${operation}`);
      }
    },
  };
}
