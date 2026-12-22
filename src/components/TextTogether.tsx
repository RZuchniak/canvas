import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Modal } from "../App";
import { TextSession } from "../text-sync";
import type { CanvasActions, TextDoc } from "../domain";

const SEND_DELAY = 150;
const RETRY_DELAY = 2000;

/**
 * A text box several people can type in at once. Typing is sent as it happens and
 * merged by the server, so there is no save button and no editing lease.
 */
export function TextTogether({
  boardId,
  elementId,
  text,
  row,
  online,
  sessionId,
  mergeText,
  close,
}: {
  boardId: string;
  elementId: string;
  /** The object's current text on the board; undefined once it is deleted. */
  text: string | undefined;
  row: TextDoc | undefined;
  online: boolean;
  /** The editor's lease session, so that its own leases do not block typing. */
  sessionId: string;
  mergeText: CanvasActions["mergeText"];
  close: () => void;
}) {
  const session = useRef<TextSession | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const selection = useRef<[number, number] | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sending = useRef(false);
  const alive = useRef(true);
  const onlineRef = useRef(online);
  onlineRef.current = online;
  const [value, setValue] = useState<string | null>(null);
  const [asked, setAsked] = useState(false);
  const [unsent, setUnsent] = useState(false);
  const [problem, setProblem] = useState("");
  const [dropped, setDropped] = useState<string>();

  const send = useCallback(
    (epoch: number, update: Uint8Array) =>
      mergeText(boardId, elementId, sessionId, epoch, update),
    [mergeText, boardId, elementId, sessionId],
  );

  const flush = useCallback(async (): Promise<boolean> => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const current = session.current;
    if (!current || sending.current || !onlineRef.current) return false;
    sending.current = true;
    let failed = false;
    try {
      for (;;) {
        const epoch = current.epoch;
        const update = current.takeUpdate();
        if (!update) break;
        try {
          await send(epoch, update);
          if (alive.current) setProblem("");
        } catch (failure) {
          // Typing based on a replaced history is reconciled by receive() instead.
          if (current.epoch === epoch) current.requeue(update);
          throw failure;
        }
      }
    } catch (failure) {
      failed = true;
      if (alive.current) setProblem((failure as Error).message);
    } finally {
      sending.current = false;
    }
    if (alive.current) {
      setUnsent(current.hasPending);
      if (failed) timer.current = setTimeout(() => void flush(), RETRY_DELAY);
    }
    return !failed;
  }, [send]);

  const schedule = useCallback(() => {
    if (!timer.current)
      timer.current = setTimeout(() => void flush(), SEND_DELAY);
  }, [flush]);

  // Ask the server to create the history, or replace one that no longer matches.
  const sync = useCallback(async () => {
    try {
      await send(0, new Uint8Array());
      if (alive.current) {
        setAsked(true);
        setProblem("");
      }
    } catch (failure) {
      if (alive.current) setProblem((failure as Error).message);
    }
  }, [send]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (timer.current) clearTimeout(timer.current);
      session.current?.destroy();
      session.current = null;
    };
  }, []);

  useEffect(() => {
    if (online) void sync().then(() => flush());
  }, [online, sync, flush]);

  useEffect(() => {
    if (!row) return;
    const current = session.current;
    if (!current) {
      // Wait for the answer to the first request: an older row may still be stale.
      if (!asked) return;
      session.current = new TextSession(row);
      setValue(session.current.value);
      return;
    }
    const element = area.current;
    const marks = element
      ? ([
          current.mark(element.selectionStart),
          current.mark(element.selectionEnd),
        ] as const)
      : null;
    const result = current.receive(row);
    if (result.kind === "same") return;
    if (result.kind === "reset") {
      if (result.dropped !== undefined) setDropped(result.dropped);
    } else if (marks && element && document.activeElement === element) {
      selection.current = [current.locate(marks[0]), current.locate(marks[1])];
    }
    setValue(result.value);
    if (current.hasPending) schedule();
  }, [row, asked, schedule]);

  // The text changed some other way (canvas typing, undo): start a matching history.
  useEffect(() => {
    const current = session.current;
    if (!current || text === undefined || !online) return;
    if (current.value === text || current.hasPending) return;
    const check = setTimeout(() => {
      if (!sending.current && current.value !== text) void sync();
    }, 1000);
    return () => clearTimeout(check);
  }, [text, value, online, sync]);

  useLayoutEffect(() => {
    if (!selection.current) return;
    area.current?.setSelectionRange(...selection.current);
    selection.current = null;
  }, [value]);

  function type(next: string) {
    const current = session.current;
    if (!current) return;
    current.edit(next);
    setValue(next);
    setUnsent(true);
    schedule();
  }

  async function done() {
    // Keep the box open while typing has not reached the server.
    if (session.current?.hasPending || sending.current) {
      if (!(await flush())) return;
    }
    close();
  }

  const gone = text === undefined;
  return (
    <Modal title="Type together" onClose={() => void done()}>
      <p>
        Everyone who opens this box types into the same text. Changes are sent
        as you type.
      </p>
      <label className="field">
        Shared text
        <textarea
          ref={area}
          autoFocus
          aria-label="Shared text"
          rows={8}
          value={value ?? text ?? ""}
          disabled={value === null || gone}
          onChange={(event) => type(event.target.value)}
        />
      </label>
      {dropped !== undefined && (
        <div role="alert">
          <p>
            The text was replaced by another edit before your last typing
            arrived. Your version:
          </p>
          <pre className="text-together-dropped">{dropped}</pre>
          <button
            type="button"
            className="text-button"
            onClick={() => {
              type(dropped);
              setDropped(undefined);
            }}
          >
            Use my version
          </button>
          <button
            type="button"
            className="text-button"
            onClick={() => setDropped(undefined)}
          >
            Discard it
          </button>
        </div>
      )}
      {problem && <p role="alert">{problem}</p>}
      <p role="status">
        {gone
          ? "This object was deleted."
          : !online
            ? "Offline. Keep this box open; typing is sent when the connection returns."
            : value === null
              ? "Opening…"
              : unsent
                ? "Sending…"
                : "All typing sent."}
      </p>
      <button
        type="button"
        className="button primary"
        onClick={() => void done()}
      >
        Done
      </button>
      {!!problem && unsent && (
        <button type="button" className="text-button" onClick={close}>
          Close and discard unsent typing
        </button>
      )}
    </Modal>
  );
}
