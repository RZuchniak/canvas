import type { ClockSample } from "./clock";
import type { CanvasInstance, InstanceInvite } from "./instances";
import type { FieldRevisions } from "./scene-fields";
import type { AiBoardPlan } from "./templates";
export type Role = "owner" | "editor" | "commenter" | "viewer";
export type SceneElement = {
  id: string;
  isDeleted?: boolean;
  version?: number;
  [key: string]: unknown;
};
export interface Board {
  id: string;
  title: string;
  folder: string;
  workspaceId: string;
  generationId: string;
  ownerId: string;
  role: Role;
  updatedAt: number;
  revision: number;
  archived: boolean;
  favorite: boolean;
}
export interface ElementRecord {
  id: string;
  boardId: string;
  json: string;
  revision: number;
  deleted: boolean;
  fields?: FieldRevisions;
  generationId?: string;
}
export interface Comment {
  id: string;
  boardId: string;
  authorId: string;
  authorName: string;
  body: string;
  x: number;
  y: number;
  elementId: string;
  resolved: boolean;
  createdAt: number;
}
export interface Activity {
  id: string;
  boardId: string;
  actorId: string;
  actorName: string;
  kind: string;
  createdAt: number;
}
export interface CommentReply {
  id: string;
  boardId: string;
  threadId: string;
  authorId: string;
  authorName: string;
  body: string;
  createdAt: number;
}
export interface Grant {
  id: string;
  boardId: string;
  identity: string;
  name: string;
  role: Role;
}
export interface Invitation {
  id: string;
  boardId: string;
  role: Role;
  expiresAt: number;
  revoked: boolean;
}
export interface Presence {
  identity: string;
  boardId: string;
  name: string;
  x: number;
  y: number;
  selectedIds: string[];
  updatedAt: number;
}
export interface EditLease {
  boardId: string;
  elementId: string;
  identity: string;
  sessionId: string;
  name: string;
  expiresAt: number;
  groups: number;
}
export interface PendingCommand {
  id: string;
  boardId: string;
  kind: string;
  status: "checking" | "retryable" | "expired" | "invalid";
}
export interface Workshop {
  boardId: string;
  timerEndsAt: number;
  timerRunning: boolean;
  votingOpen: boolean;
  voteBudget: number;
  privateWriting: boolean;
  presenterId: string;
  frameId: string;
}
export interface Vote {
  id: string;
  boardId: string;
  voterId: string;
  elementId: string;
}
export interface ActionItem {
  id: string;
  boardId: string;
  body: string;
  assignee: string;
  done: boolean;
}
export interface Snapshot {
  id: string;
  boardId: string;
  label: string;
  createdAt: number;
  authorName: string;
  archiveId: string;
  sha256: string;
}
export interface Draft {
  id: string;
  boardId: string;
  authorId: string;
  body: string;
}
export interface TextDoc {
  boardId: string;
  elementId: string;
  epoch: number;
  state: Uint8Array;
}
export interface CanvasState {
  invitationEntry?: boolean;
  backendDownload?: boolean;
  instance: CanvasInstance | null;
  organizationAvailable: boolean;
  organizationMember: boolean;
  organizationInvitations: Array<{
    id: string;
    label: string;
    expiresAt: number;
    redeemed: boolean;
  }>;
  diagnostics: string | null;
  selectedWorkspaceId: string;
  orphanBoards: Array<{
    id: string;
    workspaceId: string;
    title: string;
    ownerId: string;
  }>;
  sceneGenerations: Array<{
    id: string;
    boardId: string;
    generationId: string;
    expectedCount: number;
    receivedCount: number;
    state: string;
    label: string;
  }>;
  admission: {
    inviteOnly: boolean;
    admitted: boolean;
    admin: boolean;
    blocked: boolean;
  } | null;
  workspaces: Array<{ id: string; name: string; ownerId: string }>;
  members: Array<{
    id: string;
    workspaceId: string;
    identity: string;
    name: string;
    role: string;
  }>;
  workspaceInvitations: Array<{
    id: string;
    workspaceId: string;
    name: string;
    role: string;
    expiresAt: number;
    revoked: boolean;
    redeemed: boolean;
  }>;
  folders: Array<{
    id: string;
    workspaceId: string;
    ownerId: string;
    name: string;
  }>;
  status: "connecting" | "online" | "offline" | "error";
  error: string;
  endpoint: string;
  database: string;
  identity: string;
  displayName: string;
  selectedBoardId: string | null;
  boardLoaded: boolean;
  /** Edits to the selected board that the server has not taken yet. */
  offline?: {
    boardId: string;
    outbox: import("./offline-outbox").Outbox;
    conflicts: string[];
  } | null;
  pendingCount: number;
  pendingCommands: PendingCommand[];
  resolvedCommand: {
    boardId: string;
    opId: string;
    sceneCleared: boolean;
  } | null;
  importingBoardId: string | null;
  authEnabled: boolean;
  boards: Board[];
  elements: ElementRecord[];
  comments: Comment[];
  commentReplies: CommentReply[];
  serverClock: ClockSample | null;
  activity: Activity[];
  grants: Grant[];
  invitations: Invitation[];
  presence: Presence[];
  editLeases: EditLease[];
  /** Merge histories of text objects that have been typed on together. */
  textDocs: TextDoc[];
  workshops: Workshop[];
  votes: Vote[];
  privateVotingAvailable: boolean;
  voteResults: Array<{ boardId: string; elementId: string; count: number }>;
  actionItems: ActionItem[];
  snapshots: Snapshot[];
  drafts: Draft[];
  canUndo: boolean;
  canRedo: boolean;
}
export interface SceneOrigin {
  endpoint: string;
  database: string;
  identity: string;
}
export interface CanvasActions {
  listSecurityReports(): Promise<
    Array<{
      id: string;
      title: string;
      details: string;
      contact: string;
      createdAt: number;
      version: string;
      closed: boolean;
    }>
  >;
  setSecurityReportStatus(id: string, closed: boolean): Promise<void>;
  deleteSecurityReport(id: string): Promise<void>;
  refreshDiagnostics(): Promise<void>;
  configureResources(json: string): Promise<void>;
  selectWorkspace(id: string): void;
  activateGeneration(boardId: string, generationId: string): Promise<void>;
  cancelGeneration(boardId: string, generationId: string): Promise<void>;
  /** Send typing to the server's merge history; an empty update only asks for the history. */
  mergeText(
    boardId: string,
    elementId: string,
    sessionId: string,
    epoch: number,
    update: Uint8Array,
  ): Promise<void>;
  recoverWorkspaceBoard(id: string, identity: string): Promise<void>;
  transferWorkspaceOwnership(id: string, identity: string): Promise<void>;
  createWorkspace(name: string): Promise<void>;
  renameWorkspace(id: string, name: string): Promise<void>;
  setWorkspaceMember(
    workspaceId: string,
    identity: string,
    role: string,
  ): Promise<void>;
  createWorkspaceInvite(
    workspaceId: string,
    name: string,
    identity: string,
    role: string,
    days: number,
  ): Promise<string>;
  revokeWorkspaceInvite(id: string): Promise<void>;
  redeemWorkspaceInvite(token: string): Promise<void>;
  moveBoardWorkspace(boardId: string, workspaceId: string): Promise<void>;
  createFolder(name: string): Promise<void>;
  updateFolder(id: string, name: string, remove: boolean): Promise<void>;
  connect(endpoint?: string, database?: string, token?: string): Promise<void>;
  connectInstance(address: string, expectedId?: string): Promise<void>;
  reconnect(): Promise<void>;
  joinInstance(invite: InstanceInvite): Promise<void>;
  createOrganizationInvite(label: string, hours: number): Promise<string>;
  revokeOrganizationInvite(id: string): Promise<void>;
  invitationLink(
    kind: "board" | "workspace",
    token: string,
    boardId?: string,
  ): string;
  disconnect(): void;
  retryCommand(id: string): Promise<void>;
  discardCommand(id: string): void;
  downloadCommandRecovery(id: string): void;
  clearError(): void;
  setName(name: string): Promise<void>;
  signIn(): Promise<void>;
  signOut(): void;
  selectBoard(id: string | null): void;
  resolveOffline?(boardId: string, choice: "mine" | "theirs"): void;
  createBoard(title: string, elements?: SceneElement[]): Promise<string>;
  authorizeBoardDraft(workspaceId: string): Promise<void>;
  createBoardFromDraft(
    boardId: string,
    title: string,
    plan: AiBoardPlan,
    workspaceId: string,
  ): Promise<string>;
  updateBoard(id: string, title: string, folder: string): Promise<void>;
  archiveBoard(id: string, archived: boolean): Promise<void>;
  duplicateBoard(id: string): Promise<string>;
  toggleFavorite(id: string): void;
  saveScene(
    boardId: string,
    elements: readonly SceneElement[],
    baseline?: readonly ElementRecord[],
    origin?: SceneOrigin,
    leaseSession?: string,
    generationId?: string,
  ): Promise<void>;
  acquireEditLeases(
    boardId: string,
    sessionId: string,
    elementIds: string[],
    origin: SceneOrigin,
  ): Promise<void>;
  acquireFieldLeases(
    boardId: string,
    sessionId: string,
    targets: Array<{ elementId: string; groups: number }>,
    origin: SceneOrigin,
  ): Promise<void>;
  releaseFieldLeases(
    boardId: string,
    sessionId: string,
    targets: Array<{ elementId: string; groups: number }>,
    origin: SceneOrigin,
  ): Promise<void>;
  releaseEditLeases(
    boardId: string,
    sessionId: string,
    elementIds: string[],
    origin: SceneOrigin,
  ): Promise<void>;
  undo(boardId: string): Promise<void>;
  redo(boardId: string): Promise<void>;
  updatePresence(
    boardId: string,
    x: number,
    y: number,
    selectedIds: string[],
  ): void;
  addComment(
    boardId: string,
    body: string,
    x?: number,
    y?: number,
    elementId?: string,
  ): Promise<void>;
  resolveComment(id: string, resolved: boolean): Promise<void>;
  replyToComment(threadId: string, body: string): Promise<void>;
  grantMember(boardId: string, identity: string, role: Role): Promise<void>;
  revokeMember(boardId: string, identity: string): Promise<void>;
  createInvite(boardId: string, role: Role, hours: number): Promise<string>;
  revokeInvite(id: string): Promise<void>;
  redeemInvite(token: string): Promise<void>;
  saveSnapshot(boardId: string, label: string): Promise<void>;
  renameSnapshot(id: string, label: string): Promise<void>;
  restoreSnapshot(id: string): Promise<void>;
  setTimer(boardId: string, seconds: number): Promise<void>;
  startVoting(boardId: string, budget: number): Promise<void>;
  endVoting(boardId: string): Promise<void>;
  castVote(boardId: string, elementId: string): Promise<void>;
  setPrivateWriting(boardId: string, enabled: boolean): Promise<void>;
  saveDraft(boardId: string, body: string): Promise<void>;
  revealDrafts(boardId: string): Promise<void>;
  presentFrame(boardId: string, frameId: string): Promise<void>;
  addActionItem(boardId: string, body: string, assignee: string): Promise<void>;
  toggleActionItem(id: string, done: boolean): Promise<void>;
  exportBoard(boardId: string): Promise<void>;
  importBoard(file: File): Promise<string>;
  uploadAsset(
    boardId: string,
    file: File,
    origin?: SceneOrigin,
  ): Promise<{ id: string; dataURL: string; mimeType: string }>;
}
