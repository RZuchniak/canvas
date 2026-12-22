import { saveFile } from "./download";
import { useEffect, useSyncExternalStore } from "react";
import {
  DisconnectedError,
  Identity,
  SenderError,
  UnknownCallResultError,
} from "spacetimedb";
import { zipSync, strToU8 } from "fflate";
import { readArchive, sha256, validateImage } from "./archive";
import { DbConnection } from "./module_bindings";
import type {
  CanvasState,
  CanvasActions,
  Role,
  SceneElement,
  ElementRecord,
  SceneOrigin,
} from "./domain";
import {
  finishSignIn,
  startSignIn,
  type AuthTarget,
  type RuntimeConfig,
} from "./auth";
import {
  discoverInstance,
  instanceInviteLink,
  movedBoardInstance,
  parseInstanceSetup,
  type CanvasInstance,
  type InstanceInvite,
} from "./instances";
import { sceneFingerprint, normalizeElement, remapElementIds } from "./scene";
import { sampleClock, serverTime } from "./clock";
import {
  commandArguments,
  commandKey,
  commandKinds,
  journalEntries,
  makeCommand,
  retryWindow,
  storeCommand,
  type CommandKind,
  type JournalCommand,
} from "./command-journal";
import { clearTextDraft, readTextDraft } from "./text-drafts";
import {
  ALL,
  changedGroups,
  fieldsOf,
  groupsEqual,
  rebaseQueued,
  type QueuedFieldPatch,
} from "./scene-fields";
import {
  addEdits,
  outboxKey,
  planReplay,
  readOutbox,
  resolveConflicts,
  writeOutbox,
  type Outbox,
} from "./offline-outbox";
import { leaseTargets, leaseTokens } from "./edit-leases";
import { generatedBoardElements, type AiBoardPlan } from "./templates";
import { rememberConnectedInstance } from "./connected-instances";
import { tokenKey as identityTokenKey } from "./instance-keys";

const persisted = <T>(key: string, fallback: T): T => {
  try {
    return JSON.parse(localStorage.getItem(key) || "null") ?? fallback;
  } catch {
    return fallback;
  }
};
const settings = persisted<AuthTarget>("canvas.connection", {
  endpoint: "http://127.0.0.1:3000",
  database: "canvas",
});
let state: CanvasState = {
  instance: null,
  organizationAvailable: false,
  organizationMember: false,
  organizationInvitations: [],
  diagnostics: null,
  selectedWorkspaceId: "",
  orphanBoards: [],
  sceneGenerations: [],
  admission: null,
  workspaces: [],
  members: [],
  workspaceInvitations: [],
  folders: [],
  status: "offline",
  error: "",
  endpoint: settings.endpoint,
  database: settings.database,
  identity: "",
  displayName: persisted("canvas.name", ""),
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
  serverClock: null,
  activity: [],
  grants: [],
  invitations: [],
  presence: [],
  editLeases: [],
  textDocs: [],
  workshops: [],
  votes: [],
  privateVotingAvailable: false,
  voteResults: [],
  actionItems: [],
  snapshots: [],
  drafts: [],
  canUndo: false,
  canRedo: false,
};
const listeners = new Set<() => void>();
let connection: DbConnection | undefined;
let runtimeConfig: RuntimeConfig | undefined;
let initialized = false;
let refreshQueued = false;
let boardSubscription: { unsubscribe(): void } | undefined;
let votingSubscription: { unsubscribe(): void } | undefined;
let boardReady: Promise<void> = Promise.resolve();
let subscriptionBoard: string | null = null;
let sessionEpoch = 0;
let instanceConnectionRequest = 0;
let currentToken = "";
let receiptReady = false;
let journalCache: ReturnType<typeof journalEntries> = [];
const inFlightCommands = new Set<string>();
const sameOrigin = (a: SceneOrigin, b: SceneOrigin) =>
  a.endpoint === b.endpoint &&
  a.database === b.database &&
  a.identity === b.identity;
function loadJournal() {
  try {
    journalCache = journalEntries(localStorage, sceneOrigin());
  } catch (error) {
    fail(
      new Error(`Command recovery storage could not be read: ${String(error)}`),
    );
  }
}
function showCommandRecovery() {
  const now = serverTime(state.serverClock);
  const pendingCommands = journalCache
    .filter(
      (entry) => !entry.command || !inFlightCommands.has(entry.command.opId),
    )
    .map((entry) => ({
      id: entry.key,
      boardId: entry.command?.boardId || "",
      kind: entry.command?.kind || "invalid",
      status: entry.command
        ? receiptReady
          ? retryWindow(entry.command, now)
          : ("checking" as const)
        : ("invalid" as const),
    }));
  if (JSON.stringify(pendingCommands) !== JSON.stringify(state.pendingCommands))
    emit({ pendingCommands });
}
function forgetCommand(command: JournalCommand) {
  localStorage.removeItem(commandKey(command.origin, command.opId));
  if (sameOrigin(command.origin, sceneOrigin()))
    journalCache = journalCache.filter(
      (entry) => entry.key !== commandKey(command.origin, command.opId),
    );
}
async function clearAcknowledgedRecovery(command: JournalCommand) {
  if (Array.isArray(command.args.patches))
    for (const patch of command.args.patches) {
      const element = JSON.parse(patch.json);
      const draft = readTextDraft(
        localStorage,
        command.origin,
        command.boardId,
        patch.id,
      );
      if (
        element.type === "text" &&
        draft &&
        draft.value === element.text &&
        (command.kind === "applySceneGeneration"
          ? (draft.baseline.generationId || "") === command.args.generationId
          : !(draft.baseline.generationId || "")) &&
        (command.kind === "applySceneFields" ||
        command.kind === "applySceneGeneration"
          ? String(fieldsOf(draft.baseline).text) === patch.text
          : String(draft.baseline.revision) === patch.expectedRevision)
      )
        clearTextDraft(localStorage, command.origin, command.boardId, patch.id);
    }
  const key = recoveryKey(command.boardId, command.origin),
    saved = localStorage.getItem(key);
  let sceneCleared = !!command.sceneHash && !saved;
  if (
    command.sceneHash &&
    saved &&
    (await sha256(new TextEncoder().encode(saved))) === command.sceneHash &&
    localStorage.getItem(key) === saved
  ) {
    localStorage.removeItem(key);
    sceneCleared = true;
  }
  if (sameOrigin(command.origin, sceneOrigin()))
    emit({
      resolvedCommand: {
        boardId: command.boardId,
        opId: command.opId,
        sceneCleared,
      },
      error: "",
    });
}
function reconcileJournal() {
  if (!receiptReady) {
    showCommandRecovery();
    return;
  }
  for (const entry of [...journalCache]) {
    const command = entry.command;
    if (!command || inFlightCommands.has(command.opId)) continue;
    if (
      rows("myReceipts").some(
        (receipt) =>
          receipt.opId === command.opId &&
          receipt.boardId === command.boardId &&
          id(receipt.actor) === command.origin.identity,
      )
    ) {
      try {
        forgetCommand(command);
        void clearAcknowledgedRecovery(command).catch((error) => fail(error));
      } catch (error) {
        fail(error);
      }
    }
  }
  showCommandRecovery();
}
const assetCache = new Map<
  string,
  { id: string; dataURL: string; mimeType: string }
>();
type Pipeline = {
  generationId: string;
  running: boolean;
  queue: Map<string, QueuedFieldPatch>;
  waiters: Array<{ resolve: () => void; reject: (e: Error) => void }>;
  epoch: number;
  client: DbConnection;
  origin: SceneOrigin;
  scene: SceneElement[];
  recoveryPending: boolean;
  cancelled: boolean;
  leaseSession?: string;
  sourceSession?: string;
};
const pipelines = new Map<string, Pipeline>();
const sceneOrigin = (): SceneOrigin => ({
  endpoint: state.endpoint,
  database: state.database,
  identity: state.identity,
});
function pinSession(origin: SceneOrigin = sceneOrigin()) {
  const epoch = sessionEpoch,
    client = connection;
  const current = () =>
    epoch === sessionEpoch &&
    client === connection &&
    sameOrigin(origin, sceneOrigin());
  const check = () => {
    if (!current())
      throw new DisconnectedError(
        "The editing identity or connection changed. The previous operation was stopped.",
      );
  };
  check();
  return { origin, epoch, current, check };
}
const assetKey = (
  boardId: string,
  assetId: string,
  origin: SceneOrigin = sceneOrigin(),
) =>
  JSON.stringify([
    origin.endpoint,
    origin.database,
    origin.identity,
    boardId,
    assetId,
  ]);
export function recoveryKey(
  boardId: string,
  origin: SceneOrigin = sceneOrigin(),
) {
  return (
    "canvas.recovery:" +
    JSON.stringify([origin.endpoint, origin.database, origin.identity, boardId])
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
function abortPipelines() {
  for (const [boardId, pipe] of pipelines) {
    pipe.cancelled = true;
    preserveScene(boardId, pipe.scene, pipe.origin);
    const error = new Error(
      "The connection or identity changed. Previous edits remain in recovery for the original identity.",
    );
    pipe.waiters.splice(0).forEach((w) => w.reject(error));
    pipe.queue.clear();
  }
  pipelines.clear();
}
type Row = Record<string, any>;
function emit(patch: Partial<CanvasState> = {}) {
  state = { ...state, ...patch };
  listeners.forEach((fn) => fn());
}
function fail(error: unknown): Error {
  const e = error instanceof Error ? error : new Error(String(error));
  emit({ error: e.message });
  return e;
}
const num = (n: unknown) =>
  typeof n === "bigint" ? Number(n) : Number(n || 0);
const id = (v: unknown): string =>
  typeof v === "string"
    ? v
    : (v as { toHexString?: () => string })?.toHexString?.() || "";
const table = (name: string): any =>
  (connection?.db as unknown as Record<string, unknown>)?.[name];
const rows = (name: string): Row[] =>
  table(name) ? Array.from(table(name).iter()) : [];
function refresh() {
  if (!connection) return;
  const boards = rows("myBoards").map((r) => ({
    ...r,
    ownerId: id(r.ownerId),
    updatedAt: num(r.updatedAt),
    revision: num(r.revision),
    role: r.role as Role,
  })) as CanvasState["boards"];
  const generationByBoard = new Map(
    boards.map((board) => [board.id, board.generationId]),
  );
  const b = state.selectedBoardId;
  const filter = (name: string) => rows(name).filter((r) => r.boardId === b);
  const histories = rows("myHistory").filter((r) => r.boardId === b);
  const elementFields = new Map(
    filter("boardElementFields").map((fields) => [fields.elementId, fields]),
  );
  const profile = rows("myProfile")[0];
  const clock = rows("serverClock")[0];
  const serverClock = clock
    ? sampleClock(num(clock.now), state.serverClock)
    : state.serverClock;
  const now = serverTime(serverClock);
  emit({
    boards,
    diagnostics: rows("operatorDiagnostics")[0]?.json || null,
    sceneGenerations: rows(
      "mySceneGenerations",
    ) as CanvasState["sceneGenerations"],
    orphanBoards: rows("workspaceOrphanBoards").map((r) => ({
      id: r.id,
      workspaceId: r.workspaceId,
      title: r.title,
      ownerId: id(r.ownerId),
    })),
    admission: (rows("myAdmission")[0] as CanvasState["admission"]) || null,
    organizationMember: rows("myOrganizationMembership").length > 0,
    organizationInvitations: rows("organizationInvitations").map((row) => ({
      id: row.id,
      label: row.label,
      expiresAt: num(row.expiresAt),
      redeemed: row.redeemed,
    })),
    workspaces: rows("myWorkspaces").map((r) => ({
      id: r.id,
      name: r.name,
      ownerId: id(r.ownerId),
    })),
    members: rows("workspaceMembers").map((r) => ({
      id: r.id,
      workspaceId: r.workspaceId,
      identity: id(r.identity),
      name: r.name,
      role: r.role,
    })),
    workspaceInvitations: rows("workspaceInvitations").map((r) => ({
      ...r,
      expiresAt: num(r.expiresAt),
    })) as CanvasState["workspaceInvitations"],
    folders: rows("myFolders").map((r) => ({
      id: r.id,
      workspaceId: r.workspaceId,
      ownerId: id(r.ownerId),
      name: r.name,
    })),
    serverClock,
    ...(profile ? { displayName: profile.name } : {}),
    elements: filter("boardElements").map((r) => {
      const fields = elementFields.get(r.elementId);
      return {
        ...r,
        generationId: generationByBoard.get(r.boardId) || "",
        id: r.elementId,
        revision: num(r.revision),
        fields: fields
          ? {
              geometry: num(fields.geometry),
              style: num(fields.style),
              text: num(fields.text),
              structure: num(fields.structure),
            }
          : fieldsOf({ revision: num(r.revision) } as ElementRecord),
      };
    }) as ElementRecord[],
    comments: filter("boardComments").map((r) => ({
      ...r,
      authorId: id(r.authorId),
      createdAt: num(r.createdAt),
    })) as CanvasState["comments"],
    commentReplies: filter("boardCommentReplies").map((r) => ({
      ...r,
      authorId: id(r.authorId),
      createdAt: num(r.createdAt),
    })) as CanvasState["commentReplies"],
    activity: filter("boardActivity")
      .map((r) => ({
        ...r,
        actorId: id(r.actorId),
        createdAt: num(r.createdAt),
      }))
      .sort((a, b) => b.createdAt - a.createdAt) as CanvasState["activity"],
    grants: filter("boardGrants").map((r) => ({
      ...r,
      identity: id(r.identity),
    })) as CanvasState["grants"],
    invitations: filter("boardInvitations").map((r) => ({
      ...r,
      expiresAt: num(r.expiresAt),
    })) as CanvasState["invitations"],
    presence: filter("boardPresence")
      .map((r) => ({
        ...r,
        identity: id(r.identity),
        updatedAt: num(r.updatedAt),
      }))
      .filter(
        (r) => now === null || now - r.updatedAt < 30_000,
      ) as CanvasState["presence"],
    editLeases: filter("boardFieldLeases").map((r) => ({
      ...r,
      identity: id(r.identity),
      expiresAt: num(r.expiresAt),
    })) as CanvasState["editLeases"],
    textDocs: filter("boardTextDocs").map((r) => ({
      boardId: r.boardId,
      elementId: r.elementId,
      epoch: num(r.epoch),
      state: r.state,
    })) as CanvasState["textDocs"],
    workshops: filter("boardWorkshops").map((r) => ({
      ...r,
      timerEndsAt: num(r.timerEndsAt),
    })) as CanvasState["workshops"],
    votes: (state.privateVotingAvailable ? filter("boardVotes") : []).map(
      (r) => ({
        ...r,
        voterId: id(r.voterId),
      }),
    ) as CanvasState["votes"],
    voteResults: state.privateVotingAvailable
      ? filter("boardVoteResults").map((row) => ({
          boardId: row.boardId,
          elementId: row.elementId,
          count: num(row.count),
        }))
      : [],
    actionItems: filter("boardActionItems") as CanvasState["actionItems"],
    snapshots: filter("boardSnapshots").map((r) => ({
      ...r,
      createdAt: num(r.createdAt),
    })) as CanvasState["snapshots"],
    drafts: filter("myDrafts").map((r) => ({
      ...r,
      authorId: id(r.authorId),
    })) as CanvasState["drafts"],
    canUndo: histories.some((r) => !r.undone),
    canRedo: histories.some((r) => r.undone),
  });
  if (b && !boards.some((board) => board.id === b)) {
    // Revocation removes accessible data, not just the edit controls.
    subscriptionBoard = null;
    boardSubscription?.unsubscribe();
    boardSubscription = undefined;
    votingSubscription?.unsubscribe();
    votingSubscription = undefined;
    emit({
      selectedBoardId: null,
      elements: [],
      editLeases: [],
  textDocs: [],
      comments: [],
      commentReplies: [],
      snapshots: [],
      drafts: [],
      grants: [],
      invitations: [],
      privateVotingAvailable: false,
      votes: [],
      voteResults: [],
      error: "This board is no longer available to your identity.",
    });
  }
  reconcileJournal();
  refreshOffline();
}
const serverElements = (boardId: string) =>
  new Map(
    rows("boardElements")
      .filter((r) => r.boardId === boardId)
      .map((r) => [r.elementId, currentElement(boardId, r.elementId)!]),
  );
const boardGeneration = (boardId: string) =>
  state.boards.find((b) => b.id === boardId)?.generationId || "";
let offlineSending = false;
/** The server rejected this exact attempt; wait for the edits or the board to change. */
let offlineRejected = "";
/** Publish the selected board's unsent edits and send whatever no longer clashes. */
function refreshOffline() {
  const boardId = state.selectedBoardId;
  let outbox: Outbox | undefined;
  try {
    outbox = boardId
      ? readOutbox(localStorage, outboxKey(boardId, sceneOrigin()))
      : undefined;
  } catch (error) {
    fail(error);
    return;
  }
  if (!boardId || !outbox) {
    if (state.offline) emit({ offline: null });
    return;
  }
  const online =
    state.status === "online" && !!connection?.isActive && state.boardLoaded;
  const replay = online
    ? planReplay(outbox, serverElements(boardId), boardGeneration(boardId))
    : undefined;
  const offline = { boardId, outbox, conflicts: replay?.conflicts || [] };
  if (JSON.stringify(offline) !== JSON.stringify(state.offline))
    emit({ offline });
  if (replay && (replay.send.length || replay.done.length))
    queueMicrotask(() => void sendOffline(boardId).catch(fail));
}
async function sendOffline(boardId: string) {
  const role = state.boards.find((b) => b.id === boardId)?.role;
  if (
    offlineSending ||
    state.selectedBoardId !== boardId ||
    state.status !== "online" ||
    !state.boardLoaded ||
    !receiptReady ||
    serverTime(state.serverClock) === null ||
    pipelines.has(boardId) ||
    journalCache.some(
      (entry) => !entry.command || entry.command.boardId === boardId,
    ) ||
    (role !== "owner" && role !== "editor")
  )
    return;
  const scope = pinSession();
  const key = outboxKey(boardId, scope.origin),
    generationId = boardGeneration(boardId);
  let outbox = readOutbox(localStorage, key);
  if (!outbox) return;
  const replay = planReplay(outbox, serverElements(boardId), generationId);
  if (replay.done.length) {
    for (const id of replay.done) delete outbox.entries[id];
    writeOutbox(localStorage, key, outbox);
  }
  const attempt = JSON.stringify([
    boardId,
    state.boards.find((b) => b.id === boardId)?.revision,
    replay.send,
  ]);
  if (!replay.send.length || attempt === offlineRejected) {
    if (replay.done.length) refresh();
    return;
  }
  offlineSending = true;
  try {
    await invoke(
      generationId ? "applySceneGeneration" : "applySceneFields",
      {
        boardId,
        ...(generationId ? { generationId } : {}),
        sessionId: crypto.randomUUID(),
        ...op(),
        patches: replay.send.map(([id, p]) => ({
          id,
          json: JSON.stringify(p.element),
          expectedRevision: BigInt(p.revision),
          geometry: BigInt(p.fields.geometry),
          style: BigInt(p.fields.style),
          text: BigInt(p.fields.text),
          structure: BigInt(p.fields.structure),
          groups: p.groups,
          deleted: !!p.element.isDeleted,
        })),
      },
      false,
      { boardId },
    );
    scope.check();
    // A gesture that finished while we were sending stays queued on the new revisions.
    outbox = readOutbox(localStorage, key);
    if (outbox) {
      for (const [id, sent] of replay.send) {
        const queued = outbox.entries[id],
          committed = currentElement(boardId, id);
        if (!queued) continue;
        const next = committed && rebaseQueued(queued, sent, committed);
        if (next?.groups) outbox.entries[id] = next;
        else delete outbox.entries[id];
      }
      writeOutbox(localStorage, key, outbox);
    }
    offlineRejected = "";
  } catch (error) {
    // invoke already reported it, and the edits stay in the outbox. A clash
    // the board had not caught up with yet is explained by the board instead.
    if (error instanceof Error && error.message.startsWith("Conflict:"))
      emit({ error: "" });
    offlineRejected = attempt;
  } finally {
    offlineSending = false;
  }
  if (scope.current()) refresh();
}
function scheduleRefresh() {
  if (refreshQueued) return;
  refreshQueued = true;
  queueMicrotask(() => {
    refreshQueued = false;
    refresh();
  });
}
function refreshClock() {
  const clock = rows("serverClock")[0];
  if (!clock) return;
  const serverClock = sampleClock(num(clock.now), state.serverClock);
  if (serverClock !== state.serverClock) emit({ serverClock });
  showCommandRecovery();
}
async function invoke(
  name: string,
  args: Row = {},
  quiet = false,
  recovery?: {
    boardId: string;
    scene?: readonly SceneElement[];
    command?: JournalCommand;
  },
): Promise<void> {
  if (!connection?.isActive || state.status !== "online")
    throw fail(new Error("You are offline. Reconnect before saving changes."));
  const epoch = sessionEpoch,
    client = connection;
  const origin = sceneOrigin();
  let command: JournalCommand | undefined;
  let sent = false;
  let journalWritten = false;
  if (!quiet) emit({ pendingCount: state.pendingCount + 1 });
  try {
    if (commandKinds.includes(name as CommandKind)) {
      const boardId =
        recovery?.boardId ||
        String(
          args.boardId ||
            state.snapshots.find((snapshot) => snapshot.id === args.id)
              ?.boardId ||
            "",
        );
      if (!boardId)
        throw new Error(
          "The command's board could not be identified for recovery.",
        );
      const existing = journalCache.find(
        (entry) =>
          !entry.command ||
          (entry.command.boardId === boardId &&
            entry.command.opId !== args.opId &&
            !inFlightCommands.has(entry.command.opId)),
      );
      if (existing)
        throw new Error(
          "Resolve the interrupted command recovery before submitting another edit to this board.",
        );
      let sceneHash: string | undefined;
      if (recovery?.scene) {
        const serialized = JSON.stringify(recovery.scene);
        localStorage.setItem(recoveryKey(boardId, origin), serialized);
        sceneHash = await sha256(new TextEncoder().encode(serialized));
      }
      if (epoch !== sessionEpoch || client !== connection)
        throw new DisconnectedError(
          "Session changed while recording command recovery.",
        );
      command =
        recovery?.command ||
        makeCommand(origin, boardId, name as CommandKind, args, sceneHash);
      inFlightCommands.add(command.opId);
      storeCommand(localStorage, command);
      journalWritten = true;
      if (
        !journalCache.some(
          (entry) => entry.key === commandKey(origin, command!.opId),
        )
      )
        journalCache.push({
          key: commandKey(origin, command.opId),
          raw: JSON.stringify(command),
          command,
        });
      showCommandRecovery();
    }
    if (epoch !== sessionEpoch || client !== connection || !client.isActive)
      throw new DisconnectedError("Session changed before command submission.");
    const reducer = (
      client.reducers as unknown as Record<string, (args: Row) => Promise<void>>
    )[name];
    if (!reducer)
      throw new Error(
        `The server binding for ${name} is missing. Update the client and server together.`,
      );
    sent = true;
    await reducer(args);
    if (command) forgetCommand(command);
    if (epoch === sessionEpoch && client === connection) refresh();
  } catch (error) {
    if (
      command &&
      journalWritten &&
      !recovery?.command &&
      (!sent ||
        error instanceof SenderError ||
        error instanceof DisconnectedError)
    ) {
      try {
        forgetCommand(command);
      } catch {
        /* Keep the original recovery if storage cannot be changed. */
      }
    }
    const failure =
      command && error instanceof UnknownCallResultError
        ? new Error(
            "The connection was interrupted before acknowledgement. Reconnect to check the server receipt or retry the original command from recovery.",
          )
        : error;
    throw epoch === sessionEpoch ? fail(failure) : failure;
  } finally {
    if (command) inFlightCommands.delete(command.opId);
    if (!quiet && epoch === sessionEpoch && client === connection)
      emit({ pendingCount: Math.max(0, state.pendingCount - 1) });
    reconcileJournal();
  }
}
const op = () => {
  const now = serverTime(state.serverClock);
  if (now === null)
    throw fail(
      new Error(
        "Waiting for server time before submitting this command. Reconnect if synchronization does not finish.",
      ),
    );
  return { opId: crypto.randomUUID(), issuedAt: BigInt(Math.floor(now)) };
};
const tokenKey = (endpoint = state.endpoint, database = state.database) =>
  identityTokenKey(endpoint, database);
const randomInviteToken = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (value) =>
    value.toString(16).padStart(2, "0"),
  ).join("");
function httpOrigin(address: string) {
  const url = URL.parse(address);
  if (!url) return undefined;
  if (url.protocol === "ws:") url.protocol = "http:";
  if (url.protocol === "wss:") url.protocol = "https:";
  return url.origin;
}
function isLocalBackend(endpoint = state.endpoint, database = state.database) {
  const origin = httpOrigin(endpoint);
  return (
    !!runtimeConfig &&
    !!origin &&
    origin === httpOrigin(runtimeConfig.spacetimeUri) &&
    database === runtimeConfig.database
  );
}
function instanceApi(path: string) {
  if (state.instance) return `${state.instance.origin}${path}`;
  if (isLocalBackend()) return path;
  throw new Error("Connect to a Canvas instance URL to use this service.");
}
function connectionTarget(): AuthTarget {
  const { endpoint, database, instance } = state;
  return {
    endpoint,
    database,
    ...(instance
      ? { instance: { origin: instance.origin, id: instance.id } }
      : {}),
  };
}
async function connectInstance(
  address: string,
  expectedId?: string,
  token?: string,
) {
  const request = ++instanceConnectionRequest;
  const epoch = sessionEpoch;
  const move = await movedBoardInstance(address);
  if (move && expectedId && expectedId !== move.id)
    throw new Error("This invitation belongs to a different Canvas instance.");
  const instance = await discoverInstance(move?.origin ?? address);
  if (request !== instanceConnectionRequest || epoch !== sessionEpoch)
    throw new DisconnectedError("The connection changed. Try again.");
  const pinnedId = expectedId ?? move?.id;
  if (pinnedId && instance.id !== pinnedId)
    throw new Error(
      "This address now points to a different Canvas instance. Verify the address with its operator.",
    );
  const previousToken =
    move && !localStorage.getItem(tokenKey(instance.origin, instance.id))
      ? localStorage.getItem(tokenKey(location.origin, move.id)) ||
        localStorage.getItem(tokenKey(location.origin, "canvas"))
      : undefined;
  await connect(
    instance.origin,
    instance.id,
    token || previousToken || undefined,
    instance,
  );
  if (
    !state.invitationEntry ||
    state.admission?.admitted ||
    state.boards.length > 0 ||
    state.workspaces.length > 0
  )
    rememberConnectedInstance(instance);
}
async function reconnect(auth?: Awaited<ReturnType<typeof finishSignIn>>) {
  const target =
    auth?.destination ??
    persisted<AuthTarget | null>("canvas.connection", null);
  if (!target) {
    if (!runtimeConfig?.spacetimeUri || !runtimeConfig.database) return;
    const params = new URLSearchParams(location.search);
    if (
      httpOrigin(runtimeConfig.spacetimeUri) === location.origin &&
      !params.has("invite") &&
      !params.has("workspaceInvite")
    )
      await connectInstance(location.origin);
    else await connect(runtimeConfig.spacetimeUri, runtimeConfig.database);
    return;
  }
  if (target.instance)
    await connectInstance(
      target.instance.origin,
      target.instance.id,
      auth?.token,
    );
  else {
    if (httpOrigin(target.endpoint) === location.origin) {
      const move = await movedBoardInstance(location.origin);
      if (move) {
        await connectInstance(location.origin, move.id, auth?.token);
        return;
      }
    }
    if (auth && !isLocalBackend(target.endpoint, target.database))
      throw new Error(
        "The server changed during sign-in. Please start sign-in again.",
      );
    await connect(target.endpoint, target.database, auth?.token);
  }
}
function invitationLink(
  kind: "board" | "workspace",
  token: string,
  boardId?: string,
) {
  if (state.instance)
    return instanceInviteLink(location.origin, {
      kind,
      token,
      boardId,
      origin: state.instance.origin,
      instanceId: state.instance.id,
    });
  if (!isLocalBackend())
    throw new Error("Connect to a Canvas instance URL before sharing a link.");
  const url = new URL("/", location.origin);
  url.searchParams.set(kind === "board" ? "invite" : "workspaceInvite", token);
  if (boardId) url.hash = `board=${encodeURIComponent(boardId)}`;
  return url.toString();
}
async function joinInstance(invite: InstanceInvite) {
  const move = await movedBoardInstance(invite.origin);
  const origin = move?.origin ?? invite.origin;
  const connectedToInvite = () =>
    state.status === "online" &&
    state.instance?.origin === origin &&
    state.instance.id === invite.instanceId;
  if (!connectedToInvite())
    await connectInstance(invite.origin, invite.instanceId);
  if (!connectedToInvite())
    throw new Error(
      "The connection changed. Reopen the invitation to try again.",
    );
  const scope = pinSession();
  await invoke(
    invite.kind === "organization"
      ? "redeemOrganizationInvite"
      : invite.kind === "admin"
        ? "claimAdmin"
        : invite.kind === "board"
          ? "redeemInvite"
          : "redeemWorkspaceInvite",
    { token: invite.token },
  );
  scope.check();
  if (state.instance) rememberConnectedInstance(state.instance);
  if (invite.kind === "organization") {
    selectBoard(null);
    emit({ selectedWorkspaceId: "" });
  }
  refresh();
  if (
    invite.boardId &&
    state.boards.some((board) => board.id === invite.boardId)
  ) {
    // Once redeemed, the board URL can reopen with the saved identity. Keeping
    // the invitation fragment would prompt for confirmation on every reload.
    history.replaceState(
      history.state,
      "",
      `${location.pathname}${location.search}#${new URLSearchParams({ board: invite.boardId })}`,
    );
    selectBoard(invite.boardId);
  } else
    history.replaceState(
      history.state,
      "",
      location.pathname + location.search,
    );
}
function clearContent() {
  assetCache.clear();
  emit({
    diagnostics: null,
    organizationAvailable: false,
    organizationMember: false,
    organizationInvitations: [],
    selectedWorkspaceId: "",
    orphanBoards: [],
    sceneGenerations: [],
    admission: null,
    workspaces: [],
    members: [],
    workspaceInvitations: [],
    folders: [],
    boards: [],
    elements: [],
    comments: [],
    commentReplies: [],
    serverClock: null,
    activity: [],
    grants: [],
    invitations: [],
    presence: [],
    editLeases: [],
  textDocs: [],
    workshops: [],
    votes: [],
    privateVotingAvailable: false,
    voteResults: [],
    actionItems: [],
    snapshots: [],
    drafts: [],
    canUndo: false,
    canRedo: false,
    selectedBoardId: null,
    boardLoaded: false,
    offline: null,
    pendingCount: 0,
    pendingCommands: [],
    resolvedCommand: null,
    importingBoardId: null,
  });
}
async function connect(
  endpoint = state.endpoint,
  database = state.database,
  providedToken?: string,
  instance: CanvasInstance | null = null,
) {
  const parsed = new URL(endpoint);
  if (!["http:", "https:", "ws:", "wss:"].includes(parsed.protocol))
    throw fail(new Error("Use an HTTP or WebSocket server address."));
  if (!/^[a-z0-9][a-z0-9-]*$/.test(database))
    throw fail(new Error("Enter a valid database name."));
  abortPipelines();
  receiptReady = false;
  journalCache = [];
  const epoch = ++sessionEpoch;
  connection?.disconnect();
  connection = undefined;
  subscriptionBoard = null;
  boardSubscription = undefined;
  votingSubscription = undefined;
  clearContent();
  emit({
    status: "connecting",
    endpoint,
    database,
    instance,
    error: "",
    identity: "",
    authEnabled: !!(
      instance?.oidc ??
      (!instance && isLocalBackend(endpoint, database)
        ? runtimeConfig?.oidc
        : null)
    ),
  });
  localStorage.setItem("canvas.connection", JSON.stringify(connectionTarget()));
  currentToken =
    providedToken || localStorage.getItem(tokenKey(endpoint, database)) || "";
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      error ? reject(error) : resolve();
    };
    const timeout = setTimeout(() => {
      if (epoch !== sessionEpoch) {
        finish(
          new DisconnectedError("The connection changed while connecting."),
        );
        return;
      }
      connection?.disconnect();
      emit({
        status: "error",
        error:
          "The server did not finish connecting. Check its address and that the Canvas module is published.",
      });
      finish(new Error("Connection timed out."));
    }, 20_000);
    connection = DbConnection.builder()
      .withUri(endpoint)
      .withDatabaseName(database)
      .withToken(currentToken || undefined)
      .withConfirmedReads(true)
      .withAutomaticReconnect()
      .onConnect(async (conn, identity, token) => {
        if (epoch !== sessionEpoch) {
          conn.disconnect();
          finish(
            new DisconnectedError("The connection changed while connecting."),
          );
          return;
        }
        connection = conn;
        currentToken = token;
        localStorage.setItem(tokenKey(), token);
        emit({ identity: identity.toHexString(), status: "online" });
        loadJournal();
        showCommandRecovery();
        for (const [name, t] of Object.entries(conn.db) as [string, any][]) {
          const updated =
            name === "serverClock" ? refreshClock : scheduleRefresh;
          t.onInsert?.(updated);
          t.onDelete?.(updated);
          t.onUpdate?.(updated);
        }
        try {
          await new Promise<void>((res, rej) =>
            conn
              .subscriptionBuilder()
              .onApplied(() => res())
              .onError((ctx: any) =>
                rej(ctx.event || new Error("Subscription rejected")),
              )
              .subscribe([
                "SELECT * FROM my_profile",
                "SELECT * FROM my_admission",
                "SELECT * FROM operator_diagnostics",
                "SELECT * FROM my_workspaces",
                "SELECT * FROM workspace_orphan_boards",
                "SELECT * FROM workspace_members",
                "SELECT * FROM workspace_invitations",
                "SELECT * FROM my_folders",
                "SELECT * FROM server_clock",
                "SELECT * FROM my_boards",
                "SELECT * FROM my_receipts",
                "SELECT * FROM my_history",
              ]),
          );
          const checkConnection = () => {
            if (epoch !== sessionEpoch || connection !== conn)
              throw new DisconnectedError(
                "The server changed while connecting.",
              );
          };
          checkConnection();
          receiptReady = true;
          conn
            .subscriptionBuilder()
            .onApplied(() => {
              if (epoch !== sessionEpoch || conn !== connection) return;
              emit({ organizationAvailable: true });
              refresh();
            })
            .onError(() => {
              // Older instances can still connect without organization sharing.
            })
            .subscribe([
              "SELECT * FROM my_organization_membership",
              "SELECT * FROM organization_invitations",
            ]);
          refresh();
          if (state.displayName && !rows("myProfile").length)
            await invoke("setProfile", { name: state.displayName });
          checkConnection();
          const search = !instance && isLocalBackend() ? location.search : "";
          const invite = new URLSearchParams(search).get("invite");
          const workspaceInvite = new URLSearchParams(search).get(
            "workspaceInvite",
          );
          if (workspaceInvite) {
            await invoke("redeemWorkspaceInvite", { token: workspaceInvite });
            checkConnection();
            const cleaned = new URL(location.href);
            cleaned.searchParams.delete("workspaceInvite");
            history.replaceState({}, "", cleaned);
            refresh();
          }
          if (invite) {
            await invoke("redeemInvite", { token: invite });
            checkConnection();
            const cleaned = new URL(location.href);
            cleaned.searchParams.delete("invite");
            history.replaceState({}, "", cleaned);
            refresh();
          }
          const requested = location.hash.startsWith("#board=")
            ? decodeURIComponent(location.hash.slice(7))
            : null;
          if (requested && state.boards.some((b) => b.id === requested))
            selectBoard(requested);
          finish();
        } catch (error) {
          if (epoch === sessionEpoch) {
            emit({ status: "error" });
            finish(fail(error));
          } else
            finish(error instanceof Error ? error : new Error(String(error)));
        }
      })
      .onAutomaticReconnect(() => {
        if (epoch === sessionEpoch) {
          receiptReady = true;
          emit({ status: "online", error: "" });
          refresh();
        }
      })
      .onDisconnect((_ctx, error, next) => {
        if (epoch !== sessionEpoch) return;
        receiptReady = false;
        emit({
          status: next ? "connecting" : "offline",
          error: error?.message || "",
        });
      })
      .onConnectError((_ctx, error) => {
        if (epoch !== sessionEpoch) return;
        emit({ status: "error" });
        finish(fail(error));
      })
      .build();
  });
}
const boardViews = [
  "board_elements",
  "board_element_fields",
  "board_comments",
  "board_comment_replies",
  "board_activity",
  "board_grants",
  "board_invitations",
  "board_presence",
  "board_workshops",
  "board_action_items",
  "board_snapshots",
  "my_drafts",
  "board_assets",
  "board_leases",
  "board_edit_leases",
  "board_field_leases",
  "board_text_docs",
  "my_scene_generations",
];
function selectBoard(boardId: string | null) {
  if (boardId && !state.boards.some((b) => b.id === boardId)) return;
  if (subscriptionBoard === boardId) return;
  boardSubscription?.unsubscribe();
  boardSubscription = undefined;
  votingSubscription?.unsubscribe();
  votingSubscription = undefined;
  subscriptionBoard = boardId;
  emit({
    selectedBoardId: boardId,
    boardLoaded: false,
    offline: null,
    editLeases: [],
  textDocs: [],
    elements: [],
    comments: [],
    commentReplies: [],
    activity: [],
    grants: [],
    invitations: [],
    presence: [],
    workshops: [],
    votes: [],
    privateVotingAvailable: false,
    voteResults: [],
    actionItems: [],
    snapshots: [],
    drafts: [],
  });
  // The page's address and Back history follow the selection in useHistory
  // (App.tsx), so each page or board the person opens is its own entry.
  if (boardId && connection?.isActive) {
    const epoch = sessionEpoch,
      client = connection;
    const safe = boardId.replace(/'/g, "''");
    votingSubscription = client
      .subscriptionBuilder()
      .onApplied(() => {
        if (
          epoch !== sessionEpoch ||
          client !== connection ||
          subscriptionBoard !== boardId
        )
          return;
        emit({ privateVotingAvailable: true });
        refresh();
      })
      .onError(() => {
        // The paired subscription excludes legacy servers that expose individual ballots.
      })
      .subscribe([
        `SELECT * FROM board_vote_results WHERE board_id = '${safe}'`,
        `SELECT * FROM board_votes WHERE board_id = '${safe}'`,
      ]);
    boardReady = new Promise<void>((resolve, reject) => {
      boardSubscription = connection!
        .subscriptionBuilder()
        .onApplied(() => {
          if (
            epoch !== sessionEpoch ||
            client !== connection ||
            subscriptionBoard !== boardId
          ) {
            reject(new Error("Board selection changed during loading."));
            return;
          }
          refresh();
          emit({ boardLoaded: true });
          resolve();
        })
        .onError((ctx: any) => {
          reject(fail(ctx.event || "Cannot load this board."));
        })
        .subscribe(
          boardViews.map(
            (view) => `SELECT * FROM ${view} WHERE board_id = '${safe}'`,
          ),
        );
    });
    void boardReady.catch(() => {});
  } else boardReady = Promise.resolve();
  refresh();
}
function currentElement(
  boardId: string,
  elementId: string,
): ElementRecord | undefined {
  return rows("boardElements")
    .filter((r) => r.boardId === boardId && r.elementId === elementId)
    .map((r) => {
      const fields = rows("boardElementFields").find(
        (fields) =>
          fields.boardId === boardId && fields.elementId === elementId,
      );
      return {
        ...r,
        id: r.elementId,
        revision: num(r.revision),
        fields: fields
          ? {
              geometry: num(fields.geometry),
              style: num(fields.style),
              text: num(fields.text),
              structure: num(fields.structure),
            }
          : fieldsOf({ revision: num(r.revision) } as ElementRecord),
      };
    })[0] as ElementRecord | undefined;
}
async function saveScene(
  boardId: string,
  elements: readonly SceneElement[],
  baseline?: readonly ElementRecord[],
  origin: SceneOrigin = sceneOrigin(),
  leaseSession?: string,
  expectedGeneration = baseline?.[0]?.generationId ??
    state.boards.find((b) => b.id === boardId)?.generationId ??
    "",
) {
  const scene = elements.map(normalizeElement);
  const epoch = sessionEpoch,
    client = connection;
  const sameOrigin = () =>
    origin.endpoint === state.endpoint &&
    origin.database === state.database &&
    origin.identity === state.identity;
  // Disconnected, or still catching up from a disconnect: queue instead of sending.
  const key = outboxKey(boardId, origin);
  const online = state.status === "online" && !!client?.isActive;
  if (
    sameOrigin() &&
    !pipelines.has(boardId) &&
    (!online || localStorage.getItem(key))
  ) {
    try {
      const outbox = readOutbox(localStorage, key) || {
        version: 1 as const,
        generationId: expectedGeneration,
        entries: {},
      };
      writeOutbox(
        localStorage,
        key,
        addEdits(
          outbox,
          scene,
          (baseline || state.elements).filter((r) => r.boardId === boardId),
        ),
      );
    } catch (error) {
      preserveScene(boardId, scene, origin);
      throw fail(error);
    }
    refresh();
    return;
  }
  if (!sameOrigin() || !online) {
    const stored = preserveScene(boardId, scene, origin);
    throw new Error(
      stored
        ? "Connection changed. Your unsaved scene is kept for its original identity."
        : "Browser recovery storage is unavailable. Download your unsaved scene before leaving.",
    );
  }
  await boardReady;
  if (
    expectedGeneration !==
    (state.boards.find((b) => b.id === boardId)?.generationId || "")
  ) {
    preserveScene(boardId, scene, origin);
    throw fail(
      new Error(
        "Board generation changed. Your unsent scene is preserved; review the current board before editing again.",
      ),
    );
  }
  if (epoch !== sessionEpoch || client !== connection || !sameOrigin()) {
    preserveScene(boardId, scene, origin);
    throw new Error("The session changed before these edits could be saved.");
  }
  let pipe = pipelines.get(boardId);
  if (pipe && pipe.sourceSession !== leaseSession) {
    preserveScene(boardId, scene, origin);
    throw new Error(
      "A previous editing session is still finishing. Your scene is kept in recovery.",
    );
  }
  if (!pipe) {
    pipe = {
      generationId: expectedGeneration,
      running: false,
      queue: new Map(),
      waiters: [],
      epoch,
      client,
      origin,
      scene,
      recoveryPending: false,
      cancelled: false,
      leaseSession: leaseSession || crypto.randomUUID(),
      sourceSession: leaseSession,
    };
    pipelines.set(boardId, pipe);
  }
  const updates = new Map<string, QueuedFieldPatch>();
  const baselineById = new Map(
    (baseline || state.elements)
      .filter((record) => record.boardId === boardId)
      .map((record) => [record.id, record]),
  );
  for (const element of scene) {
    const existing = baselineById.get(element.id),
      queued = pipe.queue.get(element.id);
    if (
      queued &&
      sceneFingerprint(queued.element) === sceneFingerprint(element)
    )
      continue;
    if (
      !queued &&
      existing &&
      sceneFingerprint(JSON.parse(existing.json)) ===
        sceneFingerprint(element) &&
      existing.deleted === !!element.isDeleted
    )
      continue;
    if (!existing && element.isDeleted) continue;
    if (
      element.type === "image" &&
      typeof element.fileId === "string" &&
      !assetCache.has(assetKey(boardId, element.fileId, origin)) &&
      !rows("boardAssets").some(
        (a) => a.boardId === boardId && a.id === element.fileId,
      )
    ) {
      preserveScene(boardId, scene, origin);
      throw fail(
        new Error(
          "This image has not been uploaded. Use Upload image or paste an image file before saving.",
        ),
      );
    }
    updates.set(element.id, {
      element,
      revision: queued?.revision ?? existing?.revision ?? 0,
      fields: queued?.fields || fieldsOf(existing),
      groups:
        (queued?.groups || 0) |
        (!existing || existing.deleted !== !!element.isDeleted
          ? ALL
          : changedGroups(JSON.parse(existing.json), element)),
    });
  }
  // A gesture is one atomic command. Never silently divide a reference graph or
  // large multi-object move into independently committed partial commands.
  if (
    updates.size > 500 ||
    new Set([...pipe.queue.keys(), ...updates.keys()]).size > 500
  ) {
    pipe.scene = scene;
    pipe.recoveryPending = true;
    preserveScene(boardId, scene, origin);
    throw fail(
      new Error(
        "This edit changes more than 500 objects. It was not submitted. Download recovery or use the server version, then edit a smaller selection.",
      ),
    );
  }
  // A later gesture may be queued behind an unacknowledged command. Persist
  // that newer draft too; receipt reconciliation must only clear matching data.
  if (pipe.running && !preserveScene(boardId, scene, origin))
    throw fail(
      new Error(
        "The queued draft could not be preserved. Download recovery before leaving.",
      ),
    );
  pipe.scene = scene;
  updates.forEach((value, key) => pipe!.queue.set(key, value));
  if (!pipe.queue.size && !pipe.running) return;
  const promise = new Promise<void>((resolve, reject) =>
    pipe!.waiters.push({ resolve, reject }),
  );
  if (!pipe.running) void flushScene(boardId, pipe);
  return promise;
}
async function flushScene(boardId: string, pipe: Pipeline) {
  pipe.running = true;
  try {
    while (pipe.queue.size) {
      if (
        pipe.cancelled ||
        pipe.epoch !== sessionEpoch ||
        pipe.client !== connection
      )
        throw new Error(
          "The editing session changed. No remaining edits were submitted.",
        );
      const entries = Array.from(pipe.queue.entries());
      if (entries.length > 500)
        throw new Error(
          "The edit exceeds the 500-object atomic command limit.",
        );
      entries.forEach(([id]) => pipe.queue.delete(id));
      const batch = entries.filter(([id, patch]) => {
        const current = currentElement(boardId, id);
        if (current && current.deleted === !!patch.element.isDeleted) {
          const fields = fieldsOf(current),
            json = JSON.parse(current.json);
          for (const [mask, field] of [
            [1, "geometry"],
            [2, "style"],
            [4, "text"],
            [8, "structure"],
          ] as const)
            if (
              fields[field] === patch.fields[field] &&
              groupsEqual(json, patch.element, mask)
            )
              patch.groups &= ~mask;
        }
        return patch.groups !== 0;
      });
      if (!batch.length) continue;
      await invoke(
        pipe.generationId ? "applySceneGeneration" : "applySceneFields",
        {
          boardId,
          ...(pipe.generationId ? { generationId: pipe.generationId } : {}),
          ...(pipe.leaseSession ? { sessionId: pipe.leaseSession } : {}),
          ...op(),
          patches: batch.map(([id, p]) => ({
            id,
            json: JSON.stringify(p.element),
            expectedRevision: BigInt(p.revision),
            geometry: BigInt(p.fields.geometry),
            style: BigInt(p.fields.style),
            text: BigInt(p.fields.text),
            structure: BigInt(p.fields.structure),
            groups: p.groups,
            deleted: !!p.element.isDeleted,
          })),
        },
        false,
        { boardId, scene: pipe.scene },
      );
      if (
        pipe.cancelled ||
        pipe.epoch !== sessionEpoch ||
        pipe.client !== connection
      )
        throw new Error(
          "The editing session changed after a command was submitted. Its receipt must be checked before recovery.",
        );
      for (const [id, p] of batch) {
        const queued = pipe.queue.get(id);
        const committed = currentElement(boardId, id);
        if (queued && committed) {
          const next = rebaseQueued(queued, p, committed);
          if (next.groups) pipe.queue.set(id, next);
          else pipe.queue.delete(id);
        }
      }
    }
    if (!pipe.recoveryPending)
      localStorage.removeItem(recoveryKey(boardId, pipe.origin));
    pipe.waiters.splice(0).forEach((w) => w.resolve());
  } catch (error) {
    const stored = preserveScene(boardId, pipe.scene, pipe.origin);
    pipe.recoveryPending = true;
    pipe.queue.clear();
    const failure = new Error(
      (error instanceof Error ? error.message : String(error)) +
        (stored
          ? ""
          : " Browser recovery storage is full; download recovery before leaving."),
    );
    pipe.waiters.splice(0).forEach((w) => w.reject(failure));
    if (pipe.epoch === sessionEpoch && pipe.client === connection) {
      fail(failure);
      refresh();
    }
  } finally {
    pipe.running = false;
    if (pipelines.get(boardId) === pipe) pipelines.delete(boardId);
  }
}
async function createBoard(
  title: string,
  elements: SceneElement[] = [],
  importing = false,
  workspaceId = state.selectedWorkspaceId,
) {
  const scope = pinSession();
  const boardId = crypto.randomUUID();
  await invoke(workspaceId ? "createWorkspaceBoard" : "createBoard", {
    ...(workspaceId ? { workspaceId } : {}),
    boardId,
    title: title.trim() || "Untitled board",
  });
  scope.check();
  if (importing) emit({ importingBoardId: boardId });
  selectBoard(boardId);
  try {
    await boardReady;
    scope.check();
  } catch (error) {
    if (importing && state.importingBoardId === boardId)
      emit({ importingBoardId: null });
    throw error;
  }
  if (elements.length)
    await stageScene(
      boardId,
      elements.map(normalizeElement),
      "Initial board scene",
    );
  return boardId;
}
async function createBoardFromDraft(
  boardId: string,
  title: string,
  plan: AiBoardPlan,
  workspaceId: string,
) {
  const scope = pinSession();
  if (state.boards.some((board) => board.id === boardId)) return boardId;
  if (state.pendingCommands.some((command) => command.boardId === boardId))
    throw new Error(
      "Resolve the interrupted board creation before trying again.",
    );
  title = title.trim() || plan.title;
  await invoke("createBoardWithScene", {
    boardId,
    workspaceId,
    title,
    ...op(),
    patches: generatedBoardElements(plan, title).map((element) => ({
      id: element.id,
      json: JSON.stringify(normalizeElement(element)),
      expectedRevision: 0n,
      deleted: false,
    })),
  });
  scope.check();
  return boardId;
}
async function stageScene(
  boardId: string,
  elements: SceneElement[],
  label: string,
) {
  const generationId = crypto.randomUUID(),
    epoch = sessionEpoch;
  const board = state.boards.find((b) => b.id === boardId);
  if (!board) throw new Error("Board unavailable for staging.");
  const check = () => {
    if (epoch !== sessionEpoch)
      throw new Error(
        "Connection changed while staging. Reconnect to review or cancel the incomplete import.",
      );
  };
  await invoke("beginSceneGeneration", {
    boardId,
    generationId,
    expectedRevision: BigInt(board.revision),
    expectedCount: elements.length,
    label,
  });
  let batch: Array<{ id: string; json: string }> = [],
    bytes = 0;
  for (const element of elements) {
    const json = JSON.stringify(element),
      size = new TextEncoder().encode(json).length;
    if (batch.length && (batch.length >= 250 || bytes + size > 500 * 1024)) {
      check();
      await invoke("stageSceneElements", {
        boardId,
        generationId,
        elements: batch,
      });
      batch = [];
      bytes = 0;
    }
    batch.push({ id: element.id, json });
    bytes += size;
  }
  if (batch.length) {
    check();
    await invoke("stageSceneElements", {
      boardId,
      generationId,
      elements: batch,
    });
  }
  check();
  await invoke("activateSceneGeneration", { boardId, generationId, ...op() });
}
async function restoreSnapshot(id: string) {
  const snapshot = state.snapshots.find((s) => s.id === id);
  if (!snapshot) throw new Error("Checkpoint unavailable.");
  const boardId = snapshot.boardId,
    generationId = crypto.randomUUID(),
    epoch = sessionEpoch;
  emit({ importingBoardId: boardId });
  try {
    if (snapshot.archiveId) {
      const response = await fetch(
        instanceApi(
          `/api/archives/${encodeURIComponent(boardId)}/${snapshot.archiveId}`,
        ),
        { headers: getBearer(), redirect: "error" },
      );
      if (!response.ok)
        throw new Error(
          "The archived checkpoint is unavailable. Ask the operator to check archive storage and backups.",
        );
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (
        bytes.length > 64 * 1024 * 1024 ||
        (await sha256(bytes)) !== snapshot.sha256
      )
        throw new Error("Archived checkpoint checksum mismatch.");
      const archive = JSON.parse(new TextDecoder().decode(bytes));
      if (
        archive.format !== 1 ||
        archive.kind !== "snapshot" ||
        archive.boardId !== boardId ||
        archive.sourceId !== id
      )
        throw new Error("Archived checkpoint identity mismatch.");
      const records = archive.elements || JSON.parse(archive.elementsJson);
      if (!Array.isArray(records) || records.length > 10000)
        throw new Error("Invalid archived checkpoint scene.");
      const elements = records
        .filter((r) => !r.deleted)
        .map((r) => JSON.parse(r.json) as SceneElement);
      if (epoch !== sessionEpoch)
        throw new Error("Connection changed before archived restore.");
      await stageScene(boardId, elements, "Restore archived checkpoint");
      return;
    }
    await invoke("beginSnapshotGeneration", { id, generationId });
    const generation = rows("mySceneGenerations").find(
      (g) => g.boardId === boardId && g.generationId === generationId,
    );
    if (!generation)
      throw new Error(
        "Checkpoint staging did not become visible. Reconnect to review the staged restore.",
      );
    for (
      let offset = generation.receivedCount;
      offset < generation.expectedCount;

    ) {
      if (epoch !== sessionEpoch)
        throw new Error(
          "Connection changed during restore. The existing board is still available.",
        );
      await invoke("stageSnapshotBatch", {
        id,
        generationId,
        offset,
        count: Math.min(250, generation.expectedCount - offset),
      });
      const next = rows("mySceneGenerations").find(
        (g) => g.boardId === boardId && g.generationId === generationId,
      )?.receivedCount;
      if (typeof next !== "number" || next <= offset)
        throw new Error(
          "Restore progress did not advance. Reconnect to review the incomplete restore.",
        );
      offset = next;
    }
    if (epoch !== sessionEpoch)
      throw new Error("Connection changed before restore activation.");
    await invoke("activateSceneGeneration", { boardId, generationId, ...op() });
  } finally {
    if (epoch === sessionEpoch) emit({ importingBoardId: null });
  }
}
const getBearer = () => ({ Authorization: `Bearer ${currentToken}` });
async function fetchAsset(
  boardId: string,
  assetId: string,
  origin: SceneOrigin = sceneOrigin(),
) {
  const scope = pinSession(origin),
    token = currentToken;
  const key = assetKey(boardId, assetId, origin);
  const cached = assetCache.get(key);
  if (cached) return cached;
  const response = await fetch(
    instanceApi(
      `/api/assets/${encodeURIComponent(boardId)}/${encodeURIComponent(assetId)}`,
    ),
    { headers: { Authorization: `Bearer ${token}` }, redirect: "error" },
  );
  scope.check();
  if (!response.ok)
    throw fail(new Error(`Image could not be loaded (${response.status}).`));
  const blob = await response.blob();
  const dataURL = await new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
  const asset = { id: assetId, dataURL, mimeType: blob.type };
  scope.check();
  assetCache.set(key, asset);
  return asset;
}
export async function loadBoardAssets(
  boardId: string,
  origin: SceneOrigin = sceneOrigin(),
) {
  const scope = pinSession(origin);
  const assets = await Promise.all(
    rows("boardAssets")
      .filter((r) => r.boardId === boardId)
      .map((r) => fetchAsset(boardId, r.id, origin)),
  );
  scope.check();
  return assets;
}
async function uploadAsset(
  boardId: string,
  file: File,
  origin: SceneOrigin = sceneOrigin(),
) {
  const scope = pinSession(origin),
    token = currentToken;
  validateImage(new Uint8Array(await file.arrayBuffer()), file.type);
  scope.check();
  const response = await fetch(
    instanceApi(`/api/assets/${encodeURIComponent(boardId)}`),
    {
      method: "POST",
      redirect: "error",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": file.type },
      body: file,
    },
  );
  scope.check();
  if (!response.ok) throw fail(new Error(await response.text()));
  const result = await response.json();
  scope.check();
  return fetchAsset(boardId, result.id, origin);
}
async function copyBoard(boardId: string, title?: string) {
  const scope = pinSession(),
    workspaceId = state.selectedWorkspaceId;
  if (state.selectedBoardId !== boardId) {
    selectBoard(boardId);
    await boardReady;
    scope.check();
  }
  const source = state.boards.find((b) => b.id === boardId);
  if (!source) throw new Error("Board not found.");
  const sourceElements = state.elements
    .filter((e) => e.boardId === boardId && !e.deleted)
    .map((e) => JSON.parse(e.json) as SceneElement);
  const assets = await loadBoardAssets(boardId, scope.origin);
  scope.check();
  const newId = await createBoard(
    title || `${source.title} (copy)`,
    [],
    false,
    workspaceId,
  );
  scope.check();
  try {
    const fileIds = new Map<string, string>();
    for (const asset of assets) {
      const blob = await fetch(asset.dataURL).then((r) => r.blob());
      const saved = await uploadAsset(
        newId,
        new File([blob], asset.id, { type: asset.mimeType }),
        scope.origin,
      );
      fileIds.set(asset.id, saved.id);
    }
    const remap = new Map(
      sourceElements.map((e) => [e.id, crypto.randomUUID()]),
    );
    await stageScene(
      newId,
      remapElementIds(sourceElements, remap).map((e) => ({
        ...e,
        ...(typeof e.fileId === "string"
          ? { fileId: fileIds.get(e.fileId) || e.fileId }
          : {}),
      })),
      "Duplicate board",
    );
    scope.check();
    return newId;
  } catch (error) {
    if (!scope.current()) throw error;
    try {
      await invoke("archiveBoard", { boardId: newId, archived: true });
    } catch {
      /* Reconnect may be needed to clean up. */
    }
    selectBoard(null);
    throw fail(
      new Error(
        "Copy interrupted. Inspect Trash and the workspace after reconnecting. " +
          (error instanceof Error ? error.message : String(error)),
      ),
    );
  }
}
async function exportBoard(boardId: string) {
  const scope = pinSession();
  if (state.selectedBoardId !== boardId) {
    selectBoard(boardId);
    await boardReady;
    scope.check();
  }
  const board = state.boards.find((b) => b.id === boardId);
  if (!board) throw new Error("Board unavailable.");
  if (state.pendingCount || pipelines.get(boardId)?.running)
    throw fail(
      new Error("Wait for changes to finish saving before exporting."),
    );
  const scene = state.elements
    .filter((e) => e.boardId === boardId && !e.deleted)
    .map((e) => JSON.parse(e.json));
  const comments = state.comments
      .filter((c) => c.boardId === boardId)
      .map((comment) => ({
        ...comment,
        replies: state.commentReplies
          .filter(
            (reply) =>
              reply.boardId === boardId && reply.threadId === comment.id,
          )
          .sort(
            (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
          ),
      })),
    actionItems = state.actionItems.filter((a) => a.boardId === boardId);
  const files: Record<string, Uint8Array> = {};
  const assets = await loadBoardAssets(boardId, scope.origin);
  const assetManifest: Row[] = [];
  for (const a of assets) {
    const buffer: ArrayBuffer = await (await fetch(a.dataURL)).arrayBuffer();
    const bytes = new Uint8Array(buffer);
    files[`assets/${a.id}`] = bytes;
    assetManifest.push({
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
        elements: scene,
        comments,
        actionItems,
        assets: assetManifest,
      },
      null,
      2,
    ),
  );
  if (
    Object.values(files).reduce((total, file) => total + file.length, 0) >
    100 * 1024 * 1024
  )
    throw fail(
      new Error("This board exceeds the 100 MB portable archive limit."),
    );
  const bytes = zipSync(files, { level: 6 });
  scope.check();
  download(
    new Blob([bytes as BlobPart], { type: "application/zip" }),
    `${board.title.replace(/[^a-z0-9-]/gi, "_")}.canvas`,
  );
}
const download = saveFile;
async function importBoard(file: File) {
  const scope = pinSession(),
    epoch = scope.epoch,
    workspaceId = state.selectedWorkspaceId;
  const ownedInvoke = async (name: string, args: Row) => {
    scope.check();
    await invoke(name, args);
    scope.check();
  };
  if (file.size > 100 * 1024 * 1024)
    throw fail(new Error("Import files must be below 100 MB."));
  const doc = await readArchive(
    new Uint8Array(await file.arrayBuffer()),
    file.name,
  );
  // Validation, including every image checksum and metadata field, precedes creation.
  scope.check();
  const newId = crypto.randomUUID();
  try {
    await ownedInvoke("beginPortableImport", {
      boardId: newId,
      workspaceId,
      title: doc.title,
      expectedElements: doc.elements.length,
      expectedAssets: doc.assets.length,
      expectedComments: doc.comments.length,
      expectedReplies: doc.comments.reduce(
        (count, comment) => count + comment.replies.length,
        0,
      ),
      expectedActions: doc.actionItems.length,
    });
    emit({ importingBoardId: newId });
    selectBoard(newId);
    await boardReady;
    scope.check();
    if (doc.folder)
      await ownedInvoke("updateBoard", {
        boardId: newId,
        title: doc.title,
        folder: doc.folder,
      });
    const assetIds = new Map<string, string>();
    for (const asset of doc.assets) {
      const saved = await uploadAsset(
        newId,
        new File([asset.bytes as BlobPart], asset.id, { type: asset.mimeType }),
        scope.origin,
      );
      assetIds.set(asset.id, saved.id);
    }
    const remap = new Map(doc.elements.map((e) => [e.id, crypto.randomUUID()]));
    const elements = remapElementIds(doc.elements, remap).map((e) => ({
      ...e,
      ...(typeof e.fileId === "string"
        ? { fileId: assetIds.get(e.fileId) }
        : {}),
    }));
    await stageScene(newId, elements, "Archive import");
    for (const comment of doc.comments) {
      const commentId = crypto.randomUUID();
      await ownedInvoke("stagePortableImportRecord", {
        boardId: newId,
        id: commentId,
        kind: "comment",
        json: JSON.stringify({
          body: comment.body,
          x: comment.x,
          y: comment.y,
          elementId: remap.get(comment.elementId) || "",
          replies: comment.replies.map((reply) => reply.body),
          resolved: comment.resolved,
        }),
      });
    }
    for (const item of doc.actionItems) {
      const itemId = crypto.randomUUID();
      await ownedInvoke("stagePortableImportRecord", {
        boardId: newId,
        id: itemId,
        kind: "action",
        json: JSON.stringify(item),
      });
    }
    await ownedInvoke("finalizePortableImport", { boardId: newId });
    return newId;
  } catch (error) {
    if (!scope.current()) throw error;
    // The server keeps unfinished destinations private even if this browser
    // disconnects. A lost final acknowledgement may mean a complete import.
    try {
      await invoke("cancelPortableImport", { boardId: newId });
    } catch {
      // Cancellation cannot hide an already published import, and does not
      // need to succeed for the server's quarantine to protect partial data.
    }
    selectBoard(null);
    throw fail(
      new Error(
        `Import interrupted. Unfinished imports remain private to you. If the final acknowledgement was lost, the complete board may already be available; inspect it after reconnecting. ${error instanceof Error ? error.message : String(error)}`,
      ),
    );
  } finally {
    if (epoch === sessionEpoch) emit({ importingBoardId: null });
  }
}
const PRESENCE_INTERVAL_MS = 80;
let lastPresence = 0;
let presenceTimer: ReturnType<typeof setTimeout> | undefined;
let pendingPresence:
  | { boardId: string; x: number; y: number; selectedIds: string[] }
  | undefined;
function flushPresence() {
  presenceTimer = undefined;
  const next = pendingPresence;
  pendingPresence = undefined;
  if (!next || state.status !== "online") return;
  lastPresence = performance.now();
  void invoke("updatePresence", next, true).catch(() => {});
}
export const actions: CanvasActions = {
  async listSecurityReports() {
    const scope = pinSession();
    const response = await fetch(
      instanceApi("/api/operator/security-reports"),
      {
        headers: getBearer(),
        redirect: "error",
      },
    );
    scope.check();
    if (!response.ok)
      throw new Error(`Private report inbox unavailable (${response.status}).`);
    const reports = await response.json();
    scope.check();
    if (!Array.isArray(reports))
      throw new Error("Invalid private report response.");
    return reports;
  },
  async setSecurityReportStatus(id, closed) {
    const scope = pinSession();
    const response = await fetch(
      instanceApi(`/api/operator/security-reports/${encodeURIComponent(id)}`),
      {
        method: "POST",
        redirect: "error",
        headers: { ...getBearer(), "Content-Type": "application/json" },
        body: JSON.stringify({ closed }),
      },
    );
    scope.check();
    if (!response.ok)
      throw new Error(`Report status update failed (${response.status}).`);
  },
  async deleteSecurityReport(id) {
    const scope = pinSession();
    const response = await fetch(
      instanceApi(`/api/operator/security-reports/${encodeURIComponent(id)}`),
      { method: "DELETE", headers: getBearer(), redirect: "error" },
    );
    scope.check();
    if (!response.ok)
      throw new Error(`Closed report deletion failed (${response.status}).`);
  },
  refreshDiagnostics: () => invoke("refreshDiagnostics", {}),
  configureResources: (json) => invoke("configureResources", { json }),
  connect: (endpoint = state.endpoint, database = state.database, token) =>
    state.instance && endpoint === state.endpoint && database === state.database
      ? connectInstance(state.instance.origin, state.instance.id, token)
      : connect(endpoint, database, token),
  connectInstance: (address, expectedId) =>
    connectInstance(address, expectedId),
  reconnect: () => reconnect(),
  joinInstance,
  async createOrganizationInvite(label, hours) {
    const instance = state.instance;
    if (!instance)
      throw new Error(
        "Connect using the Canvas instance’s browser address first.",
      );
    const token = randomInviteToken();
    await invoke("createOrganizationInvite", {
      id: crypto.randomUUID(),
      token,
      label,
      hours,
    });
    return instanceInviteLink(location.origin, {
      origin: instance.origin,
      instanceId: instance.id,
      kind: "organization",
      token,
    });
  },
  revokeOrganizationInvite: (id) => invoke("revokeOrganizationInvite", { id }),
  invitationLink,
  async retryCommand(key) {
    const entry = journalCache.find((entry) => entry.key === key),
      command = entry?.command;
    if (
      !command ||
      !receiptReady ||
      retryWindow(command, serverTime(state.serverClock)) !== "retryable"
    )
      throw fail(
        new Error(
          "This saved command cannot be retried safely. Download recovery and compare it with the server version.",
        ),
      );
    if (
      command.kind !== "createBoardWithScene" &&
      !state.boards.some((board) => board.id === command.boardId)
    )
      throw fail(new Error("You no longer have access to this board."));
    if (
      rows("myReceipts").some(
        (receipt) =>
          receipt.opId === command.opId && receipt.boardId === command.boardId,
      )
    ) {
      forgetCommand(command);
      await clearAcknowledgedRecovery(command);
      showCommandRecovery();
      return;
    }
    const args = commandArguments(command);
    if (command.kind === "createBoardWithScene") {
      const scope = pinSession(command.origin);
      await invoke(command.kind, args, false, {
        boardId: command.boardId,
        command,
      });
      scope.check();
      selectBoard(command.boardId);
      return;
    }
    const epoch = sessionEpoch;
    let acquired: string[] = [];
    let fieldTargets: Array<{ elementId: string; groups: number }> = [];
    try {
      if (state.selectedBoardId !== command.boardId)
        selectBoard(command.boardId);
      await boardReady;
      if (epoch !== sessionEpoch || !sameOrigin(command.origin, sceneOrigin()))
        throw new DisconnectedError(
          "Identity changed while checking command recovery.",
        );
      if (
        command.kind === "restoreSnapshot" &&
        !state.snapshots.some(
          (snapshot) =>
            snapshot.id === args.id && snapshot.boardId === command.boardId,
        )
      )
        throw fail(
          new Error(
            "The saved checkpoint is no longer available on this board.",
          ),
        );
      if (
        (command.kind === "applySceneFields" ||
          command.kind === "applySceneGeneration") &&
        Array.isArray(args.patches)
      ) {
        fieldTargets = leaseTargets(
          args.patches
            .filter((patch) =>
              rows("boardElements").some(
                (element) =>
                  element.boardId === command.boardId &&
                  element.elementId === patch.id &&
                  !element.deleted,
              ),
            )
            .flatMap((patch) => leaseTokens(patch.id, patch.groups)),
        );
        if (fieldTargets.length)
          await invoke(
            "acquireFieldLeases",
            {
              boardId: command.boardId,
              sessionId: args.sessionId,
              targets: fieldTargets,
            },
            true,
          );
      } else if (
        command.kind === "applySceneSession" &&
        Array.isArray(args.patches)
      ) {
        acquired = args.patches
          .filter((patch) =>
            rows("boardElements").some(
              (element) =>
                element.boardId === command.boardId &&
                element.elementId === patch.id &&
                !element.deleted,
            ),
          )
          .map((patch) => patch.id);
        if (acquired.length)
          await invoke(
            "acquireEditLeases",
            {
              boardId: command.boardId,
              sessionId: args.sessionId,
              elementIds: acquired,
            },
            true,
          );
      }
      if (epoch !== sessionEpoch || !sameOrigin(command.origin, sceneOrigin()))
        throw new DisconnectedError("Identity changed before command retry.");
      await invoke(command.kind, args, false, {
        boardId: command.boardId,
        command,
      });
      await clearAcknowledgedRecovery(command);
    } finally {
      if (
        acquired.length &&
        epoch === sessionEpoch &&
        sameOrigin(command.origin, sceneOrigin())
      )
        await invoke(
          "releaseEditLeases",
          {
            boardId: command.boardId,
            sessionId: args.sessionId,
            elementIds: acquired,
          },
          true,
        ).catch(() => {});
      if (
        fieldTargets.length &&
        epoch === sessionEpoch &&
        sameOrigin(command.origin, sceneOrigin())
      )
        await invoke(
          "releaseFieldLeases",
          {
            boardId: command.boardId,
            sessionId: args.sessionId,
            targets: fieldTargets,
          },
          true,
        ).catch(() => {});
      showCommandRecovery();
    }
  },
  discardCommand(key) {
    const entry = journalCache.find((entry) => entry.key === key);
    if (!entry || (entry.command && inFlightCommands.has(entry.command.opId)))
      return;
    localStorage.removeItem(key);
    journalCache = journalCache.filter((entry) => entry.key !== key);
    showCommandRecovery();
  },
  downloadCommandRecovery(key) {
    const entry = journalCache.find((entry) => entry.key === key);
    if (!entry) return;
    const scene = entry.command
      ? localStorage.getItem(recoveryKey(entry.command.boardId, sceneOrigin()))
      : null;
    download(
      new Blob(
        [
          JSON.stringify(
            {
              format: "canvas-command-recovery",
              version: 1,
              command: entry.raw,
              scene: scene || null,
            },
            null,
            2,
          ),
        ],
        { type: "application/json" },
      ),
      "canvas-command-recovery.json",
    );
  },
  disconnect() {
    abortPipelines();
    receiptReady = false;
    ++sessionEpoch;
    connection?.disconnect();
    connection = undefined;
    emit({ status: "offline" });
  },
  clearError() {
    emit({ error: "" });
  },
  async setName(name) {
    await invoke("setProfile", { name });
    localStorage.setItem("canvas.name", JSON.stringify(name));
    emit({ displayName: name });
  },
  async signIn() {
    const oidc = state.instance
      ? state.instance.oidc
      : isLocalBackend()
        ? runtimeConfig?.oidc
        : null;
    if (!oidc)
      throw fail(new Error("This server has not enabled account sign-in."));
    await startSignIn(oidc, connectionTarget());
  },
  signOut() {
    localStorage.removeItem(tokenKey());
    actions.disconnect();
    currentToken = "";
    clearContent();
    emit({ identity: "", displayName: "" });
  },
  selectBoard,
  activateGeneration: (boardId, generationId) =>
    invoke("activateSceneGeneration", { boardId, generationId, ...op() }),
  // Not journaled: updates are idempotent and the text box keeps them until accepted.
  mergeText: (boardId, elementId, sessionId, epoch, update) =>
    invoke(
      "mergeText",
      {
        boardId,
        generationId: boardGeneration(boardId),
        sessionId,
        elementId,
        epoch,
        update,
        ...op(),
      },
      true,
    ),
  cancelGeneration: (boardId, generationId) =>
    invoke("cancelSceneGeneration", { boardId, generationId }),
  recoverWorkspaceBoard: (boardId, identity) =>
    invoke("recoverWorkspaceBoard", {
      boardId,
      newOwner: Identity.fromString(identity),
    }),
  transferWorkspaceOwnership: (workspaceId, identity) =>
    invoke("transferWorkspaceOwnership", {
      workspaceId,
      identity: Identity.fromString(identity),
    }),
  selectWorkspace(id) {
    selectBoard(null);
    emit({ selectedWorkspaceId: id });
  },
  async createWorkspace(name) {
    const workspaceId = crypto.randomUUID();
    await invoke("createWorkspace", { workspaceId, name });
    emit({ selectedWorkspaceId: workspaceId });
  },
  renameWorkspace: (workspaceId, name) =>
    invoke("renameWorkspace", { workspaceId, name }),
  setWorkspaceMember: (workspaceId, identity, role) =>
    invoke("setWorkspaceMember", {
      workspaceId,
      identity: Identity.fromString(identity),
      role,
    }),
  async createWorkspaceInvite(workspaceId, name, identity, role, days) {
    const now = serverTime(state.serverClock);
    if (now === null)
      throw new Error("Wait for the server clock before inviting a member.");
    const token = randomInviteToken();
    await invoke("createWorkspaceInvite", {
      workspaceId,
      id: crypto.randomUUID(),
      token,
      name,
      target: identity.trim() ? [Identity.fromString(identity.trim())] : [],
      role,
      expiresAt: BigInt(Math.floor(now + days * 86400000)),
    });
    return invitationLink("workspace", token);
  },
  revokeWorkspaceInvite: (id) => invoke("revokeWorkspaceInvite", { id }),
  redeemWorkspaceInvite: (token) => invoke("redeemWorkspaceInvite", { token }),
  moveBoardWorkspace: (boardId, workspaceId) =>
    invoke("moveBoardWorkspace", { boardId, workspaceId }),
  createFolder: (name) =>
    invoke("createFolder", {
      id: crypto.randomUUID(),
      workspaceId: state.selectedWorkspaceId,
      name,
    }),
  updateFolder: (id, name, remove) =>
    invoke("updateFolder", { id, name, remove }),
  createBoard,
  authorizeBoardDraft: (workspaceId) =>
    invoke("authorizeBoardDraft", { workspaceId }, true),
  createBoardFromDraft,
  updateBoard: (boardId, title, folder) =>
    invoke("updateBoard", { boardId, title, folder }),
  archiveBoard: (boardId, archived) =>
    invoke("archiveBoard", { boardId, archived }),
  duplicateBoard: copyBoard,
  toggleFavorite(boardId) {
    void invoke("toggleFavorite", { boardId }).catch(() => {});
  },
  saveScene,
  resolveOffline(boardId, choice) {
    const key = outboxKey(boardId, sceneOrigin());
    const outbox = readOutbox(localStorage, key);
    if (!outbox) return;
    writeOutbox(
      localStorage,
      key,
      resolveConflicts(
        outbox,
        serverElements(boardId),
        boardGeneration(boardId),
        choice,
      ),
    );
    offlineRejected = "";
    emit({ error: "" });
    refresh();
  },
  acquireFieldLeases: (boardId, sessionId, targets, origin) => {
    if (!sameOrigin(origin, sceneOrigin()))
      throw new Error("Editing identity changed.");
    return invoke("acquireFieldLeases", { boardId, sessionId, targets }, true);
  },
  releaseFieldLeases: (boardId, sessionId, targets, origin) => {
    if (!sameOrigin(origin, sceneOrigin()) || state.status !== "online")
      return Promise.resolve();
    return invoke("releaseFieldLeases", { boardId, sessionId, targets }, true);
  },
  acquireEditLeases: (boardId, sessionId, elementIds, origin) => {
    if (
      origin.endpoint !== state.endpoint ||
      origin.database !== state.database ||
      origin.identity !== state.identity
    )
      throw new Error("Editing identity changed.");
    return invoke(
      "acquireEditLeases",
      { boardId, sessionId, elementIds },
      true,
    );
  },
  releaseEditLeases: (boardId, sessionId, elementIds, origin) => {
    if (
      origin.endpoint !== state.endpoint ||
      origin.database !== state.database ||
      origin.identity !== state.identity ||
      state.status !== "online"
    )
      return Promise.resolve();
    return invoke(
      "releaseEditLeases",
      { boardId, sessionId, elementIds },
      true,
    );
  },
  undo: (boardId) => invoke("undo", { boardId, ...op() }),
  redo: (boardId) => invoke("redo", { boardId, ...op() }),
  updatePresence(boardId, x, y, selectedIds) {
    if (state.status !== "online") return;
    // At most one send per interval, and always the newest position: a cursor
    // that stops inside the interval still gets its final position sent.
    pendingPresence = { boardId, x, y, selectedIds };
    const wait = PRESENCE_INTERVAL_MS - (performance.now() - lastPresence);
    if (wait <= 0) flushPresence();
    else presenceTimer ??= setTimeout(flushPresence, wait);
  },
  addComment: (boardId, body, x = 0, y = 0, elementId = "") =>
    invoke("addComment", {
      boardId,
      id: crypto.randomUUID(),
      body,
      x,
      y,
      elementId,
    }),
  resolveComment: (id, resolved) => invoke("resolveComment", { id, resolved }),
  replyToComment: (threadId, body) =>
    invoke("replyToComment", { threadId, id: crypto.randomUUID(), body }),
  grantMember: (boardId, identity, role) =>
    invoke("grantMember", {
      boardId,
      identity: Identity.fromString(identity),
      role,
    }),
  revokeMember: (boardId, identity) =>
    invoke("revokeMember", {
      boardId,
      identity: Identity.fromString(identity),
    }),
  async createInvite(boardId, role, hours) {
    const token = randomInviteToken();
    await invoke("createInvite", {
      boardId,
      id: crypto.randomUUID(),
      token,
      role,
      hours,
    });
    return token;
  },
  revokeInvite: (id) => invoke("revokeInvite", { id }),
  redeemInvite: (token) => invoke("redeemInvite", { token }),
  saveSnapshot: (boardId, label) =>
    invoke("saveSnapshot", { boardId, id: crypto.randomUUID(), label }),
  renameSnapshot: (id, label) => invoke("renameSnapshot", { id, label }),
  restoreSnapshot,
  setTimer: (boardId, seconds) => invoke("setTimer", { boardId, seconds }),
  startVoting: (boardId, budget) => invoke("startVoting", { boardId, budget }),
  endVoting: (boardId) => invoke("endVoting", { boardId }),
  castVote: (boardId, elementId) =>
    invoke("castVote", { boardId, elementId, id: crypto.randomUUID() }),
  setPrivateWriting: (boardId, enabled) =>
    invoke("setPrivateWriting", { boardId, enabled }),
  saveDraft: (boardId, body) => invoke("saveDraft", { boardId, body }),
  revealDrafts: (boardId) => invoke("revealDrafts", { boardId }),
  presentFrame: (boardId, frameId) =>
    invoke("presentFrame", { boardId, frameId }),
  addActionItem: (boardId, body, assignee) =>
    invoke("addActionItem", {
      boardId,
      id: crypto.randomUUID(),
      body,
      assignee,
    }),
  toggleActionItem: (id, done) => invoke("toggleActionItem", { id, done }),
  exportBoard,
  importBoard,
  uploadAsset,
};
async function initialize() {
  const initialEpoch = sessionEpoch;
  const initialRequest = instanceConnectionRequest;
  const startupCanConnect = () =>
    initialEpoch === sessionEpoch &&
    initialRequest === instanceConnectionRequest;
  const awaitingConfirmation = () =>
    new URLSearchParams(location.hash.slice(1)).has("join") ||
    !!parseInstanceSetup(location.hash);
  window.addEventListener("storage", (event) => {
    if (!event.key || event.key.startsWith("canvas.command:")) {
      loadJournal();
      reconcileJournal();
    }
  });
  window.addEventListener("offline", () => emit({ status: "offline" }));
  window.addEventListener("online", () => {
    if (connection?.isActive) {
      emit({ status: "online" });
      refresh();
    } else if (!awaitingConfirmation()) {
      void reconnect().catch(fail);
    }
  });
  try {
    const response = await fetch("/api/config");
    if (response.ok) {
      runtimeConfig = await response.json();
      if (startupCanConnect()) {
        if (
          runtimeConfig?.spacetimeUri &&
          !localStorage.getItem("canvas.connection")
        )
          emit({
            endpoint: runtimeConfig.spacetimeUri,
            database: runtimeConfig.database,
          });
        emit({ authEnabled: !!runtimeConfig?.oidc });
      }
    }
  } catch {
    /* Direct development server remains configurable. */
  }
  emit({
    invitationEntry: runtimeConfig?.invitationEntry === true,
    backendDownload: runtimeConfig?.backendDownload === true,
  });
  try {
    const auth = await finishSignIn();
    if (startupCanConnect() && (auth || !awaitingConfirmation()))
      await reconnect(auth);
  } catch (error) {
    if (!(error instanceof DisconnectedError)) fail(error);
  }
}
export function useCanvas() {
  const snapshot = useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => state,
  );
  useEffect(() => {
    if (!initialized) {
      initialized = true;
      void initialize();
    }
  }, []);
  return { state: snapshot, actions };
}
