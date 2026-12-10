import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Excalidraw } from "@excalidraw/excalidraw";
import type {
  AppState,
  BinaryFiles,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import {
  ArrowLeft,
  ArrowUpRight,
  Download,
  LoaderCircle,
  Plus,
  Share2,
} from "lucide-react";
import { saveFile } from "../download";
import {
  localBoardArchive,
  loadLocalBoard,
  listLocalBoards,
  saveLocalBoard,
} from "../local-board";
import type { LocalBoard, LocalBoardSummary } from "../local-board";
import {
  useConnectedInstances,
  type ConnectedInstance,
} from "../connected-instances";
import { InstanceSwitcher } from "./InstanceSwitcher";
import { BoardThumbnail, sceneFromElements } from "./BoardThumbnail";
import "./LocalCanvas.css";

// The host guide shares dialog chrome with the shared app, so load it only on demand.
const BackendSetupDialog = lazy(() =>
  import("./ConnectionDialogs").then((m) => ({
    default: m.BackendSetupDialog,
  })),
);

const LOCAL_BOARD_ID = "quick-board";
const ACTIVE_BOARD_KEY = "canvas.active-local-board.v1";
const EMPTY_FILES: BinaryFiles = {};

function localBoardsView() {
  return new URLSearchParams(location.search).get("view") === "boards";
}

export type LocalCanvasProps = {
  /** Switch to the shared workspace experience, including invitation joining. */
  onConnect: () => void;
  onInstance: (instance: ConnectedInstance) => void;
  /** Hand the parent a portable .canvas archive for its normal import flow. */
  onPublish: (archive: File, boardId: string) => void;
};

function relativeDate(value: number) {
  if (!value) return "just now";
  const mins = Math.max(0, Math.floor((Date.now() - value) / 60000));
  return mins < 1
    ? "just now"
    : mins < 60
      ? `${mins}m ago`
      : mins < 1440
        ? `${Math.floor(mins / 60)}h ago`
        : new Date(value).toLocaleDateString(undefined, {
            month: "short",
            day: "numeric",
          });
}

function fileMap(files: BinaryFiles) {
  return Object.fromEntries(
    Object.entries(files).map(([id, file]) => [id, { ...file }]),
  ) as LocalBoard["files"];
}

export default function LocalCanvas({
  onConnect,
  onInstance,
  onPublish,
}: LocalCanvasProps) {
  const instances = useConnectedInstances();
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [initial, setInitial] = useState<LocalBoard | null>(null);
  const [boards, setBoards] = useState<LocalBoardSummary[]>([]);
  const [showBoards, setShowBoards] = useState(localBoardsView);
  const [boardTitle, setBoardTitle] = useState("");
  const [switching, setSwitching] = useState(false);
  const [hostGuide, setHostGuide] = useState(false);
  const [status, setStatus] = useState("");
  const [storageError, setStorageError] = useState(false);
  const latest = useRef<LocalBoard | null>(null);
  const sceneSignature = useRef("");
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSave = useRef<LocalBoard | null>(null);
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  const actionQueue = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    const onPopState = () => setShowBoards(localBoardsView());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const openView = useCallback((boards: boolean) => {
    if (boards !== localBoardsView()) {
      const url = new URL(location.href);
      if (boards) url.searchParams.set("view", "boards");
      else url.searchParams.delete("view");
      history.pushState({}, "", url);
    }
    setShowBoards(boards);
  }, []);

  const runAction = useCallback((action: () => Promise<void>) => {
    const next = actionQueue.current.catch(() => {}).then(action);
    actionQueue.current = next.catch(() => {});
    return next;
  }, []);

  useEffect(() => {
    let active = true;
    let preferred = LOCAL_BOARD_ID;
    try {
      preferred = sessionStorage.getItem(ACTIVE_BOARD_KEY) || LOCAL_BOARD_ID;
    } catch {
      /* session storage may be unavailable */
    }
    void loadLocalBoard(preferred)
      .then((board) => board ?? loadLocalBoard(LOCAL_BOARD_ID))
      .then((board) => {
        if (!active) return;
        const loaded = board ?? {
          id: LOCAL_BOARD_ID,
          title: "Untitled board",
          elements: [],
          files: {},
          updatedAt: Date.now(),
        };
        latest.current = loaded;
        setBoardTitle(loaded.title);
        try {
          sessionStorage.setItem(ACTIVE_BOARD_KEY, loaded.id);
        } catch {
          /* optional */
        }
        sceneSignature.current = JSON.stringify([
          loaded.elements,
          loaded.files,
        ]);
        setInitial(loaded);
        setStatus(board ? "Saved in this browser" : "");
        void listLocalBoards()
          .then(setBoards)
          .catch(() => {});
      })
      .catch(() => {
        if (!active) return;
        const empty: LocalBoard = {
          id: LOCAL_BOARD_ID,
          title: "Untitled board",
          elements: [],
          files: {},
          updatedAt: Date.now(),
        };
        latest.current = empty;
        sceneSignature.current = JSON.stringify([empty.elements, empty.files]);
        setInitial(empty);
        setStorageError(true);
      });
    return () => {
      active = false;
    };
  }, []);

  const flushSave = useCallback(() => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    const board = pendingSave.current;
    if (!board) return saveQueue.current;
    pendingSave.current = null;
    const signature = JSON.stringify([board.elements, board.files]);
    const write = saveQueue.current.then(() => saveLocalBoard(board));
    saveQueue.current = write
      .then(() => {
        setStorageError(false);
        if (sceneSignature.current === signature)
          setStatus("Saved in this browser");
      })
      .catch(() => {
        setStorageError(true);
      });
    return saveQueue.current;
  }, []);

  useEffect(() => {
    if (!showBoards) return;
    let active = true;
    void flushSave()
      .then(listLocalBoards)
      .then((saved) => {
        if (active) setBoards(saved);
      })
      .catch(() => {
        if (active) setStorageError(true);
      });
    return () => {
      active = false;
    };
  }, [flushSave, showBoards]);

  const persist = useCallback(
    (elements: readonly ExcalidrawElement[], files: BinaryFiles) => {
      if (latest.current && initial && latest.current.id !== initial.id) return;
      const nextElements = elements.map((element) => ({
        ...element,
      })) as LocalBoard["elements"];
      const nextFiles = fileMap(files);
      const signature = JSON.stringify([nextElements, nextFiles]);
      if (signature === sceneSignature.current) return;
      sceneSignature.current = signature;
      const previous = latest.current;
      const board: LocalBoard = {
        id: latest.current?.id ?? initial?.id ?? LOCAL_BOARD_ID,
        title: previous?.title ?? "Untitled board",
        elements: nextElements,
        files: nextFiles,
        updatedAt: Date.now(),
      };
      latest.current = board;
      pendingSave.current = board;
      setStatus("Saving…");
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => {
        void flushSave();
      }, 250);
    },
    [flushSave, initial?.id],
  );

  useEffect(
    () => () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
    },
    [],
  );

  const currentBoard = useCallback(() => {
    if (!api) return;
    const scene = api.getSceneElements();
    const files = api.getFiles();
    const board: LocalBoard = {
      id: initial?.id ?? LOCAL_BOARD_ID,
      title: latest.current?.title ?? "Untitled board",
      elements: scene.map((element) => ({
        ...element,
      })) as LocalBoard["elements"],
      files: fileMap(files),
      updatedAt: Date.now(),
    };
    latest.current = board;
    return board;
  }, [api, initial?.id]);

  const exportArchive = useCallback(async () => {
    await runAction(async () => {
      await flushSave();
      const board = currentBoard();
      if (!board) return;
      saveFile(localBoardArchive(board), "my-board.canvas");
      setStatus("Board downloaded");
    });
  }, [currentBoard, flushSave, runAction]);

  const publish = useCallback(async () => {
    await runAction(async () => {
      await flushSave();
      const board = currentBoard();
      if (board) onPublish(localBoardArchive(board), board.id);
    });
  }, [currentBoard, flushSave, onPublish, runAction]);

  const connect = useCallback(async () => {
    await runAction(async () => {
      await flushSave();
      onConnect();
    });
  }, [flushSave, onConnect, runAction]);

  const switchBoard = useCallback(
    (id: string) =>
      runAction(async () => {
        if (!id) return;
        if (id === latest.current?.id) {
          openView(false);
          return;
        }
        setSwitching(true);
        try {
          await flushSave();
          const board = await loadLocalBoard(id);
          if (!board) return;
          latest.current = board;
          pendingSave.current = null;
          sceneSignature.current = JSON.stringify([
            board.elements,
            board.files,
          ]);
          setInitial(board);
          setBoardTitle(board.title);
          setStatus("Saved in this browser");
          openView(false);
          try {
            sessionStorage.setItem(ACTIVE_BOARD_KEY, board.id);
          } catch {
            /* optional */
          }
        } catch {
          setStorageError(true);
        } finally {
          setSwitching(false);
        }
      }),
    [flushSave, openView, runAction],
  );

  const createBoard = useCallback(
    () =>
      runAction(async () => {
        setSwitching(true);
        try {
          await flushSave();
          const title = `Untitled board ${boards.length + 1}`;
          const board: LocalBoard = {
            id:
              globalThis.crypto?.randomUUID?.() ??
              `local-${Date.now()}-${Math.random().toString(36).slice(2)}`,
            title,
            elements: [],
            files: {},
            updatedAt: Date.now(),
          };
          await saveLocalBoard(board);
          latest.current = board;
          pendingSave.current = null;
          sceneSignature.current = JSON.stringify([
            board.elements,
            board.files,
          ]);
          setInitial(board);
          setBoardTitle(title);
          setStatus("Saved in this browser");
          setStorageError(false);
          try {
            sessionStorage.setItem(ACTIVE_BOARD_KEY, board.id);
          } catch {
            /* optional */
          }
          setBoards(await listLocalBoards());
          openView(false);
        } catch {
          setStorageError(true);
        } finally {
          setSwitching(false);
        }
      }),
    [boards.length, flushSave, openView, runAction],
  );

  const renameBoard = useCallback(
    () =>
      runAction(async () => {
        const active = latest.current;
        const title = boardTitle.trim();
        if (!active || !title || title === active.title) {
          if (active) setBoardTitle(active.title);
          return;
        }
        await flushSave();
        const renamed = { ...latest.current!, title };
        try {
          await saveLocalBoard(renamed);
          latest.current = renamed;
          setInitial(renamed);
          setBoardTitle(title);
          setStatus("Saved in this browser");
          setStorageError(false);
          setBoards(await listLocalBoards());
        } catch {
          setStorageError(true);
          setBoardTitle(latest.current?.title ?? "Untitled board");
        }
      }),
    [boardTitle, flushSave, runAction],
  );

  const cards = useMemo(() => {
    if (!initial) return [];
    const list: LocalBoardSummary[] = boards.some(({ id }) => id === initial.id)
      ? boards
      : [initial, ...boards];
    return list.map((board) => ({
      ...board,
      scene: sceneFromElements(board.id, board.elements),
    }));
  }, [boards, initial]);

  if (!initial)
    return (
      <main className="local-canvas-loading" aria-label="Loading your board">
        <LoaderCircle className="local-spin" size={20} /> Loading your board…
      </main>
    );

  return (
    <main className="local-canvas">
      <header className="local-canvas-header">
        <InstanceSwitcher
          local
          instances={instances}
          onLocal={() => openView(true)}
          onConnect={connect}
          onHost={() => setHostGuide(true)}
          connectLabel="Join with an invitation"
          onInstance={(instance) =>
            void runAction(async () => {
              await flushSave();
              onInstance(instance);
            })
          }
        />
        {!showBoards && (
          <div className="local-board-nav">
            <button
              className="local-new-board"
              type="button"
              onClick={() => openView(true)}
              aria-label="Back to boards"
              title="Back to boards"
            >
              <ArrowLeft size={16} /> <span>Boards</span>
            </button>
            <input
              className="local-board-title"
              aria-label="Board title"
              value={boardTitle}
              onChange={(event) => setBoardTitle(event.target.value)}
              onBlur={() => void renameBoard()}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
              maxLength={200}
            />
            <select
              aria-label="Switch local board"
              value={initial.id}
              onChange={(event) => void switchBoard(event.target.value)}
              disabled={switching}
            >
              {[
                {
                  id: initial.id,
                  title: initial.title,
                  updatedAt: initial.updatedAt,
                },
                ...boards.filter((board) => board.id !== initial.id),
              ].map((board) => (
                <option key={board.id} value={board.id}>
                  {board.title}
                </option>
              ))}
            </select>
            <button
              className="local-new-board"
              onClick={() => void createBoard()}
              disabled={switching}
              aria-label="Create a new local board"
              title="New board"
            >
              <Plus size={16} />
              <span>New</span>
            </button>
          </div>
        )}
        <div className="local-canvas-actions">
          <span className="local-save-status" role="status" aria-live="polite">
            {storageError
              ? "Browser storage unavailable — download to keep your work"
              : status}
          </span>
          {!showBoards && (
            <>
              <button
                className="local-action"
                onClick={exportArchive}
                title="Download a portable board"
                aria-label="Download board"
              >
                <Download size={16} /> <span>Download</span>
              </button>
              <button
                className="local-action local-publish"
                onClick={publish}
                aria-label="Share a copy to a connected board"
                title="Share a copy"
              >
                <Share2 size={16} /> <span>Share a copy</span>
              </button>
            </>
          )}
          <button className="local-connect" onClick={connect}>
            Join a workspace <ArrowUpRight size={16} />
          </button>
        </div>
      </header>
      {showBoards && (
        <section
          className="local-boards"
          aria-labelledby="local-boards-heading"
        >
          <div className="local-boards-heading">
            <h1 id="local-boards-heading">All boards</h1>
            <button
              className="button primary"
              type="button"
              disabled={switching}
              onClick={() => void createBoard()}
            >
              <Plus size={16} /> New board
            </button>
          </div>
          <div className="board-grid">
            {cards.map(({ id, title, updatedAt, scene }, index) => (
              <article
                className="board-card"
                key={id}
                style={{ "--i": Math.min(index, 12) } as React.CSSProperties}
              >
                <button
                  type="button"
                  className="board-preview"
                  tabIndex={-1}
                  aria-hidden="true"
                  disabled={switching}
                  onClick={() => void switchBoard(id)}
                >
                  <BoardThumbnail scene={scene} seed={id} remember={false} />
                </button>
                <div className="board-card-info">
                  <button
                    type="button"
                    className="board-name"
                    disabled={switching}
                    onClick={() => void switchBoard(id)}
                  >
                    {title}
                  </button>
                  <div className="board-meta">
                    <span>edited {relativeDate(updatedAt)}</span>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}
      <section
        className="local-canvas-editor"
        aria-label="Drawing board"
        hidden={showBoards}
      >
        <Excalidraw
          key={initial.id}
          excalidrawAPI={setApi}
          initialData={{
            elements: initial.elements as ExcalidrawElement[],
            appState: { viewBackgroundColor: "#ffffff" } as Partial<AppState>,
            files: (initial.files ?? EMPTY_FILES) as BinaryFiles,
            scrollToContent: true,
          }}
          onChange={(elements, _appState, files) => persist(elements, files)}
          name="Canvas local board"
        />
      </section>
      {hostGuide && (
        <Suspense fallback={null}>
          <BackendSetupDialog
            available={false}
            onClose={() => setHostGuide(false)}
          />
        </Suspense>
      )}
    </main>
  );
}
