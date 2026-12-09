import { useEffect, useMemo, useState } from "react";
import {
  Check,
  CheckCheck,
  Clock3,
  Copy,
  Download,
  Eye,
  Flag,
  History,
  MessageSquare,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Square,
  ThumbsUp,
} from "lucide-react";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type {
  Board,
  CanvasActions,
  CanvasState,
  CommentReply,
} from "../domain";
import { CommentThread } from "./CommentThread";
import { Modal } from "../App";
import { EmptyState } from "./EmptyState";
import { accessibleBoardLink } from "../instances";
import { selectedWorkshopNotes, workshopRecap } from "../workshop-recap";
/** "Today 2:14 PM", "Yesterday 9:02 AM" or "Dec 3, 4:30 PM". */
function when(at: number) {
  const d = new Date(at);
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const day = new Date();
  day.setHours(0, 0, 0, 0);
  const start = day.getTime();
  if (at >= start) return `Today ${time}`;
  if (at >= start - 86_400_000) return `Yesterday ${time}`;
  return `${d.toLocaleDateString([], { month: "short", day: "numeric" })}, ${time}`;
}
type Props = {
  kind: string;
  board: Board;
  state: CanvasState;
  actions: CanvasActions;
  selected: string[];
  api: ExcalidrawImperativeAPI | null;
  run: (fn: () => Promise<unknown>) => Promise<void>;
};
export function BoardPanels({
  kind,
  board,
  state,
  actions,
  selected,
  api,
  run,
}: Props) {
  const [body, setBody] = useState("");
  const [label, setLabel] = useState("");
  const [resolved, setResolved] = useState(false);
  const [minutes, setMinutes] = useState(5);
  const [budget, setBudget] = useState(5);
  const [draft, setDraft] = useState("");
  const [draftDirty, setDraftDirty] = useState(false);
  const [assignee, setAssignee] = useState("");
  const [confirmRestore, setConfirmRestore] = useState("");
  const [renaming, setRenaming] = useState("");
  const [recap, setRecap] = useState<string | null>(null);
  const [copyError, setCopyError] = useState("");
  const editable = board.role === "owner" || board.role === "editor";
  const canComment = board.role !== "viewer";
  const workshop = state.workshops.find((w) => w.boardId === board.id);
  const myVotes = state.votes.filter((v) => v.boardId === board.id);
  const drafts = state.drafts.filter((d) => d.boardId === board.id);
  const actionItems = state.actionItems.filter((a) => a.boardId === board.id);
  const repliesByThread = useMemo(() => {
    const result = new Map<string, CommentReply[]>();
    for (const reply of state.commentReplies) {
      if (reply.boardId !== board.id) continue;
      const replies = result.get(reply.threadId) || [];
      replies.push(reply);
      result.set(reply.threadId, replies);
    }
    for (const replies of result.values())
      replies.sort(
        (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
      );
    return result;
  }, [state.commentReplies, board.id]);
  useEffect(() => {
    if (!draftDirty) setDraft(drafts[0]?.body || "");
  }, [state.drafts, draftDirty]);
  if (kind === "comments")
    return (
      <div className="panel-content">
        <div className="panel-intro">
          <MessageSquare size={24} />
          <h3>Good ideas grow in conversation.</h3>
          <p>
            Discuss the board or select an object to leave an anchored comment.
          </p>
        </div>
        <label className="toggle-label">
          <input
            type="checkbox"
            checked={resolved}
            onChange={(e) => setResolved(e.target.checked)}
          />
          Show resolved comments
        </label>
        <div className="comment-list">
          {state.comments
            .filter((c) => c.boardId === board.id && (resolved || !c.resolved))
            .sort((a, b) => a.createdAt - b.createdAt)
            .map((c) => (
              <CommentThread
                key={c.id}
                comment={c}
                replies={repliesByThread.get(c.id) || []}
                canComment={canComment}
                actions={actions}
                api={api}
                run={run}
              />
            ))}
        </div>
        {!state.comments.some((c) => c.boardId === board.id) && (
          <EmptyState variant="list" compact title="No comments yet">
            <p>Start the conversation below.</p>
          </EmptyState>
        )}
        {canComment && (
          <form
            className="comment-compose"
            onSubmit={(e) => {
              e.preventDefault();
              run(async () => {
                const obj = api
                  ?.getSceneElements()
                  .find((el) => el.id === selected[0]);
                await actions.addComment(
                  board.id,
                  body.trim(),
                  obj?.x || 0,
                  obj?.y || 0,
                  selected[0] || "",
                );
                setBody("");
              });
            }}
          >
            <label className="field">
              {selected.length ? "Comment on selected object" : "New comment"}
              <textarea
                required
                placeholder="Share a thought…"
                value={body}
                onChange={(e) => setBody(e.target.value)}
                maxLength={10000}
              />
            </label>
            <button className="button primary" disabled={!body.trim()}>
              Post comment
            </button>
          </form>
        )}
      </div>
    );
  if (kind === "history") {
    const checkpoints = state.snapshots
      .filter((s) => s.boardId === board.id)
      .sort((a, b) => b.createdAt - a.createdAt);
    const activity = state.activity
      .filter((a) => a.boardId === board.id)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 50);
    const nextCheckpointName = `Checkpoint ${checkpoints.length + 1}`;
    return (
      <div className="panel-content history-panel">
        {editable &&
          state.sceneGenerations
            .filter((g) => g.boardId === board.id && g.state === "staging")
            .map((g) => (
              <div key={g.id} className="comment-card">
                <strong>{g.label}</strong>
                <p>
                  {g.receivedCount} of {g.expectedCount} objects staged. The
                  current board stays visible until activation.
                </p>
                {g.receivedCount === g.expectedCount && (
                  <button
                    className="button"
                    onClick={() =>
                      run(() =>
                        actions.activateGeneration(board.id, g.generationId),
                      )
                    }
                  >
                    Activate staged scene
                  </button>
                )}
                <button
                  className="button"
                  onClick={() =>
                    run(() =>
                      actions.cancelGeneration(board.id, g.generationId),
                    )
                  }
                >
                  Cancel staged scene
                </button>
              </div>
            ))}
        {editable && (
          <div className="history-save">
            <button
              className="button primary"
              onClick={() =>
                run(() => actions.saveSnapshot(board.id, nextCheckpointName))
              }
            >
              <Flag size={16} />
              Save checkpoint
            </button>
            <span>Keeps the board as it is now. Rename it any time.</span>
          </div>
        )}
        <h3 className="history-heading">
          Checkpoints <span className="count">{checkpoints.length}</span>
        </h3>
        {checkpoints.length ? (
          <div className="checkpoint-list">
            {checkpoints.map((s) => (
              <article className="checkpoint" key={s.id}>
                <span className="checkpoint-icon">
                  <Flag size={16} />
                </span>
                <div className="checkpoint-body">
                  {renaming === s.id ? (
                    <form
                      className="checkpoint-rename"
                      onSubmit={(e) => {
                        e.preventDefault();
                        const next = label.trim();
                        setRenaming("");
                        if (next && next !== s.label)
                          run(() => actions.renameSnapshot(s.id, next));
                      }}
                    >
                      <input
                        autoFocus
                        aria-label="Checkpoint name"
                        value={label}
                        maxLength={200}
                        onFocus={(e) => e.currentTarget.select()}
                        onChange={(e) => setLabel(e.target.value)}
                        onBlur={(e) => e.currentTarget.form?.requestSubmit()}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") setRenaming("");
                        }}
                      />
                    </form>
                  ) : (
                    <strong
                      className={editable ? "is-renamable" : ""}
                      title={editable ? "Rename" : undefined}
                      onClick={() => {
                        if (!editable) return;
                        setLabel(s.label);
                        setRenaming(s.id);
                      }}
                    >
                      {s.label}
                      {editable && <Pencil size={12} />}
                    </strong>
                  )}
                  <small>
                    {s.authorName} · {when(s.createdAt)}
                    {s.archiveId ? " · stored on disk" : ""}
                  </small>
                  {editable && confirmRestore === s.id && (
                    <div className="restore-confirm">
                      <p>Go back to this version? The board as it is now will be kept.</p>
                      <div>
                        <button
                          className="button"
                          onClick={() => setConfirmRestore("")}
                        >
                          Cancel
                        </button>
                        <button
                          className="button primary"
                          onClick={() =>
                            run(async () => {
                              await actions.restoreSnapshot(s.id);
                              setConfirmRestore("");
                            })
                          }
                        >
                          Restore
                        </button>
                      </div>
                    </div>
                  )}
                </div>
                {editable && confirmRestore !== s.id && (
                  <button
                    className="checkpoint-restore"
                    data-tip="Restore this version"
                    aria-label={`Restore ${s.label}`}
                    onClick={() => setConfirmRestore(s.id)}
                  >
                    <RotateCcw size={15} />
                  </button>
                )}
              </article>
            ))}
          </div>
        ) : (
          <div className="tree-empty">
            <strong>No checkpoints yet</strong>
            <span>
              {editable
                ? "Save one before a big change, so you can always go back."
                : "Checkpoints the team saves will show up here."}
            </span>
          </div>
        )}
        <h3 className="history-heading">Activity</h3>
        {activity.length ? (
          <ol className="activity-timeline">
            {activity.map((a) => (
              <li key={a.id}>
                <span className="activity-avatar">
                  {(a.actorName || "?").trim().charAt(0).toUpperCase()}
                </span>
                <p>
                  <strong>{a.actorName}</strong>{" "}
                  {a.kind.replaceAll("_", " ").toLowerCase()}
                  <small>{when(a.createdAt)}</small>
                </p>
              </li>
            ))}
          </ol>
        ) : (
          <div className="tree-empty">
            <strong>Nothing has happened yet</strong>
            <span>Edits, comments and checkpoints on this board appear here.</span>
          </div>
        )}
      </div>
    );
  }
  const totals = state.voteResults
    .filter((result) => result.boardId === board.id)
    .sort(
      (a, b) => b.count - a.count || a.elementId.localeCompare(b.elementId),
    );
  return (
    <div className="panel-content workshop-panel">
      <section>
        <h3>
          <Clock3 size={18} />
          Shared timer
        </h3>
        {editable && (
          <div className="inline-form">
            <label className="number-field">
              <input
                aria-label="Timer duration in minutes"
                type="number"
                min="1"
                max="180"
                disabled={!!workshop?.timerRunning}
                value={minutes}
                onChange={(e) => setMinutes(Number(e.target.value))}
              />
              <span>min</span>
            </label>
            {workshop?.timerRunning ? (
              <button
                className="button danger timer-toggle"
                onClick={() => run(() => actions.setTimer(board.id, 0))}
              >
                <Square size={14} fill="currentColor" />
                Stop
              </button>
            ) : (
              <button
                className="button primary timer-toggle"
                disabled={minutes < 1 || minutes > 180}
                onClick={() =>
                  run(() => actions.setTimer(board.id, minutes * 60))
                }
              >
                <Play size={15} fill="currentColor" />
                Start
              </button>
            )}
          </div>
        )}
        {!editable && (
          <p className="muted">An editor can start a shared countdown.</p>
        )}
      </section>
      <section>
        <h3>
          <ThumbsUp size={18} />
          Dot voting{" "}
          {workshop?.votingOpen && <span className="live-pill">Live</span>}
        </h3>
        <p>
          {!state.privateVotingAvailable
            ? "Private voting requires an updated Canvas server."
            : workshop?.votingOpen
              ? `${Math.max(0, (workshop.voteBudget || 0) - myVotes.length)} of ${workshop.voteBudget} votes remaining. Select an object, then add your vote.`
              : "Let the team decide what matters most."}
        </p>
        {state.privateVotingAvailable &&
          (workshop?.votingOpen ? (
            <>
              <button
                className="button primary full-width"
                disabled={
                  !selected.length ||
                  myVotes.length >= workshop.voteBudget ||
                  !canComment
                }
                onClick={() =>
                  run(() => actions.castVote(board.id, selected[0]))
                }
              >
                <Plus size={16} />
                Vote for selected object
              </button>
              {editable && (
                <button
                  className="text-button"
                  onClick={() => run(() => actions.endVoting(board.id))}
                >
                  End voting & show results
                </button>
              )}
            </>
          ) : (
            editable && (
              <div className="inline-form">
                <label className="number-field">
                  <input
                    aria-label="Votes per person"
                    type="number"
                    min="1"
                    max="100"
                    value={budget}
                    onChange={(e) => setBudget(Number(e.target.value))}
                  />
                  <span>per person</span>
                </label>
                <button
                  className="button"
                  disabled={budget < 1 || budget > 100}
                  onClick={() =>
                    run(() => actions.startVoting(board.id, budget))
                  }
                >
                  Start voting
                </button>
              </div>
            )
          ))}
        {!workshop?.votingOpen && totals.length > 0 && (
          <div className="vote-results">
            {totals.map(({ elementId: id, count }, i) => (
              <button
                key={id}
                onClick={() => {
                  const e = api?.getSceneElements().find((e) => e.id === id);
                  if (e) api?.scrollToContent(e, { animate: true });
                }}
              >
                <span>
                  {i + 1}.{" "}
                  {String(
                    (
                      api
                        ?.getSceneElements()
                        .find((e) => e.id === id) as unknown as {
                        text?: string;
                      }
                    )?.text || "Board object",
                  ).slice(0, 35)}
                </span>
                <strong>{count} ●</strong>
              </button>
            ))}
          </div>
        )}
        {state.privateVotingAvailable && (
          <p className="privacy-note">
            Participants see their own ballot while voting is open. The board
            shows totals after voting closes.
          </p>
        )}
      </section>
      <section>
        <h3>
          <Eye size={18} />
          Private writing{" "}
          {workshop?.privateWriting && <span className="live-pill">Open</span>}
        </h3>
        <p>
          Think independently first. Revealed ideas appear below the existing
          board content.
        </p>
        {editable && !workshop?.privateWriting && (
          <button
            className="button"
            onClick={() => run(() => actions.setPrivateWriting(board.id, true))}
          >
            Open private writing
          </button>
        )}
        {workshop?.privateWriting && (
          <>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                run(async () => {
                  await actions.saveDraft(board.id, draft.trim());
                  setDraftDirty(false);
                });
              }}
            >
              <label className="field">
                Your private draft
                <textarea
                  value={draft}
                  onChange={(e) => {
                    setDraft(e.target.value);
                    setDraftDirty(true);
                  }}
                  placeholder="Only you can see this until reveal…"
                  required
                />
              </label>
              <button className="button" disabled={!draft.trim()}>
                Save private draft
              </button>
            </form>
            {drafts.length > 0 && (
              <p className="muted">
                Your saved draft is private. You can update it until reveal.
              </p>
            )}
            <p className="privacy-note">
              Private from other participants until reveal. Instance operators
              may access stored data.
            </p>
            {editable && (
              <button
                className="button primary full-width"
                onClick={() => run(() => actions.revealDrafts(board.id))}
              >
                <Eye size={16} />
                Reveal everyone’s ideas
              </button>
            )}
          </>
        )}
      </section>
      <section>
        <h3>
          <CheckCheck size={18} />
          Action items
        </h3>
        {actionItems.length ? (
          <ul className="action-items">
            {actionItems.map((a) => (
              <li key={a.id} className={a.done ? "action-item done" : "action-item"}>
                <label>
                  <input
                    type="checkbox"
                    checked={a.done}
                    disabled={!editable}
                    onChange={(e) =>
                      run(() => actions.toggleActionItem(a.id, e.target.checked))
                    }
                  />
                  <span className="action-check" aria-hidden="true">
                    <Check size={12} strokeWidth={3.2} />
                  </span>
                  <span className="action-text">{a.body}</span>
                </label>
                <span
                  className={`action-owner${a.assignee ? "" : " is-empty"}`}
                >
                  {a.assignee || "Unassigned"}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="action-empty">
            No action items yet. Add the next steps as the session goes.
          </p>
        )}
        {editable && (
          <form
            className="action-add"
            onSubmit={(e) => {
              e.preventDefault();
              run(async () => {
                await actions.addActionItem(
                  board.id,
                  body.trim(),
                  assignee.trim(),
                );
                setBody("");
                setAssignee("");
              });
            }}
          >
            <input
              required
              aria-label="Next step"
              placeholder="Add a next step"
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
            <input
              aria-label="Assignee"
              className="action-add-owner"
              placeholder="Who"
              value={assignee}
              onChange={(e) => setAssignee(e.target.value)}
            />
            <button
              className="action-add-button"
              aria-label="Add action item"
              disabled={!body.trim()}
            >
              <Plus size={16} />
            </button>
          </form>
        )}
        <div className="action-footer">
          <button
            className="button"
            disabled={!state.boardLoaded}
            onClick={() => {
              setCopyError("");
              setRecap(
                workshopRecap(
                  board.title,
                  accessibleBoardLink(location.origin, board.id, state.instance),
                  selectedWorkshopNotes(state.elements, selected),
                  actionItems,
                ),
              );
            }}
          >
            <Copy size={15} /> Recap
          </button>
          {actionItems.length > 0 && (
            <button
              className="button"
              onClick={() => {
                const content =
                  "Action,Assignee,Completed\r\n" +
                  actionItems
                    .map((a) =>
                      [a.body, a.assignee, a.done ? "Yes" : "No"]
                        .map((s) => '"' + s.replaceAll('"', '""') + '"')
                        .join(","),
                    )
                    .join("\r\n");
                const url = URL.createObjectURL(
                  new Blob([content], { type: "text/csv" }),
                );
                const a = document.createElement("a");
                a.href = url;
                a.download = `${board.title}-actions.csv`;
                a.click();
                setTimeout(() => URL.revokeObjectURL(url), 2000);
              }}
            >
              <Download size={15} /> Export CSV
            </button>
          )}
        </div>
        {recap !== null && (
          <Modal title="Workshop recap" onClose={() => setRecap(null)}>
            <p className="onboarding-description">
              Review your selected notes and action items before sharing. The
              board link uses the recipient’s existing access.
            </p>
            <label className="field">
              Recap
              <textarea
                rows={10}
                value={recap}
                onChange={(event) => setRecap(event.target.value)}
              />
            </label>
            {copyError && (
              <p className="inline-error" role="alert">
                {copyError}
              </p>
            )}
            <div className="modal-footer">
              <button
                className="button primary"
                disabled={!recap.trim()}
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(recap);
                    setRecap(null);
                  } catch {
                    setCopyError(
                      "Couldn’t copy automatically. Select the recap text and copy it.",
                    );
                  }
                }}
              >
                Copy recap
              </button>
            </div>
          </Modal>
        )}
      </section>
      <section>
        <h3>
          <Play size={18} />
          Present the board
        </h3>
        <p>
          Use the frames panel to guide everyone through your story. Other
          participants follow the shared frame automatically.
        </p>
        {editable && workshop?.presenterId && (
          <button
            className="button"
            onClick={() => run(() => actions.presentFrame(board.id, ""))}
          >
            Stop presenting
          </button>
        )}
      </section>
    </div>
  );
}
