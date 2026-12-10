import { lazy, Suspense, useEffect, useState } from "react";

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
  if (import.meta.env.MODE === "mock") return true;
  const url = new URL(location.href);
  if (url.searchParams.get("mode") === "local") return false;
  if (
    url.searchParams.get("mode") === "shared" ||
    url.pathname !== "/" ||
    url.hash.length > 1 ||
    ["code", "error", "invite", "workspaceInvite", "organizationInvite"].some(
      (key) => url.searchParams.has(key),
    )
  )
    return true;
  if (typeof history.state?.canvasShared === "boolean")
    return history.state.canvasShared;
  if (pendingCopy()) return true;
  try {
    return !!localStorage.getItem("canvas.connection");
  } catch {
    return false;
  }
}

export default function CanvasEntry() {
  const [shared, setShared] = useState(shouldOpenSharedCanvas);
  const [archive, setArchive] = useState<File | null>(null);

  useEffect(() => {
    if (!location.search && !location.hash && location.pathname === "/") {
      history.replaceState({ ...history.state, canvasShared: shared }, "");
    }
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

  const open = (next: boolean, file: File | null = null, boardId?: string) => {
    history.pushState(
      { canvasShared: next },
      "",
      next ? "/?mode=shared" : "/?mode=local",
    );
    rememberCopy(boardId ?? null);
    setArchive(file);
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
          onPublish={(file, boardId) => open(true, file, boardId)}
        />
      )}
    </Suspense>
  );
}
