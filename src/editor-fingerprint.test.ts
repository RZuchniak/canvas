import { expect, it } from "vitest";
import {
  editorBaseline,
  editorFingerprint,
  editorSceneFingerprint,
  sameEditorScene,
} from "./editor-fingerprint";
it("detects pinned-editor in-place geometry, ordering and deletion changes", () => {
  const element = {
    id: "a",
    type: "rectangle",
    x: 0,
    version: 1,
    index: "a0",
    isDeleted: false,
  };
  const initial = editorFingerprint(element);
  element.x = 10;
  element.version++;
  expect(editorFingerprint(element)).not.toBe(initial);
  const moved = editorFingerprint(element);
  element.index = "a1";
  expect(editorFingerprint(element)).not.toBe(moved);
  const ordered = editorFingerprint(element);
  element.isDeleted = true;
  expect(editorFingerprint(element)).not.toBe(ordered);
});
it("does not trust editor version assumptions for unversioned transport data", () => {
  const element = { id: "a", text: "First" };
  const initial = editorFingerprint(element);
  element.text = "Second";
  expect(editorFingerprint(element)).not.toBe(initial);
  const record = {
    id: "a",
    boardId: "board",
    revision: 1,
    deleted: false,
    json: JSON.stringify(element),
  };
  const old = editorBaseline(record);
  record.json = '{"id":"a","text":"Third"}';
  expect(editorBaseline(record).fingerprint).not.toBe(old.fingerprint);
});
it("compares exact semantic scene parts without treating bookkeeping as a user action", () => {
  const first = { id: "a", version: 1 },
    second = { id: "b", version: 1 };
  const initial = editorSceneFingerprint([first, second]);
  first.version++;
  expect(
    sameEditorScene(initial, editorSceneFingerprint([first, second])),
  ).toBe(true);
  expect(
    sameEditorScene(initial, editorSceneFingerprint([second, first])),
  ).toBe(false);
});
