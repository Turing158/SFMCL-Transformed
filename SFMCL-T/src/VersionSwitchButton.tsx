import {
  animateInterface,
  interfaceMotionEnabled,
  interfaceMotionReduced,
} from "./interfaceMotion";
import { useCallback, useLayoutEffect, useRef } from "react";
import type { ComponentProps } from "react";
import { Button } from "./components";
import "./version-switch-button.css";

// Position, horizontal/upward velocity, size and material in the 15px icon.
const fragments = [
  [1, 2, -11, -25, 3, true],
  [6, 1, -3, -31, 2, true],
  [11, 3, 16, -24, 3, true],
  [1, 7, -14, -11, 3, false],
  [6, 6, 3, -22, 3, true],
  [11, 8, 19, -10, 2, false],
  [3, 11, -9, -6, 2, false],
  [8, 11, 9, -12, 3, false],
] as const;

type FragmentBurst = { element: HTMLSpanElement; animations: Animation[] };

export function VersionSwitchButton({
  children,
  className = "",
  onClick,
  disabled,
  ...props
}: ComponentProps<typeof Button>) {
  const icon = useRef<HTMLSpanElement>(null);
  const block = useRef<HTMLSpanElement>(null);
  const particles = useRef<HTMLSpanElement>(null);
  const fracture = useRef<Animation | null>(null);
  const flights = useRef(new Set<FragmentBurst>());

  const clearFeedback = useCallback((preserveFragments = false) => {
    fracture.current?.cancel();
    fracture.current = null;
    icon.current?.removeAttribute("data-breaking");
    if (preserveFragments) return;
    for (const flight of flights.current) {
      for (const animation of flight.animations) animation.cancel();
      flight.element.remove();
    }
    flights.current.clear();
  }, []);

  useLayoutEffect(() => {
    if (disabled) {
      icon.current?.removeAttribute("data-hover");
      icon.current?.removeAttribute("data-pressed");
    }
    return () => clearFeedback();
  }, [clearFeedback, disabled]);

  function press() {
    clearFeedback(true);
    icon.current?.setAttribute("data-pressed", "");
  }

  function release() {
    icon.current?.removeAttribute("data-pressed");
  }

  function breakBlock() {
    clearFeedback(true);
    release();
    if (!interfaceMotionEnabled() || interfaceMotionReduced()) return;
    const surface = icon.current;
    if (!surface || !block.current || !particles.current) return;
    surface.setAttribute("data-breaking", "");
    const timing = { duration: 340 };
    const liftOff = 0.14;
    const animation = animateInterface(
      block.current,
      [
        { opacity: 1, offset: 0, easing: "steps(1, end)" },
        { opacity: 0, offset: liftOff },
        { opacity: 0, offset: 1 },
      ],
      timing,
    );
    fracture.current = animation;
    animation.onfinish = () => {
      if (fracture.current !== animation) return;
      fracture.current = null;
      surface.removeAttribute("data-breaking");
    };

    // New clicks get their own fragments; existing flights finish uninterrupted.
    const flight: FragmentBurst = {
      element: document.createElement("span"),
      animations: [],
    };
    flight.element.className = "launch-switch-flight";
    particles.current.append(flight.element);
    flights.current.add(flight);
    for (const [x, y, vx, vy, size, sod] of fragments) {
      const chip = document.createElement("i");
      chip.className = `launch-switch-chip${sod ? " sod" : ""}`;
      Object.assign(chip.style, {
        left: `${x}px`,
        top: `${y}px`,
        width: `${size}px`,
        height: `${size}px`,
      });
      flight.element.append(chip);
      const frames: Keyframe[] = [
        {
          opacity: 0,
          translate: "0px 0px",
          offset: 0,
          easing: "steps(1, end)",
        },
      ];
      // One ballistic arc, with upright pixel fragments fading while they fall.
      for (let step = 0; step <= 24; step++) {
        const t = step / 24;
        const offsetX = Math.round(vx * t);
        const offsetY = Math.round(vy * t + 44 * t * t);
        frames.push({
          opacity: t < 0.72 ? 1 : Math.max(0, (1 - t) / 0.28),
          translate: `${offsetX}px ${offsetY}px`,
          offset: liftOff + (1 - liftOff) * t,
        });
      }
      flight.animations.push(animateInterface(chip, frames, timing));
    }
    const dispose = () => {
      flight.element.remove();
      flights.current.delete(flight);
    };
    Promise.all(flight.animations.map((item) => item.finished)).then(
      dispose,
      dispose,
    );
  }

  return (
    <Button
      {...props}
      className={`${className} launch-switch-pixels`}
      disabled={disabled}
      onPointerEnter={(event) => {
        if (!disabled && event.pointerType !== "touch")
          icon.current?.setAttribute("data-hover", "");
      }}
      onPointerLeave={() => {
        icon.current?.removeAttribute("data-hover");
        release();
      }}
      onPointerDown={(event) => {
        if (!disabled && event.isPrimary && event.button === 0) press();
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        if (event.repeat) event.preventDefault();
        else press();
      }}
      onKeyUp={(event) => {
        if (event.key === "Enter" || event.key === " ") release();
      }}
      onBlur={release}
      onClick={(event) => {
        breakBlock();
        onClick?.(event);
      }}
    >
      <span className="launch-switch-label">{children}</span>
      <span ref={icon} className="launch-switch-icon" aria-hidden="true">
        <span className="launch-switch-slot" />
        <span className="launch-switch-layer" data-layer="base" />
        <span className="launch-switch-layer" data-layer="dirt" />
        <span className="launch-switch-layer" data-layer="grass" />
        <span className="launch-switch-cracks" />
        <span ref={block} className="launch-switch-fracture" />
        <span ref={particles} className="launch-switch-fragments" />
        <svg
          className="launch-switch-chevron"
          width="15"
          height="15"
          viewBox="0 0 15 15"
        >
          <path
            d="M3 9h1V8h1V7h1V6h3v1h1v1h1v1h1v2h-1v-1h-1V9H9V8H6v1H5v1H4v1H3Z"
            shapeRendering="crispEdges"
          />
        </svg>
      </span>
    </Button>
  );
}
