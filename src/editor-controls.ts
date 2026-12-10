import { installContextSubmenus } from "./context-menu";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

// Everything else about keys and the wheel is stock Excalidraw: number keys pick
// tools (1 selection ... 8 text, 0 eraser), a plain scroll pans, and Ctrl/Cmd
// scroll or a trackpad pinch zooms. The one change: images are inserted through
// our own upload picker, so key 9 opens it instead of Excalidraw's image tool.
const IMAGE_KEY = "9";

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
    if (event.key !== IMAGE_KEY) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (editable) uploadImage();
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
  window.addEventListener("keydown", keydown, true);
  root.addEventListener("pointerdown", pointerdown, true);
  return () => {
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
    window.removeEventListener("keydown", keydown, true);
  };
}
