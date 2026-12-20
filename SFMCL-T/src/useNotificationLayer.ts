import { useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";

/** Keep notifications above native dialogs without losing their timers or focus. */
export function useNotificationLayer(
  ref: RefObject<HTMLElement | null>,
  visible: boolean,
) {
  const [host] = useState(() => {
    const element = document.createElement("div");
    element.style.display = "contents";
    return element;
  });
  const present = useRef(visible);
  present.current = visible;
  const update = useRef<((raise?: boolean) => void) | null>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const nativePopover = typeof element.showPopover === "function";
    let dialogs: HTMLDialogElement[] = [];
    let disposed = false;
    let scheduled = false;
    let promote = false;
    const sync = (raise = false) => {
      const open = [
        ...document.querySelectorAll<HTMLDialogElement>("dialog:modal"),
      ];
      dialogs = dialogs.filter((dialog) => open.includes(dialog));
      for (const dialog of open) {
        if (!dialogs.includes(dialog)) dialogs.push(dialog);
      }
      // A descendant of the active modal remains interactive rather than inert.
      const parent =
        dialogs.at(-1) ?? document.querySelector(".app") ?? document.body;
      const moved = host.parentElement !== parent;
      const opened = nativePopover && element.matches(":popover-open");
      if (opened && (moved || raise || !present.current)) element.hidePopover();
      if (moved) parent.append(host);
      if (nativePopover && present.current && !element.matches(":popover-open"))
        element.showPopover();
    };
    const schedule = (raise = false) => {
      promote ||= raise;
      if (scheduled) return;
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        if (disposed) return;
        const raise = promote;
        promote = false;
        sync(raise);
      });
    };
    const toggle = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement) || target === element) return;
      const opening = (event as ToggleEvent).newState === "open";
      if (target instanceof HTMLDialogElement) {
        dialogs = dialogs.filter((dialog) => dialog !== target);
        if (opening) dialogs.push(target);
        schedule(opening);
      } else if (opening && target.hasAttribute("popover")) schedule(true);
    };
    const observer = new MutationObserver((records) => {
      if (
        records.some((record) =>
          record.type === "attributes"
            ? record.target instanceof HTMLDialogElement
            : [...record.addedNodes, ...record.removedNodes].some(
                (node) =>
                  node instanceof Element &&
                  (node.matches("dialog") || !!node.querySelector("dialog")),
              ),
        )
      )
        schedule();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["open"],
    });
    document.addEventListener("beforetoggle", toggle, true);
    update.current = sync;
    sync();
    return () => {
      disposed = true;
      observer.disconnect();
      document.removeEventListener("beforetoggle", toggle, true);
      update.current = null;
      if (nativePopover && element.matches(":popover-open"))
        element.hidePopover();
      host.remove();
    };
  }, [host, ref]);

  useLayoutEffect(() => update.current?.(), [visible]);
  return host;
}
