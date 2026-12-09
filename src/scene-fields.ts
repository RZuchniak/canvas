import contract from "../contracts/scene-fields.json";
import type { ElementRecord, SceneElement } from "./domain";
import { canonicalJson } from "./scene";
export const GEOMETRY = 1,
  STYLE = 2,
  TEXT = 4,
  STRUCTURE = 8,
  ALL = 15;
export interface FieldRevisions {
  geometry: number;
  style: number;
  text: number;
  structure: number;
}
const groups = [
  [GEOMETRY, "geometry"],
  [STYLE, "style"],
  [TEXT, "text"],
  [STRUCTURE, "structure"],
] as const;
export function fieldGroup(key: string, element: SceneElement): number {
  if (contract.bookkeeping.includes(key)) return 0;
  if (element.type === "text" && contract.textDimensions.includes(key))
    return TEXT;
  if (contract.geometry.includes(key)) return GEOMETRY;
  if (contract.style.includes(key)) return STYLE;
  if (contract.text.includes(key)) return TEXT;
  return STRUCTURE;
}
export function changedGroups(
  before: SceneElement,
  after: SceneElement,
): number {
  if (before.type !== after.type || !!before.isDeleted !== !!after.isDeleted)
    return ALL;
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].reduce(
    (mask, key) =>
      canonicalJson(before[key]) === canonicalJson(after[key])
        ? mask
        : mask | fieldGroup(key, before),
    0,
  );
}
export function groupsEqual(
  a: SceneElement,
  b: SceneElement,
  mask: number,
): boolean {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every(
    (key) =>
      !(fieldGroup(key, a) & mask) ||
      canonicalJson(a[key]) === canonicalJson(b[key]),
  );
}
export function mergeFieldValues(
  current: SceneElement,
  source: SceneElement,
  mask: number,
): SceneElement {
  const merged = { ...current };
  for (const key of new Set([...Object.keys(current), ...Object.keys(source)]))
    if (fieldGroup(key, current) & mask) {
      if (Object.prototype.hasOwnProperty.call(source, key))
        merged[key] = source[key];
      else delete merged[key];
    }
  return merged;
}
export function textEditBaseline(
  fresh: readonly ElementRecord[],
  original: ElementRecord,
): ElementRecord[] {
  if (!fresh.some((record) => record.id === original.id && !record.deleted))
    throw new Error(
      "The text object was removed. Download your recovered draft before using the current board.",
    );
  if (
    fresh.some(
      (record) =>
        record.id === original.id &&
        (record.generationId || "") !== (original.generationId || ""),
    )
  )
    throw new Error(
      "Board generation changed. Use the current board text before saving this recovered draft.",
    );
  return fresh.map((record) =>
    record.id === original.id
      ? {
          ...record,
          json: JSON.stringify(
            mergeFieldValues(
              JSON.parse(record.json),
              JSON.parse(original.json),
              TEXT,
            ),
          ),
          fields: { ...fieldsOf(record), text: fieldsOf(original).text },
        }
      : record,
  );
}
export function fieldsOf(record: ElementRecord | undefined): FieldRevisions {
  const revision = record?.revision || 0;
  return (
    record?.fields || {
      geometry: revision,
      style: revision,
      text: revision,
      structure: revision,
    }
  );
}
export interface QueuedFieldPatch {
  element: SceneElement;
  revision: number;
  fields: FieldRevisions;
  groups: number;
}
/** Rebase our next gesture only where the acknowledged state still matches it. */
export function rebaseQueued(
  queued: QueuedFieldPatch,
  sent: QueuedFieldPatch,
  committed: ElementRecord,
): QueuedFieldPatch {
  const next = {
    ...queued,
    revision: committed.revision,
    fields: { ...queued.fields },
  };
  const actual = JSON.parse(committed.json) as SceneElement,
    revisions = fieldsOf(committed);
  for (const [mask, name] of groups) {
    if (!(sent.groups & mask)) continue;
    if (groupsEqual(queued.element, sent.element, mask)) next.groups &= ~mask;
    else if (
      queued.fields[name] === sent.fields[name] &&
      groupsEqual(actual, sent.element, mask)
    )
      next.fields[name] = revisions[name];
  }
  return next;
}
