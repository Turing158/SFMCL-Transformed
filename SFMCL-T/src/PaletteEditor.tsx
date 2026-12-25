import { useEffect, useId, useState } from "react";
import { RotateCcw } from "lucide-react";
import { Input } from "./controls";
import { parseColor } from "./customPalette";
import { useKeepPageMounted } from "./PageActivity";
import type { CustomPalette, PaletteColors, Settings } from "./types";

const fields = [
  ["accent", "主题强调色"],
  ["sidebar", "窗口框架色"],
  ["panel", "面板颜色"],
  ["bg", "背景颜色"],
] as const;

// Keep the delay with the settings draft so switching modes or leaving the
// editor can't discard an edit or restore an old theme selection.
export function usePaletteEdits(
  setDraft: (update: (settings: Settings) => Settings) => void,
) {
  const [pending, setPending] = useState<Partial<CustomPalette>>({});
  const hasPending = !!(pending.light || pending.dark);
  useKeepPageMounted(hasPending);

  useEffect(() => {
    if (!hasPending) return;
    const timer = window.setTimeout(() => {
      setDraft((settings) => {
        if (!settings.customPalette) return settings;
        return {
          ...settings,
          customPalette: { ...settings.customPalette, ...pending },
        };
      });
      setPending({});
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [hasPending, pending, setDraft]);

  function update(scheme: keyof CustomPalette, colors?: PaletteColors) {
    setPending((current) => {
      const next = { ...current };
      if (colors) next[scheme] = colors;
      else delete next[scheme];
      return next;
    });
  }

  return { pending, hasPending, update };
}

// Sample the preset rules independently of the currently displayed theme.
export function readPreset(
  accent: string,
  scheme: keyof CustomPalette,
): PaletteColors {
  const sample = document.createElement("span");
  sample.hidden = true;
  sample.className = "palette-sample";
  sample.dataset.accent = accent;
  sample.dataset.theme = scheme;
  document.body.append(sample);
  const css = getComputedStyle(sample);
  // CSS minification can shorten #ffffff to #fff, unlike native color input.
  const color = (name: string) =>
    css
      .getPropertyValue("--" + name)
      .trim()
      .replace(/^#([\da-f])([\da-f])([\da-f])$/i, "#$1$1$2$2$3$3");
  const colors = {
    accent: color("accent"),
    sidebar: color("sidebar"),
    panel: color("panel"),
    bg: color("bg"),
  };
  sample.remove();
  return colors;
}

type PaletteEditorProps = {
  colors: PaletteColors;
  scheme: keyof CustomPalette;
  edits: ReturnType<typeof usePaletteEdits>;
  onReset: (colors: PaletteColors) => void;
};

export function PaletteEditor({
  colors,
  scheme,
  edits,
  onReset,
}: PaletteEditorProps) {
  const draft = edits.pending[scheme] ?? colors;
  const [text, setText] = useState(draft);
  const hint = useId();
  const invalid = fields.some(([key]) => !parseColor(text[key]));

  function update(key: keyof PaletteColors, value: string) {
    const next = { ...draft, [key]: parseColor(value) ?? colors[key] };
    setText((current) => ({ ...current, [key]: value }));
    const changed = fields.some(([field]) => next[field] !== colors[field]);
    edits.update(scheme, changed ? next : undefined);
  }

  return (
    <div className="palette-editor" role="group" aria-label="编辑自定义配色">
      <div className="palette-mode">
        <strong>{scheme === "light" ? "明亮" : "深色"}模式</strong>
        <span>窗口框架色用于标题栏、侧边栏和底部状态栏</span>
        <button
          type="button"
          className="palette-reset"
          data-tooltip="将当前模式恢复为主世界配色"
          onClick={() => {
            const defaults = readPreset("forest", scheme);
            edits.update(scheme);
            setText(defaults);
            onReset(defaults);
          }}
        >
          <RotateCcw size={14} aria-hidden="true" />
          恢复默认
        </button>
      </div>
      <div className="palette-grid">
        {fields.map(([key, label]) => (
          <div className="palette-field" key={key}>
            <label htmlFor={hint + key}>{label}</label>
            <span className="palette-chip">
              <span style={{ background: draft[key] }} />
              <input
                type="color"
                aria-label={label + "取色器"}
                value={draft[key]}
                onChange={(event) => update(key, event.target.value)}
              />
            </span>
            <Input
              id={hint + key}
              autoComplete="off"
              spellCheck={false}
              value={text[key]}
              aria-invalid={!parseColor(text[key])}
              aria-describedby={invalid ? hint : undefined}
              onChange={(event) => update(key, event.target.value)}
              onBlur={() => {
                setText((current) => ({
                  ...current,
                  [key]: draft[key],
                }));
              }}
            />
          </div>
        ))}
      </div>
      {invalid && (
        <p className="palette-error" role="alert" id={hint}>
          请输入六位十六进制色值，例如 #32785B
        </p>
      )}
    </div>
  );
}
