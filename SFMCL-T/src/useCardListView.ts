import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { SetStateAction } from "react";
import { useSessionState } from "./windowSession";

export function useCardListView<T extends string>(
  cards: T,
  list: T,
  animate?: (update: () => void) => void,
) {
  const [wideScreen] = useState(() => window.matchMedia("(min-width: 1280px)"));
  const [view, setView] = useSessionState(
    "CardList.view",
    () => (wideScreen.matches ? cards : list),
  );
  const [wide, setWide] = useSessionState("CardList.wide", () => wideScreen.matches);
  // A view transition may commit on a later frame. Rapid changes must use
  // the latest requested layout, even while the old layout is still visible.
  const requested = useRef(view);
  const changeView = useCallback(
    (action: SetStateAction<T>) => {
      const next =
        typeof action === "function" ? action(requested.current) : action;
      if (requested.current === next) return;
      requested.current = next;
      const update = () => {
        if (requested.current === next) setView(next);
      };
      if (animate) animate(update);
      else update();
    },
    [animate],
  );

  useLayoutEffect(() => {
    // Keep manual choices until the viewport crosses the breakpoint.
    const onChange = () => {
      setWide(wideScreen.matches);
      changeView(wideScreen.matches ? cards : list);
    };
    // A released page could have missed a breakpoint change.
    if (wide !== wideScreen.matches) onChange();
    wideScreen.addEventListener("change", onChange);
    return () => wideScreen.removeEventListener("change", onChange);
  }, [wideScreen, wide, cards, list, changeView, setWide]);

  return [view, changeView] as const;
}
