import { lazy, Suspense, useEffect, useState, type ComponentType } from "react";
import type { ConnectedInstance } from "./connected-instances";

// A tab opened before a deploy asks for files that no longer exist. Rather than
// leaving a blank page, reload once to pick up the current build.
const reloadKey = "canvas.chunk-reload";
function lazyScreen<C extends ComponentType<any>>(
  load: () => Promise<{ default: C }>,
) {
  return lazy<C>(async () => {
    try {
      const screen = await load();
      sessionStorage.removeItem(reloadKey);
      return screen;
    } catch (error) {
      let retried = true;
      try {
        retried = sessionStorage.getItem(reloadKey) === "1";
        if (!retried) sessionStorage.setItem(reloadKey, "1");
      } catch {
        /* storage unavailable: fall through to the error */
      }
      if (retried) throw error;
      location.reload();
      return new Promise<{ default: C }>(() => {});
    }
  });
}
const LocalCanvas = lazyScreen(() => import("./components/LocalCanvas"));
const SharedCanvas = lazyScreen(() => import("./App"));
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
    view: "shared" | "local" | "local-boards",
    file: File | null = null,
    boardId?: string,
    instance: ConnectedInstance | null = null,
  ) => {
    const next = view === "shared";
    const search = new URLSearchParams({ mode: next ? "shared" : "local" });
    if (view === "local-boards") search.set("view", "boards");
    history.pushState({}, "", `/?${search}`);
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
            import.meta.env.MODE === "mock" ? undefined : () => open("local")
          }
          onOpenLocalWorkspace={
            import.meta.env.MODE === "mock"
              ? undefined
              : () => open("local-boards")
          }
        />
      ) : (
        <LocalCanvas
          onConnect={() => open("shared")}
          onInstance={(instance) => open("shared", null, undefined, instance)}
          onPublish={(file, boardId) => open("shared", file, boardId)}
        />
      )}
    </Suspense>
  );
}
