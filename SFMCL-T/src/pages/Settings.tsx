import { useSessionState } from "../windowSession";
import { Input, Select, Switch } from "../controls";
import { useEffect, useLayoutEffect } from "react";
import { FolderOpen } from "lucide-react";
import { BackgroundSettings } from "../BackgroundSettings";
import { SettingsSegments } from "../SettingsSegments";
import { ThemePicker } from "../ThemePicker";
import { usePaletteEdits } from "../PaletteEditor";
import { PageHeader } from "../PageHeader";
import { PageTabList } from "../PageTabList";
import { useApp } from "../store";
import { useOnboarding } from "../Onboarding";
import { invalidateImages } from "../images";
import { api, pick } from "../api";
import { Button, TabPanel, PixelFrame } from "../components";
import { GameSettingsFields } from "./GameSettingsFields";
import type { HomeNoticeLayout, Settings } from "../types";
import { useTabContentTransition } from "../useTabContentTransition";
import {
  absoluteSettingsPath,
  prepareSettings,
  withJavaPaths,
} from "../gameSettings";
import { useAutoSavedSettings } from "../useAutoSavedSettings";
import { previewInterfaceMotion } from "../interfaceMotion";
import { useUpdateCheck } from "../UpdateCheckButton";
import { About } from "./About";
import { LocalDataSettings } from "../LocalDataSettings";
import { NetworkProxyFields } from "../NetworkProxyFields";
import { previewModeLabel } from "../playerPreview";
import type {
  Player3DBackgroundType,
  PlayerPreviewMode,
} from "../playerPreview";
import { player3dActions, player3dActionLabel } from "../player3dActions";
import type { Player3DAction } from "../player3dActions";
import "../settings.css";

const interfaceMotionOptions = [
  ["system", "跟随系统"],
  ["reduced", "减弱"],
  ["on", "开启"],
  ["off", "关闭"],
] as const;

export function SettingsPage() {
  const app = useApp();
  const [tab, setTab] = useSessionState("Settings.tab", "launcher");
  const onboarding = useOnboarding();
  useEffect(() => {
    if (onboarding.step === "java") setTab("game");
  }, [onboarding.step]);
  const updateCheck = useUpdateCheck();
  const tabContent = useTabContentTransition(
    ["launcher", "game", "about"].indexOf(tab),
  );
  const autoSave = useAutoSavedSettings(
    app.data.settings,
    app.autoSaveSettings,
    prepareSettings,
    (error) => app.reportError(`设置自动保存失败：${String(error)}`),
  );
  const draft = autoSave.draft ?? app.data.settings;
  useLayoutEffect(() => {
    previewInterfaceMotion(draft.interfaceMotion);
  }, [draft.interfaceMotion]);
  useLayoutEffect(() => () => previewInterfaceMotion(), []);
  const downloadSource = draft.minecraftDownloadSource || "auto";
  const { setDraft } = autoSave;
  const paletteEdits = usePaletteEdits(setDraft);
  const change = <K extends keyof Settings>(key: K, value: Settings[K]) =>
    setDraft((s) => ({ ...s, [key]: value }));
  const toggle = (
    key:
      | "hardwareAcceleration"
      | "homeCleanMode"
      | "autoDownloadJava"
      | "titlebarTabs",
    title: string,
    description?: string,
  ) => (
    <div
      className={
        description ? "setting-row" : "setting-row setting-row-compact"
      }
    >
      <div>
        <strong>{title}</strong>
        {description && <p>{description}</p>}
      </div>
      <Switch
        checked={draft[key]}
        aria-label={title}
        onCheckedChange={(checked) => change(key, checked)}
      />
    </div>
  );
  return (
    <div
      className="settings-page"
      data-tab={tab}
      data-saving={autoSave.saving || paletteEdits.hasPending}
    >
      <PageHeader title="设置" />
      <PageTabList
        id="settings"
        className="settings-tabs"
        titlebarTabs={draft.titlebarTabs}
        label="设置分类"
        value={tab}
        onValueChange={setTab}
        items={[
          { value: "launcher", label: "启动器设置" },
          { value: "game", label: "全局设置" },
          { value: "about", label: "关于" },
        ]}
      />
      <TabPanel ref={tabContent} id="settings" value={tab}>
        {tab === "game" && (
          <div className="settings-stack">
            <GameSettingsFields
              draft={draft}
              onJavaPathsSave={async (paths, removedPath) => {
                const saved = await app.saveJavaPaths(paths, removedPath);
                autoSave.sync((current) =>
                  withJavaPaths(current, saved, removedPath),
                );
                return saved;
              }}
              setDraft={(update) =>
                setDraft((current) => ({ ...current, ...update(current) }))
              }
            />
          </div>
        )}
        {tab === "launcher" && (
          <div className="settings-stack">
            <section className="panel settings-section has-surface">
              <PixelFrame />
              <ThemePicker
                theme={draft.theme}
                accent={draft.accent}
                customPalette={draft.customPalette}
                edits={paletteEdits}
                onChange={(update) => setDraft((s) => ({ ...s, ...update }))}
              />
              <fieldset className="field interface-motion-setting">
                <legend>界面动画</legend>
                <SettingsSegments
                  name="interface-motion"
                  options={interfaceMotionOptions}
                  value={draft.interfaceMotion}
                  onChange={(value) => change("interfaceMotion", value)}
                />
              </fieldset>
              {toggle(
                "titlebarTabs",
                "标题栏标签页",
                "在标题栏居中显示设置分类和联机服务。关闭后恢复页面顶部的标签栏。",
              )}
              {app.data.desktopCapabilities?.hardwareAccelerationSetting !==
                false &&
                toggle(
                  "hardwareAcceleration",
                  "硬件加速",
                  "使用 GPU 渲染界面，修改后重新启动应用生效。",
                )}
            </section>
            <BackgroundSettings
              draft={draft}
              onChange={(changes) =>
                setDraft((current) => ({ ...current, ...changes }))
              }
            />
            <section className="panel settings-section has-surface">
              <PixelFrame />
              <h2>开始游戏界面</h2>
              {toggle("homeCleanMode", "干净模式")}
              <label className="field">
                公告布局
                <Select
                  value={draft.homeNoticeLayout || "masonry"}
                  aria-label="公告布局"
                  disabled={draft.homeCleanMode}
                  onValueChange={(value) =>
                    change("homeNoticeLayout", value as HomeNoticeLayout)
                  }
                >
                  <option value="single">一行一个折叠面板</option>
                  <option value="parallel">双列平行布局</option>
                  <option value="masonry">双列瀑布布局（默认）</option>
                </Select>
              </label>
            </section>
            <section className="panel settings-section player-preview-settings has-surface">
              <PixelFrame />
              <h2>角色管理 · 皮肤预览</h2>
              <div className="form-grid">
                <label className="field">
                  默认预览方式
                  <Select
                    value={draft.playerPreviewMode}
                    aria-label="默认预览方式"
                    onValueChange={(value) =>
                      change("playerPreviewMode", value as PlayerPreviewMode)
                    }
                  >
                    {(["front", "back", "3d"] as const).map((mode) => (
                      <option key={mode} value={mode}>
                        {previewModeLabel[mode]}
                      </option>
                    ))}
                  </Select>
                </label>
                <label className="field">
                  3D 预览帧数
                  <Select
                    aria-label="3D 预览帧数"
                    value={String(draft.player3dFps)}
                    displayValue={draft.player3dFps}
                    onValueChange={(value) =>
                      change("player3dFps", Number(value))
                    }
                  >
                    {[10, 24, 30, 45, 60].map((fps) => (
                      <option key={fps} value={fps}>
                        {fps}
                      </option>
                    ))}
                  </Select>
                </label>
                <label className="field">
                  3D 预览背景
                  <Select
                    value={draft.player3dBackgroundType}
                    aria-label="3D 预览背景"
                    onValueChange={(value) =>
                      change(
                        "player3dBackgroundType",
                        value as Player3DBackgroundType,
                      )
                    }
                  >
                    <option value="current">当前场景（默认）</option>
                    <option value="none">纯色背景</option>
                    <option value="local">本地图片</option>
                    <option value="remote">网络图片</option>
                  </Select>
                </label>
                <label className="field">
                  3D 默认动作
                  <Select
                    value={draft.player3dAction}
                    aria-label="3D 默认动作"
                    onValueChange={(value) =>
                      change("player3dAction", value as Player3DAction)
                    }
                  >
                    {player3dActions.map((action) => (
                      <option key={action} value={action}>
                        {player3dActionLabel[action]}
                      </option>
                    ))}
                  </Select>
                </label>
              </div>
              {["local", "remote"].includes(draft.player3dBackgroundType) && (
                <label className="field">
                  3D 背景图片路径或 URL
                  <div className="input-action">
                    <Input
                      value={draft.player3dBackground}
                      aria-label="3D 背景图片路径或 URL"
                      onChange={(event) =>
                        change("player3dBackground", event.target.value)
                      }
                      placeholder={
                        draft.player3dBackgroundType === "local"
                          ? "选择 JPG / PNG 图片"
                          : "https://…"
                      }
                    />
                    {draft.player3dBackgroundType === "local" && (
                      <Button
                        onClick={() =>
                          void app.run(async () => {
                            const path = await pick(false, [
                              "png",
                              "jpg",
                              "jpeg",
                            ]);
                            if (path) {
                              invalidateImages([path]);
                              change("player3dBackground", path);
                            }
                          })
                        }
                      >
                        <FolderOpen size={16} />
                        选择 3D 背景图片
                      </Button>
                    )}
                  </div>
                </label>
              )}
            </section>
            <section className="panel settings-section has-surface">
              <PixelFrame />
              <h2>下载</h2>
              {toggle(
                "autoDownloadJava",
                "自动下载 Java",
                "启动游戏时没有兼容的 Java，按当前下载源策略自动安装并继续启动。",
              )}
              <div className="field">
                <label htmlFor="download-cache-dir">下载缓存文件夹</label>
                <div className="input-action cache-directory-actions">
                  <Input
                    id="download-cache-dir"
                    value={draft.downloadCacheDir || ""}
                    onChange={(e) => change("downloadCacheDir", e.target.value)}
                    onBlur={() => {
                      if (!absoluteSettingsPath(draft.downloadCacheDir))
                        app.reportError("下载缓存文件夹必须是绝对路径");
                    }}
                    placeholder={
                      app.data.defaultDownloadCacheDir ||
                      "默认：配置目录 / downloads / cache"
                    }
                  />
                  <Button
                    onClick={() =>
                      void app.run(async () => {
                        const path = await pick(true, undefined, {
                          title: "选择下载缓存文件夹",
                        });
                        if (path) change("downloadCacheDir", path);
                      })
                    }
                  >
                    <FolderOpen size={16} />
                    选择文件夹
                  </Button>
                  <button
                    type="button"
                    className="icon-button has-surface"
                    aria-label="打开下载缓存文件夹"
                    data-tooltip="打开下载缓存文件夹"
                    disabled={app.busy}
                    onClick={() =>
                      void app.run(() =>
                        api("downloads.cache.open", {
                          path: draft.downloadCacheDir,
                        }),
                      )
                    }
                  >
                    <PixelFrame />
                    <FolderOpen size={17} />
                  </button>
                </div>
              </div>
              <div className="form-grid download-options-grid">
                <div className="field">
                  <label htmlFor="download-source-strategy">下载源策略</label>
                  <Select
                    id="download-source-strategy"
                    aria-label="下载源策略"
                    value={downloadSource}
                    onValueChange={(value) =>
                      change(
                        "minecraftDownloadSource",
                        value as Settings["minecraftDownloadSource"],
                      )
                    }
                  >
                    <option value="auto">速度优先（推荐）</option>
                    <option value="official">官网优先</option>
                    <option value="bmclapi">镜像优先</option>
                  </Select>
                </div>
                <label className="field download-count-field">
                  同时下载数
                  <Input
                    type="number"
                    min={1}
                    max={32}
                    value={draft.downloadConcurrency}
                    onChange={(e) =>
                      change("downloadConcurrency", Number(e.target.value))
                    }
                    onBlur={() =>
                      change(
                        "downloadConcurrency",
                        Math.min(
                          32,
                          Math.max(
                            1,
                            Math.round(draft.downloadConcurrency) || 1,
                          ),
                        ),
                      )
                    }
                  />
                </label>
                <label className="field download-count-field">
                  同时连接数
                  <Input
                    type="number"
                    min={1}
                    max={32}
                    value={draft.downloadConnectionLimit ?? 16}
                    onChange={(e) =>
                      change("downloadConnectionLimit", Number(e.target.value))
                    }
                    onBlur={() =>
                      change(
                        "downloadConnectionLimit",
                        Math.min(
                          32,
                          Math.max(
                            1,
                            Math.round(draft.downloadConnectionLimit) || 1,
                          ),
                        ),
                      )
                    }
                  />
                </label>
                <label className="field download-task-display">
                  侧栏下载任务
                  <Select
                    aria-label="侧栏下载任务"
                    value={draft.downloadTaskDisplay || "always"}
                    onValueChange={(value) =>
                      change("downloadTaskDisplay", value)
                    }
                  >
                    <option value="active">下载时</option>
                    <option value="always">始终</option>
                    <option value="off">关闭</option>
                  </Select>
                </label>
              </div>
              <p className="muted">
                同时下载数限制文件数量；同时连接数限制所有下载请求。较大文件会自动使用多路连接。
              </p>
            </section>
            <LocalDataSettings />
            <NetworkProxyFields
              value={draft.networkProxy}
              onChange={(value) => change("networkProxy", value)}
            />
            <section className="panel settings-section has-surface">
              <PixelFrame />
              <div className="setting-row setting-row-compact">
                <div>
                  <strong>新手引导</strong>
                  <p>跟随指引认识登录、游戏目录、Java 和启动入口。</p>
                </div>
                <Button onClick={onboarding.start}>重新查看引导</Button>
              </div>
            </section>
          </div>
        )}
        {tab === "about" && (
          <About
            updateCheck={updateCheck}
            autoUpdate={draft.autoUpdate ?? false}
            onAutoUpdateToggle={() =>
              setDraft((current) => ({
                ...current,
                autoUpdate: !current.autoUpdate,
              }))
            }
          />
        )}
      </TabPanel>
    </div>
  );
}
