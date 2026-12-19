import { filePathKey } from "./gameDirectories";
import type { Job, Loader } from "./types";

export const editableLoaderKinds = [
  "Forge",
  "NeoForge",
  "Fabric",
  "Quilt",
] as const;
export interface LoaderBackup {
  id: string;
  state: string;
  createdAt: number;
}
export interface LoaderModifyInfo {
  minecraft: string;
  current: Loader | null;
  canModify: boolean;
  reason: string;
  fingerprint: string;
  warnings: string[];
  backups: LoaderBackup[];
}
export function loaderLabel(loader: Loader | null) {
  return loader ? `${loader.kind} ${loader.version}` : "原版（无加载器）";
}
export function loaderChanged(before: Loader | null, after: Loader | null) {
  return before?.kind !== after?.kind || before?.version !== after?.version;
}

export function loaderModificationPathKey(path: string) {
  return filePathKey(
    path
      .replace(/^\\\\\?\\UNC\\/i, "\\\\")
      .replace(/^\\\\\?\\/, "")
      .replace(/[\\/]+$/, ""),
  );
}

export function activeLoaderModificationPaths(jobs: readonly Job[]) {
  return [
    ...new Set(
      jobs
        .filter(
          (job) =>
            job.loaderModifyPath &&
            // A failed download may still await retry; clearable marks final completion.
            !(
              job.clearable ??
              ["completed", "failed", "cancelled"].includes(job.status)
            ),
        )
        .map((job) => loaderModificationPathKey(job.loaderModifyPath!)),
    ),
  ].sort();
}
