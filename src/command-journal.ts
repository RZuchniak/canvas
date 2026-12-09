import type { SceneOrigin } from "./domain";

export const commandKinds = [
  "applyScene",
  "applySceneSession",
  "applySceneFields",
  "applySceneGeneration",
  "activateSceneGeneration",
  "undo",
  "redo",
  "restoreSnapshot",
  "importScene",
  "createBoardWithScene",
] as const;
export type CommandKind = (typeof commandKinds)[number];
export interface JournalCommand {
  version: 1;
  origin: SceneOrigin;
  boardId: string;
  kind: CommandKind;
  opId: string;
  issuedAt: string;
  args: Record<string, unknown>;
  sceneHash?: string;
}
type JournalStorage = Pick<
  Storage,
  "length" | "key" | "getItem" | "setItem" | "removeItem"
>;
const prefix = (origin: SceneOrigin) =>
  "canvas.command:" +
  JSON.stringify([origin.endpoint, origin.database, origin.identity]).slice(
    0,
    -1,
  ) +
  ",";
export const commandKey = (origin: SceneOrigin, opId: string) =>
  prefix(origin) + JSON.stringify(opId) + "]";
const u64 = (value: unknown): value is string =>
  typeof value === "string" &&
  /^\d{1,20}$/.test(value) &&
  BigInt(value) <= 18_446_744_073_709_551_615n;
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const identifier = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  new TextEncoder().encode(value).length <= 128;

/** Validate before replay; only the original supported reducer and arguments can be sent. */
export function parseCommand(raw: string, origin: SceneOrigin): JournalCommand {
  if (raw.length > 16 * 1024 * 1024)
    throw new Error("Command recovery exceeds its supported size.");
  const record = JSON.parse(raw);
  if (
    !object(record) ||
    record.version !== 1 ||
    !object(record.origin) ||
    record.origin.endpoint !== origin.endpoint ||
    record.origin.database !== origin.database ||
    record.origin.identity !== origin.identity ||
    !identifier(record.boardId) ||
    !identifier(record.opId) ||
    !commandKinds.includes(record.kind as CommandKind) ||
    !u64(record.issuedAt) ||
    BigInt(record.issuedAt) > BigInt(Number.MAX_SAFE_INTEGER) ||
    !object(record.args) ||
    record.args.opId !== record.opId ||
    record.args.issuedAt !== record.issuedAt ||
    (record.sceneHash !== undefined &&
      (typeof record.sceneHash !== "string" ||
        !/^[a-f0-9]{64}$/.test(record.sceneHash)))
  )
    throw new Error("Invalid saved command recovery.");
  const args = record.args;
  let allowed = ["opId", "issuedAt", "boardId"];
  if (
    record.kind === "applySceneGeneration" ||
    record.kind === "activateSceneGeneration"
  ) {
    allowed.push("generationId");
    if (!identifier(args.generationId))
      throw new Error("Invalid saved board generation.");
  }
  if (record.kind === "restoreSnapshot") {
    allowed = ["opId", "issuedAt", "id"];
    if (!identifier(args.id)) throw new Error("Invalid checkpoint recovery.");
  } else if (args.boardId !== record.boardId)
    throw new Error("Saved command board mismatch.");
  if (record.kind === "createBoardWithScene") {
    allowed.push("workspaceId", "title");
    if (
      (args.workspaceId !== "" && !identifier(args.workspaceId)) ||
      typeof args.title !== "string" ||
      !args.title.trim() ||
      new TextEncoder().encode(args.title).length > 200
    )
      throw new Error("Invalid saved starter board.");
  }
  if (
    record.kind === "applyScene" ||
    record.kind === "applySceneSession" ||
    record.kind === "applySceneFields" ||
    record.kind === "applySceneGeneration" ||
    record.kind === "createBoardWithScene"
  ) {
    allowed.push("patches");
    if (
      record.kind === "applySceneSession" ||
      record.kind === "applySceneFields" ||
      record.kind === "applySceneGeneration"
    ) {
      allowed.push("sessionId");
      if (!identifier(args.sessionId))
        throw new Error("Invalid saved editing session.");
    }
    if (
      !Array.isArray(args.patches) ||
      args.patches.length < 1 ||
      args.patches.length > (record.kind === "createBoardWithScene" ? 64 : 500)
    )
      throw new Error("Invalid saved patch set.");
    const ids = new Set();
    for (const patch of args.patches) {
      const grouped =
        record.kind === "applySceneFields" ||
        record.kind === "applySceneGeneration";
      if (
        !object(patch) ||
        !identifier(patch.id) ||
        ids.has(patch.id) ||
        typeof patch.json !== "string" ||
        new TextEncoder().encode(patch.json).length > 131072 ||
        !u64(patch.expectedRevision) ||
        typeof patch.deleted !== "boolean" ||
        (record.kind === "createBoardWithScene" &&
          (patch.deleted || patch.expectedRevision !== "0")) ||
        Object.keys(patch).some(
          (key) =>
            !(
              grouped
                ? [
                    "id",
                    "json",
                    "expectedRevision",
                    "deleted",
                    "geometry",
                    "style",
                    "text",
                    "structure",
                    "groups",
                  ]
                : ["id", "json", "expectedRevision", "deleted"]
            ).includes(key),
        )
      )
        throw new Error("Invalid saved patch.");
      if (
        grouped &&
        (![patch.geometry, patch.style, patch.text, patch.structure].every(
          u64,
        ) ||
          !Number.isInteger(patch.groups) ||
          Number(patch.groups) < 1 ||
          Number(patch.groups) > 15)
      )
        throw new Error("Invalid saved field-group revisions.");
      if (JSON.parse(patch.json)?.id !== patch.id)
        throw new Error("Saved patch ID mismatch.");
      ids.add(patch.id);
    }
  }
  if (record.kind === "importScene") {
    allowed.push("elementsJson");
    if (
      typeof args.elementsJson !== "string" ||
      new TextEncoder().encode(args.elementsJson).length > 8 * 1024 * 1024
    )
      throw new Error("Invalid saved scene import.");
  }
  if (Object.keys(args).some((key) => !allowed.includes(key)))
    throw new Error("Unexpected saved reducer arguments.");
  return record as unknown as JournalCommand;
}

export function makeCommand(
  origin: SceneOrigin,
  boardId: string,
  kind: CommandKind,
  args: Record<string, unknown>,
  sceneHash?: string,
): JournalCommand {
  const serialized = JSON.parse(
    JSON.stringify(args, (_key, value) =>
      typeof value === "bigint" ? value.toString() : value,
    ),
  );
  return parseCommand(
    JSON.stringify({
      version: 1,
      origin,
      boardId,
      kind,
      opId: serialized.opId,
      issuedAt: serialized.issuedAt,
      args: serialized,
      ...(sceneHash ? { sceneHash } : {}),
    }),
    origin,
  );
}
export function commandArguments(
  command: JournalCommand,
): Record<string, unknown> {
  return {
    ...command.args,
    issuedAt: BigInt(command.issuedAt),
    ...(Array.isArray(command.args.patches)
      ? {
          patches: command.args.patches.map((patch) => ({
            ...patch,
            expectedRevision: BigInt(patch.expectedRevision),
            ...(command.kind === "applySceneFields" ||
            command.kind === "applySceneGeneration"
              ? {
                  geometry: BigInt(patch.geometry),
                  style: BigInt(patch.style),
                  text: BigInt(patch.text),
                  structure: BigInt(patch.structure),
                }
              : {}),
          })),
        }
      : {}),
  };
}
export function storeCommand(
  storage: JournalStorage,
  command: JournalCommand,
): void {
  const key = commandKey(command.origin, command.opId),
    raw = JSON.stringify(command);
  const existing = storage.getItem(key);
  if (existing && existing !== raw)
    throw new Error(
      "A saved operation ID cannot be reused with different contents.",
    );
  storage.setItem(key, raw);
}
export function journalEntries(
  storage: JournalStorage,
  origin: SceneOrigin,
): Array<{ key: string; raw: string; command?: JournalCommand }> {
  const result = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key?.startsWith(prefix(origin))) continue;
    const raw = storage.getItem(key) || "";
    try {
      const command = parseCommand(raw, origin);
      if (commandKey(origin, command.opId) !== key)
        throw new Error("Saved operation key mismatch.");
      result.push({ key, raw, command });
    } catch {
      result.push({ key, raw });
    }
  }
  return result;
}
export function retryWindow(
  command: JournalCommand,
  serverNow: number | null,
): "checking" | "retryable" | "expired" {
  if (serverNow === null) return "checking";
  return serverNow - Number(command.issuedAt) > 86_400_000 ||
    Number(command.issuedAt) > serverNow + 60_000
    ? "expired"
    : "retryable";
}
