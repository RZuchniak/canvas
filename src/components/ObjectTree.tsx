import { useMemo, useState, type ReactNode } from "react";
import { GhostEmpty } from "./GhostEmpty";
import {
  ArrowRight,
  ChevronRight,
  Circle,
  Diamond,
  Frame,
  Group,
  Image,
  Minus,
  PenLine,
  Play,
  Square,
  SquareDashed,
  Type,
  type LucideIcon,
} from "lucide-react";

/** The few element fields the tree reads; Excalidraw's elements fit this. */
export type TreeElement = {
  id: string;
  type: string;
  isDeleted?: boolean;
  frameId?: string | null;
  groupIds?: readonly string[];
  containerId?: string | null;
  boundElements?: readonly { id: string; type: string }[] | null;
  text?: string;
  name?: string | null;
};

type Node =
  | { kind: "frame"; el: TreeElement; children: Node[]; size: number }
  | { kind: "group"; id: string; children: Node[]; ids: string[] }
  | { kind: "el"; el: TreeElement };

const ICONS: Record<string, LucideIcon> = {
  frame: Frame,
  magicframe: Frame,
  rectangle: Square,
  ellipse: Circle,
  diamond: Diamond,
  arrow: ArrowRight,
  line: Minus,
  freedraw: PenLine,
  text: Type,
  image: Image,
  embeddable: SquareDashed,
  iframe: SquareDashed,
};

const KIND: Record<string, string> = {
  rectangle: "Rectangle",
  ellipse: "Ellipse",
  diamond: "Diamond",
  arrow: "Arrow",
  line: "Line",
  freedraw: "Drawing",
  text: "Text",
  image: "Image",
  embeddable: "Embed",
  iframe: "Embed",
};

const firstLine = (text: string) =>
  text.split("\n").find((l) => l.trim())?.trim() ?? "";

/** Builds frames → groups → shapes from the flat scene, keeping z-order. */
function build(elements: readonly TreeElement[]) {
  const live = elements.filter((e) => !e.isDeleted);
  const byId = new Map(live.map((e) => [e.id, e]));
  const labels = new Map<string, TreeElement>();
  for (const e of live)
    if (e.type === "text" && e.containerId && byId.has(e.containerId))
      labels.set(e.containerId, e);
  const shown = live.filter(
    (e) =>
      !(e.containerId && byId.has(e.containerId)) &&
      e.type !== "frame" &&
      e.type !== "magicframe",
  );
  const nest = (items: TreeElement[], level: number): Node[] => {
    const out: Node[] = [];
    const groups = new Map<string, TreeElement[]>();
    for (const e of items) {
      const ids = e.groupIds || [];
      const key = ids.length > level ? ids[ids.length - 1 - level] : null;
      if (!key) {
        out.push({ kind: "el", el: e });
        continue;
      }
      let list = groups.get(key);
      if (!list) {
        list = [];
        groups.set(key, list);
        out.push({ kind: "group", id: key, children: [], ids: [] });
      }
      list.push(e);
    }
    return out.map((n) => {
      if (n.kind !== "group") return n;
      const list = groups.get(n.id)!;
      return { ...n, ids: list.map((e) => e.id), children: nest(list, level + 1) };
    });
  };
  const frames = live.filter(
    (e) => e.type === "frame" || e.type === "magicframe",
  );
  const frameIds = new Set(frames.map((f) => f.id));
  const frameNodes: Node[] = frames.map((f) => {
    const members = shown.filter((e) => e.frameId === f.id);
    return { kind: "frame", el: f, children: nest(members, 0), size: members.length };
  });
  const loose = nest(
    shown.filter((e) => !e.frameId || !frameIds.has(e.frameId)),
    0,
  );
  return { frameNodes, loose, labels, total: live.length };
}

function labelOf(e: TreeElement, labels: Map<string, TreeElement>, index = 0) {
  if (e.type === "frame" || e.type === "magicframe")
    return e.name?.trim() || `Frame ${index + 1}`;
  if (e.type === "text") return firstLine(e.text || "") || "Empty text";
  return firstLine(labels.get(e.id)?.text || "") || KIND[e.type] || e.type;
}

function groupLabel(n: Extract<Node, { kind: "group" }>, labels: Map<string, TreeElement>) {
  const walk = (list: Node[]): string => {
    for (const c of list) {
      if (c.kind === "el") {
        const l = firstLine((c.el.type === "text" ? c.el : labels.get(c.el.id))?.text || "");
        if (l) return l;
      } else if (c.kind === "group") {
        const l = walk(c.children);
        if (l) return l;
      }
    }
    return "";
  };
  return walk(n.children) || "Group";
}

/**
 * Frames and objects as a tree: each frame holds its shapes, grouped shapes
 * sit under their group, and anything outside a frame is listed after.
 */
export function ObjectTree({
  elements,
  selected,
  editable,
  onPick,
  onPresent,
  extra,
}: {
  elements: readonly TreeElement[];
  selected: readonly string[];
  editable: boolean;
  onPick(target: { ids: string[]; group?: string; frame?: boolean }): void;
  onPresent(frame: TreeElement): void;
  extra?(el: TreeElement): ReactNode;
}) {
  const { frameNodes, loose, labels, total } = useMemo(
    () => build(elements),
    [elements],
  );
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const picked = new Set(selected);
  const isOpen = (id: string, kind: "frame" | "group") =>
    open[id] ?? kind === "frame";
  const toggle = (id: string, kind: "frame" | "group") =>
    setOpen((o) => ({ ...o, [id]: !isOpen(id, kind) }));

  const row = (n: Node, depth: number, index: number): ReactNode => {
    const pad = { "--depth": depth } as React.CSSProperties;
    if (n.kind === "el") {
      const Icon = ICONS[n.el.type] || Square;
      const boundText = labels.get(n.el.id);
      return (
        <li key={n.el.id}>
          <div
            className={`tree-row${picked.has(n.el.id) ? " is-selected" : ""}`}
            style={pad}
          >
            <span className="tree-caret" />
            <button
              className="tree-main"
              onClick={() => onPick({ ids: [n.el.id] })}
            >
              <Icon size={15} className="tree-icon" />
              <span className="tree-label">{labelOf(n.el, labels)}</span>
              {boundText?.text && (
                <span className="tree-meta">{KIND[n.el.type]}</span>
              )}
            </button>
            {extra?.(n.el)}
            {boundText && extra?.(boundText)}
          </div>
        </li>
      );
    }
    const id = n.kind === "frame" ? n.el.id : n.id;
    const expanded = isOpen(id, n.kind);
    const allPicked =
      n.kind === "frame"
        ? picked.has(n.el.id)
        : n.ids.length > 0 && n.ids.every((x) => picked.has(x));
    const count = n.kind === "frame" ? n.size : n.ids.length;
    return (
      <li key={id} className={expanded ? "is-open" : ""}>
        <div
          className={`tree-row is-${n.kind}${allPicked ? " is-selected" : ""}`}
          style={pad}
        >
          <button
            className="tree-caret"
            aria-label={expanded ? "Collapse" : "Expand"}
            aria-expanded={expanded}
            disabled={!n.children.length}
            onClick={() => toggle(id, n.kind)}
          >
            {n.children.length > 0 && <ChevronRight size={14} />}
          </button>
          <button
            className="tree-main"
            onClick={() =>
              n.kind === "frame"
                ? onPick({ ids: [n.el.id], frame: true })
                : onPick({ ids: n.ids, group: n.id })
            }
            onDoubleClick={() => n.children.length && toggle(id, n.kind)}
          >
            {n.kind === "frame" ? (
              <Frame size={15} className="tree-icon" />
            ) : (
              <Group size={15} className="tree-icon" />
            )}
            <span className="tree-label">
              {n.kind === "frame"
                ? labelOf(n.el, labels, index)
                : groupLabel(n, labels)}
            </span>
            <span className="tree-meta">
              {count ? `${count} ${count === 1 ? "item" : "items"}` : "Empty"}
            </span>
          </button>
          {n.kind === "frame" && editable && (
            <button
              className="tree-action"
              data-tip="Present to everyone"
              aria-label={`Present ${labelOf(n.el, labels, index)}`}
              onClick={() => onPresent(n.el)}
            >
              <Play size={14} />
            </button>
          )}
        </div>
        {n.children.length > 0 && (
          <div className="tree-children" aria-hidden={!expanded}>
            <ul>{n.children.map((c, i) => row(c, depth + 1, i))}</ul>
          </div>
        )}
      </li>
    );
  };

  if (!total)
    return (
      <GhostEmpty title="This board is empty" rows={5}>
        Shapes, text and frames will be listed here as you add them.
      </GhostEmpty>
    );
  return (
    <div className="object-tree">
      <h3 className="tree-heading">
        Frames <span className="count">{frameNodes.length}</span>
      </h3>
      {frameNodes.length ? (
        <ul role="tree">{frameNodes.map((n, i) => row(n, 0, i))}</ul>
      ) : (
        <GhostEmpty title="No frames yet" rows={2} compact>
          Press F to draw one, then drop shapes inside it.
        </GhostEmpty>
      )}
      {loose.length > 0 && (
        <>
          <h3 className="tree-heading">
            {frameNodes.length ? "Outside frames" : "Objects"}{" "}
            <span className="count">{loose.length}</span>
          </h3>
          <ul role="tree">{loose.map((n, i) => row(n, 0, i))}</ul>
        </>
      )}
    </div>
  );
}
