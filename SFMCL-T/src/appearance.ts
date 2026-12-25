import { paletteVariables } from "./customPalette";
import type { Settings } from "./types";

export type Appearance = Pick<Settings, "theme" | "accent" | "customPalette">;

export const darkPreference = "(prefers-color-scheme: dark)";
export function colorScheme(theme: string) {
  return theme === "dark" ||
    (theme === "system" && matchMedia(darkPreference).matches)
    ? "dark"
    : "light";
}

let saved: Appearance | undefined;
let preview: Appearance | undefined;
let applied: string[] = [];
let frames: [string, string][] | undefined;

// Reuse the three generated SVG contours at their original pixel sizes. The
// startup screen paints before pixel-geometry.css is available.
function pixelFrames(variables: Record<string, string>) {
  if (!frames) {
    const css = getComputedStyle(document.documentElement);
    if (!css.getPropertyValue("--px-frame-line")) return;
    frames = ["", "-menu", "-small"].map((suffix) => [
      suffix,
      css.getPropertyValue("--px-frame-line" + suffix),
    ]);
  }
  for (const state of ["line", "active"]) {
    const key = "--px-frame-" + state;
    const color = encodeURIComponent(variables[key + "-color"]);
    for (const [suffix, template] of frames)
      variables[key + suffix] = template.replace(/%23[0-9a-f]{6}/i, color);
  }
}

export function applyAppearance() {
  const appearance = preview ?? saved;
  if (!appearance) return;
  const { theme, accent, customPalette } = appearance;
  const mode = colorScheme(theme);
  const root = document.documentElement;
  root.dataset.theme = mode;
  root.dataset.accent = accent;
  const colors = accent === "custom" && customPalette?.[mode];
  if (colors) {
    const variables = paletteVariables(colors);
    pixelFrames(variables);
    for (const [key, value] of Object.entries(variables))
      root.style.setProperty(key, value);
    applied = Object.keys(variables);
  } else {
    for (const key of applied) root.style.removeProperty(key);
    applied = [];
  }
}

export function setAppearance(appearance: Appearance) {
  saved = appearance;
  applyAppearance();
}

export function previewAppearance(appearance?: Appearance) {
  preview = appearance;
  applyAppearance();
}
