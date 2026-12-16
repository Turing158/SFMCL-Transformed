import { useSyncExternalStore } from "react";

// WebView2 can keep the document visible while the native window is minimized.
// Losing keyboard focus alone (e.g. to the login browser) is not a hide.
let concealed = false;
let visible = true;
const listeners = new Set<() => void>();

export function windowVisible() {
  return visible;
}

export function subscribeWindowActivity(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useWindowVisible() {
  return useSyncExternalStore(subscribeWindowActivity, windowVisible);
}

function sync() {
  const next = !concealed && !document.hidden;
  if (next === visible) return;
  visible = next;
  document.documentElement.toggleAttribute("data-window-hidden", !next);
  listeners.forEach((listener) => listener());
}

export function setWindowConcealed(value: boolean) {
  concealed = value;
  sync();
}

export function initializeWindowActivity() {
  document.addEventListener("visibilitychange", sync);
  setWindowConcealed(false);
  return () => {
    document.removeEventListener("visibilitychange", sync);
    setWindowConcealed(false);
  };
}

// Keep the effect's local state across pauses. Restart with a single frame.
export function visibleFrames(draw: FrameRequestCallback) {
  let frame = 0;
  const tick = (now: number) => {
    frame = requestAnimationFrame(tick);
    draw(now);
  };
  const update = () => {
    cancelAnimationFrame(frame);
    if (visible) frame = requestAnimationFrame(tick);
  };
  const unsubscribe = subscribeWindowActivity(update);
  update();
  return () => {
    unsubscribe();
    cancelAnimationFrame(frame);
  };
}

// The caller handles request errors. Never overlap polls or replay missed
// intervals. A restore during a request queues just one fresh snapshot.
export function startPolling(
  poll: () => Promise<void>,
  interval: number,
  {
    backgroundInterval,
    refreshOnFocus = false,
  }: {
    backgroundInterval?: number;
    refreshOnFocus?: boolean;
  } = {},
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let disposed = false;
  let resume = false;

  function schedule() {
    const delay = visible ? interval : backgroundInterval;
    if (delay !== undefined) timer = setTimeout(run, delay);
  }
  async function run() {
    if (disposed || running) return;
    clearTimeout(timer);
    running = true;
    resume = false;
    try {
      await poll();
    } finally {
      running = false;
      if (!disposed) {
        if (resume) void run();
        else schedule();
      }
    }
  }
  function onActivity() {
    clearTimeout(timer);
    if (running) resume = visible;
    else if (visible) void run();
    else schedule();
  }
  function onFocus() {
    if (visible) void run();
  }
  const unsubscribe = subscribeWindowActivity(onActivity);
  if (refreshOnFocus) window.addEventListener("focus", onFocus);
  if (visible || backgroundInterval !== undefined) void run();
  return () => {
    disposed = true;
    unsubscribe();
    clearTimeout(timer);
    if (refreshOnFocus) window.removeEventListener("focus", onFocus);
  };
}
