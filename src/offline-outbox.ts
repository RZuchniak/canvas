/**
 * Edits made while disconnected, kept in browser storage until the server takes
 * them. Each entry remembers the field revisions it was edited against, so a
 * replay can tell which objects someone else changed in the meantime.
 */
import type { ElementRecord, SceneElement, SceneOrigin } from "./domain";
import { sceneFingerprint } from "./scene";
import {
  ALL,
  changedGroups,
  fieldsOf,
  groupsEqual,
  mergeFieldValues,
  type QueuedFieldPatch,
} from "./scene-fields";

export interface Outbox {
  version: 1;
  generationId: string;
  entries: Record<string, QueuedFieldPatch>;
}
export const OUTBOX_LIMIT = 500;
export const outboxKey = (boardId: string, origin: SceneOrigin) =>
  "canvas.outbox:" +
  JSON.stringify([origin.endpoint, origin.database, origin.identity, boardId]);

export function readOutbox(
  storage: Pick<Storage, "getItem">,
  key: string,
): Outbox | undefined {
  const raw = storage.getItem(key);
  if (!raw) return;
  const value = JSON.parse(raw) as Outbox;
  if (value?.version !== 1 || !value.entries)
    throw new Error("Saved offline edits could not be read.");
  return value;
}
export function writeOutbox(
  storage: Pick<Storage, "setItem" | "removeItem">,
  key: string,
  outbox: Outbox,
): void {
  if (Object.keys(outbox.entries).length)
    storage.setItem(key, JSON.stringify(outbox));
  else storage.removeItem(key);
}

/** Fold the editor's current scene into the outbox. The first edit of an object fixes its baseline. */
export function addEdits(
  outbox: Outbox,
  scene: readonly SceneElement[],
  baseline: readonly ElementRecord[],
): Outbox {
  const entries = { ...outbox.entries };
  const records = new Map(baseline.map((record) => [record.id, record]));
  for (const element of scene) {
    const queued = entries[element.id],
      record = records.get(element.id);
    if (queued) {
      // Made and removed again while offline: the server never needs to know.
      if (!queued.revision && element.isDeleted) delete entries[element.id];
      else if (
        sceneFingerprint(queued.element) !== sceneFingerprint(element) ||
        !!queued.element.isDeleted !== !!element.isDeleted
      )
        entries[element.id] = {
          ...queued,
          element,
          groups: queued.groups | changedGroups(queued.element, element),
        };
      continue;
    }
    if (!record) {
      if (!element.isDeleted)
        entries[element.id] = {
          element,
          revision: 0,
          fields: fieldsOf(undefined),
          groups: ALL,
        };
      continue;
    }
    const before = JSON.parse(record.json) as SceneElement;
    const groups =
      record.deleted !== !!element.isDeleted
        ? ALL
        : sceneFingerprint(before) === sceneFingerprint(element)
          ? 0
          : changedGroups(before, element);
    if (groups)
      entries[element.id] = {
        element,
        revision: record.revision,
        fields: fieldsOf(record),
        groups,
      };
  }
  if (Object.keys(entries).length > OUTBOX_LIMIT)
    throw new Error(
      `Offline editing holds at most ${OUTBOX_LIMIT} changed objects. Reconnect before changing more.`,
    );
  return { ...outbox, entries };
}

/** Objects that must be committed together: bindings, bound text, frames and groups. */
function references(element: SceneElement): string[] {
  const value = element as Record<string, any>;
  return [
    value.containerId,
    value.frameId,
    value.startBinding?.elementId,
    value.endBinding?.elementId,
    ...(value.boundElements || []).map((bound: { id: string }) => bound.id),
  ].filter((id): id is string => typeof id === "string");
}

export interface Replay {
  /** Safe to send as one command. */
  send: Array<[string, QueuedFieldPatch]>;
  /** Held back because someone else changed them, or something linked to them. */
  conflicts: string[];
  /** The server already has these. */
  done: string[];
}
export function planReplay(
  outbox: Outbox,
  current: ReadonlyMap<string, ElementRecord>,
  generationId: string,
): Replay {
  const done: string[] = [],
    pending = new Map<string, QueuedFieldPatch>(),
    clashed = new Set<string>();
  for (const [id, entry] of Object.entries(outbox.entries)) {
    const record = current.get(id);
    let groups = entry.groups;
    if (outbox.generationId !== generationId) clashed.add(id);
    else if (!record) {
      // An existing object that vanished cannot be patched.
      if (entry.revision) clashed.add(id);
    } else if (record.deleted !== !!entry.element.isDeleted) {
      groups = ALL;
      if (record.revision !== entry.revision) clashed.add(id);
    } else {
      const fields = fieldsOf(record),
        json = JSON.parse(record.json) as SceneElement;
      for (const [mask, name] of [
        [1, "geometry"],
        [2, "style"],
        [4, "text"],
        [8, "structure"],
      ] as const) {
        if (!(groups & mask)) continue;
        if (groupsEqual(json, entry.element, mask)) groups &= ~mask;
        else if (!entry.revision || fields[name] !== entry.fields[name])
          clashed.add(id);
      }
      if (!groups) {
        done.push(id);
        continue;
      }
    }
    pending.set(id, { ...entry, groups });
  }
  // A new link to an object that no longer exists would be rejected by the server.
  const alive = (id: string) => {
    const entry = pending.get(id);
    if (entry) return !entry.element.isDeleted;
    const record = current.get(id);
    return !!record && !record.deleted;
  };
  for (const [id, entry] of pending)
    if (!entry.element.isDeleted && !references(entry.element).every(alive))
      clashed.add(id);
  // Hold back everything linked to a clash, so a gesture is never half applied.
  const links = new Map<string, Set<string>>();
  const link = (a: string, b: string) => {
    if (!links.has(a)) links.set(a, new Set());
    links.get(a)!.add(b);
  };
  for (const [id, entry] of pending)
    for (const other of references(entry.element))
      if (pending.has(other)) {
        link(id, other);
        link(other, id);
      }
  const visit = [...clashed];
  while (visit.length)
    for (const other of links.get(visit.pop()!) || [])
      if (!clashed.has(other)) {
        clashed.add(other);
        visit.push(other);
      }
  return {
    send: [...pending].filter(([id]) => !clashed.has(id)),
    conflicts: [...clashed],
    done,
  };
}

/** "mine" re-bases the clashing edits onto the server's version; "theirs" drops them. */
export function resolveConflicts(
  outbox: Outbox,
  current: ReadonlyMap<string, ElementRecord>,
  generationId: string,
  choice: "mine" | "theirs",
): Outbox {
  const entries = { ...outbox.entries };
  for (const id of planReplay(outbox, current, generationId).conflicts) {
    const entry = entries[id],
      record = current.get(id);
    // Another board generation is a different scene: only the server's can stay.
    if (choice === "theirs" || outbox.generationId !== generationId)
      delete entries[id];
    else if (record)
      entries[id] = {
        element: entry.element,
        revision: record.revision,
        fields: fieldsOf(record),
        groups:
          record.deleted !== !!entry.element.isDeleted ? ALL : entry.groups,
      };
  }
  return { ...outbox, entries };
}

/** What the board looks like with the unsent edits applied on top of the server's copy. */
export function overlayOutbox(
  server: readonly SceneElement[],
  outbox: Outbox,
): SceneElement[] {
  const seen = new Set<string>();
  const merged = server.map((element) => {
    const entry = outbox.entries[element.id];
    if (!entry) return element;
    seen.add(element.id);
    return !!element.isDeleted !== !!entry.element.isDeleted
      ? entry.element
      : mergeFieldValues(element, entry.element, entry.groups);
  });
  for (const [id, entry] of Object.entries(outbox.entries))
    if (!seen.has(id)) merged.push(entry.element);
  return merged;
}
