import type { ElementRecord, SceneOrigin } from "./domain";
type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const changed = () => {
  if (typeof window !== "undefined")
    window.dispatchEvent(new Event("canvas.text-drafts"));
};
export interface TextDraft {
  version: 1;
  value: string;
  baseline: ElementRecord;
}
export const textDraftKey = (
  origin: SceneOrigin,
  boardId: string,
  elementId: string,
) =>
  "canvas.text-draft:" +
  JSON.stringify([
    origin.endpoint,
    origin.database,
    origin.identity,
    boardId,
    elementId,
  ]);

export function readTextDraft(
  storage: Pick<Storage, "getItem">,
  origin: SceneOrigin,
  boardId: string,
  elementId: string,
): TextDraft | null {
  try {
    const draft = JSON.parse(
      storage.getItem(textDraftKey(origin, boardId, elementId)) || "null",
    );
    if (
      draft?.version !== 1 ||
      typeof draft.value !== "string" ||
      new TextEncoder().encode(draft.value).length > 131072 ||
      draft.baseline?.id !== elementId ||
      draft.baseline?.boardId !== boardId ||
      typeof draft.baseline.json !== "string" ||
      !Number.isSafeInteger(draft.baseline.revision) ||
      draft.baseline.revision < 1 ||
      draft.baseline.deleted !== false
    )
      return null;
    const element = JSON.parse(draft.baseline.json);
    return element.id === elementId && element.type === "text" ? draft : null;
  } catch {
    return null;
  }
}
export function saveTextDraft(
  storage: DraftStorage,
  origin: SceneOrigin,
  baseline: ElementRecord,
  value: string,
): boolean {
  try {
    storage.setItem(
      textDraftKey(origin, baseline.boardId, baseline.id),
      JSON.stringify({ version: 1, value, baseline } satisfies TextDraft),
    );
    changed();
    return true;
  } catch {
    return false;
  }
}
export function clearTextDraft(
  storage: DraftStorage,
  origin: SceneOrigin,
  boardId: string,
  elementId: string,
): void {
  try {
    storage.removeItem(textDraftKey(origin, boardId, elementId));
    changed();
  } catch {
    /* The committed scene remains authoritative. */
  }
}
export function listTextDrafts(
  storage: Pick<Storage, "length" | "key" | "getItem">,
  origin: SceneOrigin,
): Array<{
  key: string;
  boardId: string;
  elementId: string;
  draft: TextDraft | null;
  raw: string;
}> {
  const prefix =
    "canvas.text-draft:" +
    JSON.stringify([origin.endpoint, origin.database, origin.identity]).slice(
      0,
      -1,
    ) +
    ",";
  const result = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (!key?.startsWith(prefix)) continue;
    try {
      const parts = JSON.parse(key.slice("canvas.text-draft:".length));
      if (
        parts.length !== 5 ||
        typeof parts[3] !== "string" ||
        typeof parts[4] !== "string"
      )
        continue;
      result.push({
        key,
        boardId: parts[3],
        elementId: parts[4],
        draft: readTextDraft(storage, origin, parts[3], parts[4]),
        raw: storage.getItem(key) || "",
      });
    } catch {
      /* A malformed key is not attributed to a different board. */
    }
  }
  return result;
}
