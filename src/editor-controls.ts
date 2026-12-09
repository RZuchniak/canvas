import { CaptureUpdateAction } from "@excalidraw/excalidraw";
import type {
  AppState,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";

const tools = [
  ["1", "hand", "H"],
  ["2", "selection", "V"],
  ["3", "rectangle", "R"],
  ["4", "diamond", "D"],
  ["5", "ellipse", "O"],
  ["6", "arrow", "A"],
  ["7", "line", "L"],
  ["8", "freedraw", "P"],
  ["9", "text", "T"],
  ["0", "image", ""],
] as const;

export function installEditorControls(
  root: HTMLElement,
  api: ExcalidrawImperativeAPI,
  editable: boolean,
  uploadImage: () => void,
) {
  const keydown = (event: KeyboardEvent) => {
    const target = event.target;
    if (
      !(target instanceof HTMLElement) ||
      target.closest(
        'input:not([type="radio"]), textarea, select, [role="dialog"]',
      ) ||
      target.isContentEditable ||
      api.getAppState().editingTextElement ||
      api.getAppState().openDialog ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey ||
      event.isComposing
    )
      return;
    const tool = tools.find(([key]) => key === event.key);
    if (!tool) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const type = tool[1];
    if (!editable && type !== "hand" && type !== "selection") return;
    if (type === "image") uploadImage();
    else api.setActiveTool({ type });
  };
  const wheel = (event: WheelEvent) => {
    // Only the drawing surface zooms. Panels, text editing and native pinch
    // gestures retain their normal scrolling/zoom behavior.
    if (
      !(event.target instanceof HTMLCanvasElement) ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      !event.deltaY
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    const app = api.getAppState();
    const delta =
      event.deltaY *
      (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? app.height : 1);
    const value = Math.max(
      0.1,
      Math.min(
        30,
        app.zoom.value *
          Math.exp(-Math.max(-300, Math.min(300, delta)) * 0.002),
      ),
    ) as AppState["zoom"]["value"];
    // Keep the scene point beneath the mouse fixed while changing scale.
    api.updateScene({
      appState: {
        zoom: { value },
        scrollX:
          app.scrollX +
          (event.clientX - app.offsetLeft) * (1 / value - 1 / app.zoom.value),
        scrollY:
          app.scrollY +
          (event.clientY - app.offsetTop) * (1 / value - 1 / app.zoom.value),
      },
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  };
  // Excalidraw 0.18.1 has no shortcut-label override. Keep its rendered hints
  // and accessible shortcuts aligned with our adapter, including after remounts.
  const hints = () => {
    for (const [key, type, letter] of [
      ...tools,
      ["", "eraser", "E"],
    ] as const) {
      const input = root.querySelector<HTMLElement>(
        `[data-testid="toolbar-${type}"]`,
      );
      const label = input?.closest("label");
      if (!input || !label) continue;
      const shortcut = [letter, key].filter(Boolean).join(" ");
      if (input.getAttribute("aria-keyshortcuts") !== shortcut)
        input.setAttribute("aria-keyshortcuts", shortcut);
      const name = input.getAttribute("aria-label")?.split(" — ")[0];
      const title = `${name} — ${[letter, key].filter(Boolean).join(" or ")}`;
      if (label.title !== title) label.title = title;
      let hint = label.querySelector(".ToolIcon__keybinding");
      if (!hint && type === "hand") {
        hint = document.createElement("span");
        hint.className = "ToolIcon__keybinding";
        label.querySelector(".ToolIcon__icon")?.append(hint);
      }
      if (hint && hint.textContent !== (key || letter))
        hint.textContent = key || letter;
    }
  };
  hints();
  const observer = new MutationObserver(hints);
  observer.observe(root, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["aria-keyshortcuts", "title"],
  });
  window.addEventListener("keydown", keydown, true);
  root.addEventListener("wheel", wheel, { capture: true, passive: false });
  return () => {
    observer.disconnect();
    window.removeEventListener("keydown", keydown, true);
    root.removeEventListener("wheel", wheel, true);
  };
}
