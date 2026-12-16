import {
  Fragment,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
  type ReactNode,
  type HTMLAttributes,
} from "react";
import { usePageActive } from "./PageActivity";

type Range = { first: number; end: number; before: number; after: number };

// The grid still lays out real cards. Only whole rows above and below the
// window are replaced by padding, so tab order and CSS auto-fill stay intact.
export function VirtualList<T>({
  items,
  getKey,
  itemSignature,
  estimateSize,
  children,
  rootRef,
  scrollRef,
  jumpRef,
  ...props
}: Omit<HTMLAttributes<HTMLDivElement>, "children"> & {
  items: readonly T[];
  getKey: (item: T) => string;
  itemSignature?: string;
  estimateSize: number;
  children: (item: T, index: number) => ReactNode;
  rootRef?: RefObject<HTMLDivElement | null>;
  scrollRef?: RefObject<HTMLDivElement | null>;
  jumpRef?: RefObject<((index: number) => void) | null>;
}) {
  const active = usePageActive();
  const ownRoot = useRef<HTMLDivElement>(null);
  const root = rootRef ?? ownRoot;
  const count = items.length;
  const enabled = count > 10;
  const signature = useMemo(
    () => (enabled ? (itemSignature ?? JSON.stringify(items.map(getKey))) : ""),
    [enabled, itemSignature, items, getKey],
  );
  const [range, setRange] = useState<Range>({
    first: 0,
    end: 10,
    before: 0,
    after: 0,
  });
  const first = enabled && range.first < count ? range.first : 0;
  const end = enabled
    ? Math.min(count, first === range.first ? range.end : 10)
    : count;
  const layout = useRef({
    width: 0,
    columns: 1,
    gap: 0,
    estimate: estimateSize,
    sizes: new Map<number, number>(),
  });

  useLayoutEffect(() => {
    layout.current.width = 0;
    layout.current.sizes.clear();
  }, [signature, estimateSize, props.className]);

  useLayoutEffect(() => {
    const element = root.current;
    const scroller = scrollRef
      ? (scrollRef.current ?? element?.parentElement)
      : element?.closest<HTMLElement>("main[data-page]");
    if (!enabled || !active || !element || !scroller) return;
    const state = layout.current;
    const update = (jump?: number, measure = true) => {
      if (!element.clientWidth || !scroller.clientHeight) return;
      // Re-read row dimensions on mount, range changes and resize. Ordinary
      // scroll events only need the two bounding rectangles and cached sizes.
      if (measure || !state.width) {
        const css = getComputedStyle(element);
        const columns =
          css.gridTemplateColumns === "none"
            ? 1
            : css.gridTemplateColumns.split(" ").length;
        const gap = parseFloat(css.rowGap) || 0;
        if (
          state.width !== element.clientWidth ||
          columns !== state.columns ||
          gap !== state.gap
        ) {
          state.width = element.clientWidth;
          state.columns = columns;
          state.gap = gap;
          state.sizes.clear();
          state.estimate = estimateSize;
        }
        // A breakpoint change can leave a partial first row for one commit.
        if (first % columns === 0) {
          for (let i = 0; i < element.children.length; i += columns) {
            let size = 0;
            for (
              let child = i;
              child < Math.min(i + columns, element.children.length);
              child++
            )
              size = Math.max(
                size,
                (element.children[child] as HTMLElement).offsetHeight,
              );
            if (
              !size ||
              (i + columns > element.children.length &&
                first + element.children.length < count)
            )
              continue;
            const row = (first + i) / columns;
            if (first === 0 && i === 0 && !state.sizes.size)
              state.estimate = size;
            if (size === state.estimate) state.sizes.delete(row);
            else state.sizes.set(row, size);
          }
        }
      }
      const { columns, gap } = state;
      const rows = Math.ceil(count / columns);
      const stride = state.estimate + gap;
      // Most rows are uniform. Account only for measured differences instead
      // of walking thousands of records for every scroll event.
      const offset = (row: number) => {
        let y = row * stride;
        for (const [index, size] of state.sizes)
          if (index < row) y += size - state.estimate;
        return y;
      };
      const rowAt = (y: number) => {
        if (!state.sizes.size)
          return Math.max(0, Math.min(rows - 1, Math.floor(y / stride)));
        let low = 0,
          high = rows;
        while (low + 1 < high) {
          const mid = (low + high) >> 1;
          if (offset(mid) <= y) low = mid;
          else high = mid;
        }
        return low;
      };
      const top =
        scroller.getBoundingClientRect().top -
        element.getBoundingClientRect().top;
      const y = jump === undefined ? top : offset(Math.floor(jump / columns));
      if (jump !== undefined) scroller.scrollTop += y - top;
      const from = Math.max(0, rowAt(y) - 2);
      const to = Math.min(rows, rowAt(y + scroller.clientHeight) + 3);
      const next = {
        first: from * columns,
        end: Math.min(count, to * columns),
        before: offset(from),
        after: offset(rows) - offset(to),
      };
      if (
        next.first !== range.first ||
        next.end !== range.end ||
        next.before !== range.before ||
        next.after !== range.after
      )
        setRange(next);
    };
    if (jumpRef) jumpRef.current = update;
    update();
    const refresh = () => update();
    const scroll = () => update(undefined, false);
    const observer = new ResizeObserver(refresh);
    observer.observe(scroller);
    observer.observe(element);
    for (const child of element.children) observer.observe(child);
    scroller.addEventListener("scroll", scroll, { passive: true });
    return () => {
      if (jumpRef) jumpRef.current = null;
      scroller.removeEventListener("scroll", scroll);
      observer.disconnect();
    };
  }, [
    active,
    enabled,
    count,
    signature,
    estimateSize,
    props.className,
    first,
    end,
    range,
    root,
    scrollRef,
    jumpRef,
  ]);

  return (
    <div
      {...props}
      ref={root}
      data-total-items={count}
      data-first-item={first}
      style={
        enabled
          ? {
              paddingTop: range.before,
              paddingBottom: range.after,
              overflowAnchor: "none",
            }
          : undefined
      }
    >
      {items.slice(first, end).map((item, index) => (
        <Fragment key={getKey(item)}>{children(item, first + index)}</Fragment>
      ))}
    </div>
  );
}
