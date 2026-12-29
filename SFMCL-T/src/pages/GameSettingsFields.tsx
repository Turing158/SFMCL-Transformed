import { Input, NumberInput, Select, Slider, Switch, Textarea } from "../controls";
import { useEffect, useId, useState, type ReactNode } from "react";
import { ChevronDown, FolderOpen, RefreshCw } from "lucide-react";
import { useApp } from "../store";
import { api, pickJava } from "../api";
import { Button, PixelFrame } from "../components";
import {
  javaPathKey,
  mergeJavaPaths,
  validServerHost,
  launchSettingDefaults,
} from "../gameSettings";
import { useAvailableMemory } from "../useAvailableMemory";
import type {
  GameSettingGroup,
  GameSettingGroups,
  GameSettings,
  CommandSettings,
  Java,
  Version,
} from "../types";

interface LaunchOptions {
  supportsQuickPlay: boolean | null;
  worlds: { id: string; name: string }[];
  directory: string;
}
interface MonitorOptions {
  supported: boolean;
  monitors: { id: string; primary: boolean; width: number; height: number }[];
}

function SettingsCard({
  group,
  title,
  actions,
  groups,
  onGroupChange,
  busy,
  children,
}: {
  group: GameSettingGroup;
  title: string;
  actions?: ReactNode;
  groups?: GameSettingGroups;
  onGroupChange?: (group: GameSettingGroup, independent: boolean) => void;
  busy: boolean;
  children: ReactNode;
}) {
  const independent = groups?.[group];
  return (
    <section
      className="panel settings-section has-surface"
      data-setting-group={group}
      data-independent={independent}
    >
      <PixelFrame />
      <header className="settings-card-heading">
        <h2>{title}</h2>
        {actions && <div className="settings-card-actions">{actions}</div>}
        {groups && onGroupChange && (
          <Switch
            aria-label={`${title}：独立设置`}
            checked={!!independent}
            checkedLabel="独立"
            uncheckedLabel="全局"
            disabled={busy}
            onCheckedChange={(checked) => onGroupChange(group, checked)}
          />
        )}
      </header>
      <fieldset
        className="game-settings-fields settings-card-fields"
        disabled={busy || (independent === false && group !== "java")}
        aria-label={title}
      >
        {children}
      </fieldset>
    </section>
  );
}

function AdvancedSettings({ children }: { children: ReactNode }) {
  const contentId = useId();
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="settings-advanced">
      <button
        className="settings-advanced-toggle"
        type="button"
        aria-expanded={expanded}
        aria-controls={contentId}
        onClick={() => setExpanded((value) => !value)}
      >
        高级设置
        <span className="settings-advanced-chevron" aria-hidden="true">
          <ChevronDown size={18} />
        </span>
      </button>
      <div
        className="settings-advanced-content"
        id={contentId}
        data-expanded={expanded}
        aria-hidden={!expanded}
        inert={!expanded}
      >
        <div className="settings-advanced-clip">
          <div className="settings-stack">{children}</div>
        </div>
      </div>
    </div>
  );
}

function CommandFields({
  title,
  config,
  before,
  onChange,
  windows,
  powershellAvailable,
}: {
  title: string;
  config: CommandSettings;
  before: boolean;
  onChange: (config: CommandSettings) => void;
  windows: boolean;
  powershellAvailable: boolean;
}) {
  const timeoutId = useId();
  const change = <K extends keyof CommandSettings>(
    key: K,
    value: CommandSettings[K],
  ) => onChange({ ...config, [key]: value });
  const variable =
    config.shell === "powershell"
      ? "$env:SFMCL_GAME_DIR"
      : config.shell === "cmd"
        ? "%SFMCL_GAME_DIR%"
        : "$SFMCL_GAME_DIR";
  return (
    <div className="command-settings">
      <div className="setting-row">
        <div>
          <strong>{title}</strong>
          <p>
            {before
              ? "准备完成后执行，命令结束后启动游戏。"
              : "游戏结束后执行，启动器关闭后仍可运行。"}
          </p>
        </div>
        <Switch
          aria-label={`启用${title}`}
          checked={config.enabled}
          onCheckedChange={(enabled) => change("enabled", enabled)}
        />
      </div>
      <div className="form-grid">
        <label className="field">
          执行方式
          <Select
            aria-label={`${title}执行方式`}
            value={config.shell}
            onValueChange={(shell) =>
              change("shell", shell as CommandSettings["shell"])
            }
          >
            {(windows || config.shell === "cmd") && <option value="cmd" disabled={!windows}>CMD</option>}
            <option value="powershell" disabled={!powershellAvailable}>PowerShell</option>
            {(!windows || config.shell === "sh") && (
              <option value="sh">Shell（sh）</option>
            )}
          </Select>
        </label>
        <div className="field">
          <label htmlFor={timeoutId}>超时时间（秒）</label>
          <NumberInput
            id={timeoutId}
            aria-label={`${title}超时时间`}
            min={1}
            max={3600}
            clampOnBlur={false}
            value={config.timeoutSeconds}
            onValueChange={(value) => change("timeoutSeconds", value)}
          />
        </div>
      </div>
      <label className="field">
        命令内容
        <Textarea
          aria-label={`${title}内容`}
          rows={3}
          value={config.command}
          onChange={(event) => change("command", event.target.value)}
          placeholder={
            before ? "例如执行游戏启动前的准备脚本" : "例如执行存档备份脚本"
          }
          spellCheck={false}
        />
      </label>
      {!windows && config.shell === "cmd" && (
        <p className="inline-error" role="status">此命令使用 Windows CMD。请先将脚本改为当前系统支持的语法，再选择执行方式。</p>
      )}
      {!powershellAvailable && config.shell === "powershell" && (
        <p className="inline-error" role="status">未找到可执行的 pwsh。请安装 PowerShell，或将脚本改为 sh。</p>
      )}
      {config.enabled && !config.command.trim() && (
        <p className="inline-error" role="alert">
          请填写命令内容后保存启用状态。
        </p>
      )}
      {(!Number.isInteger(config.timeoutSeconds) ||
        config.timeoutSeconds < 1 ||
        config.timeoutSeconds > 3600) && (
        <p className="inline-error" role="alert">
          超时时间必须是 1–3600 秒的整数。
        </p>
      )}
      {new TextEncoder().encode(config.command).length > 65536 && (
        <p className="inline-error" role="alert">
          命令内容不能超过 64 KB。
        </p>
      )}
      <label className="field">
        工作目录
        <Input
          aria-label={`${title}工作目录`}
          value={config.workingDirectory}
          onChange={(event) => change("workingDirectory", event.target.value)}
          placeholder="留空使用实际游戏目录；相对路径从游戏目录解析"
        />
      </label>
      {before && (
        <label className="field">
          失败时
          <Select
            aria-label="启动前命令失败处理"
            value={config.continueOnFailure ? "continue" : "stop"}
            onValueChange={(value) =>
              change("continueOnFailure", value === "continue")
            }
          >
            <option value="stop">阻止游戏启动（默认）</option>
            <option value="continue">记录警告并继续启动</option>
          </Select>
        </label>
      )}
      <p className="helper">
        游戏目录变量：<code>{variable}</code>。可使用
        SFMCL_VERSION_ID、SFMCL_PLAYER_NAME、SFMCL_JAVA_PATH、SFMCL_SESSION_ID
        {!before &&
          "、SFMCL_EXIT_CODE、SFMCL_EXIT_REASON（normal / crashed / cancelled）"}
        。
      </p>
    </div>
  );
}

export function GameSettingsFields({
  draft,
  setDraft,
  groups,
  onGroupChange,
  onJavaPathsSave,
  version,
}: {
  draft: GameSettings;
  setDraft: (update: (current: GameSettings) => GameSettings) => void;
  groups?: GameSettingGroups;
  onGroupChange?: (group: GameSettingGroup, independent: boolean) => void;
  onJavaPathsSave: (paths: string[], removedPath?: string) => Promise<string[]>;
  version?: Version;
}) {
  const app = useApp();
  const fieldId = useId();
  const [monitors, setMonitors] = useState<MonitorOptions>({
    supported: true,
    monitors: [],
  });
  const [monitorError, setMonitorError] = useState("");
  const [monitorRevision, setMonitorRevision] = useState(0);
  const [launchOptions, setLaunchOptions] = useState<LaunchOptions | null>(
    null,
  );
  const [launchOptionsError, setLaunchOptionsError] = useState("");
  const [worldRevision, setWorldRevision] = useState(0);
  const launchTarget = version
    ? JSON.stringify({
        directory: version.directory ?? app.data.settings.activeDir,
        versionId: version.id,
        isolation: draft.isolation,
      })
    : null;
  useEffect(() => {
    let active = true;
    setMonitorError("");
    void api<MonitorOptions>("system.monitors")
      .then((value) => {
        if (active) setMonitors(value);
      })
      .catch((error) => {
        if (active) setMonitorError(`显示器读取失败：${String(error)}`);
      });
    return () => {
      active = false;
    };
  }, [monitorRevision]);
  useEffect(() => {
    let active = true;
    setLaunchOptions(null);
    setLaunchOptionsError("");
    if (!launchTarget) return;
    void api<LaunchOptions>("game.launch-options", JSON.parse(launchTarget))
      .then((value) => {
        if (active) setLaunchOptions(value);
      })
      .catch((error) => {
        if (active) setLaunchOptionsError(`存档列表读取失败：${String(error)}`);
      });
    return () => {
      active = false;
    };
  }, [launchTarget, worldRevision]);
  const [java, setJava] = useState<Java[]>([]);
  const [javaInfoError, setJavaInfoError] = useState("");
  const {
    availableMb,
    error: memoryError,
    refreshing: refreshingMemory,
    refresh: refreshMemory,
  } = useAvailableMemory();
  const memoryMax = Math.min(availableMb ?? 131072, 131072);
  const memoryMin = Math.min(512, memoryMax);
  // Live memory limits affect the slider, never the saved configuration.
  const memoryValue = Math.min(draft.memoryMb, memoryMax);
  const memoryDisabled =
    draft.autoMemory ||
    availableMb === null ||
    memoryMax < 512 ||
    !!memoryError;
  const javaPaths = mergeJavaPaths(
    draft.javaPaths,
    draft.javaPath ? [draft.javaPath] : [],
  );
  const selectedJavaPath =
    javaPaths.find(
      (path) => javaPathKey(path) === javaPathKey(draft.javaPath),
    ) ?? draft.javaPath;
  const platform = app.data.desktopCapabilities?.platform;
  const savedJavaPaths = JSON.stringify(javaPaths);
  useEffect(() => {
    let active = true;
    setJavaInfoError("");
    void api<Java[]>("java.list", { paths: JSON.parse(savedJavaPaths) })
      .then((values) => {
        if (active) setJava(values);
      })
      .catch(() => {
        if (active) setJavaInfoError("Java 版本信息读取失败，可重新扫描。");
      });
    return () => {
      active = false;
    };
  }, [savedJavaPaths]);
  const cardProps = { groups, onGroupChange, busy: app.busy };
  const change = <K extends keyof GameSettings>(
    key: K,
    value: GameSettings[K],
  ) => setDraft((current) => ({ ...current, [key]: value }));
  const toggle = (
    key: "autoMemory" | "isolation" | "fullscreen" | "jvmArgsEnabled",
    title: string,
    description: string,
  ) => (
    <div className="setting-row">
      <div>
        <strong>{title}</strong>
        <p>{description}</p>
      </div>
      <Switch
        checked={draft[key]}
        aria-label={title}
        onCheckedChange={(checked) => change(key, checked)}
      />
    </div>
  );
  const javaActions = (
    <>
      <Button
        disabled={app.busy}
        onClick={() => app.navigate({
          page: "resources",
          tab: "java",
          returnTo: version
            ? { page: "versions", detail: { kind: "settings", version } }
            : { page: "settings" },
        })}
      >
        下载 Java
      </Button>
      <Button
        disabled={app.busy || groups?.java === false}
        onClick={() =>
          void app.run(async () => {
            const values = await api<Java[]>("java.discover", {
              paths: draft.javaPaths,
            });
            await onJavaPathsSave(
              mergeJavaPaths(
                draft.javaPaths,
                values.map((value) => value.path),
              ),
            );
            setJava(values);
          }, "Java 列表已保存")
        }
      >
        <RefreshCw size={16} />
        扫描
      </Button>
      <Button
        disabled={app.busy || groups?.java === false}
        onClick={() =>
          void app.run(async () => {
            const path = await pickJava(platform);
            if (path) {
              const j = await api<Java>("java.probe", { path });
              await onJavaPathsSave(mergeJavaPaths(draft.javaPaths, [j.path]));
              setJava((values) => [
                ...values.filter((v) => v.path !== j.path),
                j,
              ]);
              setDraft((d) => ({
                ...d,
                javaPath: j.path,
              }));
            }
          })
        }
      >
        <FolderOpen size={16} />
        手动添加
      </Button>
    </>
  );
  return (
    <div className="settings-stack">
      <SettingsCard
        group="java"
        title="Java 运行环境"
        actions={javaActions}
        {...cardProps}
      >
        <div className="input-action">
          <Select
            aria-label="Java 运行环境"
            value={selectedJavaPath}
            disabled={groups?.java === false}
            onValueChange={(value) => {
              if (!app.busy) change("javaPath", value);
            }}
            onRemoveOption={(path) => {
              if (app.busy) return;
              void app.run(async () => {
                await onJavaPathsSave(
                  draft.javaPaths.filter(
                    (value) => javaPathKey(value) !== javaPathKey(path),
                  ),
                  path,
                );
                setJava((values) =>
                  values.filter(
                    (value) => javaPathKey(value.path) !== javaPathKey(path),
                  ),
                );
              });
            }}
            optionActionsDisabled={app.busy || groups?.java === false}
            removeOptionLabel={(path) => `从列表删除 ${path}`}
          >
            <option value="">自动选择适合游戏的 Java</option>
            {javaPaths.map((path) => {
              const runtime = java.find((j) => javaPathKey(j.path) === javaPathKey(path));
              return (
                <option key={path} value={path}>
                  {[runtime?.version, runtime?.architecture, path].filter(Boolean).join(" · ")}
                </option>
              );
            })}
          </Select>
        </div>
        {javaInfoError && (
          <p className="inline-error" role="alert">
            {javaInfoError}
          </p>
        )}
        {draft.javaPath && (
          <p className="helper">已选 Java：{draft.javaPath}</p>
        )}
      </SettingsCard>
      <SettingsCard group="memory" title="内存与游戏目录" {...cardProps}>
        {toggle(
          "autoMemory",
          "自动分配内存",
          "根据系统可用内存自动选择，最多使用 8 GB。",
        )}
        <div className="memory-control">
          <Slider
            aria-label="游戏内存"
            min={memoryMin}
            max={memoryMax}
            step={1}
            value={memoryValue}
            disabled={memoryDisabled}
            onChange={(e) => change("memoryMb", Number(e.target.value))}
            onKeyDown={(e) => {
              if (
                !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(
                  e.key,
                )
              )
                return;
              e.preventDefault();
              const delta =
                e.key === "ArrowRight" || e.key === "ArrowUp" ? 128 : -128;
              change(
                "memoryMb",
                Math.max(memoryMin, Math.min(memoryMax, memoryValue + delta)),
              );
            }}
          />
          <div className="memory-input-actions">
            <Button
              className="icon-button memory-refresh"
              aria-label="刷新内存上限"
              data-tooltip="刷新可用内存"
              aria-busy={refreshingMemory}
              disabled={refreshingMemory || app.busy}
              onClick={refreshMemory}
            >
              <RefreshCw
                size={16}
                className={refreshingMemory ? "spin" : undefined}
              />
            </Button>
            <div className="number-unit">
              <NumberInput
                aria-label="内存 MB"
                min={memoryMin}
                max={memoryMax}
                value={draft.memoryMb}
                disabled={memoryDisabled}
                clampOnBlur={false}
                onValueChange={(value) =>
                  change(
                    "memoryMb",
                    Math.min(memoryMax, value || 0),
                  )
                }
                onBlur={() => {
                  if (draft.memoryMb < memoryMin) change("memoryMb", memoryMin);
                }}
              />
              <span>MB</span>
            </div>
          </div>
          <div className="memory-range-limits" aria-hidden="true">
            <span>{memoryMin} MB</span>
            <span>{availableMb === null ? "—" : memoryMax} MB</span>
          </div>
        </div>
        {(memoryError || memoryMax < 512) && (
          <p className="inline-error" role="alert">
            {memoryError || "当前可用内存不足 512 MB，请释放内存后重试。"}
          </p>
        )}
        {toggle(
          "isolation",
          "版本隔离",
          "每个版本分别保存模组、设置和存档。切换后不会自动移动已有文件。",
        )}
      </SettingsCard>
      <SettingsCard group="window" title="游戏窗口" {...cardProps}>
        <div className="window-size-row">
          <div className="field">
            <label htmlFor={`${fieldId}-width`}>宽度</label>
            <NumberInput
              id={`${fieldId}-width`}
              aria-label="宽度"
              min={320}
              max={16384}
              value={draft.width}
              onValueChange={(value) => change("width", value)}
            />
          </div>
          <div className="field">
            <label htmlFor={`${fieldId}-height`}>高度</label>
            <NumberInput
              id={`${fieldId}-height`}
              aria-label="高度"
              min={240}
              max={16384}
              value={draft.height}
              onValueChange={(value) => change("height", value)}
            />
          </div>
          <div className="field window-fullscreen">
            全屏启动
            <Switch
              checked={draft.fullscreen}
              aria-label="全屏启动"
              onCheckedChange={(checked) => change("fullscreen", checked)}
            />
          </div>
        </div>
        <div className="form-grid">
          <label className="field">
            窗口位置
            <Select
              aria-label="窗口位置"
              value={draft.windowMode}
              disabled={!monitors.supported || draft.fullscreen}
              onValueChange={(value) =>
                change("windowMode", value as GameSettings["windowMode"])
              }
            >
              <option value="default">由游戏决定</option>
              <option value="center">在所选显示器居中</option>
              <option value="remember">记住上次窗口位置</option>
              <option value="maximized">最大化启动</option>
              <option value="custom">自定义位置</option>
            </Select>
          </label>
          <label className="field">
            显示器
            <div className="input-action">
              <Select
                aria-label="游戏显示器"
                value={draft.windowMonitor}
                disabled={!monitors.supported}
                onValueChange={(value) => change("windowMonitor", value)}
              >
                <option value="">默认显示器</option>
                {draft.windowMonitor &&
                  !monitors.monitors.some(
                    (monitor) => monitor.id === draft.windowMonitor,
                  ) && (
                    <option value={draft.windowMonitor}>
                      {draft.windowMonitor}（未连接）
                    </option>
                  )}
                {monitors.monitors.map((monitor, index) => (
                  <option key={monitor.id} value={monitor.id}>
                    {`显示器 ${index + 1}${monitor.primary ? " · 主屏幕" : ""} · ${monitor.width} × ${monitor.height}`}
                  </option>
                ))}
              </Select>
              <Button
                className="icon-button"
                aria-label="刷新显示器"
                onClick={() => setMonitorRevision((value) => value + 1)}
              >
                <RefreshCw size={16} />
              </Button>
            </div>
          </label>
        </div>
        {draft.windowMode === "custom" && (
          <div className="form-grid">
            <div className="field">
              <label htmlFor={`${fieldId}-x`}>横向位置（像素）</label>
              <NumberInput
                id={`${fieldId}-x`}
                aria-label="窗口横向位置"
                min={-131072}
                max={131072}
                emptyValue={0}
                clampOnBlur={false}
                disabled={draft.fullscreen || !monitors.supported}
                value={draft.windowX}
                onValueChange={(value) => change("windowX", value)}
              />
            </div>
            <div className="field">
              <label htmlFor={`${fieldId}-y`}>纵向位置（像素）</label>
              <NumberInput
                id={`${fieldId}-y`}
                aria-label="窗口纵向位置"
                min={-131072}
                max={131072}
                emptyValue={0}
                clampOnBlur={false}
                disabled={draft.fullscreen || !monitors.supported}
                value={draft.windowY}
                onValueChange={(value) => change("windowY", value)}
              />
            </div>
          </div>
        )}
        {monitorError && (
          <p className="inline-error" role="alert">
            {monitorError}
          </p>
        )}
        <div className="form-grid">
          <label className="field">
            窗口标题
            <Input
              value={draft.windowTitle}
              onChange={(e) => change("windowTitle", e.target.value)}
              placeholder="保留游戏默认标题"
            />
          </label>
          <label className="field">
            自定义信息
            <Input
              value={draft.customInfo}
              onChange={(e) => change("customInfo", e.target.value)}
            />
          </label>
        </div>
      </SettingsCard>
      <SettingsCard group="launcher" title="启动行为" {...cardProps}>
        <div className="launch-behavior-groups">
          <label className="field">
            进程优先级
            <Select
              aria-label="游戏进程优先级"
              value={draft.processPriority}
              disabled={!monitors.supported}
              onValueChange={(value) =>
                change(
                  "processPriority",
                  value as GameSettings["processPriority"],
                )
              }
            >
              <option value="idle">低</option>
              <option value="belowNormal">低于正常</option>
              <option value="normal">正常（默认）</option>
              <option value="aboveNormal">高于正常</option>
              <option value="high">高</option>
            </Select>
          </label>
          <div className="launcher-behavior-row">
            <label className="field">
              游戏启动后
              <Select
                aria-label="游戏启动后启动器行为"
                value={draft.launcherAction}
                onValueChange={(value) =>
                  change(
                    "launcherAction",
                    value as GameSettings["launcherAction"],
                  )
                }
              >
                <option value="keep">保持显示</option>
                <option value="minimize">最小化到任务栏</option>
                <option
                  value="tray"
                  disabled={app.data.desktopCapabilities?.hideToTray === false}
                >
                  {app.data.desktopCapabilities?.hideToTray === false
                    ? "系统托盘不可用，将最小化"
                    : "隐藏到系统托盘"}
                </option>
              </Select>
            </label>
            <div className="field launcher-restore">
              退出后恢复
              <Switch
                aria-label="退出后恢复"
                checked={draft.restoreLauncher}
                onCheckedChange={(checked) =>
                  change("restoreLauncher", checked)
                }
              />
            </div>
          </div>
        </div>
      </SettingsCard>
      {version && (
        <section
          className="panel settings-section has-surface"
          data-setting-card="direct-entry"
        >
          <PixelFrame />
          <header className="settings-card-heading">
            <h2>快速进入</h2>
          </header>
          <fieldset
            className="game-settings-fields settings-card-fields"
            disabled={app.busy}
            aria-label="快速进入"
          >
            <div className="form-grid">
              <label className="field">
                服务器地址
                <Input
                  aria-label="服务器地址"
                  value={draft.serverHost}
                  placeholder="例如 play.example.com 或 [::1]"
                  onChange={(e) => {
                    const value = e.target.value;
                    setDraft((current) => ({
                      ...current,
                      serverHost: value,
                      serverEnabled: validServerHost(value),
                      ...(value.trim()
                        ? { quickPlayEnabled: false, quickPlayWorld: "" }
                        : {}),
                    }));
                  }}
                />
              </label>
              <div className="field">
                <label htmlFor={`${fieldId}-server-port`}>服务器端口</label>
                <NumberInput
                  id={`${fieldId}-server-port`}
                  aria-label="服务器端口"
                  min={1}
                  max={65535}
                  emptyValue={25565}
                  clampOnBlur={false}
                  value={draft.serverPort === 25565 ? "" : draft.serverPort}
                  onValueChange={(value) =>
                    change(
                      "serverPort",
                      Number.isNaN(value) ? 25565 : value,
                    )
                  }
                />
              </div>
            </div>
            {draft.serverHost.trim() && !validServerHost(draft.serverHost) && (
              <p className="inline-error">
                请填写域名或 IP，端口单独填写；IPv6 地址请用方括号包围。
              </p>
            )}
            <label className="field">
              选择存档
              <div className="input-action">
                <Select
                  aria-label="快速进入的存档"
                  value={draft.quickPlayWorld}
                  disabled={
                    launchOptions?.supportsQuickPlay !== true &&
                    !draft.quickPlayWorld
                  }
                  onValueChange={(value) =>
                    setDraft((current) => ({
                      ...current,
                      quickPlayWorld: value,
                      quickPlayEnabled: !!value,
                      ...(value
                        ? { serverEnabled: false, serverHost: "" }
                        : {}),
                    }))
                  }
                >
                  <option value="">不进入存档</option>
                  {draft.quickPlayWorld &&
                    !launchOptions?.worlds.some(
                      (world) => world.id === draft.quickPlayWorld,
                    ) && (
                      <option
                        value={draft.quickPlayWorld}
                        disabled={launchOptions?.supportsQuickPlay !== true}
                      >
                        {draft.quickPlayWorld}（当前目录中未找到）
                      </option>
                    )}
                  {launchOptions?.worlds.map((world) => (
                    <option
                      key={world.id}
                      value={world.id}
                      disabled={launchOptions?.supportsQuickPlay !== true}
                    >
                      {world.name === world.id
                        ? world.name
                        : `${world.name} · ${world.id}`}
                    </option>
                  ))}
                </Select>
                <Button
                  className="icon-button"
                  aria-label="刷新存档列表"
                  disabled={!launchOptions && !launchOptionsError}
                  onClick={() => setWorldRevision((value) => value + 1)}
                >
                  <RefreshCw size={16} />
                </Button>
              </div>
            </label>
            {launchOptionsError && (
              <p className="inline-error" role="alert">
                {launchOptionsError}
              </p>
            )}
          </fieldset>
        </section>
      )}
      <AdvancedSettings>
        <SettingsCard group="advanced" title="高级启动参数" {...cardProps}>
          {toggle(
            "jvmArgsEnabled",
            "附加 JVM 参数",
            "参数直接传给 Java；含空格的值请用引号包围。",
          )}
          <label className="field">
            JVM 参数
            <Textarea
              disabled={!draft.jvmArgsEnabled}
              value={draft.jvmArgs}
              onChange={(e) => change("jvmArgs", e.target.value)}
              rows={3}
              placeholder="例如 -XX:+UseG1GC"
            />
          </label>
          <label className="field">
            游戏尾部参数
            <Textarea
              value={draft.gameArgs}
              onChange={(e) => change("gameArgs", e.target.value)}
              rows={2}
              placeholder="附加到游戏参数末尾"
            />
          </label>
        </SettingsCard>
        <SettingsCard group="commands" title="执行命令" {...cardProps}>
          <CommandFields
            title="启动前命令"
            config={
              draft.preLaunchCommand ?? launchSettingDefaults.preLaunchCommand
            }
            before
            windows={platform ? platform === "windows" : monitors.supported}
            powershellAvailable={app.data.desktopCapabilities?.powershellAvailable !== false}
            onChange={(config) => change("preLaunchCommand", config)}
          />
          <CommandFields
            title="退出后命令"
            config={
              draft.postExitCommand ?? launchSettingDefaults.postExitCommand
            }
            before={false}
            windows={platform ? platform === "windows" : monitors.supported}
            powershellAvailable={app.data.desktopCapabilities?.powershellAvailable !== false}
            onChange={(config) => change("postExitCommand", config)}
          />
        </SettingsCard>
      </AdvancedSettings>
    </div>
  );
}
