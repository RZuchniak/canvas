import { createPortal } from "react-dom";
import { useLinger } from "./Popover";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ChevronRight,
  Folder,
  FolderOpen,
  MoreHorizontal,
  Pencil,
  Plus,
  Shapes,
  Star,
  Trash2,
  ArrowUpRight,
  LayoutGrid,
} from "lucide-react";
import type { Board, CanvasActions, CanvasState } from "../domain";

const OPEN_KEY = "canvas.sidebar.open.v1";
function loadOpen(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(OPEN_KEY) || "{}");
  } catch {
    return {};
  }
}

/** One board as a small row in the sidebar. A click opens it. */
function BoardRow({
  board,
  depth = 0,
  icon,
  onOpen,
}: {
  board: Board;
  depth?: number;
  icon?: "star";
  onOpen(board: Board): void;
}) {
  return (
    <button
      className="nav-item nav-board"
      style={depth ? { paddingLeft: 8 + depth * 18 } : undefined}
      title={board.title}
      onClick={() => onOpen(board)}
    >
      {icon === "star" ? (
        <Star size={16} className="nav-star" />
      ) : (
        <Shapes size={16} />
      )}
      <span className="nav-label">{board.title || "Untitled board"}</span>
      <ArrowUpRight size={15} className="nav-open-hint" aria-hidden="true" />
    </button>
  );
}

/**
 * The Starred list. A board that gets starred slides in, and one that gets
 * unstarred slides out, instead of the list jumping.
 */
function StarredList({
  boards,
  onOpen,
}: {
  boards: Board[];
  onOpen(board: Board): void;
}) {
  type Row = { board: Board; fresh: boolean; leaving: boolean };
  const mounted = useRef(false);
  const [rows, setRows] = useState<Row[]>(() =>
    boards.map((board) => ({ board, fresh: false, leaving: false })),
  );
  const ids = boards.map((b) => b.id).join(",");
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    setRows((prev) => {
      const keep = new Set(boards.map((b) => b.id));
      const next: Row[] = boards.map((board) => {
        const old = prev.find((r) => r.board.id === board.id);
        return old && !old.leaving
          ? { ...old, board }
          : { board, fresh: true, leaving: false };
      });
      prev.forEach((r, i) => {
        if (!keep.has(r.board.id))
          next.splice(Math.min(i, next.length), 0, { ...r, leaving: true });
      });
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids, boards]);
  useEffect(() => {
    if (!rows.some((r) => r.leaving)) return;
    const t = setTimeout(
      () => setRows((list) => list.filter((r) => !r.leaving)),
      320,
    );
    return () => clearTimeout(t);
  }, [rows]);
  const empty = !rows.some((r) => !r.leaving);
  return (
    <div className="nav-group">
      {rows.map((r) => (
        <div
          key={r.board.id}
          className={`star-row${r.fresh ? " is-new" : ""}${r.leaving ? " is-leaving" : ""}`}
          inert={r.leaving || undefined}
        >
          <div>
            <BoardRow board={r.board} icon="star" onOpen={onOpen} />
          </div>
        </div>
      ))}
      {empty && (
        <p className="nav-hint star-hint">Star a board to keep it here.</p>
      )}
    </div>
  );
}

/** Rows that slide open and closed; the rows stay mounted so closing animates. */
function Fold({
  open,
  nested = false,
  children,
}: {
  open: boolean;
  nested?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={`nav-fold-body${open ? " is-open" : ""}`}
      inert={!open || undefined}
      aria-hidden={!open || undefined}
    >
      <div className={nested ? "nav-children" : "nav-group"}>{children}</div>
    </div>
  );
}

/** A section heading that can fold its rows away, Notion style. */
function SectionHeading({
  label,
  open,
  onToggle,
  action,
}: {
  label: string;
  open: boolean;
  onToggle(): void;
  action?: ReactNode;
}) {
  return (
    <div className="nav-heading">
      <button
        className="nav-heading-toggle"
        aria-expanded={open}
        onClick={onToggle}
      >
        {label}
        <ChevronRight size={13} className="nav-heading-chevron" />
      </button>
      {action}
    </div>
  );
}

const ALL_OPEN_KEY = "canvas.sidebar.allboards.open";

/** "All boards", which opens in place to show the most recent boards. */
export function AllBoardsRow({
  active,
  onSelect,
  boards,
  onOpenBoard,
}: {
  active: boolean;
  onSelect(): void;
  boards: Board[];
  onOpenBoard(board: Board): void;
}) {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(ALL_OPEN_KEY) === "1";
    } catch {
      return false;
    }
  });
  const flip = () => {
    setOpen(!open);
    try {
      localStorage.setItem(ALL_OPEN_KEY, open ? "0" : "1");
    } catch {
      // Private mode: the fold just won't be remembered.
    }
  };
  const shown = [...boards]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 8);
  return (
    <div>
      <div className="nav-row">
        <button
          className="nav-fold"
          aria-label={open ? "Hide boards" : "Show boards"}
          aria-expanded={open}
          onClick={flip}
        >
          <LayoutGrid size={17} />
          <ChevronRight size={14} className="nav-fold-chevron" />
        </button>
        <button
          className={active ? "nav-item active" : "nav-item"}
          aria-current={active ? "page" : undefined}
          onClick={onSelect}
        >
          <span className="nav-label">Boards</span>
          {boards.length > 0 && (
            <span className="nav-count">{boards.length}</span>
          )}
        </button>
      </div>
      <Fold open={open} nested>
        {shown.length ? (
          shown.map((b) => (
            <BoardRow key={b.id} board={b} depth={1} onOpen={onOpenBoard} />
          ))
        ) : (
          <p className="nav-hint nested">No boards yet</p>
        )}
        {boards.length > shown.length && (
          <button className="nav-item nav-more" onClick={onSelect}>
            <span className="nav-label">See all {boards.length} boards</span>
          </button>
        )}
      </Fold>
    </div>
  );
}

// The sidebar's lists: favourite boards, recently edited boards and folders
// that open in place to show their boards. The + beside Folders adds one, and
// each folder's own menu renames or removes it, so there's no separate dialog.
export function SidebarFolders({
  state,
  actions,
  folders,
  boards,
  tab,
  setTab,
  canEdit,
  onOpenBoard,
  addRequest = 0,
}: {
  state: CanvasState;
  actions: CanvasActions;
  folders: string[];
  /** This workspace's boards that aren't in the trash. */
  boards: Board[];
  tab: string;
  setTab(tab: string): void;
  canEdit: boolean;
  onOpenBoard(board: Board): void;
  /** Bumped from elsewhere (the overview's New folder) to start a new folder. */
  addRequest?: number;
}) {
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menu, setMenu] = useState<{
    folder: string;
    top: number;
    left: number;
  } | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [open, setOpen] = useState<Record<string, boolean>>(loadOpen);
  const menuRef = useRef<HTMLDivElement>(null);
  const records = state.folders.filter(
    (f) => f.workspaceId === state.selectedWorkspaceId,
  );
  const isOpen = (key: string, fallback = false) => open[key] ?? fallback;
  const toggle = (key: string, fallback = false) => {
    const next = { ...open, [key]: !isOpen(key, fallback) };
    setOpen(next);
    try {
      localStorage.setItem(OPEN_KEY, JSON.stringify(next));
    } catch {
      // Private mode: folding just won't be remembered.
    }
  };
  useEffect(() => {
    if (!menu) return;
    const away = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(null);
    };
    const close = () => setMenu(null);
    document.addEventListener("pointerdown", away);
    window.addEventListener("resize", close);
    document.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("pointerdown", away);
      window.removeEventListener("resize", close);
      document.removeEventListener("scroll", close, true);
    };
  }, [menu]);
  const run = (fn: () => Promise<unknown>, done: () => void) => {
    setError("");
    fn()
      .then(done)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  };
  useEffect(() => {
    if (!addRequest || !canEdit) return;
    setRenaming(null);
    setName("");
    setAdding(true);
    if (!isOpen("folders", true)) toggle("folders", true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addRequest]);
  // The folder just made slides from the name field into its place in the
  // alphabetical list, then flashes once.
  const [justMade, setJustMade] = useState("");
  const [pending, setPending] = useState("");
  const addForm = useRef<HTMLFormElement>(null);
  const folderList = useRef<HTMLSpanElement>(null);
  const slide = useRef<Map<string, number> | null>(null);
  useLayoutEffect(() => {
    const before = slide.current;
    if (!justMade || !before || !folderList.current) return;
    slide.current = null;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    folderList.current
      .querySelectorAll<HTMLElement>("[data-folder]")
      .forEach((el) => {
        const from = before.get(el.dataset.folder!);
        if (from === undefined) return;
        const dy = from - el.getBoundingClientRect().top;
        if (Math.abs(dy) < 1) return;
        el.animate(
          [{ transform: `translateY(${dy}px)` }, { transform: "none" }],
          { duration: 380, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
        );
      });
  }, [justMade]);
  useEffect(() => {
    if (!justMade) return;
    const t = setTimeout(() => setJustMade(""), 1400);
    return () => clearTimeout(t);
  }, [justMade]);
  const finishAdd = () => {
    setAdding(false);
    setName("");
  };
  const byRecent = [...boards].sort((a, b) => b.updatedAt - a.updatedAt);
  const favourites = byRecent.filter((b) => b.favorite).slice(0, 6);
  const recent = byRecent.filter((b) => b.folder !== "Templates").slice(0, 5);
  const [menuView, menuLeaving] = useLinger(menu, null);
  const menuRecord =
    menuView && records.find((r) => r.name === menuView.folder);
  return (
    <>
      <SectionHeading
        label="Starred"
        open={isOpen("favorites", true)}
        onToggle={() => toggle("favorites", true)}
      />
      <Fold open={isOpen("favorites", true)}>
        <StarredList boards={favourites} onOpen={onOpenBoard} />
      </Fold>

      {recent.length > 0 && (
        <>
          <SectionHeading
            label="Recent"
            open={isOpen("recent", true)}
            onToggle={() => toggle("recent", true)}
          />
          <Fold open={isOpen("recent", true)}>
            {recent.map((b) => (
              <BoardRow key={b.id} board={b} onOpen={onOpenBoard} />
            ))}
          </Fold>
        </>
      )}

      <SectionHeading
        label="Folders"
        open={isOpen("folders", true)}
        onToggle={() => toggle("folders", true)}
        action={
          canEdit && (
            <button
              className="nav-heading-action"
              aria-label="New folder"
              data-tip="New folder"
              onClick={() => {
                setRenaming(null);
                setName("");
                setAdding(true);
                if (!isOpen("folders", true)) toggle("folders", true);
              }}
            >
              <Plus size={15} />
            </button>
          )
        }
      />
      <Fold open={isOpen("folders", true)}>
        <span ref={folderList} className="nav-folder-list">
          {adding && (
            <form
              ref={addForm}
              className="nav-inline-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (!name.trim()) return finishAdd();
                const made = name.trim();
                // Note where everything is now, so the new folder can slide
                // from the field into its alphabetical place.
                const before = new Map<string, number>();
                folderList.current
                  ?.querySelectorAll<HTMLElement>("[data-folder]")
                  .forEach((el) =>
                    before.set(
                      el.dataset.folder!,
                      el.getBoundingClientRect().top,
                    ),
                  );
                if (addForm.current)
                  before.set(made, addForm.current.getBoundingClientRect().top);
                slide.current = before;
                setPending(made);
                run(
                  () => actions.createFolder(made),
                  () => {
                    finishAdd();
                    setPending("");
                    setJustMade(made);
                  },
                );
              }}
            >
              <Folder size={16} />
              <input
                autoFocus
                aria-label="New folder name"
                placeholder="Folder name"
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.target.value)}
                onBlur={() => !name.trim() && finishAdd()}
                onKeyDown={(e) => e.key === "Escape" && finishAdd()}
              />
            </form>
          )}
          {!folders.length && !adding && (
            <p className="nav-hint">
              {canEdit ? "Use + to make your first folder." : "No folders yet."}
            </p>
          )}
          {folders.map((f) => {
            const record = records.find((r) => r.name === f);
            const key = `folder:${f}`;
            const expanded = isOpen(key);
            const inside = byRecent.filter((b) => b.folder === f);
            if (renaming === f && record)
              return (
                <form
                  key={f}
                  className="nav-inline-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const next = name.trim();
                    if (!next || next === f) return setRenaming(null);
                    run(
                      () => actions.updateFolder(record.id, next, false),
                      () => {
                        setRenaming(null);
                        if (tab === key) setTab(`folder:${next}`);
                      },
                    );
                  }}
                >
                  <Folder size={16} />
                  <input
                    autoFocus
                    aria-label={`New name for ${f}`}
                    maxLength={100}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    onBlur={() => setRenaming(null)}
                    onKeyDown={(e) => e.key === "Escape" && setRenaming(null)}
                  />
                </form>
              );
            return (
              <div key={f} data-folder={f} hidden={adding && pending === f}>
                <div
                  className={`nav-row${justMade === f ? " is-just-made" : ""}`}
                >
                  <button
                    className="nav-fold"
                    aria-label={expanded ? `Collapse ${f}` : `Expand ${f}`}
                    aria-expanded={expanded}
                    onClick={() => toggle(key)}
                  >
                    {expanded ? <FolderOpen size={16} /> : <Folder size={16} />}
                    <ChevronRight size={14} className="nav-fold-chevron" />
                  </button>
                  <button
                    className={tab === key ? "nav-item active" : "nav-item"}
                    aria-current={tab === key ? "page" : undefined}
                    onClick={() => {
                      setTab(key);
                      if (!expanded) toggle(key);
                    }}
                  >
                    <span className="nav-label">{f}</span>
                  </button>
                  {canEdit && record && (
                    <button
                      className="nav-row-action"
                      aria-label={`Options for ${f}`}
                      aria-expanded={menu?.folder === f}
                      onClick={(e) => {
                        if (menu?.folder === f) return setMenu(null);
                        const r = e.currentTarget.getBoundingClientRect();
                        setMenu({ folder: f, top: r.bottom + 4, left: r.left });
                      }}
                    >
                      <MoreHorizontal size={16} />
                    </button>
                  )}
                </div>
                <Fold open={expanded} nested>
                  {inside.length ? (
                    inside.map((b) => (
                      <BoardRow
                        key={b.id}
                        board={b}
                        depth={1}
                        onOpen={onOpenBoard}
                      />
                    ))
                  ) : (
                    <p className="nav-hint nested">No boards inside</p>
                  )}
                </Fold>
              </div>
            );
          })}
        </span>
      </Fold>
      {error && <p className="nav-error">{error}</p>}
      {menuView &&
        menuRecord &&
        createPortal(
          <div
            ref={menuRef}
            className={`dropdown nav-floating-menu ${menuLeaving ? "is-leaving" : ""}`}
            role="menu"
            style={{ top: menuView.top, left: menuView.left }}
          >
            <button
              role="menuitem"
              onClick={() => {
                const f = menuView.folder;
                setMenu(null);
                setAdding(false);
                setName(f);
                setRenaming(f);
              }}
            >
              <Pencil size={15} />
              Rename
            </button>
            <button
              role="menuitem"
              className="danger-text"
              onClick={() => {
                const f = menuView.folder;
                run(
                  () => actions.updateFolder(menuRecord.id, "", true),
                  () => {
                    setMenu(null);
                    if (tab === `folder:${f}`) setTab("All boards");
                  },
                );
              }}
            >
              <Trash2 size={15} />
              Remove folder
            </button>
          </div>,
          document.body,
        )}
    </>
  );
}
