import { describe, expect, it } from "vitest";
import { contrast, paletteVariables, parseColor } from "./customPalette";

describe("custom palette", () => {
  it("normalizes six-digit HEX input and rejects partial or invalid values", () => {
    expect(parseColor(" 123aBc ")).toBe("#123abc");
    expect(parseColor("#FEDCBA")).toBe("#fedcba");
    for (const value of ["", "#abc", "#fghijk", "#30303000", "##111111", "red"])
      expect(parseColor(value)).toBeNull();
  });

  it.each([
    ["#ffff00", "#ffffff", "#ffffff", "#000000"],
    ["#000000", "#111111", "#000000", "#ffffff"],
    ["#757575", "#777777", "#747474", "#808080"],
    ["#f472e0", "#ff8888", "#210824", "#28143a"],
  ])(
    "keeps fills and adjusts text for %s on %s",
    (accent, sidebar, panel, bg) => {
      const colors = { accent, sidebar, panel, bg };
      const css = paletteVariables(colors);
      for (const [key, color] of Object.entries(colors))
        expect(css["--" + key]).toBe(color);
      for (const [fg, surface] of [
        ["ink", "panel"],
        ["ink", "pixel-well"],
        ["ink", "soft"],
        ["muted", "panel"],
        ["bg-ink", "bg"],
        ["bg-muted", "bg"],
        ["accent-text", "soft"],
        ["chrome-ink", "sidebar"],
        ["chrome-accent", "sidebar"],
        ["sidebar-muted", "sidebar"],
        ["on-accent", "accent"],
        ["on-accent", "accent-hover"],
      ]) {
        expect(
          contrast(css["--" + fg], css["--" + surface]),
          fg + " on " + surface,
        ).toBeGreaterThanOrEqual(4.5);
      }
    },
  );
});
