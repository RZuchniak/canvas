import type { ActionItem, ElementRecord } from "./domain";

export function selectedWorkshopNotes(
  records: Pick<ElementRecord, "id" | "json" | "deleted">[],
  selected: string[],
): string[] {
  const scene = new Map(
    records
      .filter((record) => !record.deleted)
      .map((record) => [record.id, record]),
  );
  const seen = new Set<string>();
  const notes: string[] = [];
  for (const id of selected) {
    try {
      const record = scene.get(id);
      if (!record) continue;
      const element = JSON.parse(record.json);
      const textId =
        element.type === "text"
          ? id
          : element.boundElements?.find(
              (binding: { type: string }) => binding.type === "text",
            )?.id;
      const textRecord = scene.get(textId);
      if (!textRecord || seen.has(textId)) continue;
      const text = textId === id ? element : JSON.parse(textRecord.json);
      const content =
        typeof text.originalText === "string" ? text.originalText : text.text;
      if (
        text.type === "text" &&
        typeof content === "string" &&
        content.trim()
      ) {
        seen.add(textId);
        notes.push(content.trim());
      }
    } catch {
      // Older imported elements can be missing text or binding metadata.
    }
  }
  return notes;
}

export function workshopRecap(
  title: string,
  link: string,
  decisions: string[],
  actions: Pick<ActionItem, "body" | "assignee" | "done">[],
): string {
  const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
  return [
    oneLine(title),
    ...(decisions.length
      ? ["", "Decisions", ...decisions.map((text) => `- ${oneLine(text)}`)]
      : []),
    ...(actions.length
      ? [
          "",
          "Action items",
          ...actions.map(
            ({ body, assignee, done }) =>
              `- ${oneLine(body)} · ${oneLine(assignee) || "Unassigned"}${done ? " · Done" : ""}`,
          ),
        ]
      : []),
    "",
    `Board: ${link}`,
  ].join("\n");
}
