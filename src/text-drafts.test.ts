import { describe, expect, it } from "vitest";
import {
  listTextDrafts,
  readTextDraft,
  saveTextDraft,
  textDraftKey,
} from "./text-drafts";
const origin = {
  endpoint: "https://canvas.example",
  database: "canvas",
  identity: "owner",
};
const baseline = {
  id: "text",
  boardId: "board",
  json: '{"id":"text","type":"text","text":"Before"}',
  revision: 3,
  deleted: false,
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
describe("unsent text recovery", () => {
  it("retains the original revision instead of silently rebasing an unsent draft", () => {
    const disk = storage();
    expect(saveTextDraft(disk, origin, baseline, "My unsent idea")).toBe(true);
    expect(readTextDraft(disk, origin, "board", "text")).toEqual({
      version: 1,
      value: "My unsent idea",
      baseline,
    });
  });
  it("isolates recovery by identity, server, database, board and element", () => {
    const disk = storage();
    saveTextDraft(disk, origin, baseline, "Private draft");
    for (const changed of [
      { ...origin, identity: "other" },
      { ...origin, endpoint: "https://elsewhere.example" },
      { ...origin, database: "other" },
    ])
      expect(readTextDraft(disk, changed, "board", "text")).toBeNull();
    expect(readTextDraft(disk, origin, "other-board", "text")).toBeNull();
    expect(readTextDraft(disk, origin, "board", "other-text")).toBeNull();
  });
  it("rejects malformed cross-board recovery and reports storage failure", () => {
    const disk = storage();
    disk.setItem(
      textDraftKey(origin, "board", "text"),
      JSON.stringify({
        version: 1,
        value: "x",
        baseline: { ...baseline, boardId: "other" },
      }),
    );
    expect(readTextDraft(disk, origin, "board", "text")).toBeNull();
    expect(
      saveTextDraft(
        {
          ...disk,
          setItem() {
            throw new Error("Quota exceeded");
          },
        },
        origin,
        baseline,
        "Keep this visible",
      ),
    ).toBe(false);
  });
  it("lists only the current identity's drafts, including invalid values for explicit recovery", () => {
    const disk = storage();
    saveTextDraft(disk, origin, baseline, "Preserved after object removal");
    saveTextDraft(
      disk,
      { ...origin, identity: "other" },
      baseline,
      "Another person's draft",
    );
    disk.setItem(textDraftKey(origin, "board", "corrupt"), "invalid-json");
    const drafts = listTextDrafts(disk, origin);
    expect(drafts).toHaveLength(2);
    expect(
      drafts.find((draft) => draft.elementId === "text")?.draft?.value,
    ).toBe("Preserved after object removal");
    expect(
      drafts.find((draft) => draft.elementId === "corrupt")?.draft,
    ).toBeNull();
  });
});
