import { installContextSubmenus } from "./context-menu";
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
  // "Canvas & Shape properties" from the right-click menu opens where the
  // menu was opened, and its title bar drags it around.
  let menuAt: { x: number; y: number } | null = null;
  let stats: HTMLElement | null = null;
  let drag: { dx: number; dy: number; id: number } | null = null;
  const contextmenu = (e: MouseEvent) => {
    menuAt = { x: e.clientX, y: e.clientY };
  };
  const forgetMenu = () => {
    menuAt = null;
  };
  const moveStats = (el: HTMLElement, x: number, y: number) => {
    const parent = (el.offsetParent as HTMLElement | null) || root;
    const box = parent.getBoundingClientRect();
    const area = root.getBoundingClientRect();
    const gap = 8;
    const left = Math.max(
      area.left + gap,
      Math.min(x, area.right - el.offsetWidth - gap),
    );
    const top = Math.max(
      area.top + gap,
      Math.min(y, area.bottom - el.offsetHeight - gap),
    );
    el.style.left = `${Math.round(left - box.left)}px`;
    el.style.top = `${Math.round(top - box.top)}px`;
    el.style.right = "auto";
  };
  const watchStats = () => {
    const next = root.querySelector<HTMLElement>(".exc-stats");
    if (next === stats) return;
    stats = next;
    if (!next) return;
    next.classList.add("is-floating");
    if (menuAt) moveStats(next, menuAt.x + 4, menuAt.y + 4);
    menuAt = null;
  };
  const keepStatsInView = () => {
    if (stats?.isConnected && stats.style.left) {
      const box = stats.getBoundingClientRect();
      moveStats(stats, box.left, box.top);
    }
  };
  const dragMove = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id || !stats) return;
    moveStats(stats, e.clientX - drag.dx, e.clientY - drag.dy);
  };
  const dragEnd = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    stats?.classList.remove("is-dragging");
    window.removeEventListener("pointermove", dragMove, true);
    window.removeEventListener("pointerup", dragEnd, true);
    window.removeEventListener("pointercancel", dragEnd, true);
  };
  const pointerdown = (e: PointerEvent) => {
    stop();
    forgetMenu();
    const target = e.target as HTMLElement | null;
    const handle = target?.closest(".exc-stats .title");
    if (!handle || target?.closest(".close") || e.button !== 0) return;
    const el = handle.closest<HTMLElement>(".exc-stats");
    if (!el) return;
    e.preventDefault();
    stats = el;
    const box = el.getBoundingClientRect();
    drag = {
      dx: e.clientX - box.left,
      dy: e.clientY - box.top,
      id: e.pointerId,
    };
    el.classList.add("is-dragging");
    window.addEventListener("pointermove", dragMove, true);
    window.addEventListener("pointerup", dragEnd, true);
    window.addEventListener("pointercancel", dragEnd, true);
  };
  // When Excalidraw's properties pane (Stroke, Opacity, Layers…) is open,
  // slide our left tool column over so it sits beside the pane instead of
  // under it. The pane's width changes with what is selected, so measure it.
  let pane: Element | null = null;
  let placing = 0;
  const schedule = () => {
    if (!placing) placing = requestAnimationFrame(place);
  };
  const paneSize = new ResizeObserver(schedule);
  // Position relative to the canvas root, ignoring transforms so a pane that
  // is still sliding in is measured where it will end up.
  const offsetIn = (el: HTMLElement) => {
    let left = 0;
    let top = 0;
    let node: HTMLElement | null = el;
    while (node && node !== root && root.contains(node)) {
      left += node.offsetLeft;
      top += node.offsetTop;
      node = node.offsetParent as HTMLElement | null;
    }
    if (node === root) return { left, top };
    const box = el.getBoundingClientRect();
    const rootBox = root.getBoundingClientRect();
    return { left: box.left - rootBox.left, top: box.top - rootBox.top };
  };
  function place() {
    placing = 0;
    watchStats();
    const tools = root.querySelector<HTMLElement>(".canvas-extra-tools");
    if (!tools) return;
    const next = root.querySelector(".App-menu__left");
    if (next !== pane) {
      if (pane) paneSize.unobserve(pane);
      pane = next;
      if (pane) paneSize.observe(pane);
    }
    // Zen mode slides the pane off screen but leaves it in the page.
    const el = pane instanceof HTMLElement ? pane : null;
    const shown =
      !!el &&
      el.offsetWidth > 0 &&
      !el.closest(".transition-left, .transition-right");
    let shift = 0;
    let minHeight = 0;
    if (el && shown) {
      const at = offsetIn(el);
      shift = Math.max(0, at.left + el.offsetWidth + 10 - tools.offsetLeft);
      // A short pane (a frame's, say) stretches to end level with the tools
      // beside it, so the column never hangs below the pane.
      minHeight = tools.offsetTop + tools.offsetHeight - at.top;
    }
    const value = `${Math.round(shift)}px`;
    if (root.style.getPropertyValue("--pane-shift") !== value)
      root.style.setProperty("--pane-shift", value);
    const height = `${Math.max(0, Math.round(minHeight))}px`;
    if (root.style.getPropertyValue("--pane-min-height") !== height)
      root.style.setProperty("--pane-min-height", height);
    root.classList.toggle("has-props-pane", shift > 0);
  }
  const paneWatch = new MutationObserver(schedule);
  paneWatch.observe(root, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["class"],
  });
  const resize = () => {
    schedule();
    keepStatsInView();
  };
  window.addEventListener("resize", resize);
  root.addEventListener("contextmenu", contextmenu, true);
  window.addEventListener("keydown", forgetMenu, true);
  place();
  const stopSubmenus = installContextSubmenus(root);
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
    stopSubmenus();
    paneSize.disconnect();
    cancelAnimationFrame(placing);
    window.removeEventListener("resize", resize);
    root.removeEventListener("contextmenu", contextmenu, true);
    window.removeEventListener("keydown", forgetMenu, true);
    window.removeEventListener("pointermove", dragMove, true);
    window.removeEventListener("pointerup", dragEnd, true);
    window.removeEventListener("pointercancel", dragEnd, true);
    root.style.removeProperty("--pane-shift");
    root.style.removeProperty("--pane-min-height");
    root.classList.remove("has-props-pane");
    root.removeEventListener("pointerdown", pointerdown, true);
    observer.disconnect();
    window.removeEventListener("keydown", keydown, true);
    root.removeEventListener("wheel", wheel, true);
  };
}
