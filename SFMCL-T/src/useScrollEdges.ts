import { useLayoutEffect, useState } from "react";
import type { RefObject } from "react";

export function useScrollEdges(
  list: RefObject<HTMLElement | null>,
  contentKey: string,
) {
  const [edges, setEdges] = useState({ top: false, bottom: false });

  useLayoutEffect(() => {
    const element = list.current;
    if (!element) return;

    const measure = () => {
      const top = element.scrollTop > 1;
      const bottom =
        element.scrollHeight - element.clientHeight - element.scrollTop > 1;
      setEdges((previous) =>
        previous.top === top && previous.bottom === bottom
          ? previous
          : { top, bottom },
      );
    };
    measure();

    element.addEventListener("scroll", measure, { passive: true });
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    Array.from(element.children).forEach((item) => observer.observe(item));
    return () => {
      element.removeEventListener("scroll", measure);
      observer.disconnect();
    };
  }, [list, contentKey]);

  return edges;
}
