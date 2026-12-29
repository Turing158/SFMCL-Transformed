import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from "react";

export function OverlayScrollbar({
  list,
  listId,
  contentKey,
  label,
  horizontal = false,
}: {
  list: RefObject<HTMLElement | null>;
  listId: string;
  contentKey: string;
  label: string;
  horizontal?: boolean;
}) {
  const viewport = horizontal ? "clientWidth" : "clientHeight";
  const extent = horizontal ? "scrollWidth" : "scrollHeight";
  const scrollPosition = horizontal ? "scrollLeft" : "scrollTop";
  const coordinate = horizontal ? "clientX" : "clientY";
  const edge = horizontal ? "left" : "top";
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointerId: number; offset: number } | null>(null);
  const [metrics, setMetrics] = useState({ size: 0, content: 0, offset: 0 });
  const [scrolling, setScrolling] = useState(false);
  const [dragging, setDragging] = useState(false);

  useLayoutEffect(() => {
    const element = list.current;
    const bar = track.current;
    if (!element || !bar) return;
    let idle: number | undefined;
    setScrolling(false);
    setDragging(false);
    const measure = () => {
      const next = {
        size: element[viewport],
        content: element[extent],
        offset: element[scrollPosition],
      };
      setMetrics((previous) =>
        previous.size === next.size &&
        previous.content === next.content &&
        previous.offset === next.offset
          ? previous
          : next,
      );
    };
    const activity = () => {
      setScrolling(true);
      window.clearTimeout(idle);
      idle = window.setTimeout(() => setScrolling(false), 900);
    };
    const scroll = () => {
      measure();
      activity();
    };
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || element[extent] <= element[viewport]) return;
      const delta = horizontal ? event.deltaX || event.deltaY : event.deltaY;
      if (!delta) return;
      event.preventDefault();
      const unit =
        event.deltaMode === 1
          ? 16
          : event.deltaMode === 2
            ? element[viewport]
            : 1;
      element[scrollPosition] += delta * unit;
    };
    measure();
    element.addEventListener("scroll", scroll, { passive: true });
    element.addEventListener("wheel", horizontal ? wheel : activity, {
      passive: !horizontal,
    });
    // The track is beside the scrollport, so forward wheel input to the list.
    bar.addEventListener("wheel", wheel, { passive: false });
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    Array.from(element.children).forEach((item) => observer.observe(item));
    return () => {
      window.clearTimeout(idle);
      element.removeEventListener("scroll", scroll);
      element.removeEventListener("wheel", horizontal ? wheel : activity);
      bar.removeEventListener("wheel", wheel);
      observer.disconnect();
      if (drag.current && bar.hasPointerCapture(drag.current.pointerId))
        bar.releasePointerCapture(drag.current.pointerId);
      drag.current = null;
    };
  }, [list, contentKey, horizontal, viewport, extent, scrollPosition]);

  const range = Math.max(0, metrics.content - metrics.size);
  const canScroll = metrics.size > 0 && range > 1;
  const thumbSize = canScroll
    ? Math.min(
        metrics.size,
        Math.max(24, (metrics.size * metrics.size) / metrics.content),
      )
    : 0;
  const travel = Math.max(0, metrics.size - thumbSize);
  const thumbOffset = canScroll
    ? Math.max(0, Math.min(travel, (metrics.offset / range) * travel))
    : 0;

  function moveThumb(pointer: number, offset: number) {
    const element = list.current;
    const bar = track.current;
    if (!element || !bar || travel <= 0) return;
    const position = Math.max(
      0,
      Math.min(travel, pointer - bar.getBoundingClientRect()[edge] - offset),
    );
    element[scrollPosition] = (position / travel) * range;
  }

  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !canScroll || travel <= 0) return;
    event.preventDefault();
    const onThumb = event.target !== event.currentTarget;
    const offset = onThumb
      ? event[coordinate] -
        event.currentTarget.getBoundingClientRect()[edge] -
        thumbOffset
      : thumbSize / 2;
    drag.current = { pointerId: event.pointerId, offset };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
    if (!onThumb) moveThumb(event[coordinate], offset);
  }

  function endDrag(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  }

  function handleKey(event: KeyboardEvent<HTMLDivElement>) {
    const element = list.current;
    if (!element || !canScroll) return;
    const positions: Record<string, number> = {
      [horizontal ? "ArrowLeft" : "ArrowUp"]: element[scrollPosition] - 44,
      [horizontal ? "ArrowRight" : "ArrowDown"]: element[scrollPosition] + 44,
      PageUp: element[scrollPosition] - metrics.size,
      PageDown: element[scrollPosition] + metrics.size,
      Home: 0,
      End: range,
    };
    if (!(event.key in positions)) return;
    event.preventDefault();
    element[scrollPosition] = positions[event.key];
  }

  return (
    <div
      ref={track}
      className={
        horizontal
          ? "overlay-scrollbar"
          : "overlay-scrollbar sidebar-favorites-scrollbar"
      }
      role="scrollbar"
      aria-label={label}
      aria-controls={listId}
      aria-orientation={horizontal ? "horizontal" : "vertical"}
      aria-valuemin={0}
      aria-valuemax={Math.round(range)}
      aria-valuenow={Math.round(Math.max(0, Math.min(range, metrics.offset)))}
      aria-hidden={!canScroll || undefined}
      tabIndex={canScroll ? 0 : -1}
      data-scrollable={canScroll || undefined}
      data-scroll-left={
        (horizontal && canScroll && metrics.offset > 1) || undefined
      }
      data-scroll-right={
        (horizontal && canScroll && range - metrics.offset > 1) || undefined
      }
      data-scrolling={scrolling || undefined}
      data-dragging={dragging || undefined}
      onPointerDown={startDrag}
      onPointerMove={(event) => {
        if (drag.current?.pointerId === event.pointerId)
          moveThumb(event[coordinate], drag.current.offset);
      }}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      onKeyDown={handleKey}
    >
      <div
        className={
          horizontal
            ? "overlay-scrollbar-thumb"
            : "overlay-scrollbar-thumb sidebar-favorites-scrollbar-thumb"
        }
        style={
          horizontal
            ? { width: thumbSize, transform: `translateX(${thumbOffset}px)` }
            : { height: thumbSize, transform: `translateY(${thumbOffset}px)` }
        }
      />
    </div>
  );
}
