import { describe, expect, it } from "vitest";
import { InterfaceState } from "./windowSession";

describe("interface suspension snapshots", () => {
  it("restores nested navigation and false, null and empty draft values", () => {
    const values = {
      route: {
        page: "versions",
        detail: { kind: "settings", version: { id: "1.21" } },
      },
      collapsed: false,
      draft: "",
      selection: null,
    };
    const session = new InterfaceState(values);
    expect(session.read("route", {})).toEqual(values.route);
    expect(session.read("collapsed", true)).toBe(false);
    expect(session.read("draft", "default")).toBe("");
    expect(session.read("selection", "default")).toBeNull();
  });

  it("captures the latest committed state of retained pages and removes unmounted drafts", () => {
    const session = new InterfaceState({
      "settings/tab": "game",
      "resources/query": "fabric",
    });
    let tab = session.read("settings/tab", "launcher");
    const unmount = session.register("settings/tab", () => tab);
    tab = "about";
    expect(session.capture()).toEqual({
      "settings/tab": "about",
      "resources/query": "fabric",
    });
    unmount();
    expect(session.capture()).toEqual({ "resources/query": "fabric" });
    expect(session.read("settings/tab", "launcher")).toBe("launcher");
  });

  it("does not let an old effect cleanup remove a newer registration", () => {
    const session = new InterfaceState();
    const cleanup = session.register("query", () => "first");
    session.register("query", () => "second");
    cleanup();
    expect(session.capture()).toEqual({ query: "second" });
  });

  it("keeps only an evicted view's drafts across unmount and tray restore", () => {
    const session = new InterfaceState();
    const key = "versions:resources/query";
    const unmount = session.register(key, () => "Sodium");
    const close = session.register("resources:resources/query", () => "Fabric");
    session.preserve("versions:resources");
    unmount();
    close();
    expect(session.capture()).toEqual({ [key]: "Sodium" });
    const restored = new InterfaceState(session.capture());
    expect(restored.read(key, "")).toBe("Sodium");
    restored.register(key, () => "edited")();
    expect(restored.capture()).toEqual({});
  });
});
