import { Play, RefreshCw, Star } from "lucide-react";
import { api } from "../api";
import { Badge, Button, Empty, PixelFrame, ResourceImage } from "../components";
import { SearchField, Select } from "../controls";
import { useSessionState } from "../windowSession";
import { useApp } from "../store";
import { LoadingState } from "../LoadingState";
import { CatalogView, type ResourceView } from "./CatalogView";
import { bedrockIcon, channels, useBedrockInstalled } from "./bedrock";

export function BedrockVersions({
  view,
  setView,
}: {
  view: ResourceView;
  setView: (value: ResourceView) => void;
}) {
  const app = useApp();
  const { scan, error, loading, refresh } = useBedrockInstalled(true);
  const [query, setQuery] = useSessionState("bedrock.localQuery", "");
  const [channel, setChannel] = useSessionState("bedrock.channel", "");
  const [source, setSource] = useSessionState("bedrock.source", "");
  const [favorite, setFavorite] = useSessionState("bedrock.favorites", false);
  const items =
    scan?.items.filter(
      ({ build, name, favorite: starred }) =>
        (!channel || build.channel === channel) &&
        (!favorite || starred) &&
        (!source || (name ? "sfmcl" : "windows") === source) &&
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
            className="versions-loader-filter"
            aria-label="筛选安装来源"
            value={source}
            onValueChange={setSource}
          >
            <option value="">全部来源</option>
            <option value="windows">Windows</option>
            <option value="sfmcl">SFMCL-T</option>
          </Select>
          <Button
            className="versions-favorite-filter"
            aria-label="仅显示收藏版本"
            aria-pressed={favorite}
            onClick={() => setFavorite(!favorite)}
          >
            <Star size={16} fill={favorite ? "currentColor" : "none"} />
            <span>仅收藏</span>
          </Button>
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
                  setFavorite(false);
                }}
              >
                重置筛选
              </Button>
            }
          />
        ) : (
          <div
            className={
              "version-grid" + (view === "list" ? " version-list" : "")
            }
          >
            {items.map(({ build, name, favorite: starred }) => (
              <article
                key={build.id}
                className="has-surface panel version-card"
              >
                <PixelFrame />
                <ResourceImage path={bedrockIcon} alt="" />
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
                    {name && build.version + " · "}
                    {build.packageType} · {name ? "SFMCL-T" : "Windows"}
                  </p>
                </div>
                <div className="version-controls">
                  <Button
                    disabled={app.busy}
                    onClick={() =>
                      void app.run(() =>
                        api("bedrock.launch", { id: build.id }),
                      )
                    }
                  >
                    <Play size={16} />
                    启动
                  </Button>
                  <div className="version-actions">
                    <button
                      className="icon-button version-favorite"
                      aria-pressed={starred}
                      aria-label={starred ? "取消收藏" : "收藏版本"}
                      disabled={app.busy}
                      onClick={() =>
                        void app.run(async () => {
                          await api("bedrock.favorite", {
                            id: build.id,
                            favorite: !starred,
                          });
                          refresh();
                        })
                      }
                    >
                      <Star
                        size={17}
                        fill={starred ? "currentColor" : "none"}
                      />
                    </button>
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </LoadingState>
    </section>
  );
}
