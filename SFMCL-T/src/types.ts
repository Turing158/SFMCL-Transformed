import type { InterfaceMotion } from "./interfaceMotion";
import type {
  Player3DBackgroundType,
  PlayerPreviewMode,
} from "./playerPreview";
import type { Player3DAction } from "./player3dActions";

export interface GameSettings {
  javaPath: string;
  javaPaths: string[];
  autoMemory: boolean;
  memoryMb: number;
  isolation: boolean;
  fullscreen: boolean;
  width: number;
  height: number;
  windowTitle: string;
  customInfo: string;
  windowMode: "default" | "center" | "remember" | "maximized" | "custom";
  windowMonitor: string;
  windowX: number;
  windowY: number;
  launcherAction: "keep" | "minimize" | "tray";
  restoreLauncher: boolean;
  preLaunchCommand: CommandSettings;
  postExitCommand: CommandSettings;
  serverEnabled: boolean;
  serverHost: string;
  serverPort: number;
  quickPlayEnabled: boolean;
  quickPlayWorld: string;
  processPriority: "idle" | "belowNormal" | "normal" | "aboveNormal" | "high";
  jvmArgsEnabled: boolean;
  jvmArgs: string;
  gameArgs: string;
  offlineLan: boolean;
}
export interface CommandSettings {
  enabled: boolean;
  shell: "cmd" | "powershell" | "sh";
  command: string;
  workingDirectory: string;
  timeoutSeconds: number;
  continueOnFailure: boolean;
}
export interface VersionSettings {
  useGlobal: boolean;
  independentGroups?: GameSettingGroups;
  settings: GameSettings;
}
export interface GameSettingGroups {
  java: boolean;
  memory: boolean;
  window: boolean;
  advanced: boolean;
  position?: boolean;
  launcher?: boolean;
  server?: boolean;
  world?: boolean;
  process?: boolean;
  commands?: boolean;
}
export type GameSettingGroup = keyof GameSettingGroups;
export type HomeNoticeLayout = "single" | "parallel" | "masonry";
export interface NetworkProxySettings {
  mode: "system" | "direct" | "manual";
  protocol: "http" | "https" | "socks5";
  host: string;
  port: number;
  username: string;
  password: string;
}

export interface PaletteColors {
  accent: string;
  sidebar: string;
  panel: string;
  bg: string;
}

export type CustomPalette = Record<"light" | "dark", PaletteColors>;

export interface Settings extends GameSettings {
  schemaVersion: number;
  onboardingVersion?: number;
  gameDirs: { name: string; path: string; directRoot?: boolean }[];
  activeDir: string;
  activeVersion: string;
  activePlayer: string;
  theme: string;
  accent: string;
  customPalette?: CustomPalette | null;
  interfaceMotion: InterfaceMotion;
  titlebarTabs: boolean;
  autoUpdate: boolean;
  backgroundType: string;
  background: string;
  backgroundOverlayOpacity: number;
  backgroundBlur: number;
  hardwareAcceleration: boolean;
  homeCleanMode: boolean;
  homeNoticeLayout: HomeNoticeLayout;
  playerPreviewMode: PlayerPreviewMode;
  player3dFps: number;
  player3dBackgroundType: Player3DBackgroundType;
  player3dBackground: string;
  player3dAction: Player3DAction;
  downloadTaskDisplay: string;
  minecraftDownloadSource: "auto" | "official" | "bmclapi";
  autoDownloadJava: boolean;
  downloadConcurrency: number;
  downloadConnectionLimit: number;
  downloadCacheDir: string;
  networkProxy: NetworkProxySettings;
  microsoftClientId: string;
  closeOnLaunch: boolean;
}
export interface YggdrasilLogin {
  sessionId: string;
  server: string;
  serverName: string;
  profiles: { id: string; name: string }[];
}
export interface Player {
  yggdrasil?: {
    server: string;
    serverName: string;
    homepage: string;
    profileId: string;
  };
  uuid: string;
  name: string;
  online: boolean;
  skin: string;
  cape?: string;
  capes?: PlayerCape[] | null;
  slim: boolean;
}
export interface PlayerCape {
  id: string;
  name: string;
  url: string;
  active: boolean;
}
export interface PlayerNameChange {
  nameChangeAllowed: boolean;
  changedAt: string | null;
  createdAt: string | null;
}
export interface Version {
  id: string;
  version: string;
  kind: string;
  loader: string;
  path: string;
  javaMajor: number;
  directory?: string;
  isolation?: boolean;
  independentSettings?: boolean;
  icon: string;
  favorite?: boolean;
  error?: string;
}
export interface FavoriteVersion extends Version {
  directory: string;
  directoryName: string;
}
export interface DatapackTarget {
  directory: string;
  versionId: string;
  worldId: string;
}
export interface DatapackBrowseTarget {
  target: DatapackTarget;
  version: Version;
}
export interface DatapackWorld {
  id: string;
  name: string;
  version: string;
}
export interface Java {
  path: string;
  version: string;
  major: number;
  architecture: string;
}
export type Status =
  | "queued"
  | "running"
  | "pausing"
  | "paused"
  | "completed"
  | "failed"
  | "cancelled";
export interface Step {
  name: string;
  status: Status;
  detail: string;
}
export interface CrashReport {
  category: string;
  requiredJavaMajor?: number;
  title: string;
  description: string;
  suggestions: string[];
  exitCode: number | null;
  logPath?: string | null;
  acknowledged: boolean;
}
export interface Job {
  nonCancellable?: boolean;
  clearable?: boolean;
  retry?:
    | { kind: "command" | "autoJava" | "modInstall" | "localModpack" | "login" }
    | { kind: "modpackUpdate"; directory: string; id: string; apply: boolean }
    | { kind: "modpackExport"; directory: string; id: string };
  id: string;
  modUpdatePath?: string;
  datapackWorld?: string;
  loaderModifyPath?: string;
  createdAt?: number;
  title: string;
  status: Status;
  steps: Step[];
  currentStep: number;
  downloadId?: string;
  error?: string;
  log: string[];
  crashReport?: CrashReport;
  commandRuns?: { preLaunch: CommandRun; postExit: CommandRun };
  gameExit?: { code: number | null; reason: string };
  launch?: {
    versionId: string;
    gameVersion: string;
    directory: string;
    playerName: string;
    offlineLan?: boolean;
    running: boolean;
  };
}
export interface CommandRun {
  status:
    "pending" | "running" | "completed" | "failed" | "cancelled" | "skipped";
  exitCode: number | null;
  durationMs: number;
  error: string | null;
}
export interface Download {
  id: string;
  title: string;
  folderDownload?: boolean;
  status: Status;
  downloaded: number;
  total: number;
  unknownSize: boolean;
  completed: number;
  failed: number;
  fileCount: number;
  speed: number;
  workers: number;
  steps: Step[];
  error?: string;
}
export interface Tasks {
  downloads: Download[];
  jobs: Job[];
}
export interface DownloadSpec {
  url: string;
  path: string;
  size?: number;
  sha1?: string;
  sha256?: string;
  sha512?: string;
}
export interface DownloadFile {
  spec: DownloadSpec;
  status: Status;
  downloaded: number;
  total?: number;
  attempts: number;
  error?: string;
}
export interface Loader {
  kind: string;
  version: string;
  metadata: Record<string, unknown>;
}
export interface ManifestVersion {
  id: string;
  type: string;
  releaseTime: string;
  url: string;
}
export interface LocalizedName {
  name: string;
  aliases: string[];
}
export interface LocalResource {
  name: string;
  localizedName?: LocalizedName | null;
  path: string;
  kind: string;
  entryType?: "file" | "resourceDirectory" | "directory";
  description: string;
  version: string;
  authors: string;
  icon: string;
  disabled: boolean;
  size: number | null;
  error?: string;
  details: Record<string, unknown>;
}
export interface Project {
  id: string;
  source: string;
  title: string;
  slug?: string;
  localizedName?: LocalizedName | null;
  description: string;
  author: string;
  icon: string;
  downloads: number;
  categories: string[];
  versions: string[];
  website: string;
  body: string;
}
export interface ResourceDependency {
  projectId: string | null;
  versionId: string | null;
  name: string | null;
  kind:
    | "mod"
    | "resourcepack"
    | "shader"
    | "modpack"
    | "datapack"
    | "world"
    | "plugin"
    | "unknown";
}
export interface ResourceFile {
  id: string;
  name: string;
  version: string;
  date: string;
  gameVersions: string[];
  loaders: string[];
  file?: DownloadSpec;
  dependencies: ResourceDependency[];
}
export interface ResourceInstallPlan {
  token: string | null;
  items: {
    projectId: string;
    versionId: string;
    name: string;
    version: string;
    kind: ResourceDependency["kind"];
    status: "install" | "installed" | "disabled";
    path: string;
    main: boolean;
  }[];
  issues: string[];
  warnings: string[];
}
export type LocalDataOperation = "migrate" | "backup" | "restore";
export interface LocalDataResult {
  kind: LocalDataOperation;
  success: boolean;
  message: string;
  path: string;
  recoveryPath?: string | null;
}
export interface BedrockBuild {
  id: string;
  version: string;
  channel: "release" | "preview" | "beta";
  packageType: "GDK" | "UWP";
}
export interface Bootstrap {
  desktopCapabilities?: {
    platform?: string;
    powershellAvailable?: boolean;
    hardwareAccelerationSetting: boolean;
    hideToTray: boolean;
  };
  localDataResult?: LocalDataResult | null;
  defaultDownloadCacheDir?: string;
  backgroundPath?: string;
  settings: Settings;
  players: Player[];
  dataDir: string;
  version: string;
}
export type Page =
  | "home"
  | "players"
  | "versions"
  | "multiplayer"
  | "resources"
  | "downloads"
  | "settings";
