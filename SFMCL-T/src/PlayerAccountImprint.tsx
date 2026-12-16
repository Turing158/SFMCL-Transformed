import {
  playerAccountKind,
  playerAccountLabel,
} from "./playerAccountLabel";
import type { Player } from "./types";

/**
 * Faceted Minecraft emerald mounted inside a brushed metallic pixel bezel.
 */
export function EmeraldCrestIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      shapeRendering="crispEdges"
      aria-hidden="true"
      className={className}
    >
      {/* Brushed metallic octagonal bezel */}
      <path d="M5 0h6v1H5ZM3 1h2v1H3ZM11 1h2v1h-2ZM2 2h1v1H2ZM13 2h1v1h-1ZM1 3h1v2H1ZM14 3h1v2h-1ZM0 5h1v6H0ZM15 5h1v6h-1ZM1 11h1v2H1ZM14 11h1v2h-1ZM2 13h1v1H2ZM13 13h1v1h-1ZM3 14h2v1H3ZM11 14h2v1h-2ZM5 15h6v1H5Z" fill="#5b7a6b" />
      <path d="M5 0h6v1H5ZM3 1h2v1H3ZM2 2h1v1H2ZM1 3h1v2H1ZM0 5h1v6H0Z" fill="#d9ece2" />
      <path d="M15 5h1v6h-1ZM14 11h1v2h-1ZM13 13h1v1h-1ZM11 14h2v1h-2ZM5 15h6v1H5Z" fill="#2d473b" />
      {/* Inner metallic bevel */}
      <path d="M5 1h6v1H5ZM3 2h10v1H3ZM2 3h12v10H2ZM3 13h10v1H3ZM5 14h6v1H5Z" fill="#9ebbad" />
      <path d="M5 1h6v1H5ZM3 2h3v1H3ZM2 3h2v3H2Z" fill="#effaf4" />
      <path d="M12 10h2v3h-2ZM10 13h3v1h-3ZM5 14h6v1H5Z" fill="#415f50" />
      {/* Deep emerald setting */}
      <path d="M5 2h6v1H5ZM4 3h8v1H4ZM3 4h10v8H3ZM4 12h8v1H4ZM5 13h6v1H5Z" fill="#0b5539" />
      {/* Faceted emerald body */}
      <path d="M5 3h6v1H5ZM4 4h8v8H4ZM5 12h6v1H5Z" fill="#129963" />
      {/* Upper-left luminous jewel facet */}
      <path d="M5 3h5v1H5ZM4 4h6v3H4ZM4 7h4v2H4Z" fill="#22d488" />
      {/* Inner crystalline core highlight */}
      <path d="M5 4h4v2H5ZM5 6h2v2H5Z" fill="#82f6c1" />
      {/* Mint specular glint */}
      <path d="M5 4h2v1H5ZM5 5h1v1H5Z" fill="#f2fff9" />
      {/* Deep lower-right shadow facet + internal bounce */}
      <path d="M10 6h2v6h-2ZM7 10h5v2H7ZM5 12h6v1H5Z" fill="#0c7249" />
      <path d="M10 10h1v1h-1ZM9 11h1v1H9Z" fill="#4ce89f" />
    </svg>
  );
}

/**
 * Classic Minecraft pixel diamond emblem for Yggdrasil / external auth nameplates.
 */
export function DiamondGemIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      shapeRendering="crispEdges"
      aria-hidden="true"
      className={className}
    >
      {/* Crisp pixel outline */}
      <path
        d="M5 1h6v1H5ZM3 2h2v1H3ZM11 2h2v1h-2ZM2 3h1v2H2ZM13 3h1v2h-1ZM1 5h1v4H1ZM14 5h1v4h-1ZM2 9h1v2H2ZM13 9h1v2h-1ZM3 11h1v1H3ZM12 11h1v1h-1ZM4 12h1v1H4ZM11 12h1v1h-1ZM5 13h2v1H5ZM9 13h2v1H9ZM7 14h2v1H7Z"
        fill="#14438a"
      />
      {/* Main diamond body */}
      <path
        d="M5 2h6v1H5ZM3 3h10v2H3ZM2 5h12v4H2ZM3 9h10v2H3ZM4 11h8v1H4ZM5 12h6v1H5ZM7 13h2v1H7Z"
        fill="#2b82e6"
      />
      {/* Upper-left luminous sky facet */}
      <path
        d="M5 2h5v1H5ZM3 3h8v2H3ZM2 5h7v3H2ZM3 8h4v2H3Z"
        fill="#5cc3ff"
      />
      {/* Inner crystalline highlight */}
      <path d="M4 3h5v2H4ZM3 5h4v2H3Z" fill="#aee7ff" />
      {/* Specular glint */}
      <path d="M4 4h2v1H4ZM4 5h1v1H4Z" fill="#f2fbff" />
      {/* Lower-right deep sapphire shadow facet */}
      <path
        d="M11 5h3v4h-3ZM9 9h4v2H9ZM7 11h5v1H7ZM6 12h5v1H6ZM7 13h2v1H7Z"
        fill="#1b59ba"
      />
      {/* Subtle bottom-right internal bounce */}
      <path d="M10 9h1v1h-1ZM9 10h1v1H9Z" fill="#7dd6ff" />
    </svg>
  );
}

/**
 * Chiseled raw cobblestone block emblem for offline accounts.
 */
export function RawStoneIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 14 14"
      fill="none"
      shapeRendering="crispEdges"
      aria-hidden="true"
      className={className}
    >
      {/* Outer raw stone silhouette */}
      <path
        d="M2 1h10v1h1v10h-1v1H2v-1H1V2h1Z"
        fill="var(--off-icon-border)"
      />
      {/* Base quarry stone body */}
      <path d="M2 2h10v10H2Z" fill="var(--off-icon-mid)" />
      {/* Individual chiseled cobblestone facets */}
      <path
        d="M2 2h4v3H2ZM7 2h5v4H7ZM2 6h5v3H2ZM8 7h4v5H8ZM2 10h5v2H2Z"
        fill="var(--off-icon-light)"
      />
      {/* Mortar crevices */}
      <path
        d="M6 2h1v4H6ZM2 5h4v1H2ZM7 6h5v1H7ZM7 7h1v5H7ZM2 9h5v1H2Z"
        fill="var(--off-icon-mortar)"
      />
      {/* Specular mineral highlights */}
      <path d="M2 2h2v1H2ZM7 2h3v1H7ZM2 6h2v1H2ZM8 7h2v1H8Z" fill="var(--off-icon-hi)" />
    </svg>
  );
}

/**
 * Account identity emblem / nameplate rendered inside card metadata and preview identity.
 */
export function PlayerAccountBadge({ player }: { player: Player }) {
  const kind = playerAccountKind(player);
  const label = playerAccountLabel(player);
  return (
    <span
      className="players-account-badge"
      data-account-kind={kind}
      data-tooltip={kind === "yggdrasil" && label.length > 10 ? label : undefined}
    >
      {kind === "microsoft" ? (
        <EmeraldCrestIcon className="players-account-glyph" />
      ) : kind === "yggdrasil" ? (
        <DiamondGemIcon className="players-account-glyph" />
      ) : (
        <RawStoneIcon className="players-account-glyph" />
      )}
      <span className="players-account-text">{label}</span>
    </span>
  );
}
