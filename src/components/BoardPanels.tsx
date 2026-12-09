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
import { accessibleBoardLink } from "../instances";
import { selectedWorkshopNotes, workshopRecap } from "../workshop-recap";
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
          <p className="empty-panel">
            No comments yet. Start the conversation.
          </p>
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
  if (kind === "history")
    return (
      <div className="panel-content">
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
        <div className="panel-intro">
          <History size={24} />
          <h3>Every chapter, kept safe.</h3>
          <p>
            Save a named checkpoint before a big change. Restoring preserves the
            current board in history.
          </p>
        </div>
        {editable && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              run(async () => {
                await actions.saveSnapshot(board.id, label.trim());
                setLabel("");
              });
            }}
          >
            <label className="field">
              Checkpoint name
              <input
                placeholder="Before our next session"
                required
                value={label}
                onChange={(e) => setLabel(e.target.value)}
              />
            </label>
            <button className="button primary" disabled={!label.trim()}>
              <Plus size={16} />
              Save checkpoint
            </button>
          </form>
        )}
        <h3>Checkpoints</h3>
        {state.snapshots
          .filter((s) => s.boardId === board.id)
          .sort((a, b) => b.createdAt - a.createdAt)
          .map((s) => (
            <article className="checkpoint" key={s.id}>
              <span className="checkpoint-icon">
                <Flag size={17} />
              </span>
              <div>
                <strong>{s.label}</strong>
                <small>
                  {s.authorName} · {new Date(s.createdAt).toLocaleString()}
                  {s.archiveId ? " · stored on disk" : ""}
                </small>
                {editable &&
                  (confirmRestore === s.id ? (
                    <div className="restore-confirm">
                      <p>
                        Restore this version? Your current board will be
                        preserved.
                      </p>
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
                  ) : (
                    <button
                      className="text-button"
                      onClick={() => setConfirmRestore(s.id)}
                    >
                      <RotateCcw size={13} />
                      Restore version
                    </button>
                  ))}
              </div>
            </article>
          ))}
        {!state.snapshots.some((s) => s.boardId === board.id) && (
          <p className="empty-panel">
            Your saved checkpoints will appear here.
          </p>
        )}
        <h3>Activity</h3>
        <div className="activity-list">
          {state.activity
            .filter((a) => a.boardId === board.id)
            .sort((a, b) => b.createdAt - a.createdAt)
            .slice(0, 50)
            .map((a) => (
              <div key={a.id}>
                <span className="activity-dot" />
                <p>
                  <strong>{a.actorName}</strong> {a.kind.replaceAll("_", " ")}
                  <small>{new Date(a.createdAt).toLocaleString()}</small>
                </p>
              </div>
            ))}
        </div>
      </div>
    );
  const totals = state.voteResults
    .filter((result) => result.boardId === board.id)
    .sort(
      (a, b) => b.count - a.count || a.elementId.localeCompare(b.elementId),
    );
  return (
    <div className="panel-content workshop-panel">
      <p className="muted">
        A few simple tools to help everyone do their best thinking.
      </p>
      <section>
        <h3>
          <Clock3 size={18} />
          Shared timer
        </h3>
        <p>Keep the session moving, together.</p>
        {editable && (
          <div className="inline-form">
            <label className="number-field">
              <input
                aria-label="Timer duration in minutes"
                type="number"
                min="1"
                max="180"
                value={minutes}
                onChange={(e) => setMinutes(Number(e.target.value))}
              />
              <span>min</span>
            </label>
            <button
              className="button primary"
              disabled={minutes < 1 || minutes > 180}
              onClick={() =>
                run(() => actions.setTimer(board.id, minutes * 60))
              }
            >
              <Play size={15} />
              Start
            </button>
            <button
              className="icon-button"
              aria-label="Stop timer"
              disabled={!workshop?.timerRunning}
              onClick={() => run(() => actions.setTimer(board.id, 0))}
            >
              <Square size={16} />
            </button>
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
        <p>Give the next step a name and an owner.</p>
        <div className="action-items">
          {actionItems.map((a) => (
            <label
              className={a.done ? "action-item done" : "action-item"}
              key={a.id}
            >
              <input
                type="checkbox"
                checked={a.done}
                disabled={!editable}
                onChange={(e) =>
                  run(() => actions.toggleActionItem(a.id, e.target.checked))
                }
              />
              <span>
                {a.body}
                <small>{a.assignee || "Unassigned"}</small>
              </span>
            </label>
          ))}
        </div>
        {editable && (
          <form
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
            <label className="field">
              Next step
              <input
                required
                placeholder="What happens next?"
                value={body}
                onChange={(e) => setBody(e.target.value)}
              />
            </label>
            <label className="field">
              Assignee
              <input
                placeholder="Who’s taking this forward?"
                value={assignee}
                onChange={(e) => setAssignee(e.target.value)}
              />
            </label>
            <button className="button" disabled={!body.trim()}>
              <Plus size={15} />
              Add action item
            </button>
          </form>
        )}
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
          <Copy size={15} /> Workshop recap
        </button>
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
        {actionItems.length > 0 && (
          <button
            className="text-button"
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
            <Download size={14} />
            Export action items
          </button>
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
