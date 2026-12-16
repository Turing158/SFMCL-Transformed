import { describe, expect, it } from "vitest";
import { getMemberRoute, getMemberSignal } from "./multiplayerMembers";

describe("getMemberSignal", () => {
  it("treats local members without measured latency as 4-bar green", () => {
    expect(
      getMemberSignal({ local: true, connection: "local", latency: null }),
    ).toEqual({
      bars: 4,
      tone: "good",
      latencyMs: 0,
      tooltip: "延迟 <1 ms · 本机",
    });
  });

  it("maps latency thresholds to 4-bar green/yellow/red tiers", () => {
    expect(
      getMemberSignal({ local: false, connection: "direct", latency: 24.4 }),
    ).toEqual({
      bars: 4,
      tone: "good",
      latencyMs: 24,
      tooltip: "延迟 24 ms · 流畅",
    });

    expect(
      getMemberSignal({ local: false, connection: "direct", latency: 95 }),
    ).toEqual({
      bars: 3,
      tone: "good",
      latencyMs: 95,
      tooltip: "延迟 95 ms · 良好",
    });

    expect(
      getMemberSignal({ local: false, connection: "relay", latency: 165.6 }),
    ).toEqual({
      bars: 2,
      tone: "warn",
      latencyMs: 166,
      tooltip: "延迟 166 ms · 一般",
    });

    expect(
      getMemberSignal({ local: false, connection: "relay", latency: 280 }),
    ).toEqual({
      bars: 1,
      tone: "poor",
      latencyMs: 280,
      tooltip: "延迟 280 ms · 较高",
    });
  });

  it("handles missing or invalid remote latency cleanly", () => {
    expect(
      getMemberSignal({ local: false, connection: "guest", latency: null }),
    ).toEqual({
      bars: 0,
      tone: "unknown",
      latencyMs: null,
      tooltip: "延迟暂无数据",
    });

    expect(
      getMemberSignal({ local: false, connection: "relay", latency: -5 }),
    ).toEqual({
      bars: 0,
      tone: "unknown",
      latencyMs: null,
      tooltip: "延迟暂无数据",
    });
  });
});

describe("getMemberRoute", () => {
  it("maps known connection kinds to localized capsule labels", () => {
    expect(getMemberRoute({ connection: "direct" })).toEqual({
      kind: "direct",
      label: "直连",
    });
    expect(getMemberRoute({ connection: "relay" })).toEqual({
      kind: "relay",
      label: "中继",
    });
    expect(getMemberRoute({ connection: "tunnel" })).toEqual({
      kind: "tunnel",
      label: "隧道",
    });
    expect(getMemberRoute({ connection: "local" })).toEqual({
      kind: "local",
      label: "本机",
    });
    expect(getMemberRoute({ connection: "host" })).toEqual({
      kind: "host",
      label: "房主",
    });
    expect(getMemberRoute({ connection: "guest" })).toEqual({
      kind: "guest",
      label: "好友",
    });
  });

  it("falls back to unknown for unrecognized connection kinds", () => {
    expect(getMemberRoute({ connection: "other" })).toEqual({
      kind: "unknown",
      label: "未知",
    });
  });
});
