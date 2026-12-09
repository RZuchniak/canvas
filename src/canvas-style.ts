// Default look for shapes, notes and text that Canvas places on a board.
// Colours follow Excalidraw's own pastel palette so placed content matches
// what people draw with the toolbar.
// Excalifont: Excalidraw's own hand-drawn font (SIL Open Font Licence),
// which suits the sketchy board better than the rounded Nunito it replaced.
export const CANVAS_FONT = 5;
export const CANVAS_INK = "#1e1e1e";
export const CANVAS_BACKGROUND = "#ffffff";
export const STICKY = {
  backgroundColor: "#fff3bf",
  strokeColor: "#f4d77a",
  textColor: "#5c4813",
} as const;
export const SECTION_COLORS = {
  green: { fill: "#ebfbee", stroke: "#b2f2bb" },
  yellow: { fill: "#fff9db", stroke: "#ffec99" },
  blue: { fill: "#e7f5ff", stroke: "#a5d8ff" },
  violet: { fill: "#f3f0ff", stroke: "#d0bfff" },
  gray: { fill: "#f8f9fa", stroke: "#e9ecef" },
  pink: { fill: "#fff0f6", stroke: "#fcc2d7" },
} as const;
export type SectionColor = keyof typeof SECTION_COLORS;
export const sticky = (
  x: number,
  y: number,
  text: string,
  width = 220,
  height = 180,
) => ({
  type: "rectangle" as const,
  x,
  y,
  width,
  height,
  backgroundColor: STICKY.backgroundColor,
  fillStyle: "solid" as const,
  strokeColor: STICKY.strokeColor,
  strokeWidth: 1,
  roughness: 0,
  roundness: { type: 3 as const },
  label: {
    text,
    fontSize: 20,
    fontFamily: CANVAS_FONT,
    strokeColor: STICKY.textColor,
  },
});
export const initialAppState = {
  viewBackgroundColor: CANVAS_BACKGROUND,
  currentItemFontFamily: CANVAS_FONT,
  currentItemRoughness: 0,
  currentItemStrokeColor: CANVAS_INK,
  currentItemRoundness: "round" as const,
  currentItemStrokeWidth: 1,
};
