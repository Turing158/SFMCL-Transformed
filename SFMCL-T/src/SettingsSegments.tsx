import { PixelFrame } from "./components";

export function SettingsSegments<T extends string>({
  name,
  options,
  value,
  onChange,
}: {
  name: string;
  options: readonly (readonly [value: T, label: string, hint?: string])[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div className="settings-segments has-surface">
      <PixelFrame />
      <span className="settings-indicator has-surface" aria-hidden="true">
        <PixelFrame />
      </span>
      {options.map(([option, label, hint]) => (
        <label key={option} data-tooltip={hint}>
          <input
            type="radio"
            name={name}
            value={option}
            checked={value === option}
            aria-description={hint}
            onChange={() => onChange(option)}
          />
          <span>{label}</span>
        </label>
      ))}
    </div>
  );
}
