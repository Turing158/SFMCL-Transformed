import { animateInterface } from "../interfaceMotion";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { ResourceView } from "./CatalogView";
import { VirtualList } from "../VirtualList";

const easing = "cubic-bezier(0.22, 0.8, 0.25, 1)";

export function CatalogItems<T>({
  items,
  getKey,
  view,
  revision,
  label,
  busy,
  id,
  className = "",
  children,
}: {
  view: ResourceView;
  revision?: unknown;
  label?: string;
  busy?: boolean;
  id?: string;
  className?: string;
  items: T[];
  getKey: (item: T) => string;
  children: (item: T) => ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = root.current;
    if (!element?.getClientRects().length) return;
    const animations: Animation[] = [];
    let disposed = false;
    // Include cards mounted by the grid's initial measurement before paint.
    queueMicrotask(() => {
      if (disposed) return;
      Array.from(element.children).forEach((item, index) => {
        const delay = Math.min(index, 5) * 28;
        animations.push(
          animateInterface(
            item,
            [
              { opacity: 0, transform: "translateY(8px)" },
              { opacity: 1, transform: "translateY(0)" },
            ],
            {
              id: "sfmcl-t-catalog-item",
              duration: 240,
              delay,
              easing,
              fill: "backwards",
            },
          ),
        );
        item
          .querySelectorAll(".catalog-tags .badge")
          .forEach((badge, tagIndex) => {
            animations.push(
              animateInterface(
                badge,
                [
                  { opacity: 0, transform: "translateY(4px) scale(0.96)" },
                  { opacity: 1, transform: "translateY(0) scale(1)" },
                ],
                {
                  id: "sfmcl-t-catalog-tag",
                  duration: 200,
                  delay: delay + 60 + tagIndex * 35,
                  easing,
                  fill: "backwards",
                },
              ),
            );
          });
      });
      // Hidden catalogs stay mounted while visiting a detail page. Only a new
      // result set or view starts these animations, so returning preserves focus.
      void Promise.allSettled(
        animations.map((animation) => animation.finished),
      ).then(() => {
        animations.length = 0;
      });
    });
    return () => {
      disposed = true;
      animations.forEach((animation) => animation.cancel());
    };
  }, [revision, view]);

  return (
    <VirtualList
      rootRef={root}
      items={items}
      getKey={getKey}
      estimateSize={view === "list" ? 100 : 180}
      id={id}
      className={`catalog-projects ${view} ${className}`}
      aria-label={label}
      aria-busy={busy}
    >
      {children}
    </VirtualList>
  );
}

export function CatalogResultCount({ text }: { text: string }) {
  const [display, setDisplay] = useState({ text, previous: "", revision: 0 });
  if (display.text !== text) {
    setDisplay({
      text,
      previous: display.text,
      revision: display.revision + 1,
    });
  }
  return (
    <span className="catalog-result-count" role="status" aria-atomic="true">
      {display.previous && (
        <span
          key={`previous-${display.revision}`}
          className="catalog-count-outgoing"
          aria-hidden="true"
          onAnimationEnd={() =>
            setDisplay((current) =>
              current.revision === display.revision
                ? { ...current, previous: "" }
                : current,
            )
          }
        >
          {display.previous}
        </span>
      )}
      <span
        key={display.revision}
        className={display.revision ? "catalog-count-incoming" : ""}
      >
        {display.text}
      </span>
    </span>
  );
}
