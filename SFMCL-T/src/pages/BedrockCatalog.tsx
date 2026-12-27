import { useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, RefreshCw, SlidersHorizontal } from "lucide-react";
import { Checkbox, Select } from "../controls";
import { Button, Badge, Empty, PixelFrame, ResourceImage } from "../components";
import { LoadingState } from "../LoadingState";
import { useApp } from "../store";
import type { BedrockBuild } from "../types";
import { CatalogItems, CatalogResultCount } from "./CatalogMotion";
import type { ResourceView } from "./CatalogView";
import {
  bedrockIcon,
  channels,
  packages,
  installStates,
  emptyFilters,
  pageSize,
  type BedrockCatalogState,
} from "./bedrock";
import "../bedrock.css";

function Filters({
  catalog,
  layout,
}: {
  catalog: BedrockCatalogState;
  layout: "wide" | "narrow";
}) {
  const {
    filters,
    setFilters,
    open,
    setOpen,
    choices,
    results,
    loading,
    refresh,
    refreshing,
    sort,
    setSort,
  } = catalog;
  const toggle = useRef<HTMLButtonElement>(null);
  const expanded = open[layout];
  const expand = (value: boolean) => setOpen({ ...open, [layout]: value });
  const count =
    filters.channels.length +
    filters.packages.length +
    filters.states.length +
    Number(!!filters.series);
  const group = (
    key: "channels" | "packages" | "states",
    label: string,
    values: Record<string, string>,
  ) => (
    <fieldset disabled={key === "states" && !catalog.local.scan}>
      <legend>{label}</legend>
      {Object.entries(values).map(([value, text]) => (
        <label key={value}>
          <Checkbox
            checked={filters[key].includes(value)}
            onChange={(event) => {
              const next = event.target.checked
                ? [...filters[key], value]
                : filters[key].filter((item) => item !== value);
              setFilters({ ...filters, [key]: next });
            }}
          />
          {text}
        </label>
      ))}
    </fieldset>
  );
  return (
    <>
      <div className="catalog-toolbar">
        <CatalogResultCount
          text={loading ? "正在加载…" : results.length + " 个结果"}
        />
        <div className="catalog-actions">
          <button
            className="catalog-reset"
            disabled={!count}
            onClick={() => setFilters(emptyFilters)}
          >
            重置筛选
          </button>
          <button
            ref={toggle}
            className="catalog-filter-toggle"
            aria-expanded={expanded}
            aria-controls="bedrock-filters"
            onClick={() => expand(!expanded)}
          >
            <SlidersHorizontal size={16} />
            筛选{count > 0 && <Badge>{count}</Badge>}
            <ChevronDown className="catalog-filter-chevron" size={14} />
          </button>
          <button
            className="icon-button"
            aria-label="刷新基岩版"
            data-tooltip="刷新基岩版"
            disabled={refreshing}
            onClick={refresh}
          >
            <RefreshCw size={16} className={refreshing ? "spin" : ""} />
          </button>
          <Select
            className="catalog-sort"
            aria-label="基岩版排序"
            value={sort}
            onValueChange={setSort}
          >
            <option value="desc">版本号降序</option>
            <option value="asc">版本号升序</option>
          </Select>
        </div>
      </div>
      <aside
        className={"catalog-filters" + (expanded ? " is-open" : "")}
        aria-label="基岩版筛选"
        id="bedrock-filters"
        onKeyDown={(e) => {
          if (
            e.key === "Escape" &&
            !e.defaultPrevented &&
            toggle.current?.getClientRects().length
          ) {
            expand(false);
            toggle.current.focus();
          }
        }}
      >
        <div className="catalog-filters-clip">
          <div className="catalog-filter-panel has-surface">
            <PixelFrame />
            <div className="catalog-filter-fields">
              {group("channels", "版本类型", channels)}
              {group("packages", "安装包类型", packages)}
              <label>
                游戏版本
                <Select
                  aria-label="游戏版本"
                  value={filters.series}
                  onValueChange={(series) => setFilters({ ...filters, series })}
                >
                  <option value="">全部版本</option>
                  {choices.map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </Select>
              </label>
              {group("states", "安装状态", installStates)}
            </div>
          </div>
        </div>
      </aside>
    </>
  );
}

export function BedrockCatalog({
  catalog,
  view,
  query,
  onSelect,
}: {
  catalog: BedrockCatalogState;
  view: ResourceView;
  query: string;
  onSelect: (build: BedrockBuild) => void;
}) {
  const app = useApp();
  const {
    currentPage,
    pages,
    results,
    filters,
    sort,
    installed,
    loading,
    error,
    warnings,
    local,
  } = catalog;
  const root = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<"wide" | "narrow">("narrow");
  useLayoutEffect(() => {
    const element = root.current!;
    const measure = () => {
      if (element.clientWidth)
        setLayout(element.clientWidth >= 850 ? "wide" : "narrow");
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const goToPage = (page: number) => {
    catalog.setPage(page);
    root.current?.scrollIntoView({ block: "start" });
  };
  return (
    <div
      className="bedrock-catalog catalog-layout"
      ref={root}
      data-sidebar={(layout === "wide" && catalog.open.wide) || undefined}
    >
      <Filters catalog={catalog} layout={layout} />
      <div className="catalog-results">
        {warnings.length > 0 && (
          <p role="status" className="helper">
            {warnings.join("，")}
          </p>
        )}
        {local.error && (
          <p className="inline-error" role="alert">
            无法读取安装状态 · {local.error}
          </p>
        )}
        <LoadingState loading={loading} label="正在加载基岩版…">
          {error ? (
            <Empty
              title="暂时无法获取基岩版"
              description={error}
              action={<Button onClick={catalog.refresh}>重试</Button>}
            />
          ) : results.length ? (
            <>
              <CatalogItems
                items={results.slice(
                  currentPage * pageSize,
                  (currentPage + 1) * pageSize,
                )}
                getKey={(item) => item.id}
                view={view}
                revision={JSON.stringify([filters, query, sort, currentPage])}
              >
                {(item) => {
                  const hasGame = installed.has(item.id);
                  return (
                    <article
                      className="catalog-project has-surface"
                      key={item.id}
                    >
                      <PixelFrame />
                      <button
                        className="catalog-project-info"
                        aria-label={`${hasGame ? "管理" : "查看"}基岩版 ${item.version} ${channels[item.channel]} ${item.packageType}`}
                        onClick={() =>
                          hasGame
                            ? app.navigate({ page: "versions", bedrock: true })
                            : onSelect(item)
                        }
                      >
                        <ResourceImage path={bedrockIcon} alt="" />
                        <div className="catalog-project-copy">
                          <div className="catalog-project-title">
                            <h2>{item.version}</h2>
                            {hasGame && <Badge>已安装</Badge>}
                          </div>
                          <div className="bedrock-tags">
                            <span data-kind={item.channel}>
                              {channels[item.channel]}
                            </span>
                            <span data-kind={item.packageType}>
                              {item.packageType}
                            </span>
                          </div>
                        </div>
                      </button>
                    </article>
                  );
                }}
              </CatalogItems>
              <nav
                className="pagination catalog-pagination"
                aria-label="基岩版分页"
              >
                <Button
                  disabled={!currentPage}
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
            <Empty
              title="没有找到匹配版本"
              description="试试其他版本号或重置筛选。"
            />
          )}
        </LoadingState>
      </div>
    </div>
  );
}
