import { Monitor, Moon, Sun } from "lucide-react";
import { PixelFrame } from "./components";
import type { Settings } from "./types";

const modes = [
  ["light", "明亮", Sun],
  ["dark", "深色", Moon],
  ["system", "跟随系统", Monitor],
] as const;

const dimensions = [
  ["forest", "主世界"],
  ["nether", "地狱"],
  ["end", "末地"],
  ["sift", "筛界"],
] as const;

type ThemePickerProps = Pick<Settings, "theme" | "accent"> & {
  onChange: (key: "theme" | "accent", value: string) => void;
};

export function ThemePicker({ theme, accent, onChange }: ThemePickerProps) {
  return (
    <div className="theme-picker">
      <div className="theme-heading">
        <h2>外观</h2>
        <div
          className="settings-segments theme-modes has-surface"
          role="group"
          aria-label="明暗模式"
        >
          <PixelFrame />
          <span className="settings-indicator has-surface" aria-hidden="true">
            <PixelFrame />
          </span>
          {modes.map(([value, label, Icon]) => (
            <button
              key={value}
              type="button"
              className={`theme-option ${value}`}
              aria-label={label}
              aria-pressed={theme === value}
              onClick={() => onChange("theme", value)}
            >
              <span>
                <Icon size={16} aria-hidden="true" />
                {label}
              </span>
            </button>
          ))}
        </div>
      </div>
      <div
        className="dimension-gallery"
        role="radiogroup"
        aria-label="主题配色"
      >
        {dimensions.map(([value, label]) => (
          <label
            key={value}
            className="dimension-card has-surface"
            data-accent={value}
          >
            <PixelFrame />
            <input
              type="radio"
              name="accent"
              value={value}
              aria-label={`${label}配色`}
              checked={accent === value}
              onChange={() => onChange("accent", value)}
            />
            <img
              className="dimension-scene"
              src={`/assets/dimensions/${value}.png`}
              width="108"
              height="48"
              alt=""
            />
            <span className="dimension-caption">
              <img
                src={`/assets/dimensions/${value}-icon.png`}
                width="20"
                height="20"
                alt=""
              />
              {label}
              <span className="dimension-swatches" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}
