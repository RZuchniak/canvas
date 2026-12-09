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
  // Wheel zoom eases toward a target level instead of jumping. Each wheel
  // event moves the target and re-anchors on the cursor; a frame loop then
  // closes the gap, keeping the scene point under the cursor fixed.
  const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  let target = 0;
  let anchor = { x: 0, y: 0, sceneX: 0, sceneY: 0 };
  let lastSet = 0;
  let frame = 0;
  let lastTime = 0;
  const stop = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    target = 0;
  };
  const apply = (value: number) => {
    lastSet = value;
    api.updateScene({
      appState: {
        zoom: { value: value as AppState["zoom"]["value"] },
        scrollX: anchor.x / value - anchor.sceneX,
        scrollY: anchor.y / value - anchor.sceneY,
      },
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  };
  const step = (time: number) => {
    frame = 0;
    const current = api.getAppState().zoom.value;
    // Something else changed the zoom (buttons, fit to screen): let it win.
    if (Math.abs(current - lastSet) > 1e-6) return stop();
    const dt = Math.min(64, lastTime ? time - lastTime : 16);
    lastTime = time;
    const gap = Math.log(target / current);
    if (Math.abs(gap) < 0.002) {
      apply(target);
      target = 0;
      return;
    }
    // Ease in log space so zooming in and out feel the same speed.
    apply(current * Math.exp(gap * (1 - Math.exp(-dt / 70))));
    frame = requestAnimationFrame(step);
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
    ) {
      if (event.ctrlKey || event.metaKey) stop();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const app = api.getAppState();
    const delta =
      event.deltaY *
      (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? app.height : 1);
    const from = target || app.zoom.value;
    target = Math.max(
      0.1,
      Math.min(
        30,
        from * Math.exp(-Math.max(-300, Math.min(300, delta)) * 0.002),
      ),
    );
    const x = event.clientX - app.offsetLeft;
    const y = event.clientY - app.offsetTop;
    anchor = {
      x,
      y,
      sceneX: x / app.zoom.value - app.scrollX,
      sceneY: y / app.zoom.value - app.scrollY,
    };
    lastSet = app.zoom.value;
    if (reduceMotion?.matches) {
      apply(target);
      target = 0;
      return;
    }
    if (!frame) {
      lastTime = 0;
      frame = requestAnimationFrame(step);
    }
  };
  const pointerdown = () => stop();
  // When Excalidraw's properties pane (Stroke, Opacity, Layers…) is open,
  // slide our left tool column over so it sits beside the pane instead of
  // under it. The pane's width changes with what is selected, so measure it.
  let pane: Element | null = null;
  const paneSize = new ResizeObserver(() => place());
  const place = () => {
    const tools = root.querySelector<HTMLElement>(".canvas-extra-tools");
    if (!tools) return;
    const next = root.querySelector(".App-menu__left");
    if (next !== pane) {
      if (pane) paneSize.unobserve(pane);
      pane = next;
      if (pane) paneSize.observe(pane);
    }
    let shift = 0;
    if (pane) {
      // Offsets ignore the pane's slide-in transform, so the target is right
      // from the first frame.
      let left = 0;
      let node = pane as HTMLElement | null;
      while (node && node !== root && root.contains(node)) {
        left += node.offsetLeft;
        node = node.offsetParent as HTMLElement | null;
      }
      const width = (pane as HTMLElement).offsetWidth;
      if (width && node === root)
        shift = Math.max(0, left + width + 10 - tools.offsetLeft);
      else if (width) {
        const box = pane.getBoundingClientRect();
        const rootLeft = root.getBoundingClientRect().left;
        shift = Math.max(0, box.right - rootLeft + 10 - tools.offsetLeft);
      }
    }
    const value = `${Math.round(shift)}px`;
    if (root.style.getPropertyValue("--pane-shift") !== value)
      root.style.setProperty("--pane-shift", value);
    root.classList.toggle("has-props-pane", shift > 0);
  };
  const paneWatch = new MutationObserver(place);
  paneWatch.observe(root, { subtree: true, childList: true });
  place();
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
  root.addEventListener("pointerdown", pointerdown, true);
  return () => {
    stop();
    paneWatch.disconnect();
    paneSize.disconnect();
    root.style.removeProperty("--pane-shift");
    root.classList.remove("has-props-pane");
    root.removeEventListener("pointerdown", pointerdown, true);
    observer.disconnect();
    window.removeEventListener("keydown", keydown, true);
    root.removeEventListener("wheel", wheel, true);
  };
}
