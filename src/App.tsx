import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import {
  KeyRound,
  Eye,
  Ban,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FileInput,
  Folder,
  Grid2X2,
  LayoutTemplate,
  MoreHorizontal,
  Plus,
  Search,
  Settings2,
  Sparkles,
  Star,
  Trash2,
  Upload,
  X,
  FolderPlus,
  UserPlus,
  Users,
  History as HistoryIcon,
} from "lucide-react";
import { useCanvas } from "./store";
import { templates } from "./templates";
import { Popover } from "./components/Popover";
import { BoardEditor } from "./components/BoardEditor";
import { ProfileDialog } from "./components/ProfileDialog";
import { AiBoardDraft } from "./components/AiBoardDraft";
import { CanvasAccount } from "./components/CanvasAccount";
import { OrganizationSharing } from "./components/OrganizationSharing";
import { InviteDialog } from "./components/InviteDialog";
import {
  BackendSetupDialog,
  ConnectionDialog,
  InstanceConnectionGuide,
  InvitationPaste,
} from "./components/ConnectionDialogs";
import { useCanvasAccount } from "./control-plane";
import { tokenKey } from "./instance-keys";
import { CommandRecovery } from "./components/CommandRecovery";
import { WorkspaceDialog } from "./components/WorkspaceDialog";
import { WorkspaceAvatar } from "./components/WorkspaceSwitcher";
import { TextDraftRecovery } from "./components/TextDraftRecovery";
import { EmptyState } from "./components/EmptyState";
import { WorkspaceSwitcher } from "./components/WorkspaceSwitcher";
import { InstanceSwitcher } from "./components/InstanceSwitcher";
import {
  instanceChoices,
  useConnectedInstances,
  type ConnectedInstance,
} from "./connected-instances";
import { GlobalSearch } from "./components/GlobalSearch";
import { AllBoardsRow, SidebarFolders } from "./components/SidebarFolders";
import {
  BoardThumbnail,
  sceneFromElements,
  sceneFromRecords,
  type ThumbScene,
} from "./components/BoardThumbnail";
import type { Board, CanvasState as DomainState } from "./domain";
import { parseInstanceInvite, parseInstanceSetup } from "./instances";
import "./styles.css";
import { Toaster } from "./components/Toaster";
import { toast, useMessageToast } from "./toast";

// Preview-only switch for the sign-up gate states (see mock/DebugAccess.tsx).
const DebugAccess =
  import.meta.env.MODE === "mock"
    ? lazy(() => import("./mock/DebugAccess"))
    : null;

// An organization link gives read access to every board that is not archived,
// including private ones. Hidden until it can be scoped to chosen boards. The
// Rust reducers and the redeem flow are unchanged.
const SHOW_ORGANIZATION_SHARING = false;

export function Modal({
  title,
  children,
  onClose,
  className,
}: {
  title: string;
  children: React.ReactNode;
  onClose?: () => void;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  // Play the pop-out animation before the parent unmounts the dialog.
  const requestClose = () => {
    if (!closeRef.current || closingRef.current) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      closeRef.current();
      return;
    }
    closingRef.current = true;
    setClosing(true);
    setTimeout(() => {
      closingRef.current = false;
      setClosing(false);
      closeRef.current?.();
    }, 160);
  };
  const requestCloseRef = useRef(requestClose);
  requestCloseRef.current = requestClose;
  useEffect(() => {
    const prev = document.activeElement as HTMLElement;
    ref.current?.focus();
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") requestCloseRef.current();
      if (e.key === "Tab") {
        const nodes = Array.from(
          ref.current?.querySelectorAll<HTMLElement>(
            "a[href],button,input,select,textarea,[tabindex]",
          ) || [],
        ).filter(
          (node) =>
            node.tabIndex >= 0 &&
            !node.matches(":disabled,[hidden],[inert]") &&
            !node.closest("[hidden],[inert]") &&
            node.getClientRects().length > 0 &&
            getComputedStyle(node).visibility !== "hidden",
        );
        if (!nodes.length) {
          e.preventDefault();
          ref.current?.focus();
          return;
        }
        const first = nodes[0],
          last = nodes[nodes.length - 1];
        const inside = ref.current?.contains(document.activeElement);
        if (
          e.shiftKey &&
          (!inside ||
            document.activeElement === first ||
            document.activeElement === ref.current)
        ) {
          e.preventDefault();
          last.focus();
        } else if (
          !e.shiftKey &&
          (!inside || document.activeElement === last)
        ) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", handler);
    return () => {
      document.removeEventListener("keydown", handler);
      prev?.focus();
    };
  }, []);
  return (
    <div
      className={closing ? "modal-backdrop is-closing" : "modal-backdrop"}
      onMouseDown={(e) => e.target === e.currentTarget && requestClose()}
    >
      <div
        ref={ref}
        className={className ? `modal ${className}` : "modal"}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
      >
        <header>
          <h2>{title}</h2>
          {onClose && (
            <button
              className="icon-button"
              aria-label="Close dialog"
              onClick={requestClose}
            >
              <X size={20} />
            </button>
          )}
        </header>
        {children}
      </div>
    </div>
  );
}
const SIDEBAR_MIN = 200;
const SIDEBAR_MAX = 400;
const SIDEBAR_DEFAULT = 280;
/**
 * Browser history for the board list and boards. Each page, workspace or
 * board the person opens becomes its own history entry, so Back (including a
 * mouse's back button) steps through the app instead of leaving it. The
 * address keeps `#board=<id>` for an open board, as links and reloads expect.
 */
function useHistory({
  active,
  tab,
  workspaceId,
  boardId,
  apply,
}: {
  active: boolean;
  tab: string;
  workspaceId: string;
  boardId: string | null;
  apply(entry: {
    tab: string;
    workspaceId: string;
    boardId: string | null;
  }): void;
}) {
  const key = JSON.stringify([tab, workspaceId, boardId]);
  const started = useRef(false);
  const firstKey = useRef(key);
  const restoring = useRef<string | null>(null);
  const applyRef = useRef(apply);
  applyRef.current = apply;
  useEffect(() => {
    if (!active) return;
    // Leave other links (invitations, server setup) in the address alone.
    if (location.hash && !location.hash.startsWith("#board=")) return;
    const entry = { canvas: { tab, workspaceId, boardId } };
    const url =
      location.pathname +
      location.search +
      (boardId ? `#board=${encodeURIComponent(boardId)}` : "");
    const write = (push: boolean) => {
      const fn = (push ? history.pushState : history.replaceState).bind(
        history,
      );
      try {
        fn(entry, "", url);
      } catch {
        // Some embedded frames refuse a new address; keep the entry anyway.
        try {
          fn(entry, "");
        } catch {
          // History isn't available here at all.
        }
      }
    };
    // On load, wait for the board named in the address to open before
    // writing anything, so the first entry keeps it.
    if (
      !started.current &&
      !boardId &&
      key === firstKey.current &&
      location.hash.startsWith("#board=")
    )
      return;
    if (!started.current || restoring.current) {
      started.current = true;
      if (restoring.current === key) restoring.current = null;
      write(false);
      return;
    }
    if (
      history.state?.canvas &&
      JSON.stringify([
        history.state.canvas.tab,
        history.state.canvas.workspaceId,
        history.state.canvas.boardId,
      ]) === key
    )
      return;
    write(true);
  }, [active, key, tab, workspaceId, boardId]);
  useEffect(() => {
    const pop = (event: PopStateEvent) => {
      const c = event.state?.canvas;
      if (!c) return;
      restoring.current = JSON.stringify([c.tab, c.workspaceId, c.boardId]);
      // Stop treating changes as a restore if the app can't reach that state
      // (say, the board was deleted), so the next click still adds an entry.
      setTimeout(() => (restoring.current = null), 600);
      applyRef.current(c);
    };
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, []);
}
/**
 * The connection moves through offline → connecting → online within moments of
 * loading. Treat that first stretch as one loading state so the sign-in screen
 * doesn't flash between them.
 */
function useStartupSettled(status: string) {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (settled) return;
    const delay =
      status === "online" || status === "error"
        ? 150
        : status === "connecting"
          ? 10_000
          : 900;
    const timer = setTimeout(() => setSettled(true), delay);
    return () => clearTimeout(timer);
  }, [status, settled]);
  return settled;
}
const BROWSING_KEY = "canvas.browsing-instance";
const readBrowsing = () => {
  try {
    return sessionStorage.getItem(BROWSING_KEY) || "";
  } catch {
    return "";
  }
};
const rememberBrowsing = (origin: string) => {
  try {
    sessionStorage.setItem(BROWSING_KEY, origin);
  } catch {
    // The dashboard still opens for this page when session storage is blocked.
  }
};
export const initial = (name: string) =>
  name.trim().slice(0, 2).toUpperCase() || "YO";
function readInvitation() {
  try {
    const invite = parseInstanceInvite(location.hash);
    return invite ? { invite, error: "" } : null;
  } catch (error) {
    return { invite: null, error: (error as Error).message };
  }
}
export function App({
  localArchive,
  requestedInstance,
  onLocalArchiveCopied,
  onOpenLocal,
  onOpenLocalWorkspace,
}: {
  localArchive?: File | null;
  requestedInstance?: ConnectedInstance | null;
  onLocalArchiveCopied?: () => void;
  onOpenLocal?: () => void;
  onOpenLocalWorkspace?: () => void;
} = {}) {
  const { state, actions } = useCanvas();
  const account = useCanvasAccount();
  const browserInstances = useConnectedInstances();
  // On an invitation-only frontend, picking a saved instance opens its normal
  // dashboard even when this browser has no boards there yet. The empty view is
  // where the user can copy their identity and ask the host to invite them.
  const [browsing, setBrowsing] = useState(readBrowsing);
  const browsingHere =
    !!state.invitationEntry &&
    !!browsing &&
    state.instance?.origin === browsing;
  const hasInstanceAccess =
    !!state.admission?.admitted ||
    state.boards.length > 0 ||
    state.workspaces.length > 0 ||
    state.organizationMember;
  const knownInstances = instanceChoices(
    state.instance &&
      (!state.invitationEntry || hasInstanceAccess || browsingHere)
      ? [state.instance]
      : [],
    browserInstances,
    account.profile?.backends.map(({ origin, instanceId }) => ({
      origin,
      id: instanceId,
    })) ?? [],
  );
  const [accountOpen, setAccountOpen] = useState<
    "account" | "ai" | "after-profile" | null
  >(null);
  const showAccount = accountOpen === "account" || accountOpen === "ai";
  const signedInToCanvas = !!account.profile;
  useEffect(() => {
    if (accountOpen === "ai" && signedInToCanvas) setAccountOpen(null);
    if (
      accountOpen === "after-profile" &&
      state.status === "online" &&
      state.displayName
    )
      setAccountOpen("account");
  }, [accountOpen, signedInToCanvas, state.status, state.displayName]);
  const [invitation, setInvitation] = useState(readInvitation);
  const [instanceSetup, setInstanceSetup] = useState(() =>
    parseInstanceSetup(location.hash),
  );
  const [connectionGuideOpen, setConnectionGuideOpen] = useState(false);
  // On an invitation-only frontend the connect dialog normally asks for an
  // invitation. This opens the plain server-address form for an operator who
  // is connecting to their own instance.
  const [serverAddressOpen, setServerAddressOpen] = useState(false);
  useEffect(() => {
    const changed = () => {
      setInvitation(readInvitation());
      setInstanceSetup(parseInstanceSetup(location.hash));
    };
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, []);
  const [settings, setSettings] = useState(false);
  const [backendSetupOpen, setBackendSetupOpen] = useState(false);
  const showConnectionGuide =
    state.invitationEntry !== undefined &&
    (!!instanceSetup || connectionGuideOpen);
  const knownSetup =
    instanceSetup &&
    knownInstances.some(
      ({ origin, id }) =>
        origin === instanceSetup.origin && id === instanceSetup.id,
    );
  const showInvitationPaste =
    state.invitationEntry &&
    !serverAddressOpen &&
    (connectionGuideOpen || !knownSetup);
  const openConnectionGuide = () => {
    setConnectionGuideOpen(true);
  };
  const openServerAddress = () => {
    setServerAddressOpen(true);
    setConnectionGuideOpen(true);
  };
  // Back to the start screen. Disconnecting alone only lasts until the next
  // load, because the last server is remembered and reconnected on startup, so
  // forget it too. Saved servers stay in the workspace menu.
  const goToStartPage = () => {
    actions.disconnect();
    try {
      localStorage.removeItem("canvas.connection");
      sessionStorage.removeItem(BROWSING_KEY);
    } catch {
      // Storage can be unavailable; the screen still changes for this visit.
    }
    setBrowsing("");
    setServerAddressOpen(false);
    setConnectionGuideOpen(false);
    setSettings(false);
    if (location.hash)
      history.replaceState({}, "", `${location.pathname}${location.search}`);
  };
  const clearInstanceSetup = () => {
    if (!instanceSetup) return;
    const present = parseInstanceSetup(location.hash);
    if (
      present?.origin === instanceSetup.origin &&
      present.id === instanceSetup.id
    )
      history.replaceState({}, "", location.pathname + location.search);
    setInstanceSetup(null);
  };
  const [workspaceSettings, setWorkspaceSettings] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [organizationSharing, setOrganizationSharing] = useState(false);
  const [newBoard, setNewBoard] = useState(false);
  const [createWithAi, setCreateWithAi] = useState(false);
  const [tab, setTab] = useState("All boards");
  // Which way the Boards / Trash content slides when switching between them.
  const [slide, setSlide] = useState<"" | "forward" | "back">("");
  const [sort, setSort] = useState("updated");
  const [menu, setMenu] = useState<string | null>(null);
  const [scrolled, setScrolled] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const [edit, setEdit] = useState<Board | null>(null);
  const [title, setTitle] = useState("");
  const [folder, setFolder] = useState("");
  const [moveWorkspace, setMoveWorkspace] = useState("");
  const [template, setTemplate] = useState("blank");
  const [nameTouched, setNameTouched] = useState(false);
  const [folderRequest, setFolderRequest] = useState(0);
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState("");
  useMessageToast(state.error, actions.clearError);
  useMessageToast(localError, () => setLocalError(""));
  const fileRef = useRef<HTMLInputElement>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setLocalError(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  };
  const openSavedInstance = (instance: ConnectedInstance) =>
    void run(async () => {
      await actions.connectInstance(instance.origin, instance.id);
      rememberBrowsing(instance.origin);
      setBrowsing(instance.origin);
      setTab("All boards");
      setMenu(null);
    });
  const requested = useRef<ConnectedInstance | null>(null);
  useEffect(() => {
    if (requestedInstance && requested.current !== requestedInstance) {
      requested.current = requestedInstance;
      openSavedInstance(requestedInstance);
    }
  }, [requestedInstance]);
  const settled = useStartupSettled(state.status);
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const saved = Number(localStorage.getItem("canvas.sidebar.width.v2"));
    return saved >= SIDEBAR_MIN && saved <= SIDEBAR_MAX
      ? saved
      : SIDEBAR_DEFAULT;
  });
  const saveSidebarWidth = (width: number) => {
    const next = Math.round(
      Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, width)),
    );
    setSidebarWidth(next);
    try {
      localStorage.setItem("canvas.sidebar.width.v2", String(next));
    } catch {
      // Private mode: the width just won't be remembered.
    }
  };
  const startSidebarResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const handle = e.currentTarget;
    const startX = e.clientX;
    const startWidth = sidebarWidth;
    handle.setPointerCapture(e.pointerId);
    document.body.classList.add("is-resizing");
    const move = (ev: PointerEvent) =>
      saveSidebarWidth(startWidth + ev.clientX - startX);
    const up = () => {
      document.body.classList.remove("is-resizing");
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };
  useHistory({
    active: settled && state.status === "online" && !!state.displayName,
    tab,
    workspaceId: state.selectedWorkspaceId,
    boardId: state.selectedBoardId,
    apply: (c) => {
      setMenu(null);
      setTab(c.tab);
      if (c.workspaceId !== state.selectedWorkspaceId)
        actions.selectWorkspace(c.workspaceId);
      actions.selectBoard(c.boardId);
    },
  });
  const board = state.boards.find((b) => b.id === state.selectedBoardId);
  const showLanding =
    !board &&
    ((!state.displayName && !browsingHere) ||
      state.status !== "online" ||
      (!!state.invitationEntry && !hasInstanceAccess && !browsingHere));
  const organizationScope =
    state.organizationMember && !state.selectedWorkspaceId;
  const canCreateBoards =
    state.status === "online" && !!state.admission?.admitted;
  const canCopyLocalBoard =
    canCreateBoards &&
    !!state.displayName &&
    !invitation &&
    !showConnectionGuide;
  const openInvitation = (value: string) => {
    const url = URL.parse(value);
    if (url && parseInstanceInvite(url.hash)) {
      location.hash = url.hash;
      return;
    }
    if (
      url?.origin === location.origin &&
      url.pathname === "/" &&
      (url.searchParams.has("invite") ||
        url.searchParams.has("workspaceInvite"))
    ) {
      location.assign(url.href);
      return;
    }
    throw new Error(
      "Paste a Canvas board, workspace, or organization invitation.",
    );
  };
  const currentWorkspace = state.workspaces.find(
    (w) => w.id === state.selectedWorkspaceId,
  );
  const workspaceBoards = state.boards.filter(
    (b) => organizationScope || b.workspaceId === state.selectedWorkspaceId,
  );
  const trashCount = workspaceBoards.filter((b) => b.archived).length;
  const folders: string[] = [
    ...new Set<string>([
      ...state.folders
        .filter((f) => f.workspaceId === state.selectedWorkspaceId)
        .map((f) => f.name),
      ...workspaceBoards
        .filter((b) => !b.archived)
        .map((b) => b.folder)
        .filter(Boolean),
    ]),
  ].sort();
  const boards = workspaceBoards
    .filter(
      (b) =>
        b.archived === (tab === "Trash") &&
        (tab !== "Favorites" || b.favorite) &&
        (!tab.startsWith("folder:") || b.folder === tab.slice(7)),
    )
    .sort((a, b) =>
      sort === "title"
        ? a.title.localeCompare(b.title)
        : b.updatedAt - a.updatedAt,
    );
  const homeLabel =
    currentWorkspace?.name ||
    (state.organizationMember ? "Organization boards" : "Home");
  const loadingBoards = state.status !== "online" || !settled;
  const overviewCount = workspaceBoards.filter(
    (b) => !b.archived && b.folder !== "Templates",
  ).length;
  const workspaceTemplates = workspaceBoards.filter(
    (b) => b.folder === "Templates" && !b.archived,
  );
  // Board pictures: drawn from the shapes we have for a board (the open board
  // or, in the preview, every board), else from what this browser saw last time.
  const thumbs = useMemo(() => {
    const byBoard = new Map<string, typeof state.elements>();
    for (const record of state.elements) {
      const list = byBoard.get(record.boardId);
      if (list) list.push(record);
      else byBoard.set(record.boardId, [record]);
    }
    const map = new Map<string, ThumbScene | null>();
    for (const b of state.boards)
      map.set(b.id, sceneFromRecords(byBoard.get(b.id) ?? [], b.id));
    return map;
  }, [state.elements, state.boards]);
  const starterThumbs = useMemo(
    () =>
      new Map(
        templates.map((t) => [
          t.id,
          sceneFromElements(`template:${t.id}`, t.elements()) ?? {
            key: `template:${t.id}`,
            elements: [],
          },
        ]),
      ),
    [],
  );
  const templateCards = [
    ...templates.slice(1).map((t) => ({
      id: t.id,
      name: t.name,
      description: t.description,
      shapes: starterThumbs.get(t.id) ?? null,
      workspace: false,
    })),
    ...workspaceTemplates.map((b) => ({
      id: b.id,
      name: b.title,
      description: "Workspace template",
      shapes: thumbs.get(b.id) ?? null,
      workspace: true,
    })),
  ];
  const startFromTemplate = (id: string) =>
    run(async () => {
      const custom = state.boards.find((b) => b.id === id);
      const starter = templates.find((t) => t.id === id);
      let created: string;
      if (custom) {
        created = await actions.duplicateBoard(custom.id);
        await actions.updateBoard(created, custom.title, "");
      } else if (starter) {
        created = await actions.createBoard(starter.name, starter.elements());
      } else return;
      actions.selectBoard(created);
    });
  const openNewBoard = () => {
    setTemplate("blank");
    setTitle("");
    setNameTouched(false);
    setNewBoard(true);
  };
  const newTemplate = () =>
    run(async () => {
      const id = await actions.createBoard("Untitled template");
      await actions.updateBoard(id, "Untitled template", "Templates");
      actions.selectBoard(id);
    });
  const create = () =>
    run(async () => {
      const custom = state.boards.find((b) => b.id === template);
      const id = custom
        ? await actions.duplicateBoard(custom.id)
        : await actions.createBoard(
            title.trim() || "Untitled board",
            templates.find((t) => t.id === template)?.elements(),
          );
      // A board made while looking at a folder goes into that folder.
      const inFolder = tab.startsWith("folder:") ? tab.slice(7) : "";
      if (custom || inFolder)
        await actions.updateBoard(
          id,
          title.trim() || custom?.title || "Untitled board",
          inFolder,
        );
      setNewBoard(false);
      actions.selectBoard(id);
    });
  const closeNewBoard = () => {
    if (busy) return;
    setCreateWithAi(false);
    setNewBoard(false);
  };
  return (
    <>
      {!showLanding && (
        <div className="app-shell">
          {board && !board.archived ? (
            <BoardEditor
              key={JSON.stringify([
                state.endpoint,
                state.database,
                state.identity,
                board.id,
                board.generationId,
              ])}
              board={board}
              state={state}
              actions={actions}
              onSettings={() => setSettings(true)}
            />
          ) : (
            <>
              <aside className="sidebar" style={{ width: sidebarWidth }}>
                <div
                  className="sidebar-resizer"
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="Resize sidebar"
                  aria-valuemin={SIDEBAR_MIN}
                  aria-valuemax={SIDEBAR_MAX}
                  aria-valuenow={sidebarWidth}
                  tabIndex={0}
                  title="Drag to resize. Double-click to reset."
                  onPointerDown={startSidebarResize}
                  onDoubleClick={() => saveSidebarWidth(SIDEBAR_DEFAULT)}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowLeft")
                      saveSidebarWidth(sidebarWidth - 16);
                    if (e.key === "ArrowRight")
                      saveSidebarWidth(sidebarWidth + 16);
                  }}
                />
                <InstanceSwitcher
                  active={state.instance}
                  instances={knownInstances}
                  onLocal={onOpenLocalWorkspace}
                  onInstance={openSavedInstance}
                  onConnect={openConnectionGuide}
                  onServer={
                    state.invitationEntry ? openServerAddress : undefined
                  }
                  onHost={() => setBackendSetupOpen(true)}
                  onHome={state.invitationEntry ? goToStartPage : undefined}
                  connectLabel={
                    state.invitationEntry
                      ? "Join with an invitation"
                      : undefined
                  }
                />
                {/* Team workspaces are optional: with none, there is nothing to
                    switch between, and Profile and settings still opens them. */}
                {state.workspaces.length > 0 && (
                  <WorkspaceSwitcher
                    state={state}
                    actions={actions}
                    onManage={() => setWorkspaceSettings(true)}
                    onSwitched={() => setTab("All boards")}
                  />
                )}
                {canCreateBoards && (
                  <button className="sidebar-new" onClick={openNewBoard}>
                    <NewBoardGlyph />
                    <span>Create board</span>
                  </button>
                )}
                <nav aria-label="Workspace">
                  <AllBoardsRow
                    active={tab === "All boards"}
                    onSelect={() => setTab("All boards")}
                    boards={workspaceBoards.filter(
                      (b) => !b.archived && b.folder !== "Templates",
                    )}
                    onOpenBoard={(b) => actions.selectBoard(b.id)}
                  />
                  <button
                    className={
                      tab === "Templates" ? "nav-item active" : "nav-item"
                    }
                    aria-current={tab === "Templates" ? "page" : undefined}
                    onClick={() => setTab("Templates")}
                  >
                    <LayoutTemplate size={19} />
                    Templates
                  </button>
                  <SidebarFolders
                    state={state}
                    actions={actions}
                    folders={folders}
                    tab={tab}
                    setTab={setTab}
                    canEdit={canCreateBoards}
                    addRequest={folderRequest}
                    boards={workspaceBoards.filter((b) => !b.archived)}
                    onOpenBoard={(b) => actions.selectBoard(b.id)}
                  />
                </nav>
                <div className="sidebar-bottom">
                  <button
                    className="profile-row"
                    aria-label="Profile and connection settings"
                    title={state.displayName || undefined}
                    onClick={() => setSettings(true)}
                  >
                    <span className="avatar">
                      {initial(state.displayName)}
                      <i className={`status-dot ${state.status}`} />
                    </span>
                    <span>
                      {state.displayName || "Set up your profile"}
                      <small>
                        {state.status === "online"
                          ? serverLabel(state.endpoint)
                          : state.status === "connecting"
                            ? "Reconnecting…"
                            : state.status === "offline"
                              ? "Offline"
                              : "Connection problem"}
                      </small>
                    </span>
                    <Settings2 size={17} />
                  </button>
                </div>
              </aside>
              <main
                className="workspace-main"
                onScroll={(e) => {
                  const next = e.currentTarget.scrollTop > 8;
                  if (next !== scrolled) setScrolled(next);
                }}
              >
                <header
                  className={`workspace-top ${scrolled ? "is-scrolled" : ""}`}
                >
                  <div className="workspace-top-left" />
                  <GlobalSearch
                    boards={state.boards}
                    templates={[
                      ...templates.slice(1),
                      ...workspaceTemplates.map((b) => ({
                        id: b.id,
                        name: b.title,
                        description: "Workspace template",
                      })),
                    ]}
                    folders={folders}
                    workspaces={state.workspaces}
                    homeSeed={state.identity}
                    homeName={
                      state.organizationMember ? "Organization boards" : "Home"
                    }
                    onBoard={(b) => {
                      if (
                        !organizationScope &&
                        b.workspaceId !== state.selectedWorkspaceId
                      )
                        actions.selectWorkspace(b.workspaceId);
                      if (b.archived) setTab("Trash");
                      else actions.selectBoard(b.id);
                    }}
                    onTemplate={startFromTemplate}
                    sort={sort}
                    onSort={setSort}
                    onFolder={(f) => setTab(`folder:${f}`)}
                    onWorkspace={(id) => {
                      actions.selectWorkspace(id);
                      setTab("All boards");
                    }}
                  />
                  <div className="top-actions">
                    {SHOW_ORGANIZATION_SHARING &&
                      state.admission?.admin &&
                      state.organizationAvailable && (
                        <button
                          className="button"
                          onClick={() => setOrganizationSharing(true)}
                        >
                          Share organization
                        </button>
                      )}
                    {account.capability && (
                      <button
                        className="button"
                        onClick={() => setAccountOpen("account")}
                      >
                        Canvas account
                      </button>
                    )}
                  </div>
                </header>
                <div className="dashboard-content">
                  {state.admission && !state.admission.admitted && (
                    <div
                      className={`admission-notice ${state.admission.blocked ? "is-blocked" : ""}`}
                      role="status"
                    >
                      <span className="admission-icon" aria-hidden="true">
                        {state.admission.blocked ? (
                          <Ban size={18} />
                        ) : state.organizationMember ? (
                          <Eye size={18} />
                        ) : (
                          <KeyRound size={18} />
                        )}
                      </span>
                      <span className="admission-text">
                        <strong>
                          {state.admission.blocked
                            ? "Your account is disabled"
                            : state.organizationMember
                              ? "You can view this server’s boards"
                              : "An invitation is required to create boards"}
                        </strong>
                        <span>
                          {state.admission.blocked
                            ? "Contact your instance operator to turn it back on."
                            : state.organizationMember
                              ? "Your organization link gives you view access. Redeem a workspace invitation to create and edit boards."
                              : "You can still open boards shared with you. Redeem an invitation to start your own, or copy your identity and send it to the host so they can add you."}
                        </span>
                      </span>
                      {!state.admission.blocked && (
                        <span className="admission-actions">
                          <button
                            className="button"
                            onClick={() => {
                              void navigator.clipboard
                                .writeText(state.identity)
                                .then(
                                  () =>
                                    toast.success(
                                      "Identity copied. Send it to the host so they can add you.",
                                    ),
                                  () =>
                                    toast.error(
                                      "Could not copy. Open Profile and settings to copy your identity.",
                                    ),
                                );
                            }}
                          >
                            Copy your identity
                          </button>
                          <button
                            className="button"
                            onClick={() => setWorkspaceSettings(true)}
                          >
                            Redeem invitation
                          </button>
                        </span>
                      )}
                    </div>
                  )}
                  <div className="page-title">
                    <nav
                      className={
                        tab === "Overview"
                          ? "breadcrumbs overview-header"
                          : "breadcrumbs"
                      }
                      aria-label="Location"
                    >
                      {tab === "Overview" ? (
                        <>
                          <WorkspaceAvatar
                            name={homeLabel}
                            id={
                              currentWorkspace?.id || `home:${state.identity}`
                            }
                          />
                          <span className="overview-header-text">
                            <h1>{homeLabel}</h1>
                            <span>
                              {currentWorkspace
                                ? "Team workspace"
                                : state.organizationMember
                                  ? "Shared across your organization"
                                  : "Your own boards"}
                              {" · "}
                              {overviewCount === 1
                                ? "1 board"
                                : `${overviewCount} boards`}
                            </span>
                          </span>
                        </>
                      ) : (
                        <button onClick={() => setTab("Overview")}>
                          {homeLabel}
                        </button>
                      )}
                      {tab !== "All boards" && tab !== "Overview" && (
                        <>
                          <ChevronRight size={15} aria-hidden="true" />
                          {tab.startsWith("folder:") && (
                            <>
                              <span>Folders</span>
                              <ChevronRight size={15} aria-hidden="true" />
                            </>
                          )}
                          {tab === "Trash" && (
                            <>
                              <button
                                onClick={() => {
                                  setSlide("back");
                                  setTab("All boards");
                                }}
                              >
                                Boards
                              </button>
                              <ChevronRight size={15} aria-hidden="true" />
                            </>
                          )}
                          <h1>
                            {tab.startsWith("folder:") ? tab.slice(7) : tab}
                          </h1>
                        </>
                      )}
                      {tab === "All boards" && (
                        <>
                          <ChevronRight size={15} aria-hidden="true" />
                          <h1>Boards</h1>
                        </>
                      )}
                    </nav>
                    {(tab === "All boards" || tab === "Trash") && (
                      <div
                        className={`view-switch${tab === "Trash" ? " on-second" : ""}`}
                        role="tablist"
                      >
                        <span
                          className="view-switch-thumb"
                          aria-hidden="true"
                        />
                        <button
                          role="tab"
                          aria-selected={tab === "All boards"}
                          className={tab === "All boards" ? "active" : ""}
                          onClick={() => {
                            if (tab !== "All boards") setSlide("back");
                            setTab("All boards");
                          }}
                        >
                          Boards
                        </button>
                        <button
                          role="tab"
                          aria-selected={tab === "Trash"}
                          className={tab === "Trash" ? "active" : ""}
                          onClick={() => {
                            if (tab !== "Trash") setSlide("forward");
                            setTab("Trash");
                          }}
                        >
                          <Trash2 size={14} />
                          Trash
                          {trashCount > 0 && (
                            <span className="view-count">{trashCount}</span>
                          )}
                        </button>
                      </div>
                    )}
                  </div>
                  <div
                    className="page-body"
                    key={`${state.selectedWorkspaceId}:${tab}`}
                  >
                    {tab === "Overview" ? (
                      <WorkspaceOverview
                        boards={workspaceBoards.filter(
                          (b) => !b.archived && b.folder !== "Templates",
                        )}
                        folders={folders}
                        members={state.members.filter(
                          (m) => m.workspaceId === state.selectedWorkspaceId,
                        )}
                        activity={state.activity}
                        thumbs={thumbs}
                        onBoard={(b) => actions.selectBoard(b.id)}
                        onFolder={(f) => setTab(`folder:${f}`)}
                        onAll={() => setTab("All boards")}
                        canCreate={canCreateBoards}
                        teamWorkspace={!!currentWorkspace}
                        onNewBoard={openNewBoard}
                        onNewFolder={() => setFolderRequest((n) => n + 1)}
                        onImport={() => fileRef.current?.click()}
                        onInvite={() => setInviteOpen(true)}
                      />
                    ) : tab === "Templates" ? (
                      <section
                        className="boards-section"
                        aria-label="Templates"
                      >
                        <div className="board-grid">
                          {canCreateBoards && (
                            <div className="new-strip">
                              <NewCard
                                index={0}
                                icon={<LayoutTemplate size={18} />}
                                title="New template"
                                hint="A board your team can start from"
                                disabled={busy}
                                onClick={newTemplate}
                              />
                            </div>
                          )}
                          {templateCards.map((t, i) => (
                            <TemplateCard
                              key={t.id}
                              index={i}
                              name={t.name}
                              description={t.description}
                              shapes={t.shapes}
                              seed={t.id}
                              disabled={!canCreateBoards || busy}
                              onUse={() => startFromTemplate(t.id)}
                            />
                          ))}
                        </div>
                      </section>
                    ) : (
                      <section
                        className={`boards-section${
                          slide && (tab === "All boards" || tab === "Trash")
                            ? ` slide-${slide}`
                            : ""
                        }`}
                        key={
                          tab === "All boards" || tab === "Trash"
                            ? tab
                            : "boards"
                        }
                        onAnimationEnd={(event) => {
                          if (event.target === event.currentTarget)
                            setSlide("");
                        }}
                        aria-label="Board collection"
                      >
                        {loadingBoards ? (
                          <div className="board-grid" aria-busy="true">
                            {[0, 1, 2, 3, 4, 5].map((n) => (
                              <div
                                className="board-card skeleton-card"
                                key={n}
                                style={{ "--i": n } as React.CSSProperties}
                              >
                                <div className="board-preview" />
                                <div className="board-card-info">
                                  <span className="sk-line" />
                                  <span className="sk-line short" />
                                </div>
                              </div>
                            ))}
                          </div>
                        ) : boards.length ? (
                          <div className="board-grid">
                            {canCreateBoards &&
                              (tab === "All boards" ||
                                tab.startsWith("folder:")) && (
                                <div className="new-strip">
                                  <NewCard
                                    index={0}
                                    icon={<NewBoardGlyph />}
                                    title="Create board"
                                    hint="Blank, or from a template"
                                    disabled={busy}
                                    onClick={openNewBoard}
                                  />
                                  <NewCard
                                    index={1}
                                    icon={<FileInput size={18} />}
                                    title="Import a file"
                                    hint=".excalidraw, .json or .canvas"
                                    disabled={busy}
                                    onClick={() => fileRef.current?.click()}
                                  />
                                </div>
                              )}
                            {boards.map((b, i) => (
                              <article
                                className="board-card"
                                key={b.id}
                                style={
                                  {
                                    "--i": Math.min(i, 12),
                                  } as React.CSSProperties
                                }
                              >
                                <button
                                  className="board-preview"
                                  onClick={() =>
                                    !b.archived && actions.selectBoard(b.id)
                                  }
                                  aria-label={`Open ${b.title}`}
                                >
                                  <BoardThumbnail
                                    scene={thumbs.get(b.id)}
                                    seed={b.id}
                                  />
                                </button>
                                {!b.archived && (
                                  <button
                                    className={`card-star${b.favorite ? " is-on" : ""}`}
                                    aria-label={
                                      b.favorite
                                        ? `Unstar ${b.title}`
                                        : `Star ${b.title}`
                                    }
                                    aria-pressed={b.favorite}
                                    data-tip={b.favorite ? "Unstar" : "Star"}
                                    onClick={() => actions.toggleFavorite(b.id)}
                                  >
                                    <Star size={15} />
                                  </button>
                                )}
                                <div className="board-card-info">
                                  <button
                                    className="board-name"
                                    onClick={() =>
                                      !b.archived && actions.selectBoard(b.id)
                                    }
                                  >
                                    {b.title}
                                  </button>
                                  <div className="board-meta">
                                    {b.folder && tab === "All boards" && (
                                      <span>{b.folder}</span>
                                    )}
                                    {b.role !== "owner" && (
                                      <span>{b.role}</span>
                                    )}
                                    <span>
                                      edited {relativeDate(b.updatedAt)}
                                    </span>
                                  </div>
                                  <div className="board-menu-wrap">
                                    <button
                                      className="icon-button"
                                      aria-label={`Options for ${b.title}`}
                                      aria-expanded={menu === b.id}
                                      onClick={(e) => {
                                        setMenuAnchor(e.currentTarget);
                                        setMenu(menu === b.id ? null : b.id);
                                      }}
                                    >
                                      <MoreHorizontal size={19} />
                                    </button>
                                    {
                                      <Popover
                                        open={menu === b.id}
                                        anchor={menuAnchor}
                                        onClose={() => setMenu(null)}
                                      >
                                        {b.archived ? (
                                          <button
                                            onClick={() =>
                                              run(async () => {
                                                await actions.archiveBoard(
                                                  b.id,
                                                  false,
                                                );
                                                setMenu(null);
                                              })
                                            }
                                          >
                                            <ArrowLeft size={15} />
                                            Restore board
                                          </button>
                                        ) : (
                                          <>
                                            <button
                                              onClick={() => {
                                                setEdit(b);
                                                setTitle(b.title);
                                                setFolder(b.folder);
                                                setMoveWorkspace(b.workspaceId);
                                                setMenu(null);
                                              }}
                                            >
                                              Rename / move
                                            </button>
                                            <button
                                              onClick={() =>
                                                run(async () => {
                                                  await actions.duplicateBoard(
                                                    b.id,
                                                  );
                                                  setMenu(null);
                                                })
                                              }
                                            >
                                              <Copy size={15} />
                                              Duplicate
                                            </button>
                                            <button
                                              onClick={() =>
                                                run(() =>
                                                  actions.exportBoard(b.id),
                                                )
                                              }
                                            >
                                              <Download size={15} />
                                              Export archive
                                            </button>
                                            <button
                                              className="danger-text"
                                              onClick={() =>
                                                run(async () => {
                                                  await actions.archiveBoard(
                                                    b.id,
                                                    true,
                                                  );
                                                  setMenu(null);
                                                })
                                              }
                                            >
                                              <Trash2 size={15} />
                                              Move to trash
                                            </button>
                                          </>
                                        )}
                                      </Popover>
                                    }
                                  </div>
                                </div>
                              </article>
                            ))}
                          </div>
                        ) : (
                          <EmptyState
                            icon={
                              tab === "Trash" ? (
                                <Trash2 size={26} />
                              ) : tab === "Favorites" ? (
                                <Star size={26} />
                              ) : (
                                <Grid2X2 size={26} />
                              )
                            }
                            title={
                              tab === "Trash"
                                ? "Trash is empty"
                                : tab === "Favorites"
                                  ? "No favorites yet"
                                  : tab.startsWith("folder:")
                                    ? "This folder is empty"
                                    : "No boards yet"
                            }
                          >
                            <p>
                              {tab === "Favorites"
                                ? "Star a board to find it here."
                                : tab === "Trash"
                                  ? "Boards you move to the trash will appear here."
                                  : tab.startsWith("folder:")
                                    ? "Move a board here from its menu."
                                    : "Create a board or pick a template to get started."}
                            </p>
                            {tab === "All boards" && canCreateBoards && (
                              <button
                                className="button primary"
                                onClick={openNewBoard}
                              >
                                <Plus size={17} />
                                Create your first board
                              </button>
                            )}
                          </EmptyState>
                        )}
                      </section>
                    )}
                    {tab === "All boards" &&
                      canCreateBoards &&
                      !loadingBoards && (
                        <section
                          className="starter-section"
                          aria-labelledby="starter-templates-title"
                        >
                          <div className="section-title">
                            <h2 id="starter-templates-title">
                              Start from a template
                            </h2>
                            <button
                              className="text-button"
                              onClick={() => setTab("Templates")}
                            >
                              All templates <ArrowRight size={16} />
                            </button>
                          </div>
                          <div className="board-grid">
                            {templateCards
                              .filter((t) => !t.workspace)
                              .slice(0, 4)
                              .map((t, i) => (
                                <TemplateCard
                                  key={t.id}
                                  index={boards.length + i}
                                  name={t.name}
                                  description={t.description}
                                  shapes={t.shapes}
                                  seed={t.id}
                                  disabled={busy}
                                  onUse={() => startFromTemplate(t.id)}
                                />
                              ))}
                          </div>
                        </section>
                      )}
                  </div>
                </div>
              </main>
            </>
          )}
        </div>
      )}
      <input
        type="file"
        accept=".json,.canvas,.excalidraw"
        ref={fileRef}
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f)
            run(async () => {
              const id = await actions.importBoard(f);
              actions.selectBoard(id);
            });
          e.target.value = "";
        }}
      />
      {(!board || board.archived) && (
        <CommandRecovery state={state} actions={actions} />
      )}
      {DebugAccess && !showLanding && (!board || board.archived) && (
        <Suspense fallback={null}>
          <DebugAccess />
        </Suspense>
      )}
      <TextDraftRecovery state={state} />
      <Toaster />
      {settings &&
        !showLanding &&
        !invitation &&
        !showAccount &&
        !showConnectionGuide && (
          <ProfileDialog
            state={state}
            actions={actions}
            onGuide={openConnectionGuide}
            onWorkspaces={() => {
              setSettings(false);
              setWorkspaceSettings(true);
            }}
            onAccount={
              account.capability ? () => setAccountOpen("account") : undefined
            }
            onClose={() => setSettings(false)}
          />
        )}
      {showLanding && (
        <ConnectionDialog
          state={state}
          actions={actions}
          settings={settings && !showLanding}
          landing={showLanding}
          loading={showLanding && !settled}
          behindDialog={
            !!invitation ||
            showAccount ||
            showConnectionGuide ||
            backendSetupOpen
          }
          onInvitation={showLanding ? openInvitation : undefined}
          onGuide={openConnectionGuide}
          onServer={state.invitationEntry ? openServerAddress : undefined}
          onLocal={localArchive ? undefined : onOpenLocal}
          onLocalWorkspace={localArchive ? undefined : onOpenLocalWorkspace}
          onHost={() => setBackendSetupOpen(true)}
          remembered={knownInstances}
          onSelectInstance={openSavedInstance}
          onAccount={
            account.capability ? () => setAccountOpen("account") : undefined
          }
          onClose={() => setSettings(false)}
        />
      )}
      {backendSetupOpen && (
        <BackendSetupDialog
          available={state.backendDownload === true}
          onClose={() => setBackendSetupOpen(false)}
        />
      )}
      {localArchive && !invitation && !showConnectionGuide && !showAccount && (
        <section className="local-copy-panel" aria-label="Copy local board">
          <div>
            <strong>Copy local board</strong>
            <p>
              {canCopyLocalBoard
                ? `Save a copy on ${state.instance?.origin || state.endpoint}. Your local board stays on this device.`
                : state.invitationEntry
                  ? "Join a workspace where you can create boards to make a shared copy."
                  : "Connect to a server where you can create boards to make a shared copy."}
            </p>
          </div>
          <div className="local-copy-actions">
            <button
              className="button"
              onClick={openConnectionGuide}
              disabled={busy}
            >
              {state.invitationEntry
                ? "Join with an invitation"
                : canCopyLocalBoard
                  ? "Choose another server"
                  : "Connect to a server"}
            </button>
            {canCopyLocalBoard && (
              <button
                className="button primary"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const id = await actions.importBoard(localArchive);
                    actions.selectBoard(id);
                    onLocalArchiveCopied?.();
                  })
                }
              >
                {busy ? "Copying…" : "Copy to server"}
              </button>
            )}
            <button
              className="text-button"
              disabled={busy}
              onClick={onOpenLocal}
            >
              Back to local board
            </button>
          </div>
        </section>
      )}
      {!invitation && showConnectionGuide && showInvitationPaste && (
        <Modal
          title="Join with an invitation"
          className="onboarding-modal"
          onClose={() => {
            clearInstanceSetup();
            setConnectionGuideOpen(false);
          }}
        >
          <p className="onboarding-description">
            Ask your host to send you a board or workspace invitation.
          </p>
          <InvitationPaste
            onInvitation={(value) => {
              openInvitation(value);
              setInstanceSetup(null);
              setConnectionGuideOpen(false);
              setSettings(false);
              setAccountOpen(null);
            }}
          />
        </Modal>
      )}
      {!invitation && showConnectionGuide && !showInvitationPaste && (
        <InstanceConnectionGuide
          key={
            instanceSetup
              ? `${instanceSetup.origin}|${instanceSetup.id}`
              : "manual"
          }
          setup={instanceSetup}
          startAtAddress={serverAddressOpen}
          connect={actions.connectInstance}
          onConnected={(origin) => {
            // Connected, possibly with no access yet: open the empty dashboard so
            // the identity can be copied, as when a saved instance is chosen.
            rememberBrowsing(origin);
            setBrowsing(origin);
            setServerAddressOpen(false);
            if (accountOpen === "account" && !state.displayName)
              setAccountOpen("after-profile");
            clearInstanceSetup();
            if (instanceSetup?.boardId) {
              history.replaceState(
                {},
                "",
                `${location.pathname}${location.search}#${new URLSearchParams({ board: instanceSetup.boardId })}`,
              );
              actions.selectBoard(instanceSetup.boardId);
            }
            setConnectionGuideOpen(false);
            setSettings(false);
          }}
          onClose={() => {
            clearInstanceSetup();
            setServerAddressOpen(false);
            setConnectionGuideOpen(false);
            if (instanceSetup && state.status === "offline")
              void actions.reconnect().catch(() => {});
          }}
        />
      )}
      {!invitation && !showConnectionGuide && showAccount && (
        <Modal
          title="Canvas account"
          className="onboarding-modal"
          onClose={() => {
            if (accountOpen === "ai") setCreateWithAi(false);
            setAccountOpen(null);
          }}
        >
          <CanvasAccount
            account={account}
            onKeysRemoved={(names) => {
              // The open connection still holds a key that signing out removed.
              if (
                state.instance &&
                names.includes(
                  tokenKey(state.instance.origin, state.instance.id),
                )
              )
                actions.signOut();
            }}
            invitationEntry={state.invitationEntry}
            forAi={accountOpen === "ai"}
            onGuide={openConnectionGuide}
            connected={
              state.status === "online" && state.instance
                ? {
                    origin: state.instance.origin,
                    instanceId: state.instance.id,
                  }
                : null
            }
            connect={async ({ origin, instanceId }) => {
              await actions.connectInstance(origin, instanceId);
              setAccountOpen(null);
              setSettings(false);
            }}
          />
        </Modal>
      )}
      {invitation && (
        <InstanceInviteDialog
          key={location.hash}
          invitation={invitation}
          state={state}
          actions={actions}
          onClose={() => {
            history.replaceState({}, "", location.pathname + location.search);
            setInvitation(null);
            if (state.status === "offline")
              void actions.reconnect().catch(() => {});
          }}
          onJoined={() => {
            setInvitation(null);
            setAccountOpen(null);
            setConnectionGuideOpen(false);
            setSettings(false);
            setNewBoard(false);
            setCreateWithAi(false);
            setOrganizationSharing(false);
            if (invitation.invite?.kind === "organization")
              setTab("All boards");
          }}
        />
      )}
      {inviteOpen && (
        <InviteDialog
          state={state}
          actions={actions}
          close={() => setInviteOpen(false)}
          manage={() => {
            setInviteOpen(false);
            setWorkspaceSettings(true);
          }}
        />
      )}
      {workspaceSettings && (
        <WorkspaceDialog
          state={state}
          actions={actions}
          close={() => setWorkspaceSettings(false)}
        />
      )}
      {organizationSharing &&
        state.admission?.admin &&
        state.organizationAvailable && (
          <OrganizationSharing
            state={state}
            actions={actions}
            close={() => setOrganizationSharing(false)}
          />
        )}
      {newBoard && !showAccount && !showConnectionGuide && !invitation && (
        <Modal
          title={createWithAi ? "Create with AI" : "Create board"}
          className={createWithAi ? undefined : "new-board-modal"}
          onClose={closeNewBoard}
        >
          {createWithAi ? (
            <AiBoardDraft
              key={JSON.stringify([
                state.endpoint,
                state.database,
                state.identity,
                state.selectedWorkspaceId,
              ])}
              generate={async (prompt, workspaceId, signal) => {
                await actions.authorizeBoardDraft(workspaceId);
                signal.throwIfAborted();
                return account.generate(prompt, signal);
              }}
              demo={!!account.capability?.demo}
              create={(boardId, draftTitle, plan) =>
                void run(async () => {
                  const id = await actions.createBoardFromDraft(
                    boardId,
                    draftTitle,
                    plan,
                    state.selectedWorkspaceId,
                  );
                  setCreateWithAi(false);
                  setNewBoard(false);
                  actions.selectBoard(id);
                })
              }
              initialTitle={title}
              workspaceId={state.selectedWorkspaceId}
              busy={busy}
              online={
                state.status === "online" &&
                !!account.profile &&
                !!state.admission?.admitted
              }
              pendingBoardIds={state.pendingCommands
                .filter((command) => command.kind === "createBoardWithScene")
                .map((command) => command.boardId)}
              onBack={() => setCreateWithAi(false)}
              onCancel={closeNewBoard}
            />
          ) : (
            <>
              <label className="new-board-name">
                <span className="new-board-name-icon" aria-hidden="true">
                  <NewBoardGlyph />
                </span>
                <input
                  autoFocus
                  aria-label="Board name"
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    setNameTouched(!!e.target.value.trim());
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !busy) create();
                  }}
                  placeholder={
                    templates.find((t) => t.id === template)?.name &&
                    template !== "blank"
                      ? templates.find((t) => t.id === template)!.name
                      : "Untitled board"
                  }
                />
              </label>
              <div className="new-board-heading">
                <span>Start from</span>
                {account.capability?.ai && state.admission?.admitted && (
                  <button
                    type="button"
                    className="ai-chip"
                    disabled={busy || state.status !== "online"}
                    onClick={() => {
                      setCreateWithAi(true);
                      if (!account.profile) setAccountOpen("ai");
                    }}
                  >
                    <Sparkles size={14} />
                    Create with AI
                  </button>
                )}
              </div>
              <div className="template-picker" role="radiogroup">
                {[
                  ...templates.map((t) => ({
                    id: t.id,
                    name: t.name,
                    hint: t.description,
                    shapes: starterThumbs.get(t.id) ?? null,
                    starter: t,
                  })),
                  ...state.boards
                    .filter((b) => b.folder === "Templates" && !b.archived)
                    .map((b) => ({
                      id: b.id,
                      name: b.title,
                      hint: "Workspace template",
                      shapes: thumbs.get(b.id) ?? null,
                      starter: null,
                    })),
                ].map((t, i) => {
                  const on = template === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      className={`template-pick ${on ? "is-selected" : ""}`}
                      style={{ "--i": i } as React.CSSProperties}
                      onClick={() => {
                        setTemplate(t.id);
                        // Until they type a name, follow the template.
                        if (!nameTouched)
                          setTitle(t.id === "blank" ? "" : t.name);
                      }}
                    >
                      <span className="template-pick-preview">
                        <BoardThumbnail
                          scene={t.shapes}
                          seed={t.id}
                          remember={!t.starter}
                        />
                        <span
                          className="template-pick-check"
                          aria-hidden="true"
                        >
                          <Check size={14} strokeWidth={3} />
                        </span>
                      </span>
                      <strong>{t.name}</strong>
                      <small>{t.hint}</small>
                    </button>
                  );
                })}
              </div>
              <div className="modal-footer">
                <span className="new-board-summary">
                  Starting from{" "}
                  <b>
                    {template === "blank"
                      ? "a blank board"
                      : (templates.find((t) => t.id === template)?.name ??
                        state.boards.find((b) => b.id === template)?.title ??
                        "a template")}
                  </b>
                </span>
                <button className="button" onClick={closeNewBoard}>
                  Cancel
                </button>
                <button
                  className="button primary"
                  disabled={busy || state.status !== "online"}
                  onClick={create}
                >
                  {busy ? "Creating…" : "Create board"}
                  <ArrowRight size={16} />
                </button>
              </div>
            </>
          )}
        </Modal>
      )}
      {edit && (
        <Modal title="Board details" onClose={() => setEdit(null)}>
          <label className="field">
            Board workspace
            <select
              value={moveWorkspace}
              onChange={(e) => setMoveWorkspace(e.target.value)}
            >
              <option value="">Personal</option>
              {state.workspaces.map((w) => (
                <option value={w.id} key={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </label>
          {moveWorkspace !== edit.workspaceId && (
            <p role="status">
              Moving this board resets its existing shares and guest
              invitations. Share it again with the intended members after
              moving.
            </p>
          )}
          <label className="field">
            Board name
            <input value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className="field">
            Folder
            <input
              list="folder-list"
              placeholder="No folder"
              value={folder}
              onChange={(e) => setFolder(e.target.value)}
            />
            <datalist id="folder-list">
              {folders.map((f) => (
                <option key={f}>{f}</option>
              ))}
            </datalist>
          </label>
          <div className="modal-footer">
            <button
              className="button primary"
              disabled={busy || !title.trim()}
              onClick={() =>
                run(async () => {
                  if (moveWorkspace !== edit.workspaceId)
                    await actions.moveBoardWorkspace(edit.id, moveWorkspace);
                  await actions.updateBoard(
                    edit.id,
                    title.trim(),
                    folder.trim(),
                  );
                  setEdit(null);
                })
              }
            >
              Save changes
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
/** A dashed placeholder card that starts something new. */
/** A small blank board with a pen stroke that draws itself on hover. */
function NewBoardGlyph() {
  return (
    <svg
      className="new-board-glyph"
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
    >
      <rect x="2" y="3" width="16" height="14" rx="3.5" />
      <path
        className="stroke"
        d="M5.5 12.2c1.6-3.4 3-3.6 3.8-1.5.7 1.8 2 1.9 4.9-3"
      />
    </svg>
  );
}
function NewCard({
  index,
  icon,
  title,
  hint,
  disabled,
  onClick,
}: {
  index: number;
  icon: React.ReactNode;
  title: string;
  hint: string;
  disabled?: boolean;
  onClick(): void;
}) {
  return (
    <button
      className="new-card"
      style={{ "--i": Math.min(index, 12) } as React.CSSProperties}
      disabled={disabled}
      onClick={onClick}
    >
      <span className="new-card-art" aria-hidden="true">
        <span className="new-card-icon">{icon}</span>
      </span>
      <span className="new-card-info">
        <strong>{title}</strong>
        <small>{hint}</small>
      </span>
    </button>
  );
}
function TemplateCard({
  name,
  description,
  shapes,
  seed,
  index,
  disabled,
  onUse,
}: {
  name: string;
  description: string;
  shapes: ThumbScene | null;
  seed: string;
  index: number;
  disabled: boolean;
  onUse(): void;
}) {
  return (
    <article
      className="board-card template-card"
      style={{ "--i": Math.min(index, 12) } as React.CSSProperties}
    >
      <button
        className="board-preview"
        disabled={disabled}
        onClick={onUse}
        aria-label={`Create a board from ${name}`}
      >
        <BoardThumbnail
          scene={shapes}
          seed={seed}
          remember={!templates.some((t) => t.id === seed)}
        />
      </button>
      <div className="board-card-info">
        <button className="board-name" disabled={disabled} onClick={onUse}>
          {name}
        </button>
        <div className="board-meta">
          <span>{description}</span>
        </div>
      </div>
    </article>
  );
}
function serverLabel(endpoint: string) {
  try {
    return new URL(endpoint).host || "Connected";
  } catch {
    return endpoint || "Connected";
  }
}
/** The workspace's home: recent boards, folders, people and what changed. */
function OverviewPanel({
  icon,
  title,
  count,
  action,
  className = "",
  children,
}: {
  icon: React.ReactNode;
  title: string;
  count?: number;
  action?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <section className={`overview-panel ${className}`}>
      <header>
        <span className="overview-panel-icon" aria-hidden="true">
          {icon}
        </span>
        <h2>{title}</h2>
        {count !== undefined && count > 0 && (
          <span className="overview-panel-count">{count}</span>
        )}
        {action}
      </header>
      <div className="overview-panel-body">{children}</div>
    </section>
  );
}
function OverviewEmpty({
  title,
  line,
  action,
  skeleton,
}: {
  title: string;
  line: string;
  action?: React.ReactNode;
  /** Draws outline rows of what the list will hold behind the message. */
  skeleton?: "people" | "folders";
}) {
  const message = (
    <div className="overview-empty-state">
      <strong>{title}</strong>
      <span>{line}</span>
      {action}
    </div>
  );
  if (!skeleton) return message;
  return (
    <div className={`overview-skeleton is-${skeleton}`}>
      <div className="overview-skeleton-rows" aria-hidden="true">
        {[64, 48, 56].map((w, i) => (
          <div className="overview-skeleton-row" key={i}>
            <i className="overview-skeleton-mark" />
            <i className="overview-skeleton-line" style={{ width: `${w}%` }} />
            <i className="overview-skeleton-tag" />
          </div>
        ))}
      </div>
      {message}
    </div>
  );
}
function WorkspaceOverview({
  boards,
  folders,
  members,
  activity,
  thumbs,
  canCreate,
  teamWorkspace,
  onBoard,
  onFolder,
  onAll,
  onNewBoard,
  onNewFolder,
  onImport,
  onInvite,
}: {
  boards: Board[];
  folders: string[];
  members: DomainState["members"];
  activity: DomainState["activity"];
  thumbs: Map<string, ThumbScene | null>;
  canCreate: boolean;
  teamWorkspace: boolean;
  onBoard(board: Board): void;
  onFolder(name: string): void;
  onAll(): void;
  onNewBoard(): void;
  onNewFolder(): void;
  onImport(): void;
  onInvite(): void;
}) {
  const recent = [...boards]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 4);
  const byId = new Map(boards.map((b) => [b.id, b]));
  const events = activity
    .filter((a) => byId.has(a.boardId))
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 8);
  return (
    <div className="overview">
      {canCreate && (
        <div className="new-strip overview-actions">
          <NewCard
            index={0}
            icon={<NewBoardGlyph />}
            title="Create board"
            hint="Blank, or from a template"
            onClick={onNewBoard}
          />
          <NewCard
            index={1}
            icon={<FolderPlus size={18} />}
            title="New folder"
            hint="Group boards together"
            onClick={onNewFolder}
          />
          <NewCard
            index={2}
            icon={<FileInput size={18} />}
            title="Import a file"
            hint=".excalidraw or .json"
            onClick={onImport}
          />
          <NewCard
            index={3}
            icon={<UserPlus size={18} />}
            title="Invite someone"
            hint={
              teamWorkspace
                ? "Add a teammate to this workspace"
                : "Start a team workspace to invite people"
            }
            onClick={onInvite}
          />
        </div>
      )}
      <section className="overview-section">
        <header>
          <h2>Recent boards</h2>
          {boards.length > 0 && (
            <span className="overview-panel-count">{boards.length}</span>
          )}
          {boards.length > 0 && (
            <button className="overview-panel-link" onClick={onAll}>
              See all <ArrowRight size={15} />
            </button>
          )}
        </header>
        {recent.length ? (
          <div className="overview-recent">
            {recent.map((b, i) => (
              <button
                key={b.id}
                className="overview-board"
                style={{ "--i": i } as React.CSSProperties}
                onClick={() => onBoard(b)}
              >
                <span className="overview-thumb">
                  <BoardThumbnail scene={thumbs.get(b.id)} seed={b.id} />
                </span>
                <strong>{b.title || "Untitled board"}</strong>
                <small>
                  {b.folder ? `${b.folder} · ` : ""}Edited{" "}
                  {relativeDate(b.updatedAt)}
                </small>
              </button>
            ))}
          </div>
        ) : (
          <OverviewEmpty
            title="No boards yet"
            line="Boards you make in this workspace will show up here."
            action={
              canCreate && (
                <button className="button primary" onClick={onNewBoard}>
                  Create board
                </button>
              )
            }
          />
        )}
      </section>
      <OverviewPanel
        icon={<Folder size={16} />}
        title="Folders"
        count={folders.length}
      >
        {folders.length ? (
          <ul className="overview-list">
            {folders.map((f) => {
              const n = boards.filter((b) => b.folder === f).length;
              return (
                <li key={f}>
                  <button onClick={() => onFolder(f)}>
                    <span className="overview-folder-icon">
                      <Folder size={16} />
                    </span>
                    <span>{f}</span>
                    <small>
                      {n} {n === 1 ? "board" : "boards"}
                    </small>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <OverviewEmpty
            skeleton="folders"
            title="No folders yet"
            line="Folders keep related boards together."
            action={
              canCreate && (
                <button className="button" onClick={onNewFolder}>
                  New folder
                </button>
              )
            }
          />
        )}
      </OverviewPanel>
      <OverviewPanel
        icon={<Users size={16} />}
        title="People"
        count={members.length}
      >
        {members.length ? (
          <ul className="overview-list">
            {members.map((m) => (
              <li key={m.id}>
                <span className="overview-person">
                  <span className="avatar">{initial(m.name)}</span>
                  <span>{m.name || "Unnamed"}</span>
                  <small>{m.role}</small>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <OverviewEmpty
            skeleton="people"
            title="Just you for now"
            line={
              teamWorkspace
                ? "Invite teammates to work on boards together."
                : "Personal boards are yours. A team workspace lets you work with others."
            }
            action={
              canCreate && (
                <button className="button" onClick={onInvite}>
                  {teamWorkspace ? "Invite someone" : "Create a team workspace"}
                </button>
              )
            }
          />
        )}
      </OverviewPanel>
      <OverviewPanel
        className="is-wide"
        icon={<HistoryIcon size={16} />}
        title="Activity"
      >
        {events.length ? (
          <ol className="overview-activity">
            {events.map((a) => (
              <li key={a.id}>
                <span className="avatar">{initial(a.actorName)}</span>
                <span>
                  <strong>{a.actorName}</strong>{" "}
                  {a.kind.replaceAll("_", " ").toLowerCase()}{" "}
                  <button
                    className="link-button"
                    onClick={() => onBoard(byId.get(a.boardId)!)}
                  >
                    {byId.get(a.boardId)?.title || "Untitled board"}
                  </button>
                </span>
                <time>{relativeDate(a.createdAt)}</time>
              </li>
            ))}
          </ol>
        ) : (
          <OverviewEmpty
            title="Nothing has happened yet"
            line="Edits, comments and checkpoints across this workspace appear here."
          />
        )}
      </OverviewPanel>
    </div>
  );
}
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
function InstanceInviteDialog({
  invitation,
  state,
  actions,
  onClose,
  onJoined,
}: {
  invitation: NonNullable<ReturnType<typeof readInvitation>>;
  state: ReturnType<typeof useCanvas>["state"];
  actions: ReturnType<typeof useCanvas>["actions"];
  onClose: () => void;
  onJoined: () => void;
}) {
  const { invite } = invitation;
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(invitation.error);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Canvas invitation" onClose={() => !busy && onClose()}>
      {invite && (
        <>
          <p>
            {invite.kind === "organization"
              ? "View all active boards on "
              : invite.kind === "admin"
                ? "Become an administrator of "
                : `Join a ${invite.kind} on `}
            <strong>{invite.origin}</strong>.
            {invite.kind === "admin" &&
              " The link works once; administrators manage accounts, workspaces and limits."}
          </p>
          {!state.displayName && (
            <label className="field">
              Your name
              <input
                autoComplete="name"
                maxLength={80}
                value={name}
                disabled={busy}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
          )}
        </>
      )}
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      <div className="modal-footer">
        <button className="button" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        {invite &&
          state.instance?.id === invite.instanceId &&
          state.instance.origin === invite.origin &&
          state.authEnabled && (
            <button
              className="button"
              disabled={busy}
              onClick={() => void run(actions.signIn)}
            >
              Sign in with your team account
            </button>
          )}
        {invite && (
          <button
            className="button primary"
            disabled={busy || (!state.displayName && !name.trim())}
            onClick={() =>
              void run(async () => {
                await actions.joinInstance(invite);
                try {
                  if (!state.displayName) await actions.setName(name.trim());
                } finally {
                  onJoined();
                }
              })
            }
          >
            {busy
              ? "Joining…"
              : invite.kind === "admin"
                ? "Become administrator"
                : `Join ${invite.kind}`}
          </button>
        )}
      </div>
    </Modal>
  );
}

export default App;
