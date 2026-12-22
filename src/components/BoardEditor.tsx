import { saveFile } from "../download";
import { toast, useMessageToast } from "../toast";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Excalidraw,
  CaptureUpdateAction,
  convertToExcalidrawElements,
  exportToBlob,
  exportToSvg,
  restoreElements,
  FONT_FAMILY,
} from "@excalidraw/excalidraw";
import type {
  AppState,
  ExcalidrawImperativeAPI,
  LibraryItems,
} from "@excalidraw/excalidraw/types";

const LIBRARY_KEY = "canvas.library.v1";
import "@excalidraw/excalidraw/index.css";
import {
  Archive,
  ArrowLeft,
  Check,
  CloudOff,
  Copy,
  Link2,
  Lock,
  FileImage,
  ImageDown,
  LoaderCircle,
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
  MessageSquarePlus,
  Play,
  Shapes,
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
import { TextTogether } from "./TextTogether";
import { BoardPanels } from "./BoardPanels";
import {
  CommentLayer,
  CommentList,
  panToComment,
  type CommentDraft,
} from "./Comments";
import { LibraryPanel, insertLibraryItem } from "./LibraryPanel";
import { BoardSearch } from "./BoardSearch";
import { ObjectTree } from "./ObjectTree";
import { useLinger } from "./Popover";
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
import { overlayOutbox } from "../offline-outbox";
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
import { initialAppState, sticky } from "../canvas-style";
import { collaboratorColor } from "../collab-colors";

// Preview builds only: a pretend teammate to try presence with. The check is
// a build-time constant, so other builds leave this module out entirely.
const DebugPeer =
  import.meta.env.MODE === "mock"
    ? lazy(() => import("../mock/DebugPeer"))
    : null;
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
  // The panel that is drawn: it stays while a closing panel slides away.
  const [panelView, setPanelView] = useState("");
  const [openThread, setOpenThread] = useState("");
  const [composing, setComposing] = useState<CommentDraft | null>(null);
  const [placing, setPlacing] = useState(false);
  // Shapes the person saved with "Add to library", kept in this browser.
  const [personalLibrary, setPersonalLibrary] = useState<LibraryItems>(() => {
    try {
      return JSON.parse(localStorage.getItem(LIBRARY_KEY) || "[]");
    } catch {
      return [];
    }
  });
  // "Add to library" opens Excalidraw's own sidebar; show ours instead.
  useEffect(() => {
    if (!api) return;
    return api.onChange((_, app) => {
      if (app.openSidebar) {
        api.updateScene({ appState: { openSidebar: null } });
        setPanel("library");
      }
    });
  }, [api]);
  useEffect(() => {
    if (panel) setPanelView(panel);
  }, [panel]);
  const [share, setShare] = useState(false);
  const [more, setMore] = useState<"" | "export" | "more">("");
  const [menuShown, menuLeaving] = useLinger(more, "");
  const [printing, setPrinting] = useState(false);
  const [name, setName] = useState(board.title);
  const [selected, setSelected] = useState<string[]>([]);
  const [clockTick, setClockTick] = useState(0);
  const now = serverTime(state.serverClock);
  const [error, setError] = useState("");
  useMessageToast(error, () => setError(""));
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
  const [togetherId, setTogetherId] = useState<string | null>(null);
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
  const offline = state.offline?.boardId === board.id ? state.offline : null;
  const remote = useMemo(() => {
    const server = state.elements
      .filter((e) => e.boardId === board.id)
      .map((e) => {
        try {
          return { ...JSON.parse(e.json), id: e.id, isDeleted: e.deleted };
        } catch {
          return null;
        }
      })
      .filter(Boolean) as SceneElement[];
    // Unsent edits stay on screen, including after a reload.
    return (offline ? overlayOutbox(server, offline.outbox) : server).sort(
      (a, b) =>
        String(a.index || a.id) < String(b.index || b.id)
          ? -1
          : String(a.index || a.id) > String(b.index || b.id)
            ? 1
            : String(a.id).localeCompare(String(b.id)),
    );
  }, [state.elements, board.id, offline?.outbox]);
  const origin = useRef({
    endpoint: state.endpoint,
    database: state.database,
    identity: state.identity,
  });
  const recoveryStorageKey = recoveryKey(board.id, origin.current);
  const online = state.status === "online";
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
    // Reconnected with unsent edits: hold still until they are sent or settled.
    !(online && offline) &&
    (board.role === "owner" || board.role === "editor");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (api && canvasRef.current)
      return installEditorControls(canvasRef.current, api, editable, () =>
        imageRef.current?.click(),
      );
  }, [api, editable]);
  // Text on a freshly opened board could look soft and sometimes cut off
  // until each one was edited. Text sizes are measured once, when the text
  // is made; boards made before the board fonts had loaded (the starter
  // boards are) carry sizes measured with a fallback font. Excalidraw does
  // redraw text when its fonts arrive, but only if it hasn't seen that font
  // load before on this page, and it never measures again, so a narrower
  // fallback size clips the real text. Each text's bitmap is also kept until
  // the text itself changes.
  //
  // So once the fonts this board uses have actually loaded, measure every
  // text again and hand the editor fresh copies, which also replaces every
  // cached bitmap. This only changes the editor's copy; it is not saved as an
  // edit. A zoom nudge afterwards redraws everything else at full sharpness.
  useEffect(() => {
    if (!api || !state.boardLoaded) return;
    let cancelled = false;
    const repaint = () => {
      if (cancelled) return;
      api.refresh();
      const value = api.getAppState().zoom.value;
      api.updateScene({
        appState: { zoom: { value: (value * 1.0001) as never } },
        captureUpdate: CaptureUpdateAction.NEVER,
      });
      requestAnimationFrame(() => {
        if (cancelled) return;
        api.updateScene({
          appState: { zoom: { value: value as never } },
          captureUpdate: CaptureUpdateAction.NEVER,
        });
      });
    };
    const names = new Map<number, string>(
      Object.entries(FONT_FAMILY).map(([name, id]) => [id as number, name]),
    );
    const refit = async () => {
      const scene = api.getSceneElementsIncludingDeleted();
      const texts = scene.filter((e) => e.type === "text" && !e.isDeleted);
      if (!texts.length) return repaint();
      const families = new Map<number, string>();
      for (const t of texts) {
        const id = (t as { fontFamily: number }).fontFamily;
        const sample = (families.get(id) ?? "") + (t as { text: string }).text;
        families.set(id, sample.slice(0, 600));
      }
      await Promise.all(
        [...families].map(([id, sample]) => {
          const name = names.get(id);
          return name
            ? document.fonts
                ?.load(`20px "${name}"`, sample || "a")
                .catch(() => [])
            : null;
        }),
      );
      if (cancelled) return;
      const app = api.getAppState();
      if (app.editingTextElement || app.newElement || dirty.current)
        return repaint();
      const now = api.getSceneElementsIncludingDeleted();
      const measured = new Map(
        restoreElements(now as never, null, {
          refreshDimensions: true,
          repairBindings: true,
        }).map((e) => [e.id, e]),
      );
      const next = now.map((e) => {
        if (e.type !== "text") return e;
        const m = measured.get(e.id) as typeof e | undefined;
        if (!m) return { ...e };
        return {
          ...e,
          x: m.x,
          y: m.y,
          width: m.width,
          height: m.height,
          text: m.text,
        };
      });
      api.updateScene({
        elements: next as never,
        captureUpdate: CaptureUpdateAction.NEVER,
      });
      // Keep the editor's own copy in step, so this isn't taken for an edit.
      const settled =
        api.getSceneElementsIncludingDeleted() as unknown as SceneElement[];
      signature.current = fingerprint(settled);
      current.current = settled;
      repaint();
    };
    const run = () => void refit();
    const timers = [
      setTimeout(run, 60),
      setTimeout(run, 700),
      setTimeout(run, 2000),
    ];
    void document.fonts?.ready.then(run);
    document.fonts?.addEventListener?.("loadingdone", run);
    const density = window.matchMedia?.(
      `(resolution: ${window.devicePixelRatio}dppx)`,
    );
    density?.addEventListener?.("change", repaint);
    return () => {
      cancelled = true;
      timers.forEach(clearTimeout);
      document.fonts?.removeEventListener?.("loadingdone", run);
      density?.removeEventListener?.("change", repaint);
    };
  }, [api, state.boardLoaded, remote]);
  const current = useRef<readonly SceneElement[]>(remote);
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const onlineRef = useRef(online);
  // Leases are only taken for edits that go straight to the server.
  onlineRef.current = online && !offline;
  const managerRef = useRef<EditLeaseManager | null>(null);
  const lastPointer = useRef<{ x: number; y: number } | null>(null);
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
    const save = () =>
      actionsRef.current.saveScene(
        board.id,
        elements,
        records,
        origin.current,
        manager.sessionId,
        board.generationId,
      );
    try {
      // Leases need the server; offline edits are checked against revisions instead.
      await (onlineRef.current ? manager.withCommit(ids, save) : save());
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
      if (onlineRef.current)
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
      if (!onlineRef.current) return;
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
    if (!api || !online) return;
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
  }, [api, board.id, remote, online]);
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
      // Keep the cursor where the pointer last was; before the first move,
      // use the middle of the view rather than its top-left corner.
      const a = api.getAppState();
      const at = lastPointer.current ?? {
        x: -a.scrollX + a.width / 2 / a.zoom.value,
        y: -a.scrollY + a.height / 2 / a.zoom.value,
      };
      actions.updatePresence(board.id, at.x, at.y, selected);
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
  // Resolved threads still open the panel (under All); with none at all the
  // comments button is disabled and an open panel closes itself.
  const commentTotal = state.comments.filter(
    (c) => c.boardId === board.id,
  ).length;
  useEffect(() => {
    if (commentTotal === 0 && panel === "comments") setPanel("");
  }, [commentTotal, panel]);

  // One way in for every comment entry point (the toolbar button, the C key
  // and the right-click menu): comment on the selected shape when there is
  // one, at a given point when there is one, and otherwise let the next click
  // on the board place it.
  const canAddComment = board.role !== "viewer" && !!api;
  const startComment = useCallback(
    (at?: { x: number; y: number }) => {
      if (!api || board.role === "viewer") return;
      setOpenThread("");
      setPlacing(false);
      const scene = api.getSceneElements();
      const ids = Object.keys(api.getAppState().selectedElementIds ?? {});
      let target = ids.length ? scene.find((e) => e.id === ids[0]) : undefined;
      if (target && "containerId" in target && target.containerId) {
        const owner = target.containerId;
        target = scene.find((e) => e.id === owner) || target;
      }
      if (target)
        setComposing({
          elementId: target.id,
          x: target.x + target.width,
          y: target.y,
        });
      else if (at) setComposing({ elementId: "", x: at.x, y: at.y });
      else setPlacing(true);
    },
    [api, board.role],
  );
  useEffect(() => {
    if (!canAddComment) return;
    const key = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "c") return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.repeat) return;
      const el = e.target as HTMLElement | null;
      if (
        el &&
        (["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) ||
          el.isContentEditable)
      )
        return;
      if (!el?.closest?.(".canvas-area") && el !== document.body) return;
      e.preventDefault();
      startComment();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [canAddComment, startComment]);
  // Excalidraw has no way to add items to its right-click menu, so the
  // "Add comment" row is added to the menu when it opens. The menu is
  // rebuilt from scratch each time it opens, so the row never lingers.
  useEffect(() => {
    const root = canvasRef.current;
    if (!root || !api || !canAddComment) return;
    const inject = () => {
      const menu = root.querySelector<HTMLUListElement>("ul.context-menu");
      if (!menu || menu.querySelector('[data-testid="addComment"]')) return;
      const at = lastPointer.current ? { ...lastPointer.current } : undefined;
      const onShape =
        Object.keys(api.getAppState().selectedElementIds ?? {}).length > 0;
      const li = document.createElement("li");
      li.dataset.testid = "addComment";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "context-menu-item";
      const label = document.createElement("div");
      label.className = "context-menu-item__label";
      label.textContent = onShape ? "Add comment" : "Add comment here";
      const kbd = document.createElement("kbd");
      kbd.className = "context-menu-item__shortcut";
      kbd.textContent = "C";
      button.append(label, kbd);
      li.append(button);
      li.addEventListener("click", () => {
        api.updateScene({ appState: { contextMenu: null } as never });
        startComment(at);
      });
      const rule = document.createElement("hr");
      rule.className = "context-menu-item-separator";
      menu.prepend(rule);
      menu.prepend(li);
    };
    const watch = new MutationObserver(inject);
    watch.observe(root, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, [api, canAddComment, startComment]);
  // Remote cursors arrive a few times a second. Showing each sample as it
  // lands looks choppy, so every cursor eases toward its latest position on
  // each animation frame and the loop stops once all of them have arrived.
  const cursorTargets = useRef(new Map<string, (typeof presence)[number]>());
  const cursorShown = useRef(new Map<string, { x: number; y: number }>());
  const cursorFrame = useRef(0);
  const cursorLast = useRef(0);
  const drawCursors = useRef<(time: number) => void>(() => {});
  drawCursors.current = (time: number) => {
    cursorFrame.current = 0;
    if (!api) return;
    const dt = Math.min(100, Math.max(0, time - (cursorLast.current || time)));
    cursorLast.current = time;
    // Close about 70% of the gap per 100 ms regardless of frame rate.
    const ease = 1 - Math.exp(-dt / 80);
    const collaborators = new Map();
    let moving = false;
    for (const [identity, p] of cursorTargets.current) {
      const shown = cursorShown.current.get(identity) ?? { x: p.x, y: p.y };
      const dx = p.x - shown.x;
      const dy = p.y - shown.y;
      if (Math.abs(dx) < 0.25 && Math.abs(dy) < 0.25) {
        shown.x = p.x;
        shown.y = p.y;
      } else {
        shown.x += dx * ease;
        shown.y += dy * ease;
        moving = true;
      }
      cursorShown.current.set(identity, shown);
      collaborators.set(identity, {
        username: p.name,
        pointer: { x: shown.x, y: shown.y, tool: "pointer" as const },
        selectedElementIds: Object.fromEntries(
          p.selectedIds.map((id) => [id, true]),
        ),
        color: collaboratorColor(identity),
        avatarUrl: undefined,
      });
    }
    api.updateScene({ collaborators: collaborators as never });
    if (moving) {
      cursorFrame.current = requestAnimationFrame((t) =>
        drawCursors.current(t),
      );
    } else {
      cursorLast.current = 0;
    }
  };
  useEffect(() => {
    if (!api) return;
    cursorTargets.current = new Map(presence.map((p) => [p.identity, p]));
    for (const identity of cursorShown.current.keys())
      if (!cursorTargets.current.has(identity))
        cursorShown.current.delete(identity);
    if (!cursorFrame.current)
      cursorFrame.current = requestAnimationFrame((t) =>
        drawCursors.current(t),
      );
  }, [api, state.presence, clockTick, state.serverClock]);
  useEffect(
    () => () => {
      if (cursorFrame.current) cancelAnimationFrame(cursorFrame.current);
      cursorFrame.current = 0;
    },
    [],
  );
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
    if (editable && online)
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
    if (online)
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
        ? [sticky(x, y, "Your idea here")]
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
  const download = saveFile;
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
      setMore("");
    });
  const sceneElements = api?.getSceneElements() || [];
  const frames = sceneElements.filter((e) => e.type === "frame");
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
  const saveKind: SaveKind = importing
    ? "busy"
    : !state.boardLoaded
      ? "busy"
      : state.status !== "online"
        ? "offline"
        : offline
          ? "unsaved"
          : state.pendingCount || dirty.current
            ? "saving"
            : unsaved
              ? "unsaved"
              : "saved";
  const saveLabel = importing
    ? "Importing…"
    : !state.boardLoaded
      ? "Loading board…"
      : state.status !== "online"
        ? state.status === "connecting"
          ? "Reconnecting…"
          : "Offline"
        : offline
          ? "Not sent yet"
          : saveKind === "saving"
            ? "Saving…"
            : saveKind === "unsaved"
              ? "Unsaved changes"
              : "Saved";
  const saveDetail =
    saveKind === "offline"
      ? "Changes are kept on this device and sent when you reconnect"
      : offline
        ? "Edits made while offline are waiting on this device"
        : saveKind === "saving"
          ? state.pendingCount
            ? `Sending ${state.pendingCount} change${state.pendingCount === 1 ? "" : "s"} to the server`
            : "Sending your latest edits"
          : saveKind === "unsaved"
            ? "Your edits will save in a moment"
            : saveKind === "saved"
              ? "Everything is synced to the server"
              : "";
  useEffect(() => {
    if (!more) return;
    const close = (e: Event) => {
      const t = e.target as Element | null;
      if (t?.closest?.(".editor-header .relative")) return;
      setMore("");
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && setMore("");
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", key);
    };
  }, [more]);
  const [splash, setSplash] = useState<"on" | "leaving" | "off">("on");
  const splashStart = useRef(Date.now());
  useEffect(() => {
    if (splash !== "on" || !state.boardLoaded) return;
    const wait = Math.max(0, 650 - (Date.now() - splashStart.current));
    const t = setTimeout(() => setSplash("leaving"), wait);
    return () => clearTimeout(t);
  }, [splash, state.boardLoaded]);
  useEffect(() => {
    if (splash !== "leaving") return;
    const t = setTimeout(() => setSplash("off"), 420);
    return () => clearTimeout(t);
  }, [splash]);
  return (
    <div className={`editor-shell ${splash === "off" ? "" : "is-opening"}`}>
      {splash !== "off" && (
        <div
          className={`board-splash ${splash === "leaving" ? "is-leaving" : ""}`}
          role="status"
          aria-label={`Opening ${board.title}`}
        >
          <div className="board-splash-card">
            <span className="brand-mark board-splash-mark">
              <i />
              <i />
              <i />
            </span>
            <strong>{board.title}</strong>
            <span className="board-splash-hint">Opening board…</span>
            <span className="board-splash-bar">
              <i />
            </span>
          </div>
        </div>
      )}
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
        <div className="board-title-group" data-value={name || "Untitled"}>
          <input
            className="board-title-input"
            aria-label="Board title"
            disabled={!editable}
            value={name}
            size={1}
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
        </div>
        <button
          className={`icon-button title-star ${board.favorite ? "is-favorite" : ""}`}
          aria-label={board.favorite ? "Unstar board" : "Star board"}
          aria-pressed={board.favorite}
          data-tip={board.favorite ? "Starred" : "Star"}
          onClick={() => actions.toggleFavorite(board.id)}
        >
          <Star size={17} fill={board.favorite ? "currentColor" : "none"} />
        </button>
        <SaveStatus
          kind={saveKind}
          label={saveLabel}
          detail={saveDetail}
          key={saveKind}
        />
        <BoardSearch
          elements={sceneElements}
          personal={personalLibrary}
          editable={editable}
          onInsert={(item) => api && insertLibraryItem(api, item)}
          onFocusElement={(el) => {
            if (!api) return;
            const target = api.getSceneElements().find((x) => x.id === el.id);
            if (!target) return;
            const frame = target.type === "frame";
            api.scrollToContent(target, {
              fitToViewport: frame,
              animate: true,
            });
            api.updateScene({
              appState: { selectedElementIds: { [target.id]: true } } as never,
            });
          }}
        />
        <div className="editor-header-right">
          <div className="presence-stack">
            <button
              className="avatar you"
              title={`${state.displayName} (you)`}
              onClick={onSettings}
            >
              {initial(state.displayName)}
            </button>
            {presence.slice(0, presence.length > 3 ? 2 : 3).map((p) => (
              <span
                className="avatar"
                key={p.identity}
                title={p.name}
                style={{
                  background: collaboratorColor(p.identity).stroke,
                  color: "#fff",
                }}
              >
                {initial(p.name)}
              </span>
            ))}
            {presence.length > 3 && (
              <span
                className="avatar more"
                title={presence
                  .slice(2)
                  .map((p) => p.name)
                  .join(", ")}
              >
                +{presence.length - 2}
              </span>
            )}
          </div>
          <div className="toolbar-group">
            <button
              aria-label="Workshop"
              className={`bar-button ${panel === "workshop" ? "active" : ""}`}
              onClick={() => setPanel(panel === "workshop" ? "" : "workshop")}
            >
              <Users size={16} />
              <span>Workshop</span>
            </button>
            <div className="relative">
              <button
                className={`bar-button ${more === "export" ? "active" : ""}`}
                aria-label="Export"
                aria-haspopup="menu"
                aria-expanded={more === "export"}
                onClick={() => setMore(more === "export" ? "" : "export")}
              >
                <Download size={16} />
                <span>Export</span>
                <ChevronDown size={14} className="bar-caret" />
              </button>
              {menuShown === "export" && (
                <div
                  className={`dropdown editor-menu ${menuLeaving ? "is-leaving" : ""}`}
                  role="menu"
                >
                  <span className="menu-label">Download as</span>
                  <button onClick={() => exportImage("png")}>
                    <ImageDown size={16} />
                    <span className="menu-text">
                      PNG image
                      <small>Everything on the board, as a picture</small>
                    </span>
                  </button>
                  <button onClick={() => exportImage("svg")}>
                    <FileImage size={16} />
                    <span className="menu-text">
                      SVG vector
                      <small>Sharp at any size, for docs and slides</small>
                    </span>
                  </button>
                  <button
                    disabled={!frames.length}
                    onClick={() => {
                      setMore("");
                      setPrinting(true);
                    }}
                  >
                    <Printer size={16} />
                    <span className="menu-text">
                      PDF or print
                      <small>
                        {frames.length
                          ? `One page per frame (${frames.length})`
                          : "Add a frame first, one page per frame"}
                      </small>
                    </span>
                  </button>
                  <span className="menu-separator" />
                  <button
                    onClick={() =>
                      run(async () => {
                        await actions.exportBoard(board.id);
                        setMore("");
                      })
                    }
                  >
                    <Archive size={16} />
                    <span className="menu-text">
                      Canvas archive (.canvas)
                      <small>Full copy you can import again later</small>
                    </span>
                  </button>
                  {editable && (
                    <>
                      <span className="menu-separator" />
                      <span className="menu-label">Reuse</span>
                      <button
                        onClick={() =>
                          run(async () => {
                            const name = `${board.title || "Untitled"} template`;
                            const id = await actions.duplicateBoard(board.id);
                            await actions.updateBoard(id, name, "Templates");
                            setMore("");
                            toast.success(`Saved ${name} to Templates`, {
                              action: {
                                label: "Open template",
                                run: () => actions.selectBoard(id),
                              },
                            });
                          })
                        }
                      >
                        <LayoutTemplate size={16} />
                        <span className="menu-text">
                          Save as template
                          <small>
                            Adds a copy to this workspace’s templates
                          </small>
                        </span>
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
          <button
            aria-label="Share"
            className="button primary share-button"
            onClick={() => setShare(true)}
          >
            <Share2 size={16} />
            Share
          </button>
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
              appState: initialAppState,
              scrollToContent: true,
              libraryItems: personalLibrary,
            }}
            onLibraryChange={(items) => {
              setPersonalLibrary(items);
              try {
                localStorage.setItem(LIBRARY_KEY, JSON.stringify(items));
              } catch {
                /* storage full: the shapes stay for this visit */
              }
            }}
            onChange={change as never}
            viewModeEnabled={!editable}
            isCollaborating={presence.length > 0}
            name={board.title}
            onPointerUpdate={({ pointer }) => {
              lastPointer.current = { x: pointer.x, y: pointer.y };
              actions.updatePresence(board.id, pointer.x, pointer.y, selected);
            }}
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
          {DebugPeer && api && (
            <Suspense fallback={null}>
              <DebugPeer
                api={api}
                boardId={board.id}
                editable={editable}
                selfName={state.displayName || "You"}
              />
            </Suspense>
          )}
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
              className={`icon-button ${placing || composing ? "active" : ""}`}
              disabled={board.role === "viewer" || !api}
              title="Comment — C"
              aria-keyshortcuts="C"
              aria-label="Add comment"
              onClick={() => {
                if (placing) return setPlacing(false);
                startComment();
              }}
            >
              <MessageSquarePlus size={20} />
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
                  !online ||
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
                  !online ||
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
                {remain === null ? (
                  "Syncing…"
                ) : (
                  <FlipDigits
                    text={`${Math.floor(remain / 60)
                      .toString()
                      .padStart(
                        2,
                        "0",
                      )}:${(remain % 60).toString().padStart(2, "0")}`}
                  />
                )}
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
            {(
              [
                ["comments", "Comments", MessageSquare],
                ["library", "Library", Shapes],
                ["objects", "Frames and objects", List],
                ["history", "History", History],
              ] as const
            ).map(([kind, label, Icon]) => {
              const off = kind === "comments" && commentTotal === 0;
              return (
                <button
                  key={kind}
                  className={
                    panel === kind ? "icon-button active" : "icon-button"
                  }
                  aria-label={
                    off
                      ? "Comments (none on this board yet)"
                      : kind === "comments"
                        ? `Comments (${comments.length} open)`
                        : label
                  }
                  title={
                    off
                      ? "No comments on this board yet. Press C, or right-click and choose Add comment."
                      : label
                  }
                  aria-pressed={panel === kind}
                  aria-disabled={off || undefined}
                  onClick={() => {
                    if (off) return;
                    setPanel(panel === kind ? "" : kind);
                  }}
                >
                  <Icon size={19} />
                  {kind === "comments" && comments.length > 0 && (
                    <sup>{comments.length}</sup>
                  )}
                </button>
              );
            })}
          </div>
          <CommentLayer
            api={api}
            board={board}
            state={state}
            actions={actions}
            run={run}
            canComment={board.role !== "viewer"}
            open={openThread}
            onOpen={setOpenThread}
            placing={placing}
            onPlacing={setPlacing}
            composing={composing}
            onCompose={setComposing}
          />
        </div>
        <aside
          className={`editor-panel ${panel ? "is-open" : ""}`}
          aria-hidden={!panel}
          onTransitionEnd={(e) => {
            if (e.target === e.currentTarget && !panel) setPanelView("");
          }}
        >
          {panelView && (
            <div className="editor-panel-inner" key={panelView}>
              <header>
                <h2>
                  {panelView === "objects"
                    ? "Frames and objects"
                    : panelView === "comments"
                      ? "Comments"
                      : panelView === "history"
                        ? "History"
                        : panelView === "library"
                          ? "Library"
                          : "Workshop"}
                </h2>
                <button
                  className="icon-button"
                  aria-label="Close panel"
                  onClick={() => setPanel("")}
                >
                  <X size={18} />
                </button>
              </header>
              {panelView === "objects" ? (
                <div className="panel-content">
                  <ObjectTree
                    elements={sceneElements}
                    selected={selected}
                    editable={editable}
                    onPresent={(f) =>
                      run(() => actions.presentFrame(board.id, f.id))
                    }
                    onPick={({ ids, group, frame }) => {
                      if (!api) return;
                      const targets = api
                        .getSceneElements()
                        .filter((x) => ids.includes(x.id));
                      if (!targets.length) return;
                      api.scrollToContent(targets, {
                        fitToViewport: !!frame,
                        animate: true,
                      });
                      api.updateScene({
                        appState: {
                          selectedElementIds: Object.fromEntries(
                            ids.map((id) => [id, true]),
                          ),
                          selectedGroupIds: group ? { [group]: true } : {},
                        } as never,
                      });
                    }}
                    extra={(el) => {
                      const e = el as (typeof sceneElements)[number];
                      return (
                        <>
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
                                      baseline: baseline.current.map(
                                        (record) =>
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
                          {editable && e.type === "text" && !e.locked && (
                            <button
                              className="text-button"
                              aria-label={`Type together: ${String(e.text).slice(0, 100)}`}
                              disabled={!online}
                              onClick={() => setTogetherId(e.id)}
                            >
                              Type together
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
                                lease.sessionId !==
                                  managerRef.current?.sessionId
                                  ? " (another tab)"
                                  : ""}{" "}
                                is editing
                              </small>
                            ))}
                        </>
                      );
                    }}
                  />
                </div>
              ) : panelView === "library" ? (
                <LibraryPanel
                  api={api}
                  editable={editable}
                  personal={personalLibrary}
                />
              ) : panelView === "comments" ? (
                <CommentList
                  board={board}
                  state={state}
                  onPick={(id) => {
                    const c = state.comments.find((x) => x.id === id);
                    if (!c || !api) return;
                    setComposing(null);
                    panToComment(
                      api,
                      c,
                      document
                        .querySelector(".editor-panel.is-open")
                        ?.getBoundingClientRect(),
                    );
                    setOpenThread(id);
                  }}
                />
              ) : (
                <BoardPanels
                  kind={panelView}
                  board={board}
                  state={state}
                  actions={actions}
                  selected={selected}
                  api={api}
                  run={run}
                />
              )}
            </div>
          )}
        </aside>
      </div>
      <CommandRecovery state={state} actions={actions} boardId={board.id} />
      {online && !!offline?.conflicts.length && (
        <div className="recovery-banner offline-banner" role="alert">
          {offline.conflicts.length === 1
            ? "1 object you edited offline was"
            : `${offline.conflicts.length} objects you edited offline were`}{" "}
          also changed on the server. Editing resumes once you choose.
          <button
            className="button"
            onClick={() =>
              download(
                new Blob(
                  [
                    JSON.stringify({
                      type: "excalidraw",
                      version: 2,
                      elements: offline.conflicts.map(
                        (id) => offline.outbox.entries[id]?.element,
                      ),
                      files: api?.getFiles() || {},
                    }),
                  ],
                  { type: "application/json" },
                ),
                `${board.title}-offline-edits.json`,
              )
            }
          >
            Download mine
          </button>
          <button
            className="button"
            onClick={() => actions.resolveOffline?.(board.id, "mine")}
          >
            Keep mine
          </button>
          <button
            className="button"
            onClick={() => actions.resolveOffline?.(board.id, "theirs")}
          >
            Keep server version
          </button>
        </div>
      )}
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
      {togetherId && (
        <TextTogether
          key={togetherId}
          boardId={board.id}
          elementId={togetherId}
          text={textOf(state.elements, togetherId)}
          row={state.textDocs.find(
            (doc) => doc.boardId === board.id && doc.elementId === togetherId,
          )}
          online={online}
          sessionId={getLeaseManager().sessionId}
          mergeText={actions.mergeText}
          close={() => setTogetherId(null)}
        />
      )}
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
/** The text of a live object on the board; undefined once it is deleted. */
function textOf(records: readonly ElementRecord[], id: string) {
  const record = records.find((record) => record.id === id && !record.deleted);
  return record ? String(JSON.parse(record.json).text ?? "") : undefined;
}
const ROLE_LABEL: Record<string, string> = {
  owner: "Owner",
  editor: "Can edit",
  commenter: "Can comment",
  viewer: "Can view",
};
function expiresIn(at: number) {
  const left = at - Date.now();
  if (left <= 0) return "Expired";
  const minutes = Math.round(left / 60000);
  if (minutes < 60) return `Expires in ${Math.max(1, minutes)} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 48)
    return `Expires in ${hours} ${hours === 1 ? "hour" : "hours"}`;
  const days = Math.round(hours / 24);
  return `Expires in ${days} days`;
}
function RolePicker({
  value,
  onChange,
  label,
  className,
}: {
  value: string;
  onChange: (role: "editor" | "commenter" | "viewer") => void;
  label: string;
  className?: string;
}) {
  return (
    <span className={`share-select ${className ?? ""}`}>
      <select
        aria-label={label}
        value={value}
        onChange={(e) =>
          onChange(e.target.value as "editor" | "commenter" | "viewer")
        }
      >
        <option value="editor">Can edit</option>
        <option value="commenter">Can comment</option>
        <option value="viewer">Can view</option>
      </select>
      <ChevronDown size={14} aria-hidden="true" />
    </span>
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
  const [linkRole, setLinkRole] = useState<"editor" | "commenter" | "viewer">(
    "editor",
  );
  const [hours, setHours] = useState(24);
  const [link, setLink] = useState("");
  const [copied, setCopied] = useState(false);
  const owner = board.role === "owner";
  const people = state.grants.filter(
    (g) => g.boardId === board.id && g.identity !== state.identity,
  );
  const has = new Set(people.map((g) => g.identity));
  const candidates = state.members.filter(
    (m) => m.workspaceId === board.workspaceId && m.identity !== state.identity,
  );
  const links = state.invitations.filter(
    (i) => i.boardId === board.id && !i.revoked,
  );
  const total = people.length + 1;
  return (
    <Modal title="Share board" className="share-modal" onClose={close}>
      <p className="share-lede">
        <b>{board.title}</b> is private. Only the people below can open it.
      </p>
      {owner && (
        <form
          className="share-invite"
          onSubmit={(e) => {
            e.preventDefault();
            if (!identity.trim()) return;
            run(async () => {
              await actions.grantMember(board.id, identity.trim(), role);
              setIdentity("");
            });
          }}
        >
          <span className="share-invite-icon" aria-hidden="true">
            <Users size={18} />
          </span>
          {board.workspaceId ? (
            <span className="share-select share-invite-who">
              <select
                aria-label="Workspace member"
                value={identity}
                disabled={!candidates.length}
                onChange={(e) => setIdentity(e.target.value)}
              >
                <option value="">
                  {candidates.length
                    ? "Add a workspace member"
                    : "Everyone in this workspace is here"}
                </option>
                {candidates.map((m) => (
                  <option
                    value={m.identity}
                    key={m.identity}
                    disabled={has.has(m.identity)}
                  >
                    {m.name}
                    {has.has(m.identity) ? " (has access)" : ""}
                  </option>
                ))}
              </select>
              <ChevronDown size={14} aria-hidden="true" />
            </span>
          ) : (
            <input
              className="share-invite-who"
              aria-label="Server identity"
              placeholder="Paste someone's server identity"
              value={identity}
              onChange={(e) => setIdentity(e.target.value)}
            />
          )}
          <RolePicker value={role} onChange={setRole} label="Member role" />
          <button
            className="button primary share-invite-go"
            disabled={!identity.trim()}
          >
            Invite
          </button>
        </form>
      )}
      <div className="share-section-head">
        <span>Who has access</span>
        <small>
          {total} {total === 1 ? "person" : "people"}
        </small>
      </div>
      <ul className="share-people">
        <li className="share-person">
          <span className="avatar you">{initial(state.displayName)}</span>
          <span className="share-person-name">
            <b>{state.displayName || "You"}</b>
            <small>You</small>
          </span>
          <span className="share-role-tag">{ROLE_LABEL[board.role]}</span>
        </li>
        {people.map((g) => (
          <li className="share-person" key={g.id}>
            <span
              className="avatar"
              style={{
                background: collaboratorColor(g.identity).stroke,
                color: "#fff",
              }}
            >
              {initial(g.name || g.identity)}
            </span>
            <span className="share-person-name" title={g.identity}>
              <b>{g.name || "Unnamed member"}</b>
              <small>{g.identity.slice(0, 12)}</small>
            </span>
            <span className="share-role-tag">{ROLE_LABEL[g.role]}</span>
            {owner && (
              <button
                className="share-remove"
                aria-label={`Remove ${g.name || g.identity}`}
                title="Remove access"
                onClick={() =>
                  run(() => actions.revokeMember(board.id, g.identity))
                }
              >
                <X size={15} />
              </button>
            )}
          </li>
        ))}
      </ul>
      {owner && (
        <section className="share-link-card">
          <div className="share-link-top">
            <span className="share-link-icon" aria-hidden="true">
              <Link2 size={18} />
            </span>
            <div className="share-link-text">
              <b>Invite link</b>
              <span>
                Anyone with the link can join as a guest until it expires or you
                turn it off.
              </span>
            </div>
          </div>
          <div className="share-link-controls">
            <RolePicker
              value={linkRole}
              onChange={setLinkRole}
              label="Invitation role"
            />
            <span className="share-select">
              <select
                aria-label="Invitation expiry"
                value={hours}
                onChange={(e) => setHours(Number(e.target.value))}
              >
                <option value={1}>For 1 hour</option>
                <option value={24}>For 24 hours</option>
                <option value={168}>For 7 days</option>
              </select>
              <ChevronDown size={14} aria-hidden="true" />
            </span>
            <button
              className="button share-link-make"
              onClick={() =>
                run(async () => {
                  const token = await actions.createInvite(
                    board.id,
                    linkRole,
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
            <div className="share-link-field">
              <input
                aria-label="Invitation URL"
                readOnly
                value={link}
                onFocus={(e) => e.currentTarget.select()}
              />
              <button
                className={`share-copy ${copied ? "is-copied" : ""}`}
                aria-label={copied ? "Copied" : "Copy link"}
                title={copied ? "Copied" : "Copy link"}
                onClick={() =>
                  run(async () => {
                    await navigator.clipboard.writeText(link);
                    setCopied(true);
                  })
                }
              >
                {copied ? <Check size={16} /> : <Copy size={16} />}
              </button>
            </div>
          )}
          {links.length > 0 && (
            <ul className="share-links">
              {links.map((i) => (
                <li key={i.id}>
                  <Link2 size={14} aria-hidden="true" />
                  <span>{ROLE_LABEL[i.role]} link</span>
                  <small
                    className={i.expiresAt < Date.now() ? "is-expired" : ""}
                  >
                    {expiresIn(i.expiresAt)}
                  </small>
                  <button
                    className="share-revoke"
                    onClick={() => run(() => actions.revokeInvite(i.id))}
                  >
                    Turn off
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      <footer className="modal-footer share-footer">
        <span className="share-footnote">
          <Lock size={14} aria-hidden="true" />
          {owner
            ? "Private by default"
            : "Only the board owner can invite people"}
        </span>
        <button className="button primary" onClick={close}>
          Done
        </button>
      </footer>
    </Modal>
  );
}

/**
 * Timer digits that flip like a split-flap clock: each digit is its own
 * tile, keyed by its value, so a change mounts a new tile that flips down
 * into place while the old one flips away behind it.
 */
function FlipDigits({ text }: { text: string }) {
  return (
    <span className="flip-digits" aria-label={text}>
      {text.split("").map((ch, i) =>
        ch === ":" ? (
          <span className="flip-colon" key={`c${i}`} aria-hidden="true">
            :
          </span>
        ) : (
          <span className="flip-slot" key={`s${i}`} aria-hidden="true">
            <span className="flip-digit" key={ch}>
              {ch}
            </span>
          </span>
        ),
      )}
    </span>
  );
}

type SaveKind = "busy" | "offline" | "saving" | "unsaved" | "saved";

function SaveStatus({
  kind,
  label,
  detail,
}: {
  kind: SaveKind;
  label: string;
  detail: string;
}) {
  const [since] = useState(() => Date.now());
  const [, tick] = useState(0);
  useEffect(() => {
    if (kind !== "saved") return;
    const id = setInterval(() => tick((n) => n + 1), 20000);
    return () => clearInterval(id);
  }, [kind]);
  const ago = Math.round((Date.now() - since) / 60000);
  const when =
    kind === "saved"
      ? ago < 1
        ? "just now"
        : ago < 60
          ? `${ago} min ago`
          : `${Math.round(ago / 60)} h ago`
      : "";
  return (
    <span
      className={`save-state is-${kind}`}
      role="status"
      aria-live="polite"
      data-tip={detail || undefined}
    >
      <span className="save-icon" aria-hidden="true">
        {kind === "saved" ? (
          <Check size={15} strokeWidth={2.75} />
        ) : kind === "offline" ? (
          <CloudOff size={13} />
        ) : kind === "unsaved" ? (
          <i />
        ) : (
          <LoaderCircle size={13} />
        )}
      </span>
      <span className="save-text">
        {label}
        {when && <small>{when}</small>}
      </span>
    </span>
  );
}
