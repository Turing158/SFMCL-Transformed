import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { ChevronDown, Monitor, Moon, Sun } from "lucide-react";
import { PixelFrame } from "./components";
import {
  colorScheme,
  darkPreference,
  previewAppearance,
  type Appearance,
} from "./appearance";
import {
  PaletteEditor,
  readPreset,
  type usePaletteEdits,
} from "./PaletteEditor";
import { usePageActive } from "./PageActivity";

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

function subscribeToScheme(notify: () => void) {
  const media = matchMedia(darkPreference);
  media.addEventListener("change", notify);
  return () => media.removeEventListener("change", notify);
}

type ThemePickerProps = Appearance & {
  edits: ReturnType<typeof usePaletteEdits>;
  onChange: (update: Partial<Appearance>) => void;
};

export function ThemePicker({
  theme,
  accent,
  customPalette,
  edits,
  onChange,
}: ThemePickerProps) {
  const active = usePageActive();
  const [expanded, setExpanded] = useState(false);
  const scheme = useSyncExternalStore(subscribeToScheme, () =>
    colorScheme(theme),
  );
  const editorId = useId();
  const panelLabelId = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const colors = customPalette?.[scheme];

  // Preview only while the settings page is visible. A cached page must not
  // keep the editor's temporary mode on the rest of the launcher.
  useLayoutEffect(() => {
    if (!active) {
      setExpanded(false);
      return;
    }
    previewAppearance({ theme, accent, customPalette });
  }, [theme, accent, customPalette, active]);
  useLayoutEffect(() => {
    if (active) return () => previewAppearance();
  }, [active]);

  function edit() {
    const colors = customPalette ?? {
      light: readPreset(accent, "light"),
      dark: readPreset(accent, "dark"),
    };
    setExpanded(true);
    onChange({ accent: "custom", customPalette: colors });
  }
  function close() {
    setExpanded(false);
    requestAnimationFrame(() => toggle.current?.focus({ preventScroll: true }));
  }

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
              onClick={() => onChange({ theme: value })}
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
              onChange={() => {
                setExpanded(false);
                onChange({ accent: value });
              }}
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
        <div className="custom-palette-panel has-surface" data-open={expanded}>
          <PixelFrame />
          <div className="custom-palette-row">
            <label className="custom-palette-choice" id={panelLabelId}>
              <input
                type="radio"
                name="accent"
                value="custom"
                aria-label="自定义配色"
                checked={accent === "custom"}
                onChange={() =>
                  customPalette ? onChange({ accent: "custom" }) : edit()
                }
              />
              <svg
                className="palette-icon"
                width="20"
                height="20"
                viewBox="0 0 20 20"
                shapeRendering="crispEdges"
                aria-hidden="true"
              >
                <path
                  fill="currentColor"
                  d="M6 1h8v2h4v3h2v7h-2v3h-4v2h-4v-5H6v2H2v-3H0V6h2V3h4z"
                />
                <path
                  fill="var(--panel)"
                  d="M6 3h8v2h2v2h2v5h-2v2h-4v-3H5v2H4v-2H2V7h2V5h2z"
                />
                <path fill="#e96241" d="M5 6h3v3H5z" />
                <path fill="#e7ab31" d="M10 5h3v3h-3z" />
                <path fill="#3b9ebb" d="M14 9h3v3h-3z" />
              </svg>
              自定义配色
              <span className="dimension-swatches" aria-hidden="true">
                <i style={{ background: colors?.sidebar }} />
                <i style={{ background: colors?.accent }} />
                <i style={{ background: colors?.panel }} />
              </span>
            </label>
            <button
              type="button"
              className="custom-palette-toggle"
              ref={toggle}
              aria-expanded={expanded}
              aria-controls={editorId}
              aria-label={expanded ? "收起自定义配色" : "编辑自定义配色"}
              onClick={expanded ? close : edit}
            >
              {expanded ? "收起" : "编辑"}
              <ChevronDown size={15} aria-hidden="true" />
            </button>
          </div>
          <div
            id={editorId}
            className="custom-palette-body"
            role="region"
            aria-labelledby={panelLabelId}
            aria-hidden={!expanded}
            inert={!expanded}
          >
            <div className="custom-palette-body-clip">
              <div className="custom-palette-content">
                {customPalette && (
                  <PaletteEditor
                    key={scheme}
                    scheme={scheme}
                    colors={customPalette[scheme]}
                    edits={edits}
                    onReset={(defaults) =>
                      onChange({
                        customPalette: { ...customPalette, [scheme]: defaults },
                      })
                    }
                  />
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
