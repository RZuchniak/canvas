import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  Clock3,
  Copy,
  Download,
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
} from "lucide-react";
import { useCanvas } from "./store";
import { templates } from "./templates";
import { BoardEditor } from "./components/BoardEditor";
import { AiBoardDraft } from "./components/AiBoardDraft";
import { CanvasAccount } from "./components/CanvasAccount";
import { OrganizationSharing } from "./components/OrganizationSharing";
import {
  ConnectionDialog,
  InstanceConnectionGuide,
} from "./components/ConnectionDialogs";
import { useCanvasAccount } from "./control-plane";
import { CommandRecovery } from "./components/CommandRecovery";
import { WorkspaceDialog } from "./components/WorkspaceDialog";
import { TextDraftRecovery } from "./components/TextDraftRecovery";
import type { Board } from "./domain";
import { parseInstanceInvite, parseInstanceSetup } from "./instances";
import "./styles.css";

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
  useEffect(() => {
    const prev = document.activeElement as HTMLElement;
    ref.current?.focus();
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeRef.current?.();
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
      className="modal-backdrop"
      onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}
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
              onClick={onClose}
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
export function App() {
  const { state, actions } = useCanvas();
  const account = useCanvasAccount();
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
  useEffect(() => {
    const changed = () => {
      setInvitation(readInvitation());
      setInstanceSetup(parseInstanceSetup(location.hash));
    };
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, []);
  const [settings, setSettings] = useState(false);
  const showConnectionGuide = !!instanceSetup || connectionGuideOpen;
  const openConnectionGuide = () => {
    setConnectionGuideOpen(true);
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
  const [organizationSharing, setOrganizationSharing] = useState(false);
  const [newBoard, setNewBoard] = useState(false);
  const [createWithAi, setCreateWithAi] = useState(false);
  const [tab, setTab] = useState("All boards");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("updated");
  const [menu, setMenu] = useState<string | null>(null);
  const [edit, setEdit] = useState<Board | null>(null);
  const [title, setTitle] = useState("");
  const [folder, setFolder] = useState("");
  const [moveWorkspace, setMoveWorkspace] = useState("");
  const [template, setTemplate] = useState("blank");
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState("");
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
  const board = state.boards.find((b) => b.id === state.selectedBoardId);
  const showLanding =
    !board && (!state.displayName || state.status !== "online");
  const organizationScope =
    state.organizationMember && !state.selectedWorkspaceId;
  const canCreateBoards =
    state.status === "online" && !!state.admission?.admitted;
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
        (!tab.startsWith("folder:") || b.folder === tab.slice(7)) &&
        b.title.toLowerCase().includes(query.toLowerCase()),
    )
    .sort((a, b) =>
      sort === "title"
        ? a.title.localeCompare(b.title)
        : b.updatedAt - a.updatedAt,
    );
  const create = () =>
    run(async () => {
      const custom = state.boards.find((b) => b.id === template);
      const id = custom
        ? await actions.duplicateBoard(custom.id)
        : await actions.createBoard(
            title.trim() || "Untitled board",
            templates.find((t) => t.id === template)?.elements(),
          );
      if (custom)
        await actions.updateBoard(id, title.trim() || custom.title, "");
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
              <aside className="sidebar">
                <a
                  className="brand"
                  href="#"
                  onClick={(e) => {
                    e.preventDefault();
                    setTab("All boards");
                  }}
                >
                  <span className="brand-mark">
                    <i />
                    <i />
                    <i />
                  </span>
                  canvas<span className="brand-dot">.</span>
                </a>
                <button
                  className="workspace-switch"
                  aria-label="Manage workspaces and members"
                  onClick={() => setWorkspaceSettings(true)}
                >
                  <span className="workspace-avatar">
                    {initial(state.displayName)}
                  </span>
                  <span>
                    {currentWorkspace?.name ||
                      (organizationScope
                        ? "Organization boards"
                        : "Personal workspace")}
                    {currentWorkspace && <small>Team workspace</small>}
                  </span>
                  <ChevronDown size={15} />
                </button>
                <nav aria-label="Workspace">
                  <button
                    className={
                      tab === "All boards" ? "nav-item active" : "nav-item"
                    }
                    aria-current={tab === "All boards" ? "page" : undefined}
                    onClick={() => setTab("All boards")}
                  >
                    <Grid2X2 size={19} />
                    All boards
                  </button>
                  <button
                    className={
                      tab === "Favorites" ? "nav-item active" : "nav-item"
                    }
                    aria-current={tab === "Favorites" ? "page" : undefined}
                    onClick={() => setTab("Favorites")}
                  >
                    <Star size={19} />
                    Favorites
                  </button>
                  <button
                    className={
                      tab === "Templates" ? "nav-item active" : "nav-item"
                    }
                    aria-current={tab === "Templates" ? "page" : undefined}
                    onClick={() => {
                      setTab("Templates");
                      setNewBoard(true);
                    }}
                    disabled={!canCreateBoards}
                  >
                    <LayoutTemplate size={19} />
                    Templates
                  </button>
                  <div className="nav-heading">Folders</div>
                  <button
                    className="nav-item"
                    onClick={() => setWorkspaceSettings(true)}
                  >
                    <Plus size={18} />
                    Manage folders
                  </button>
                  {folders.map((f) => (
                    <button
                      key={f}
                      className={
                        tab === `folder:${f}` ? "nav-item active" : "nav-item"
                      }
                      aria-current={tab === `folder:${f}` ? "page" : undefined}
                      onClick={() => setTab(`folder:${f}`)}
                    >
                      <Folder size={18} />
                      {f}
                    </button>
                  ))}
                  <button
                    className={
                      tab === "Trash"
                        ? "nav-item active trash-nav"
                        : "nav-item trash-nav"
                    }
                    aria-current={tab === "Trash" ? "page" : undefined}
                    onClick={() => setTab("Trash")}
                  >
                    <Trash2 size={18} />
                    Trash
                  </button>
                </nav>
                <div className="sidebar-bottom">
                  <button
                    className="profile-row"
                    aria-label="Profile and connection settings"
                    title={state.displayName || undefined}
                    onClick={() => setSettings(true)}
                  >
                    <span className="avatar">{initial(state.displayName)}</span>
                    <span>{state.displayName || "Set up your profile"}</span>
                    <Settings2 size={17} />
                  </button>
                </div>
              </aside>
              <main className="workspace-main">
                <header className="workspace-top">
                  <span className="self-hosted">
                    <i className={`status-dot ${state.status}`} />
                    {state.status === "online"
                      ? "Connected to your server"
                      : state.status}
                  </span>
                  <div className="top-actions">
                    {state.admission?.admin && state.organizationAvailable && (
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
                    <button
                      className="icon-button"
                      aria-label="Connection settings"
                      onClick={() => setSettings(true)}
                    >
                      <Settings2 size={18} />
                    </button>
                  </div>
                </header>
                <div className="dashboard-content">
                  {state.admission && !state.admission.admitted && (
                    <p className="admission-notice" role="status">
                      {state.admission.blocked
                        ? "Your account is disabled. Contact your instance operator."
                        : state.organizationMember
                          ? "Your organization link gives you view access to this server’s boards."
                          : "An invitation is required to create boards."}{" "}
                      <button
                        className="text-button"
                        onClick={() => setWorkspaceSettings(true)}
                      >
                        Redeem a workspace invitation
                      </button>
                    </p>
                  )}
                  <div className="page-title">
                    <div>
                      <h1>
                        {tab === "All boards"
                          ? organizationScope
                            ? "Organization boards"
                            : "All boards"
                          : tab.startsWith("folder:")
                            ? tab.slice(7)
                            : tab}
                      </h1>
                    </div>
                    {canCreateBoards && (
                      <button
                        className="button primary"
                        onClick={() => {
                          setTemplate("blank");
                          setTitle("");
                          setNewBoard(true);
                        }}
                      >
                        <Plus size={18} />
                        Create board
                      </button>
                    )}
                  </div>
                  <section
                    className="boards-section"
                    aria-label="Board collection"
                  >
                    <div className="section-title board-toolbar">
                      <p className="board-count" aria-live="polite">
                        {boards.length}{" "}
                        {boards.length === 1 ? "board" : "boards"}
                      </p>
                      <div className="board-filters">
                        <label className="search-box">
                          <Search size={17} />
                          <input
                            aria-label="Search boards"
                            placeholder="Search boards…"
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                          />
                          {query && (
                            <button
                              aria-label="Clear search"
                              onClick={() => setQuery("")}
                            >
                              <X size={14} />
                            </button>
                          )}
                        </label>
                        <select
                          aria-label="Sort boards"
                          value={sort}
                          onChange={(e) => setSort(e.target.value)}
                        >
                          <option value="updated">Last updated</option>
                          <option value="title">Board name</option>
                        </select>
                        <button
                          className="icon-button"
                          title="Import board archive"
                          aria-label="Import board archive"
                          disabled={!canCreateBoards}
                          onClick={() => fileRef.current?.click()}
                        >
                          <Upload size={18} />
                        </button>
                      </div>
                    </div>
                    {boards.length ? (
                      <div className="board-grid">
                        {boards.map((b, i) => (
                          <article className="board-card" key={b.id}>
                            <button
                              className={`board-preview preview-${i % 4}`}
                              onClick={() =>
                                !b.archived && actions.selectBoard(b.id)
                              }
                              aria-label={`Open ${b.title}`}
                            >
                              <div className="preview-dots" />
                              <div className="preview-notes">
                                <i />
                                <i />
                                <i />
                                <i />
                              </div>
                            </button>
                            <div className="board-card-info">
                              <button
                                className="board-name"
                                onClick={() =>
                                  !b.archived && actions.selectBoard(b.id)
                                }
                              >
                                {b.title}
                              </button>
                              <button
                                className={`icon-button${b.favorite ? " is-favorite" : ""}`}
                                aria-label={
                                  b.favorite
                                    ? "Remove favorite"
                                    : "Add favorite"
                                }
                                onClick={() => actions.toggleFavorite(b.id)}
                              >
                                <Star
                                  size={16}
                                  fill={b.favorite ? "currentColor" : "none"}
                                />
                              </button>
                              <div className="board-meta">
                                <span>{b.role}</span>
                                <span>Edited {relativeDate(b.updatedAt)}</span>
                                {b.folder && <span>{b.folder}</span>}
                              </div>
                              <div className="board-menu-wrap">
                                <button
                                  className="icon-button"
                                  aria-label={`Options for ${b.title}`}
                                  aria-expanded={menu === b.id}
                                  onClick={() =>
                                    setMenu(menu === b.id ? null : b.id)
                                  }
                                >
                                  <MoreHorizontal size={19} />
                                </button>
                                {menu === b.id && (
                                  <div className="dropdown">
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
                                            run(() => actions.exportBoard(b.id))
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
                                  </div>
                                )}
                              </div>
                            </div>
                          </article>
                        ))}
                      </div>
                    ) : (
                      <div className="empty-state">
                        <div className="empty-icon">
                          {tab === "Trash" ? (
                            <Trash2 size={28} />
                          ) : query ? (
                            <Search size={28} />
                          ) : (
                            <Grid2X2 size={28} />
                          )}
                        </div>
                        <h3>
                          {query
                            ? "No boards found"
                            : tab === "Trash"
                              ? "Trash is empty"
                              : tab === "Favorites"
                                ? "No favorites yet"
                                : "No boards yet"}
                        </h3>
                        <p>
                          {query
                            ? "Try another board name."
                            : tab === "Favorites"
                              ? "Star a board to find it here."
                              : tab === "Trash"
                                ? "Boards you archive will appear here."
                                : "Create a board or choose a template to get started."}
                        </p>
                        {!query && tab === "All boards" && canCreateBoards && (
                          <button
                            className="button primary"
                            disabled={state.status !== "online"}
                            onClick={() => setNewBoard(true)}
                          >
                            <Plus size={17} />
                            Create your first board
                          </button>
                        )}
                      </div>
                    )}
                  </section>
                  {tab === "All boards" && canCreateBoards && (
                    <section
                      className="starter-section"
                      aria-labelledby="starter-templates-title"
                    >
                      <div className="section-title">
                        <h2 id="starter-templates-title">Starter templates</h2>
                        <button
                          className="text-button"
                          onClick={() => setNewBoard(true)}
                        >
                          Explore templates <ArrowRight size={16} />
                        </button>
                      </div>
                      <div className="template-grid">
                        {templates.slice(1).map((t, i) => (
                          <button
                            className="template-card"
                            key={t.id}
                            onClick={() => {
                              setTemplate(t.id);
                              setTitle(t.name);
                              setNewBoard(true);
                            }}
                          >
                            <div
                              className={`template-art art-${i}`}
                              style={{ background: t.color }}
                              aria-hidden="true"
                            >
                              <div className="mini-board">
                                <b />
                                <div>
                                  {[0, 1, 2].map((n) => (
                                    <span key={n}>
                                      <i />
                                      <i />
                                      <i />
                                    </span>
                                  ))}
                                </div>
                              </div>
                            </div>
                            <strong>{t.name}</strong>
                            <span>{t.description}</span>
                          </button>
                        ))}
                      </div>
                    </section>
                  )}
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
      <TextDraftRecovery state={state} />
      {(state.error || localError) && (
        <div className="error-toast" role="alert">
          <span>{localError || state.error}</span>
          <button
            className="icon-button"
            aria-label="Dismiss error"
            onClick={() => {
              setLocalError("");
              actions.clearError();
            }}
          >
            <X size={17} />
          </button>
        </div>
      )}
      {(showLanding ||
        (!invitation && !showAccount && !showConnectionGuide && settings)) && (
        <ConnectionDialog
          state={state}
          actions={actions}
          settings={settings && !showLanding}
          landing={showLanding}
          behindDialog={!!invitation || showAccount || showConnectionGuide}
          onInvitation={showLanding ? openInvitation : undefined}
          onGuide={openConnectionGuide}
          onAccount={
            account.capability ? () => setAccountOpen("account") : undefined
          }
          onClose={() => setSettings(false)}
        />
      )}
      {!invitation && showConnectionGuide && (
        <InstanceConnectionGuide
          key={
            instanceSetup
              ? `${instanceSetup.origin}|${instanceSetup.id}`
              : "manual"
          }
          setup={instanceSetup}
          connect={actions.connectInstance}
          onConnected={() => {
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
          title={
            createWithAi ? "Create with AI" : "Make space for something good"
          }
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
              <p className="muted">
                Choose a starting point. Make it your own.
              </p>
              <label className="field">
                Board name
                <input
                  autoFocus
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Untitled board"
                />
              </label>
              <div className="template-options">
                {account.capability?.ai && state.admission?.admitted && (
                  <button
                    type="button"
                    className="template-option"
                    disabled={busy || state.status !== "online"}
                    onClick={() => {
                      setCreateWithAi(true);
                      if (!account.profile) setAccountOpen("ai");
                    }}
                  >
                    <span style={{ background: "#e5e9fc" }}>
                      <Sparkles size={20} />
                    </span>
                    <strong>Create with AI</strong>
                  </button>
                )}
                {templates.map((t) => (
                  <button
                    key={t.id}
                    className={
                      template === t.id
                        ? "template-option selected"
                        : "template-option"
                    }
                    onClick={() => {
                      setTemplate(t.id);
                      if (!title) setTitle(t.id === "blank" ? "" : t.name);
                    }}
                  >
                    <span style={{ background: t.color }}>
                      <LayoutTemplate size={20} />
                    </span>
                    <strong>{t.name}</strong>
                    {template === t.id && <Check size={16} />}
                  </button>
                ))}
                {state.boards
                  .filter((b) => b.folder === "Templates" && !b.archived)
                  .map((b) => (
                    <button
                      className={
                        template === b.id
                          ? "template-option selected"
                          : "template-option"
                      }
                      key={b.id}
                      onClick={() => setTemplate(b.id)}
                    >
                      <LayoutTemplate size={20} />
                      <strong>{b.title}</strong>
                      <small>Workspace template</small>
                    </button>
                  ))}
              </div>
              <div className="modal-footer">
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
              : `Join a ${invite.kind} on `}
            <strong>{invite.origin}</strong>.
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
            {busy ? "Joining…" : `Join ${invite.kind}`}
          </button>
        )}
      </div>
    </Modal>
  );
}

export default App;
