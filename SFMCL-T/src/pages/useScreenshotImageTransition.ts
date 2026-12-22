import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import {
  animateInterface,
  interfaceMotionEnabled,
  subscribeInterfaceMotion,
} from "../interfaceMotion";

export function useScreenshotImageTransition(
  stage: RefObject<HTMLDivElement | null>,
  path: string,
) {
  const image = useRef<HTMLImageElement>(null);
  const outgoing = useRef<HTMLCanvasElement | null>(null);
  const pendingPath = useRef<string | null>(null);
  const animations = useRef<Animation[]>([]);
  const [hasOutgoing, setHasOutgoing] = useState(false);

  const clear = useCallback((update = true) => {
    animations.current.forEach((animation) => animation.cancel());
    animations.current = [];
    outgoing.current?.remove();
    outgoing.current = null;
    pendingPath.current = null;
    if (update) setHasOutgoing(false);
  }, []);

  const prepare = useCallback(
    (nextPath: string) => {
      const current = image.current;
      const previous = outgoing.current;
      const currentStyle = current && getComputedStyle(current);
      const previousStyle = previous && getComputedStyle(previous);
      const keepPrevious =
        previous &&
        (!current ||
          !current.complete ||
          !current.naturalWidth ||
          Number(previousStyle!.opacity) > Number(currentStyle!.opacity));
      let frame = keepPrevious ? previous : null;
      let opacity = keepPrevious ? previousStyle!.opacity : "1";

      if (
        !frame &&
        current?.complete &&
        current.naturalWidth &&
        current.naturalHeight
      ) {
        const frozen = document.createElement("canvas");
        frozen.width = current.naturalWidth;
        frozen.height = current.naturalHeight;
        try {
          const context = frozen.getContext("2d");
          if (context) {
            context.drawImage(current, 0, 0);
            frozen.style.width = `${current.clientWidth}px`;
            frozen.style.height = `${current.clientHeight}px`;
            frozen.style.transform = currentStyle!.transform;
            frame = frozen;
            opacity = currentStyle!.opacity;
          }
        } catch {
          // A failed snapshot must not block navigation to the next image.
        }
      }

      clear();
      if (!frame || !stage.current || !interfaceMotionEnabled()) return;
      frame.className = "screenshot-viewer-image-outgoing";
      frame.setAttribute("aria-hidden", "true");
      frame.inert = true;
      frame.style.opacity = opacity;
      stage.current.append(frame);
      outgoing.current = frame;
      pendingPath.current = nextPath;
      setHasOutgoing(true);
    },
    [clear, stage],
  );

  const onLoad = useCallback(() => {
    const current = image.current;
    const previous = outgoing.current;
    if (!current || current.dataset.path !== pendingPath.current || !previous)
      return;
    if (!interfaceMotionEnabled()) {
      clear();
      return;
    }
    const timing: KeyframeAnimationOptions = {
      duration: 220,
      easing: "cubic-bezier(0.22, 0.8, 0.25, 1)",
      fill: "both",
    };
    const next = [
      animateInterface(
        previous,
        [{ opacity: previous.style.opacity }, { opacity: 0 }],
        { ...timing, id: "sfmcl-t-screenshot-image-out" },
      ),
      animateInterface(current, [{ opacity: 0 }, { opacity: 1 }], {
        ...timing,
        id: "sfmcl-t-screenshot-image-in",
      }),
    ];
    animations.current = next;
    void Promise.allSettled(next.map((animation) => animation.finished)).then(
      () => {
        if (animations.current === next) clear();
      },
    );
  }, [clear]);

  useLayoutEffect(() => {
    if (pendingPath.current && pendingPath.current !== path) clear();
  }, [clear, path]);

  useLayoutEffect(() => {
    const unsubscribe = subscribeInterfaceMotion(() => {
      if (!interfaceMotionEnabled()) clear();
    });
    return () => {
      unsubscribe();
      clear(false);
    };
  }, [clear]);

  return { image, prepare, onLoad, clear, hasOutgoing };
}
