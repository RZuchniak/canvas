import { saveFile } from "../download";
// In-browser stand-in for src/store.ts, used only by `vite build --mode mock`.
// It keeps the same exports (useCanvas, actions, loadBoardAssets, preserveScene,
// recoveryKey) so the UI runs with no SpacetimeDB database or companion server.
// Data lives in memory and is saved to this browser's localStorage when allowed.
import { useSyncExternalStore } from "react";
import { zipSync, strToU8 } from "fflate";
import { readArchive, sha256 } from "../archive";
import type {
  Board,
  CanvasActions,
  CanvasState,
  EditLease,
  ElementRecord,
  Presence,
  Role,
  SceneElement,
  SceneOrigin,
} from "../domain";
import { normalizeElement, remapElementIds } from "../scene";
import { generatedBoardElements, templates } from "../templates";
import { CANVAS_FONT } from "../canvas-style";

// Bump when the seeded boards change, so a browser that saved the older
// sample boards gets the current ones instead of keeping its stale copy.
const STORAGE_KEY = "canvas.mock.v3";
// v2 used Nunito for board text; v3 moves that text to Excalifont.
const OLD_KEY = "canvas.mock.v2";
const IDENTITY =
  "c0ffee00000000000000000000000000000000000000000000000000mock0001";
const ENDPOINT = "mock://in-browser";
const DEBUG_KEY = "canvas.mock.debug-peer";
const DATABASE = "canvas-mock";

type Asset = { id: string; boardId: string; dataURL: string; mimeType: string };
type SnapshotData = { id: string; elements: ElementRecord[] };
type Persisted = Pick<
  CanvasState,
  | "displayName"
  | "workspaces"
  | "members"
  | "folders"
  | "boards"
  | "elements"
  | "comments"
  | "commentReplies"
  | "activity"
  | "grants"
  | "invitations"
  | "workshops"
  | "votes"
  | "actionItems"
  | "snapshots"
  | "drafts"
  | "selectedWorkspaceId"
> & { assets: Asset[]; snapshotData: SnapshotData[] };

const uid = () => crypto.randomUUID();
const now = () => Date.now();
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));

function load(): Partial<Persisted> | null {
  try {
    const current = localStorage.getItem(STORAGE_KEY);
    if (current) return JSON.parse(current);
    const old = JSON.parse(localStorage.getItem(OLD_KEY) || "null");
    return old ? migrateFont(old) : null;
  } catch {
    return null;
  }
}

/** Moves text that used the old default font (Nunito) to Excalifont. */
function migrateFont(saved: Partial<Persisted>): Partial<Persisted> {
  const fix = (r: ElementRecord): ElementRecord => {
    if (!r.json.includes('"fontFamily":6')) return r;
    try {
      const e = JSON.parse(r.json);
      if (e.fontFamily === 6) e.fontFamily = CANVAS_FONT;
      return { ...r, json: JSON.stringify(e) };
    } catch {
      return r;
    }
  };
  return {
    ...saved,
    elements: saved.elements?.map(fix),
    snapshotData: saved.snapshotData?.map((s) => ({
      ...s,
      elements: s.elements.map(fix),
    })),
  } as Partial<Persisted>;
}

let assets: Asset[] = [];
let snapshotData: SnapshotData[] = [];
const undoStacks = new Map<string, ElementRecord[][]>();
const redoStacks = new Map<string, ElementRecord[][]>();

let state: CanvasState = {
  instance: null,
  organizationAvailable: false,
  organizationMember: false,
  organizationInvitations: [],
  diagnostics: null,
  selectedWorkspaceId: "",
  orphanBoards: [],
  sceneGenerations: [],
  textDocs: [],
  admission: { inviteOnly: false, admitted: true, admin: true, blocked: false },
  workspaces: [],
  members: [],
  workspaceInvitations: [],
  folders: [],
  status: "online",
  error: "",
  endpoint: ENDPOINT,
  database: DATABASE,
  identity: IDENTITY,
  displayName: "",
  selectedBoardId: null,
  boardLoaded: false,
  pendingCount: 0,
  pendingCommands: [],
  resolvedCommand: null,
  importingBoardId: null,
  authEnabled: false,
  boards: [],
  elements: [],
  comments: [],
  commentReplies: [],
  serverClock: { unixMs: Date.now(), receivedAt: performance.now() },
  activity: [],
  grants: [],
  invitations: [],
  presence: [],
  editLeases: [],
  workshops: [],
  votes: [],
  privateVotingAvailable: true,
  voteResults: [],
  actionItems: [],
  snapshots: [],
  drafts: [],
  canUndo: false,
  canRedo: false,
};

const listeners = new Set<() => void>();
let saveTimer: ReturnType<typeof setTimeout> | undefined;

function persist() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const data: Persisted = {
      displayName: state.displayName,
      workspaces: state.workspaces,
      members: state.members,
      folders: state.folders,
      boards: state.boards,
      elements: state.elements,
      comments: state.comments,
      commentReplies: state.commentReplies,
      activity: state.activity,
      grants: state.grants,
      invitations: state.invitations,
      workshops: state.workshops,
      votes: state.votes,
      actionItems: state.actionItems,
      snapshots: state.snapshots,
      drafts: state.drafts,
      selectedWorkspaceId: state.selectedWorkspaceId,
      assets,
      snapshotData,
    };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {
      /* Storage may be unavailable in a sandboxed frame; memory still works. */
    }
  }, 250);
}

function emit(patch: Partial<CanvasState> = {}) {
  const next = { ...state, ...patch };
  const board = next.selectedBoardId;
  next.canUndo = !!board && !!undoStacks.get(board)?.length;
  next.canRedo = !!board && !!redoStacks.get(board)?.length;
  next.voteResults = computeVoteResults(next);
  state = next;
  listeners.forEach((fn) => fn());
  persist();
}

function computeVoteResults(s: CanvasState) {
  const counts = new Map<
    string,
    { boardId: string; elementId: string; count: number }
  >();
  for (const v of s.votes) {
    const key = `${v.boardId}:${v.elementId}`;
    const row = counts.get(key) ?? {
      boardId: v.boardId,
      elementId: v.elementId,
      count: 0,
    };
    row.count++;
    counts.set(key, row);
  }
  return [...counts.values()];
}

function logActivity(boardId: string, kind: string) {
  return [
    {
      id: uid(),
      boardId,
      actorId: actor().id,
      actorName: actor().name,
      kind,
      createdAt: now(),
    },
    ...state.activity,
  ].slice(0, 500);
}

function touchBoard(boardId: string, extra: Partial<Board> = {}) {
  return state.boards.map((b) =>
    b.id === boardId
      ? { ...b, ...extra, updatedAt: now(), revision: b.revision + 1 }
      : b,
  );
}

function boardRecords(boardId: string) {
  return state.elements.filter((e) => e.boardId === boardId);
}

function recordsFor(boardId: string, elements: readonly SceneElement[]) {
  const previous = new Map(boardRecords(boardId).map((r) => [r.id, r]));
  return elements.map((element) => {
    const clean = normalizeElement(element as SceneElement);
    const old = previous.get(clean.id);
    return {
      id: clean.id,
      boardId,
      json: JSON.stringify(clean),
      revision: (old?.revision ?? 0) + 1,
      deleted: !!clean.isDeleted,
      generationId: "",
    } satisfies ElementRecord;
  });
}

function replaceBoardElements(boardId: string, records: ElementRecord[]) {
  return [...state.elements.filter((e) => e.boardId !== boardId), ...records];
}

function newBoard(title: string, workspaceId: string, folder = ""): Board {
  return {
    id: uid(),
    title,
    folder,
    workspaceId,
    generationId: "",
    ownerId: IDENTITY,
    role: "owner",
    updatedAt: now(),
    revision: 1,
    archived: false,
    favorite: false,
  };
}

function seed() {
  const boards: Board[] = [];
  let elements: ElementRecord[] = [];
  const add = (
    templateId: string,
    title: string,
    folder: string,
    favorite = false,
  ) => {
    const board = { ...newBoard(title, "", folder), favorite };
    boards.push(board);
    const template = templates.find((t) => t.id === templateId);
    const scene = template ? template.elements() : [];
    elements = elements.concat(
      scene.map((e) => ({
        id: e.id,
        boardId: board.id,
        json: JSON.stringify(normalizeElement(e)),
        revision: 1,
        deleted: false,
        generationId: "",
      })),
    );
    return board;
  };
  const retro = add("retro", "Sprint 14 retrospective", "Team rituals", true);
  add("brainstorm", "Onboarding ideas", "Product");
  add("matrix", "Q1 priorities", "Product");
  add("planning", "Launch plan", "");
  // Pin the sample comment to the retro's first sticky note.
  const note = elements
    .filter((e) => e.boardId === retro.id)
    .map((e) => JSON.parse(e.json) as SceneElement)
    .find((e) => e.type === "rectangle" && e.backgroundColor === "#fff3bf") as
    | { id: string; x: number; y: number }
    | undefined;
  return {
    boards,
    elements,
    comments: [
      {
        id: uid(),
        boardId: retro.id,
        authorId: "mock-teammate",
        authorName: "Priya",
        body: "Can we make this one the first thing we try next sprint?",
        x: note?.x ?? 120,
        y: note?.y ?? 160,
        elementId: note?.id ?? "",
        resolved: false,
        createdAt: now() - 3_600_000,
      },
    ],
  };
}

function hydrate() {
  const saved = load();
  if (saved?.boards) {
    assets = saved.assets ?? [];
    snapshotData = saved.snapshotData ?? [];
    const { assets: _a, snapshotData: _s, ...rest } = saved;
    state = { ...state, ...rest };
  } else {
    state = { ...state, ...seed() };
  }
}

let hydrated = false;
function ensureHydrated() {
  if (hydrated) return;
  hydrated = true;
  hydrate();
  loadDebug();
  setInterval(() => {
    state = {
      ...state,
      serverClock: { unixMs: Date.now(), receivedAt: performance.now() },
      // The pretend teammate never goes idle while they're on the board.
      presence: state.presence.map((p) => ({ ...p, updatedAt: now() })),
    };
  }, 5000);
  queueMicrotask(() => {
    const badge = document.createElement("div");
    badge.textContent =
      "Preview with a mock backend: data stays in this browser";
    badge.setAttribute("role", "note");
    badge.style.cssText =
      "position:fixed;left:50%;bottom:8px;transform:translateX(-50%);z-index:9999;" +
      "background:#1f2937;color:#fff;font:12px/1.4 system-ui,sans-serif;" +
      "padding:4px 10px;border-radius:999px;opacity:.85;pointer-events:none";
    document.body.appendChild(badge);
  });
}

// ---- Pretend teammate (preview only) ----------------------------------
// The board editor shows a small panel in preview builds that adds "Sam
// Rivera" to the board. While you move as Sam, your pointer, selection, text
// edits, comments and changes are shown and recorded as Sam's; switch back
// and Sam's cursor and selection stay where you left them, as another
// person's would. Your own cursor is shown as a ghost while you're Sam.
export const PEER = {
  identity: "c0ffee00000000000000000000000000000000000000000000000000mock0006",
  name: "Sam Rivera",
};
const GHOST = `${IDENTITY}:ghost`;
type DebugPeerState = { present: boolean; driving: boolean };
let debug: DebugPeerState = { present: false, driving: false };
const debugListeners = new Set<() => void>();
let lastSelf: {
  boardId: string;
  x: number;
  y: number;
  selectedIds: string[];
} | null = null;
const lastEditLogged = new Map<string, number>();
let pendingPeer: Presence | null = null;
let peerTimer: ReturnType<typeof setTimeout> | undefined;

function actor() {
  return debug.driving
    ? { id: PEER.identity, name: PEER.name }
    : { id: IDENTITY, name: state.displayName || "You" };
}

function setDebug(next: DebugPeerState) {
  debug = next;
  try {
    const peer = state.presence.find((p) => p.identity === PEER.identity);
    localStorage.setItem(
      DEBUG_KEY,
      JSON.stringify(next.present ? { peer } : {}),
    );
  } catch {
    /* memory only */
  }
  debugListeners.forEach((fn) => fn());
}

function loadDebug() {
  try {
    const saved = JSON.parse(localStorage.getItem(DEBUG_KEY) || "{}");
    if (!saved.peer) return;
    debug = { present: true, driving: false };
    state = { ...state, presence: [{ ...saved.peer, updatedAt: now() }] };
  } catch {
    /* nothing saved */
  }
}

function withPresence(row: Presence) {
  return [...state.presence.filter((p) => p.identity !== row.identity), row];
}

/** Pointer moves arrive many times a second; publish them at most every 40ms. */
function movePeer(row: Presence) {
  pendingPeer = row;
  if (peerTimer) return;
  peerTimer = setTimeout(() => {
    peerTimer = undefined;
    if (pendingPeer && debug.driving)
      emit({ presence: withPresence(pendingPeer) });
    pendingPeer = null;
  }, 40);
}

/** Preview-only: which sign-up gate state the dashboard shows. */
export type AccessPreview = "member" | "invite" | "organization" | "disabled";
let accessPreview: AccessPreview = "member";
const accessListeners = new Set<() => void>();
export const debugAccess = {
  get: () => accessPreview,
  subscribe(fn: () => void) {
    accessListeners.add(fn);
    return () => accessListeners.delete(fn);
  },
  set(kind: AccessPreview) {
    accessPreview = kind;
    emit({
      organizationMember: kind === "organization",
      admission:
        kind === "member"
          ? { inviteOnly: false, admitted: true, admin: true, blocked: false }
          : {
              inviteOnly: kind !== "disabled",
              admitted: false,
              admin: false,
              blocked: kind === "disabled",
            },
    });
    accessListeners.forEach((fn) => fn());
  },
};

export const debugPeer = {
  get: () => debug,
  subscribe(fn: () => void) {
    debugListeners.add(fn);
    return () => debugListeners.delete(fn);
  },
  peer: () => state.presence.find((p) => p.identity === PEER.identity),
  add(boardId: string, x: number, y: number) {
    emit({
      presence: withPresence({
        ...PEER,
        boardId,
        x,
        y,
        selectedIds: [],
        updatedAt: now(),
      }),
    });
    setDebug({ present: true, driving: false });
  },
  remove() {
    emit({
      presence: state.presence.filter(
        (p) => p.identity !== PEER.identity && p.identity !== GHOST,
      ),
      editLeases: state.editLeases.filter((l) => l.identity !== PEER.identity),
    });
    setDebug({ present: false, driving: false });
  },
  drive(on: boolean) {
    if (!debug.present || debug.driving === on) return;
    if (on) {
      // Leave a ghost of your own cursor behind, as Sam would see it.
      const ghost: Presence[] = lastSelf
        ? [
            {
              identity: GHOST,
              name: `${state.displayName || "You"} (you)`,
              ...lastSelf,
              updatedAt: now(),
            },
          ]
        : [];
      emit({
        presence: [
          ...state.presence.filter((p) => p.identity !== GHOST),
          ...ghost,
        ],
        editLeases: state.editLeases.filter(
          (l) => l.identity !== PEER.identity,
        ),
      });
    } else {
      if (peerTimer) clearTimeout(peerTimer);
      peerTimer = undefined;
      const latest = pendingPeer;
      pendingPeer = null;
      // Sam's text edit shows as "Sam Rivera is editing" for a little while.
      emit({
        presence: (latest ? withPresence(latest) : state.presence).filter(
          (p) => p.identity !== GHOST,
        ),
        editLeases: state.editLeases.map((l) =>
          l.identity === PEER.identity
            ? { ...l, sessionId: "pretend-teammate", expiresAt: now() + 15_000 }
            : l,
        ),
      });
    }
    setDebug({ ...debug, driving: on });
  },
};

function selectBoard(id: string | null) {
  emit({ selectedBoardId: id, boardLoaded: false });
  if (id) setTimeout(() => emit({ boardLoaded: true }), 50);
}

function pushUndo(boardId: string) {
  const stack = undoStacks.get(boardId) ?? [];
  stack.push(boardRecords(boardId));
  if (stack.length > 100) stack.shift();
  undoStacks.set(boardId, stack);
  redoStacks.set(boardId, []);
}

async function createBoard(title: string, elements: SceneElement[] = []) {
  await wait();
  const board = newBoard(title, state.selectedWorkspaceId);
  const records = elements.map((e) => ({
    id: e.id,
    boardId: board.id,
    json: JSON.stringify(normalizeElement(e)),
    revision: 1,
    deleted: false,
    generationId: "",
  }));
  emit({
    boards: [board, ...state.boards],
    elements: [...state.elements, ...records],
    activity: logActivity(board.id, "created board"),
  });
  return board.id;
}

const download = saveFile;

function readFile(file: Blob) {
  return new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

const unsupported = (what: string) =>
  Promise.reject(
    new Error(
      `${what} needs a Canvas server. This preview runs only in your browser.`,
    ),
  );

export function recoveryKey(boardId: string, origin?: SceneOrigin) {
  const o = origin ?? {
    endpoint: ENDPOINT,
    database: DATABASE,
    identity: IDENTITY,
  };
  return (
    "canvas.recovery:" +
    JSON.stringify([o.endpoint, o.database, o.identity, boardId])
  );
}

export function preserveScene(
  boardId: string,
  elements: readonly SceneElement[],
  origin: SceneOrigin,
): boolean {
  try {
    localStorage.setItem(
      recoveryKey(boardId, origin),
      JSON.stringify(elements),
    );
    return true;
  } catch {
    return false;
  }
}

export async function loadBoardAssets(boardId: string, _origin?: SceneOrigin) {
  return assets
    .filter((a) => a.boardId === boardId)
    .map(({ id, dataURL, mimeType }) => ({ id, dataURL, mimeType }));
}

let mockLimits: Record<string, number> | null = null;

export const actions: CanvasActions = {
  async listSecurityReports() {
    return [];
  },
  setSecurityReportStatus: () => unsupported("Security reports"),
  deleteSecurityReport: () => unsupported("Security reports"),
  async refreshDiagnostics() {
    const bytes = new Blob([JSON.stringify(state.elements)]).size;
    emit({
      diagnostics: JSON.stringify({
        format: 1,
        sampledAt: Date.now(),
        limits: mockLimits,
        usage: {
          boards: state.boards.length,
          profiles: state.members.length,
          workspaces: state.workspaces.length,
          elementsIncludingStagedAndRetired: state.elements.length,
          databaseContentBytes: bytes,
          assetBytes: 0,
          assetCount: 0,
          pendingArchiveJobs: 0,
        },
        measurement: "In-browser preview figures.",
      }),
    });
  },
  async configureResources(json) {
    const next = JSON.parse(json);
    if (!next.scene_bytes || next.scene_bytes > 8 * 1024 * 1024)
      throw new Error("Drawing size must be between 0 and 8 MB.");
    mockLimits = next;
    await actions.refreshDiagnostics();
  },
  selectWorkspace(id) {
    emit({ selectedWorkspaceId: id, selectedBoardId: null });
  },
  async activateGeneration() {},
  async cancelGeneration() {},
  mergeText: () => unsupported("Typing together"),
  recoverWorkspaceBoard: () => unsupported("Board recovery"),
  async transferWorkspaceOwnership(id, identity) {
    emit({
      workspaces: state.workspaces.map((w) =>
        w.id === id ? { ...w, ownerId: identity } : w,
      ),
    });
  },
  async createWorkspace(name) {
    await wait();
    const id = uid();
    emit({
      workspaces: [...state.workspaces, { id, name, ownerId: IDENTITY }],
      members: [
        ...state.members,
        {
          id: uid(),
          workspaceId: id,
          identity: IDENTITY,
          name: state.displayName || "You",
          role: "owner",
        },
      ],
      selectedWorkspaceId: id,
    });
  },
  async renameWorkspace(id, name) {
    emit({
      workspaces: state.workspaces.map((w) =>
        w.id === id ? { ...w, name } : w,
      ),
    });
  },
  async setWorkspaceMember(workspaceId, identity, role) {
    const rest = state.members.filter(
      (m) => !(m.workspaceId === workspaceId && m.identity === identity),
    );
    const existing = state.members.find(
      (m) => m.workspaceId === workspaceId && m.identity === identity,
    );
    emit({
      members:
        role === "none" || !role
          ? rest
          : [
              ...rest,
              {
                id: existing?.id ?? uid(),
                workspaceId,
                identity,
                name: existing?.name ?? identity.slice(0, 8),
                role,
              },
            ],
    });
  },
  async createWorkspaceInvite(workspaceId, name, _identity, role, days) {
    const id = uid();
    emit({
      workspaceInvitations: [
        ...state.workspaceInvitations,
        {
          id,
          workspaceId,
          name,
          role,
          expiresAt: now() + days * 86_400_000,
          revoked: false,
          redeemed: false,
        },
      ],
    });
    return `mock-${id}`;
  },
  async revokeWorkspaceInvite(id) {
    emit({
      workspaceInvitations: state.workspaceInvitations.map((i) =>
        i.id === id ? { ...i, revoked: true } : i,
      ),
    });
  },
  redeemWorkspaceInvite: () => unsupported("Redeeming invitations"),
  async moveBoardWorkspace(boardId, workspaceId) {
    emit({ boards: touchBoard(boardId, { workspaceId }) });
  },
  async createFolder(name) {
    emit({
      folders: [
        ...state.folders,
        {
          id: uid(),
          workspaceId: state.selectedWorkspaceId,
          ownerId: IDENTITY,
          name,
        },
      ],
    });
  },
  async updateFolder(id, name, remove) {
    const folder = state.folders.find((f) => f.id === id);
    emit({
      folders: remove
        ? state.folders.filter((f) => f.id !== id)
        : state.folders.map((f) => (f.id === id ? { ...f, name } : f)),
      boards: folder
        ? state.boards.map((b) =>
            b.folder === folder.name && b.workspaceId === folder.workspaceId
              ? { ...b, folder: remove ? "" : name }
              : b,
          )
        : state.boards,
    });
  },
  async connect() {
    emit({ status: "online" });
  },
  connectInstance: () => unsupported("Connecting to another instance"),
  async reconnect() {
    emit({ status: "online" });
  },
  joinInstance: () => unsupported("Joining an instance"),
  createOrganizationInvite: () => unsupported("Organization invitations"),
  revokeOrganizationInvite: () => unsupported("Organization invitations"),
  invitationLink(kind, token, boardId) {
    const url = new URL(location.href);
    url.hash = "";
    url.searchParams.set(
      kind === "board" ? "invite" : "workspaceInvite",
      token,
    );
    if (boardId) url.hash = `board=${encodeURIComponent(boardId)}`;
    return url.toString();
  },
  disconnect() {
    emit({ status: "offline" });
  },
  async retryCommand() {},
  discardCommand() {},
  downloadCommandRecovery() {},
  clearError() {
    emit({ error: "" });
  },
  async setName(name) {
    emit({ displayName: name });
  },
  signIn: () => unsupported("Single sign-on"),
  signOut() {},
  selectBoard,
  createBoard: (title, elements) => createBoard(title, elements),
  async authorizeBoardDraft() {},
  async createBoardFromDraft(_boardId, title, plan) {
    return createBoard(
      title.trim() || plan.title,
      generatedBoardElements(plan, title),
    );
  },
  async updateBoard(id, title, folder) {
    emit({ boards: touchBoard(id, { title, folder }) });
  },
  async archiveBoard(id, archived) {
    emit({
      boards: touchBoard(id, { archived }),
      selectedBoardId:
        state.selectedBoardId === id && archived ? null : state.selectedBoardId,
    });
  },
  async duplicateBoard(id) {
    const source = state.boards.find((b) => b.id === id);
    if (!source) throw new Error("Board not found.");
    const live = boardRecords(id)
      .filter((r) => !r.deleted)
      .map((r) => JSON.parse(r.json) as SceneElement);
    const remap = new Map(live.map((e) => [e.id, uid()]));
    const copyId = await createBoard(
      `${source.title} (copy)`,
      remapElementIds(live, remap),
    );
    const copied = assets
      .filter((a) => a.boardId === id)
      .map((a) => ({ ...a, boardId: copyId }));
    assets = [...assets, ...copied];
    emit({
      boards: state.boards.map((b) =>
        b.id === copyId ? { ...b, folder: source.folder } : b,
      ),
    });
    return copyId;
  },
  toggleFavorite(id) {
    emit({
      boards: state.boards.map((b) =>
        b.id === id ? { ...b, favorite: !b.favorite } : b,
      ),
    });
  },
  async saveScene(boardId, elements) {
    pushUndo(boardId);
    const incoming = recordsFor(boardId, elements);
    const ids = new Set(incoming.map((r) => r.id));
    const kept = boardRecords(boardId).filter((r) => !ids.has(r.id));
    await wait(30);
    const key = `${boardId}:${actor().id}`;
    const logged = now() - (lastEditLogged.get(key) ?? 0) > 60_000;
    if (logged) lastEditLogged.set(key, now());
    emit({
      elements: replaceBoardElements(boardId, [...kept, ...incoming]),
      boards: touchBoard(boardId),
      ...(logged ? { activity: logActivity(boardId, "edited the board") } : {}),
    });
  },
  async acquireEditLeases() {},
  async acquireFieldLeases(boardId, sessionId, targets) {
    // Only the pretend teammate's edits are shown as leases; your own are not.
    if (!debug.driving) return;
    const ids = new Set(targets.map((t) => t.elementId));
    emit({
      editLeases: [
        ...state.editLeases.filter(
          (l) =>
            !(
              l.identity === PEER.identity &&
              l.sessionId === sessionId &&
              ids.has(l.elementId)
            ),
        ),
        ...targets.map(
          (t): EditLease => ({
            boardId,
            elementId: t.elementId,
            identity: PEER.identity,
            sessionId,
            name: PEER.name,
            expiresAt: now() + 60_000,
            groups: t.groups,
          }),
        ),
      ],
    });
  },
  async releaseFieldLeases(_boardId, sessionId, targets) {
    if (!debug.driving) return;
    const ids = new Set(targets.map((t) => t.elementId));
    emit({
      editLeases: state.editLeases.filter(
        (l) =>
          !(
            l.identity === PEER.identity &&
            l.sessionId === sessionId &&
            ids.has(l.elementId)
          ),
      ),
    });
  },
  async releaseEditLeases() {},
  async undo(boardId) {
    const stack = undoStacks.get(boardId);
    const previous = stack?.pop();
    if (!previous) return;
    const redo = redoStacks.get(boardId) ?? [];
    redo.push(boardRecords(boardId));
    redoStacks.set(boardId, redo);
    emit({
      elements: replaceBoardElements(boardId, previous),
      boards: touchBoard(boardId),
    });
  },
  async redo(boardId) {
    const stack = redoStacks.get(boardId);
    const next = stack?.pop();
    if (!next) return;
    const undo = undoStacks.get(boardId) ?? [];
    undo.push(boardRecords(boardId));
    undoStacks.set(boardId, undo);
    emit({
      elements: replaceBoardElements(boardId, next),
      boards: touchBoard(boardId),
    });
  },
  updatePresence(boardId, x, y, selectedIds) {
    if (!debug.driving) {
      lastSelf = { boardId, x, y, selectedIds };
      return;
    }
    movePeer({
      identity: PEER.identity,
      name: PEER.name,
      boardId,
      x,
      y,
      selectedIds,
      updatedAt: now(),
    });
  },
  async addComment(boardId, body, x = 0, y = 0, elementId = "") {
    emit({
      comments: [
        ...state.comments,
        {
          id: uid(),
          boardId,
          authorId: actor().id,
          authorName: actor().name,
          body,
          x,
          y,
          elementId,
          resolved: false,
          createdAt: now(),
        },
      ],
      activity: logActivity(boardId, "commented"),
    });
  },
  async resolveComment(id, resolved) {
    emit({
      comments: state.comments.map((c) =>
        c.id === id ? { ...c, resolved } : c,
      ),
    });
  },
  async replyToComment(threadId, body) {
    const thread = state.comments.find((c) => c.id === threadId);
    if (!thread) throw new Error("Comment not found.");
    emit({
      commentReplies: [
        ...state.commentReplies,
        {
          id: uid(),
          boardId: thread.boardId,
          threadId,
          authorId: actor().id,
          authorName: actor().name,
          body,
          createdAt: now(),
        },
      ],
    });
  },
  async grantMember(boardId, identity, role: Role) {
    emit({
      grants: [
        ...state.grants.filter(
          (g) => !(g.boardId === boardId && g.identity === identity),
        ),
        {
          id: uid(),
          boardId,
          identity,
          name:
            state.grants.find(
              (g) => g.boardId === boardId && g.identity === identity,
            )?.name ||
            state.members.find((m) => m.identity === identity)?.name ||
            identity.slice(0, 12),
          role,
        },
      ],
    });
  },
  async revokeMember(boardId, identity) {
    emit({
      grants: state.grants.filter(
        (g) => !(g.boardId === boardId && g.identity === identity),
      ),
    });
  },
  async createInvite(boardId, role, hours) {
    const id = uid();
    emit({
      invitations: [
        ...state.invitations,
        {
          id,
          boardId,
          role,
          expiresAt: now() + hours * 3_600_000,
          revoked: false,
        },
      ],
    });
    return `mock-${id}`;
  },
  async revokeInvite(id) {
    emit({
      invitations: state.invitations.map((i) =>
        i.id === id ? { ...i, revoked: true } : i,
      ),
    });
  },
  redeemInvite: () => unsupported("Redeeming invitations"),
  async saveSnapshot(boardId, label) {
    const id = uid();
    snapshotData = [...snapshotData, { id, elements: boardRecords(boardId) }];
    emit({
      snapshots: [
        ...state.snapshots,
        {
          id,
          boardId,
          label,
          createdAt: now(),
          authorName: state.displayName || "You",
          archiveId: "",
          sha256: "",
        },
      ],
      activity: logActivity(boardId, "saved checkpoint"),
    });
  },
  async renameSnapshot(id, label) {
    const name = label.trim();
    if (!name) throw new Error("Give the checkpoint a name.");
    emit({
      snapshots: state.snapshots.map((s) =>
        s.id === id ? { ...s, label: name.slice(0, 200) } : s,
      ),
    });
  },
  async restoreSnapshot(id) {
    const snap = state.snapshots.find((s) => s.id === id);
    const data = snapshotData.find((s) => s.id === id);
    if (!snap || !data) throw new Error("Checkpoint not found.");
    pushUndo(snap.boardId);
    const restoredIds = new Set(data.elements.map((e) => e.id));
    const removed = boardRecords(snap.boardId)
      .filter((r) => !restoredIds.has(r.id))
      .map((r) => ({ ...r, deleted: true, revision: r.revision + 1 }));
    emit({
      elements: replaceBoardElements(snap.boardId, [
        ...data.elements,
        ...removed,
      ]),
      boards: touchBoard(snap.boardId),
      resolvedCommand: {
        boardId: snap.boardId,
        opId: uid(),
        sceneCleared: true,
      },
    });
  },
  async setTimer(boardId, seconds) {
    upsertWorkshop(boardId, {
      timerEndsAt: seconds > 0 ? now() + seconds * 1000 : 0,
      timerRunning: seconds > 0,
    });
  },
  async startVoting(boardId, budget) {
    emit({ votes: state.votes.filter((v) => v.boardId !== boardId) });
    upsertWorkshop(boardId, { votingOpen: true, voteBudget: budget });
  },
  async endVoting(boardId) {
    upsertWorkshop(boardId, { votingOpen: false });
  },
  async castVote(boardId, elementId) {
    const workshop = state.workshops.find((w) => w.boardId === boardId);
    const mine = state.votes.filter(
      (v) => v.boardId === boardId && v.voterId === IDENTITY,
    );
    if (!workshop?.votingOpen) throw new Error("Voting is not open.");
    if (mine.length >= workshop.voteBudget)
      throw new Error("You have used all your votes.");
    emit({
      votes: [
        ...state.votes,
        { id: uid(), boardId, voterId: IDENTITY, elementId },
      ],
    });
  },
  async setPrivateWriting(boardId, enabled) {
    upsertWorkshop(boardId, { privateWriting: enabled });
  },
  async saveDraft(boardId, body) {
    const others = state.drafts.filter(
      (d) => !(d.boardId === boardId && d.authorId === IDENTITY),
    );
    emit({
      drafts: body
        ? [...others, { id: uid(), boardId, authorId: IDENTITY, body }]
        : others,
    });
  },
  async revealDrafts(boardId) {
    upsertWorkshop(boardId, { privateWriting: false });
  },
  async presentFrame(boardId, frameId) {
    upsertWorkshop(boardId, { frameId, presenterId: frameId ? IDENTITY : "" });
  },
  async addActionItem(boardId, body, assignee) {
    emit({
      actionItems: [
        ...state.actionItems,
        { id: uid(), boardId, body, assignee, done: false },
      ],
    });
  },
  async toggleActionItem(id, done) {
    emit({
      actionItems: state.actionItems.map((a) =>
        a.id === id ? { ...a, done } : a,
      ),
    });
  },
  async exportBoard(boardId) {
    const board = state.boards.find((b) => b.id === boardId);
    if (!board) throw new Error("Board unavailable.");
    const files: Record<string, Uint8Array> = {};
    const manifest = [];
    for (const a of await loadBoardAssets(boardId)) {
      const bytes = new Uint8Array(
        await (await fetch(a.dataURL)).arrayBuffer(),
      );
      files[`assets/${a.id}`] = bytes;
      manifest.push({
        id: a.id,
        mimeType: a.mimeType,
        path: `assets/${a.id}`,
        sha256: await sha256(bytes),
      });
    }
    files["board.json"] = strToU8(
      JSON.stringify(
        {
          format: "canvas-board",
          version: 2,
          title: board.title,
          folder: board.folder,
          exportedAt: new Date().toISOString(),
          elements: boardRecords(boardId)
            .filter((e) => !e.deleted)
            .map((e) => JSON.parse(e.json)),
          comments: state.comments
            .filter((c) => c.boardId === boardId)
            .map((c) => ({
              ...c,
              replies: state.commentReplies.filter((r) => r.threadId === c.id),
            })),
          actionItems: state.actionItems.filter((a) => a.boardId === boardId),
          assets: manifest,
        },
        null,
        2,
      ),
    );
    download(
      new Blob([zipSync(files, { level: 6 }) as BlobPart], {
        type: "application/zip",
      }),
      `${board.title.replace(/[^a-z0-9-]/gi, "_")}.canvas`,
    );
  },
  async importBoard(file) {
    const doc = await readArchive(
      new Uint8Array(await file.arrayBuffer()),
      file.name,
    );
    const remap = new Map(doc.elements.map((e) => [e.id, uid()]));
    const assetIds = new Map<string, string>();
    const id = await createBoard(doc.title, []);
    for (const asset of doc.assets) {
      const newId = uid();
      assetIds.set(asset.id, newId);
      assets = [
        ...assets,
        {
          id: newId,
          boardId: id,
          mimeType: asset.mimeType,
          dataURL: await readFile(
            new Blob([asset.bytes as BlobPart], { type: asset.mimeType }),
          ),
        },
      ];
    }
    const elements = remapElementIds(doc.elements, remap).map((e) => ({
      ...e,
      ...(typeof e.fileId === "string"
        ? { fileId: assetIds.get(e.fileId) }
        : {}),
    }));
    emit({
      elements: [...state.elements, ...recordsFor(id, elements)],
      boards: touchBoard(id, { folder: doc.folder || "" }),
    });
    return id;
  },
  async uploadAsset(boardId, file) {
    const dataURL = await readFile(file);
    const asset = { id: uid(), boardId, dataURL, mimeType: file.type };
    assets = [...assets, asset];
    persist();
    return { id: asset.id, dataURL, mimeType: asset.mimeType };
  },
};

function upsertWorkshop(
  boardId: string,
  patch: Partial<CanvasState["workshops"][number]>,
) {
  const existing = state.workshops.find((w) => w.boardId === boardId) ?? {
    boardId,
    timerEndsAt: 0,
    timerRunning: false,
    votingOpen: false,
    voteBudget: 3,
    privateWriting: false,
    presenterId: "",
    frameId: "",
  };
  emit({
    workshops: [
      ...state.workshops.filter((w) => w.boardId !== boardId),
      { ...existing, ...patch },
    ],
  });
}

export function useCanvas() {
  ensureHydrated();
  const snapshot = useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => state,
  );
  return { state: snapshot, actions };
}
