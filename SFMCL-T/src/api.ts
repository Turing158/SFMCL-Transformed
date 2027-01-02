import { invoke, isTauri } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { beginStartupWork } from "./startupReadiness";
import { flushAutoSaves } from "./autoSave";
export { confirmAction } from "./confirmation";
declare global {
  interface Window {
    __SFMCL_T_LINUX_FILE_DIALOG__?: boolean;
  }
}
export const desktop = isTauri();
export async function api<T = unknown>(
  operation: string,
  payload: unknown = {},
): Promise<T> {
  if (!desktop)
    throw new Error(
      "此操作需要在 SFMCL-T 桌面应用中运行。请使用 npm run desktop 启动。",
    );
  if (
    (operation === "launch" || operation === "jobs.retry") &&
    !(await flushAutoSaves())
  )
    throw new Error(
      operation === "launch"
        ? "设置暂时无法自动保存，请稍后重试启动游戏。"
        : "设置暂时无法自动保存，请稍后重试。",
    );
  const done = beginStartupWork();
  try {
    return await invoke<T>("request", { operation, payload });
  } finally {
    done();
  }
}
export async function pick(
  directory = false,
  extensions?: string[],
  labels?: { title?: string; filterName?: string },
): Promise<string | null> {
  if (!desktop) throw new Error("文件选择器需要桌面环境");
  const options = {
    title: labels?.title,
    directory,
    multiple: false,
    filters: extensions
      ? [{ name: labels?.filterName || "文件", extensions }]
      : undefined,
  };
  const result = window.__SFMCL_T_LINUX_FILE_DIALOG__
    ? await invoke<string | null>("linux_file_dialog", { options })
    : await open(options);
  return typeof result === "string" ? result : null;
}
export function javaExecutableNames(platform = "windows") {
  return platform === "windows" ? "java.exe 或 javaw.exe" : "java";
}
export async function pickJava(platform = "windows"): Promise<string | null> {
  const windows = platform === "windows";
  const names = javaExecutableNames(platform);
  const path = await pick(false, windows ? ["exe"] : undefined, {
    title: `选择 ${names}`,
    filterName: "Java 运行环境",
  });
  if (
    path &&
    !(windows ? /(?:^|[\\/])javaw?\.exe$/i : /(?:^|\/)java$/).test(path)
  ) {
    throw new Error(`请在 Java 安装目录的 bin 文件夹中选择 ${names}。`);
  }
  return path;
}
export async function saveFile(options: {
  title: string;
  defaultPath: string;
  filterName: string;
  extensions: string[];
}): Promise<string | null> {
  if (!desktop) throw new Error("文件选择器需要桌面环境");
  const dialogOptions = {
    title: options.title,
    defaultPath: options.defaultPath,
    filters: [{ name: options.filterName, extensions: options.extensions }],
  };
  return window.__SFMCL_T_LINUX_FILE_DIALOG__
    ? invoke<string | null>("linux_file_dialog", {
        options: { ...dialogOptions, save: true },
      })
    : save(dialogOptions);
}
export async function external(url: string) {
  if (!/^https?:\/\//.test(url)) throw new Error("无效网页地址");
  if (desktop) await openUrl(url);
  else window.open(url, "_blank", "noopener,noreferrer");
}
export function bytes(value: number) {
  if (value < 1024) return `${value} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let i = -1;
  do {
    value /= 1024;
    i++;
  } while (value >= 1024 && i < 3);
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[i]}`;
}
export const statusLabel = {
  queued: "等待中",
  running: "进行中",
  pausing: "正在暂停",
  paused: "已暂停",
  completed: "已完成",
  failed: "需要处理",
  cancelled: "已取消",
};
