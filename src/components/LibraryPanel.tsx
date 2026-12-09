import { memo, useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import {
  exportToSvg,
  loadLibraryFromBlob,
  MIME_TYPES,
} from "@excalidraw/excalidraw";
import type {
  ExcalidrawImperativeAPI,
  LibraryItem,
  LibraryItems,
} from "@excalidraw/excalidraw/types";

export type Collection = {
  id: string;
  name: string;
  description: string;
  author: string;
  authorUrl: string;
  file: string;
};

const base = import.meta.env.BASE_URL || "/";
let indexPromise: Promise<Collection[]> | null = null;
const itemPromises = new Map<string, Promise<LibraryItems>>();
const previews = new Map<string, Promise<string>>();

export function loadIndex() {
  indexPromise ||= fetch(`${base}libraries/index.json`)
    .then((r) => (r.ok ? r.json() : []))
    .catch(() => []);
  return indexPromise;
}
export function loadItems(c: Collection) {
  let p = itemPromises.get(c.id);
  if (!p) {
    p = fetch(`${base}libraries/${c.file}`)
      .then((r) => r.blob())
      .then((b) => loadLibraryFromBlob(b, "published"))
      .catch(() => [] as LibraryItems);
    itemPromises.set(c.id, p);
  }
  return p;
}
/** Library names are often file-style ids like "sticky-green": show them
 * as words, "Sticky green". */
export function shapeName(name: string | undefined, fallback: string) {
  const words = (name || "").replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
  if (!words) return fallback;
  return words[0].toUpperCase() + words.slice(1);
}
export function preview(item: LibraryItem): Promise<string> {
  const cached = previews.get(item.id);
  if (cached) return cached;
  {
    const p: Promise<string> = exportToSvg({
      elements: item.elements as never,
      appState: { exportBackground: false, viewBackgroundColor: "#fff" },
      files: null,
      exportPadding: 6,
      skipInliningFonts: true,
    })
      .then((svg: SVGSVGElement) => {
        svg.removeAttribute("width");
        svg.removeAttribute("height");
        return svg.outerHTML;
      })
      .catch(() => "");
    previews.set(item.id, p);
    return p;
  }
}

let seq = 0;
const freshId = () =>
  `${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/** Copies a library item onto the board, centred in view, with new ids. */
export function insertLibraryItem(
  api: ExcalidrawImperativeAPI,
  item: LibraryItem,
) {
  const source = item.elements.filter((e) => !e.isDeleted);
  if (!source.length) return;
  const ids = new Map<string, string>();
  const groups = new Map<string, string>();
  for (const e of source) ids.set(e.id, freshId());
  const minX = Math.min(...source.map((e) => e.x));
  const minY = Math.min(...source.map((e) => e.y));
  const maxX = Math.max(...source.map((e) => e.x + Math.abs(e.width)));
  const maxY = Math.max(...source.map((e) => e.y + Math.abs(e.height)));
  const a = api.getAppState();
  const cx = a.width / 2 / a.zoom.value - a.scrollX;
  const cy = a.height / 2 / a.zoom.value - a.scrollY;
  const dx = cx - (minX + maxX) / 2;
  const dy = cy - (minY + maxY) / 2;
  const remap = (id: string | null | undefined) =>
    id ? (ids.get(id) ?? null) : null;
  const copies = source.map((e) => {
    const c = { ...e } as Record<string, unknown>;
    Object.assign(c, {
      id: ids.get(e.id),
      x: e.x + dx,
      y: e.y + dy,
      seed: Math.floor(Math.random() * 2 ** 31),
      versionNonce: Math.floor(Math.random() * 2 ** 31),
      version: 1,
      updated: Date.now(),
      groupIds: e.groupIds.map((g) => {
        if (!groups.has(g)) groups.set(g, freshId());
        return groups.get(g)!;
      }),
      frameId: remap(e.frameId),
      boundElements:
        e.boundElements
          ?.filter((b) => ids.has(b.id))
          .map((b) => ({ ...b, id: ids.get(b.id)! })) ?? null,
    });
    if ("containerId" in e) c.containerId = remap(e.containerId);
    if ("startBinding" in e && e.startBinding)
      c.startBinding = ids.has(e.startBinding.elementId)
        ? { ...e.startBinding, elementId: ids.get(e.startBinding.elementId)! }
        : null;
    if ("endBinding" in e && e.endBinding)
      c.endBinding = ids.has(e.endBinding.elementId)
        ? { ...e.endBinding, elementId: ids.get(e.endBinding.elementId)! }
        : null;
    return c;
  });
  api.updateScene({
    elements: [...api.getSceneElementsIncludingDeleted(), ...copies] as never,
    appState: {
      selectedElementIds: Object.fromEntries(
        copies.map((c) => [c.id as string, true]),
      ),
    } as never,
  });
}

/**
 * Draws a set of shapes' previews together, so a group shows placeholders
 * until every preview is ready and then fades them in at once instead of
 * popping in one by one.
 */
function usePreviews(items: LibraryItems | null, enabled: boolean) {
  const [svgs, setSvgs] = useState<string[] | null>(null);
  useEffect(() => {
    if (!enabled || !items) return;
    let live = true;
    setSvgs(null);
    void Promise.all(items.map((item) => preview(item).catch(() => ""))).then(
      (done) => live && setSvgs(done),
    );
    return () => {
      live = false;
    };
  }, [items, enabled]);
  return items && enabled ? svgs : null;
}

function LoadingGrid({ count }: { count: number }) {
  return (
    <div className="library-grid is-loading" aria-busy="true">
      {Array.from({ length: Math.max(4, Math.min(count, 8)) }, (_, i) => (
        <i key={i} style={{ "--i": i } as React.CSSProperties} />
      ))}
    </div>
  );
}

const Tile = memo(function Tile({
  item,
  svg,
  index,
  label,
  onInsert,
  disabled,
}: {
  item: LibraryItem;
  svg: string;
  index: number;
  label: string;
  onInsert(item: LibraryItem): void;
  disabled: boolean;
}) {
  return (
    <button
      className="library-tile"
      style={{ "--i": Math.min(index, 16) } as React.CSSProperties}
      title={disabled ? label : `${label} — click or drag onto the board`}
      aria-label={`Add ${label}`}
      disabled={disabled}
      draggable={!disabled}
      onDragStart={(e) => {
        e.dataTransfer.setData(
          MIME_TYPES.excalidrawlib,
          JSON.stringify({
            type: "excalidrawlib",
            version: 2,
            source: "canvas",
            libraryItems: [item],
          }),
        );
        e.dataTransfer.effectAllowed = "copy";
      }}
      onClick={() => onInsert(item)}
    >
      <span dangerouslySetInnerHTML={{ __html: svg }} />
    </button>
  );
});

function Tiles({
  items,
  svgs,
  prefix,
  onInsert,
  disabled,
}: {
  items: LibraryItems;
  svgs: string[];
  prefix: string;
  onInsert(item: LibraryItem): void;
  disabled: boolean;
}) {
  return (
    <div className="library-grid is-ready">
      {items.map((item, i) => (
        <Tile
          key={item.id}
          item={item}
          svg={svgs[i] ?? ""}
          index={i}
          label={shapeName(item.name, `${prefix} ${i + 1}`)}
          onInsert={onInsert}
          disabled={disabled}
        />
      ))}
    </div>
  );
}

function Group({
  title,
  credit,
  items,
  openByDefault,
  onInsert,
  disabled,
  forceOpen,
}: {
  title: string;
  credit?: { name: string; url: string };
  items: LibraryItems | null;
  openByDefault: boolean;
  onInsert(item: LibraryItem): void;
  disabled: boolean;
  forceOpen: boolean;
}) {
  const [open, setOpen] = useState(openByDefault);
  const shown = open || forceOpen;
  const svgs = usePreviews(items, shown);
  return (
    <section className={`library-group ${shown ? "is-open" : ""}`}>
      <button
        className="library-group-head"
        aria-expanded={shown}
        onClick={() => setOpen(!open)}
      >
        <ChevronRight size={15} className="chev" />
        <span className="library-group-title">{title}</span>
        {items && <span className="count">{items.length}</span>}
      </button>
      <div className="library-group-body">
        <div>
          {shown && items && svgs ? (
            <Tiles
              items={items}
              svgs={svgs}
              prefix={title}
              onInsert={onInsert}
              disabled={disabled}
            />
          ) : (
            shown && <LoadingGrid count={items?.length ?? 8} />
          )}
          {shown && credit && (
            <p className="library-credit">
              By{" "}
              {credit.url ? (
                <a href={credit.url} target="_blank" rel="noreferrer">
                  {credit.name}
                </a>
              ) : (
                credit.name
              )}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

export function LibraryPanel({
  api,
  editable,
  personal,
}: {
  api: ExcalidrawImperativeAPI | null;
  editable: boolean;
  personal: LibraryItems;
}) {
  const [collections, setCollections] = useState<Collection[] | null>(null);
  const [items, setItems] = useState<Record<string, LibraryItems>>({});
  useEffect(() => {
    let live = true;
    void loadIndex().then((list) => {
      if (!live) return;
      setCollections(list);
      for (const c of list)
        void loadItems(c).then(
          (loaded) => live && setItems((m) => ({ ...m, [c.id]: loaded })),
        );
    });
    return () => {
      live = false;
    };
  }, []);
  const insert = (item: LibraryItem) => api && insertLibraryItem(api, item);
  const personalSvgs = usePreviews(personal.length ? personal : null, true);
  return (
    <div className="panel-content library-panel">
      <h3 className="library-heading">Your shapes</h3>
      {personal.length ? (
        personalSvgs ? (
          <Tiles
            items={personal}
            svgs={personalSvgs}
            prefix="Your shape"
            onInsert={insert}
            disabled={!editable}
          />
        ) : (
          <LoadingGrid count={personal.length} />
        )
      ) : (
        <div className="library-empty">
          <div className="library-empty-ghost" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
          </div>
          <div className="library-empty-note">
            <strong>Nothing saved yet</strong>
            <span>Right-click a shape and choose Add to library.</span>
          </div>
        </div>
      )}
      <h3 className="library-heading">Collections</h3>
      {!collections && <div className="library-grid is-loading" />}
      {collections && !collections.length && (
        <p className="panel-empty">The shape collections couldn’t load.</p>
      )}
      {(collections || []).map((c, i) => (
        <Group
          key={c.id}
          title={c.name}
          credit={{ name: c.author, url: c.authorUrl }}
          items={items[c.id] || null}
          openByDefault={i < 2}
          forceOpen={false}
          onInsert={insert}
          disabled={!editable}
        />
      ))}
      {collections && !!collections.length && (
        <p className="library-source">
          Collections from the Excalidraw community libraries, shared under the
          MIT licence.
        </p>
      )}
    </div>
  );
}
