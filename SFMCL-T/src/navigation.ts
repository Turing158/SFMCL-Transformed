import type {
  BedrockBuild,
  DatapackBrowseTarget,
  LocalResource,
  ManifestVersion,
  Page,
  Project,
  Version,
} from "./types";
import { localResourceTitle, resourceName } from "./resourceNames";

export const pageNames: Record<Page, string> = {
  home: "开始游戏",
  players: "角色管理",
  versions: "版本管理",
  multiplayer: "联机",
  resources: "资源中心",
  downloads: "下载中心",
  settings: "设置",
};

export type VersionPage =
  | "settings"
  | "resources"
  | "modpack-export"
  | "modpack-update"
  | "loader-modify";
export type ResourceTab =
  | "minecraft"
  | "mod"
  | "resourcepack"
  | "shader"
  | "datapack"
  | "modpack"
  | "java";
export const resourceTabNames: Record<ResourceTab, string> = {
  minecraft: "Minecraft",
  java: "Java",
  mod: "模组",
  resourcepack: "材质包",
  shader: "光影",
  datapack: "数据包",
  modpack: "整合包",
};
export type ResourcePage =
  | { kind: "bedrock"; version: BedrockBuild }
  | { kind: "minecraft"; version: ManifestVersion }
  | {
      kind: "project";
      project: Project;
      initialTab: "description" | "files";
      gameVersion: string;
      loader: string;
    };
export type PlayerLoginKind =
  "offline" | "microsoft" | "yggdrasil" | "yggdrasil-oauth";
export type PlayerNavigationEntry = {
  page: "players";
  returnTo?: NavigationEntry;
  detail?: never;
} & (
  | { login?: never }
  | {
      login: PlayerLoginKind;
      retry?: { jobId: string };
      yggdrasilImport?: { server: string; id: string };
    }
);
export type ResourceNavigationEntry = {
  page: "resources";
  bedrock?: boolean;
  tab?: ResourceTab;
  resource?: ResourcePage;
  datapackTarget?: DatapackBrowseTarget;
  returnTo?: PrimaryNavigationEntry;
  detail?: never;
};
export type PrimaryNavigationEntry =
  | {
      page: Exclude<Page, "resources" | "downloads" | "players">;
      bedrock?: boolean;
      detail?: never;
      login?: never;
    }
  | PlayerNavigationEntry
  | ResourceNavigationEntry
  | {
      page: "versions";
      detail: {
        kind: VersionPage;
        retry?: { jobId: string; apply: boolean };
        version: Version;
        resource?: LocalResource;
        resourceKind?: "screenshot";
      };
    };
export type NavigationEntry =
  | PrimaryNavigationEntry
  | {
      page: "downloads";
      returnTo?: PrimaryNavigationEntry;
      detail?: never;
      login?: never;
    };

export interface NavigationState {
  route: NavigationEntry;
  pages: Partial<Record<Page, NavigationEntry>>;
  recent: Page[];
}

export const initialNavigation: NavigationState = {
  route: { page: "home" },
  pages: { home: { page: "home" } },
  recent: ["home"],
};

// Keep the current workspace and two recent ones warm. Navigation history
// remains available independently, including a version's own resource chain.
const pageCacheLimit = 3;

export function keepPageMounted(route: NavigationEntry, recent: Page[]) {
  if (recent.includes(navigationPage(route))) return true;
  // Unmounting cancels browser sign-in or discards a multi-step editing session.
  if (route.page === "players")
    return !!route.login && route.login !== "offline";
  return (
    route.detail?.kind === "modpack-export" ||
    route.detail?.kind === "modpack-update" ||
    route.detail?.kind === "loader-modify"
  );
}

// Shared detail components belong to the main page that opened their chain.
export function navigationPage(entry: NavigationEntry): Page {
  while (entry.page === "resources" && entry.returnTo) entry = entry.returnTo;
  return entry.page;
}

export function pageViews(entry: NavigationEntry): NavigationEntry[] {
  const views = new Map<Page, NavigationEntry>();
  while (true) {
    if (!views.has(entry.page)) views.set(entry.page, entry);
    if (entry.page !== "resources" || !entry.returnTo) break;
    entry = entry.returnTo;
  }
  return [...views.values()];
}

export function navigateTo(
  current: NavigationState,
  next: NavigationEntry,
  sourcePage?: Page,
): NavigationState {
  // A retained page can finish its own work without leaving the visible page.
  const nextPage = navigationPage(next);
  if (sourcePage && navigationPage(current.route) !== sourcePage) {
    if (nextPage !== sourcePage) return current;
    const route = resolveNavigation(
      current.pages[sourcePage] ?? current.route,
      next,
    );
    return { ...current, pages: { ...current.pages, [nextPage]: route } };
  }
  const route = resolveNavigation(current.route, next);
  const recent =
    current.recent[0] === nextPage
      ? current.recent
      : [nextPage, ...current.recent.filter((page) => page !== nextPage)].slice(
          0,
          pageCacheLimit,
        );
  return { route, pages: { ...current.pages, [nextPage]: route }, recent };
}

export function switchPage(
  current: NavigationState,
  page: Page,
  sourcePage?: Page,
) {
  if (sourcePage && navigationPage(current.route) !== sourcePage)
    return current;
  if (navigationPage(current.route) === page) return current;
  // Downloads retain their UI, but their back button belongs to this visit.
  if (page === "downloads") return navigateTo(current, { page });
  const saved = current.pages[page];
  // Keep the login draft, but make the back button belong to this visit.
  if (page === "players")
    return navigateTo(current, {
      ...(saved?.page === "players" ? saved : { page }),
      returnTo: undefined,
    });
  if (saved) return navigateTo(current, saved);
  return navigateTo(
    current,
    page === "resources" ? { page: "resources" } : { page },
  );
}

export function resolveNavigation(
  current: NavigationEntry,
  next: NavigationEntry,
): NavigationEntry {
  if (next.page === "players") {
    if (next.returnTo) return next;
    return {
      ...next,
      returnTo:
        current.page === "players"
          ? (current.returnTo ?? { page: "home" })
          : current,
    };
  }
  if (next.page !== "downloads") return next;
  return {
    ...next,
    returnTo:
      next.returnTo ??
      (current.page === "downloads"
        ? (current.returnTo ?? { page: "home" })
        : current),
  };
}

export function entryLabel(entry: NavigationEntry) {
  if (entry.page === "resources") {
    if (entry.tab === "java") return "下载 Java";
    if (entry.resource?.kind === "bedrock")
      return `基岩版 ${entry.resource.version.version} · 安装配置`;
    if (entry.resource?.kind === "minecraft")
      return `${entry.resource.version.id} · 安装配置`;
    if (entry.resource?.kind === "project")
      return resourceName(
        entry.resource.project.title,
        entry.resource.project.localizedName,
      );
    return `${resourceTabNames[entry.tab ?? "minecraft"]}资源`;
  }
  if (entry.page === "players" && entry.login)
    return entry.login === "offline"
      ? "离线登录"
      : entry.login === "yggdrasil"
        ? entry.yggdrasilImport
          ? "外置登录"
          : "第三方登录"
        : entry.login === "yggdrasil-oauth"
          ? "LittleSkin登录"
          : "Microsoft 登录";
  if (!entry.detail) return pageNames[entry.page];
  if (entry.detail.kind === "resources" && entry.detail.resource)
    return localResourceTitle(entry.detail.resource);
  const label =
    entry.detail.kind === "settings"
      ? "游戏设置"
      : entry.detail.kind === "modpack-export"
        ? "制作整合包"
        : entry.detail.kind === "modpack-update"
          ? "更新整合包"
          : entry.detail.kind === "loader-modify"
            ? "修改加载器"
            : "本地资源";
  return `${entry.detail.version.id} · ${label}`;
}

export function pagePath(entry: NavigationEntry): NavigationEntry[] {
  if (entry.page === "downloads")
    return [...pagePath(entry.returnTo ?? { page: "home" }), entry];
  if (entry.page === "players") {
    const parent = entry.returnTo ?? { page: "home" };
    const players: PlayerNavigationEntry = {
      page: "players",
      returnTo: parent,
    };
    return [...pagePath(parent), ...(entry.login ? [players] : []), entry];
  }
  if (entry.page === "resources" && (entry.resource || entry.returnTo))
    return [
      ...(entry.returnTo
        ? pagePath(entry.returnTo)
        : [
            {
              page: "resources" as const,
              tab: entry.tab ?? "minecraft",
              ...(entry.bedrock && { bedrock: true }),
            },
          ]),
      entry,
    ];
  if (entry.detail?.kind === "resources" && entry.detail.resource)
    return [
      { page: "versions" },
      {
        page: "versions",
        detail: { kind: "resources", version: entry.detail.version },
      },
      entry,
    ];
  return entry.detail ? [{ page: entry.page }, entry] : [entry];
}
