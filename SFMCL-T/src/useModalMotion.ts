import { animateInterface, interfaceMotionReduced } from "./interfaceMotion";
import { useCallback, useLayoutEffect, useRef } from "react";
import type { RefObject } from "react";
import { useKeepPageMounted, usePageActive } from "./PageActivity";

const easing = "cubic-bezier(0.22, 0.8, 0.25, 1)";
const drawerEnterEasing = "cubic-bezier(0.22, 1, 0.36, 1)";
const drawerContentEasing = "cubic-bezier(0.22, 0.8, 0.25, 1)";

function drawerMotionParts(dialog: HTMLDialogElement) {
  return Array.from(dialog.children).filter(
    (element): element is HTMLElement =>
      element instanceof HTMLElement &&
      element.matches(
        "header, .modal-body-viewport, .modal-body, .modal-footer",
      ),
  );
}

export type ModalVariant = "dialog" | "drawer";

export function useModalMotion(
  ref: RefObject<HTMLDialogElement | null>,
  onClose: () => void,
  closeDisabled: boolean,
  variant: ModalVariant = "dialog",
) {
  const pageActive = usePageActive();
  useKeepPageMounted(true);
  const latest = useRef({ onClose, closeDisabled, variant });
  latest.current = { onClose, closeDisabled, variant };
  const animations = useRef<Animation[]>([]);
  const closing = useRef(false);

  const stop = useCallback(() => {
    animations.current.forEach((animation) => animation.cancel());
    animations.current = [];
  }, []);

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog || !pageActive) return;
    const trigger = document.activeElement;
    const isDrawer = latest.current.variant === "drawer";
    const enterDuration = isDrawer ? 240 : 220;
    const content = isDrawer ? drawerMotionParts(dialog) : [];
    closing.current = false;
    delete dialog.dataset.closing;
    dialog.showModal();
    dialog
      .querySelector<HTMLElement>("[data-modal-autofocus]")
      ?.focus({ preventScroll: true });
    const contentAnimations = content.map((element, index) =>
      animateInterface(
        element,
        interfaceMotionReduced()
          ? [{ opacity: 0 }, { opacity: 1 }]
          : [
              {
                opacity: 0,
                transform: "translateX(12px)",
              },
              { opacity: 1, transform: "translateX(0)" },
            ],
        {
          id: `sfmcl-t-modal-drawer-content-enter-${index}`,
          delay: index * 18,
          duration: enterDuration - index * 18,
          easing: drawerContentEasing,
          fill: "both",
        },
      ),
    );
    animations.current = [
      animateInterface(
        dialog,
        interfaceMotionReduced()
          ? [{ opacity: 0 }, { opacity: 1 }]
          : isDrawer
            ? [
                { opacity: 0.25, transform: "translateX(100%)" },
                { opacity: 1, transform: "translateX(0)" },
              ]
            : [
                { opacity: 0, transform: "translateY(8px) scale(0.99)" },
                { opacity: 1, transform: "translateY(0) scale(1)" },
              ],
        {
          id: "sfmcl-t-modal-enter",
          duration: enterDuration,
          easing: isDrawer ? drawerEnterEasing : easing,
          fill: "both",
        },
      ),
      animateInterface(dialog, [{ opacity: 0 }, { opacity: 1 }], {
        id: "sfmcl-t-modal-backdrop-enter",
        pseudoElement: "::backdrop",
        duration: enterDuration,
        fill: "both",
      }),
      ...contentAnimations,
    ];
    const entering = animations.current;
    void Promise.all(entering.map((animation) => animation.finished)).then(
      () => {
        if (animations.current === entering) stop();
      },
      () => {},
    );
    return () => {
      dialog.close();
      stop();
      if (trigger instanceof HTMLElement && trigger.isConnected)
        trigger.focus({ preventScroll: true });
    };
  }, [ref, stop, pageActive]);

  useLayoutEffect(() => {
    if (!closeDisabled || !closing.current) return;
    stop();
    closing.current = false;
    if (ref.current) delete ref.current.dataset.closing;
  }, [closeDisabled, ref, stop]);

  return useCallback(() => {
    const dialog = ref.current;
    if (!dialog || closing.current || latest.current.closeDisabled)
      return false;
    const isDrawer = latest.current.variant === "drawer";
    const exitDuration = isDrawer ? 200 : 180;
    const style = getComputedStyle(dialog);
    const from = { opacity: style.opacity, transform: style.transform };
    const contentFrom = isDrawer
      ? drawerMotionParts(dialog).map((element) => {
          const style = getComputedStyle(element);
          return {
            element,
            opacity: style.opacity,
            transform: style.transform,
          };
        })
      : [];
    const backdropOpacity = getComputedStyle(dialog, "::backdrop").opacity;
    stop();
    closing.current = true;
    dialog.dataset.closing = "true";
    const contentAnimations = contentFrom.map(
      ({ element, opacity, transform }) =>
        animateInterface(
          element,
          interfaceMotionReduced()
            ? [{ opacity }, { opacity: 0 }]
            : [
                { opacity, transform },
                { opacity: 0, transform: "translateX(12px)" },
              ],
          {
            id: "sfmcl-t-modal-drawer-content-exit",
            duration: exitDuration,
            easing: drawerContentEasing,
            fill: "both",
          },
        ),
    );
    animations.current = [
      animateInterface(
        dialog,
        interfaceMotionReduced()
          ? [{ opacity: from.opacity }, { opacity: 0 }]
          : isDrawer
            ? [from, { opacity: 0, transform: "translateX(100%)" }]
            : [from, { opacity: 0, transform: "translateY(8px) scale(0.98)" }],
        {
          id: "sfmcl-t-modal-exit",
          duration: exitDuration,
          easing,
          fill: "both",
        },
      ),
      animateInterface(dialog, [{ opacity: backdropOpacity }, { opacity: 0 }], {
        id: "sfmcl-t-modal-backdrop-exit",
        pseudoElement: "::backdrop",
        duration: exitDuration,
        fill: "both",
      }),
      ...contentAnimations,
    ];
    const exiting = animations.current;
    void Promise.all(exiting.map((animation) => animation.finished)).then(
      () => {
        if (animations.current !== exiting || latest.current.closeDisabled)
          return;
        // React may defer unmounting after onClose. Close the native dialog
        // first and retain the exit fill until cleanup to prevent a flash.
        dialog.close();
        latest.current.onClose();
      },
      () => {},
    );
    return true;
  }, [ref, stop]);
}
