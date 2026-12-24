import { useSessionState } from "./windowSession";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { TaskProvider } from "./tasks";
import { api, desktop } from "./api";
import { PRODUCT_NAME } from "./branding";
import { invalidateImages } from "./images";
import { mutationImagePaths } from "./imageInvalidation";
import {
  initialNavigation,
  navigateTo,
  navigationPage,
  switchPage,
} from "./navigation";
import { withJavaPaths, launchSettingDefaults } from "./gameSettings";
import { changedValues, flushAutoSaves } from "./autoSave";
import { playerPreviewDefaults } from "./playerPreview";
import { setInterfaceMotion } from "./interfaceMotion";
import { backgroundDefaults } from "./background";
import { networkProxyDefaults } from "./networkProxy";
import { useAllVersions } from "./useAllVersions";
import type { Notification, NotificationKind } from "./notifications";
import type {
  NavigationEntry,
  NavigationState,
  PlayerLoginKind,
  ResourceTab,
  VersionPage,
} from "./navigation";
import type {
  Bootstrap,
  FavoriteVersion,
  Page,
  Player,
  Settings,
  Version,
  VersionSettings,
} from "./types";
const fallback: Settings = {
  schemaVersion: 1,
  gameDirs: [],
  activeDir: "",
  activeVersion: "",
  activePlayer: "",
  javaPath: "",
  javaPaths: [],
  autoMemory: true,
  memoryMb: 4096,
  isolation: true,
  fullscreen: false,
  width: 1280,
  height: 720,
  windowTitle: "",
  customInfo: PRODUCT_NAME,
  ...launchSettingDefaults,
  jvmArgsEnabled: false,
  jvmArgs: "",
  gameArgs: "",
  theme: "light",
  accent: "forest",
  interfaceMotion: "on",
  titlebarTabs: true,
  autoUpdate: false,
  backgroundType: "none",
  background: "",
  ...backgroundDefaults,
  hardwareAcceleration: true,
  homeCleanMode: false,
  homeNoticeLayout: "masonry",
  ...playerPreviewDefaults,
  downloadTaskDisplay: "always",
  minecraftDownloadSource: "auto",
  autoDownloadJava: true,
  downloadConcurrency: 8,
  downloadConnectionLimit: 16,
  downloadCacheDir: "",
  networkProxy: { ...networkProxyDefaults },
  microsoftClientId: "",
  closeOnLaunch: false,
};
interface AppState {
  initialized: boolean;
  startupError: string;
  data: Bootstrap;
  versions: Version[];
  versionsRevision: number;
  showAllVersions: boolean;
  setShowAllVersions: (showAll: boolean) => void;
  allVersions: ReturnType<typeof useAllVersions>;
  favorites: FavoriteVersion[];
  page: Page;
  setPage: (p: Page, sourcePage?: Page) => void;
  route: NavigationEntry;
  pageRoutes: NavigationState["pages"];
  recentPages: Page[];
  navigate: (entry: NavigationEntry, sourcePage?: Page) => void;
  openVersionPage: (kind: VersionPage, version: Version) => void;
  openResources: (tab: ResourceTab) => void;
  openPlayerLogin: (kind: PlayerLoginKind) => void;
  setNavigationGuard: (
    page: Page,
    guard: (() => boolean | Promise<boolean>) | null,
  ) => void;
  busy: boolean;
  error: string;
  notify: (s: string) => void;
  clearError: () => void;
  refresh: (images?: "versions" | "backgrounds") => Promise<void>;
  selectPlayer: (id: string) => Promise<void>;
  reorderPlayers: (ids: string[]) => Promise<void>;
  selectVersion: (version: Version) => Promise<void>;
  run: <T>(
    action: () => Promise<T>,
    message?: string,
  ) => Promise<T | undefined>;
  mutate: (op: string, p?: unknown, message?: string) => Promise<unknown>;
  update: (op: string, p?: unknown, message?: string) => Promise<unknown>;
  save: (s: Settings) => Promise<void>;
  autoSaveSettings: (previous: Settings, next: Settings) => Promise<Settings>;
  loadVersionSettings: (
    version: Pick<Version, "id" | "directory">,
  ) => Promise<VersionSettings>;
  autoSaveVersionSettings: (
    version: Pick<Version, "id" | "directory">,
    previous: VersionSettings,
    next: VersionSettings,
  ) => Promise<VersionSettings>;
  reportError: (error: string) => void;
  saveJavaPaths: (
    paths: string[],
    removedPath?: string,
    version?: Version,
  ) => Promise<string[]>;
}
const Context = createContext<AppState | null>(null);
const NotificationsContext = createContext<{
  notifications: Notification[];
  dismissNotification: (id: number) => void;
} | null>(null);
export function useNotifications() {
  const value = useContext(NotificationsContext);
  if (!value) throw new Error("Notification provider missing");
  return value;
}
export function Provider({ children }: { children: ReactNode }) {
  const [initialized, setInitialized] = useState(false);
  const [startupError, setStartupError] = useState("");
  const [data, setData] = useState<Bootstrap>({
    settings: fallback,
    players: [],
    dataDir: "",
    version: "1.1.1",
  });
  const [versions, setVersions] = useState<Version[]>([]);
  const [versionsRevision, setVersionsRevision] = useState(0);
  const [showAllVersions, setShowAllVersions] = useSessionState(
    "store.showAllVersions",
    false,
  );
  const allVersions = useAllVersions(
    initialized && showAllVersions,
    data.settings.gameDirs,
    versionsRevision,
  );
  const settingsRef = useRef(data.settings);
  settingsRef.current = data.settings;
  const dataRef = useRef(data);
  dataRef.current = data;
  const [favorites, setFavorites] = useState<FavoriteVersion[]>([]);
  const [navigation, setNavigation] = useSessionState(
    "store.navigation",
    initialNavigation,
  );
  const { route } = navigation;
  const page = navigationPage(route);
  const navigationRef = useRef(navigation);
  navigationRef.current = navigation;
  const navigationGuards = useRef(
    new Map<Page, () => boolean | Promise<boolean>>(),
  );
  const navigating = useRef(false);
  const setNavigationGuard = useCallback(
    (page: Page, guard: (() => boolean | Promise<boolean>) | null) => {
      if (guard) navigationGuards.current.set(page, guard);
      else navigationGuards.current.delete(page);
    },
    [],
  );
  const [pending, setPending] = useState(0);
  const refreshGeneration = useRef(0);
  const selectionWrites = useRef<Promise<void>>(Promise.resolve());
  const playerOrderRevision = useRef(0);
  const queueSettingsWrite = useCallback(<T,>(action: () => Promise<T>) => {
    const write = selectionWrites.current.then(action);
    selectionWrites.current = write.then(
      () => undefined,
      () => undefined,
    );
    return write;
  }, []);
  const busy = pending > 0;
  const [error, setErrorMessage] = useState("");
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const notificationId = useRef(0);
  const addNotification = useCallback(
    (kind: NotificationKind, message: string) => {
      if (!message.trim()) return;
      // Allocate outside the updater: StrictMode may replay state updaters.
      const notification = { id: ++notificationId.current, kind, message };
      setNotifications((current) => [notification, ...current]);
    },
    [],
  );
  const notify = useCallback(
    (message: string) => addNotification("success", message),
    [addNotification],
  );
  const setError = useCallback(
    (message: string) => {
      setErrorMessage(message);
      if (message) addNotification("error", message);
    },
    [addNotification],
  );
  const dismissNotification = useCallback((id: number) => {
    setNotifications((current) => current.filter((item) => item.id !== id));
  }, []);
  const refresh = useCallback(async (images?: "versions" | "backgrounds") => {
    if (!desktop) return;
    const generation = ++refreshGeneration.current;
    while (generation === refreshGeneration.current) {
      const selection = selectionWrites.current;
      await selection;
      if (generation !== refreshGeneration.current) return;
      const value = await api<Bootstrap>("bootstrap");
      value.settings = {
        ...{ homeCleanMode: false, homeNoticeLayout: "masonry" as const },
        ...playerPreviewDefaults,
        ...backgroundDefaults,
        ...launchSettingDefaults,
        ...value.settings,
        titlebarTabs: value.settings.titlebarTabs ?? fallback.titlebarTabs,
        interfaceMotion:
          value.settings.interfaceMotion ?? fallback.interfaceMotion,
        downloadTaskDisplay:
          value.settings.downloadTaskDisplay ?? fallback.downloadTaskDisplay,
      };
      const [versions, favorites] = await Promise.all([
        value.settings.activeDir
          ? api<Version[]>("versions.list")
          : Promise.resolve([]),
        api<FavoriteVersion[]>("versions.favorites"),
      ]);
      if (generation !== refreshGeneration.current) return;
      // A background refresh must not restore a selection captured before a click.
      if (selection !== selectionWrites.current) continue;
      settingsRef.current = value.settings;
      setData(value);
      setVersions(versions);
      setVersionsRevision((revision) => revision + 1);
      setFavorites(favorites);
      if (images === "versions")
        invalidateImages(versions.map((version) => version.icon));
      if (images === "backgrounds")
        invalidateImages([
          value.backgroundPath || value.settings.background,
          value.settings.player3dBackground,
        ]);
      return;
    }
  }, []);
  const selectPlayer = useCallback(
    (id: string) => {
      // Serialize writes without disabling unrelated controls or reloading images.
      const selection = selectionWrites.current.then(async () => {
        setError("");
        try {
          await api("players.select", { id });
          settingsRef.current = { ...settingsRef.current, activePlayer: id };
          setData((current) => ({
            ...current,
            settings: { ...current.settings, activePlayer: id },
          }));
        } catch (e) {
          setError(String(e));
        }
      });
      selectionWrites.current = selection;
      return selection;
    },
    [setError],
  );
  const reorderPlayers = useCallback(
    (ids: string[]) => {
      const revision = ++playerOrderRevision.current;
      const ranks = new Map(ids.map((id, index) => [id, index]));
      setData((current) => ({
        ...current,
        players: [...current.players].sort(
          (a, b) =>
            (ranks.get(a.uuid) ?? ids.length) -
            (ranks.get(b.uuid) ?? ids.length),
        ),
      }));
      return queueSettingsWrite(async () => {
        setError("");
        try {
          const players = await api<Player[]>("players.reorder", { ids });
          if (revision === playerOrderRevision.current)
            setData((current) => ({ ...current, players }));
        } catch (error) {
          setError(String(error));
          if (revision !== playerOrderRevision.current) return;
          try {
            const players = await api<Player[]>("players.list");
            if (revision === playerOrderRevision.current)
              setData((current) => ({ ...current, players }));
          } catch (reloadError) {
            setError(String(reloadError));
          }
        }
      });
    },
    [queueSettingsWrite, setError],
  );
  const selectVersion = useCallback(
    (version: Version) => {
      const selection = selectionWrites.current.then(async () => {
        setError("");
        const settings = settingsRef.current;
        const directory = version.directory ?? settings.activeDir;
        if (
          settings.activeDir === directory &&
          settings.activeVersion === version.id
        )
          return;
        try {
          // Only a directory change needs another list; selection never changes
          // the catalog or images already displayed by the management page.
          const nextVersions =
            directory === settings.activeDir
              ? null
              : await api<Version[]>("versions.list", { directory });
          const selected = await api<Settings>("versions.select", {
            id: version.id,
            directory,
          });
          // Selecting a version may reset LAN settings, but never edits the
          // directory list. Preserve its identity so All keeps its focused row.
          settingsRef.current = {
            ...settingsRef.current,
            ...selected,
            gameDirs: settingsRef.current.gameDirs,
            activeDir: directory,
            activeVersion: version.id,
          };
          setData((current) => ({
            ...current,
            settings: {
              ...current.settings,
              ...selected,
              gameDirs: current.settings.gameDirs,
              activeDir: directory,
              activeVersion: version.id,
            },
          }));
          if (nextVersions) setVersions(nextVersions);
          notify("已选择游戏版本");
        } catch (e) {
          setError(String(e));
        }
      });
      selectionWrites.current = selection;
      return selection;
    },
    [notify, setError],
  );
  const run = useCallback(
    async <T,>(action: () => Promise<T>, message?: string) => {
      setPending((count) => count + 1);
      setError("");
      try {
        // Subsequent actions (including launch) use the persisted selection.
        await selectionWrites.current;
        const result = await action();
        if (message) notify(message);
        return result;
      } catch (e) {
        setError(String(e));
        return undefined;
      } finally {
        setPending((count) => count - 1);
      }
    },
    [notify, setError],
  );
  const navigate = useCallback(
    (next: NavigationEntry, sourcePage?: Page) => {
      if (navigating.current) return;
      const current = navigationRef.current;
      const nextPage = navigationPage(next);
      if (
        sourcePage &&
        navigationPage(current.route) !== sourcePage &&
        nextPage !== sourcePage
      )
        return;
      // An explicit route replaces the target page's child, even if it is hidden.
      const guard =
        next === current.pages[nextPage]
          ? null
          : navigationGuards.current.get(nextPage);
      if (!guard) {
        setNavigation((current) => navigateTo(current, next, sourcePage));
        return;
      }
      navigating.current = true;
      void run(async () => {
        try {
          if (await guard())
            setNavigation((current) => navigateTo(current, next, sourcePage));
        } finally {
          navigating.current = false;
        }
      });
    },
    [run],
  );
  const setPage = useCallback((page: Page, sourcePage?: Page) => {
    if (!navigating.current)
      setNavigation((current) => switchPage(current, page, sourcePage));
  }, []);
  const openResources = useCallback(
    (tab: ResourceTab) => navigate({ page: "resources", tab }),
    [navigate],
  );
  const openVersionPage = useCallback(
    (kind: VersionPage, version: Version) =>
      navigate({ page: "versions", detail: { kind, version } }),
    [navigate],
  );
  const openPlayerLogin = useCallback(
    (login: PlayerLoginKind) => navigate({ page: "players", login }),
    [navigate],
  );
  const update = useCallback(
    async (op: string, p: unknown = {}, message?: string) => {
      const result = await api(op, p);
      invalidateImages(mutationImagePaths(op, p, result, dataRef.current));
      await refresh();
      if (message) notify(message);
      return result;
    },
    [refresh, notify],
  );
  const mutate = useCallback(
    (op: string, p: unknown = {}, message?: string) =>
      run(() => update(op, p, message)),
    [run, update],
  );
  const autoSaveSettings = useCallback(
    (previous: Settings, next: Settings) => {
      const changes = changedValues(previous, next);
      const write = queueSettingsWrite(async () => {
        const saved = await api<Settings>("settings.save", {
          ...settingsRef.current,
          ...changes,
        });
        const settings = {
          ...playerPreviewDefaults,
          ...backgroundDefaults,
          ...launchSettingDefaults,
          ...saved,
          titlebarTabs: saved.titlebarTabs ?? fallback.titlebarTabs,
          interfaceMotion: saved.interfaceMotion ?? fallback.interfaceMotion,
        };
        // Resolve bg.png/bg.jpg again when switching back to the config directory.
        const backgroundPath =
          settings.backgroundType === "default"
            ? "backgroundType" in changes
              ? (await api<Bootstrap>("bootstrap")).backgroundPath || ""
              : undefined
            : ["local", "remote"].includes(settings.backgroundType)
              ? settings.background
              : "";
        settingsRef.current = settings;
        setData((current) => ({
          ...current,
          settings,
          ...(backgroundPath !== undefined ? { backgroundPath } : {}),
        }));
        return settings;
      });
      if ("isolation" in changes)
        void write
          .then(() => refresh())
          .catch((error) => setError(String(error)));
      return write;
    },
    [queueSettingsWrite, refresh, setError],
  );
  const save = useCallback(
    async (settings: Settings) => {
      await autoSaveSettings(settingsRef.current, settings);
      await refresh();
    },
    [autoSaveSettings, refresh],
  );
  const loadVersionSettings = useCallback(
    async (version: Pick<Version, "id" | "directory">) => {
      await flushAutoSaves();
      return queueSettingsWrite(() =>
        api<VersionSettings>("versions.settings.get", {
          id: version.id,
          directory: version.directory,
        }),
      );
    },
    [queueSettingsWrite],
  );
  const autoSaveVersionSettings = useCallback(
    (
      version: Pick<Version, "id" | "directory">,
      previous: VersionSettings,
      next: VersionSettings,
    ) => {
      const changes = changedValues(previous, next);
      const gameChanges = changedValues(previous.settings, next.settings);
      const write = queueSettingsWrite(async () => {
        const latest = await api<VersionSettings>("versions.settings.get", {
          id: version.id,
          directory: version.directory,
        });
        return api<VersionSettings>("versions.settings.save", {
          id: version.id,
          directory: version.directory,
          config: {
            ...latest,
            ...changes,
            settings: { ...latest.settings, ...gameChanges },
          },
        });
      });
      if (
        "useGlobal" in changes ||
        "independentGroups" in changes ||
        "isolation" in gameChanges
      )
        void write
          .then(() => refresh())
          .catch((error) => setError(String(error)));
      return write;
    },
    [queueSettingsWrite, refresh, setError],
  );
  const saveJavaPaths = useCallback(
    (paths: string[], removedPath?: string, version?: Version) => {
      return queueSettingsWrite(async () => {
        const saved = await api<string[]>("java.paths.save", {
          paths,
          removedPath,
          ...(version && {
            versionId: version.id,
            directory: version.directory,
          }),
        });
        if (!version) {
          settingsRef.current = withJavaPaths(
            settingsRef.current,
            saved,
            removedPath,
          );
          setData((current) => ({
            ...current,
            settings: withJavaPaths(current.settings, saved, removedPath),
          }));
        }
        return saved;
      });
    },
    [queueSettingsWrite],
  );
  useEffect(() => {
    let active = true;
    setPending((count) => count + 1);
    void refresh()
      .then(() => {
        if (active) setInitialized(true);
      })
      .catch((error) => {
        if (active) setStartupError(String(error));
      })
      .finally(() => setPending((count) => count - 1));
    return () => {
      active = false;
    };
  }, [refresh]);
  const localDataResultShown = useRef(false);
  useEffect(() => {
    if (!initialized || !data.localDataResult || localDataResultShown.current)
      return;
    localDataResultShown.current = true;
    setPage("settings");
    if (data.localDataResult.success) notify(data.localDataResult.message);
    else setError(data.localDataResult.message);
  }, [initialized, data.localDataResult, setPage, notify, setError]);
  useEffect(() => {
    if (!initialized) return;
    const media = matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      document.documentElement.dataset.theme =
        data.settings.theme === "system"
          ? media.matches
            ? "dark"
            : "light"
          : data.settings.theme;
      document.documentElement.dataset.accent = data.settings.accent;
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [data.settings.theme, data.settings.accent, initialized]);
  useLayoutEffect(() => {
    if (initialized) setInterfaceMotion(data.settings.interfaceMotion);
  }, [data.settings.interfaceMotion, initialized]);
  const clearError = useCallback(() => setError(""), [setError]);
  const value = useMemo<AppState>(
    () => ({
      initialized,
      startupError,
      data,
      versions,
      versionsRevision,
      showAllVersions,
      setShowAllVersions,
      allVersions,
      favorites,
      page,
      setPage,
      route,
      pageRoutes: navigation.pages,
      recentPages: navigation.recent,
      navigate,
      openVersionPage,
      openResources,
      openPlayerLogin,
      setNavigationGuard,
      busy,
      error,
      notify,
      clearError,
      refresh,
      selectPlayer,
      reorderPlayers,
      selectVersion,
      run,
      mutate,
      update,
      save,
      autoSaveSettings,
      loadVersionSettings,
      autoSaveVersionSettings,
      reportError: setError,
      saveJavaPaths,
    }),
    [
      initialized,
      startupError,
      data,
      versions,
      versionsRevision,
      showAllVersions,
      allVersions,
      favorites,
      page,
      setPage,
      route,
      navigation.pages,
      navigation.recent,
      navigate,
      openVersionPage,
      openResources,
      openPlayerLogin,
      setNavigationGuard,
      busy,
      error,
      notify,
      clearError,
      refresh,
      selectPlayer,
      reorderPlayers,
      selectVersion,
      run,
      mutate,
      update,
      save,
      autoSaveSettings,
      loadVersionSettings,
      autoSaveVersionSettings,
      setError,
      saveJavaPaths,
    ],
  );
  const notificationValue = useMemo(
    () => ({ notifications, dismissNotification }),
    [notifications, dismissNotification],
  );
  return (
    <Context.Provider value={value}>
      <NotificationsContext.Provider value={notificationValue}>
        <TaskProvider
          initialized={initialized}
          refresh={refresh}
          reportError={setError}
        >
          {children}
        </TaskProvider>
      </NotificationsContext.Provider>
    </Context.Provider>
  );
}
// A retained page must keep its own route while shared data continues updating.
export function PageRouteProvider({
  route,
  children,
}: {
  route: NavigationEntry;
  children: ReactNode;
}) {
  const app = useApp();
  const page = navigationPage(route);
  const navigate = useCallback(
    (entry: NavigationEntry) => app.navigate(entry, page),
    [app.navigate, page],
  );
  const setPage = useCallback(
    (nextPage: Page) => app.setPage(nextPage, page),
    [app.setPage, page],
  );
  const value = useMemo<AppState>(
    () => ({
      ...app,
      route,
      page,
      navigate,
      setPage,
      openResources: (tab) => navigate({ page: "resources", tab }),
      openVersionPage: (kind, version) =>
        navigate({ page: "versions", detail: { kind, version } }),
      openPlayerLogin: (login) => navigate({ page: "players", login }),
    }),
    [app, route, page, navigate, setPage],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useApp() {
  const app = useContext(Context);
  if (!app) throw new Error("App provider missing");
  return app;
}
