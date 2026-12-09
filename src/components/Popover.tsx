import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

// A menu drawn in a layer over the whole page, placed against the button that
// opened it, so a sidebar or a scrolling list can never clip it. It flips
// above the button when there is no room below and stays inside the window.
export function Popover({
  open = true,
  anchor,
  onClose,
  align = "end",
  className = "",
  role = "menu",
  width,
  children,
}: {
  /** While false the menu plays its closing animation, then unmounts. */
  open?: boolean;
  anchor: HTMLElement | null;
  onClose(): void;
  align?: "start" | "end";
  className?: string;
  role?: string;
  width?: number;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{
    top: number;
    left: number;
    up: boolean;
  } | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const [shown, setShown] = useState(open);
  const [leaving, setLeaving] = useState(false);
  useLayoutEffect(() => {
    if (open) {
      setShown(true);
      setLeaving(false);
      return;
    }
    if (!shown) return;
    setLeaving(true);
    const t = setTimeout(() => {
      setShown(false);
      setLeaving(false);
    }, 140);
    return () => clearTimeout(t);
  }, [open]);

  useLayoutEffect(() => {
    if (!anchor || !shown) return;
    const measure = () => {
      const a = anchor.getBoundingClientRect();
      const menu = ref.current;
      const w = menu?.offsetWidth ?? width ?? 200;
      const h = menu?.offsetHeight ?? 0;
      const gap = 6;
      const up =
        a.bottom + gap + h > window.innerHeight - 8 && a.top - gap - h > 8;
      const top = up ? a.top - gap - h : a.bottom + gap;
      let left = align === "start" ? a.left : a.right - w;
      left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
      setPlace({ top: Math.max(8, top), left, up });
    };
    measure();
    // Measure again once the menu has its real size.
    const raf = requestAnimationFrame(measure);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [anchor, align, width, shown]);

  useLayoutEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || anchor?.contains(t)) return;
      closeRef.current();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeRef.current();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", key);
    };
  }, [anchor, open]);

  if (!anchor || !shown) return null;
  return createPortal(
    <div
      ref={ref}
      role={role}
      className={`dropdown popover-layer ${place?.up ? "is-up" : ""} ${leaving ? "is-leaving" : ""} ${
        align === "start" ? "from-start" : "from-end"
      } ${className}`}
      style={{
        top: place?.top ?? -9999,
        left: place?.left ?? -9999,
        width,
        visibility: place ? undefined : "hidden",
      }}
    >
      {children}
    </div>,
    document.body,
  );
}

/**
 * Keeps the last value for a moment after it is cleared, so a menu can play
 * its closing animation. Returns the value to draw and whether it is leaving.
 */
export function useLinger<T>(value: T, empty: T, ms = 140): [T, boolean] {
  const [shown, setShown] = useState(value);
  useLayoutEffect(() => {
    if (value !== empty) {
      setShown(value);
      return;
    }
    const t = setTimeout(() => setShown(empty), ms);
    return () => clearTimeout(t);
  }, [value]);
  return value !== empty ? [value, false] : [shown, shown !== empty];
}
