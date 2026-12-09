import { describe, expect, it } from "vitest";
import {
  commandArguments,
  commandKey,
  journalEntries,
  makeCommand,
  parseCommand,
  retryWindow,
  storeCommand,
} from "./command-journal";
const origin = {
  endpoint: "https://canvas.example",
  database: "canvas",
  identity: "owner",
};
const args = {
  boardId: "board",
  sessionId: "session",
  opId: "operation",
  issuedAt: 100_000n,
  patches: [
    {
      id: "note",
      json: '{"id":"note","text":"Unacknowledged"}',
      expectedRevision: 3n,
      deleted: false,
    },
  ],
};
function storage() {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    key: (index: number) => [...data.keys()][index] ?? null,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
  };
}
describe("durable command retry journal", () => {
  it("retains grouped field revisions and rejects invalid masks", () => {
    const grouped = {
      ...args,
      patches: args.patches.map((patch) => ({
        ...patch,
        geometry: 1n,
        style: 3n,
        text: 2n,
        structure: 1n,
        groups: 2,
      })),
    };
    const command = makeCommand(origin, "board", "applySceneFields", grouped);
    expect(commandArguments(command)).toEqual(grouped);
    const generationArgs = { ...grouped, generationId: "restored-generation" };
    expect(
      commandArguments(
        makeCommand(origin, "board", "applySceneGeneration", generationArgs),
      ),
    ).toEqual(generationArgs);
    expect(() =>
      makeCommand(origin, "board", "applySceneGeneration", grouped),
    ).toThrow("generation");
    const activationArgs = {
      boardId: "board",
      generationId: "restored-generation",
      opId: "activate",
      issuedAt: 100_000n,
    };
    expect(
      commandArguments(
        makeCommand(origin, "board", "activateSceneGeneration", activationArgs),
      ),
    ).toEqual(activationArgs);
    expect(() =>
      makeCommand(origin, "board", "applySceneFields", {
        ...grouped,
        patches: grouped.patches.map((patch) => ({ ...patch, groups: 16 })),
      }),
    ).toThrow("field-group");
  });
  it("round-trips original IDs, timestamp, revisions, session and payload without rebasing", () => {
    const command = makeCommand(origin, "board", "applySceneSession", args);
    expect(
      commandArguments(parseCommand(JSON.stringify(command), origin)),
    ).toEqual(args);
    expect(retryWindow(command, 100_010)).toBe("retryable");
    expect(retryWindow(command, 86_500_001)).toBe("expired");
    expect(retryWindow(command, null)).toBe("checking");
  });
  it("isolates identities and endpoints and refuses operation-ID reuse", () => {
    const disk = storage(),
      command = makeCommand(origin, "board", "applySceneSession", args);
    storeCommand(disk, command);
    storeCommand(disk, command);
    expect(journalEntries(disk, origin)).toHaveLength(1);
    expect(journalEntries(disk, { ...origin, identity: "other" })).toEqual([]);
    expect(
      journalEntries(disk, { ...origin, endpoint: "https://another.example" }),
    ).toEqual([]);
    expect(() =>
      storeCommand(disk, { ...command, boardId: "different" }),
    ).toThrow("different contents");
  });
  it("fails closed for corrupted or unexpected replay arguments", () => {
    const command = makeCommand(origin, "board", "applySceneSession", args),
      disk = storage();
    expect(() =>
      parseCommand(
        JSON.stringify({
          ...command,
          args: { ...command.args, actor: "someone-else" },
        }),
        origin,
      ),
    ).toThrow("Unexpected");
    expect(() =>
      parseCommand(
        JSON.stringify({
          ...command,
          args: { ...command.args, boardId: "other" },
        }),
        origin,
      ),
    ).toThrow("board mismatch");
    disk.setItem(commandKey(origin, "operation"), "broken");
    expect(journalEntries(disk, origin)[0].command).toBeUndefined();
    expect(() =>
      parseCommand(JSON.stringify(command), { ...origin, identity: "other" }),
    ).toThrow("Invalid");
  });
});
