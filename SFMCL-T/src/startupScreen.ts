import { animateInterface, interfaceMotionReduced } from "./interfaceMotion";
import { StartupAnimation } from "./startupAnimation";
import {
  closeStartupWork,
  waitForStartupPaint,
  withAbort,
} from "./startupReadiness";
import { isTauri } from "@tauri-apps/api/core";
import { setStartupWindow } from "./startupWindow";
import { startupTimeout } from "./startupTimeout";
import {
  adaptSurfacePose,
  surfaceMotionFrames,
  visibleSurface,
} from "./surfaceMotion";

// Rebuilt tray windows share the startup entrance after restoring their content.
const startupRevealDuration = 480;
const startupRevealSurface = { scale: 0.94, y: 3, opacity: 0 };

let animation: StartupAnimation | undefined;
let revealing = false;
let shown = false;
let failed = false;
let cancelTimeout = () => {};
const failure = new AbortController();

export function initializeStartupScreen() {
  const element = document.getElementById("startup-screen")!;
  cancelTimeout = startupTimeout(
    () => failStartup(new Error("准备界面超时，请重试启动。")),
    30_000,
  );
  document
    .getElementById("startup-retry")!
    .addEventListener("click", () => location.reload());
  animation = new StartupAnimation(element);
  // The original icon is already in the document, so no React code is needed.
  void Promise.all(
    [...element.querySelectorAll("img")].map((image) =>
      image.decode().catch(() => {}),
    ),
  ).then(() => animation?.start());
}

export function failStartup(error: unknown) {
  if (shown || failed) return;
  failed = true;
  failure.abort(error);
  cancelTimeout();
  document.documentElement.dataset.startup = "loading";
  const message = error instanceof Error ? error.message : String(error);
  document.getElementById("startup-error")!.hidden = false;
  document.getElementById("startup-error-message")!.textContent =
    `启动未完成：${message}`;
  document.getElementById("startup-status")!.textContent =
    "启动未完成，可以重试。";
  document.getElementById("startup-screen")!.dataset.state = "error";
  document.getElementById("startup-screen")!.style.visibility = "";
  document.getElementById("startup-close")!.hidden = !isTauri();
  document.getElementById("startup-retry")!.focus();
  void setStartupWindow("error").catch(console.error);
  void animation?.finish();
}

export async function revealStartup(root: HTMLElement, signal: AbortSignal) {
  if (revealing || shown || failed) return;
  signal = AbortSignal.any([signal, failure.signal]);
  await waitForStartupPaint(root, signal);
  if (animation) await withAbort(animation.finish(), signal);
  signal.throwIfAborted();
  await withAbort(setStartupWindow("ready"), signal);
  signal.throwIfAborted();
  // State or an image can change while the last word is being written.
  await waitForStartupPaint(root, signal);
  signal.throwIfAborted();
  // Session hooks import React. Keep them out of the small splash module graph.
  const {
    isRestoringInterface,
    restoreInterfaceFocus,
    restoreInterfaceLayout,
  } = await import("./windowSession");
  signal.throwIfAborted();
  restoreInterfaceLayout();
  if (revealing || shown || failed) return;
  revealing = true;
  closeStartupWork();
  document.documentElement.dataset.startup = "revealing";
  const splash = document.getElementById("startup-screen")!;
  let enter: Animation | undefined;
  let exit: Animation | undefined;
  try {
    enter = animateInterface(
      root,
      surfaceMotionFrames(
        adaptSurfacePose(startupRevealSurface),
        visibleSurface,
        true,
      ),
      {
        id: "sfmcl-t-startup-reveal",
        duration: startupRevealDuration,
        easing: "linear",
        fill: "both",
      },
    );
    if (isRestoringInterface()) {
      // Prepare the transparent frame before exposing the rebuilt native window.
      enter.pause();
      enter.currentTime = 0;
      getComputedStyle(root).opacity;
      await withAbort(setStartupWindow("reveal"), signal);
      enter.play();
    }
    exit = animateInterface(
      splash,
      [
        { opacity: 1, transform: "translateY(0) scale(1)" },
        {
          opacity: 0,
          transform: interfaceMotionReduced()
            ? "translateY(-4px) scale(0.985)"
            : "translateY(-10px) scale(0.96)",
        },
      ],
      {
        id: "sfmcl-t-startup-exit",
        duration: 160,
        easing: "ease-out",
        fill: "both",
      },
    );
    await withAbort(
      Promise.allSettled([enter.finished, exit.finished]),
      signal,
    );
    signal.throwIfAborted();
    shown = true;
    cancelTimeout();
  } finally {
    revealing = false;
    if (!shown) document.documentElement.dataset.startup = "loading";
    // Remove transforms so fixed menus/dialogs retain their containing block.
    // A cancelled animation's finished promise rejects even before it is awaited.
    for (const motion of [enter, exit]) {
      if (!motion) continue;
      void motion.finished.catch(() => {});
      motion.cancel();
    }
  }
  delete document.documentElement.dataset.startup;
  root.inert = false;
  root.removeAttribute("aria-hidden");
  root.removeAttribute("aria-busy");
  animation?.dispose();
  splash.remove();
  restoreInterfaceFocus();
  // Wait until the transparent reveal finishes before restoring the native
  // shadow, so the full window frame does not appear behind the splash.
  await setStartupWindow("shown").catch(console.error);
}
