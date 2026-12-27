import { useSessionChangeEffect, useSessionState } from "../windowSession";
import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button, Empty, PixelFrame, TabList } from "../components";
import { api } from "../api";
import { useApp } from "../store";
import { matchesVersionFilter } from "../installOptions";
import type { BedrockBuild, ManifestVersion } from "../types";
import type { BedrockCatalogState } from "./bedrock";
import { BedrockCatalog } from "./BedrockCatalog";
import { CatalogView, type ResourceView } from "./CatalogView";
import { CatalogItems } from "./CatalogMotion";
import { LoadingState } from "../LoadingState";
import { useTabContentTransition } from "../useTabContentTransition";
import { MinecraftTypeIcon } from "./MinecraftTypeIcon";

const versionTypes = [
  { value: "release", label: "正式版" },
  { value: "snapshot", label: "快照版" },
  { value: "april", label: "愚人节" },
  { value: "old", label: "历史版" },
  { value: "all", label: "全部" },
];
const windowsTypes = [...versionTypes, { value: "bedrock", label: "基岩版" }];
const pageSize = 20;

export function MinecraftInstall({
  bedrock,
  onEditionChange,
  onBedrockSelect,
  query,
  view,
  onViewChange,
  onSelect,
}: {
  bedrock?: BedrockCatalogState;
  onEditionChange?: (bedrock: boolean) => void;
  onBedrockSelect: (version: BedrockBuild) => void;
  query: string;
  view: ResourceView;
  onViewChange: (view: ResourceView) => void;
  onSelect: (version: ManifestVersion) => void;
}) {
  const source = useApp().data.settings.minecraftDownloadSource;
  const [versions, setVersions] = useState<ManifestVersion[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [filter, setFilter] = useSessionState(
    "MinecraftInstall.filter",
    "release",
  );
  const [page, setPage] = useSessionState("MinecraftInstall.page", 0);
  const activeType = bedrock ? "bedrock" : filter;
  const javaEdition = !bedrock;
  const types = onEditionChange ? windowsTypes : versionTypes;
  const results = useTabContentTransition(
    types.findIndex((type) => type.value === activeType),
  );
  useEffect(() => {
    if (!javaEdition) return;
    let active = true;
    setLoading(true);
    setError("");
    void api<{ versions: ManifestVersion[] }>("manifest")
      .then((value) => {
        if (active) setVersions(value.versions);
      })
      .catch((reason) => {
        if (active) setError(String(reason));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [javaEdition, revision, source]);
  useSessionChangeEffect(() => {
    setPage(0);
  }, [query, filter]);
  const list = (javaEdition ? versions : [])
    .filter(
      (version) =>
        matchesVersionFilter(version, filter) &&
        version.id.toLowerCase().includes(query.trim().toLowerCase()),
    )
    .sort((a, b) => b.releaseTime.localeCompare(a.releaseTime));
  const pages = Math.max(1, Math.ceil(list.length / pageSize));
  const currentPage = Math.min(page, pages - 1);
  const goToPage = (value: number) => {
    setPage(value);
    results.current?.scrollIntoView({ block: "start" });
  };

  const content = bedrock ? (
    <BedrockCatalog
      catalog={bedrock}
      view={view}
      query={query}
      onSelect={onBedrockSelect}
    />
  ) : (
    <LoadingState loading={loading} label="正在加载 Minecraft 版本…">
      {error ? (
        <section className="panel has-surface" role="alert">
          <PixelFrame />
          <Empty
            title="暂时无法获取版本"
            description={error}
            action={
              <Button onClick={() => setRevision((value) => value + 1)}>
                <RefreshCw size={16} />
                重新获取列表
              </Button>
            }
          />
        </section>
      ) : list.length ? (
        <>
          <CatalogItems
            items={list.slice(
              currentPage * pageSize,
              (currentPage + 1) * pageSize,
            )}
            getKey={(version) => version.id}
            view={view}
            revision={`${filter}:${query}:${currentPage}`}
          >
            {(version) => (
              <article key={version.id} className="catalog-project has-surface">
                <PixelFrame />
                <button
                  className="catalog-project-info"
                  aria-label={`查看 Minecraft ${version.id} 安装配置`}
                  onClick={() => onSelect(version)}
                >
                  <MinecraftTypeIcon version={version} />
                  <div className="catalog-project-copy">
                    <div className="catalog-project-title">
                      <h2>{version.id}</h2>
                    </div>
                    {view === "grid" && (
                      <p>
                        发布于{" "}
                        <time dateTime={version.releaseTime}>
                          {version.releaseTime.slice(0, 10)}
                        </time>
                      </p>
                    )}
                  </div>
                </button>
                {view === "list" && (
                  <div className="catalog-project-footer">
                    <p className="minecraft-release-date">
                      发布于{" "}
                      <time dateTime={version.releaseTime}>
                        {version.releaseTime.slice(0, 10)}
                      </time>
                    </p>
                  </div>
                )}
              </article>
            )}
          </CatalogItems>
          <nav
            className="pagination catalog-pagination"
            aria-label="Minecraft 版本分页"
          >
            <Button
              disabled={currentPage === 0}
              onClick={() => goToPage(currentPage - 1)}
            >
              上一页
            </Button>
            <span
              className="page-indicator catalog-page-indicator has-surface"
              tabIndex={0}
            >
              <PixelFrame />
              <span className="page-indicator-text">
                第 {currentPage + 1} / {pages} 页
              </span>
            </span>
            <Button
              disabled={currentPage + 1 >= pages}
              onClick={() => goToPage(currentPage + 1)}
            >
              下一页
            </Button>
          </nav>
        </>
      ) : (
        <section className="panel has-surface">
          <PixelFrame />
          <Empty
            title="没有找到匹配版本"
            description="试试其他关键词或版本类型。"
          />
        </section>
      )}
    </LoadingState>
  );
  return (
    <section
      className="minecraft-install catalog-layout"
      aria-label="安装 Minecraft"
    >
      <div className="minecraft-catalog-toolbar">
        <TabList
          id="minecraft-version-types"
          label="Minecraft 版本类型"
          className="minecraft-version-tabs compact"
          value={activeType}
          onValueChange={(next) => {
            if (next !== "bedrock") setFilter(next);
            if (!!bedrock !== (next === "bedrock"))
              onEditionChange?.(next === "bedrock");
          }}
          items={types}
        />
        <CatalogView value={view} onValueChange={onViewChange} />
      </div>
      <div
        id="minecraft-version-types-panel"
        className="catalog-results tab-panel"
        ref={results}
        role="tabpanel"
        aria-labelledby={`minecraft-version-types-tab-${activeType}`}
        aria-busy={bedrock ? bedrock.loading : loading}
        tabIndex={0}
      >
        {content}
      </div>
    </section>
  );
}
