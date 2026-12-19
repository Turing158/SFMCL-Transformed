import { describe, expect, it } from "vitest";
import { networkProxyDefaults, networkProxyError } from "./networkProxy";
import { prepareSettings } from "./gameSettings";
import type { Settings } from "./types";

describe("network proxy settings", () => {
  const manual = { ...networkProxyDefaults, mode: "manual" as const };
  it("accepts hostnames, IPv4 and IPv6 with supported protocols", () => {
    for (const protocol of ["http", "https", "socks5"] as const)
      for (const host of [
        "127.0.0.1",
        "proxy.example.com",
        "::1",
        "[::1]",
        " localhost ",
      ])
        expect(networkProxyError({ ...manual, protocol, host })).toBe("");
  });
  it("rejects URLs, embedded ports and invalid authentication", () => {
    for (const host of [
      "",
      "http://localhost",
      "localhost:8080",
      "user@localhost",
      "localhost/path",
      "localhost?x",
      "localhost#x",
      "bad host",
      "[::1]]",
    ])
      expect(networkProxyError({ ...manual, host })).not.toBe("");
    for (const port of [0, 65536, NaN, 1.5])
      expect(networkProxyError({ ...manual, port })).not.toBe("");
    expect(networkProxyError({ ...manual, password: "secret" })).not.toBe("");
    expect(
      networkProxyError({ ...manual, username: "用户".repeat(86) }),
    ).not.toBe("");
    expect(networkProxyError({ ...manual, username: "user\n" })).not.toBe("");
    expect(networkProxyError({ ...manual, host: "代理".repeat(43) })).not.toBe(
      "",
    );
    expect(
      networkProxyError({ ...manual, username: "user", password: "secret" }),
    ).toBe("");
  });
  it("keeps incomplete proxy edits local while saving other settings", () => {
    const saved = {
      downloadCacheDir: "",
      networkProxy: { ...manual, host: "proxy.example.com" },
      downloadConcurrency: 8,
    } as Settings;
    const draft: Settings = {
      ...saved,
      downloadConcurrency: 6,
      networkProxy: { ...manual, port: NaN },
    };
    const prepared = prepareSettings(draft, saved);
    expect(prepared.networkProxy).toEqual(saved.networkProxy);
    expect(prepared.downloadConcurrency).toBe(6);
    for (const mode of ["direct", "system"] as const) {
      draft.networkProxy = { ...draft.networkProxy, mode };
      expect(prepareSettings(draft, saved).networkProxy.mode).toBe(mode);
      expect(prepareSettings(draft, saved).networkProxy.port).toBe(7890);
    }
  });
  it("adds defaults to old settings and trims only the proxy host", () => {
    const old = { downloadCacheDir: "" } as Settings;
    expect(prepareSettings(old, old).networkProxy).toEqual(
      networkProxyDefaults,
    );
    const draft = {
      ...old,
      networkProxy: {
        ...manual,
        host: " localhost ",
        username: " user ",
        password: " pass ",
      },
    };
    expect(prepareSettings(draft, old).networkProxy).toEqual({
      ...draft.networkProxy,
      host: "localhost",
    });
  });
});
