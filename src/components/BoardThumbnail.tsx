import { memo, useEffect, useState } from "react";
import { exportToSvg } from "@excalidraw/excalidraw";
import type { ElementRecord, SceneElement } from "../domain";
import { CANVAS_BACKGROUND } from "../canvas-style";

// A small picture of a board for cards, the overview and the template picker.
// It is the board itself, scaled down: Excalidraw draws the real elements on
// the board's own background. When a board's elements aren't loaded (a board
// on the server that hasn't been opened here yet), the last picture this
// browser drew for it is used, and otherwise the card shows the empty board.

/** What a thumbnail draws: a stable key and the board's elements. */
export type ThumbScene = { key: string; elements: readonly SceneElement[] };

export function sceneFromElements(
  key: string,
  elements: readonly SceneElement[],
): ThumbScene | null {
  const live = elements.filter((e) => !e.isDeleted);
  return live.length ? { key, elements: live } : null;
}

/** Null when nothing is known about the board here; an empty scene when its
 * elements are loaded and all deleted. */
export function sceneFromRecords(
  records: readonly ElementRecord[],
  boardId: string,
): ThumbScene | null {
  const elements: SceneElement[] = [];
  let known = false;
  for (const r of records) {
    if (r.boardId !== boardId) continue;
    known = true;
    if (r.deleted) continue;
    try {
      elements.push(JSON.parse(r.json) as SceneElement);
    } catch {
      /* skip unreadable records */
    }
  }
  if (!known) return null;
  return { key: boardId, elements: elements.filter((e) => !e.isDeleted) };
}

// Pictures last drawn for each board, so boards that aren't loaded still
// show what they looked like. Kept small: localStorage is shared with the app.
const CACHE_KEY = "canvas.previews.v1";
const MAX_CACHED = 12;
const MAX_SVG = 60_000;
try {
  localStorage.removeItem("canvas.thumbs.v2"); // the old outline pictures
} catch {
  /* storage unavailable */
}
function readCache(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(CACHE_KEY) || "{}");
  } catch {
    return {};
  }
}
function cachedSvg(id: string) {
  return readCache()[id] ?? "";
}
function cacheSvg(id: string, svg: string) {
  try {
    const cache = readCache();
    if (cache[id] === svg) return;
    delete cache[id];
    if (svg && svg.length <= MAX_SVG) cache[id] = svg;
    const ids = Object.keys(cache);
    for (const old of ids.slice(0, Math.max(0, ids.length - MAX_CACHED)))
      delete cache[old];
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {
    /* storage may be full or unavailable */
  }
}

function signature(scene: ThumbScene) {
  let h = 2166136261;
  const add = (s: string) => {
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
  };
  for (const e of scene.elements) add(`${e.id}:${e.version ?? 0};`);
  return `${scene.key}:${scene.elements.length}:${(h >>> 0).toString(36)}`;
}

const drawn = new Map<string, string>();
const drawing = new Map<string, Promise<string>>();
function draw(scene: ThumbScene): Promise<string> {
  const sig = signature(scene);
  const done = drawn.get(sig);
  if (done !== undefined) return Promise.resolve(done);
  const pending = drawing.get(sig);
  if (pending) return pending;
  const p: Promise<string> = exportToSvg({
    elements: scene.elements as never,
    appState: {
      exportBackground: false,
      viewBackgroundColor: CANVAS_BACKGROUND,
      exportWithDarkMode: false,
    },
    files: null,
    exportPadding: 28,
    skipInliningFonts: true,
  })
    .then((svg: SVGSVGElement) => {
      svg.removeAttribute("width");
      svg.removeAttribute("height");
      svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
      svg.setAttribute("aria-hidden", "true");
      return svg.outerHTML;
    })
    .catch(() => "")
    .then((markup: string) => {
      drawn.set(sig, markup);
      drawing.delete(sig);
      return markup;
    });
  drawing.set(sig, p);
  return p;
}

export const BoardThumbnail = memo(function BoardThumbnail({
  scene,
  seed,
  remember = true,
}: {
  scene?: ThumbScene | null;
  /** The board's id: the picture is remembered under it. */
  seed: string;
  /** Templates are always loaded, so they don't need remembering. */
  remember?: boolean;
}) {
  const [svg, setSvg] = useState(() =>
    scene
      ? (drawn.get(signature(scene)) ?? (remember ? cachedSvg(seed) : ""))
      : remember
        ? cachedSvg(seed)
        : "",
  );
  useEffect(() => {
    if (!scene) {
      setSvg(remember ? cachedSvg(seed) : "");
      return;
    }
    if (!scene.elements.length) {
      setSvg("");
      if (remember) cacheSvg(seed, "");
      return;
    }
    let live = true;
    void draw(scene).then((markup) => {
      if (!live || !markup) return;
      setSvg(markup);
      if (remember) cacheSvg(seed, markup);
    });
    return () => {
      live = false;
    };
  }, [scene, seed, remember]);
  return (
    <span
      className={`board-thumb${svg ? " is-drawn" : " is-empty"}`}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
});
