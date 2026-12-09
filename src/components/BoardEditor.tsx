import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Excalidraw,
  CaptureUpdateAction,
  convertToExcalidrawElements,
  exportToBlob,
  exportToSvg,
} from "@excalidraw/excalidraw";
import type {
  AppState,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";
import "@excalidraw/excalidraw/index.css";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Clock3,
  Download,
  Expand,
  Frame,
  History,
  ImagePlus,
  LayoutTemplate,
  List,
  MessageSquare,
  Play,
  Printer,
  Redo2,
  Search,
  Share2,
  Star,
  StickyNote,
  Undo2,
  Users,
  X,
} from "lucide-react";
import type {
  Board,
  CanvasActions,
  CanvasState,
  SceneElement,
  ElementRecord,
} from "../domain";
import { Modal, initial } from "../App";
import { BoardPanels } from "./BoardPanels";
import { FramePrint } from "./FramePrint";
import { CommandRecovery } from "./CommandRecovery";
import { loadBoardAssets, preserveScene, recoveryKey } from "../store";
import {
  EditLeaseManager,
  leaseConflict,
  leaseTargets,
  leaseTokens,
} from "../edit-leases";
import {
  ALL,
  GEOMETRY,
  TEXT,
  changedGroups,
  textEditBaseline,
} from "../scene-fields";
import { clearTextDraft, readTextDraft, saveTextDraft } from "../text-drafts";
import { sceneFingerprint } from "../scene";
import {
  editorFingerprint,
  editorSceneFingerprint,
  sameEditorScene,
  editorBaseline,
} from "../editor-fingerprint";
import { remainingSeconds, serverTime } from "../clock";
import { installEditorControls } from "../editor-controls";
const fingerprint = editorSceneFingerprint;

type Props = {
  board: Board;
  state: CanvasState;
  actions: CanvasActions;
  onSettings: () => void;
};
export function BoardEditor({ board, state, actions, onSettings }: Props) {
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [panel, setPanel] = useState("");
  const [share, setShare] = useState(false);
  const [more, setMore] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [name, setName] = useState(board.title);
  const [selected, setSelected] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [clockTick, setClockTick] = useState(0);
  const now = serverTime(state.serverClock);
  const [error, setError] = useState("");
  const [unsaved, setUnsaved] = useState(false);
  const [savingScenes, setSavingScenes] = useState(0);
  const [textDialog, setTextDialog] = useState<{
    id: string;
    value: string;
    baseline: ElementRecord[];
    recovered?: boolean;
  } | null>(null);
  const [savingText, setSavingText] = useState(false);
  const dialogTextId = useRef<string | null>(null);
  const gestureTargets = useRef(new Map<string, number>());
  const [following, setFollowing] = useState(true);
  const imageRef = useRef<HTMLInputElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const importing = state.importingBoardId === board.id;
  const canComment = board.role !== "viewer";
  const recordsById = useMemo(
    () => new Map(state.elements.map((record) => [record.id, record])),
    [state.elements],
  );
  const remote = useMemo(
    () =>
      state.elements
        .filter((e) => e.boardId === board.id)
        .map((e) => {
          try {
            return { ...JSON.parse(e.json), id: e.id, isDeleted: e.deleted };
          } catch {
            return null;
          }
        })
        .filter(Boolean)
        .sort((a, b) =>
          String(a.index || a.id) < String(b.index || b.id)
            ? -1
            : String(a.index || a.id) > String(b.index || b.id)
              ? 1
              : String(a.id).localeCompare(String(b.id)),
        ) as SceneElement[],
    [state.elements, board.id],
  );
  const origin = useRef({
    endpoint: state.endpoint,
    database: state.database,
    identity: state.identity,
  });
  const recoveryStorageKey = recoveryKey(board.id, origin.current);
  const baseline = useRef(state.elements);
  const editBaseline = useRef(state.elements);
  const initialElements = useRef(remote);
  const signature = useRef(fingerprint(remote));
  const remoteSignature = useRef<string[] | null>(null);
  const lastRecoveredOp = useRef("");
  const ready = useRef(false);
  const dirty = useRef(false);
  const savedScene = () => {
    try {
      return localStorage.getItem(recoveryStorageKey);
    } catch {
      return null;
    }
  };
  const unresolvedRecovery =
    state.pendingCommands.some(
      (command) => !command.boardId || command.boardId === board.id,
    ) ||
    (!!savedScene() && !state.pendingCount && !savingScenes && !dirty.current);
  const editable =
    state.boardLoaded &&
    !importing &&
    !unresolvedRecovery &&
    (board.role === "owner" || board.role === "editor");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (api && canvasRef.current)
      return installEditorControls(canvasRef.current, api, editable, () =>
        imageRef.current?.click(),
      );
  }, [api, editable]);
  const current = useRef<readonly SceneElement[]>(remote);
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const managerRef = useRef<EditLeaseManager | null>(null);
  const getLeaseManager = () => {
    if (!managerRef.current) {
      const sessionId = crypto.randomUUID();
      managerRef.current = new EditLeaseManager(sessionId, {
        acquire: (ids) =>
          actionsRef.current.acquireFieldLeases(
            board.id,
            sessionId,
            leaseTargets(ids),
            origin.current,
          ),
        release: (ids) =>
          actionsRef.current.releaseFieldLeases(
            board.id,
            sessionId,
            leaseTargets(ids),
            origin.current,
          ),
      });
    }
    return managerRef.current;
  };
  const activeIds = (app: Partial<AppState>) => {
    const ids = new Map(gestureTargets.current);
    const add = (id: string, groups: number) => {
      if (recordsById.get(id)?.deleted === false)
        ids.set(id, (ids.get(id) || 0) | groups);
    };
    if (app.editingTextElement) add(app.editingTextElement.id, TEXT);
    if (dialogTextId.current) add(dialogTextId.current, TEXT);
    if (app.selectedElementsAreBeingDragged || app.isResizing || app.isRotating)
      Object.keys(app.selectedElementIds || {}).forEach((id) =>
        add(id, GEOMETRY),
      );
    // Bound note text and its container form one editing operation.
    for (const [id, groups] of [...ids]) {
      const record = recordsById.get(id);
      if (!record) continue;
      const element = JSON.parse(record.json);
      if (element.containerId && groups & TEXT)
        add(element.containerId, GEOMETRY);
      for (const bound of element.boundElements || [])
        if (bound.type === "text" && groups & GEOMETRY) add(bound.id, GEOMETRY);
    }
    return [...ids]
      .filter(([id]) => recordsById.get(id)?.deleted === false)
      .flatMap(([id, groups]) => leaseTokens(id, groups));
  };
  const commitScene = async (
    elements: readonly SceneElement[],
    records: readonly ElementRecord[],
    manager = getLeaseManager(),
  ) => {
    const byId = new Map(records.map((record) => [record.id, record]));
    const ids = elements.flatMap((element) => {
      const record = byId.get(element.id);
      return record && !record.deleted
        ? leaseTokens(
            element.id,
            record.deleted !== !!element.isDeleted
              ? ALL
              : changedGroups(JSON.parse(record.json), element),
          )
        : [];
    });
    setSavingScenes((count) => count + 1);
    try {
      await manager.withCommit(ids, () =>
        actionsRef.current.saveScene(
          board.id,
          elements,
          records,
          origin.current,
          manager.sessionId,
          board.generationId,
        ),
      );
    } catch (failure) {
      const stored = preserveScene(board.id, elements, origin.current);
      throw new Error(
        (failure instanceof Error ? failure.message : String(failure)) +
          (stored
            ? ""
            : " Download recovery before leaving; browser recovery storage is unavailable."),
      );
    } finally {
      setSavingScenes((count) => count - 1);
    }
  };
  const run = useCallback(async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => {
    const t = setInterval(() => setClockTick((tick) => tick + 1), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    const resolved = state.resolvedCommand;
    if (
      !resolved ||
      resolved.boardId !== board.id ||
      lastRecoveredOp.current === resolved.opId ||
      dirty.current ||
      savingScenes ||
      state.pendingCount
    )
      return;
    lastRecoveredOp.current = resolved.opId;
    setError("");
    if (resolved.sceneCleared && !savedScene()) {
      remoteSignature.current = null;
      setUnsaved(false);
      if (textDialog) {
        setTextDialog(null);
        dialogTextId.current = null;
        void getLeaseManager()
          .setActive([])
          .catch(() => {});
      }
    }
  }, [state.resolvedCommand, board.id, savingScenes, state.pendingCount]);
  useEffect(() => {
    if (!api || dirty.current || state.pendingCount || savingScenes) return;

    const incoming = fingerprint(remote);
    if (!sameEditorScene(remoteSignature.current, incoming)) {
      remoteSignature.current = incoming;
      current.current = remote;
      api.updateScene({
        elements: remote as never,
        captureUpdate: CaptureUpdateAction.NEVER,
      });
    }
    // The editor repairs duplicate fractional indices deterministically. Those repairs
    // are an adapter baseline, not a new collaborative user command.
    const normalized =
      api.getSceneElementsIncludingDeleted() as unknown as SceneElement[];
    signature.current = fingerprint(normalized);
    current.current = normalized;
    const byId = new Map(normalized.map((element) => [element.id, element]));
    baseline.current = state.elements.map((record) => ({
      ...record,
      json: JSON.stringify(byId.get(record.id) ?? JSON.parse(record.json)),
    }));
    ready.current = true;
  }, [api, remote, state.pendingCount, savingScenes, state.resolvedCommand]);
  useEffect(() => {
    const manager = getLeaseManager();
    const renewal = setInterval(() => {
      void manager.renew().catch((failure) => setError(String(failure)));
    }, 5000);
    return () => {
      clearInterval(renewal);
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
        void commitScene(current.current, editBaseline.current, manager).catch(
          () => {},
        );
      }
      void manager.close().catch(() => {});
      if (managerRef.current === manager) managerRef.current = null;
    };
  }, [board.id]);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if (!(e.ctrlKey || e.metaKey) || !["z", "y"].includes(key)) return;
      const el = e.target as HTMLElement;
      if (["INPUT", "TEXTAREA"].includes(el.tagName) || el.isContentEditable)
        return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (dirty.current || unsaved || state.pendingCount || !editable) return;
      run(() =>
        key === "y" || e.shiftKey
          ? actions.redo(board.id)
          : actions.undo(board.id),
      );
    };
    window.addEventListener("keydown", h, true);
    return () => window.removeEventListener("keydown", h, true);
  }, [actions, board.id, run, unsaved, state.pendingCount, editable]);
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    void loadBoardAssets(board.id)
      .then((assets) => {
        if (!cancelled)
          api.addFiles(
            assets.map((a) => ({
              ...a,
              id: a.id as never,
              dataURL: a.dataURL as never,
              mimeType: a.mimeType as never,
              created: Date.now(),
            })),
          );
      })
      .catch((e) => setError(String(e)));
    return () => {
      cancelled = true;
    };
  }, [api, board.id, remote]);
  useEffect(() => {
    const guard = (e: BeforeUnloadEvent) => {
      if (dirty.current || unsaved || state.pendingCount) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [unsaved, state.pendingCount]);
  useEffect(() => {
    if (!api) return;
    const heartbeat = () => {
      const a = api.getAppState();
      actions.updatePresence(board.id, -a.scrollX, -a.scrollY, selected);
    };
    heartbeat();
    const interval = setInterval(heartbeat, 10_000);
    return () => clearInterval(interval);
  }, [api, board.id, selected.join(",")]);
  const workshop = state.workshops.find((w) => w.boardId === board.id);
  const presence = state.presence.filter(
    (p) =>
      p.boardId === board.id &&
      p.identity !== state.identity &&
      (now === null || now - p.updatedAt < 45000),
  );
  const comments = state.comments.filter(
    (c) => c.boardId === board.id && !c.resolved,
  );
  useEffect(() => {
    if (!api) return;
    const collaborators = new Map(
      presence.map((p) => [
        p.identity,
        {
          username: p.name,
          pointer: { x: p.x, y: p.y, tool: "pointer" as const },
          selectedElementIds: Object.fromEntries(
            p.selectedIds.map((id) => [id, true]),
          ),
          color: { background: "#dbe7ff", stroke: "#4263eb" },
          avatarUrl: undefined,
        },
      ]),
    );
    api.updateScene({ collaborators: collaborators as never });
  }, [api, state.presence, clockTick, state.serverClock]);
  useEffect(() => {
    if (
      !following ||
      !api ||
      !workshop?.frameId ||
      !workshop.presenterId ||
      workshop.presenterId === state.identity
    )
      return;
    const frame = api.getSceneElements().find((e) => e.id === workshop.frameId);
    if (frame)
      api.scrollToContent(frame, { fitToViewport: true, animate: true });
  }, [
    api,
    workshop?.frameId,
    workshop?.presenterId,
    state.identity,
    following,
  ]);
  const change = (elements: readonly SceneElement[], appState: AppState) => {
    const ids = Object.keys(appState.selectedElementIds);
    setSelected((old) => (old.join() === ids.join() ? old : ids));
    if (!ready.current) return;
    if (editable)
      void getLeaseManager()
        .setActive(activeIds(appState))
        .catch((failure) => setError(String(failure)));
    const next = fingerprint(elements);
    if (sameEditorScene(signature.current, next) || !editable) return;
    queueMicrotask(() => api?.history.clear());
    signature.current = next;
    current.current = elements;
    if (!dirty.current) editBaseline.current = baseline.current;
    const before = new Map(
      editBaseline.current.map((record) => [record.id, record]),
    );
    for (const element of elements) {
      const record = before.get(element.id);
      if (
        record &&
        !record.deleted &&
        (record.deleted !== !!element.isDeleted ||
          editorBaseline(record).fingerprint !== editorFingerprint(element))
      )
        gestureTargets.current.set(
          element.id,
          (gestureTargets.current.get(element.id) || 0) |
            (record.deleted !== !!element.isDeleted
              ? ALL
              : changedGroups(editorBaseline(record).element, element)),
        );
    }
    void getLeaseManager()
      .setActive(activeIds(appState))
      .catch((failure) => setError(String(failure)));
    dirty.current = true;
    setUnsaved(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      dirty.current = false;
      void commitScene(elements, editBaseline.current)
        .then(() => {
          setUnsaved(false);
          if (!dirty.current) {
            gestureTargets.current.clear();
            void getLeaseManager()
              .setActive(activeIds(api?.getAppState() || {}))
              .catch(() => {});
          }
        })
        .catch((e) => {
          gestureTargets.current.clear();
          void getLeaseManager()
            .setActive(activeIds(api?.getAppState() || {}))
            .catch(() => {});
          setError(String(e));
        });
    }, 240);
  };
  const add = (kind: "sticky" | "frame") => {
    if (!api) return;
    const a = api.getAppState();
    const x = -a.scrollX + 240 / a.zoom.value,
      y = -a.scrollY + 200 / a.zoom.value;
    const items = convertToExcalidrawElements(
      kind === "sticky"
        ? [
            {
              type: "rectangle",
              x,
              y,
              width: 220,
              height: 180,
              backgroundColor: "#fff0a6",
              fillStyle: "solid",
              strokeColor: "#d9bf60",
              roughness: 0,
              roundness: { type: 3 },
              label: {
                text: "Your idea here",
                fontSize: 22,
                fontFamily: 2,
                strokeColor: "#403a22",
              },
            },
          ]
        : [
            {
              type: "frame",
              x,
              y,
              width: 800,
              height: 560,
              name: "New frame",
              children: [],
            },
          ],
    );
    const next = [
      ...api.getSceneElementsIncludingDeleted(),
      ...items.map((e) => ({ ...e, index: null })),
    ];
    api.updateScene({
      elements: next,
      captureUpdate: CaptureUpdateAction.NEVER,
    });
    change(
      api.getSceneElementsIncludingDeleted() as unknown as SceneElement[],
      api.getAppState(),
    );
  };
  const insertImages = async (
    files: File[],
    point?: { x: number; y: number },
  ) => {
    if (!api || !editable) return;
    for (const [offset, file] of files.entries()) {
      const asset = await actions.uploadAsset(board.id, file, origin.current);
      api.addFiles([
        {
          ...asset,
          id: asset.id as never,
          dataURL: asset.dataURL as never,
          mimeType: asset.mimeType as never,
          created: Date.now(),
          lastRetrieved: Date.now(),
        },
      ]);
      const image = new Image();
      image.src = asset.dataURL;
      await image.decode();
      const app = api.getAppState();
      const x = point?.x ?? -app.scrollX + 200 / app.zoom.value,
        y = point?.y ?? -app.scrollY + 180 / app.zoom.value;
      const items = convertToExcalidrawElements([
        {
          type: "image",
          x: x + offset * 24,
          y: y + offset * 24,
          width: Math.min(image.width, 600),
          height: (Math.min(image.width, 600) * image.height) / image.width,
          fileId: asset.id as never,
        },
      ]);
      api.updateScene({
        elements: [
          ...api.getSceneElementsIncludingDeleted(),
          ...items.map((e) => ({ ...e, index: null })),
        ],
        captureUpdate: CaptureUpdateAction.NEVER,
      });
      change(
        api.getSceneElementsIncludingDeleted() as unknown as SceneElement[],
        api.getAppState(),
      );
    }
  };
  const download = (blob: Blob, name: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  };
  const exportImage = (type: "png" | "svg") =>
    run(async () => {
      if (!api) return;
      const options = {
        elements: api.getSceneElements(),
        appState: { ...api.getAppState(), exportBackground: true },
        files: api.getFiles(),
      };
      if (type === "png")
        download(
          await exportToBlob({ ...options, mimeType: "image/png" }),
          `${board.title}.png`,
        );
      else {
        const svg = await exportToSvg(options);
        download(
          new Blob([svg.outerHTML], { type: "image/svg+xml" }),
          `${board.title}.svg`,
        );
      }
      setMore(false);
    });
  const frames =
    api?.getSceneElements().filter((e) => e.type === "frame") || [];
  const objectList =
    api?.getSceneElements().filter(
      (e) =>
        !e.isDeleted &&
        (!search ||
          String("text" in e ? e.text : "name" in e ? e.name : e.type)
            .toLowerCase()
            .includes(search.toLowerCase())),
    ) || [];
  const remain = remainingSeconds(
    workshop?.timerEndsAt || 0,
    state.serverClock,
  );
  const acceptServerScene = () => {
    localStorage.removeItem(recoveryStorageKey);
    setUnsaved(false);
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    dirty.current = false;
    gestureTargets.current.clear();
    void getLeaseManager()
      .setActive(activeIds(api?.getAppState() || {}))
      .catch(() => {});
    api?.updateScene({
      elements: remote as never,
      captureUpdate: CaptureUpdateAction.NEVER,
    });
    const normalized = (api?.getSceneElementsIncludingDeleted() ??
      remote) as unknown as SceneElement[];
    const byId = new Map(normalized.map((element) => [element.id, element]));
    baseline.current = state.elements.map((record) => ({
      ...record,
      json: JSON.stringify(byId.get(record.id) ?? JSON.parse(record.json)),
    }));
    editBaseline.current = baseline.current;
    signature.current = fingerprint(normalized);
    remoteSignature.current = fingerprint(remote);
    current.current = normalized;
  };
  return (
    <div className="editor-shell">
      <header className="editor-header">
        <button
          className="icon-button"
          aria-label="Back to boards"
          onClick={() => actions.selectBoard(null)}
        >
          <ArrowLeft size={20} />
        </button>
        <span className="brand-mark small">
          <i />
          <i />
          <i />
        </span>
        <span className="editor-divider" />
        <input
          className="board-title-input"
          aria-label="Board title"
          disabled={!editable}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => {
            if (name.trim() && name !== board.title)
              run(() =>
                actions.updateBoard(board.id, name.trim(), board.folder),
              );
            else setName(board.title);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
        />
        <button
          className={`icon-button ${board.favorite ? "is-favorite" : ""}`}
          aria-label="Toggle favorite"
          onClick={() => actions.toggleFavorite(board.id)}
        >
          <Star size={17} fill={board.favorite ? "currentColor" : "none"} />
        </button>
        <span className="save-state">
          <i className={`status-dot ${state.status}`} />
          {importing
            ? "Importing…"
            : !state.boardLoaded
              ? "Loading board…"
              : state.status !== "online"
                ? state.status
                : state.pendingCount || dirty.current
                  ? "Saving…"
                  : unsaved
                    ? "Unsaved changes"
                    : "All changes saved"}
        </span>
        <div className="editor-header-right">
          <div className="presence-stack">
            <button
              className="avatar you"
              title={`${state.displayName} (you)`}
              onClick={onSettings}
            >
              {initial(state.displayName)}
            </button>
            {presence.slice(0, 3).map((p) => (
              <span className="avatar" key={p.identity} title={p.name}>
                {initial(p.name)}
              </span>
            ))}
            {presence.length > 3 && (
              <span className="avatar">+{presence.length - 3}</span>
            )}
          </div>
          <button
            aria-label="Workshop"
            className={
              panel === "workshop" ? "button soft active" : "button soft"
            }
            onClick={() => setPanel(panel === "workshop" ? "" : "workshop")}
          >
            <Users size={17} />
            Workshop
          </button>
          <button
            aria-label="Share"
            className="button primary"
            onClick={() => setShare(true)}
          >
            <Share2 size={16} />
            Share
          </button>
          <div className="relative">
            <button
              className="icon-button"
              aria-label="Board menu"
              aria-expanded={more}
              onClick={() => setMore(!more)}
            >
              <ChevronDown size={18} />
            </button>
            {more && (
              <div className="dropdown editor-menu">
                <button onClick={() => exportImage("png")}>
                  <Download size={16} />
                  Export PNG
                </button>
                <button onClick={() => exportImage("svg")}>
                  <Download size={16} />
                  Export SVG
                </button>
                <button
                  disabled={!frames.length}
                  onClick={() => {
                    setMore(false);
                    setPrinting(true);
                  }}
                >
                  <Printer size={16} />
                  Print frames / PDF
                </button>
                <button
                  onClick={() => run(() => actions.exportBoard(board.id))}
                >
                  <Download size={16} />
                  Portable archive
                </button>
                <button
                  onClick={() =>
                    run(async () => {
                      const id = await actions.duplicateBoard(board.id);
                      await actions.updateBoard(
                        id,
                        `${board.title} template`,
                        "Templates",
                      );
                      setMore(false);
                    })
                  }
                >
                  <LayoutTemplate size={16} />
                  Save as workspace template
                </button>
              </div>
            )}
          </div>
        </div>
      </header>
      {printing && api && (
        <FramePrint
          api={api}
          boardId={board.id}
          title={board.title}
          onClose={() => setPrinting(false)}
        />
      )}
      <div className="editor-body">
        <div
          className="canvas-area"
          ref={canvasRef}
          onPasteCapture={(e) => {
            const files = Array.from(e.clipboardData.files);
            if (!files.length) return;
            e.preventDefault();
            e.stopPropagation();
            if (editable) void run(() => insertImages(files));
          }}
          onDragOverCapture={(e) => {
            if (e.dataTransfer.types.includes("Files")) {
              e.preventDefault();
              e.stopPropagation();
              e.dataTransfer.dropEffect = editable ? "copy" : "none";
            }
          }}
          onDropCapture={(e) => {
            if (!e.dataTransfer.files.length) return;
            e.preventDefault();
            e.stopPropagation();
            if (!editable) return;
            const files = Array.from(e.dataTransfer.files);
            if (
              files.some((f) => !/^image\/(png|jpeg|webp|gif)$/.test(f.type))
            ) {
              setError(
                "Drop PNG, JPEG, WebP, or GIF images here. Use Import board archive from the workspace for board files.",
              );
              return;
            }
            const app = api?.getAppState();
            const point = app
              ? {
                  x:
                    (e.clientX - app.offsetLeft) / app.zoom.value - app.scrollX,
                  y: (e.clientY - app.offsetTop) / app.zoom.value - app.scrollY,
                }
              : undefined;
            void run(() => insertImages(files, point));
          }}
        >
          <Excalidraw
            excalidrawAPI={setApi}
            initialData={{
              elements: initialElements.current as never,
              appState: {
                viewBackgroundColor: "#faf9f6",
                currentItemFontFamily: 2,
                currentItemRoughness: 0,
                currentItemStrokeColor: "#263244",
              },
              scrollToContent: true,
            }}
            onChange={change as never}
            viewModeEnabled={!editable}
            isCollaborating={presence.length > 0}
            name={board.title}
            onPointerUpdate={({ pointer }) =>
              actions.updatePresence(board.id, pointer.x, pointer.y, selected)
            }
            onPaste={(data) => {
              if (
                (data.files && Object.keys(data.files).length) ||
                data.elements?.some((e) => e.type === "image")
              ) {
                setError(
                  "Pasted drawings containing images must be imported as a board archive. Paste image files or use Upload image to add a picture.",
                );
                return false;
              }
              return true;
            }}
            UIOptions={{
              tools: { image: false },
              canvasActions: {
                loadScene: false,
                saveToActiveFile: false,
                export: false,
                toggleTheme: false,
                saveAsImage: false,
              },
            }}
          />
          <div className="canvas-extra-tools">
            <button
              className="icon-button"
              disabled={!editable || !api}
              title="Add sticky note"
              aria-label="Add sticky note"
              onClick={() => add("sticky")}
            >
              <StickyNote size={20} />
            </button>
            <button
              className="icon-button"
              disabled={!editable || !api}
              title="Add frame"
              aria-label="Add frame"
              onClick={() => add("frame")}
            >
              <Frame size={20} />
            </button>
            <button
              className="icon-button"
              disabled={!editable || !api}
              title="Upload image — 0"
              aria-keyshortcuts="0"
              aria-label="Upload image"
              onClick={() => imageRef.current?.click()}
            >
              <ImagePlus size={20} />
            </button>
            <span />
            <button
              className="icon-button"
              title="Fit board to screen"
              aria-label="Fit board to screen"
              onClick={() =>
                api?.scrollToContent(undefined, {
                  fitToViewport: true,
                  animate: true,
                })
              }
            >
              <Expand size={19} />
            </button>
          </div>
          <div className="canvas-bottom">
            {workshop?.presenterId &&
              workshop.presenterId !== state.identity && (
                <button
                  className="button"
                  onClick={() => setFollowing(!following)}
                >
                  {following ? "Stop following" : "Follow presenter"}
                </button>
              )}
            <div className="canvas-undo">
              <button
                className="icon-button"
                aria-label="Undo your last change"
                disabled={
                  !editable ||
                  !state.canUndo ||
                  dirty.current ||
                  unsaved ||
                  !!state.pendingCount
                }
                onClick={() => run(() => actions.undo(board.id))}
              >
                <Undo2 size={18} />
              </button>
              <button
                className="icon-button"
                aria-label="Redo your last change"
                disabled={
                  !editable ||
                  !state.canRedo ||
                  dirty.current ||
                  unsaved ||
                  !!state.pendingCount
                }
                onClick={() => run(() => actions.redo(board.id))}
              >
                <Redo2 size={18} />
              </button>
            </div>
            <span className="board-role">
              {board.role === "viewer"
                ? "View only"
                : board.role === "commenter"
                  ? "Can comment"
                  : "Made for thinking together"}
              <span className="keyboard-hint">
                1 Hand · 2 Select · Wheel to zoom
              </span>
            </span>
          </div>
          {workshop?.timerRunning && (
            <div
              className={`shared-timer ${remain === 0 ? "timer-ended" : ""}`}
              role="timer"
              aria-label="Shared workshop timer"
            >
              <Clock3 size={17} />
              <span className="timer-digits">
                {remain === null
                  ? "Syncing…"
                  : `${Math.floor(remain / 60)
                      .toString()
                      .padStart(
                        2,
                        "0",
                      )}:${(remain % 60).toString().padStart(2, "0")}`}
              </span>
              <span>
                {remain === null
                  ? "Waiting for server time"
                  : remain
                    ? "Time to focus"
                    : "Time’s up"}
              </span>
            </div>
          )}
          <div className="board-side-tools">
            <button
              className={
                panel === "comments" ? "icon-button active" : "icon-button"
              }
              aria-label={`Comments (${comments.length} open)`}
              onClick={() => setPanel(panel === "comments" ? "" : "comments")}
            >
              <MessageSquare size={20} />
              {comments.length > 0 && <sup>{comments.length}</sup>}
            </button>
            <button
              className={
                panel === "objects" ? "icon-button active" : "icon-button"
              }
              aria-label="Objects and frames"
              onClick={() => setPanel(panel === "objects" ? "" : "objects")}
            >
              <List size={20} />
            </button>
            <button
              className={
                panel === "history" ? "icon-button active" : "icon-button"
              }
              aria-label="History and checkpoints"
              onClick={() => setPanel(panel === "history" ? "" : "history")}
            >
              <History size={20} />
            </button>
          </div>
        </div>
        {panel && (
          <aside className="editor-panel">
            <header>
              <h2>
                {panel === "objects"
                  ? "Find your way"
                  : panel === "comments"
                    ? "Conversation"
                    : panel === "history"
                      ? "Board history"
                      : "Workshop space"}
              </h2>
              <button
                className="icon-button"
                aria-label="Close side panel"
                onClick={() => setPanel("")}
              >
                <X size={19} />
              </button>
            </header>
            {panel === "objects" ? (
              <div className="panel-content">
                <label className="search-box">
                  <Search size={16} />
                  <input
                    placeholder="Find text or shapes…"
                    aria-label="Search board objects"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </label>
                <h3>
                  Frames <span className="count">{frames.length}</span>
                </h3>
                {frames.map((f, i) => (
                  <div className="frame-row" key={f.id}>
                    <button
                      onClick={() =>
                        api?.scrollToContent(f, {
                          fitToViewport: true,
                          animate: true,
                        })
                      }
                    >
                      <Frame size={17} />
                      {f.name || `Frame ${i + 1}`}
                    </button>
                    {editable && (
                      <button
                        className="icon-button"
                        title="Present frame to everyone"
                        aria-label={`Present ${f.name || "frame"}`}
                        onClick={() =>
                          run(() => actions.presentFrame(board.id, f.id))
                        }
                      >
                        <Play size={15} />
                      </button>
                    )}
                  </div>
                ))}
                {!frames.length && (
                  <p className="muted">
                    Add frames to organize ideas and present them to the team.
                  </p>
                )}
                <h3>
                  Objects <span className="count">{objectList.length}</span>
                </h3>
                {objectList.map((e) => (
                  <div className="object-row" key={e.id}>
                    <button
                      onClick={() => {
                        api?.scrollToContent(e, { animate: true });
                        api?.updateScene({
                          appState: { selectedElementIds: { [e.id]: true } },
                        });
                      }}
                    >
                      <span className="object-type">{e.type}</span>
                      <span>
                        {String(
                          "text" in e ? e.text : "name" in e ? e.name : e.type,
                        ).slice(0, 100)}
                      </span>
                    </button>
                    {editable && e.type === "text" && (
                      <button
                        className="text-button"
                        aria-label={`Edit text: ${String(e.text).slice(0, 100)}`}
                        disabled={
                          state.editLeases.some(
                            (lease) =>
                              lease.elementId === e.id &&
                              lease.expiresAt > (now || 0) &&
                              lease.sessionId !==
                                managerRef.current?.sessionId &&
                              leaseConflict(lease.groups, TEXT),
                          ) ||
                          dirty.current ||
                          !!savingScenes ||
                          !!state.pendingCount
                        }
                        onClick={() =>
                          run(async () => {
                            dialogTextId.current = e.id;
                            try {
                              await getLeaseManager().setActive(
                                activeIds({ editingTextElement: e }),
                              );
                              const latest = api
                                ?.getSceneElements()
                                .find((element) => element.id === e.id);
                              if (!latest || latest.type !== "text")
                                throw new Error(
                                  "This text is no longer available.",
                                );
                              const draft = readTextDraft(
                                localStorage,
                                origin.current,
                                board.id,
                                e.id,
                              );
                              setTextDialog({
                                id: e.id,
                                value: draft?.value ?? latest.text,
                                baseline: baseline.current.map((record) =>
                                  draft && record.id === e.id
                                    ? draft.baseline
                                    : record,
                                ),
                                recovered: !!draft,
                              });
                            } catch (failure) {
                              dialogTextId.current = null;
                              await getLeaseManager()
                                .setActive([])
                                .catch(() => {});
                              throw failure;
                            }
                          })
                        }
                      >
                        Edit
                      </button>
                    )}
                    {state.editLeases
                      .filter(
                        (lease) =>
                          lease.elementId === e.id &&
                          lease.expiresAt > (now || 0),
                      )
                      .map((lease) => (
                        <small
                          className="editing-badge"
                          key={`${lease.elementId}:${lease.sessionId}:${lease.groups}`}
                        >
                          {lease.name}
                          {lease.identity === state.identity &&
                          lease.sessionId !== managerRef.current?.sessionId
                            ? " (another tab)"
                            : ""}{" "}
                          is editing
                        </small>
                      ))}
                  </div>
                ))}
              </div>
            ) : (
              <BoardPanels
                kind={panel}
                board={board}
                state={state}
                actions={actions}
                selected={selected}
                api={api}
                run={run}
              />
            )}
          </aside>
        )}
      </div>
      <CommandRecovery state={state} actions={actions} boardId={board.id} />
      {((unsaved && !dirty.current && !state.pendingCount && !savingScenes) ||
        (!state.pendingCount && !savingScenes && savedScene())) && (
        <div className="recovery-banner" role="status">
          Unsaved edits are available in this browser.
          <button
            className="button"
            onClick={() => {
              const saved = savedScene();
              download(
                new Blob(
                  [
                    JSON.stringify({
                      type: "excalidraw",
                      version: 2,
                      elements: saved ? JSON.parse(saved) : current.current,
                      files: api?.getFiles() || {},
                    }),
                  ],
                  { type: "application/json" },
                ),
                `${board.title}-recovery.json`,
              );
            }}
          >
            Download recovery
          </button>
          <button className="button" onClick={acceptServerScene}>
            Use server version
          </button>
        </div>
      )}
      {error && (
        <div className="error-toast" role="alert">
          {error}
          <button
            className="icon-button"
            aria-label="Dismiss error"
            onClick={() => setError("")}
          >
            <X size={18} />
          </button>
        </div>
      )}
      <input
        ref={imageRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        multiple
        hidden
        onChange={(e) => {
          const files = Array.from(e.target.files || []);
          if (files.length) void run(() => insertImages(files));
          e.target.value = "";
        }}
      />
      {textDialog && (
        <Modal
          title="Edit object text"
          onClose={() => {
            if (savingText) return;
            setTextDialog(null);
            dialogTextId.current = null;
            void getLeaseManager()
              .setActive([])
              .catch(() => {});
          }}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!api || savingText) return;
              const edit = textDialog;
              void run(async () => {
                setSavingText(true);
                const next = api
                  .getSceneElementsIncludingDeleted()
                  .map((element) =>
                    element.id === edit.id
                      ? {
                          ...element,
                          text: edit.value,
                          originalText: edit.value,
                          version: element.version + 1,
                          updated: Date.now(),
                        }
                      : element,
                  ) as unknown as SceneElement[];
                if (timer.current) clearTimeout(timer.current);
                timer.current = null;
                dirty.current = true;
                signature.current = fingerprint(next);
                current.current = next;
                setUnsaved(true);
                api.updateScene({
                  elements: next as never,
                  captureUpdate: CaptureUpdateAction.NEVER,
                });
                try {
                  const original = edit.baseline.find(
                    (record) => record.id === edit.id,
                  );
                  await commitScene(
                    next,
                    original
                      ? textEditBaseline(baseline.current, original)
                      : edit.baseline,
                  );
                  clearTextDraft(
                    localStorage,
                    origin.current,
                    board.id,
                    edit.id,
                  );
                  setUnsaved(false);
                  dialogTextId.current = null;
                  await getLeaseManager()
                    .setActive([])
                    .catch(() => {});
                  setTextDialog(null);
                } finally {
                  dirty.current = false;
                  setSavingText(false);
                }
              });
            }}
          >
            {textDialog.recovered && (
              <p role="status">
                Recovered unsent text. Saving checks its original revision so
                newer work is protected.
              </p>
            )}
            <label className="field">
              Object text
              <textarea
                autoFocus
                aria-label="Object text"
                value={textDialog.value}
                disabled={savingText}
                onChange={(event) => {
                  const value = event.target.value;
                  setTextDialog({ ...textDialog, value });
                  const record = textDialog.baseline.find(
                    (record) => record.id === textDialog.id,
                  );
                  if (
                    record &&
                    !saveTextDraft(localStorage, origin.current, record, value)
                  )
                    setError(
                      "Browser recovery storage is unavailable. Copy your unsent text before leaving.",
                    );
                }}
              />
            </label>
            <button className="button primary" disabled={savingText}>
              {savingText ? "Saving…" : "Save text"}
            </button>
            <button
              className="text-button"
              type="button"
              disabled={savingText}
              onClick={() => {
                const fresh = state.elements.find(
                  (record) => record.id === textDialog.id,
                );
                if (!fresh || JSON.parse(fresh.json).type !== "text") return;
                clearTextDraft(
                  localStorage,
                  origin.current,
                  board.id,
                  textDialog.id,
                );
                acceptServerScene();
                setTextDialog({
                  id: fresh.id,
                  value: JSON.parse(fresh.json).text,
                  baseline: baseline.current,
                });
              }}
            >
              Use current board text
            </button>
          </form>
        </Modal>
      )}
      {share && (
        <ShareDialog
          board={board}
          state={state}
          actions={actions}
          close={() => setShare(false)}
          run={run}
        />
      )}
    </div>
  );
}
function ShareDialog({
  board,
  state,
  actions,
  close,
  run,
}: {
  board: Board;
  state: CanvasState;
  actions: CanvasActions;
  close: () => void;
  run: (fn: () => Promise<unknown>) => Promise<void>;
}) {
  const [identity, setIdentity] = useState("");
  const [role, setRole] = useState<"editor" | "commenter" | "viewer">("editor");
  const [hours, setHours] = useState(24);
  const [link, setLink] = useState("");
  const [copied, setCopied] = useState(false);
  const owner = board.role === "owner";
  return (
    <Modal title={`Share “${board.title}”`} onClose={close}>
      <p className="muted">
        Private by default. Choose who can join the conversation.
      </p>
      {owner && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            run(async () => {
              await actions.grantMember(board.id, identity.trim(), role);
              setIdentity("");
            });
          }}
        >
          <label className="field">
            {board.workspaceId
              ? "Workspace member"
              : "Invite a member by identity"}
            {board.workspaceId ? (
              <select
                aria-label="Workspace member"
                required
                value={identity}
                onChange={(e) => setIdentity(e.target.value)}
              >
                <option value="">Choose a member</option>
                {state.members
                  .filter(
                    (m) =>
                      m.workspaceId === board.workspaceId &&
                      m.identity !== state.identity,
                  )
                  .map((m) => (
                    <option value={m.identity} key={m.identity}>
                      {m.name} · {m.identity.slice(0, 8)}
                    </option>
                  ))}
              </select>
            ) : (
              <input
                required
                placeholder="Paste their server identity"
                value={identity}
                onChange={(e) => setIdentity(e.target.value)}
              />
            )}
          </label>
          <div className="inline-form">
            <select
              aria-label="Member role"
              value={role}
              onChange={(e) => setRole(e.target.value as typeof role)}
            >
              <option value="editor">Can edit</option>
              <option value="commenter">Can comment</option>
              <option value="viewer">Can view</option>
            </select>
            <button className="button primary" disabled={!identity.trim()}>
              <Users size={16} />
              Add member
            </button>
          </div>
        </form>
      )}
      <h3>People with access</h3>
      <div className="member-row">
        <span className="avatar">{initial(state.displayName)}</span>
        <span>
          {state.displayName} <small>(you)</small>
        </span>
        <span className="role-label">{board.role}</span>
      </div>
      {state.grants
        .filter((g) => g.boardId === board.id && g.identity !== state.identity)
        .map((g) => (
          <div className="member-row" key={g.id}>
            <span className="avatar">{initial(g.name || g.identity)}</span>
            <span className="member-name" title={g.identity}>
              {g.name || g.identity}
            </span>
            <span className="role-label">{g.role}</span>
            {owner && (
              <button
                className="icon-button"
                aria-label={`Remove ${g.name || g.identity}`}
                onClick={() =>
                  run(() => actions.revokeMember(board.id, g.identity))
                }
              >
                <X size={15} />
              </button>
            )}
          </div>
        ))}
      {owner && (
        <>
          <div className="section-rule" />
          <h3>Guest invitation link</h3>
          <p className="muted">
            Anyone with the link can join until it expires or you revoke it.
          </p>
          <div className="inline-form">
            <select
              aria-label="Invitation role"
              value={role}
              onChange={(e) => setRole(e.target.value as typeof role)}
            >
              <option value="editor">Can edit</option>
              <option value="commenter">Can comment</option>
              <option value="viewer">Can view</option>
            </select>
            <select
              aria-label="Invitation expiry"
              value={hours}
              onChange={(e) => setHours(Number(e.target.value))}
            >
              <option value={1}>1 hour</option>
              <option value={24}>24 hours</option>
              <option value={168}>7 days</option>
            </select>
            <button
              className="button"
              onClick={() =>
                run(async () => {
                  const token = await actions.createInvite(
                    board.id,
                    role,
                    hours,
                  );
                  setLink(actions.invitationLink("board", token, board.id));
                  setCopied(false);
                })
              }
            >
              Create link
            </button>
          </div>
          {link && (
            <div className="copy-link">
              <input aria-label="Invitation URL" readOnly value={link} />
              <button
                className="button primary"
                onClick={() =>
                  run(async () => {
                    await navigator.clipboard.writeText(link);
                    setCopied(true);
                  })
                }
              >
                {copied ? <Check size={15} /> : <Share2 size={15} />}{" "}
                {copied ? "Copied" : "Copy"}
              </button>
            </div>
          )}
          {state.invitations
            .filter((i) => i.boardId === board.id && !i.revoked)
            .map((i) => (
              <div className="invite-row" key={i.id}>
                <span>
                  {i.role} link
                  <small>
                    {i.expiresAt < Date.now()
                      ? "Expired"
                      : `Expires ${new Date(i.expiresAt).toLocaleString()}`}
                  </small>
                </span>
                <button
                  className="text-button danger-text"
                  onClick={() => run(() => actions.revokeInvite(i.id))}
                >
                  Revoke
                </button>
              </div>
            ))}
        </>
      )}
    </Modal>
  );
}
