import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  initializeWindowActivity,
  setWindowConcealed,
  startPolling,
  visibleFrames,
  windowVisible,
} from "./windowActivity";

const cleanup: Array<() => void> = [];
let page: EventTarget & { hidden: boolean };

function hideDocument(hidden: boolean) {
  page.hidden = hidden;
  page.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  vi.useFakeTimers();
  page = Object.assign(new EventTarget(), {
    hidden: false,
    documentElement: { toggleAttribute: vi.fn() },
  });
  vi.stubGlobal("document", page);
  vi.stubGlobal("window", new EventTarget());
  cleanup.push(initializeWindowActivity());
});

afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("WebView background activity", () => {
  it("requires both the document and native window to be visible", async () => {
    const poll = vi.fn(async () => {});
    cleanup.push(startPolling(poll, 500, { backgroundInterval: 5000 }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(poll).toHaveBeenCalledTimes(3);
    setWindowConcealed(true);
    hideDocument(true);
    hideDocument(false);
    expect(windowVisible()).toBe(false);
    await vi.advanceTimersByTimeAsync(4999);
    expect(poll).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(poll).toHaveBeenCalledTimes(4);
    setWindowConcealed(false);
    setWindowConcealed(false);
    expect(poll).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(500);
    expect(poll).toHaveBeenCalledTimes(6);
  });

  it("defers optional work even when mounted hidden and cleans up focus listeners", async () => {
    const poll = vi.fn(async () => {});
    hideDocument(true);
    const stop = startPolling(poll, 10000, { refreshOnFocus: true });
    cleanup.push(stop);
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(poll).not.toHaveBeenCalled();
    hideDocument(false);
    await vi.advanceTimersByTimeAsync(1000);
    window.dispatchEvent(new Event("blur"));
    expect(windowVisible()).toBe(true);
    window.dispatchEvent(new Event("focus"));
    expect(poll).toHaveBeenCalledTimes(2);
    stop();
    hideDocument(true);
    hideDocument(false);
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(poll).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("coalesces restores during a slow poll without overlapping requests", async () => {
    let resolve!: () => void;
    const poll = vi.fn(() => new Promise<void>((done) => (resolve = done)));
    const stop = startPolling(poll, 500, { backgroundInterval: 5000 });
    cleanup.push(stop);
    for (let i = 0; i < 3; i++) {
      setWindowConcealed(true);
      await vi.advanceTimersByTimeAsync(10000);
      setWindowConcealed(false);
    }
    expect(poll).toHaveBeenCalledTimes(1);
    resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(poll).toHaveBeenCalledTimes(2);
    hideDocument(true);
    hideDocument(false);
    stop();
    resolve();
    await vi.advanceTimersByTimeAsync(20000);
    expect(poll).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("resumes only one animation loop and never restarts a disposed one", async () => {
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
      setTimeout(() => callback(performance.now()), 16),
    );
    vi.stubGlobal("cancelAnimationFrame", clearTimeout);
    const draw = vi.fn();
    const stop = visibleFrames(draw);
    cleanup.push(stop);
    await vi.advanceTimersByTimeAsync(32);
    setWindowConcealed(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(draw).toHaveBeenCalledTimes(2);
    setWindowConcealed(false);
    hideDocument(false);
    await vi.advanceTimersByTimeAsync(16);
    expect(draw).toHaveBeenCalledTimes(3);
    stop();
    hideDocument(true);
    hideDocument(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});
