import { describe, it, expect } from "vitest";
import { sceneFingerprint, remapElementIds } from "./scene";
describe("scene command preparation", () => {
  it("ignores editor version churn but preserves semantic edits", () => {
    expect(sceneFingerprint({ id: "a", x: 10, version: 1 })).toBe(
      sceneFingerprint({ id: "a", x: 10, version: 2 }),
    );
    expect(sceneFingerprint({ id: "a", x: 10 })).not.toBe(
      sceneFingerprint({ id: "a", x: 11 }),
    );
  });
  it("remaps graph references without replacing user text or asset ids", () => {
    const result = remapElementIds(
      [
        {
          id: "a",
          text: "a",
          fileId: "a",
          boundElements: [{ id: "b", type: "arrow" }],
        },
        { id: "b", startBinding: { elementId: "a" } },
      ],
      new Map([
        ["a", "new-a"],
        ["b", "new-b"],
      ]),
    );
    expect(result[0]).toEqual({
      id: "new-a",
      text: "a",
      fileId: "a",
      boundElements: [{ id: "new-b", type: "arrow" }],
    });
    expect(result[1].startBinding).toEqual({ elementId: "new-a" });
  });
  it("detects nested connector and freehand changes", () => {
    expect(
      sceneFingerprint({ id: "a", startBinding: { elementId: "one" } }),
    ).not.toBe(
      sceneFingerprint({ id: "a", startBinding: { elementId: "two" } }),
    );
    expect(
      sceneFingerprint({
        id: "a",
        points: [
          [0, 0],
          [10, 20],
        ],
      }),
    ).not.toBe(
      sceneFingerprint({
        id: "a",
        points: [
          [0, 0],
          [10, 21],
        ],
      }),
    );
    expect(sceneFingerprint({ id: "a", binding: { x: 1, y: 2 } })).toBe(
      sceneFingerprint({ binding: { y: 2, x: 1 }, id: "a" }),
    );
  });
});
