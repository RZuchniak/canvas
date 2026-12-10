import { lazy, Suspense, useEffect, useState } from "react";
import type { ConnectedInstance } from "./connected-instances";

const LocalCanvas = lazy(() => import("./components/LocalCanvas"));
const SharedCanvas = lazy(() => import("./App"));
const pendingCopyKey = "canvas.pending-local-copy";

function pendingCopy() {
  try {
    return sessionStorage.getItem(pendingCopyKey);
  } catch {
    return null;
  }
}

function rememberCopy(boardId: string | null) {
  try {
    if (boardId) sessionStorage.setItem(pendingCopyKey, boardId);
    else sessionStorage.removeItem(pendingCopyKey);
  } catch {
    // A copy can still be confirmed without leaving the page.
  }
}

function shouldOpenSharedCanvas() {
  return (
    import.meta.env.MODE === "mock" ||
    new URLSearchParams(location.search).get("mode") !== "local"
  );
}

export default function CanvasEntry() {
  const [shared, setShared] = useState(shouldOpenSharedCanvas);
  const [archive, setArchive] = useState<File | null>(null);
  const [requestedInstance, setRequestedInstance] =
    useState<ConnectedInstance | null>(null);

  useEffect(() => {
    const boardId = shared ? pendingCopy() : null;
    if (!boardId) return;
    let active = true;
    void import("./local-board")
      .then(async ({ loadLocalBoard, localBoardArchive }) => {
        const board = await loadLocalBoard(boardId);
        if (!active || pendingCopy() !== boardId) return;
        if (board) setArchive(localBoardArchive(board));
        else rememberCopy(null);
      })
      .catch(() => {
        if (active && pendingCopy() === boardId) rememberCopy(null);
      });
    return () => {
      active = false;
    };
    // Restore only after a full-page return, not when a live file is handed over.
  }, []);

  useEffect(() => {
    const readLocation = () => {
      const next = shouldOpenSharedCanvas();
      if (!next) {
        setArchive(null);
        setRequestedInstance(null);
        rememberCopy(null);
      }
      setShared(next);
    };
    window.addEventListener("popstate", readLocation);
    window.addEventListener("hashchange", readLocation);
    return () => {
      window.removeEventListener("popstate", readLocation);
      window.removeEventListener("hashchange", readLocation);
    };
  }, []);

  const open = (
    next: boolean,
    file: File | null = null,
    boardId?: string,
    instance: ConnectedInstance | null = null,
  ) => {
    history.pushState({}, "", next ? "/?mode=shared" : "/?mode=local");
    rememberCopy(boardId ?? null);
    setArchive(file);
    setRequestedInstance(instance);
    setShared(next);
  };

  return (
    <Suspense
      fallback={
        <div role="status" className="canvas-entry-loading">
          Opening Canvas…
        </div>
      }
    >
      {shared ? (
        <SharedCanvas
          localArchive={archive}
          requestedInstance={requestedInstance}
          onLocalArchiveCopied={() => {
            rememberCopy(null);
            setArchive(null);
          }}
          onOpenLocal={
            import.meta.env.MODE === "mock" ? undefined : () => open(false)
          }
        />
      ) : (
        <LocalCanvas
          onConnect={() => open(true)}
          onInstance={(instance) => open(true, null, undefined, instance)}
          onPublish={(file, boardId) => open(true, file, boardId)}
        />
      )}
    </Suspense>
  );
}
