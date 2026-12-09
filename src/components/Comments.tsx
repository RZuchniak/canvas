import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUp,
  Check,
  RotateCcw,
  X,
} from "lucide-react";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type {
  Board,
  CanvasActions,
  CanvasState,
  Comment,
  CommentReply,
} from "../domain";
import { initial } from "../App";

export type CommentDraft = { elementId: string; x: number; y: number };

type View = { scrollX: number; scrollY: number; zoom: number };

function when(time: number) {
  const diff = Date.now() - time;
  if (diff < 60_000) return "now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h`;
  return new Date(time).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

function useReplies(state: CanvasState, boardId: string) {
  return useMemo(() => {
    const result = new Map<string, CommentReply[]>();
    for (const reply of state.commentReplies) {
      if (reply.boardId !== boardId) continue;
      const list = result.get(reply.threadId) || [];
      list.push(reply);
      result.set(reply.threadId, list);
    }
    for (const list of result.values())
      list.sort((a, b) => a.createdAt - b.createdAt);
    return result;
  }, [state.commentReplies, boardId]);
}

/** Where a comment sits on the board: the top-right corner of its element. */
function anchorOf(api: ExcalidrawImperativeAPI, c: Comment | CommentDraft) {
  const el = c.elementId
    ? api.getSceneElements().find((e) => e.id === c.elementId)
    : undefined;
  if (el) return { x: el.x + Math.max(el.width, 0), y: el.y };
  return { x: c.x, y: c.y };
}

let stopPan: (() => void) | null = null;

/**
 * Glide the board so a comment's open card sits in the middle of the part
 * of the canvas that the side panel (`cover`) leaves visible.
 */
export function panToComment(
  api: ExcalidrawImperativeAPI,
  c: Comment,
  cover?: DOMRect | null,
) {
  stopPan?.();
  const a = api.getAppState();
  const zoom = a.zoom.value;
  const p = anchorOf(api, c);
  let right = a.offsetLeft + a.width;
  if (cover && cover.width > 0 && cover.left > a.offsetLeft && cover.left < right)
    right = cover.left;
  const viewW = right - a.offsetLeft;
  // The card hangs 34px right of its pin and is 300px wide.
  const pinX = Math.max(40, viewW / 2 - 184);
  const pinY = Math.max(60, a.height / 2 - 150);
  const to = { x: pinX / zoom - p.x, y: pinY / zoom - p.y };
  const from = { x: a.scrollX, y: a.scrollY };
  if (
    window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
    Math.hypot(to.x - from.x, to.y - from.y) * zoom < 2
  ) {
    api.updateScene({ appState: { scrollX: to.x, scrollY: to.y } as never });
    return;
  }
  const length = 480;
  const start = performance.now();
  let frame = 0;
  const stop = () => {
    cancelAnimationFrame(frame);
    window.removeEventListener("pointerdown", stop, true);
    window.removeEventListener("wheel", stop, true);
    if (stopPan === stop) stopPan = null;
  };
  const step = (now: number) => {
    const t = Math.min(1, (now - start) / length);
    const e = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
    api.updateScene({
      appState: {
        scrollX: from.x + (to.x - from.x) * e,
        scrollY: from.y + (to.y - from.y) * e,
      } as never,
    });
    if (t < 1) frame = requestAnimationFrame(step);
    else stop();
  };
  window.addEventListener("pointerdown", stop, true);
  window.addEventListener("wheel", stop, true);
  stopPan = stop;
  frame = requestAnimationFrame(step);
}

/**
 * Comment markers drawn over the board. Each open thread shows a small
 * bubble on the element it belongs to; pressing it opens the thread.
 */
export function CommentLayer({
  api,
  board,
  state,
  actions,
  run,
  canComment,
  open,
  onOpen,
  placing,
  onPlacing,
  composing,
  onCompose,
}: {
  api: ExcalidrawImperativeAPI | null;
  board: Board;
  state: CanvasState;
  actions: CanvasActions;
  run: (fn: () => Promise<unknown>) => Promise<void>;
  canComment: boolean;
  open: string;
  onOpen(id: string): void;
  placing: boolean;
  onPlacing(on: boolean): void;
  composing: CommentDraft | null;
  onCompose(draft: CommentDraft | null): void;
}) {
  const [view, setView] = useState<View | null>(null);
  const [, setTick] = useState(0);
  const replies = useReplies(state, board.id);
  const threads = state.comments.filter(
    (c) => c.boardId === board.id && (!c.resolved || c.id === open),
  );

  useEffect(() => {
    if (!api) return;
    let frame = 0;
    const read = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const a = api.getAppState();
        setView({ scrollX: a.scrollX, scrollY: a.scrollY, zoom: a.zoom.value });
        setTick((t) => t + 1);
      });
    };
    read();
    const offScroll = api.onScrollChange(read);
    const offChange = api.onChange(read);
    return () => {
      cancelAnimationFrame(frame);
      offScroll();
      offChange();
    };
  }, [api]);

  useEffect(() => {
    if (!placing) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onPlacing(false);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [placing]);

  if (!api || !view) return null;
  const toScreen = (p: { x: number; y: number }) => ({
    left: (p.x + view.scrollX) * view.zoom,
    top: (p.y + view.scrollY) * view.zoom,
  });

  return (
    <div className="comment-layer">
      {placing && (
        <div
          className="comment-place-catcher"
          onPointerDown={(e) => {
            e.preventDefault();
            const box = e.currentTarget.getBoundingClientRect();
            const x = (e.clientX - box.left) / view.zoom - view.scrollX;
            const y = (e.clientY - box.top) / view.zoom - view.scrollY;
            const hit = [...api.getSceneElements()]
              .reverse()
              .find(
                (el) =>
                  x >= Math.min(el.x, el.x + el.width) &&
                  x <= Math.max(el.x, el.x + el.width) &&
                  y >= Math.min(el.y, el.y + el.height) &&
                  y <= Math.max(el.y, el.y + el.height),
              );
            // A comment on text inside a shape belongs to the shape.
            const owner =
              hit && "containerId" in hit && hit.containerId
                ? api
                    .getSceneElements()
                    .find((el) => el.id === hit.containerId) || hit
                : hit;
            onPlacing(false);
            onOpen("");
            onCompose({ elementId: owner?.id || "", x, y });
          }}
        >
          <span className="comment-place-hint">
            Click anything on the board to comment on it
          </span>
        </div>
      )}
      {threads.map((c) => {
        const pos = toScreen(anchorOf(api, c));
        const count = (replies.get(c.id)?.length || 0) + 1;
        const isOpen = open === c.id;
        return (
          <div
            key={c.id}
            className={`comment-pin ${isOpen ? "is-open" : ""}`}
            style={{ left: pos.left, top: pos.top }}
          >
            <button
              className="comment-marker"
              aria-label={`Comment from ${c.authorName}${count > 1 ? `, ${count} messages` : ""}`}
              aria-expanded={isOpen}
              onClick={() => {
                onCompose(null);
                onOpen(isOpen ? "" : c.id);
              }}
            >
              <span>{initial(c.authorName)}</span>
              {count > 1 && <small>{count}</small>}
            </button>
            {isOpen && (
              <ThreadCard
                comment={c}
                replies={replies.get(c.id) || []}
                canComment={canComment}
                actions={actions}
                run={run}
                onClose={() => onOpen("")}
              />
            )}
          </div>
        );
      })}
      {composing && (
        <div
          className="comment-pin is-open is-new"
          style={toScreen(anchorOf(api, composing))}
        >
          <span className="comment-marker is-draft" aria-hidden="true">
            <span>+</span>
          </span>
          <ComposeCard
            onCancel={() => onCompose(null)}
            onSubmit={(body) =>
              run(async () => {
                const at = anchorOf(api, composing);
                await actions.addComment(
                  board.id,
                  body,
                  at.x,
                  at.y,
                  composing.elementId,
                );
                onCompose(null);
              })
            }
          />
        </div>
      )}
    </div>
  );
}

function Message({
  name,
  time,
  body,
  fresh = false,
}: {
  name: string;
  time: number;
  body: string;
  fresh?: boolean;
}) {
  return (
    <div className={`thread-message ${fresh ? "is-new" : ""}`}>
      <span className="avatar">{initial(name)}</span>
      <div>
        <div className="thread-meta">
          <strong>{name}</strong>
          <time dateTime={new Date(time).toISOString()}>{when(time)}</time>
        </div>
        <p>{body}</p>
      </div>
    </div>
  );
}

function ThreadCard({
  comment,
  replies,
  canComment,
  actions,
  run,
  onClose,
}: {
  comment: Comment;
  replies: CommentReply[];
  canComment: boolean;
  actions: CanvasActions;
  run: (fn: () => Promise<unknown>) => Promise<void>;
  onClose(): void;
}) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [flights, setFlights] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // Replies already there when the card opened don't animate in.
  const seen = useRef(new Set(replies.map((r) => r.id)));
  const last = replies[replies.length - 1]?.id;
  useEffect(() => {
    if (!last || seen.current.has(last)) return;
    const box = list.current;
    box?.scrollTo({ top: box.scrollHeight, behavior: "smooth" });
  }, [last]);
  useEffect(() => {
    const away = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (ref.current?.parentElement?.contains(t)) return;
      onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", key);
    };
  }, []);
  const send = () => {
    const body = draft.trim();
    if (!body || sending) return;
    setFlights((n) => n + 1);
    void run(async () => {
      setSending(true);
      try {
        await actions.replyToComment(comment.id, body);
        setDraft("");
      } finally {
        setSending(false);
      }
    });
  };
  return (
    <div className="thread-card" ref={ref} role="dialog" aria-label="Comment thread">
      <header>
        <span>{comment.resolved ? "Resolved" : "Comment"}</span>
        {canComment && (
          <button
            className="icon-button"
            title={comment.resolved ? "Reopen" : "Resolve"}
            aria-label={comment.resolved ? "Reopen thread" : "Resolve thread"}
            onClick={() =>
              run(async () => {
                await actions.resolveComment(comment.id, !comment.resolved);
                if (!comment.resolved) onClose();
              })
            }
          >
            {comment.resolved ? <RotateCcw size={15} /> : <Check size={16} />}
          </button>
        )}
        <button className="icon-button" aria-label="Close" onClick={onClose}>
          <X size={16} />
        </button>
      </header>
      <div className="thread-messages" ref={list}>
        <Message
          name={comment.authorName}
          time={comment.createdAt}
          body={comment.body}
        />
        {replies.map((r) => (
          <Message
            key={r.id}
            name={r.authorName}
            time={r.createdAt}
            body={r.body}
            fresh={!seen.current.has(r.id)}
          />
        ))}
      </div>
      {canComment && !comment.resolved && (
        <form
          className="thread-input"
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          <textarea
            rows={1}
            value={draft}
            placeholder="Reply"
            aria-label="Reply"
            maxLength={8000}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
          />
          <button
            className="send-button"
            aria-label="Send reply"
            disabled={!draft.trim() || sending}
          >
            <ArrowUp
              key={flights}
              size={16}
              className={flights ? "send-arrow is-flying" : "send-arrow"}
            />
          </button>
        </form>
      )}
    </div>
  );
}

function ComposeCard({
  onCancel,
  onSubmit,
}: {
  onCancel(): void;
  onSubmit(body: string): Promise<void>;
}) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [flights, setFlights] = useState(0);
  const send = () => {
    const body = draft.trim();
    if (!body || sending) return;
    setFlights((n) => n + 1);
    setSending(true);
    void onSubmit(body).finally(() => setSending(false));
  };
  return (
    <div className="thread-card" role="dialog" aria-label="New comment">
      <form
        className="thread-input is-first"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <textarea
          autoFocus
          rows={2}
          value={draft}
          placeholder="Add a comment"
          aria-label="Comment"
          maxLength={10000}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") onCancel();
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
        />
        <button
          className="send-button"
          aria-label="Post comment"
          disabled={!draft.trim() || sending}
        >
          <ArrowUp
            key={flights}
            size={16}
            className={flights ? "send-arrow is-flying" : "send-arrow"}
          />
        </button>
      </form>
    </div>
  );
}

/** Every thread on the board, for finding one. Threads start on the board. */
export function CommentList({
  board,
  state,
  onPick,
}: {
  board: Board;
  state: CanvasState;
  onPick(id: string): void;
}) {
  const replies = useReplies(state, board.id);
  const all = state.comments.filter((c) => c.boardId === board.id);
  const openCount = all.filter((c) => !c.resolved).length;
  const [pickedResolved, setShowResolved] = useState(false);
  // With nothing open, show the resolved threads rather than an empty list.
  const showResolved = pickedResolved || openCount === 0;
  const list = all
    .filter((c) => showResolved || !c.resolved)
    .sort((a, b) => b.createdAt - a.createdAt);
  const resolvedCount = all.filter((c) => c.resolved).length;
  return (
    <div className="panel-content comment-index">
      {resolvedCount > 0 && (
        <div className="segmented small" role="tablist">
          <button
            role="tab"
            aria-selected={!showResolved}
            className={!showResolved ? "active" : ""}
            disabled={openCount === 0}
            title={openCount === 0 ? "No open comments" : undefined}
            onClick={() => setShowResolved(false)}
          >
            Open
          </button>
          <button
            role="tab"
            aria-selected={showResolved}
            className={showResolved ? "active" : ""}
            onClick={() => setShowResolved(true)}
          >
            All
          </button>
        </div>
      )}
      {list.map((c, i) => {
        const r = replies.get(c.id) || [];
        return (
          <button
            key={c.id}
            className={`thread-row ${c.resolved ? "is-resolved" : ""}`}
            style={{ "--i": i } as never}
            onClick={() => onPick(c.id)}
          >
            <span className="avatar">{initial(c.authorName)}</span>
            <span className="thread-row-body">
              <span className="thread-meta">
                <strong>{c.authorName}</strong>
                <time>{when(c.createdAt)}</time>
              </span>
              <span className="thread-row-text">{c.body}</span>
              {(r.length > 0 || c.resolved) && (
                <span className="thread-row-foot">
                  {r.length > 0 &&
                    `${r.length} ${r.length === 1 ? "reply" : "replies"}`}
                  {r.length > 0 && c.resolved && " · "}
                  {c.resolved && "Resolved"}
                </span>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}
