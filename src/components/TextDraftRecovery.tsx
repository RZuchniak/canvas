import { useEffect, useState } from "react";
import type { CanvasState } from "../domain";
import { listTextDrafts } from "../text-drafts";
export function TextDraftRecovery({ state }: { state: CanvasState }) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const refresh = () => setTick((value) => value + 1);
    window.addEventListener("canvas.text-drafts", refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener("canvas.text-drafts", refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);
  void tick;
  if (!state.identity) return null;
  let drafts: ReturnType<typeof listTextDrafts> = [];
  try {
    drafts = listTextDrafts(localStorage, state);
  } catch {
    return <p role="alert">Unsent text storage could not be read.</p>;
  }
  const pending = drafts.filter((entry) => {
    const board = state.boards.find((b) => b.id === entry.boardId);
    if (
      !board ||
      board.archived ||
      !entry.draft ||
      (entry.draft.baseline.generationId || "") !== board.generationId
    )
      return true;
    if (state.selectedBoardId !== entry.boardId) return true;
    if (!state.boardLoaded) return false;
    return !state.elements.some(
      (element) => element.id === entry.elementId && !element.deleted,
    );
  });
  if (!pending.length) return null;
  return (
    <aside className="text-draft-recovery" aria-label="Unsent text recovery">
      <strong>Unsent text drafts</strong>
      {pending.map((entry) => (
        <details key={entry.key}>
          <summary>
            {state.boards.find((b) => b.id === entry.boardId)?.title ||
              entry.boardId}{" "}
            · {entry.elementId}
          </summary>
          <p>
            {entry.draft
              ? "This draft is preserved for review. Open its board to edit a live object, or download it if the object was removed or the board changed."
              : "This saved draft is invalid. Download it for inspection before discarding it."}
          </p>
          {entry.draft && (
            <textarea
              readOnly
              aria-label={`Recovered text for ${entry.elementId}`}
              value={entry.draft.value}
            />
          )}
          <button
            className="button"
            onClick={() => {
              const url = URL.createObjectURL(
                new Blob([entry.raw], { type: "application/json" }),
              );
              const link = document.createElement("a");
              link.href = url;
              link.download = "canvas-unsent-text.json";
              link.click();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
            }}
          >
            Download unsent text
          </button>
          <button
            className="button"
            onClick={() => {
              localStorage.removeItem(entry.key);
              setTick((value) => value + 1);
            }}
          >
            Discard unsent text
          </button>
        </details>
      ))}
    </aside>
  );
}
