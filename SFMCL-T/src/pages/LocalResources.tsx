import { useSessionState } from "../windowSession";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { HTMLAttributes, PointerEvent } from "react";
import {
  AlertTriangle,
  Archive,
  Package,
  Box,
  Check,
  CirclePause,
  Folder,
  FolderOpen,
  Globe,
  HardDrive,
  Images,
  Layers,
  Power,
  RefreshCw,
  Save,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import { SearchField, Select } from "../controls";
import {
  Badge,
  Button,
  Empty,
  ErrorBanner,
  Modal,
  PixelFrame,
  ResourceImage,
  TabList,
  TabPanel,
} from "../components";
import { api, confirmAction, saveFile } from "../api";
import {
  directoryBasename,
  filePathKey,
  minecraftDirectoryPath,
} from "../gameDirectories";
import { useApp } from "../store";
import type { LocalResource, Project, Version } from "../types";
import {
  localResourceSearchText,
  localResourceTitle,
  resourceName,
} from "../resourceNames";
import { MinecraftText } from "../MinecraftText";
import { useKeepPageMounted, usePageActive } from "../PageActivity";
import { useWindowVisible } from "../windowActivity";
import { VirtualList } from "../VirtualList";
import { useTaskSelector } from "../tasks";
import { useTabContentTransition } from "../useTabContentTransition";
import { LoadingState } from "../LoadingState";
import { WorldBackups } from "./WorldBackups";
import { WorldDatapacks } from "./WorldDatapacks";
import { LocalResourcePage } from "./LocalResourcePage";
import { ScreenshotViewer } from "./ScreenshotViewer";
import {
  isLocalResourceDirectory,
  localResourceSize,
  openLocalResource,
} from "../localResources";

const kinds = [
  { value: "mod", label: "模组", icon: <Box size={16} />, folder: "mods" },
  {
    value: "resourcepack",
    label: "材质包",
    icon: <Layers size={16} />,
    folder: "resourcepacks",
  },
  {
    value: "shader",
    label: "光影",
    icon: <Sun size={16} />,
    folder: "shaderpacks",
  },
  {
    value: "world",
    label: "存档",
    icon: <Globe size={16} />,
    folder: "saves",
  },
  {
    value: "screenshot",
    label: "截图",
    icon: <Images size={16} />,
    folder: "screenshots",
  },
];
const modPageSize = 20;
type ListedResource = LocalResource & {
  listKey: string;
  sizePending?: boolean;
};
type ModBatchAction = "enable" | "disable" | "delete";
type ModBatchResult = {
  path: string;
  renamedTo: string | null;
  error: string | null;
};
const batchLabels = { enable: "启用", disable: "禁用", delete: "删除" };
const modHoldDuration = 500;

export function LocalResources({
  version,
  onVersionChange,
}: {
  version: Version;
  onVersionChange: (version: Version) => void;
}) {
  const app = useApp();
  const pageActive = usePageActive();
  const resource =
    app.route.detail?.kind === "resources"
      ? app.route.detail.resource
      : undefined;
  const requestedKind =
    app.route.detail?.kind === "resources"
      ? app.route.detail.resourceKind
      : undefined;
  const listOnlyKind =
    resource?.kind === "shader" || resource?.kind === "resourcepack"
      ? resource.kind
      : undefined;
  const screenshotDetail =
    resource?.kind === "screenshot" ? resource : undefined;
  const detail = listOnlyKind || screenshotDetail ? undefined : resource;
  const [kind, setKind] = useSessionState(
    "LocalResources.kind",
    requestedKind ?? listOnlyKind ?? "mod",
  );
  const tabContent = useTabContentTransition(
    kinds.findIndex((item) => item.value === kind),
    !detail,
  );
  const [query, setQuery] = useSessionState("LocalResources.query", "");
  const [modPage, setModPage] = useSessionState("LocalResources.modPage", 0);
  const [resources, setResources] = useState<Record<string, ListedResource[]>>(
    {},
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const [selectedMods, setSelectedMods] = useState<Set<string>>(
    () => new Set(),
  );
  const [batchPending, setBatchPending] = useState(false);
  const [screenshotViewerPath, setScreenshotViewerPath] = useState<
    string | null
  >(null);
  useKeepPageMounted(batchPending);
  const [lastBatchSelection, setLastBatchSelection] = useState<{
    count: number;
    enabled: number;
    disabled: number;
  } | null>(null);
  const batchInFlight = useRef(false);
  const press = useRef<{
    timer: number;
    pointer: number;
    x: number;
    y: number;
  } | null>(null);
  const consumedClick = useRef<string | null>(null);
  const batchToolbar = useRef<HTMLDivElement>(null);
  const rootElement = useRef<HTMLElement>(null);
  const previousDetail = useRef(detail);
  const returnPosition = useRef<{
    scrollTop: number;
    trigger: HTMLButtonElement;
  } | null>(null);
  const channelReturn = useRef<{
    scrollTop: number;
    trigger: HTMLButtonElement;
  } | null>(null);
  const isolation = version.isolation ?? app.data.settings.isolation;
  const root = isolation
    ? version.path
    : minecraftDirectoryPath(
        version.directory ?? app.data.settings.activeDir,
        app.data.settings.gameDirs,
      );
  const selectedKind = kinds.find((item) => item.value === kind)!;
  const modsPrefix = filePathKey(root).replace(/\/$/, "") + "/mods/";
  const lastUpdate = useTaskSelector(
    (tasks) =>
      tasks.jobs.find(
        (job) =>
          job.status === "completed" &&
          job.modUpdatePath &&
          filePathKey(job.modUpdatePath).startsWith(modsPrefix),
      )?.id,
  );
  const folder = `${root}/${selectedKind.folder}`;
  const targetKey = JSON.stringify([version.id, root, version.directory]);
  const currentTarget = useRef(targetKey);
  const selectingMods =
    pageActive &&
    kind === "mod" &&
    !detail &&
    !loading &&
    selectedMods.size > 0;
  const selectedItems = (resources.mod || []).filter((item) =>
    selectedMods.has(item.path),
  );
  const enabledCount = selectedItems.filter((item) => !item.disabled).length;
  const disabledCount = selectedItems.length - enabledCount;
  const selectedCount = selectedMods.size;
  const toolbarSelection = selectingMods
    ? { count: selectedCount, enabled: enabledCount, disabled: disabledCount }
    : lastBatchSelection;
  const compact =
    kind === "resourcepack" || kind === "world" || kind === "screenshot";
  const refresh = () => setRevision((current) => current + 1);

  function cancelPress(pointer?: number) {
    const active = press.current;
    if (!active || (pointer !== undefined && active.pointer !== pointer))
      return;
    window.clearTimeout(active.timer);
    press.current = null;
  }

  useLayoutEffect(() => {
    currentTarget.current = targetKey;
    setSelectedMods((current) => (current.size ? new Set() : current));
    consumedClick.current = null;
    return () => cancelPress();
  }, [targetKey, kind, pageActive, detail?.path, revision, lastUpdate]);

  useLayoutEffect(() => {
    if (selectingMods) {
      setLastBatchSelection({
        count: selectedCount,
        enabled: enabledCount,
        disabled: disabledCount,
      });
      return;
    }
    const toolbar = batchToolbar.current;
    if (!toolbar) return;

    // Keep the outgoing controls until their transition ends or is cancelled.
    let exiting = true;
    void Promise.allSettled(
      toolbar.getAnimations().map((animation) => animation.finished),
    ).then(() => {
      if (exiting) setLastBatchSelection(null);
    });
    return () => {
      exiting = false;
    };
  }, [selectingMods, selectedCount, enabledCount, disabledCount]);

  function changeModSelection(path: string) {
    setSelectedMods((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  function startModPress(
    event: PointerEvent<HTMLElement>,
    item: ListedResource,
  ) {
    if (!event.isPrimary || event.button !== 0) return;
    cancelPress();
    consumedClick.current = null;
    if (selectingMods || app.busy || batchInFlight.current) return;
    const row = event.currentTarget;
    press.current = {
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      timer: window.setTimeout(() => {
        press.current = null;
        consumedClick.current = item.path;
        row.querySelector<HTMLButtonElement>(".local-resource-title")?.focus({
          preventScroll: true,
        });
        setSelectedMods(new Set([item.path]));
      }, modHoldDuration),
    };
  }

  function clearModSelection() {
    if (batchToolbar.current?.contains(document.activeElement)) {
      const list = rootElement.current;
      const row =
        list?.querySelector<HTMLButtonElement>(
          "[data-selected='true'] .local-resource-title",
        ) ??
        list?.querySelector<HTMLButtonElement>(
          ".local-mod-row .local-resource-title",
        );
      row?.focus({ preventScroll: true });
    }
    setSelectedMods(new Set());
  }

  function modRowEvents(item: ListedResource): HTMLAttributes<HTMLElement> {
    const stopPress = (event: PointerEvent<HTMLElement>) =>
      cancelPress(event.pointerId);
    return {
      onPointerDown: (event) => startModPress(event, item),
      onPointerMove: (event) => {
        const active = press.current;
        if (
          active?.pointer === event.pointerId &&
          Math.hypot(event.clientX - active.x, event.clientY - active.y) > 8
        )
          stopPress(event);
      },
      onPointerUp: stopPress,
      onPointerCancel: stopPress,
      onPointerLeave: stopPress,
      onContextMenu: (event) => {
        if (press.current || consumedClick.current === item.path)
          event.preventDefault();
      },
      onDragStart: (event) => event.preventDefault(),
      onClickCapture: (event) => {
        const held = event.detail > 0 && consumedClick.current === item.path;
        if (!held && !selectingMods) return;
        event.preventDefault();
        event.stopPropagation();
        if (held) consumedClick.current = null;
        else if (!batchInFlight.current && !app.busy)
          changeModSelection(item.path);
      },
    };
  }

  async function runModBatch(action: ModBatchAction) {
    if (batchInFlight.current || app.busy) return;
    const targets = selectedItems.filter(
      (item) => action === "delete" || item.disabled === (action === "enable"),
    );
    if (!targets.length) return;
    batchInFlight.current = true;
    setBatchPending(true);
    try {
      if (
        action === "delete" &&
        !(await confirmAction(
          `永久删除所选的 ${targets.length} 个模组？${isolation ? "" : "此操作也会影响共用该模组目录的游戏版本。"}`,
        ))
      )
        return;
      const results = await app.run(() =>
        api<ModBatchResult[]>("resources.batchMods", {
          versionId: version.id,
          directory: version.directory,
          action,
          paths: targets.map((item) => item.path),
        }),
      );
      if (!results || currentTarget.current !== targetKey) return;
      const byPath = new Map(results.map((result) => [result.path, result]));
      setResources((current) => ({
        ...current,
        mod: (current.mod || []).flatMap((item) => {
          const result = byPath.get(item.path);
          if (!result || result.error) return [item];
          if (action === "delete") return [];
          return [
            {
              ...item,
              path: result.renamedTo ?? item.path,
              disabled: action === "disable",
            },
          ];
        }),
      }));
      const failed = results.filter((result) => result.error);
      const succeeded = results.length - failed.length;
      if (failed.length) {
        const failedPaths = new Set(failed.map((result) => result.path));
        setSelectedMods(
          (current) =>
            new Set([...current].filter((path) => failedPaths.has(path))),
        );
        app.reportError(
          [
            `${batchLabels[action]}完成 ${succeeded} 个，失败 ${failed.length} 个。`,
            ...failed.map(
              (result) =>
                `${result.path.split(/[/\\]/).at(-1)}：${result.error}`,
            ),
          ].join("\n"),
        );
      } else {
        clearModSelection();
        app.notify(`已${batchLabels[action]} ${succeeded} 个模组`);
      }
    } finally {
      batchInFlight.current = false;
      setBatchPending(false);
    }
  }

  const openDetail = (resource: LocalResource, trigger: HTMLButtonElement) => {
    returnPosition.current = {
      scrollTop:
        rootElement.current?.closest<HTMLElement>(".page")?.scrollTop ?? 0,
      trigger,
    };
    app.clearError();
    app.navigate({
      page: "versions",
      detail: { kind: "resources", version, resource },
    });
  };
  const openModProject = (project: Project, trigger: HTMLButtonElement) => {
    channelReturn.current = {
      scrollTop:
        rootElement.current?.closest<HTMLElement>(".page")?.scrollTop ?? 0,
      trigger,
    };
    app.navigate({
      page: "resources",
      tab: "mod",
      returnTo: {
        page: "versions",
        detail: { kind: "resources", version, resource: detail },
      },
      resource: {
        kind: "project",
        project,
        initialTab: "description",
        gameVersion: version.version,
        loader: version.loader,
      },
    });
  };
  const [worldDrawer, setWorldDrawer] = useState<{
    panel: "backups" | "datapacks";
    item: LocalResource;
  }>();
  const worldId = worldDrawer && directoryBasename(worldDrawer.item.path);
  const worldTarget = worldId && {
    directory: version.directory ?? app.data.settings.activeDir,
    versionId: version.id,
    worldId,
  };
  const browseDatapacks = (trigger: HTMLButtonElement) => {
    if (!worldTarget) return;
    channelReturn.current = {
      scrollTop:
        rootElement.current?.closest<HTMLElement>(".page")?.scrollTop ?? 0,
      trigger,
    };
    app.navigate({
      page: "resources",
      tab: "datapack",
      returnTo: {
        page: "versions",
        detail: { kind: "resources", version },
      },
      datapackTarget: { version, target: worldTarget },
    });
  };
  useLayoutEffect(() => {
    if (!pageActive || !channelReturn.current) return;
    const saved = channelReturn.current;
    const page = rootElement.current?.closest<HTMLElement>(".page");
    if (page) page.scrollTop = saved.scrollTop;
    if (saved.trigger.isConnected) saved.trigger.focus({ preventScroll: true });
    channelReturn.current = null;
  }, [pageActive]);
  useLayoutEffect(() => {
    if (!screenshotDetail) return;
    setKind("screenshot");
    setQuery("");
    app.navigate({
      page: "versions",
      detail: { kind: "resources", version, resourceKind: "screenshot" },
    });
  }, [screenshotDetail?.path, version, app.navigate]);
  useLayoutEffect(() => {
    if (!listOnlyKind && !requestedKind) return;
    setKind(requestedKind ?? listOnlyKind!);
    setQuery("");
    app.navigate({
      page: "versions",
      detail: { kind: "resources", version },
    });
  }, [listOnlyKind, requestedKind, version, app.navigate]);
  useLayoutEffect(() => {
    const page = rootElement.current?.closest<HTMLElement>(".page");
    if (detail && page) page.scrollTop = 0;
    else if (previousDetail.current && page) {
      const saved = returnPosition.current;
      page.scrollTop = saved?.scrollTop ?? 0;
      if (saved?.trigger.isConnected)
        saved.trigger.focus({ preventScroll: true });
      app.clearError();
      returnPosition.current = null;
    }
    previousDetail.current = detail;
  }, [detail]);

  const visible = useWindowVisible();
  const scan = useRef<{ enabled: boolean; resume?: () => void }>({
    enabled: false,
  });
  useLayoutEffect(() => {
    scan.current.enabled = pageActive && visible;
    if (scan.current.enabled) scan.current.resume?.();
  }, [pageActive, visible]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setResources({});
    setErrors({});
    void Promise.allSettled(
      kinds.map((item) =>
        api<LocalResource[]>("resources.local", {
          kind: item.value,
          versionId: version.id,
          directory: version.directory,
        }),
      ),
    ).then((results) => {
      if (!active) return;
      const next: Record<string, ListedResource[]> = {};
      const failures: Record<string, string> = {};
      results.forEach((result, index) => {
        if (result.status === "fulfilled")
          next[kinds[index].value] = result.value.map((resource) => ({
            ...resource,
            listKey: resource.path,
            sizePending:
              resource.entryType === "resourceDirectory" &&
              resource.size === null,
          }));
        else failures[kinds[index].value] = String(result.reason);
      });
      setResources(next);
      setErrors(failures);
      setLoading(false);
      const pending = Object.values(next)
        .flat()
        .filter((item) => item.sizePending);
      // Finish in-flight directory reads, but only start new ones while
      // visible. Keep the remaining queue and the two-reader limit on resume.
      if (!pending.length) return;
      let running = 0;
      const measure = async (item: ListedResource) => {
        const size = await api<number>("resources.localSize", {
          kind: item.kind,
          path: item.path,
          versionId: version.id,
          directory: version.directory,
        }).catch(() => null);
        if (!active) return;
        setResources((current) => ({
          ...current,
          [item.kind]: (current[item.kind] || []).map((resource) =>
            resource.path === item.path
              ? { ...resource, size, sizePending: false }
              : resource,
          ),
        }));
        running--;
        resume();
      };
      function resume() {
        while (scan.current.enabled && running < 2 && pending.length) {
          running++;
          void measure(pending.shift()!);
        }
        if (!pending.length) scan.current.resume = undefined;
      }
      scan.current.resume = resume;
      resume();
    });
    return () => {
      active = false;
      scan.current.resume = undefined;
    };
  }, [version.id, version.directory, root, revision, lastUpdate]);
  const items = (resources[kind] || []).filter((item) =>
    (kind === "shader"
      ? `${item.name} ${localResourceTitle(item)}`
      : localResourceSearchText(item)
    )
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  const modPages = Math.max(1, Math.ceil(items.length / modPageSize));
  const currentModPage = Math.min(modPage, modPages - 1);
  const visibleItems =
    kind === "mod"
      ? items.slice(
          currentModPage * modPageSize,
          (currentModPage + 1) * modPageSize,
        )
      : items;
  const screenshotItems = resources.screenshot || [];
  const screenshotViewerItems = kind === "screenshot" ? items : screenshotItems;
  const screenshotViewerIndex = screenshotViewerPath
    ? screenshotViewerItems.findIndex(
        (item) => item.path === screenshotViewerPath,
      )
    : -1;
  const screenshotViewerItem =
    screenshotViewerIndex >= 0 ? screenshotItems[screenshotViewerIndex] : null;
  useEffect(() => {
    if (kind === "mod" && !loading && !errors[kind]) setModPage(currentModPage);
  }, [kind, loading, errors, currentModPage]);
  const searchResources = (value: string) => {
    setQuery(value);
    setModPage(0);
  };
  const goToModPage = (value: number) => {
    setModPage(Math.max(0, Math.min(value, modPages - 1)));
    const page = rootElement.current?.closest<HTMLElement>(".page");
    if (page) page.scrollTop = 0;
  };

  return (
    <section
      ref={rootElement}
      className="local-resources"
      aria-label="本地资源"
      onKeyDown={(event) => {
        if (
          event.defaultPrevented ||
          event.key !== "Escape" ||
          !selectingMods ||
          batchInFlight.current
        )
          return;
        event.preventDefault();
        clearModSelection();
      }}
    >
      <div
        hidden={!!detail}
        className={toolbarSelection ? "local-mod-batch-mode" : undefined}
      >
        <header className="local-resources-header">
          <Select
            className="local-version-select"
            aria-label="查看资源的游戏版本"
            value={version.id}
            onValueChange={(id) => {
              const next = app.versions.find((item) => item.id === id);
              if (next) onVersionChange(next);
            }}
          >
            {app.versions.map((item) => (
              <option key={item.id} value={item.id}>
                {item.id}
              </option>
            ))}
          </Select>
          <Badge
            className={`local-isolation-tag ${isolation ? "completed" : "failed"}`}
            role="status"
            aria-label={`版本隔离${isolation ? "已开启" : "未开启"}`}
          >
            <span>版本隔离</span>
            {isolation ? (
              <Check size={14} strokeWidth={2.5} aria-hidden="true" />
            ) : (
              <X size={14} strokeWidth={2.5} aria-hidden="true" />
            )}
          </Badge>
        </header>
        <div className="local-resources-toolbar">
          <TabList
            id="version-resources"
            label="本地资源类型"
            value={kind}
            onValueChange={setKind}
            items={kinds.map((item) => ({
              ...item,
              count: resources[item.value]?.length,
            }))}
          />
          <div className="local-resources-controls">
            <SearchField
              label="搜索本地资源"
              placeholder="搜索本地资源…"
              value={query}
              onValueChange={searchResources}
            />
            <Button
              aria-label="打开目录"
              data-tooltip="打开目录"
              onClick={() =>
                void app.run(() => api("path.open", { path: folder }))
              }
            >
              <FolderOpen size={17} />
            </Button>
            <Button
              aria-label="刷新"
              data-tooltip="刷新"
              disabled={loading || app.busy}
              onClick={refresh}
            >
              <RefreshCw size={17} />
            </Button>
          </div>
        </div>
        <TabPanel ref={tabContent} id="version-resources" value={kind}>
          <ErrorBanner message={loading ? "" : errors[kind] || ""}>
            <Button onClick={refresh}>重试</Button>
          </ErrorBanner>
          <LoadingState
            loading={loading}
            label={`正在读取${selectedKind.label}…`}
          >
            {errors[kind] ? null : items.length ? (
              <>
                <VirtualList
                  className={`resource-list ${kind === "screenshot" ? "local-screenshot-list" : ""}`}
                  items={visibleItems}
                  getKey={(item) => item.listKey}
                  estimateSize={kind === "screenshot" ? 250 : compact ? 72 : 98}
                >
                  {(item) => (
                    <article
                      className={`catalog-project has-surface resource-row local ${compact ? "local-compact-row" : ""} ${kind === "screenshot" ? "local-screenshot-row" : ""} ${kind === "mod" ? "local-mod-row" : ""} ${kind === "shader" ? "local-shader-row" : item.disabled ? "disabled-resource" : ""}`}
                      key={item.listKey}
                      data-kind={kind}
                      data-selected={
                        selectingMods ? selectedMods.has(item.path) : undefined
                      }
                      {...(kind === "mod" ? modRowEvents(item) : {})}
                    >
                      <PixelFrame />
                      {kind === "screenshot" ? (
                        <>
                          <button
                            type="button"
                            className="screenshot-card-open"
                            aria-label={`${item.name} 预览`}
                            onClick={() => setScreenshotViewerPath(item.path)}
                          >
                            <span className="screenshot-card-name">
                              {item.name}
                            </span>
                            <span className="screenshot-card-image">
                              <ResourceImage
                                path={item.icon}
                                alt={item.name}
                                maxDimension={1280}
                              />
                            </span>
                          </button>
                          <div className="screenshot-card-footer">
                            <div className="screenshot-card-meta">
                              <time
                                dateTime={new Date(
                                  Number(item.details.modifiedAt),
                                ).toISOString()}
                              >
                                {new Date(
                                  Number(item.details.modifiedAt),
                                ).toLocaleString()}
                              </time>
                              <span className="local-resource-size">
                                <HardDrive size={13} aria-hidden="true" />
                                {localResourceSize(item)}
                              </span>
                            </div>
                            <div className="row-actions local-resource-actions">
                              <Button
                                disabled={app.busy}
                                aria-label={`另存为 ${item.name}`}
                                data-tooltip="另存为"
                                onClick={() =>
                                  void app.run(async () => {
                                    const extension =
                                      item.name
                                        .split(".")
                                        .at(-1)
                                        ?.toLowerCase() || "png";
                                    const destination = await saveFile({
                                      title: "另存为截图",
                                      defaultPath: item.name,
                                      filterName: "截图",
                                      extensions: [extension],
                                    });
                                    if (!destination) return;
                                    await api("resources.saveScreenshot", {
                                      versionId: version.id,
                                      directory: version.directory,
                                      path: item.path,
                                      destination,
                                    });
                                  }, "截图已另存为")
                                }
                              >
                                <Save size={17} />
                              </Button>
                              <Button
                                aria-label={`打开 ${item.name} 所在目录`}
                                data-tooltip="打开所在目录"
                                onClick={() =>
                                  void app.run(() => openLocalResource(item))
                                }
                              >
                                <FolderOpen size={17} />
                              </Button>
                              <Button
                                danger
                                disabled={app.busy}
                                aria-label={`删除 ${item.name}`}
                                data-tooltip="删除截图"
                                onClick={async () => {
                                  if (
                                    !(await confirmAction(
                                      `永久删除截图「${item.name}」？`,
                                    ))
                                  )
                                    return;
                                  await app.run(async () => {
                                    await api("resources.deleteScreenshot", {
                                      versionId: version.id,
                                      directory: version.directory,
                                      path: item.path,
                                    });
                                    refresh();
                                  }, "截图已删除");
                                }}
                              >
                                <Trash2 size={17} />
                              </Button>
                            </div>
                          </div>
                        </>
                      ) : kind === "shader" ? (
                        <div className="catalog-project-info local-shader-info">
                          {item.entryType === "directory" ? (
                            <Folder
                              size={20}
                              className="local-shader-symbol"
                              aria-hidden="true"
                            />
                          ) : (
                            <Sun
                              size={20}
                              className="local-shader-symbol"
                              aria-hidden="true"
                            />
                          )}
                          <div className="local-shader-copy">
                            <div className="local-shader-name">
                              <h3
                                aria-label={localResourceTitle(item)}
                                data-tooltip={localResourceTitle(item)}
                              >
                                <MinecraftText text={item.name} />
                              </h3>
                              {isLocalResourceDirectory(item) && (
                                <Badge>文件夹</Badge>
                              )}
                            </div>
                            <span className="local-resource-size">
                              {item.entryType === "directory"
                                ? "普通文件夹"
                                : localResourceSize(item)}
                            </span>
                          </div>
                        </div>
                      ) : kind === "resourcepack" ? (
                        <div className="catalog-project-info local-resource-title">
                          <LocalResourceInfo item={item} compact={compact} />
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="catalog-project-info local-resource-title"
                          aria-label={
                            selectingMods
                              ? localResourceTitle(item)
                              : `${localResourceTitle(item)} 详情`
                          }
                          aria-pressed={
                            selectingMods
                              ? selectedMods.has(item.path)
                              : undefined
                          }
                          aria-keyshortcuts={
                            kind === "mod" && !selectingMods
                              ? "Shift+Space"
                              : undefined
                          }
                          data-tooltip={
                            kind === "mod" && !selectingMods
                              ? "长按进入多选"
                              : undefined
                          }
                          onKeyDown={
                            kind === "mod"
                              ? (event) => {
                                  if (
                                    !event.shiftKey ||
                                    event.code !== "Space" ||
                                    selectingMods ||
                                    app.busy
                                  )
                                    return;
                                  event.preventDefault();
                                  if (!event.repeat)
                                    changeModSelection(item.path);
                                }
                              : undefined
                          }
                          onClick={(event) =>
                            openDetail(item, event.currentTarget)
                          }
                        >
                          <LocalResourceInfo item={item} compact={compact} />
                        </button>
                      )}
                      {kind !== "screenshot" && (
                        <div className="row-actions local-resource-actions">
                          {kind === "world" && (
                            <>
                              <Button
                                aria-label={`存档备份 ${localResourceTitle(item)}`}
                                data-tooltip="存档备份"
                                aria-haspopup="dialog"
                                onClick={() =>
                                  setWorldDrawer({ panel: "backups", item })
                                }
                              >
                                <Archive size={17} />
                              </Button>
                              <Button
                                aria-label={`数据包 ${localResourceTitle(item)}`}
                                data-tooltip="数据包"
                                aria-haspopup="dialog"
                                onClick={() =>
                                  setWorldDrawer({ panel: "datapacks", item })
                                }
                              >
                                <Package size={17} />
                              </Button>
                            </>
                          )}
                          <Button
                            aria-label={`打开 ${localResourceTitle(item)} 所在目录`}
                            data-tooltip="打开所在目录"
                            inert={selectingMods}
                            onClick={() =>
                              void app.run(() => openLocalResource(item))
                            }
                          >
                            <FolderOpen size={17} />
                          </Button>
                          {kind === "mod" && (
                            <Button
                              disabled={app.busy}
                              inert={selectingMods}
                              aria-label={`${item.disabled ? "启用" : "禁用"} ${resourceName(item.name, item.localizedName)}`}
                              data-tooltip={
                                item.disabled ? "启用模组" : "禁用模组"
                              }
                              onClick={() =>
                                void app.run(async () => {
                                  const disabled = !item.disabled;
                                  const path = await api<string>(
                                    "resources.toggle",
                                    {
                                      versionId: version.id,
                                      directory: version.directory,
                                      path: item.path,
                                      disabled,
                                    },
                                  );
                                  setResources((current) => ({
                                    ...current,
                                    mod: (current.mod || []).map((resource) =>
                                      resource.path === item.path
                                        ? { ...resource, path, disabled }
                                        : resource,
                                    ),
                                  }));
                                })
                              }
                            >
                              <Power size={17} />
                            </Button>
                          )}
                          {kind === "resourcepack" &&
                            item.entryType !== "directory" && (
                              <Button
                                danger
                                disabled={app.busy}
                                aria-label={`删除 ${localResourceTitle(item)}`}
                                data-tooltip="删除材质包"
                                onClick={async () => {
                                  if (
                                    await confirmAction(
                                      `删除材质包 ${localResourceTitle(item)}？${isLocalResourceDirectory(item) ? "将删除该文件夹及其全部内容。" : ""}`,
                                    )
                                  )
                                    await app.run(async () => {
                                      await api("resources.deletePack", {
                                        versionId: version.id,
                                        directory: version.directory,
                                        path: item.path,
                                      });
                                      refresh();
                                    });
                                }}
                              >
                                <Trash2 size={17} />
                              </Button>
                            )}
                          {kind === "mod" && item.entryType !== "directory" && (
                            <span className="local-resource-size">
                              <HardDrive size={13} aria-hidden="true" />
                              {localResourceSize(item)}
                            </span>
                          )}
                        </div>
                      )}
                    </article>
                  )}
                </VirtualList>
                {kind === "mod" && (
                  <nav
                    className="pagination catalog-pagination local-mod-pagination"
                    aria-label="本地模组分页"
                  >
                    <Button
                      disabled={currentModPage === 0}
                      onClick={() => goToModPage(currentModPage - 1)}
                    >
                      上一页
                    </Button>
                    <span
                      className="page-indicator catalog-page-indicator has-surface"
                      role="status"
                      aria-atomic="true"
                    >
                      <PixelFrame />
                      <span className="page-indicator-text">
                        第 {currentModPage + 1} / {modPages} 页
                      </span>
                    </span>
                    <Button
                      disabled={currentModPage + 1 >= modPages}
                      onClick={() => goToModPage(currentModPage + 1)}
                    >
                      下一页
                    </Button>
                  </nav>
                )}
              </>
            ) : (
              <section className="panel has-surface">
                <PixelFrame />
                <Empty
                  title={query ? "没有找到匹配资源" : "这里还没有资源"}
                  description={
                    query
                      ? "试试其他名称，或清空搜索条件。"
                      : kind === "screenshot"
                        ? "在游戏中按 F2 截图，随后刷新此页。"
                        : "把资源放入对应目录，或从资源中心安装。"
                  }
                  action={
                    query ? (
                      <Button onClick={() => searchResources("")}>
                        清空搜索
                      </Button>
                    ) : kind === "screenshot" || kind === "world" ? (
                      <Button
                        onClick={() =>
                          void app.run(() => api("path.open", { path: folder }))
                        }
                      >
                        打开目录
                      </Button>
                    ) : (
                      <Button
                        onClick={() =>
                          app.openResources(
                            kind === "resourcepack" || kind === "shader"
                              ? kind
                              : "mod",
                          )
                        }
                      >
                        浏览资源中心
                      </Button>
                    )
                  }
                />
              </section>
            )}
          </LoadingState>
        </TabPanel>
        {toolbarSelection && (
          <div
            ref={batchToolbar}
            className="local-mod-batch-toolbar panel has-surface"
            role="group"
            aria-label="模组批量操作"
            aria-busy={batchPending}
            data-open={selectingMods}
            inert={!selectingMods}
            aria-hidden={!selectingMods || undefined}
          >
            <PixelFrame />
            <span role="status">已选 {toolbarSelection.count} 项</span>
            {!!toolbarSelection.disabled && (
              <button
                type="button"
                className="icon-button"
                aria-label="启用"
                disabled={batchPending || app.busy}
                data-tooltip={`启用 ${toolbarSelection.disabled} 个已选模组`}
                onClick={() => void runModBatch("enable")}
              >
                <CirclePause size={16} aria-hidden="true" />
              </button>
            )}
            {!!toolbarSelection.enabled && (
              <button
                type="button"
                className="icon-button"
                aria-label="禁用"
                disabled={batchPending || app.busy}
                data-tooltip={`禁用 ${toolbarSelection.enabled} 个已选模组`}
                onClick={() => void runModBatch("disable")}
              >
                <Power size={16} aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              className="icon-button danger-text"
              aria-label="删除"
              data-tooltip="删除所选模组"
              disabled={batchPending || app.busy}
              onClick={() => void runModBatch("delete")}
            >
              <Trash2 size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label="退出多选"
              data-tooltip="退出多选"
              disabled={batchPending}
              onClick={clearModSelection}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
      {worldDrawer && worldTarget && (
        <Modal
          variant="drawer"
          title={worldDrawer.panel === "backups" ? "存档备份" : "数据包"}
          subtitle={localResourceTitle(worldDrawer.item)}
          onClose={() => setWorldDrawer(undefined)}
        >
          {worldDrawer.panel === "backups" ? (
            <WorldBackups target={worldTarget} onRefresh={refresh} />
          ) : (
            <WorldDatapacks
              target={worldTarget}
              worldPath={worldDrawer.item.path}
              onBrowse={browseDatapacks}
            />
          )}
        </Modal>
      )}
      {detail && (
        <LocalResourcePage
          key={JSON.stringify([
            version.id,
            root,
            version.version,
            version.loader,
            detail.path,
          ])}
          item={
            resources[detail.kind]?.find((item) => item.path === detail.path) ??
            detail
          }
          version={version}
          onOpenModProject={openModProject}
        />
      )}
      {screenshotViewerItem && !detail && (
        <ScreenshotViewer
          item={screenshotViewerItem}
          previous={screenshotViewerItems[screenshotViewerIndex - 1]}
          next={screenshotViewerItems[screenshotViewerIndex + 1]}
          onNavigate={setScreenshotViewerPath}
          onClose={() => setScreenshotViewerPath(null)}
        />
      )}
    </section>
  );
}

function LocalResourceInfo({
  item,
  compact,
}: {
  item: ListedResource;
  compact: boolean;
}) {
  return (
    <>
      {isLocalResourceDirectory(item) && !item.icon ? (
        <div className="resource-icon local-directory-icon" aria-hidden="true">
          <Folder size={24} />
        </div>
      ) : (
        <ResourceImage path={item.icon} alt="" />
      )}
      <div className="catalog-project-copy">
        <div className="catalog-project-title">
          <h3
            aria-label={
              item.kind === "mod" ? undefined : localResourceTitle(item)
            }
            data-tooltip={compact ? localResourceTitle(item) : undefined}
          >
            {item.kind === "mod" ? (
              resourceName(item.name, item.localizedName)
            ) : (
              <MinecraftText
                text={resourceName(item.name, item.localizedName)}
              />
            )}
          </h3>
          {isLocalResourceDirectory(item) && <Badge>文件夹</Badge>}
          {item.authors && (
            <span data-tooltip={compact ? item.authors : undefined}>
              {item.authors}
            </span>
          )}
        </div>
        <p data-tooltip={compact ? item.description : undefined}>
          {item.entryType === "directory"
            ? "普通文件夹"
            : item.kind === "screenshot"
              ? new Date(Number(item.details.modifiedAt)).toLocaleString()
              : item.description ||
                (item.kind === "resourcepack"
                  ? "暂无说明"
                  : "点击查看详细信息")}
        </p>
        {(item.version || item.disabled || item.entryType !== "directory") && (
          <div className="catalog-project-meta local-resource-meta">
            <div className="catalog-tags">
              {item.version && (
                <Badge data-tooltip={compact ? item.version : undefined}>
                  {item.version}
                </Badge>
              )}
              {(item.kind === "mod" || item.disabled) && (
                <span
                  className="local-resource-status-slot"
                  data-disabled={item.disabled}
                  aria-hidden={!item.disabled}
                >
                  <span className="local-resource-status-clip">
                    <Badge className="paused local-resource-status">
                      <CirclePause size={12} aria-hidden="true" />
                      已禁用
                    </Badge>
                  </span>
                </span>
              )}
            </div>
            {item.kind !== "mod" && item.entryType !== "directory" && (
              <span className="local-resource-size">
                <HardDrive size={13} aria-hidden="true" />
                {localResourceSize(item)}
              </span>
            )}
          </div>
        )}
        {item.error && (
          <span className="local-resource-error danger-text">
            <AlertTriangle size={13} aria-hidden="true" />
            {item.error}
          </span>
        )}
      </div>
    </>
  );
}
