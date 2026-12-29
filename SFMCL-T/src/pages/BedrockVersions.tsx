import { useState, type RefObject } from "react";
import { BedrockDisplayDialog } from "./BedrockDisplayDialog";
import { type Installation } from "./bedrock";
import { LoaderCircle, MoreHorizontal, Play, RefreshCw } from "lucide-react";
import { api, confirmAction } from "../api";
import { Badge, Button, Empty, PixelFrame, ResourceImage } from "../components";
import { SearchField, Select } from "../controls";
import { useSessionState } from "../windowSession";
import { useApp } from "../store";
import type { BedrockBuild } from "../types";
import { LoadingState } from "../LoadingState";
import { CatalogView, type ResourceView } from "./CatalogView";
import { bedrockIcon, channels, useBedrockInstalled } from "./bedrock";

async function launchBedrock(build: BedrockBuild) {
  const result = await api<{ licenseError: string } | null>("bedrock.launch", {
    id: build.id,
  });
  if (!result?.licenseError) return;

  const product =
    build.channel === "preview" ? "Minecraft Preview" : "Minecraft for Windows";
  const openStore = await confirmAction(
    `Windows 无法验证 ${product} ${build.version} 的许可证（${result.licenseError}）。\n\n请在微软商店登录拥有游戏的账号，确认已获取 ${product}，再回来重试。若要保留当前版本，请勿点击“更新”。`,
    { title: "基岩版启动失败", label: "打开微软商店" },
  );
  if (openStore) await api("bedrock.store", { id: build.id });
}

export function BedrockVersions({
  view,
  setView,
  resultsRef,
}: {
  view: ResourceView;
  setView: (value: ResourceView) => void;
  resultsRef: RefObject<HTMLDivElement | null>;
}) {
  const app = useApp();
  const { scan, error, loading, refresh } = useBedrockInstalled(true);
  const [query, setQuery] = useSessionState("bedrock.localQuery", "");
  const [channel, setChannel] = useSessionState("bedrock.channel", "");
  const [source, setSource] = useSessionState("bedrock.source", "");
  const [editing, setEditing] = useState<Installation>();
  const [launching, setLaunching] = useState<string>();
  async function launch(build: BedrockBuild) {
    setLaunching(build.id);
    app.clearError();
    try {
      await launchBedrock(build);
    } catch (error) {
      app.reportError(String(error));
    } finally {
      setLaunching(undefined);
    }
  }
  async function uninstall({ build, name, managed }: Installation) {
    const product =
      build.channel === "preview"
        ? "Minecraft Preview"
        : "Minecraft for Windows";
    const confirmed = await confirmAction(
      `确定从当前 Windows 账户卸载「${name ?? product}」吗？\n${product} · ${build.version} · ${build.packageType} · ${managed ? "SFMCL-T" : "Windows"}\n\n这会卸载游戏本体，其他启动器也将无法启动此版本。Windows 可能同时删除本地世界、资源包和设置。请先关闭游戏并备份存档。`,
      { title: "卸载基岩版", label: "确认卸载", danger: true },
    );
    if (!confirmed) return;
    await app.run(async () => {
      try {
        await api("bedrock.uninstall", { id: build.id });
        setEditing(undefined);
        app.notify("已卸载 " + product + " " + build.version);
      } finally {
        refresh();
      }
    });
  }
  const items =
    scan?.items.filter(
      ({ build, name, managed }) =>
        (!channel || build.channel === channel) &&
        (!source || (managed ? "sfmcl" : "windows") === source) &&
        ("Minecraft " + (name ?? "") + " " + build.version)
          .toLowerCase()
          .includes(query.trim().toLowerCase()),
    ) ?? [];
  return (
    <section className="versions-local bedrock-local" aria-label="本地基岩版">
      <div className="section-heading versions-heading">
        <SearchField
          label="搜索基岩版"
          placeholder="搜索版本名称"
          value={query}
          onValueChange={setQuery}
        />
        <div className="versions-filters">
          <Select
            className="versions-type-filter"
            aria-label="筛选基岩版类型"
            value={channel}
            onValueChange={setChannel}
          >
            <option value="">全部类型</option>
            {Object.entries(channels).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </Select>
          <Select
            className="bedrock-source-filter"
            aria-label="筛选安装来源"
            value={source}
            onValueChange={setSource}
          >
            <option value="">全部来源</option>
            <option value="windows">Windows</option>
            <option value="sfmcl">SFMCL-T</option>
          </Select>
        </div>
        <div className="versions-tools">
          <span className="count has-surface">
            <PixelFrame />
            {items.length}
          </span>
          <button
            className="icon-button"
            disabled={loading}
            aria-label="刷新基岩版"
            data-tooltip="刷新基岩版"
            onClick={refresh}
          >
            <RefreshCw size={17} className={loading ? "spin" : ""} />
          </button>
          <CatalogView value={view} onValueChange={setView} />
        </div>
      </div>
      <LoadingState
        loading={loading && !scan}
        label="正在读取 Windows 安装记录…"
      >
        {error ? (
          <Empty
            title="读取基岩版失败"
            description={error}
            action={<Button onClick={refresh}>重试</Button>}
          />
        ) : !scan?.items.length ? (
          <Empty
            title="尚未安装基岩版"
            description="在资源中心选择基岩版版本。"
            action={
              <Button
                primary
                onClick={() =>
                  app.navigate({
                    page: "resources",
                    tab: "minecraft",
                    bedrock: true,
                  })
                }
              >
                前往下载
              </Button>
            }
          />
        ) : !items.length ? (
          <Empty
            title="没有找到匹配版本"
            description="试试其他关键词或筛选条件。"
            action={
              <Button
                onClick={() => {
                  setQuery("");
                  setChannel("");
                  setSource("");
                }}
              >
                重置筛选
              </Button>
            }
          />
        ) : (
          <div
            ref={resultsRef}
            className={
              "version-grid" + (view === "list" ? " version-list" : "")
            }
          >
            {items.map(({ build, name, managed, icon, deploymentWarning }) => (
              <article
                key={build.id}
                className="has-surface panel version-card"
              >
                <PixelFrame />
                <ResourceImage
                  path={icon ?? bedrockIcon}
                  fallback={bedrockIcon}
                  maxDimension={0}
                  alt=""
                />
                <div className="version-copy">
                  <div className="version-title">
                    <h3
                      className="version-name"
                      data-tooltip={name ?? build.version}
                    >
                      {name ?? "Minecraft " + build.version}
                    </h3>
                    <span className="version-kind">
                      <Badge>{channels[build.channel]}</Badge>
                    </span>
                  </div>
                  <p className="version-meta">
                    {name &&
                      name !== "Minecraft " + build.version &&
                      build.version + " · "}
                    {build.packageType} · {managed ? "SFMCL-T" : "Windows"}
                  </p>
                </div>
                <div className="version-controls">
                  <Button
                    disabled={app.busy || !!launching}
                    onClick={() => void launch(build)}
                  >
                    {launching === build.id ? (
                      <LoaderCircle className="spin" size={16} />
                    ) : (
                      <Play size={16} />
                    )}
                    {launching === build.id ? "启动中" : "启动"}
                  </Button>
                  <div className="version-actions">
                    <button
                      className="icon-button"
                      aria-label="更多基岩版操作"
                      data-tooltip="更多操作"
                      aria-haspopup="dialog"
                      disabled={app.busy || launching === build.id}
                      onClick={() =>
                        setEditing({
                          build,
                          name,
                          managed,
                          icon,
                          deploymentWarning,
                        })
                      }
                    >
                      <MoreHorizontal size={18} />
                    </button>
                  </div>
                </div>
                {deploymentWarning && (
                  <p className="inline-error" role="status">
                    {deploymentWarning}
                  </p>
                )}
              </article>
            ))}
          </div>
        )}
      </LoadingState>
      {editing && (
        <BedrockDisplayDialog
          item={editing}
          launching={!!launching}
          onLaunch={() => {
            setEditing(undefined);
            void launch(editing.build);
          }}
          onUninstall={() => void uninstall(editing)}
          onClose={() => setEditing(undefined)}
          refresh={refresh}
        />
      )}
    </section>
  );
}
