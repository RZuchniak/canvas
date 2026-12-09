import { useEffect, useMemo, useRef, useState } from "react";
import { Frame, Search, Shapes, Square, Type, X } from "lucide-react";
import type { LibraryItem, LibraryItems } from "@excalidraw/excalidraw/types";
import {
  loadIndex,
  loadItems,
  preview,
  shapeName,
  type Collection,
} from "./LibraryPanel";
import type { TreeElement } from "./ObjectTree";

type Hit =
  | { kind: "object"; el: TreeElement; label: string; detail: string }
  | { kind: "shape"; item: LibraryItem; label: string; detail: string };

const KIND: Record<string, string> = {
  frame: "Frame",
  rectangle: "Rectangle",
  ellipse: "Ellipse",
  diamond: "Diamond",
  arrow: "Arrow",
  line: "Line",
  freedraw: "Drawing",
  text: "Text",
  image: "Image",
};

const firstLine = (t: string) =>
  t.split("\n").find((l) => l.trim())?.trim() ?? "";

function Thumb({ item }: { item: LibraryItem }) {
  const [svg, setSvg] = useState("");
  useEffect(() => {
    let live = true;
    void preview(item).then((s) => live && setSvg(s));
    return () => {
      live = false;
    };
  }, [item]);
  return (
    <span
      className={`board-search-thumb${svg ? " is-ready" : ""}`}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}

/**
 * One search in the board's top bar for what's on the board (frames, text,
 * labelled shapes) and for library shapes. Ctrl+K or Cmd+K jumps to it.
 */
export function BoardSearch({
  elements,
  personal,
  editable,
  onFocusElement,
  onInsert,
}: {
  elements: readonly TreeElement[];
  personal: LibraryItems;
  editable: boolean;
  onFocusElement(el: TreeElement): void;
  onInsert(item: LibraryItem): void;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [library, setLibrary] = useState<
    Array<{ c: Collection; items: LibraryItems }>
  >([]);
  const input = useRef<HTMLInputElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const loading = useRef(false);
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const has = (text: string) => {
    const v = text.toLowerCase();
    return words.every((w) => v.includes(w));
  };

  // Load the shape collections the first time the search is used.
  const warm = () => {
    if (loading.current) return;
    loading.current = true;
    void loadIndex().then((list) =>
      Promise.all(
        list.map((c) => loadItems(c).then((items) => ({ c, items }))),
      ).then(setLibrary),
    );
  };

  const hits = useMemo<Hit[]>(() => {
    if (!words.length) return [];
    const live = elements.filter((e) => !e.isDeleted);
    const byId = new Map(live.map((e) => [e.id, e]));
    const labels = new Map<string, string>();
    for (const e of live)
      if (e.containerId && byId.has(e.containerId) && e.text)
        labels.set(e.containerId, firstLine(e.text));
    let frameNo = 0;
    const objects: Hit[] = [];
    for (const e of live) {
      if (e.containerId && byId.has(e.containerId)) continue;
      const isFrame = e.type === "frame" || e.type === "magicframe";
      if (isFrame) frameNo++;
      const label = isFrame
        ? e.name?.trim() || `Frame ${frameNo}`
        : e.type === "text"
          ? firstLine(e.text || "")
          : labels.get(e.id) || "";
      const kind = KIND[e.type] || e.type;
      if (!has(`${label} ${kind}`)) continue;
      const frame = e.frameId ? byId.get(e.frameId) : null;
      objects.push({
        kind: "object",
        el: e,
        label: label || kind,
        detail: frame
          ? `${kind} in ${frame.name?.trim() || "a frame"}`
          : kind,
      });
    }
    objects.sort(
      (a, b) =>
        Number(b.kind === "object" && b.el.type === "frame") -
        Number(a.kind === "object" && a.el.type === "frame"),
    );
    const shapes: Hit[] = [];
    const seen = new Set<string>();
    const sources: Array<{ name: string; items: LibraryItems }> = [
      { name: "Your shapes", items: personal },
      ...library.map(({ c, items }) => ({ name: c.name, items })),
    ];
    for (const { name, items } of sources)
      for (const item of items) {
        if (seen.has(item.id)) continue;
        if (!has(`${item.name || ""} ${shapeName(item.name, "")} ${name}`))
          continue;
        seen.add(item.id);
        shapes.push({
          kind: "shape",
          item,
          label: shapeName(item.name, "Shape"),
          detail: name,
        });
      }
    return [...objects.slice(0, 8), ...shapes.slice(0, 12)];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, elements, personal, library]);

  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        e.stopPropagation();
        input.current?.focus();
        setOpen(true);
        warm();
      }
    };
    const away = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", key, true);
    document.addEventListener("pointerdown", away);
    return () => {
      window.removeEventListener("keydown", key, true);
      document.removeEventListener("pointerdown", away);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const choose = (h: Hit) => {
    if (h.kind === "object") {
      setOpen(false);
      input.current?.blur();
      onFocusElement(h.el);
    } else if (editable) {
      onInsert(h.item);
    }
  };
  const objects = hits.filter((h) => h.kind === "object");
  const shapes = hits.filter((h) => h.kind === "shape");
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

  return (
    <div className="board-search global-search" ref={wrap}>
      <label className="search-box">
        <Search size={16} />
        <input
          ref={input}
          role="combobox"
          aria-expanded={open && !!words.length}
          aria-controls="board-search-results"
          aria-label="Search this board and the shape library"
          placeholder="Search board and shapes"
          value={query}
          onFocus={() => {
            setOpen(true);
            warm();
          }}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((a) => Math.min(a + 1, hits.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((a) => Math.max(a - 1, 0));
            } else if (e.key === "Enter" && hits[active]) {
              e.preventDefault();
              choose(hits[active]);
            } else if (e.key === "Escape") {
              setOpen(false);
              input.current?.blur();
            }
          }}
        />
        {query ? (
          <button
            aria-label="Clear search"
            onClick={(e) => {
              e.preventDefault();
              setQuery("");
              input.current?.focus();
            }}
          >
            <X size={14} />
          </button>
        ) : (
          <kbd>{isMac ? "⌘K" : "Ctrl K"}</kbd>
        )}
      </label>
      {open && words.length > 0 && (
        <div
          className="dropdown search-results board-search-results"
          id="board-search-results"
          role="listbox"
        >
          {!hits.length && (
            <p className="search-empty">
              Nothing on this board or in the library matches “{query.trim()}”.
            </p>
          )}
          {objects.length > 0 && (
            <div>
              <div className="dropdown-label">On this board</div>
              {objects.map((h) => {
                const i = hits.indexOf(h);
                const el = h.kind === "object" ? h.el : null;
                const Icon =
                  el?.type === "frame" || el?.type === "magicframe"
                    ? Frame
                    : el?.type === "text"
                      ? Type
                      : Square;
                return (
                  <button
                    key={el?.id}
                    role="option"
                    aria-selected={i === active}
                    className={`search-result${i === active ? " active" : ""}`}
                    onPointerEnter={() => setActive(i)}
                    onClick={() => choose(h)}
                  >
                    <Icon size={16} />
                    <span>
                      {h.label}
                      <small>{h.detail}</small>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
          {shapes.length > 0 && (
            <div>
              <div className="dropdown-label">
                <Shapes size={13} /> Library
                {!editable && <em> · view only</em>}
              </div>
              <div className="board-search-shapes">
                {shapes.map((h) => {
                  const i = hits.indexOf(h);
                  if (h.kind !== "shape") return null;
                  return (
                    <button
                      key={h.item.id}
                      role="option"
                      aria-selected={i === active}
                      disabled={!editable}
                      className={`board-search-shape${i === active ? " active" : ""}`}
                      title={`${h.label} · ${h.detail}${editable ? " · click to add" : ""}`}
                      aria-label={`Add ${h.label} from ${h.detail}`}
                      onPointerEnter={() => setActive(i)}
                      onClick={() => choose(h)}
                    >
                      <Thumb item={h.item} />
                      <span>{h.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
