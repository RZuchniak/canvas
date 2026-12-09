import type { ReactNode, RefObject } from "react";
import { Search, X } from "lucide-react";

const isMac =
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * The search box shared by the home page and the board page: icon, field,
 * a clear button once something is typed, otherwise the Ctrl K hint.
 */
export function SearchField({
  inputRef,
  value,
  onChange,
  onOpen,
  onKeyDown,
  placeholder,
  label,
  listId,
  expanded,
  iconSize = 17,
  children,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  value: string;
  onChange(value: string): void;
  /** Focus or click: show suggestions straight away. */
  onOpen(): void;
  onKeyDown(e: React.KeyboardEvent<HTMLInputElement>): void;
  placeholder: string;
  label: string;
  listId: string;
  expanded: boolean;
  iconSize?: number;
  children?: ReactNode;
}) {
  return (
    <label className="search-box">
      <Search size={iconSize} />
      <input
        ref={inputRef}
        role="combobox"
        aria-expanded={expanded}
        aria-controls={listId}
        aria-label={label}
        placeholder={placeholder}
        value={value}
        onFocus={onOpen}
        onClick={onOpen}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
      />
      {value ? (
        <button
          aria-label="Clear search"
          onClick={(e) => {
            e.preventDefault();
            onChange("");
            inputRef.current?.focus();
          }}
        >
          <X size={14} />
        </button>
      ) : (
        <kbd>{isMac ? "⌘K" : "Ctrl K"}</kbd>
      )}
      {children}
    </label>
  );
}

/** Recently picked results, newest first, kept as ids in this browser. */
export function readRecent(key: string): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(list) ? list.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}
export function rememberRecent(key: string, id: string, keep = 8) {
  try {
    localStorage.setItem(
      key,
      JSON.stringify(
        [id, ...readRecent(key).filter((x) => x !== id)].slice(0, keep),
      ),
    );
  } catch {
    /* Private browsing: nothing to remember. */
  }
}
