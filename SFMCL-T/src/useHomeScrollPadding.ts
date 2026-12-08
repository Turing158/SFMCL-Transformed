import { useLayoutEffect, useRef } from "react";
import { usePageActive } from "./PageActivity";

export function useHomeScrollPadding(showContent: boolean) {
  const content = useRef<HTMLDivElement>(null);
  const active = usePageActive();

  useLayoutEffect(() => {
    const home = content.current;
    const page = home?.closest<HTMLElement>("main");
    const card = page
      ?.closest(".workspace")
      ?.querySelector<HTMLElement>(".launch-dock-main");
    const dock = card?.closest<HTMLElement>(".launch-dock");
    const status = dock?.querySelector<HTMLElement>(".launch-status");
    if (
      !home ||
      !page ||
      !card ||
      !dock ||
      !status ||
      !active ||
      !showContent
    ) {
      page?.style.removeProperty("--home-scroll-padding");
      return;
    }

    // Offset coordinates are independent of scrolling and painted motion.
    // All measured descendants have the positioned home as their ancestor.
    const bottom = (item: HTMLElement) => {
      let top = 0;
      let node: HTMLElement | null = item;
      while (node && node !== home) {
        top += node.offsetTop;
        const parent = node.offsetParent as HTMLElement | null;
        if (parent && parent !== home) top += parent.clientTop;
        node = parent;
      }
      return top + item.offsetHeight;
    };
    const measure = () => {
      const style = getComputedStyle(page);
      const base = parseFloat(style.getPropertyValue("--page-bottom-padding"));
      const cover = dock.offsetHeight - status.offsetHeight;
      const end = Math.max(
        ...Array.from(
          home.querySelectorAll<HTMLElement>(
            ".page-heading, .home-widget-panel, .notice-card, .notices > .helper, .notices > .inline-error, .notice-list-content > .helper",
          ),
          bottom,
        ),
        0,
      );
      const naturalEnd = home.offsetTop + end;
      const tail = Math.max(0, home.offsetHeight - end);
      const padding =
        naturalEnd > page.clientHeight - cover - 8
          ? Math.max(base, cover + 8 - tail)
          : base;
      const value = `${Math.ceil(padding)}px`;
      if (page.style.getPropertyValue("--home-scroll-padding") !== value)
        page.style.setProperty("--home-scroll-padding", value);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(home);
    // A card can finish expanding within an existing masonry grid span without
    // resizing the whole home. Measure that final frame too, so the dock gap
    // does not retain the last animation frame's rounded height.
    const observedCards = new Set<HTMLElement>();
    const observeCards = () => {
      const cards = new Set(
        home.querySelectorAll<HTMLElement>(".home-widget-panel, .notice-card"),
      );
      for (const card of observedCards) {
        if (!cards.has(card)) {
          observer.unobserve(card);
          observedCards.delete(card);
        }
      }
      for (const card of cards) {
        if (!observedCards.has(card)) {
          observedCards.add(card);
          observer.observe(card);
        }
      }
    };
    observeCards();
    const contentObserver = new MutationObserver(observeCards);
    contentObserver.observe(home, { childList: true, subtree: true });
    // Padding updates must not trigger another viewport measurement.
    observer.observe(page, { box: "border-box" });
    observer.observe(dock, { box: "border-box" });
    return () => {
      observer.disconnect();
      contentObserver.disconnect();
      page.style.removeProperty("--home-scroll-padding");
    };
  }, [active, showContent]);

  return content;
}
