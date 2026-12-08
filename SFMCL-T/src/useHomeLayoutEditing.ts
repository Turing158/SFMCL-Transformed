import { useEffect, useRef } from "react";

export function useHomeLayoutEditing({
  active,
  canEnter,
  onEnter,
}: {
  active: boolean;
  canEnter: boolean;
  onEnter: () => void;
}) {
  const surface = useRef<HTMLElement>(null);
  const latest = useRef({ canEnter, onEnter });
  latest.current = { canEnter, onEnter };

  useEffect(() => {
    const page = surface.current?.closest("main");
    if (!page || !active) return;
    let pending:
      | {
          pointer: number;
          x: number;
          y: number;
          timer: ReturnType<typeof setTimeout>;
        }
      | undefined;
    let suppressedPointer: number | undefined;
    let clickTimer: ReturnType<typeof setTimeout> | undefined;
    let focusFrame = 0;
    const cancel = () => {
      clearTimeout(pending?.timer);
      pending = undefined;
      page.removeAttribute("data-home-pressing");
    };
    const reset = () => {
      cancel();
      suppressedPointer = undefined;
      clearTimeout(clickTimer);
    };
    const down = (event: PointerEvent) => {
      reset();
      if (
        !latest.current.canEnter ||
        !event.isPrimary ||
        event.button !== 0 ||
        !(event.target instanceof Element) ||
        !page.contains(event.target)
      )
        return;
      if (event.target.closest("input, textarea, select, [contenteditable]"))
        return;
      const control = event.target.closest("button, a, [role='button']");
      if (control && !control.closest(".home-widget-row")) return;
      page.setAttribute("data-home-pressing", "true");
      pending = {
        pointer: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        timer: setTimeout(() => {
          cancel();
          if (!latest.current.canEnter) return;
          // Keep this guard alive across the editing render and until release:
          // a held news/summary button must not activate when the pointer lifts.
          suppressedPointer = event.pointerId;
          latest.current.onEnter();
        }, 500),
      };
    };
    const move = (event: PointerEvent) => {
      if (
        pending?.pointer === event.pointerId &&
        Math.hypot(event.clientX - pending.x, event.clientY - pending.y) > 8
      )
        cancel();
    };
    const up = (event: PointerEvent) => {
      if (pending?.pointer === event.pointerId) cancel();
      if (suppressedPointer === event.pointerId)
        clickTimer = setTimeout(reset, 800);
    };
    const click = (event: MouseEvent) => {
      if (suppressedPointer === undefined || event.detail === 0) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      reset();
    };
    const context = (event: Event) => {
      if (pending || suppressedPointer !== undefined) event.preventDefault();
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") cancel();
      if (
        event.key !== "F2" ||
        event.repeat ||
        !latest.current.canEnter ||
        !(event.target instanceof Element) ||
        !page.contains(event.target) ||
        (event.target instanceof Element &&
          event.target.closest("input, textarea, select, [contenteditable]"))
      )
        return;
      event.preventDefault();
      cancel();
      latest.current.onEnter();
      focusFrame = requestAnimationFrame(() =>
        page
          .querySelector<HTMLButtonElement>(".home-content-actions button")
          ?.focus({ preventScroll: true }),
      );
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", reset);
    window.addEventListener("blur", reset);
    window.addEventListener("resize", cancel);
    window.addEventListener("click", click, true);
    page.addEventListener("scroll", cancel, true);
    page.addEventListener("wheel", cancel, { passive: true });
    page.addEventListener("contextmenu", context);
    page.addEventListener("dragstart", cancel);
    window.addEventListener("keydown", keydown);
    return () => {
      reset();
      cancelAnimationFrame(focusFrame);
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", reset);
      window.removeEventListener("blur", reset);
      window.removeEventListener("resize", cancel);
      window.removeEventListener("click", click, true);
      page.removeEventListener("scroll", cancel, true);
      page.removeEventListener("wheel", cancel);
      page.removeEventListener("contextmenu", context);
      page.removeEventListener("dragstart", cancel);
      window.removeEventListener("keydown", keydown);
    };
  }, [active]);

  return surface;
}
