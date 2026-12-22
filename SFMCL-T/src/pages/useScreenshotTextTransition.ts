import { useLayoutEffect, useRef } from "react";
import {
  animateInterface,
  interfaceMotionEnabled,
  interfaceMotionTravel,
} from "../interfaceMotion";

type TextFrame = { text: string; opacity: string; top: string };
type TextSnapshot = { key: string; text: string; frame: TextFrame };

export function useScreenshotTextTransition<T extends HTMLElement>(
  text: string,
  key: string,
  enabled = true,
) {
  const host = useRef<HTMLSpanElement>(null);
  const current = useRef<T>(null);
  const snapshot = useRef<TextSnapshot | null>(null);

  useLayoutEffect(() => {
    const container = host.current;
    const line = current.current;
    const previous = snapshot.current;
    const next: TextSnapshot = {
      key,
      text,
      frame: { text, opacity: "1", top: "0px" },
    };
    snapshot.current = next;
    if (
      !container ||
      !line ||
      !previous ||
      !enabled ||
      !interfaceMotionEnabled() ||
      (previous.key === key && previous.text === text)
    )
      return;

    const outgoing = document.createElement("span");
    outgoing.className = "screenshot-viewer-text-outgoing";
    outgoing.dataset.text = previous.frame.text;
    outgoing.setAttribute("aria-hidden", "true");
    outgoing.inert = true;
    container.append(outgoing);

    const distance = 6 * interfaceMotionTravel();
    const timing: KeyframeAnimationOptions = {
      duration: 220,
      easing: "cubic-bezier(0.22, 0.8, 0.25, 1)",
      fill: "both",
    };
    const animations = [
      animateInterface(
        outgoing,
        [
          { opacity: previous.frame.opacity, top: previous.frame.top },
          { opacity: 0, top: `${-distance}px` },
        ],
        { ...timing, id: "sfmcl-t-screenshot-text-out" },
      ),
      animateInterface(
        line,
        [
          { opacity: 0, top: `${distance}px` },
          { opacity: 1, top: "0px" },
        ],
        { ...timing, id: "sfmcl-t-screenshot-text-in" },
      ),
    ];
    let cleared = false;
    const clear = () => {
      cleared = true;
      outgoing.remove();
      animations.forEach((animation) => animation.cancel());
    };
    void Promise.all(animations.map((animation) => animation.finished)).then(
      clear,
      () => {},
    );
    return () => {
      if (!cleared) {
        // Continue rapid changes from the most visible line, with one ghost per slot.
        const incomingStyle = getComputedStyle(line);
        const outgoingStyle = getComputedStyle(outgoing);
        const useOutgoing =
          Number(outgoingStyle.opacity) > Number(incomingStyle.opacity);
        const visible = useOutgoing ? outgoingStyle : incomingStyle;
        next.frame = {
          text: useOutgoing ? previous.frame.text : text,
          opacity: visible.opacity,
          top: visible.top,
        };
      }
      clear();
    };
  }, [text, key, enabled]);

  return { host, current };
}
