import { useState } from "react";
import { CheckCheck } from "lucide-react";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type { CanvasActions, Comment, CommentReply } from "../domain";
import { initial } from "../App";

export function CommentThread({
  comment,
  replies,
  canComment,
  actions,
  api,
  run,
}: {
  comment: Comment;
  replies: CommentReply[];
  canComment: boolean;
  actions: CanvasActions;
  api: ExcalidrawImperativeAPI | null;
  run: (fn: () => Promise<unknown>) => Promise<void>;
}) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  return (
    <article
      className={`comment ${comment.resolved ? "resolved" : ""}`}
      aria-label={`Comment by ${comment.authorName}`}
    >
      <div className="comment-author">
        <span className="avatar">{initial(comment.authorName)}</span>
        <strong>{comment.authorName}</strong>
        <time dateTime={new Date(comment.createdAt).toISOString()}>
          {new Date(comment.createdAt).toLocaleDateString(undefined, {
            month: "short",
            day: "numeric",
          })}
        </time>
      </div>
      <p>{comment.body}</p>
      <div className="comment-footer">
        {comment.elementId && (
          <button
            className="text-button"
            onClick={() => {
              const element = api
                ?.getSceneElements()
                .find((element) => element.id === comment.elementId);
              if (element) api?.scrollToContent(element, { animate: true });
            }}
          >
            View on board
          </button>
        )}
        {canComment && (
          <button
            className="text-button"
            onClick={() =>
              run(() => actions.resolveComment(comment.id, !comment.resolved))
            }
          >
            <CheckCheck size={14} />
            {comment.resolved ? "Reopen" : "Resolve"}
          </button>
        )}
      </div>
      {replies.length > 0 && (
        <ol className="comment-replies" aria-label="Thread replies">
          {replies.map((reply) => (
            <li key={reply.id}>
              <div className="comment-author">
                <span className="avatar">{initial(reply.authorName)}</span>
                <strong>{reply.authorName}</strong>
                <time dateTime={new Date(reply.createdAt).toISOString()}>
                  {new Date(reply.createdAt).toLocaleString(undefined, {
                    month: "short",
                    day: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                </time>
              </div>
              <p>{reply.body}</p>
            </li>
          ))}
        </ol>
      )}
      {canComment && !comment.resolved && (
        <form
          className="comment-reply-compose"
          onSubmit={(event) => {
            event.preventDefault();
            const body = draft.trim();
            if (!body || sending) return;
            void run(async () => {
              setSending(true);
              try {
                await actions.replyToComment(comment.id, body);
                setDraft((current) => (current.trim() === body ? "" : current));
              } finally {
                setSending(false);
              }
            });
          }}
        >
          <label className="field">
            Reply to thread
            <textarea
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              maxLength={8000}
              required
              placeholder="Continue the conversation…"
            />
          </label>
          <button className="button" disabled={sending || !draft.trim()}>
            {sending ? "Posting…" : "Post reply"}
          </button>
        </form>
      )}
      {canComment && comment.resolved && (
        <p className="muted">Reopen this thread to reply.</p>
      )}
    </article>
  );
}
