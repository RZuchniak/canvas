import { expect, test } from "vitest";
import {
  accessibleBoardLink,
  parseInstanceSetup,
  parseInstanceInvite,
} from "./instances";
import { selectedWorkshopNotes, workshopRecap } from "./workshop-recap";

test("the recap includes selected, committed notes once and never creates a grant", () => {
  const records = [
    {
      id: "note",
      deleted: false,
      json: '{"boundElements":[{"id":"text","type":"text"}]}',
    },
    {
      id: "text",
      deleted: false,
      json: '{"type":"text","originalText":"Add a rollback check"}',
    },
    {
      id: "unselected",
      deleted: false,
      json: '{"type":"text","text":"Unselected note"}',
    },
    {
      id: "removed",
      deleted: true,
      json: '{"type":"text","text":"Deleted note"}',
    },
  ];
  const notes = selectedWorkshopNotes(records, ["note", "text", "removed"]);
  expect(notes).toEqual(["Add a rollback check"]);
  const instance = {
    origin: "https://boards.example.org",
    id: "a".repeat(64),
    oidc: null,
  };
  const link = accessibleBoardLink(
    "https://app.example.org",
    "retro",
    instance,
  );
  expect(parseInstanceSetup(new URL(link).hash)).toEqual({
    origin: instance.origin,
    id: instance.id,
    boardId: "retro",
  });
  expect(parseInstanceInvite(new URL(link).hash)).toBeNull();
  expect(
    workshopRecap("Release retro", link, notes, [
      { body: "Update checklist", assignee: "Morgan", done: false },
      { body: "Run a restore", assignee: "", done: true },
    ]),
  ).toBe(
    [
      "Release retro",
      "",
      "Decisions",
      "- Add a rollback check",
      "",
      "Action items",
      "- Update checklist · Morgan",
      "- Run a restore · Unassigned · Done",
      "",
      `Board: ${link}`,
    ].join("\n"),
  );
});
