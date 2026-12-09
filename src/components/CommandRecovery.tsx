import { useState } from "react";
import type { CanvasActions, CanvasState } from "../domain";

export function CommandRecovery({
  state,
  actions,
  boardId,
}: {
  state: CanvasState;
  actions: CanvasActions;
  boardId?: string;
}) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const commands = state.pendingCommands.filter(
    (command) => !boardId || !command.boardId || command.boardId === boardId,
  );
  if (!commands.length) return null;
  return (
    <section
      className="command-recovery"
      aria-label="Interrupted command recovery"
    >
      <strong>Interrupted changes need review</strong>
      <p>
        Retrying sends the original command, so a committed change cannot be
        duplicated. Discarding recovery does not cancel a command already
        submitted.
      </p>
      {commands.map((command) => {
        const board = state.boards.find(
          (board) => board.id === command.boardId,
        );
        const creatingBoard = command.kind === "createBoardWithScene";
        return (
          <div className="command-recovery-row" key={command.id}>
            <span>
              {board?.title ||
                (creatingBoard ? "New board" : "Unavailable board")}{" "}
              ·{" "}
              {command.kind === "undo"
                ? "Undo"
                : command.kind === "redo"
                  ? "Redo"
                  : command.kind === "restoreSnapshot"
                    ? "Checkpoint restore"
                    : creatingBoard
                      ? "Board creation"
                      : "Board change"}
            </span>
            <small>
              {command.status === "checking"
                ? "Checking server receipts…"
                : command.status === "expired"
                  ? "Retry window expired. Download recovery and compare with the board."
                  : command.status === "invalid"
                    ? "Saved recovery could not be read. Download it before discarding."
                    : !board && !creatingBoard
                      ? "Board access is no longer available."
                      : "No matching receipt was found. The original command can be retried safely."}
            </small>
            <div className="command-recovery-buttons">
              <button
                className="button"
                disabled={
                  !!busy ||
                  command.status !== "retryable" ||
                  (!board && !creatingBoard) ||
                  state.status !== "online"
                }
                onClick={() => {
                  setBusy(command.id);
                  setError("");
                  void actions
                    .retryCommand(command.id)
                    .catch((failure) => setError(String(failure)))
                    .finally(() => setBusy(""));
                }}
              >
                {busy === command.id ? "Checking…" : "Retry original command"}
              </button>
              <button
                className="button"
                onClick={() => actions.downloadCommandRecovery(command.id)}
              >
                Download command recovery
              </button>
              <button
                className="text-button"
                disabled={!!busy}
                onClick={() => actions.discardCommand(command.id)}
              >
                Discard command recovery
              </button>
            </div>
          </div>
        );
      })}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
