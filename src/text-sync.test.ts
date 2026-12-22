import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { TextSession, textEditSpan, type TextDocRow } from "./text-sync";

/** Stands in for the module: one history per object, seeded from the object's text. */
class FakeModule {
  epoch = 0;
  doc = new Y.Doc();
  text = "";
  seed(text: string) {
    this.epoch += 1;
    this.doc = new Y.Doc();
    this.doc.clientID = this.epoch;
    this.doc.getText("t").insert(0, text);
    this.text = text;
  }
  row(): TextDocRow {
    return { epoch: this.epoch, state: Y.encodeStateAsUpdate(this.doc) };
  }
  merge(epoch: number, update: Uint8Array) {
    if (epoch !== this.epoch) return;
    Y.applyUpdate(this.doc, update);
    this.text = this.doc.getText("t").toString();
  }
}
function send(module: FakeModule, session: TextSession) {
  const update = session.takeUpdate();
  if (update) module.merge(session.epoch, update);
}

describe("textEditSpan", () => {
  it("finds the smallest edit", () => {
    expect(textEditSpan("Hello world", "Hello brave world")).toEqual({
      index: 6,
      remove: 0,
      insert: "brave ",
    });
    expect(textEditSpan("abcabc", "abc")).toEqual({
      index: 3,
      remove: 3,
      insert: "",
    });
    expect(textEditSpan("same", "same")).toEqual({
      index: 4,
      remove: 0,
      insert: "",
    });
  });
  it("does not split surrogate pairs", () => {
    // 😀 and 😁 share their first UTF-16 unit.
    const span = textEditSpan("a😀b", "a😁b");
    expect(span).toEqual({ index: 1, remove: 2, insert: "😁" });
    const apply = (s: string, e: typeof span) =>
      s.slice(0, e.index) + e.insert + s.slice(e.index + e.remove);
    expect(apply("a😀b", span)).toBe("a😁b");
  });
});

describe("typing together", () => {
  it("keeps both people's typing when they edit the same text at once", () => {
    const module = new FakeModule();
    module.seed("Hello world");
    const ann = new TextSession(module.row());
    const ben = new TextSession(module.row());
    ann.edit("Oh! Hello world");
    ben.edit("Hello world, friend");
    send(module, ann);
    send(module, ben);
    expect(module.text).toBe("Oh! Hello world, friend");
    expect(ann.receive(module.row())).toEqual({
      kind: "merged",
      value: "Oh! Hello world, friend",
    });
    expect(ben.receive(module.row())).toEqual({
      kind: "merged",
      value: "Oh! Hello world, friend",
    });
  });

  it("converges whatever the order and however often updates are delivered", () => {
    const module = new FakeModule();
    module.seed("one two three");
    const people = [0, 1, 2].map(() => new TextSession(module.row()));
    people[0].edit("ONE two three");
    people[1].edit("one two THREE");
    people[2].edit("one TWO three");
    const updates = people.map((p) => p.takeUpdate()!);
    for (const index of [2, 0, 1, 0, 2]) module.merge(1, updates[index]);
    expect(module.text).toBe("ONE TWO THREE");
    for (const p of people) p.receive(module.row());
    expect(people.map((p) => p.value)).toEqual([
      "ONE TWO THREE",
      "ONE TWO THREE",
      "ONE TWO THREE",
    ]);
  });

  it("does not lose typing that is sent again after a failed send", () => {
    const module = new FakeModule();
    module.seed("abc");
    const ann = new TextSession(module.row());
    ann.edit("abcd");
    const failed = ann.takeUpdate()!;
    ann.edit("abcde");
    ann.requeue(failed);
    const retry = ann.takeUpdate()!;
    module.merge(1, retry);
    module.merge(1, retry);
    expect(module.text).toBe("abcde");
  });

  it("keeps a caret in place while someone types before it", () => {
    const module = new FakeModule();
    module.seed("Hello world");
    const ann = new TextSession(module.row());
    const ben = new TextSession(module.row());
    const caret = ann.mark(11); // at the end
    ben.edit(">>> Hello world");
    send(module, ben);
    ann.receive(module.row());
    expect(ann.locate(caret)).toBe(15);
    const middle = ann.mark(9);
    ben.edit(">>> Hello big world");
    send(module, ben);
    ann.receive(module.row());
    expect(ann.value).toBe(">>> Hello big world");
    expect(ann.locate(middle)).toBe(9);
  });

  it("carries unsent typing into a compacted history that spells the same text", () => {
    const module = new FakeModule();
    module.seed("abc");
    const ann = new TextSession(module.row());
    ann.edit("abcX");
    module.seed("abc"); // module started a new history for the same text
    const result = ann.receive(module.row());
    expect(result).toEqual({ kind: "reset", value: "abcX" });
    expect(ann.epoch).toBe(2);
    send(module, ann);
    expect(module.text).toBe("abcX");
  });

  it("sets aside unsent typing when the text was replaced elsewhere", () => {
    const module = new FakeModule();
    module.seed("abc");
    const ann = new TextSession(module.row());
    ann.edit("abc, and more");
    module.seed("something else entirely");
    expect(ann.receive(module.row())).toEqual({
      kind: "reset",
      value: "something else entirely",
      dropped: "abc, and more",
    });
    expect(ann.hasPending).toBe(false);
  });

  it("still sets typing aside after other updates arrived while it was unsent", () => {
    const module = new FakeModule();
    module.seed("abc");
    const ann = new TextSession(module.row());
    ann.edit("abc and more");
    ann.receive(module.row()); // an unrelated refresh of the same history
    ann.takeUpdate(); // sent, but the history was replaced before it arrived
    module.seed("replaced");
    expect(ann.receive(module.row())).toEqual({
      kind: "reset",
      value: "replaced",
      dropped: "abc and more",
    });
  });

  it("handles emoji and line breaks", () => {
    const module = new FakeModule();
    module.seed("a😀\nb");
    const ann = new TextSession(module.row());
    const ben = new TextSession(module.row());
    ann.edit("a😀😁\nb");
    ben.edit("a😀\nb!");
    send(module, ann);
    send(module, ben);
    expect(module.text).toBe("a😀😁\nb!");
  });
});
