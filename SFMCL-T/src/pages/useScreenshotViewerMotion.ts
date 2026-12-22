import { useCallback, useLayoutEffect, useRef } from "react";
import type { RefObject } from "react";
import { animateInterface, interfaceMotionEnabled } from "../interfaceMotion";

export function useScreenshotViewerMotion(
  root: RefObject<HTMLDivElement | null>,
  onClose: () => void,
) {
  const latestClose = useRef(onClose);
  latestClose.current = onClose;
  const motion = useRef<Animation | null>(null);
  const closing = useRef(false);
  const stop = useCallback(() => {
    motion.current?.cancel();
    motion.current = null;
  }, []);

  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    closing.current = false;
    delete element.dataset.closing;
    if (interfaceMotionEnabled()) {
      const entering = animateInterface(
        element,
        [{ opacity: 0 }, { opacity: 1 }],
        {
          id: "sfmcl-t-screenshot-viewer-enter",
          duration: 220,
          easing: "cubic-bezier(0.22, 0.8, 0.25, 1)",
          fill: "both",
        },
      );
      motion.current = entering;
      void entering.finished.then(
        () => {
          if (motion.current === entering) stop();
        },
        () => {},
      );
    }
    return stop;
  }, [root, stop]);

  return useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    const element = root.current;
    const opacity = element ? getComputedStyle(element).opacity : "1";
    stop();
    if (!element || !interfaceMotionEnabled()) {
      latestClose.current();
      return;
    }
    element.dataset.closing = "true";
    const exiting = animateInterface(element, [{ opacity }, { opacity: 0 }], {
      id: "sfmcl-t-screenshot-viewer-exit",
      duration: 180,
      easing: "cubic-bezier(0.22, 0.8, 0.25, 1)",
      fill: "both",
    });
    motion.current = exiting;
    void exiting.finished.then(
      () => {
        // Keep the transparent final frame until React removes the preview.
        if (motion.current === exiting) latestClose.current();
      },
      () => {},
    );
  }, [root, stop]);
}
