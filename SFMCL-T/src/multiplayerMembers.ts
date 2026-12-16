import type { MultiplayerMember } from "./useMultiplayer";

export type MemberSignalTone = "good" | "warn" | "poor" | "unknown";

export type MemberSignal = {
  bars: 0 | 1 | 2 | 3 | 4;
  tone: MemberSignalTone;
  latencyMs: number | null;
  tooltip: string;
};

export type MemberRouteKind =
  | "direct"
  | "relay"
  | "tunnel"
  | "local"
  | "host"
  | "guest"
  | "unknown";

export type MemberRoute = {
  kind: MemberRouteKind;
  label: string;
};

const ROUTE_LABELS: Record<MemberRouteKind, string> = {
  direct: "直连",
  relay: "中继",
  tunnel: "隧道",
  local: "本机",
  host: "房主",
  guest: "好友",
  unknown: "未知",
};

export function getMemberRoute(
  member: Pick<MultiplayerMember, "connection">,
): MemberRoute {
  const key = member.connection as MemberRouteKind;
  if (Object.hasOwn(ROUTE_LABELS, key)) {
    return { kind: key, label: ROUTE_LABELS[key] };
  }
  return { kind: "unknown", label: ROUTE_LABELS.unknown };
}

function classifyLatency(ms: number): {
  bars: 1 | 2 | 3 | 4;
  tone: Exclude<MemberSignalTone, "unknown">;
  quality: string;
} {
  if (ms <= 60) return { bars: 4, tone: "good", quality: "流畅" };
  if (ms <= 120) return { bars: 3, tone: "good", quality: "良好" };
  if (ms <= 220) return { bars: 2, tone: "warn", quality: "一般" };
  return { bars: 1, tone: "poor", quality: "较高" };
}

export function getMemberSignal(
  member: Pick<MultiplayerMember, "local" | "connection" | "latency">,
): MemberSignal {
  const validLatency =
    typeof member.latency === "number" &&
    Number.isFinite(member.latency) &&
    member.latency >= 0
      ? Math.round(member.latency)
      : null;

  const isLocal = member.local || member.connection === "local";
  if (isLocal) {
    if (validLatency === null) {
      return {
        bars: 4,
        tone: "good",
        latencyMs: 0,
        tooltip: "延迟 <1 ms · 本机",
      };
    }
    const { bars, tone } = classifyLatency(validLatency);
    return {
      bars,
      tone,
      latencyMs: validLatency,
      tooltip: `延迟 ${validLatency} ms · 本机`,
    };
  }

  if (validLatency === null) {
    return {
      bars: 0,
      tone: "unknown",
      latencyMs: null,
      tooltip: "延迟暂无数据",
    };
  }

  const { bars, tone, quality } = classifyLatency(validLatency);
  return {
    bars,
    tone,
    latencyMs: validLatency,
    tooltip: `延迟 ${validLatency} ms · ${quality}`,
  };
}
