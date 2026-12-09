/**
 * Excalidraw's right-click menu is one long list. Fold related items into
 * submenus that open on hover or with the arrow keys. Excalidraw still owns
 * its items: the originals stay in place, hidden, and each submenu row
 * clicks the original so the action runs exactly as before.
 */
const GROUPS: { label: string; items: (string | "-")[] }[] = [
  {
    label: "Copy as",
    items: ["copyAsPng", "copyAsSvg", "copyText", "copyElementLink"],
  },
  { label: "Styles", items: ["copyStyles", "pasteStyles"] },
  {
    label: "Frame",
    items: [
      "wrapSelectionInFrame",
      "selectAllElementsInFrame",
      "removeAllElementsFromFrame",
    ],
  },
  {
    label: "Text",
    items: ["bindText", "unbindText", "wrapTextInContainer", "autoResize"],
  },
  {
    label: "Arrange",
    items: [
      "bringToFront",
      "bringForward",
      "sendBackward",
      "sendToBack",
      "-",
      "flipHorizontal",
      "flipVertical",
    ],
  },
  {
    label: "View",
    items: ["gridMode", "objectsSnapMode", "zenMode", "viewMode", "stats"],
  },
];

const chevron =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>';

const visibleButtons = (menu: Element) =>
  [...menu.children]
    .filter(
      (li): li is HTMLElement =>
        li instanceof HTMLElement &&
        li.tagName === "LI" &&
        !li.classList.contains("cm-hidden"),
    )
    .map((li) => li.querySelector<HTMLButtonElement>(":scope > button"))
    .filter((b): b is HTMLButtonElement => !!b);

function arrowKeys(menu: HTMLElement, e: KeyboardEvent) {
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return false;
  const list = visibleButtons(menu);
  if (!list.length) return false;
  const at = list.indexOf(document.activeElement as HTMLButtonElement);
  const step = e.key === "ArrowDown" ? 1 : -1;
  list[(at + step + list.length) % list.length]?.focus();
  e.preventDefault();
  return true;
}

function build(menu: HTMLElement) {
  menu.dataset.grouped = "1";
  const subs: { li: HTMLElement; panel: HTMLElement; close(): void }[] = [];
  const closeOthers = (keep?: HTMLElement) =>
    subs.forEach((s) => s.li !== keep && s.close());

  for (const group of GROUPS) {
    const present = group.items
      .map((name) =>
        name === "-"
          ? "-"
          : menu.querySelector<HTMLElement>(
              `:scope > li[data-testid="${name}"]`,
            ),
      )
      .filter((x): x is HTMLElement | "-" => !!x);
    const items = present.filter((x): x is HTMLElement => x !== "-");
    if (items.length < 2) continue;

    const li = document.createElement("li");
    li.className = "cm-sub";
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "context-menu-item cm-sub-trigger";
    trigger.setAttribute("aria-haspopup", "menu");
    trigger.setAttribute("aria-expanded", "false");
    trigger.innerHTML = `<div class="context-menu-item__label"></div><span class="cm-sub-chevron">${chevron}</span>`;
    trigger.querySelector("div")!.textContent = group.label;
    const panel = document.createElement("ul");
    panel.className = "context-menu cm-submenu";
    panel.setAttribute("role", "menu");
    panel.setAttribute("aria-label", group.label);

    let lastWasItem = false;
    for (const entry of present) {
      if (entry === "-") {
        if (lastWasItem) {
          const hr = document.createElement("hr");
          hr.className = "context-menu-item-separator";
          panel.append(hr);
        }
        lastWasItem = false;
        continue;
      }
      const original = entry.querySelector("button");
      if (!original) continue;
      const row = document.createElement("li");
      const copy = original.cloneNode(true) as HTMLButtonElement;
      copy.setAttribute("role", "menuitem");
      copy.addEventListener("click", (e) => {
        e.stopPropagation();
        entry.click();
      });
      row.append(copy);
      panel.append(row);
      entry.classList.add("cm-hidden");
      lastWasItem = true;
    }
    panel.lastElementChild?.tagName === "HR" && panel.lastElementChild.remove();

    let timer = 0;
    const place = () => {
      const box = trigger.getBoundingClientRect();
      panel.style.visibility = "hidden";
      panel.classList.add("is-open");
      const w = panel.offsetWidth;
      const h = panel.offsetHeight;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      let left = box.right + 4;
      if (left + w > vw - 8) left = Math.max(8, box.left - w - 4);
      let top = box.top - 6;
      if (top + h > vh - 8) top = Math.max(8, vh - h - 8);
      panel.style.left = `${Math.round(left)}px`;
      panel.style.top = `${Math.round(top)}px`;
      panel.style.visibility = "";
    };
    const open = (focus = false) => {
      clearTimeout(timer);
      closeOthers(li);
      if (!panel.classList.contains("is-open")) place();
      li.classList.add("is-open");
      trigger.setAttribute("aria-expanded", "true");
      if (focus) visibleButtons(panel)[0]?.focus();
    };
    const close = () => {
      clearTimeout(timer);
      panel.classList.remove("is-open");
      li.classList.remove("is-open");
      trigger.setAttribute("aria-expanded", "false");
    };
    const closeSoon = () => {
      clearTimeout(timer);
      timer = window.setTimeout(close, 160);
    };
    li.addEventListener("pointerenter", () => open());
    li.addEventListener("pointerleave", closeSoon);
    trigger.addEventListener("click", (e) => {
      e.stopPropagation();
      open(true);
    });
    trigger.addEventListener("keydown", (e) => {
      if (e.key === "ArrowRight" || e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        e.stopPropagation();
        open(true);
      }
    });
    panel.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (arrowKeys(panel, e)) return;
      if (e.key === "ArrowLeft" || e.key === "Escape") {
        e.preventDefault();
        close();
        trigger.focus();
      }
    });
    li.append(trigger, panel);
    items[0].before(li);
    subs.push({ li, panel, close });
  }

  // Separators with nothing visible between them go.
  let seen = false;
  let lastSep: HTMLElement | null = null;
  for (const child of [...menu.children] as HTMLElement[]) {
    if (child.tagName === "HR") {
      child.classList.toggle("cm-hidden", !seen);
      if (seen) lastSep = child;
      seen = false;
    } else if (!child.classList.contains("cm-hidden")) {
      seen = true;
      lastSep = null;
    }
  }
  lastSep?.classList.add("cm-hidden");

  // Excalidraw sized and placed the menu for its full length; fit it again.
  const popover = menu.closest<HTMLElement>(".popover");
  if (popover?.style.overflowY === "scroll") {
    popover.style.overflowY = "";
    popover.style.height = "";
  }
  if (popover) {
    const box = popover.getBoundingClientRect();
    const over = box.bottom - (window.innerHeight - 10);
    if (over > 0)
      popover.style.top = `${Math.max(10, parseFloat(popover.style.top || "0") - over)}px`;
  }

  menu.addEventListener("keydown", (e) => {
    if (e.target instanceof Element && e.target.closest(".cm-submenu")) return;
    arrowKeys(menu, e);
  });
  menu.addEventListener("pointerover", (e) => {
    const sub = (e.target as Element).closest(".cm-sub");
    if (!sub) closeOthers();
  });
}

/** Watch `root` for Excalidraw's context menu and group it each time it opens. */
export function installContextSubmenus(root: HTMLElement) {
  const check = () => {
    root
      .querySelectorAll<HTMLElement>(
        ".context-menu:not(.cm-submenu):not([data-grouped])",
      )
      .forEach(build);
  };
  const watch = new MutationObserver(check);
  watch.observe(root, { subtree: true, childList: true });
  check();
  return () => watch.disconnect();
}
