import { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  Coffee,
  Download,
  RefreshCw,
  SlidersHorizontal,
} from "lucide-react";
import { SearchField, Select } from "../controls";
import { Badge, Button, Empty, PixelFrame } from "../components";
import { api, bytes } from "../api";
import { PageHeader } from "../PageHeader";
import { useApp } from "../store";
import { usePageActive } from "../PageActivity";
import { useTaskSelector } from "../tasks";
import { LoadingState } from "../LoadingState";
import { useCardListView } from "../useCardListView";
import { CatalogView } from "./CatalogView";
import { CatalogItems, CatalogResultCount } from "./CatalogMotion";
import "../java-downloads.css";

type Package = {
  id: string;
  distribution: string;
  version: string;
  major: number;
  architecture: string;
  packageType: string;
  name: string;
  size: number | null;
};
type Info = { majors: number[]; architecture: string; platform: string };
type Query = {
  major: number;
  architecture: string;
  packageType: string;
  distribution: string;
  version: string;
  page: number;
};
type Result = { items: Package[]; hasMore: boolean; warnings: string[] };
const distributionName = (value: string) =>
  value === "zulu" ? "Azul Zulu" : "Eclipse Temurin";

export function JavaDownloads() {
  const app = useApp();
  const active = usePageActive();
  const parent =
    app.route.page === "resources" ? app.route.returnTo : undefined;
  const version = parent?.detail?.version;
  const recommended = version?.javaMajor || 21;
  const [info, setInfo] = useState<Info | null>(null);
  const [query, setQuery] = useState<Query>({
    major: recommended,
    architecture: "",
    packageType: "jre",
    distribution: "all",
    version: "",
    page: 0,
  });
  const [search, setSearch] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [result, setResult] = useState<Result>({
    items: [],
    hasMore: false,
    warnings: [],
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [view, setView] = useCardListView("grid", "list");
  const [pending, setPending] = useState<Record<string, string>>({});
  const [installed, setInstalled] = useState<string[]>([]);
  const [starting, setStarting] = useState<string[]>([]);
  const jobs = useTaskSelector((tasks) => tasks.jobs);
  useEffect(() => {
    const finished = Object.entries(pending).filter(([, id]) =>
      jobs.some((job) => job.id === id && job.clearable),
    );
    if (!finished.length) return;
    setInstalled((values) => [
      ...new Set([
        ...values,
        ...finished
          .filter(
            ([, id]) =>
              jobs.find((job) => job.id === id)?.status === "completed",
          )
          .map(([id]) => id),
      ]),
    ]);
    setPending((values) =>
      Object.fromEntries(
        Object.entries(values).filter(
          ([id]) => !finished.some(([done]) => done === id),
        ),
      ),
    );
  }, [jobs, pending]);
  const searchForm = useRef<HTMLFormElement>(null);
  const mode = app.data.settings.minecraftDownloadSource;
  const strategy =
    mode === "official"
      ? "官网优先"
      : mode === "bmclapi"
        ? "镜像优先"
        : "速度优先";
  useEffect(() => {
    let current = true;
    void api<Info>("java.packages.info")
      .then((value) => {
        if (!current) return;
        setInfo(value);
        setQuery((q) =>
          q.architecture ? q : { ...q, architecture: value.architecture },
        );
      })
      .catch((reason) => {
        if (current) {
          setError(String(reason));
          setLoading(false);
        }
      });
    return () => {
      current = false;
    };
  }, [revision]);
  useEffect(() => {
    if (!query.architecture) return;
    let current = true;
    setLoading(true);
    setError("");
    // Keep old content hidden until the matching request finishes.
    void api<Result>("java.packages.search", query)
      .then((value) => {
        if (current) setResult(value);
      })
      .catch((reason) => {
        if (current) setError(String(reason));
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [query, revision]);
  useEffect(() => {
    if (!active) return;
    const handler = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchForm.current?.querySelector("input")?.focus();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [active]);
  const change = (values: Partial<Query>) => {
    setResult({ items: [], hasMore: false, warnings: [] });
    setQuery((q) => ({ ...q, ...values, page: values.page ?? 0 }));
  };
  const terms = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const packages = result.items.filter((item) =>
    terms.every((term) =>
      `${item.version} ${item.name} ${distributionName(item.distribution)}`
        .toLowerCase()
        .includes(term),
    ),
  );
  const install = async (item: Package) => {
    setStarting((values) => [...values, item.id]);
    try {
      const id = await api<string>("java.packages.install", {
        query: { ...query, distribution: item.distribution },
        id: item.id,
        ...(version
          ? { versionId: version.id, directory: version.directory }
          : {}),
      });
      setPending((values) => ({ ...values, [item.id]: id }));
      app.notify("Java 安装已开始，可在下载中心查看进度");
    } catch (reason) {
      app.reportError(String(reason));
    } finally {
      setStarting((values) => values.filter((id) => id !== item.id));
    }
  };
  const majors = [
    ...new Set([
      recommended,
      query.major,
      ...(info?.majors ?? [8, 11, 16, 17, 21, 25]),
    ]),
  ].sort((a, b) => b - a);
  return (
    <section
      className="resource-center java-downloads"
      data-filters-open={filtersOpen}
    >
      <PageHeader
        title="下载 Java"
        description={
          version
            ? `${version.id} · 推荐 Java ${recommended}`
            : "下载并安装 Java 运行环境"
        }
      />
      <header className="catalog-header">
        <form
          className="catalog-search has-surface"
          ref={searchForm}
          onSubmit={(event) => {
            event.preventDefault();
            const value = search.trim();
            if (/^\d+(?:\.\d+){1,3}$/.test(value))
              change({ version: value, major: Number(value.split(".")[0]) });
            else if (/^\d+$/.test(value)) {
              setSearch("");
              change({ major: Number(value), version: "" });
            }
          }}
        >
          <PixelFrame />
          <SearchField
            label="搜索 Java"
            placeholder="搜索版本号或文件名，如 21.0.11"
            value={search}
            onValueChange={(value) => {
              setSearch(value);
              if (!value && query.version) change({ version: "" });
            }}
            loading={loading}
          />
          <button
            type="submit"
            className="catalog-search-submit"
            aria-label="搜索"
          >
            <ArrowRight size={18} />
          </button>
        </form>
        <div className="java-source-policy has-surface">
          <PixelFrame />
          {strategy}
        </div>
      </header>
      <div className="catalog-layout">
        <aside className="catalog-sidebar has-surface">
          <PixelFrame />
          <div className="catalog-toolbar">
            <strong>筛选 Java</strong>
            <button
              className="catalog-filter-toggle java-filter-toggle"
              aria-expanded={filtersOpen}
              aria-controls="java-filter-fields"
              onClick={() => setFiltersOpen((value) => !value)}
            >
              <SlidersHorizontal size={16} />
              筛选
            </button>
            <CatalogView
              value={view}
              onValueChange={setView}
              aria-controls="java-packages"
            />
          </div>
          <div className="java-filters-body" id="java-filter-fields">
            <label className="field">
              Java 主版本
              <Select
                aria-label="Java 主版本"
                value={String(query.major)}
                onValueChange={(value) => {
                  setSearch("");
                  change({ major: Number(value), version: "" });
                }}
              >
                {majors.map((major) => (
                  <option key={major} value={major}>
                    Java {major}
                    {major === recommended ? "（推荐）" : ""}
                  </option>
                ))}
              </Select>
            </label>
            <label className="field">
              发行版
              <Select
                aria-label="Java 发行版"
                value={query.distribution}
                onValueChange={(distribution) => change({ distribution })}
              >
                <option value="all">全部发行版</option>
                <option value="zulu">Azul Zulu</option>
                <option value="temurin">Eclipse Temurin</option>
              </Select>
            </label>
            <label className="field">
              处理器架构
              <Select
                aria-label="Java 架构"
                value={query.architecture}
                disabled={!info}
                onValueChange={(architecture) => change({ architecture })}
              >
                {!query.architecture && <option value="">正在识别…</option>}
                <option value="x64">x64</option>
                <option value="arm64">ARM64</option>
                <option value="x86">x86（32 位）</option>
              </Select>
            </label>
            <label className="field">
              包类型
              <Select
                aria-label="Java 包类型"
                value={query.packageType}
                onValueChange={(packageType) => change({ packageType })}
              >
                <option value="jre">JRE · 运行环境</option>
                <option value="jdk">JDK · 开发工具包</option>
              </Select>
            </label>
            <p className="helper">
              Zulu 使用官方 CDN；Temurin
              根据下载源策略选择官方或清华镜像，失败后自动换源。
            </p>
            <p className="helper">
              安装完成后加入共享 Java 列表。部分版本或架构仅提供
              JDK，可切换包类型查找。
            </p>
            <Button
              onClick={() => setRevision((value) => value + 1)}
              disabled={loading}
            >
              <RefreshCw size={16} />
              刷新
            </Button>
          </div>
        </aside>
        <div className="catalog-results">
          <div className="java-result-heading">
            <CatalogResultCount
              text={
                loading
                  ? "正在获取 Java…"
                  : `第 ${query.page + 1} 页 · ${packages.length} 个安装包`
              }
            />
            <Button onClick={() => app.setPage("downloads")}>下载中心</Button>
          </div>
          <LoadingState loading={loading} label="正在获取 Java 安装包…">
            {error ? (
              <section className="panel has-surface">
                <PixelFrame />
                <Empty
                  title="暂时无法获取 Java"
                  description={error}
                  action={
                    <Button onClick={() => setRevision((value) => value + 1)}>
                      重试
                    </Button>
                  }
                />
              </section>
            ) : (
              <>
                {result.warnings.length > 0 && (
                  <p className="inline-error" role="status">
                    {result.warnings.join("；")}。可用来源仍可下载。
                  </p>
                )}
                {packages.length ? (
                  <CatalogItems
                    id="java-packages"
                    view={view}
                    revision={packages.map((p) => p.id).join("|")}
                    items={packages}
                    getKey={(item) => item.id}
                    label="Java 安装包"
                  >
                    {(item) => {
                      const job = jobs.find(
                        (job) => job.id === pending[item.id],
                      );
                      const installing =
                        starting.includes(item.id) ||
                        (!!pending[item.id] &&
                          (!job ||
                            !["completed", "failed", "cancelled"].includes(
                              job.status,
                            ) ||
                            !job.clearable));
                      const completed =
                        installed.includes(item.id) ||
                        job?.status === "completed";
                      return (
                        <article
                          className="catalog-project java-package has-surface"
                          key={item.id}
                        >
                          <PixelFrame />
                          <div className="catalog-project-info">
                            <Coffee className="java-package-icon" size={36} />
                            <div className="catalog-project-copy">
                              <div className="catalog-project-title">
                                <h2>Java {item.version}</h2>
                                <span>
                                  {distributionName(item.distribution)}
                                </span>
                              </div>
                              <p className="java-package-name">{item.name}</p>
                              <div className="catalog-tags">
                                <Badge>{item.architecture}</Badge>
                                <Badge>{item.packageType.toUpperCase()}</Badge>
                                {item.size ? (
                                  <Badge>{bytes(item.size)}</Badge>
                                ) : null}
                              </div>
                            </div>
                          </div>
                          <Button
                            disabled={installing || completed}
                            onClick={() => void install(item)}
                            aria-label={`${completed ? "已安装" : "下载安装"} ${item.name}`}
                          >
                            <Download size={16} />
                            {completed
                              ? "已安装"
                              : installing
                                ? "安装中"
                                : "下载安装"}
                          </Button>
                        </article>
                      );
                    }}
                  </CatalogItems>
                ) : (
                  <Empty
                    title="没有匹配的 Java"
                    description="尝试切换主版本、架构或 JDK，或清空搜索内容。"
                  />
                )}
                <div className="java-pagination">
                  <Button
                    disabled={query.page === 0 || loading}
                    onClick={() => change({ page: query.page - 1 })}
                  >
                    上一页
                  </Button>
                  <span>第 {query.page + 1} 页</span>
                  <Button
                    disabled={!result.hasMore || loading}
                    onClick={() => change({ page: query.page + 1 })}
                  >
                    下一页
                  </Button>
                </div>
              </>
            )}
          </LoadingState>
        </div>
      </div>
    </section>
  );
}
