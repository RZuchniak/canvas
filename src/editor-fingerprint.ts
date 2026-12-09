import type { ElementRecord, SceneElement } from "./domain";
import { sceneFingerprint } from "./scene";
const native = new WeakMap<
  SceneElement,
  {
    version: unknown;
    nonce: unknown;
    updated: unknown;
    index: unknown;
    deleted: unknown;
    id: string;
    fingerprint: string;
  }
>();
/** Excalidraw 0.18.1 bumps version for semantic in-place mutations. Unversioned
 * transport/archive objects deliberately bypass this editor-specific cache. */
export function editorFingerprint(element: SceneElement): string {
  const cacheable =
    Number.isSafeInteger(element.version) && Number(element.version) > 0;
  const prior = cacheable ? native.get(element) : undefined;
  if (
    prior &&
    prior.version === element.version &&
    prior.nonce === element.versionNonce &&
    prior.updated === element.updated &&
    prior.index === element.index &&
    prior.deleted === element.isDeleted &&
    prior.id === element.id
  )
    return prior.fingerprint;
  const fingerprint = sceneFingerprint(element);
  if (cacheable)
    native.set(element, {
      version: element.version,
      nonce: element.versionNonce,
      updated: element.updated,
      index: element.index,
      deleted: element.isDeleted,
      id: element.id,
      fingerprint,
    });
  return fingerprint;
}
export const editorSceneFingerprint = (elements: readonly SceneElement[]) =>
  elements.map(editorFingerprint);
export const sameEditorScene = (
  a: readonly string[] | null,
  b: readonly string[],
) =>
  !!a && a.length === b.length && a.every((value, index) => value === b[index]);
const records = new WeakMap<
  ElementRecord,
  { raw: string; element: SceneElement; fingerprint: string }
>();
export function editorBaseline(record: ElementRecord) {
  const previous = records.get(record);
  if (previous?.raw === record.json) return previous;
  const element = JSON.parse(record.json) as SceneElement;
  const value = {
    raw: record.json,
    element,
    fingerprint: sceneFingerprint(element),
  };
  records.set(record, value);
  return value;
}
