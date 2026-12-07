export type InterfaceMotion = "system" | "reduced" | "on" | "off";

const preference = "(prefers-reduced-motion: reduce)";
const reducedScale = 0.6;
const reducedTravel = 0.45;
const ongoing = new Set<Animation>();
const listeners = new Set<() => void>();
let saved: InterfaceMotion = "on";
let draft: InterfaceMotion | undefined;
let current: Exclude<InterfaceMotion, "system"> = "on";
let media: MediaQueryList | undefined;

function apply() {
  const mode = draft ?? saved;
  const next =
    mode === "reduced"
      ? "reduced"
      : mode === "off" || (mode === "system" && media?.matches)
        ? "off"
        : "on";
  const root = document.documentElement;
  root.dataset.interfaceMotion = next;
  if (next === "reduced") {
    root.style.setProperty("--interface-motion-scale", String(reducedScale));
    root.style.setProperty("--interface-motion-travel", String(reducedTravel));
  } else {
    root.style.removeProperty("--interface-motion-scale");
    root.style.removeProperty("--interface-motion-travel");
  }
  if (current === next) return;
  current = next;
  if (!interfaceMotionEnabled()) {
    for (const animation of ongoing) {
      if (animation.playState !== "idle") animation.finish();
    }
  }
  listeners.forEach((listener) => listener());
}

export function initializeInterfaceMotion(mode: InterfaceMotion | undefined) {
  const query = matchMedia(preference);
  media = query;
  query.addEventListener("change", apply);
  setInterfaceMotion(mode);
  return () => query.removeEventListener("change", apply);
}

export function setInterfaceMotion(mode: InterfaceMotion = "on") {
  saved = mode;
  apply();
}

export function previewInterfaceMotion(mode?: InterfaceMotion) {
  draft = mode;
  apply();
}

export function interfaceMotionEnabled() {
  return current !== "off";
}

export function effectiveInterfaceMotion() {
  return current;
}

export function interfaceMotionReduced() {
  return current === "reduced";
}

export function interfaceMotionDuration(duration: number) {
  return interfaceMotionReduced() ? duration * reducedScale : duration;
}

export function interfaceMotionTravel() {
  return interfaceMotionReduced() ? reducedTravel : 1;
}

export function subscribeInterfaceMotion(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// Keep the Animation contract for callers that await the final frame or clean
// up on finish. The essential-motion marker also protects scripted feedback.
export function animateInterface(
  element: Element,
  frames: Keyframe[] | PropertyIndexedKeyframes,
  options: KeyframeAnimationOptions,
) {
  if (element.closest("[data-essential-motion]"))
    return element.animate(frames, options);

  if (!interfaceMotionEnabled()) {
    const animation = element.animate(frames, {
      ...options,
      duration: 0,
      delay: 0,
      endDelay: 0,
    });
    animation.finish();
    return animation;
  }
  const animation = element.animate(
    frames,
    interfaceMotionReduced()
      ? {
          ...options,
          duration:
            typeof options.duration === "number"
              ? interfaceMotionDuration(options.duration)
              : options.duration,
          delay: interfaceMotionDuration(options.delay ?? 0),
          endDelay: interfaceMotionDuration(options.endDelay ?? 0),
        }
      : options,
  );
  ongoing.add(animation);
  const remove = () => ongoing.delete(animation);
  void animation.finished.then(remove, remove);
  return animation;
}
