import type { ReactNode } from "react";

/**
 * Empty state drawn over a blurred skeleton of the content that will appear,
 * so an empty view still shows the shape of a full one.
 */
export function EmptyState({
  title,
  children,
  variant = "cards",
  compact = false,
}: {
  /** Kept for callers; empty states show text only. */
  icon?: ReactNode;
  title: string;
  children?: ReactNode;
  variant?: "cards" | "list";
  compact?: boolean;
}) {
  // Enough placeholders to fill the view, so the message sits inside the
  // shape of a full page rather than above a short row.
  const count = variant === "cards" ? (compact ? 4 : 8) : compact ? 3 : 5;
  return (
    <div
      className={`empty-state skeleton-empty skeleton-${variant}${compact ? " compact" : ""}`}
    >
      <div className="skeleton-backdrop" aria-hidden="true">
        {Array.from({ length: count }, (_, i) =>
          variant === "cards" ? (
            <div className="sk-card" key={i} style={{ "--i": i } as never}>
              <div className="sk-preview" />
              <div className="sk-line" style={{ width: `${52 + ((i * 17) % 34)}%` }} />
              <div className="sk-line short" />
            </div>
          ) : (
            <div className="sk-row" key={i} style={{ "--i": i } as never}>
              <div className="sk-avatar" />
              <div className="sk-lines">
                <div className="sk-line" />
                <div className="sk-line short" />
              </div>
            </div>
          ),
        )}
      </div>
      <div className="empty-overlay">
        <h3>{title}</h3>
        {children}
      </div>
    </div>
  );
}
