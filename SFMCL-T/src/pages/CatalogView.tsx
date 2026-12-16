import { LayoutGrid, List } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

export type ResourceView = "list" | "grid";

export function CatalogView({
  value,
  onValueChange,
  className = "",
  "aria-controls": ariaControls,
}: {
  value: ResourceView;
  onValueChange: (value: ResourceView) => void;
  className?: string;
  "aria-controls"?: string;
}) {
  const [changed, setChanged] = useState(false);
  const previousValue = useRef(value);
  useLayoutEffect(() => {
    if (previousValue.current === value) return;
    previousValue.current = value;
    setChanged(true);
  }, [value]);
  const nextView = value === "list" ? "grid" : "list";
  const label = nextView === "grid" ? "切换为卡片视图" : "切换为列表视图";
  const Icon = nextView === "grid" ? LayoutGrid : List;

  return (
    <button
      type="button"
      className={`icon-button catalog-view ${className}`}
      data-tooltip={label}
      aria-label={label}
      aria-controls={ariaControls}
      onClick={() => onValueChange(nextView)}
    >
      <span
        key={value}
        className={`catalog-view-symbol ${changed ? "is-changing" : ""}`}
      >
        <Icon size={18} aria-hidden="true" />
      </span>
    </button>
  );
}
