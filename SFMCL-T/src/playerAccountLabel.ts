import type { Player } from "./types";

export type PlayerAccountKind = "microsoft" | "yggdrasil" | "offline";

export function playerAccountKind(player: Player): PlayerAccountKind {
  if (player.yggdrasil) return "yggdrasil";
  if (player.online) return "microsoft";
  return "offline";
}

export function playerAccountLabel(player: Player): string {
  return player.yggdrasil
    ? player.yggdrasil.serverName
    : player.online
      ? "Microsoft"
      : "离线角色";
}
