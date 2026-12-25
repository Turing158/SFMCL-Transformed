import type { PaletteColors } from "./types";

export function parseColor(value: string) {
  const hex = value.trim().replace(/^#/, "");
  return /^[a-f\d]{6}$/i.test(hex) ? "#" + hex.toLowerCase() : null;
}

function channels(hex: string) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

function mix(from: string, to: string, fraction: number) {
  const target = channels(to);
  return (
    "#" +
    channels(from)
      .map((v, i) =>
        Math.round(v + (target[i] - v) * fraction)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
}

function luminance(hex: string) {
  const [r, g, b] = channels(hex).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string) {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

function foreground(surface: string) {
  return contrast("#ffffff", surface) > contrast("#000000", surface)
    ? "#ffffff"
    : "#000000";
}

// Keep the chosen fill exact. Only move foreground colors toward black or
// white when the current surface would make them hard to read.
function readable(color: string, surface: string) {
  const target = foreground(surface);
  for (let i = 0; i < 20; i++) {
    const candidate = mix(color, target, i / 20);
    if (contrast(candidate, surface) >= 4.5) return candidate;
  }
  return target;
}

// A background and a panel can have opposite brightness. Keep inset fields
// on the same side of the contrast threshold as their containing panel.
function tint(panel: string, color: string, weight: number, ink: string) {
  while (weight > 0.01) {
    const surface = mix(panel, color, weight);
    if (contrast(ink, surface) >= 4.5) return surface;
    weight /= 2;
  }
  return panel;
}

export function paletteVariables({
  accent,
  sidebar,
  panel,
  bg,
}: PaletteColors): Record<string, string> {
  const ink = readable(mix(panel, foreground(panel), 0.84), panel);
  const chrome = foreground(sidebar);
  const onAccent = foreground(accent);
  const soft = tint(panel, accent, 0.12, ink);
  const well = tint(panel, bg, 0.75, ink);
  const muted = readable(mix(panel, ink, 0.69), panel);
  const accentText = readable(accent, soft);
  const hover = mix(
    accent,
    onAccent === "#ffffff" ? "#000000" : "#ffffff",
    0.16,
  );
  return {
    "--accent": accent,
    "--sidebar": sidebar,
    "--panel": panel,
    "--bg": bg,
    "--ink": ink,
    "--bg-ink": readable(ink, bg),
    "--bg-muted": readable(muted, bg),
    "--muted": muted,
    "--line": mix(panel, muted, 0.24),
    "--soft": soft,
    "--pixel-well": well,
    "--surface-well": tint(panel, well, 0.65, ink),
    "--on-accent": onAccent,
    "--accent-hover":
      contrast(hover, accent) < 1.08 ? mix(accent, onAccent, 0.12) : hover,
    "--accent-text": accentText,
    "--chrome-ink": chrome,
    "--sidebar-muted": readable(mix(sidebar, chrome, 0.76), sidebar),
    "--chrome-accent": readable(mix(accent, chrome, 0.55), sidebar),
    "--pixel-check-shadow": mix(accent, "#000000", 0.4),
    "--px-frame-line-color": mix(panel, muted, 0.72),
    "--px-frame-active-color": accentText,
  };
}
