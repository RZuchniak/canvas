// Preview-only panel that adds a pretend teammate to the open board, so the
// presence UI (cursors, name tags, selection outlines, "is editing" badges,
// avatars, activity) can be tried with one browser. BoardEditor loads this
// only when the app is built with `--mode mock`.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { Bug, ChevronDown, UserMinus, UserPlus } from "lucide-react";
import { collaboratorColor } from "../collab-colors";
import { PEER, debugPeer } from "./store";
import "./debug-peer.css";

const OPEN_KEY = "canvas.mock.debug-peer.open";

/** Finishes any text being typed, so it is saved under the person typing it. */
function finishTyping() {
  const box = document.querySelector<HTMLTextAreaElement>(
    "textarea.excalidraw-wysiwyg",
  );
  box?.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  return !!box;
}

const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

export default function DebugPeer({
  api,
  boardId,
  editable,
  selfName,
}: {
  api: ExcalidrawImperativeAPI;
  boardId: string;
  editable: boolean;
  selfName: string;
}) {
  const debug = useSyncExternalStore(debugPeer.subscribe, debugPeer.get);
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(OPEN_KEY) !== "0";
    } catch {
      return true;
    }
  });
  const mySelection = useRef<Record<string, true>>({});
  const peerColor = collaboratorColor(PEER.identity);

  useEffect(() => {
    try {
      localStorage.setItem(OPEN_KEY, open ? "1" : "0");
    } catch {
      /* memory only */
    }
  }, [open]);

  const select = (ids: Record<string, true>) =>
    api.updateScene({
      appState: { selectedElementIds: ids, selectedGroupIds: {} } as never,
    });

  const switchTo = (asPeer: boolean) => {
    if (!debug.present || debug.driving === asPeer) return;
    const wasTyping = finishTyping();
    // Let a finished text edit save under the person who typed it first.
    setTimeout(
      () => {
        const current = { ...api.getAppState().selectedElementIds } as Record<
          string,
          true
        >;
        if (asPeer) {
          mySelection.current = current;
          debugPeer.drive(true);
          const peer = debugPeer.peer();
          select(
            peer?.boardId === boardId
              ? Object.fromEntries(peer.selectedIds.map((id) => [id, true]))
              : {},
          );
        } else {
          debugPeer.drive(false);
          select(mySelection.current);
        }
      },
      wasTyping ? 80 : 0,
    );
  };

  const add = () => {
    const a = api.getAppState();
    const centre = {
      x: -a.scrollX + a.width / 2 / a.zoom.value,
      y: -a.scrollY + a.height / 2 / a.zoom.value,
    };
    // Start a little off-centre so the cursor doesn't sit under yours.
    debugPeer.add(
      boardId,
      centre.x + 140 / a.zoom.value,
      centre.y - 60 / a.zoom.value,
    );
  };

  // ` (backtick) switches who you're moving as, without leaving the board.
  const switchRef = useRef(switchTo);
  switchRef.current = switchTo;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "`" || e.metaKey || e.ctrlKey || e.altKey) return;
      if (typing(e.target) || !debugPeer.get().present) return;
      e.preventDefault();
      e.stopPropagation();
      switchRef.current(!debugPeer.get().driving);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // Leaving the board hands control back to you.
  useEffect(() => () => debugPeer.drive(false), []);

  const peerHere = debug.present && debugPeer.peer()?.boardId === boardId;

  if (!open)
    return (
      <button
        className={`debug-peer-pill ${debug.driving ? "is-driving" : ""}`}
        onClick={() => setOpen(true)}
        style={{ "--peer": peerColor.stroke } as React.CSSProperties}
      >
        <Bug size={14} />
        {debug.driving ? `Moving as ${PEER.name}` : "Test collaborator"}
      </button>
    );

  return (
    <section
      className={`debug-peer ${debug.driving ? "is-driving" : ""}`}
      aria-label="Test collaborator"
      style={
        {
          "--peer": peerColor.stroke,
          "--peer-soft": peerColor.background,
        } as React.CSSProperties
      }
    >
      <header>
        <Bug size={14} />
        <strong>Test collaborator</strong>
        <span className="debug-peer-tag">Preview only</span>
        <button
          className="debug-peer-close"
          aria-label="Collapse"
          onClick={() => setOpen(false)}
        >
          <ChevronDown size={16} />
        </button>
      </header>
      {!debug.present ? (
        <>
          <p>
            Add a pretend teammate to see someone else's cursor, selection and
            edits on this board.
          </p>
          <button className="debug-peer-add" onClick={add}>
            <UserPlus size={15} />
            Add {PEER.name}
          </button>
        </>
      ) : (
        <>
          <span className="debug-peer-label">You're moving as</span>
          <div className="debug-peer-switch" role="radiogroup">
            <button
              role="radio"
              aria-checked={!debug.driving}
              className={!debug.driving ? "is-on" : ""}
              onClick={() => switchTo(false)}
            >
              <i className="is-you">{selfName.trim().charAt(0).toUpperCase()}</i>
              {selfName}
            </button>
            <button
              role="radio"
              aria-checked={debug.driving}
              className={debug.driving ? "is-on" : ""}
              onClick={() => switchTo(true)}
            >
              <i style={{ background: peerColor.stroke }}>S</i>
              {PEER.name.split(" ")[0]}
            </button>
          </div>
          <p>
            {debug.driving
              ? editable
                ? "Your pointer, selections, typing and comments now count as Sam's. Switch back to see them from your side."
                : "Your pointer and selections now count as Sam's. Switch back to see them from your side."
              : peerHere
                ? "Sam's cursor and selection stay where you left them."
                : "Sam is on another board. Switch to Sam to bring them here."}
          </p>
          <footer>
            <span className="debug-peer-key">
              Press <kbd>`</kbd> to switch
            </span>
            <button className="debug-peer-remove" onClick={debugPeer.remove}>
              <UserMinus size={14} />
              Remove
            </button>
          </footer>
        </>
      )}
    </section>
  );
}
