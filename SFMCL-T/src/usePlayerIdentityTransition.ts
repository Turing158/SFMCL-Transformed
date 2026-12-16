import {
  animateInterface,
  interfaceMotionEnabled,
  interfaceMotionTravel,
} from "./interfaceMotion";
import { useLayoutEffect, useRef } from "react";
import { usePageActive } from "./PageActivity";

const transitionTiming: KeyframeAnimationOptions = {
  duration: 260,
  easing: "cubic-bezier(0.22, 0.8, 0.25, 1)",
  fill: "both",
};

const exitTiming: KeyframeAnimationOptions = {
  duration: 200,
  easing: "cubic-bezier(0.22, 0.8, 0.25, 1)",
  fill: "both",
};

type RelativeRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

type ActionSnapshot = {
  key: string;
  scope: string;
  height: number;
  stageNode: HTMLElement | null;
  items: Map<string, { rect: RelativeRect; node: HTMLElement }>;
};

type KindSnapshot = {
  key: string;
  scope: string;
  node: HTMLElement;
};

function sanitizeClone<T extends HTMLElement>(element: T): T {
  const clone = element.cloneNode(true) as T;
  clone.removeAttribute("id");
  clone.removeAttribute("data-tooltip");
  clone.querySelectorAll("[id],[data-tooltip]").forEach((node) => {
    node.removeAttribute("id");
    node.removeAttribute("data-tooltip");
  });
  return clone;
}

function captureActions(
  stage: HTMLElement,
  key: string,
  scope: string,
): ActionSnapshot {
  const stageRect = stage.getBoundingClientRect();
  const child = stage.firstElementChild as HTMLElement | null;
  const items = new Map<string, { rect: RelativeRect; node: HTMLElement }>();
  stage.querySelectorAll<HTMLElement>("[data-player-action]").forEach((el) => {
    const action = el.dataset.playerAction;
    if (!action) return;
    const rect = el.getBoundingClientRect();
    items.set(action, {
      rect: {
        left: rect.left - stageRect.left,
        top: rect.top - stageRect.top,
        width: rect.width,
        height: rect.height,
      },
      node: sanitizeClone(el),
    });
  });
  return {
    key,
    scope,
    height: stageRect.height,
    stageNode: child ? sanitizeClone(child) : null,
    items,
  };
}

function isStandardActions(key: string) {
  return key === "standard" || key === "standard-online";
}

export function usePlayerIdentityTransition({
  kindKey,
  actionsKey,
  scope = "",
}: {
  kindKey: string;
  actionsKey: string;
  scope?: string;
}) {
  const pageActive = usePageActive();
  const kindHostRef = useRef<HTMLSpanElement>(null);
  const kindCurrentRef = useRef<HTMLSpanElement>(null);
  const actionsStageRef = useRef<HTMLDivElement>(null);

  const previousKind = useRef<KindSnapshot | null>(null);
  const stopKind = useRef(() => {});

  const previousActions = useRef<ActionSnapshot | null>(null);
  const stopActions = useRef(() => {});

  useLayoutEffect(() => {
    const host = kindHostRef.current;
    const current = kindCurrentRef.current;
    if (!pageActive || !host || !current) {
      stopKind.current();
      stopKind.current = () => {};
      previousKind.current = null;
      return;
    }

    const last = previousKind.current;
    const changed = !!last && last.scope === scope && last.key !== kindKey;

    if (!changed) {
      previousKind.current = {
        key: kindKey,
        scope,
        node: sanitizeClone(current),
      };
      return;
    }

    stopKind.current();
    stopKind.current = () => {};

    if (!interfaceMotionEnabled()) {
      previousKind.current = {
        key: kindKey,
        scope,
        node: sanitizeClone(current),
      };
      return;
    }

    const travel = interfaceMotionTravel();
    const ghost = document.createElement("span");
    ghost.className = "players-kind-outgoing";
    ghost.setAttribute("aria-hidden", "true");
    ghost.inert = true;
    ghost.append(sanitizeClone(last.node));
    host.append(ghost);

    const animations = [
      animateInterface(
        ghost,
        [
          { opacity: 1, transform: "translateY(0) scale(1)" },
          {
            opacity: 0,
            transform: `translateY(${-8 * travel}px) scale(${1 - 0.04 * travel})`,
          },
        ],
        { ...transitionTiming, id: "sfmcl-t-player-kind-out" },
      ),
      animateInterface(
        current,
        [
          {
            opacity: 0,
            transform: `translateY(${8 * travel}px) scale(${1 - 0.04 * travel})`,
          },
          { opacity: 1, transform: "translateY(0) scale(1)" },
        ],
        { ...transitionTiming, id: "sfmcl-t-player-kind-in" },
      ),
    ];

    previousKind.current = {
      key: kindKey,
      scope,
      node: sanitizeClone(current),
    };

    const cleanup = () => {
      animations.forEach((animation) => animation.cancel());
      ghost.remove();
    };
    stopKind.current = cleanup;
    void Promise.allSettled(
      animations.map((animation) => animation.finished),
    ).then(() => {
      if (stopKind.current === cleanup) {
        cleanup();
        stopKind.current = () => {};
      }
    });
  }, [kindKey, scope, pageActive]);

  useLayoutEffect(() => {
    const stage = actionsStageRef.current;
    if (!pageActive || !stage || actionsKey === "hidden") {
      stopActions.current();
      stopActions.current = () => {};
      previousActions.current = null;
      return;
    }

    const last = previousActions.current;
    const changed = !!last && last.scope === scope && last.key !== actionsKey;

    if (!changed) {
      previousActions.current = captureActions(stage, actionsKey, scope);
      return;
    }

    stopActions.current();
    stopActions.current = () => {};

    const next = captureActions(stage, actionsKey, scope);
    previousActions.current = next;

    if (!interfaceMotionEnabled()) return;

    const travel = interfaceMotionTravel();
    const animations: Animation[] = [];
    const ghosts: HTMLElement[] = [];

    if (isStandardActions(last.key) && isStandardActions(actionsKey)) {
      const currentElements = new Map<string, HTMLElement>();
      stage
        .querySelectorAll<HTMLElement>("[data-player-action]")
        .forEach((el) => {
          const action = el.dataset.playerAction;
          if (action) currentElements.set(action, el);
        });

      // Animate newly entering and repositioned action buttons.
      currentElements.forEach((el, action) => {
        const before = last.items.get(action);
        const after = next.items.get(action);
        if (!before) {
          animations.push(
            animateInterface(
              el,
              [
                {
                  opacity: 0,
                  transform: `translateY(${4 * travel}px) scale(${1 - 0.14 * travel})`,
                },
                { opacity: 1, transform: "translateY(0) scale(1)" },
              ],
              { ...transitionTiming, id: `sfmcl-t-player-action-in-${action}` },
            ),
          );
          return;
        }
        if (!after) return;
        const dx = before.rect.left - after.rect.left;
        const dy = before.rect.top - after.rect.top;
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
          animations.push(
            animateInterface(
              el,
              [
                {
                  transform: `translate(${dx * travel}px, ${dy * travel}px)`,
                },
                { transform: "translate(0, 0)" },
              ],
              {
                ...transitionTiming,
                id: `sfmcl-t-player-action-move-${action}`,
              },
            ),
          );
        }
      });

      // Animate exiting action buttons in place.
      last.items.forEach((before, action) => {
        if (currentElements.has(action)) return;
        const ghost = document.createElement("div");
        ghost.className = "players-action-item-outgoing";
        ghost.setAttribute("aria-hidden", "true");
        ghost.inert = true;
        ghost.style.left = `${before.rect.left}px`;
        ghost.style.top = `${before.rect.top}px`;
        ghost.style.width = `${before.rect.width}px`;
        ghost.style.height = `${before.rect.height}px`;
        ghost.append(sanitizeClone(before.node));
        stage.append(ghost);
        ghosts.push(ghost);
        animations.push(
          animateInterface(
            ghost,
            [
              { opacity: 1, transform: "translateY(0) scale(1)" },
              {
                opacity: 0,
                transform: `translateY(${-4 * travel}px) scale(${1 - 0.14 * travel})`,
              },
            ],
            { ...exitTiming, id: `sfmcl-t-player-action-out-${action}` },
          ),
        );
      });
    } else {
      const incoming = stage.firstElementChild as HTMLElement | null;
      if (last.stageNode) {
        const ghost = document.createElement("div");
        ghost.className = "players-actions-outgoing";
        ghost.setAttribute("aria-hidden", "true");
        ghost.inert = true;
        ghost.append(sanitizeClone(last.stageNode));
        stage.append(ghost);
        ghosts.push(ghost);
        animations.push(
          animateInterface(
            ghost,
            [
              { opacity: 1, transform: "translateY(0) scale(1)" },
              {
                opacity: 0,
                transform: `translateY(${-8 * travel}px) scale(${1 - 0.03 * travel})`,
              },
            ],
            { ...transitionTiming, id: "sfmcl-t-player-actions-out" },
          ),
        );
      }
      if (incoming) {
        animations.push(
          animateInterface(
            incoming,
            [
              {
                opacity: 0,
                transform: `translateY(${8 * travel}px) scale(${1 - 0.03 * travel})`,
              },
              { opacity: 1, transform: "translateY(0) scale(1)" },
            ],
            { ...transitionTiming, id: "sfmcl-t-player-actions-in" },
          ),
        );
      }
    }

    if (Math.abs(last.height - next.height) > 0.5) {
      animations.push(
        animateInterface(
          stage,
          [{ height: `${last.height}px` }, { height: `${next.height}px` }],
          { ...transitionTiming, id: "sfmcl-t-player-actions-height" },
        ),
      );
    }

    const cleanup = () => {
      animations.forEach((animation) => animation.cancel());
      ghosts.forEach((ghost) => ghost.remove());
    };
    stopActions.current = cleanup;
    void Promise.allSettled(
      animations.map((animation) => animation.finished),
    ).then(() => {
      if (stopActions.current === cleanup) {
        cleanup();
        stopActions.current = () => {};
      }
    });
  }, [actionsKey, scope, pageActive]);

  useLayoutEffect(
    () => () => {
      stopKind.current();
      stopActions.current();
    },
    [],
  );

  return { kindHostRef, kindCurrentRef, actionsStageRef };
}
