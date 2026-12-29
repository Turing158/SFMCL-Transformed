import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { usePageActive } from "../PageActivity";
import { useTaskSelector } from "../tasks";
import type { BedrockBuild } from "../types";
import { useSessionChangeEffect, useSessionState } from "../windowSession";

export const channels = {
  release: "正式版",
  preview: "预览版",
  beta: "Beta 版",
};
export const packages = { GDK: "GDK 新版", UWP: "UWP 旧版" };
export const installStates = { installed: "已安装", missing: "未安装" };
export const bedrockIcon = "/assets/element/bedrock.png";
export const gdkJobTitle = "安装 Microsoft GDK 核心工具包";
export const pageSize = 20;
export const emptyFilters = {
  channels: [] as string[],
  packages: [] as string[],
  states: [] as string[],
  series: "",
};
export type Filters = typeof emptyFilters;
export interface Installation {
  build: BedrockBuild;
  name: string | null;
  managed: boolean;
  icon: string | null;
  deploymentWarning?: string | null;
}
type Scan = {
  items: Installation[];
  wdapp: boolean;
  developerMode: boolean | null;
};
type Catalog = { items: BedrockBuild[]; warnings: string[] };

export function series(version: string) {
  return version.split(".").slice(0, 2).join(".");
}

const numbers = new Intl.Collator("en", { numeric: true });
export function compareVersion(a: string, b: string) {
  return numbers.compare(a, b);
}

export function matchesBedrock(
  item: BedrockBuild,
  filters: Filters,
  query: string,
  installed: boolean,
) {
  const match = (group: string[], value: string) =>
    !group.length || group.includes(value);
  return (
    match(filters.channels, item.channel) &&
    match(filters.packages, item.packageType) &&
    match(filters.states, installed ? "installed" : "missing") &&
    (!filters.series || filters.series === series(item.version)) &&
    item.version.includes(query.trim())
  );
}

export function useBedrockInstalled(enabled: boolean) {
  const active = usePageActive();
  const [revision, setRevision] = useState(0);
  const [scan, setScan] = useState<Scan>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const lastDeployment = useTaskSelector(
    ({ jobs }) =>
      jobs.find(
        (job) =>
          (job.title.startsWith("安装基岩版 ") || job.title === gdkJobTitle) &&
          (job.status === "completed" || job.status === "failed"),
      )?.id,
  );
  const refresh = () => setRevision((value) => value + 1);
  useEffect(() => {
    if (!active || !enabled) return;
    let current = true;
    setLoading(true);
    setError("");
    void api<Scan>("bedrock.installed")
      .then((value) => {
        if (current) setScan(value);
      })
      .catch((reason) => {
        if (current) {
          setError(String(reason));
          setScan(undefined);
        }
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    window.addEventListener("focus", refresh);
    return () => {
      current = false;
      window.removeEventListener("focus", refresh);
    };
  }, [active, enabled, revision, lastDeployment]);
  return { scan, loading, error, refresh };
}

export function useBedrockCatalog(enabled: boolean, query: string) {
  const local = useBedrockInstalled(enabled);
  const [filters, setFilters] = useSessionState(
    "bedrock.filters",
    emptyFilters,
  );
  const [open, setOpen] = useSessionState("bedrock.open", {
    wide: true,
    narrow: false,
  });
  const [sort, setSort] = useSessionState("bedrock.sort", "desc");
  const [page, setPage] = useSessionState("bedrock.page", 0);
  useSessionChangeEffect(() => setPage(0), [query, filters, sort]);
  const [catalog, setCatalog] = useState<Catalog>();
  const [refreshing, setRefreshing] = useState(false);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");
  const [fetched, setFetched] = useState(-1);
  useEffect(() => {
    if (!enabled || fetched === revision) return;
    let current = true;
    setError("");
    setRefreshing(true);
    async function load() {
      const snapshot = await api<Catalog>("bedrock.catalog");
      if (!current) return;
      setCatalog(snapshot);
      try {
        const updated = await api<Catalog>("bedrock.catalog", {
          refresh: true,
        });
        if (current) setCatalog(updated);
      } catch {
        if (current)
          setCatalog({ ...snapshot, warnings: ["更新失败，已使用本地索引"] });
      }
    }
    void load()
      .catch((reason) => {
        if (current) setError(String(reason));
      })
      .finally(() => {
        if (current) {
          setRefreshing(false);
          setFetched(revision);
        }
      });
    return () => {
      current = false;
    };
  }, [enabled, revision, fetched]);
  const { items, installed, choices } = useMemo(() => {
    const installed = new Set(local.scan?.items.map((i) => i.build.id));
    const items = [...(catalog?.items ?? [])];
    for (const { build } of local.scan?.items ?? []) {
      if (!items.some((item) => item.id === build.id)) items.push(build);
    }
    items.sort((a, b) => compareVersion(b.version, a.version));
    const choices = [...new Set(items.map((item) => series(item.version)))];
    return { items, installed, choices };
  }, [catalog, local.scan]);
  const results = useMemo(() => {
    const activeFilters = local.scan ? filters : { ...filters, states: [] };
    const matches = items.filter((item) =>
      matchesBedrock(item, activeFilters, query, installed.has(item.id)),
    );
    return sort === "asc" ? matches.reverse() : matches;
  }, [items, installed, local.scan, filters, query, sort]);
  const pages = Math.max(1, Math.ceil(results.length / pageSize));
  const currentPage = Math.min(page, pages - 1);
  return {
    filters,
    setFilters,
    open,
    setOpen,
    sort,
    setSort,
    setPage,
    pages,
    currentPage,
    choices,
    results,
    installed,
    local,
    error,
    refreshing,
    loading:
      (!catalog && !error) ||
      (!local.scan && !local.error && filters.states.length > 0),
    warnings: catalog?.warnings ?? [],
    refresh: () => {
      local.refresh();
      setRevision((value) => value + 1);
    },
  };
}
export type BedrockCatalogState = ReturnType<typeof useBedrockCatalog>;
