import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownAZ,
  Clock3,
  Folder,
  LayoutTemplate,
  Search,
  Star,
  Trash2,
  X,
} from "lucide-react";
import type { Board } from "../domain";
import type { BoardTemplate } from "../templates";
import { WorkspaceAvatar } from "./WorkspaceSwitcher";

type Result =
  | { kind: "board"; board: Board; workspace: string }
  | { kind: "template"; id: string; name: string; description: string }
  | { kind: "folder"; name: string }
  | { kind: "workspace"; id: string; name: string };

const GROUPS: Array<[Result["kind"], string]> = [
  ["board", "Boards"],
  ["template", "Templates"],
  ["folder", "Folders"],
  ["workspace", "Workspaces"],
];

// Boards picked from search, newest first, so an empty search can offer
// them again. Only ids are kept, in this browser.
const RECENT_KEY = "canvas.search.recent";
function readRecent(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
    return Array.isArray(list) ? list.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}
function remember(id: string) {
  try {
    localStorage.setItem(
      RECENT_KEY,
      JSON.stringify([id, ...readRecent().filter((x) => x !== id)].slice(0, 8)),
    );
  } catch {
    /* Private browsing: nothing to remember. */
  }
}

function matches(text: string, words: string[]) {
  const value = text.toLowerCase();
  return words.every((w) => value.includes(w));
}

// One search box for everything: boards in every workspace, templates,
// folders and workspaces. Ctrl+K or Cmd+K jumps to it.
export function GlobalSearch({
  boards,
  templates,
  folders,
  workspaces,
  homeName,
  homeSeed = "",
  onBoard,
  onTemplate,
  onFolder,
  onWorkspace,
  sort,
  onSort,
}: {
  boards: Board[];
  templates: Array<Pick<BoardTemplate, "id" | "name" | "description">>;
  folders: string[];
  workspaces: Array<{ id: string; name: string }>;
  homeName: string;
  /** Seeds the personal workspace's pattern, matching the sidebar's. */
  homeSeed?: string;
  onBoard(board: Board): void;
  onTemplate(id: string): void;
  onFolder(name: string): void;
  onWorkspace(id: string): void;
  sort: string;
  onSort(sort: string): void;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const nameOf = (id: string) =>
    workspaces.find((w) => w.id === id)?.name ?? homeName;
  const asBoard = (board: Board): Result => ({
    kind: "board",
    board,
    workspace: nameOf(board.workspaceId),
  });
  // Before anything is typed: boards picked from search lately, starred
  // boards, recently edited ones, and a few templates to start from.
  const [recentIds, setRecentIds] = useState<string[]>([]);
  const suggestions = useMemo<Array<[string, Result[]]>>(() => {
    if (words.length) return [];
    const live = boards.filter((b) => !b.archived);
    const byId = new Map(live.map((b) => [b.id, b]));
    const recent = recentIds
      .map((id) => byId.get(id))
      .filter((b): b is Board => !!b)
      .slice(0, 4);
    const seen = new Set(recent.map((b) => b.id));
    const starred = live
      .filter((b) => b.favorite && !seen.has(b.id))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 3);
    starred.forEach((b) => seen.add(b.id));
    const edited = live
      .filter((b) => !seen.has(b.id))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, recent.length ? 3 : 5);
    const sections: Array<[string, Result[]]> = [
      ["Recently opened", recent.map(asBoard)],
      ["Starred", starred.map(asBoard)],
      [
        recent.length ? "Recently edited" : "Jump back in",
        edited.map(asBoard),
      ],
      [
        "Start from a template",
        templates
          .slice(0, 3)
          .map((t) => ({ kind: "template" as const, ...t })),
      ],
    ];
    return sections.filter(([, items]) => items.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, boards, templates, workspaces, homeName, recentIds]);
  const results = useMemo<Result[]>(() => {
    if (!words.length) return suggestions.flatMap(([, items]) => items);
    return [
      ...boards
        .filter((b) => matches(`${b.title} ${b.folder}`, words))
        .sort(
          (a, b) =>
            Number(a.archived) - Number(b.archived) ||
            b.updatedAt - a.updatedAt,
        )
        .slice(0, 8)
        .map((board) => ({
          kind: "board" as const,
          board,
          workspace: nameOf(board.workspaceId),
        })),
      ...templates
        .filter((t) => matches(`${t.name} ${t.description}`, words))
        .slice(0, 4)
        .map((t) => ({ kind: "template" as const, ...t })),
      ...folders
        .filter((f) => matches(f, words))
        .slice(0, 4)
        .map((name) => ({ kind: "folder" as const, name })),
      ...[{ id: "", name: homeName }, ...workspaces]
        .filter((w) => matches(w.name, words))
        .slice(0, 4)
        .map((w) => ({ kind: "workspace" as const, ...w })),
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, boards, templates, folders, workspaces, homeName, suggestions]);
  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        input.current?.focus();
        setOpen(true);
      }
    };
    const away = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", key);
    document.addEventListener("pointerdown", away);
    return () => {
      document.removeEventListener("keydown", key);
      document.removeEventListener("pointerdown", away);
    };
  }, []);
  const choose = (r: Result) => {
    setOpen(false);
    setQuery("");
    input.current?.blur();
    if (r.kind === "board") {
      remember(r.board.id);
      onBoard(r.board);
    }
    else if (r.kind === "template") onTemplate(r.id);
    else if (r.kind === "folder") onFolder(r.name);
    else onWorkspace(r.id);
  };
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
  let index = -1;
  return (
    <div className="global-search" ref={wrap}>
      <label className="search-box">
        <Search size={17} />
        <input
          ref={input}
          role="combobox"
          aria-expanded={open && results.length > 0}
          aria-controls="global-search-results"
          aria-label="Search boards, templates, folders and workspaces"
          placeholder="Search everything"
          value={query}
          onFocus={() => {
            setRecentIds(readRecent());
            setActive(0);
            setOpen(true);
          }}
          onClick={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((a) => Math.min(a + 1, results.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((a) => Math.max(a - 1, 0));
            } else if (e.key === "Enter" && results[active]) {
              e.preventDefault();
              choose(results[active]);
            } else if (e.key === "Escape") {
              setOpen(false);
              input.current?.blur();
            }
          }}
        />
        {query ? (
          <button aria-label="Clear search" onClick={() => setQuery("")}>
            <X size={14} />
          </button>
        ) : (
          <kbd>{isMac ? "⌘K" : "Ctrl K"}</kbd>
        )}
        <span className="search-divider" aria-hidden="true" />
        <button
          className="sort-toggle"
          data-tip={
            sort === "title"
              ? "Sorted by name. Click to sort by last edited"
              : "Sorted by last edited. Click to sort by name"
          }
          aria-label={
            sort === "title"
              ? "Boards sorted by name. Sort by last edited instead"
              : "Boards sorted by last edited. Sort by name instead"
          }
          onClick={(e) => {
            e.preventDefault();
            onSort(sort === "title" ? "updated" : "title");
          }}
        >
          <Clock3
            size={16}
            className={`sort-icon${sort === "title" ? "" : " is-on"}`}
          />
          <ArrowDownAZ
            size={16}
            className={`sort-icon${sort === "title" ? " is-on" : ""}`}
          />
        </button>
      </label>
      {open && (words.length > 0 || results.length > 0) && (
        <div
          className={`dropdown search-results ${words.length ? "" : "is-suggestions"}`}
          id="global-search-results"
          role="listbox"
        >
          {!results.length && (
            <p className="search-empty">Nothing matches “{query.trim()}”.</p>
          )}
          {(words.length
            ? GROUPS.map(
                ([kind, label]) =>
                  [label, results.filter((r) => r.kind === kind)] as const,
              )
            : suggestions
          ).map(([label, group]) => {
            if (!group.length) return null;
            return (
              <div key={label}>
                <div className="dropdown-label">{label}</div>
                {group.map((r) => {
                  index = results.indexOf(r);
                  const i = index;
                  return (
                    <button
                      key={`${r.kind}:${r.kind === "board" ? r.board.id : r.kind === "folder" ? r.name : r.id}`}
                      role="option"
                      aria-selected={i === active}
                      className={
                        i === active ? "search-result active" : "search-result"
                      }
                      onPointerEnter={() => setActive(i)}
                      onClick={() => choose(r)}
                    >
                      {r.kind === "board" ? (
                        <>
                          {r.board.archived ? (
                            <Trash2 size={16} />
                          ) : r.board.favorite ? (
                            <Star size={15} className="result-star" />
                          ) : (
                            <span className="result-dot" />
                          )}
                          <span>
                            {r.board.title}
                            <small>
                              {r.workspace}
                              {r.board.folder ? ` · ${r.board.folder}` : ""}
                              {r.board.archived ? " · in trash" : ""}
                            </small>
                          </span>
                        </>
                      ) : r.kind === "template" ? (
                        <>
                          <LayoutTemplate size={16} />
                          <span>
                            {r.name}
                            <small>{r.description}</small>
                          </span>
                        </>
                      ) : r.kind === "folder" ? (
                        <>
                          <Folder size={16} />
                          <span>{r.name}</span>
                        </>
                      ) : (
                        <>
                          <WorkspaceAvatar
                            name={r.name}
                            id={r.id || `home:${homeSeed}`}
                          />
                          <span>{r.name}</span>
                        </>
                      )}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
