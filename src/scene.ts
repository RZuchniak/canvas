import type { ElementRecord, SceneElement } from "./domain";

/** Editor bookkeeping is not a semantic user edit. */
export function sceneFingerprint(element: SceneElement): string {
  const { version: _v, versionNonce: _n, updated: _u, ...content } = element;
  return canonicalJson(content)!;
}
export function canonicalJson(value: unknown): string | undefined {
  const canonical = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(canonical)
      : value && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([k, v]) => [k, canonical(v)]),
          )
        : value;
  return JSON.stringify(canonical(value));
}
export function normalizeElement(element: SceneElement): SceneElement {
  if (!element || typeof element.id !== "string" || !element.id.length)
    throw new Error("An element is missing its identifier.");
  // Data is serialized before entering the database; no mutable editor references survive.
  return JSON.parse(JSON.stringify(element));
}
export function elementMap(
  records: ElementRecord[],
  boardId: string,
): Map<string, ElementRecord> {
  return new Map(
    records.filter((e) => e.boardId === boardId).map((e) => [e.id, e]),
  );
}
export function remapElementIds(
  elements: SceneElement[],
  remap: Map<string, string>,
): SceneElement[] {
  const rewrite = (value: unknown, key = ""): unknown => {
    if (
      typeof value === "string" &&
      ["id", "elementId", "frameId", "containerId"].includes(key)
    )
      return remap.get(value) || value;
    if (Array.isArray(value)) return value.map((v) => rewrite(v));
    if (value && typeof value === "object")
      return Object.fromEntries(
        Object.entries(value).map(([k, v]) => [k, rewrite(v, k)]),
      );
    return value;
  };
  return elements.map((e) => rewrite(e) as SceneElement);
}
