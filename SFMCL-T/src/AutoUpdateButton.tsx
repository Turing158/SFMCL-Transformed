import { PixelFrame } from "./components";

export function AutoUpdateButton({
  enabled,
  onToggle,
}: {
  enabled: boolean;
  onToggle: () => void;
}) {
  const mark = enabled ? "M8 12 L11 15 L16 9" : "M8 8 L12 12 L16 16";

  return (
    <button
      type="button"
      className="has-surface icon-button auto-update-button"
      aria-label="自动更新"
      aria-pressed={enabled}
      data-tooltip="自动更新"
      onClick={onToggle}
    >
      <PixelFrame />
      <svg
        className="auto-update-icon"
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        aria-hidden="true"
      >
        <g className="auto-update-arrows">
          <path d="M3 11a9 9 0 0 1 15.4-5.4L21 8M21 3v5h-5" />
          <path d="M21 13a9 9 0 0 1-15.4 5.4L3 16M3 21v-5h5" />
        </g>
        <path className="auto-update-mark" d={mark} />
      </svg>
    </button>
  );
}
