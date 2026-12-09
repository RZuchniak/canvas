import { ArrowLeft, ArrowRight, Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { AiBoardPlan } from "../templates";

export function AiBoardDraft({
  generate,
  create,
  initialTitle,
  demo,
  workspaceId,
  busy,
  online,
  pendingBoardIds,
  onBack,
  onCancel,
}: {
  generate: (
    prompt: string,
    workspaceId: string,
    signal: AbortSignal,
  ) => Promise<AiBoardPlan>;
  create: (id: string, title: string, plan: AiBoardPlan) => void;
  initialTitle: string;
  demo: boolean;
  workspaceId: string;
  busy: boolean;
  online: boolean;
  pendingBoardIds: string[];
  onBack: () => void;
  onCancel: () => void;
}) {
  const [prompt, setPrompt] = useState("");
  const [draft, setDraft] = useState<{ id: string; plan: AiBoardPlan } | null>(
    null,
  );
  const [titleOverride, setTitleOverride] = useState(
    initialTitle.trim() || undefined,
  );
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const title = titleOverride ?? draft?.plan.title ?? "";
  const interrupted = draft !== null && pendingBoardIds.includes(draft.id);
  const disabled = busy || interrupted;
  const validTitle = new TextEncoder().encode(title.trim()).length <= 200;

  const generatePreview = async () => {
    if (request.current || !prompt.trim() || !online || disabled) return;
    const controller = new AbortController();
    request.current = controller;
    setDraft(null);
    setError("");
    setGenerating(true);
    try {
      const plan = await generate(
        prompt.trim(),
        workspaceId,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setDraft({ id: crypto.randomUUID(), plan });
    } catch (failure) {
      if (!controller.signal.aborted)
        setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setGenerating(false);
    }
  };

  return (
    <>
      <button
        type="button"
        className="text-button ai-board-back"
        disabled={busy}
        onClick={onBack}
      >
        <ArrowLeft size={15} /> Board templates
      </button>
      <label className="field">
        Describe your board
        <textarea
          autoFocus
          value={prompt}
          maxLength={1000}
          disabled={disabled || generating}
          placeholder="A sprint retro for six people with a section for action items"
          onChange={(event) => {
            setPrompt(event.target.value);
            setDraft(null);
            setError("");
          }}
        />
        <span className="muted">
          {demo
            ? "Demo mode uses sample content. Each successful preview uses one demo credit."
            : "Your prompt is sent to Canvas AI and Cloudflare Workers AI. Each successful preview uses one AI credit."}
        </span>
      </label>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      {generating && <p role="status">Generating your board preview…</p>}
      {draft && (
        <>
          <label className="field">
            Board name
            <input
              value={title}
              placeholder={draft.plan.title}
              disabled={disabled}
              onChange={(event) => setTitleOverride(event.target.value)}
            />
          </label>
          {!validTitle && (
            <p className="inline-error" role="alert">
              Shorten the board name before saving.
            </p>
          )}
          <section className="ai-board-preview" aria-label="Board preview">
            {draft.plan.sections.map((section, index) => (
              <div key={index}>
                <h3>{section.title}</h3>
                {section.notes.length > 0 && (
                  <ul>
                    {section.notes.map((note, noteIndex) => (
                      <li key={noteIndex}>{note}</li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </section>
          {interrupted && (
            <p role="status">
              Close this dialog to review the interrupted creation in command
              recovery.
            </p>
          )}
        </>
      )}
      <div className="modal-footer">
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </button>
        <button
          type="button"
          className={draft ? "button" : "button primary"}
          disabled={disabled || generating || !online || !prompt.trim()}
          onClick={() => void generatePreview()}
        >
          <Sparkles size={16} /> {draft ? "Regenerate" : "Generate preview"}
        </button>
        {draft && (
          <button
            type="button"
            className="button primary"
            disabled={disabled || !online || !validTitle}
            onClick={() => create(draft.id, title, draft.plan)}
          >
            {busy ? "Creating…" : "Create board"} <ArrowRight size={16} />
          </button>
        )}
      </div>
    </>
  );
}
