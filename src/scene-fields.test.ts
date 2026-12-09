import { describe, expect, it } from "vitest";
import {
  ALL,
  GEOMETRY,
  STYLE,
  TEXT,
  changedGroups,
  fieldsOf,
  rebaseQueued,
  textEditBaseline,
} from "./scene-fields";
const original = {
  id: "a",
  type: "text",
  x: 0,
  width: 20,
  height: 20,
  text: "Before",
  strokeColor: "black",
};
const baseline = {
  id: "a",
  boardId: "b",
  json: JSON.stringify(original),
  revision: 1,
  deleted: false,
};
describe("shared field contract and queued edits", () => {
  it("pins only a recovered text revision while accepting current unrelated fields", () => {
    const fresh = {
      ...baseline,
      json: JSON.stringify({ ...original, x: 30, strokeColor: "blue" }),
      revision: 3,
      fields: { geometry: 2, style: 3, text: 1, structure: 1 },
    };
    const [combined] = textEditBaseline([fresh], baseline);
    expect(JSON.parse(combined.json).strokeColor).toBe("blue");
    expect(JSON.parse(combined.json).x).toBe(30);
    expect(combined.fields?.text).toBe(1);
    expect(
      changedGroups(JSON.parse(combined.json), {
        ...JSON.parse(fresh.json),
        text: "New text",
      }),
    ).toBe(TEXT);
  });
  it("classifies text layout, moves, colors and deletion like the Rust core", () => {
    expect(() =>
      textEditBaseline(
        [{ ...baseline, generationId: "new-generation" }],
        baseline,
      ),
    ).toThrow("generation changed");
    expect(
      changedGroups(original, { ...original, width: 80, text: "After" }),
    ).toBe(TEXT);
    expect(
      changedGroups(original, { ...original, x: 20, strokeColor: "blue" }),
    ).toBe(GEOMETRY | STYLE);
    expect(changedGroups(original, { ...original, isDeleted: true })).toBe(ALL);
    expect(changedGroups(original, { ...original, version: 100 })).toBe(0);
  });
  it("removes already acknowledged changes while preserving a next own gesture", () => {
    const sent = {
      element: { ...original, x: 20 },
      revision: 1,
      fields: fieldsOf(baseline),
      groups: GEOMETRY,
    };
    const committed = {
      ...baseline,
      json: JSON.stringify(sent.element),
      revision: 2,
      fields: { ...fieldsOf(baseline), geometry: 2 },
    };
    const queued = {
      ...sent,
      element: { ...sent.element, strokeColor: "blue" },
      groups: GEOMETRY | STYLE,
    };
    const next = rebaseQueued(queued, sent, committed);
    expect(next.groups).toBe(STYLE);
    const movedAgain = rebaseQueued(
      { ...sent, element: { ...sent.element, x: 30 } },
      sent,
      committed,
    );
    expect(movedAgain.fields.geometry).toBe(2);
  });
  it("does not rebase over an incompatible later edit by another participant", () => {
    const sent = {
      element: { ...original, x: 20 },
      revision: 1,
      fields: fieldsOf(baseline),
      groups: GEOMETRY,
    };
    const queued = { ...sent, element: { ...sent.element, x: 30 } };
    const foreign = {
      ...baseline,
      json: JSON.stringify({ ...original, x: 999 }),
      revision: 3,
      fields: { ...fieldsOf(baseline), geometry: 3 },
    };
    expect(rebaseQueued(queued, sent, foreign).fields.geometry).toBe(1);
  });
});
