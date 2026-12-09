import { convertToExcalidrawElements } from "@excalidraw/excalidraw";
import type { SceneElement } from "./domain";
export interface BoardTemplate {
  id: string;
  name: string;
  description: string;
  color: string;
  elements: () => SceneElement[];
}
export interface AiBoardPlan {
  title: string;
  sections: Array<{ title: string; notes: string[] }>;
}
const text = (label: string, x: number, y: number, size = 24) => ({
  type: "text" as const,
  text: label,
  x,
  y,
  fontSize: size,
  fontFamily: 2,
  strokeColor: "#263244",
});
const section = (
  label: string,
  x: number,
  color: string,
  width = 340,
  y = 100,
  height = 450,
) => [
  {
    type: "rectangle" as const,
    x,
    y,
    width,
    height,
    backgroundColor: color,
    fillStyle: "solid" as const,
    strokeColor: "transparent",
    roughness: 0,
  },
  text(label, x + 24, y + 24, 22),
];
export function generatedBoardElements(
  plan: AiBoardPlan,
  title: string,
): SceneElement[] {
  const colors = ["#e0f1e5", "#fff0d6", "#e5e9fc", "#dceaf8", "#f8e2e8"];
  const width = 384;
  const noteHeight = 176;
  const noteStep = noteHeight + 14;
  const rows = Math.max(1, ...plan.sections.map(({ notes }) => notes.length));
  return convertToExcalidrawElements([
    text(title, 0, 0, 32),
    ...plan.sections.flatMap(({ title, notes }, index) => {
      const x = index * (width + 24);
      return [
        ...section(
          title,
          x,
          colors[index],
          width,
          100,
          92 + rows * noteStep,
        ).map((element) =>
          element.type === "text"
            ? { ...element, width: width - 48, autoResize: false }
            : element,
        ),
        ...notes.map((label, row) => ({
          type: "rectangle" as const,
          x: x + 24,
          y: 176 + row * noteStep,
          width: width - 48,
          height: noteHeight,
          backgroundColor: "#fff0a6",
          fillStyle: "solid" as const,
          strokeColor: "#d9bf60",
          roughness: 0,
          roundness: { type: 3 },
          label: {
            text: label,
            fontSize: 20,
            fontFamily: 2,
            strokeColor: "#403a22",
          },
        })),
      ];
    }),
  ]) as unknown as SceneElement[];
}
export const templates: BoardTemplate[] = [
  {
    id: "blank",
    name: "Blank board",
    description: "Make room for your next big idea.",
    color: "#eff2f7",
    elements: () => [],
  },
  {
    id: "retro",
    name: "Team retrospective",
    description: "Reflect together. Leave with a clear next step.",
    color: "#dcf1e5",
    elements: () =>
      convertToExcalidrawElements([
        text("A little reflection. A better next chapter.", 0, 0, 32),
        ...section("What went well", 0, "#e0f1e5"),
        ...section("What could improve", 370, "#fff0d6"),
        ...section("What we’ll try next", 740, "#e5e9fc"),
      ]) as unknown as SceneElement[],
  },
  {
    id: "brainstorm",
    name: "Brainstorm",
    description: "Explore possibilities, then connect the dots.",
    color: "#f9edc8",
    elements: () =>
      convertToExcalidrawElements([
        text("What if we could…", 0, 0, 36),
        ...section("The opportunity", 0, "#fff0d6"),
        ...section("Ideas, big and small", 370, "#e5e9fc", 700),
      ]) as unknown as SceneElement[],
  },
  {
    id: "matrix",
    name: "Prioritization matrix",
    description: "Find the ideas that make the biggest difference.",
    color: "#e7e4fa",
    elements: () =>
      convertToExcalidrawElements([
        text("Where should we focus?", 0, 0, 32),
        ...section("Quick wins", 0, "#e0f1e5", 450, 100, 300),
        text("Low effort · High impact", 24, 166, 18),
        ...section("Big bets", 480, "#e5e9fc", 450, 100, 300),
        text("High effort · High impact", 504, 166, 18),
        ...section("Fill-ins", 0, "#fff0d6", 450, 430, 300),
        text("Low effort · Low impact", 24, 496, 18),
        ...section("Defer", 480, "#f1f2f4", 450, 430, 300),
        text("High effort · Low impact", 504, 496, 18),
        text("Move your ideas between quadrants.", 0, 770, 20),
      ]) as unknown as SceneElement[],
  },
  {
    id: "planning",
    name: "Project planning",
    description: "Turn a shared goal into a practical plan.",
    color: "#ddecfa",
    elements: () =>
      convertToExcalidrawElements([
        text("From idea to done", 0, 0, 36),
        ...section("Backlog", 0, "#f1f2f4"),
        ...section("In progress", 370, "#e5e9fc"),
        ...section("Done", 740, "#e0f1e5"),
      ]) as unknown as SceneElement[],
  },
];
