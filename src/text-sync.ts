import * as Y from "yjs";

/**
 * Client side of "typing together". A TextSession mirrors the merge history the module
 * keeps for one text object (`text_doc`), turns edits to a plain text box into small
 * updates, and folds in what other people typed.
 *
 * The module owns the history: it decides when to start a new one (`epoch`) and the
 * session never invents history of its own. Updates are idempotent, so a lost
 * acknowledgement is handled by sending the same update again.
 */
export interface TextDocRow {
  epoch: number;
  state: Uint8Array;
}

const ROOT = "t";
const LOCAL = "local";

export interface TextEditSpan {
  index: number;
  remove: number;
  insert: string;
}

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/** The smallest single edit that turns `before` into `after`, never splitting a surrogate pair. */
export function textEditSpan(before: string, after: string): TextEditSpan {
  const shortest = Math.min(before.length, after.length);
  let start = 0;
  while (
    start < shortest &&
    before.charCodeAt(start) === after.charCodeAt(start)
  )
    start++;
  if (start > 0 && isHigh(before.charCodeAt(start - 1))) start--;
  let tail = 0;
  while (
    tail < shortest - start &&
    before.charCodeAt(before.length - 1 - tail) ===
      after.charCodeAt(after.length - 1 - tail)
  )
    tail++;
  if (tail > 0 && isLow(before.charCodeAt(before.length - tail))) tail--;
  return {
    index: start,
    remove: before.length - start - tail,
    insert: after.slice(start, after.length - tail),
  };
}

function load(row: TextDocRow) {
  const doc = new Y.Doc();
  doc.clientID = randomClientId();
  Y.applyUpdate(doc, row.state, "remote");
  return doc;
}
function randomClientId() {
  // Client IDs below 2^20 belong to the module (it uses the epoch number).
  const bytes = crypto.getRandomValues(new Uint32Array(1));
  return (bytes[0] % 0x7ff00000) + 0x100000;
}

function spelled(row: TextDocRow) {
  const doc = load(row);
  const value = doc.getText(ROOT).toString();
  doc.destroy();
  return value;
}

export type TextReceive =
  | { kind: "same" }
  | { kind: "merged"; value: string }
  | {
      kind: "reset";
      value: string;
      /** The local text could not be carried into the new history. */
      dropped?: string;
    };

export class TextSession {
  epoch: number;
  private doc: Y.Doc;
  private pending: Uint8Array[] = [];
  /** Text of the history as last received from the module. */
  private confirmed: string;

  constructor(row: TextDocRow) {
    this.epoch = row.epoch;
    this.doc = load(row);
    this.confirmed = this.value;
    this.listen();
  }

  get value() {
    return this.doc.getText(ROOT).toString();
  }
  get hasPending() {
    return this.pending.length > 0;
  }

  private listen() {
    this.doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === LOCAL) this.pending.push(update);
    });
  }

  /** Fold the text box's new content into the history. */
  edit(next: string) {
    const span = textEditSpan(this.value, next);
    if (!span.remove && !span.insert) return;
    this.doc.transact(() => {
      const text = this.doc.getText(ROOT);
      if (span.remove) text.delete(span.index, span.remove);
      if (span.insert) text.insert(span.index, span.insert);
    }, LOCAL);
  }

  /** Everything typed since the last send, as one update; null when there is nothing. */
  takeUpdate() {
    if (!this.pending.length) return null;
    const update =
      this.pending.length === 1
        ? this.pending[0]
        : Y.mergeUpdates(this.pending);
    this.pending = [];
    return update;
  }
  /** Put an update back after a failed send, ahead of anything typed since. */
  requeue(update: Uint8Array) {
    this.pending.unshift(update);
  }

  /** A position that survives other people's typing. */
  mark(index: number) {
    return Y.createRelativePositionFromTypeIndex(this.doc.getText(ROOT), index);
  }
  locate(mark: Y.RelativePosition) {
    return (
      Y.createAbsolutePositionFromRelativePosition(mark, this.doc)?.index ??
      this.value.length
    );
  }

  /** The module's history for this object changed (or a new copy arrived). */
  receive(row: TextDocRow): TextReceive {
    if (row.epoch !== this.epoch) return this.reset(row);
    const before = this.value;
    Y.applyUpdate(this.doc, row.state, "remote");
    // Read from the row alone: this document also holds typing not yet accepted.
    this.confirmed = spelled(row);
    // Still ahead of the module with unsent typing: the value already includes it.
    return this.value === before
      ? { kind: "same" }
      : { kind: "merged", value: this.value };
  }

  private reset(row: TextDocRow): TextReceive {
    const local = this.value;
    const hadUnsent = local !== this.confirmed || this.pending.length > 0;
    this.doc.destroy();
    this.pending = [];
    this.epoch = row.epoch;
    this.doc = load(row);
    this.listen();
    const server = this.value;
    const carried = hadUnsent && server === this.confirmed;
    this.confirmed = server;
    if (carried) {
      // The new history spells what the old one did (it was only compacted): keep typing.
      this.edit(local);
      return { kind: "reset", value: this.value };
    }
    return {
      kind: "reset",
      value: server,
      dropped: hadUnsent && local !== server ? local : undefined,
    };
  }

  destroy() {
    this.doc.destroy();
  }
}
