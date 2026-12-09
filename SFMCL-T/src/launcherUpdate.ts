import { api } from "./api";
import { flushAutoSaves } from "./autoSave";

let pending: Promise<string> | null = null;

/** Both entry points share a request; the backend also excludes concurrent jobs. */
export function startLauncherUpdate(version: string): Promise<string> {
  if (pending) return pending;
  pending = (async () => {
    if (!(await flushAutoSaves()))
      throw new Error("设置暂时无法保存，请稍后重试更新。");
    return api<string>("updates.install", { version });
  })().finally(() => { pending = null; });
  return pending;
}
