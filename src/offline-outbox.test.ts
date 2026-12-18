import { describe, expect, it } from "vitest";
import type { ElementRecord, SceneElement } from "./domain";
import {
  addEdits,
  overlayOutbox,
  planReplay,
  resolveConflicts,
  type Outbox,
} from "./offline-outbox";

const box = (id: string, extra: Record<string, unknown> = {}) =>
  ({
    id,
    type: "rectangle",
    x: 0,
    y: 0,
    strokeColor: "black",
    isDeleted: false,
    ...extra,
  }) as unknown as SceneElement;
const record = (element: SceneElement, revision = 1): ElementRecord =>
  ({
    id: element.id,
    boardId: "b",
    json: JSON.stringify(element),
    revision,
    deleted: !!element.isDeleted,
    fields: {
      geometry: revision,
      style: revision,
      text: revision,
      structure: revision,
    },
  }) as ElementRecord;
const empty: Outbox = { version: 1, generationId: "", entries: {} };
const server = (...records: ElementRecord[]) =>
  new Map(records.map((r) => [r.id, r]));

describe("offline outbox", () => {
  it("keeps the first baseline across several edits", () => {
    const start = [record(box("a"))];
    let outbox = addEdits(empty, [box("a", { x: 10 })], start);
    outbox = addEdits(
      outbox,
      [box("a", { x: 20, strokeColor: "red" })],
      [record(box("a", { x: 10 }), 9)],
    );
    expect(outbox.entries.a.revision).toBe(1);
    expect(outbox.entries.a.groups).toBe(1 | 2);
  });

  it("forgets an object created and deleted while offline", () => {
    let outbox = addEdits(empty, [box("new")], []);
    outbox = addEdits(outbox, [box("new", { isDeleted: true })], []);
    expect(outbox.entries).toEqual({});
  });

  it("merges an edit to a different field group", () => {
    const outbox = addEdits(empty, [box("a", { x: 10 })], [record(box("a"))]);
    const theirs = record(box("a", { strokeColor: "blue" }), 2);
    theirs.fields = { geometry: 1, style: 2, text: 1, structure: 1 };
    const replay = planReplay(outbox, server(theirs), "");
    expect(replay.conflicts).toEqual([]);
    expect(replay.send.map(([id]) => id)).toEqual(["a"]);
    expect(overlayOutbox([JSON.parse(theirs.json)], outbox)[0]).toMatchObject({
      x: 10,
      strokeColor: "blue",
    });
  });

  it("holds a clash and resolves it either way", () => {
    const outbox = addEdits(empty, [box("a", { x: 10 })], [record(box("a"))]);
    const current = server(record(box("a", { x: 99 }), 2));
    expect(planReplay(outbox, current, "").conflicts).toEqual(["a"]);
    const mine = resolveConflicts(outbox, current, "", "mine");
    expect(planReplay(mine, current, "").send).toHaveLength(1);
    expect(resolveConflicts(outbox, current, "", "theirs").entries).toEqual({});
  });

  it("never brings a deleted object back without being asked", () => {
    const outbox = addEdits(empty, [box("a", { x: 10 })], [record(box("a"))]);
    const current = server(record(box("a", { isDeleted: true }), 2));
    expect(planReplay(outbox, current, "").conflicts).toEqual(["a"]);
    const mine = resolveConflicts(outbox, current, "", "mine");
    expect(mine.entries.a.groups).toBe(15);
  });

  it("holds linked objects together", () => {
    const outbox = addEdits(
      empty,
      [
        box("a", { x: 10 }),
        box("arrow", { startBinding: { elementId: "a" } }),
        box("other", { x: 5 }),
      ],
      [record(box("a")), record(box("other"))],
    );
    const replay = planReplay(
      outbox,
      server(record(box("a", { x: 99 }), 2), record(box("other"))),
      "",
    );
    expect(replay.conflicts.sort()).toEqual(["a", "arrow"]);
    expect(replay.send.map(([id]) => id)).toEqual(["other"]);
  });

  it("holds a new link to an object deleted on the server", () => {
    const outbox = addEdits(
      empty,
      [box("a"), box("arrow", { endBinding: { elementId: "a" } })],
      [record(box("a"))],
    );
    const current = server(record(box("a", { isDeleted: true }), 2));
    expect(planReplay(outbox, current, "").conflicts).toEqual(["arrow"]);
  });

  it("drops edits the server already has", () => {
    const outbox = addEdits(empty, [box("a", { x: 10 })], [record(box("a"))]);
    const current = server(record(box("a", { x: 10 }), 2));
    expect(planReplay(outbox, current, "").done).toEqual(["a"]);
  });

  it("does not send edits into a replaced board generation", () => {
    const outbox = addEdits(empty, [box("a", { x: 10 })], [record(box("a"))]);
    const current = server(record(box("a")));
    expect(planReplay(outbox, current, "next").conflicts).toEqual(["a"]);
    expect(resolveConflicts(outbox, current, "next", "mine").entries).toEqual(
      {},
    );
  });
});
