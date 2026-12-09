import type { ReactNode } from "react";

/**
 * An empty state drawn as a faded skeleton of what will fill the space,
 * with a short note on top. Matches the "Your shapes" empty state in the
 * library panel.
 */
export function GhostEmpty({
  title,
  children,
  rows = 4,
  compact = false,
}: {
  title: string;
  children?: ReactNode;
  rows?: number;
  compact?: boolean;
}) {
  return (
    <div className={`ghost-empty${compact ? " is-compact" : ""}`}>
      <div className="ghost-empty-rows" aria-hidden="true">
        {Array.from({ length: rows }, (_, i) => (
          <i key={i} style={{ "--w": `${[72, 54, 64, 46, 58][i % 5]}%` } as never}>
            <b />
            <s />
          </i>
        ))}
      </div>
      <div className="library-empty-note">
        <strong>{title}</strong>
        {children && <span>{children}</span>}
      </div>
    </div>
  );
}
