import { api, confirmAction, pick } from "./api";
import type { Settings } from "./types";

type Directory = Settings["gameDirs"][number];
type Selection =
  | { kind: "registered"; directory: Directory }
  | {
      kind: "preview";
      directory: Directory;
      root: string;
      versionCount: number;
      readOnly: boolean;
    };

export async function selectGameDirectory(
  gameDirs: Directory[],
  title: string,
) {
  const selected = await pick(true, undefined, { title });
  if (!selected) return null;
  const result = await api<Selection>("game-directories.preview", {
    path: selected,
  });
  const path = result.directory.path;
  if (result.kind === "registered") return { gameDirs, path };
  const message = [
    "添加这个游戏目录？",
    "游戏数据位置：" + result.root,
    "检测到 " + result.versionCount + " 个游戏版本。",
  ];
  if (result.readOnly)
    message.push("当前位置只读，安装或更新游戏需要写入权限。");
  if (!(await confirmAction(message.join("\n")))) return null;
  return { gameDirs: [...gameDirs, result.directory], path };
}
