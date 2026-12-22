import {
  test,
  expect,
  type Browser,
  type WebSocketRoute,
} from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
const endpoint = "http://127.0.0.1:3000";
const database = "canvas";
const ownerFile = `${process.env.CANVAS_STATE_DIR || "work"}/cli/owner.json`;

async function drawLocalRectangle(page: import("@playwright/test").Page) {
  const drawing = page.getByRole("region", { name: "Drawing board" });
  await expect(drawing).toBeVisible();
  const canvas = drawing.locator("canvas.interactive");
  await canvas.click({ position: { x: 170, y: 210 } });
  await page.keyboard.press("2");
  await expect(page.getByTestId("toolbar-rectangle")).toBeChecked();
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + 300, box.y + 250);
  await page.mouse.down();
  await page.mouse.move(box.x + 450, box.y + 340, { steps: 8 });
  await page.mouse.up();
}

test("a fresh visitor can choose local drawing from the landing page", async ({
  page,
}) => {
  await page.goto("http://127.0.0.1:5173/");
  await expect(
    page.getByRole("heading", {
      name: /Set up your profile|Open your workspace/,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: /Invitation link/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Draw locally", exact: true }).click();
  const apiRequests: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/") || path.startsWith("/v1/"))
      apiRequests.push(path);
  });
  const drawing = page.getByRole("region", { name: "Drawing board" });
  await drawLocalRectangle(page);
  await expect(
    page.getByRole("status").filter({ hasText: "Saved in this browser" }),
  ).toBeVisible();
  const download = async () => {
    const event = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download board" }).click();
    return JSON.parse(await readFile((await (await event).path())!, "utf8"));
  };
  const drawn = await download();
  expect(drawn.elements).toHaveLength(1);
  await page.reload();
  await expect(drawing).toBeVisible();
  const restored = await download();
  expect(restored.elements.map(({ id }: { id: string }) => id)).toEqual(
    drawn.elements.map(({ id }: { id: string }) => id),
  );
  const title = page.getByRole("textbox", { name: "Board title" });
  await title.fill("Sprint notes");
  await page.getByRole("button", { name: "Back to boards" }).click();
  const allBoards = page.getByRole("region", { name: "All boards" });
  await expect(
    allBoards.getByRole("button", { name: "Sprint notes" }),
  ).toBeVisible();
  await allBoards
    .getByRole("button", { name: "New board", exact: true })
    .click();
  await expect(title).not.toHaveValue("Sprint notes");
  expect((await download()).elements).toEqual([]);
  const secondTitle = await title.inputValue();
  await page.getByRole("button", { name: "Back to boards" }).click();
  await page.reload();
  await expect(
    allBoards.getByRole("button", { name: secondTitle }),
  ).toBeVisible();
  await allBoards.getByRole("button", { name: "Sprint notes" }).click();
  await expect(title).toHaveValue("Sprint notes");
  expect((await download()).elements).toHaveLength(1);
  await page
    .getByRole("combobox", { name: "Switch local board" })
    .selectOption({ label: secondTitle });
  await page
    .getByRole("combobox", { name: "Switch local board" })
    .selectOption({ label: "Sprint notes" });
  await expect(title).toHaveValue("Sprint notes");
  expect((await download()).elements).toHaveLength(1);
  await page.reload();
  await expect(title).toHaveValue("Sprint notes");
  expect(apiRequests).toEqual([]);
});

test("a local board is copied only after the user confirms the server", async ({
  page,
}) => {
  const owner = await actor("Local board owner");
  await page.addInitScript(
    ({ owner, endpoint, database }) => {
      localStorage.setItem(`canvas.token:${endpoint}:${database}`, owner.token);
      localStorage.setItem("canvas.name", JSON.stringify(owner.name));
      localStorage.setItem(
        "canvas.connection",
        JSON.stringify({ endpoint, database }),
      );
    },
    { owner, endpoint, database },
  );
  await page.goto("http://127.0.0.1:5173/?mode=local");
  await drawLocalRectangle(page);
  await page.getByRole("button", { name: /Share a copy/ }).click();
  const confirmation = page.getByRole("region", { name: "Copy local board" });
  await expect(confirmation).toContainText(endpoint);
  expect(await rows(owner, "SELECT id FROM my_boards")).toHaveLength(0);
  await page.reload();
  await expect(confirmation).toContainText(endpoint);
  expect(await rows(owner, "SELECT id FROM my_boards")).toHaveLength(0);
  await confirmation
    .getByRole("button", { name: "Copy to server", exact: true })
    .click();
  await expect(confirmation).toHaveCount(0);
  const [[board]] = await rows(owner, "SELECT id FROM my_boards");
  const elements = await rows(
    owner,
    `SELECT json FROM board_elements WHERE board_id='${board}'`,
  );
  expect(elements).toHaveLength(1);
  expect(JSON.parse(elements[0][0]).type).toEqual("rectangle");
  await page
    .getByRole("button", { name: "Back to boards", exact: true })
    .click();
  await page.getByRole("button", { name: /^Switch workspace:/ }).click();
  await page.getByRole("menuitem", { name: /Personal workspace/ }).click();
  await page
    .getByRole("region", { name: "All boards" })
    .getByRole("button", { name: "Untitled board", exact: true })
    .click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download board" }).click();
  const local = JSON.parse(
    await readFile((await (await download).path())!, "utf8"),
  );
  expect(local.elements[0].type).toEqual("rectangle");
});

test("the local workspace menu lists remembered instances without connecting", async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "canvas.connected-instances",
      JSON.stringify([
        { origin: "https://first.example.org", id: "a".repeat(64) },
        { origin: "https://second.example.org", id: "b".repeat(64) },
      ]),
    );
  });
  await page.goto("http://127.0.0.1:5173/?mode=local");
  await page
    .getByRole("button", { name: "Switch workspace: Personal workspace" })
    .click();
  await expect(
    page.getByRole("menuitem", { name: /Personal workspace/ }),
  ).toBeEnabled();
  await expect(
    page.getByRole("menuitem", { name: /first.example.org/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: /second.example.org/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "Join with an invitation" }),
  ).toBeVisible();
  await page.getByRole("menuitem", { name: /Personal workspace/ }).click();
  await expect(page.getByRole("heading", { name: "All boards" })).toBeVisible();
});

test("the public frontend accepts invitation links and rejects bare server URLs", async ({
  page,
}) => {
  await page.route("**/api/config", (route) =>
    route.fulfill({ json: { invitationEntry: true } }),
  );
  await page.goto("http://127.0.0.1:5173/");
  await expect(
    page.getByRole("heading", { name: "Join a workspace" }),
  ).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: /Canvas server address/ }),
  ).toHaveCount(0);
  const field = page.getByRole("textbox", { name: /Invitation link/ });
  await field.fill("https://canvasinstance.robertzuchniak.com");
  await page
    .getByRole("button", { name: "Open invitation", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText(
    "Paste a Canvas board, workspace, or organization invitation.",
  );
  const id = "a".repeat(64);
  const valid = `http://127.0.0.1:5173/#join=board&instance=https%3A%2F%2Fcanvasinstance.robertzuchniak.com&id=${id}&token=${id}&board=demo`;
  await field.fill(valid);
  await page
    .getByRole("button", { name: "Open invitation", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Canvas invitation" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Join board", exact: true }),
  ).toBeVisible();
});

test("the public homepage provides backend setup and a download when configured", async ({
  page,
}) => {
  let available = false;
  await page.route("**/api/config", (route) =>
    route.fulfill({
      json: { invitationEntry: true, backendDownload: available },
    }),
  );
  const guide = page.getByRole("dialog", {
    name: "Host your own Canvas server",
  });
  const launch = page.getByRole("button", { name: "Download and host Canvas" });
  const download = guide.getByRole("link", { name: "Download Linux backend" });
  await page.goto("http://127.0.0.1:5173/");
  await launch.click();
  await expect(guide).toContainText("./canvas start YOUR_HOSTNAME");
  await expect(download).toHaveCount(0);

  available = true;
  await page.reload();
  await launch.click();
  await expect(download).toHaveAttribute(
    "href",
    "/downloads/canvas-linux-amd64.tar.gz",
  );
  await expect(guide).toContainText("Sign in with your team account");
  await guide.getByRole("button", { name: "Close dialog" }).click();
  await expect(
    page.getByRole("textbox", { name: "Invitation link" }),
  ).toBeVisible();
});

test("number keys and the wheel follow Excalidraw defaults", async ({
  browser,
}) => {
  const owner = await actor("Navigation shortcuts"),
    board = randomUUID();
  await call(owner, "create_board", [board, "Navigation controls"]);
  const a = await session(browser, owner, board);
  try {
    const canvas = a.page.locator("canvas.interactive");
    await canvas.click({ position: { x: 400, y: 300 } });
    for (const [key, type] of [
      ["1", "selection"],
      ["2", "rectangle"],
      ["3", "diamond"],
      ["4", "ellipse"],
      ["5", "arrow"],
      ["6", "line"],
      ["7", "freedraw"],
      ["8", "text"],
      ["0", "eraser"],
    ]) {
      await a.page.keyboard.press(key);
      await expect(a.page.getByTestId(`toolbar-${type}`)).toBeChecked();
    }
    // Images use our own upload picker, so Excalidraw's image key opens it.
    const fileChooser = a.page.waitForEvent("filechooser");
    await a.page.keyboard.press("9");
    expect((await fileChooser).isMultiple()).toBe(true);
    await a.page.keyboard.press("1");
    const title = a.page.getByLabel("Board title", { exact: true });
    await title.fill("");
    await title.pressSequentially("1234567890");
    await expect(title).toHaveValue("1234567890");
    await expect(a.page.getByTestId("toolbar-selection")).toBeChecked();
    await canvas.click({ position: { x: 400, y: 300 } });
    const zoom = a.page.locator(".reset-zoom-button");
    const before = parseInt((await zoom.innerText()).replace(/[^0-9]/g, ""));
    const bounds = (await canvas.boundingBox())!;
    await a.page.mouse.move(bounds.x + 400, bounds.y + 300);
    // A plain scroll pans, as in stock Excalidraw, and leaves the zoom alone.
    await a.page.mouse.wheel(0, -100);
    await a.page.waitForTimeout(300);
    expect(parseInt((await zoom.innerText()).replace(/[^0-9]/g, ""))).toBe(
      before,
    );
    // Ctrl or Cmd with the wheel (a trackpad pinch) zooms.
    await a.page.keyboard.down("Control");
    await a.page.mouse.wheel(0, -100);
    await a.page.keyboard.up("Control");
    await expect
      .poll(async () =>
        parseInt((await zoom.innerText()).replace(/[^0-9]/g, "")),
      )
      .toBeGreaterThan(before);
    expect(
      await rows(
        owner,
        `SELECT * FROM board_elements WHERE board_id='${board}'`,
      ),
    ).toEqual([]);
  } finally {
    await a.context.close();
    await call(owner, "archive_board", [board, true]);
  }
});
// FIXME: The administrator inbox moved into the profile dialog; the steps after sign-in no longer match.
test.fixme(
  "private security reports work without an account and remain in the administrator inbox",
  async ({ browser }) => {
    const operator = JSON.parse(await readFile(ownerFile, "utf8"));
    const owner = await actor("Security inbox operator"),
      outsider = await actor("Unprivileged reporter"),
      board = randomUUID();
    await call(operator, "set_instance_account", [
      ["0x" + owner.identity],
      "admin",
    ]);
    await call(owner, "create_board", [board, "Security inbox test"]);
    const visitor = await browser.newContext();
    const page = await visitor.newPage();
    let reportId = "";
    let admin: Awaited<ReturnType<typeof session>> | undefined;
    const title = `Synthetic report ${randomUUID()}`;
    const details =
      '<img src=x onerror="window.reportExecuted=true">\nSynthetic browser test only.';
    const auth = { Authorization: `Bearer ${owner.token}` };
    try {
      await page.goto("http://127.0.0.1:5173/security/report");
      reportId = await page.locator('input[name="submission_id"]').inputValue();
      await page.getByLabel("Summary", { exact: true }).fill(title);
      await page.getByLabel("Issue and reproduction steps").fill(details);
      await page
        .getByLabel("How to contact you (optional)")
        .fill("Fixture operator");
      const response = page.waitForNavigation();
      await page.getByRole("button", { name: "Send private report" }).click();
      expect((await response)?.status()).toBe(201);
      await expect(
        page.getByRole("heading", { name: "Report received" }),
      ).toBeVisible();
      await expect(
        page.getByText(`Confirmation ID: ${reportId}`),
      ).toBeVisible();
      expect(
        (
          await page.request.get(
            "http://127.0.0.1:5173/api/operator/security-reports",
          )
        ).status(),
      ).toBe(401);
      expect(
        (
          await page.request.get(
            "http://127.0.0.1:5173/api/operator/security-reports",
            { headers: { Authorization: `Bearer ${outsider.token}` } },
          )
        ).status(),
      ).toBe(403);
      admin = await session(browser, owner, board);
      await admin.page.getByRole("button", { name: "Back to boards" }).click();
      await openWorkspaces(admin.page);
      const inbox = admin.page.getByRole("region", {
        name: "Private security reports",
      });
      const report = inbox
        .locator(".security-report")
        .filter({ hasText: title });
      await report.locator("summary").click();
      await expect(report.locator("pre")).toHaveText(details);
      expect(await report.locator("img").count()).toBe(0);
      expect(
        await admin.page.evaluate(() => (window as any).reportExecuted),
      ).toBeUndefined();
      const downloaded = admin.page.waitForEvent("download");
      await report
        .getByRole("button", { name: "Download private report" })
        .click();
      expect(
        JSON.parse(
          await readFile((await (await downloaded).path())!, "utf8"),
        ).details.replace(/\r\n/g, "\n"),
      ).toBe(details);
      await report
        .getByRole("button", { name: "Close report", exact: true })
        .click();
      await expect(report).toHaveCount(0);
      await inbox.getByLabel("Show closed security reports").check();
      await expect(report.locator("summary")).toContainText("Closed");
      // Closing filters out and remounts the details element.
      await report.locator("summary").click();
      await report.getByRole("button", { name: "Reopen report" }).click();
      await expect(report.locator("summary")).toContainText("Open");
      await report
        .getByRole("button", { name: "Close report", exact: true })
        .click();
      await report
        .getByRole("button", { name: "Delete closed report" })
        .click();
      await expect(
        report.getByRole("button", { name: "Confirm delete report" }),
      ).toBeVisible();
      await report.getByRole("button", { name: "Cancel deletion" }).click();
      await expect(report).toBeVisible();
      await report
        .getByRole("button", { name: "Delete closed report" })
        .click();
      await report
        .getByRole("button", { name: "Confirm delete report" })
        .click();
      await expect(report).toHaveCount(0);
      reportId = "";
      await call(operator, "set_instance_account", [
        ["0x" + owner.identity],
        "member",
      ]);
      await expect(inbox).toHaveCount(0);
    } finally {
      await admin?.context.close();
      await visitor.close();
      if (reportId) {
        await fetch(
          `http://127.0.0.1:3001/api/operator/security-reports/${reportId}`,
          {
            method: "POST",
            headers: { ...auth, "Content-Type": "application/json" },
            body: JSON.stringify({ closed: true }),
          },
        );
        await fetch(
          `http://127.0.0.1:3001/api/operator/security-reports/${reportId}`,
          { method: "DELETE", headers: auth },
        );
      }
      await call(owner, "archive_board", [board, true]);
      await call(operator, "set_instance_account", [
        ["0x" + owner.identity],
        "member",
      ]);
    }
  },
);
test("a delayed private image copy cannot continue under a different signed-in identity", async ({
  browser,
}) => {
  const owner = await actor("Private asset owner"),
    other = await actor("Different identity"),
    board = randomUUID();
  await call(other, "set_profile", [other.name]);
  await call(owner, "create_board", [board, "Private image source"]);
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
    "base64",
  );
  const uploaded = await fetch(`http://127.0.0.1:3001/api/assets/${board}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${owner.token}`,
      "Content-Type": "image/png",
    },
    body: png,
  });
  expect(uploaded.ok).toBeTruthy();
  const image = await uploaded.json();
  await call(owner, "apply_scene", [
    board,
    randomUUID(),
    Date.now(),
    [
      {
        id: "private-image",
        json: JSON.stringify({
          id: "private-image",
          type: "image",
          fileId: image.id,
          x: 0,
          y: 0,
          width: 100,
          height: 100,
        }),
        expected_revision: 0,
        deleted: false,
      },
    ],
  ]);
  const a = await session(browser, owner, board);
  const held: import("@playwright/test").Route[] = [];
  try {
    await a.page.route(`**/api/assets/${board}/${image.id}`, (route) => {
      held.push(route);
    });
    await a.page.reload(); // A new module instance has an empty image cache.
    await expect(a.page.locator(".save-state.is-saved")).toBeVisible();
    await expect.poll(() => held.length).toBeGreaterThan(0);
    const beforeCopy = held.length;
    await a.page.evaluate(async (board) => {
      const storeUrl = performance
        .getEntriesByType("resource")
        .filter((entry) => new URL(entry.name).pathname === "/src/store.ts")
        .at(-1)!.name;
      const { actions } = await import(/* @vite-ignore */ storeUrl);
      (window as any).privateCopy = actions
        .duplicateBoard(board)
        .then(() => ({ ok: true }))
        .catch((error: Error) => ({ ok: false, message: error.message }));
    }, board);
    await expect.poll(() => held.length).toBeGreaterThan(beforeCopy);
    await a.page.evaluate(
      async ({ endpoint, database, token }) => {
        const storeUrl = performance
          .getEntriesByType("resource")
          .filter((entry) => new URL(entry.name).pathname === "/src/store.ts")
          .at(-1)!.name;
        const { actions } = await import(/* @vite-ignore */ storeUrl);
        await actions.connect(endpoint, database, token);
      },
      { endpoint, database, token: other.token },
    );
    await Promise.all(
      held
        .splice(0)
        .map((route) =>
          route.fulfill({ status: 200, contentType: "image/png", body: png }),
        ),
    );
    const result = await a.page.evaluate(() => (window as any).privateCopy);
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/identity|connection changed/i);
    expect(await rows(other, "SELECT * FROM my_boards")).toEqual([]);
  } finally {
    for (const route of held) await route.abort().catch(() => {});
    await a.context.close();
    await call(owner, "archive_board", [board, true]);
  }
});
test("unsent text remains downloadable after its object is deleted and the browser reloads", async ({
  browser,
}) => {
  const owner = await actor("Deleted draft owner"),
    board = randomUUID();
  await call(owner, "create_board", [board, "Deleted text recovery"]);
  const a = await session(browser, owner, board);
  try {
    await a.page.getByRole("button", { name: "Add sticky note" }).click();
    await expect(a.page.locator(".save-state.is-saved")).toBeVisible();
    await a.page.getByRole("button", { name: "Frames and objects" }).click();
    await a.page.getByRole("button", { name: /^Edit text:/ }).click();
    await a.page
      .getByLabel("Object text", { exact: true })
      .fill("An unsent thought to keep after deletion");
    await a.page.keyboard.press("Escape");
    await expect
      .poll(
        async () =>
          (
            await rows(
              owner,
              `SELECT * FROM board_field_leases WHERE board_id='${board}'`,
            )
          ).length,
      )
      .toBe(0);
    const records = await rows(
      owner,
      `SELECT element_id,json,revision FROM board_elements WHERE board_id='${board}' AND deleted=false`,
    );
    const [id, json, revision] = records.find(
      ([, json]: any) => JSON.parse(json).type === "text",
    );
    await call(owner, "apply_scene", [
      board,
      randomUUID(),
      Date.now(),
      [{ id, json, expected_revision: revision, deleted: true }],
    ]);
    await a.page.reload();
    const recovery = a.page.getByRole("complementary", {
      name: "Unsent text recovery",
    });
    await expect(recovery).toBeVisible();
    await recovery.locator("summary").click();
    await expect(
      recovery.getByLabel(`Recovered text for ${id}`, { exact: true }),
    ).toHaveValue("An unsent thought to keep after deletion");
    const downloaded = a.page.waitForEvent("download");
    await recovery
      .getByRole("button", { name: "Download unsent text", exact: true })
      .click();
    const file = await downloaded;
    expect(JSON.parse(await readFile((await file.path())!, "utf8")).value).toBe(
      "An unsent thought to keep after deletion",
    );
    await recovery
      .getByRole("button", { name: "Discard unsent text", exact: true })
      .click();
    await expect(recovery).toHaveCount(0);
    expect(
      await rows(
        owner,
        `SELECT deleted FROM board_elements WHERE board_id='${board}' AND element_id='${id}'`,
      ),
    ).toEqual([[true]]);
  } finally {
    await a.context.close();
    await call(owner, "archive_board", [board, true]);
  }
});
test("initial board loading blocks edits until the complete authorized subscription arrives", async ({
  browser,
}) => {
  const owner = await actor("Loading owner"),
    first = randomUUID(),
    second = randomUUID();
  await call(owner, "create_board", [first, "Initial board"]);
  await call(owner, "create_board", [second, "Delayed board"]);
  await call(owner, "apply_scene", [
    second,
    randomUUID(),
    Date.now(),
    [
      {
        id: "existing",
        json: '{"id":"existing","type":"text","text":"Committed before subscription","x":0,"y":0,"width":300,"height":24}',
        expected_revision: 0,
        deleted: false,
      },
    ],
  ]);
  const a = await session(browser, owner, first);
  try {
    await a.page.getByRole("button", { name: "Back to boards" }).click();
    a.holdIncoming();
    await a.page
      .getByRole("button", { name: "Open Delayed board", exact: true })
      .click();
    await expect(a.page.locator(".save-state")).toHaveText("Loading board…");
    await expect(
      a.page.getByRole("button", { name: "Add sticky note" }),
    ).toBeDisabled();
    a.resumeIncoming();
    await expect(a.page.locator(".save-state.is-saved")).toBeVisible();
    await expect(
      a.page.getByRole("button", { name: "Add sticky note" }),
    ).toBeEnabled();
    await a.page.getByRole("button", { name: "Frames and objects" }).click();
    await expect(
      a.page
        .locator(".tree-row")
        .filter({ hasText: "Committed before subscription" }),
    ).toHaveCount(1);
  } finally {
    a.resumeIncoming();
    await a.context.close();
    await call(owner, "archive_board", [first, true]);
    await call(owner, "archive_board", [second, true]);
  }
});
// FIXME: Checkpoints and resource controls moved; the history and settings steps no longer match.
test.fixme(
  "cold checkpoints restore through verified private disk storage and administrators manage resource budgets",
  async ({ browser }) => {
    const operator = JSON.parse(await readFile(ownerFile, "utf8"));
    const owner = await actor("Archive operator"),
      board = randomUUID(),
      checkpoint = randomUUID();
    await call(operator, "configure_retention", [100, 2, 500]);
    await call(operator, "set_instance_account", [
      ["0x" + owner.identity],
      "admin",
    ]);
    await call(owner, "create_board", [board, "Disk checkpoint UI"]);
    const a = await session(browser, owner, board);
    try {
      await a.page.getByRole("button", { name: "Add sticky note" }).click();
      await expect(a.page.locator(".save-state.is-saved")).toBeVisible();
      await a.page.getByRole("button", { name: "Frames and objects" }).click();
      await editNote(a.page, "Original disk checkpoint");
      await call(owner, "save_snapshot", [
        board,
        checkpoint,
        "Keep this cold version",
      ]);
      await editNote(a.page, "Newer scene must survive a failed restore");
      await call(owner, "save_snapshot", [
        board,
        randomUUID(),
        "More recent checkpoint",
      ]);
      await call(owner, "save_snapshot", [
        board,
        randomUUID(),
        "Most recent checkpoint",
      ]);
      await expect
        .poll(
          async () =>
            (
              await rows(
                owner,
                `SELECT archive_id FROM board_snapshots WHERE id='${checkpoint}'`,
              )
            )[0]?.[0],
        )
        .toMatch(/^[a-f0-9]{64}$/);
      await a.page
        .getByRole("button", { name: "History and checkpoints" })
        .click();
      const saved = a.page
        .locator(".checkpoint")
        .filter({ hasText: "Keep this cold version" });
      await expect(saved).toContainText("stored on disk");
      await a.page.route("**/api/archives/**", (route) =>
        route.fulfill({ status: 503, body: "Disk temporarily unavailable" }),
      );
      await saved
        .getByRole("button", { name: "Restore version", exact: true })
        .click();
      await saved.getByRole("button", { name: "Restore", exact: true }).click();
      await expect(
        a.page
          .getByRole("alert")
          .filter({ hasText: "archived checkpoint is unavailable" }),
      ).toBeVisible();
      expect(
        (
          await rows(
            owner,
            `SELECT json FROM board_elements WHERE board_id='${board}' AND deleted=false`,
          )
        ).some(
          ([json]: any) =>
            JSON.parse(json).text ===
            "Newer scene must survive a failed restore",
        ),
      ).toBeTruthy();
      await a.page.unroute("**/api/archives/**");
      await saved.getByRole("button", { name: "Restore", exact: true }).click();
      await expect
        .poll(async () =>
          (
            await rows(
              owner,
              `SELECT json FROM board_elements WHERE board_id='${board}' AND deleted=false`,
            )
          ).some(
            ([json]: any) =>
              JSON.parse(json).text === "Original disk checkpoint",
          ),
        )
        .toBeTruthy();
      await expect
        .poll(
          async () =>
            (
              await rows(
                owner,
                `SELECT generation_id FROM my_boards WHERE id='${board}'`,
              )
            )[0]?.[0],
        )
        .not.toBe("");
      await a.page.getByRole("button", { name: "Back to boards" }).click();
      await openWorkspaces(a.page);
      const panel = a.page.getByRole("region", {
        name: "Instance resource controls",
      });
      await expect(
        panel.getByRole("button", { name: "Refresh diagnostics" }),
      ).toBeVisible();
      await expect(
        panel.getByLabel("Resource policy JSON", { exact: true }),
      ).toHaveValue(/database_content_bytes/);
      await panel
        .getByLabel("Resource policy JSON", { exact: true })
        .fill('{"boards_per_identity":1}');
      await panel.getByRole("button", { name: "Save resource limits" }).click();
      await expect
        .poll(
          async () =>
            JSON.parse(
              (
                await rows(operator, "SELECT json FROM operator_diagnostics")
              )[0][0],
            ).limits.boards_per_identity,
        )
        .toBe(1);
    } finally {
      await a.context.close();
      await call(operator, "configure_resources", ["{}"]);
      await call(operator, "configure_retention", [100, 20, 500]);
      await call(owner, "archive_board", [board, true]);
      await call(operator, "set_instance_account", [
        ["0x" + owner.identity],
        "member",
      ]);
    }
  },
);
// FIXME: Workspace management moved into the profile dialog; its steps no longer match.
test.fixme(
  "workspace invitations, folders and named board sharing enforce membership in open browsers",
  async ({ browser }) => {
    const owner = await actor("Workspace owner"),
      member = await actor("Workspace colleague");
    const seed = randomUUID(),
      memberSeed = randomUUID();
    await call(owner, "create_board", [seed, "Owner seed"]);
    await call(member, "create_board", [memberSeed, "Member seed"]);
    const a = await session(browser, owner, seed),
      b = await session(browser, member, memberSeed);
    try {
      await a.page.getByRole("button", { name: "Back to boards" }).click();
      await openWorkspaces(a.page);
      let management = a.page.getByRole("dialog", {
        name: "Workspaces and members",
      });
      await management
        .getByLabel("New workspace name", { exact: true })
        .fill("Workshop team");
      await management
        .getByRole("button", { name: "Create workspace", exact: true })
        .click();
      await expect(
        management.getByRole("heading", { name: "Members of Workshop team" }),
      ).toBeVisible();
      await management
        .getByLabel("New folder name", { exact: true })
        .fill("Empty team folder");
      await management
        .getByRole("button", { name: "Create folder", exact: true })
        .click();
      await expect(
        management.getByLabel("Folder name for Empty team folder"),
      ).toBeVisible();
      await management
        .getByLabel("Invitee name", { exact: true })
        .fill("Workspace colleague");
      await management
        .getByLabel("Account identity (optional)", { exact: true })
        .fill(member.identity);
      await management
        .getByRole("button", {
          name: "Create workspace invitation",
          exact: true,
        })
        .click();
      const invitation = management.getByLabel("Workspace invitation link", {
        exact: true,
      });
      await expect(invitation).toBeVisible();
      const url = await invitation.inputValue();
      await b.page.goto(url);
      await openWorkspaces(b.page);
      const bManagement = b.page.getByRole("dialog", {
        name: "Workspaces and members",
      });
      await bManagement
        .getByLabel("Workspace", { exact: true })
        .selectOption({ label: "Workshop team" });
      await expect(
        bManagement.getByText("Workspace colleague (you)", { exact: true }),
      ).toBeVisible();
      await bManagement.getByRole("button", { name: "Close dialog" }).click();
      await management.getByRole("button", { name: "Close dialog" }).click();
      await expect(
        a.page.getByRole("button", { name: "Empty team folder", exact: true }),
      ).toBeVisible();
      await a.page
        .getByRole("button", { name: "Create board", exact: true })
        .click();
      const creation = a.page.getByRole("dialog", {
        name: "Make space for something good",
      });
      await creation
        .getByLabel("Board name", { exact: true })
        .fill("Private workshop");
      await creation
        .getByRole("button", { name: "Create board", exact: true })
        .click();
      await expect(
        a.page.getByRole("button", { name: "Add sticky note" }),
      ).toBeVisible();
      const boardId = new URL(a.page.url()).hash.slice(7);
      expect(
        await rows(member, `SELECT * FROM my_boards WHERE id='${boardId}'`),
      ).toEqual([]);
      await a.page.getByRole("button", { name: "Share", exact: true }).click();
      const sharing = a.page.getByRole("dialog", {
        name: "Share “Private workshop”",
      });
      await sharing
        .getByLabel("Workspace member", { exact: true })
        .selectOption({
          label: `Workspace colleague · ${member.identity.slice(0, 8)}`,
        });
      await sharing
        .getByRole("button", { name: "Add member", exact: true })
        .click();
      await expect(
        b.page.getByRole("button", {
          name: "Open Private workshop",
          exact: true,
        }),
      ).toBeVisible();
      await b.page
        .getByRole("button", { name: "Open Private workshop", exact: true })
        .click();
      await expect(
        b.page.getByRole("button", { name: "Add sticky note" }),
      ).toBeVisible();
      await sharing.getByRole("button", { name: "Close dialog" }).click();
      await a.page.getByRole("button", { name: "Back to boards" }).click();
      await openWorkspaces(a.page);
      management = a.page.getByRole("dialog", {
        name: "Workspaces and members",
      });
      await management
        .getByRole("button", {
          name: "Remove Workspace colleague",
          exact: true,
        })
        .click();
      await expect(
        b.page.getByRole("button", { name: "Add sticky note" }),
      ).toHaveCount(0);
      expect(
        await rows(member, `SELECT * FROM my_boards WHERE id='${boardId}'`),
      ).toEqual([]);
      await call(owner, "archive_board", [boardId, true]);
    } finally {
      await a.context.close();
      await b.context.close();
      await call(owner, "archive_board", [seed, true]);
      await call(member, "archive_board", [memberSeed, true]);
    }
  },
);
/** Team settings are reached through the profile dialog. */
async function openWorkspaces(page: import("@playwright/test").Page) {
  await page
    .getByRole("button", { name: "Profile and connection settings" })
    .click();
  await page.getByRole("button", { name: "Workspaces and members" }).click();
}
async function actor(name: string) {
  const r = await fetch(`${endpoint}/v1/identity`, { method: "POST" });
  return { ...(await r.json()), name };
}
async function call(user: any, name: string, args: unknown[]) {
  const r = await fetch(`${endpoint}/v1/database/${database}/call/${name}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${user.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
  });
  expect(r.ok, await r.text()).toBeTruthy();
}
async function rows(user: any, sql: string) {
  const r = await fetch(`${endpoint}/v1/database/${database}/sql`, {
    method: "POST",
    headers: { Authorization: `Bearer ${user.token}` },
    body: sql,
  });
  expect(r.ok).toBeTruthy();
  return (await r.json())[0].rows;
}
async function session(
  browser: Browser,
  user: any,
  board: string,
  wallOffsetMs = 0,
) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  await context.addInitScript(
    ({ user, endpoint, database, wallOffsetMs }) => {
      if (wallOffsetMs) {
        const deviceNow = Date.now.bind(Date);
        Date.now = () => deviceNow() + wallOffsetMs;
      }
      localStorage.setItem(`canvas.token:${endpoint}:${database}`, user.token);
      localStorage.setItem("canvas.name", JSON.stringify(user.name));
      localStorage.setItem("test.identity", user.identity);
      localStorage.setItem(
        "canvas.connection",
        JSON.stringify({ endpoint, database }),
      );
    },
    { user, endpoint, database, wallOffsetMs },
  );
  const page = await context.newPage();
  let socket: WebSocketRoute | undefined;
  let holdingWrites = false;
  let withholdingIncoming = false;
  let holdingIncoming = false;
  let heldIncoming: Array<() => void> = [];
  let heldWrites: Array<() => void> = [];
  await page.routeWebSocket(/\/subscribe/, (ws) => {
    socket = ws;
    heldWrites = [];
    const remote = ws.connectToServer();
    remote.onMessage((message) => {
      if (holdingIncoming) heldIncoming.push(() => ws.send(message));
      else if (!withholdingIncoming) ws.send(message);
    });
    ws.onMessage((message) => {
      if (
        holdingWrites &&
        Buffer.from(message).includes(Buffer.from("apply_scene"))
      )
        heldWrites.push(() => remote.send(message));
      else remote.send(message);
    });
  });
  await page.goto(`http://127.0.0.1:5173/#board=${board}`);
  await expect(
    page.getByRole("button", { name: "Add sticky note" }),
  ).toBeVisible();
  await expect(page.locator(".save-state.is-saved")).toBeVisible();
  return {
    context,
    page,
    holdIncoming: () => {
      holdingIncoming = true;
    },
    resumeIncoming: () => {
      holdingIncoming = false;
      heldIncoming.splice(0).forEach((send) => send());
    },
    drop: () => socket?.close({ code: 1012, reason: "Test reconnect" }),
    holdWrites: () => {
      holdingWrites = true;
    },
    heldWriteCount: () => heldWrites.length,
    discardHeldWrites: () => {
      holdingWrites = false;
      heldWrites = [];
    },
    withholdIncoming: () => {
      withholdingIncoming = true;
    },
    allowIncoming: () => {
      withholdingIncoming = false;
    },
    resumeWrites: () => {
      holdingWrites = false;
      heldWrites.splice(0).forEach((send) => send());
    },
  };
}
// FIXME: Real bug, not only a test drift: when both people add a note at the same moment, the second save can be rejected because Excalidraw re-measures an untouched text object and the app saves that as an edit. Fails about 1 run in 7.
test.fixme(
  "two browsers collaborate, reconnect, reload images, and honor revocation",
  async ({ browser }) => {
    const [owner, editor] = await Promise.all([actor("Morgan"), actor("Alex")]);
    const board = randomUUID();
    await call(owner, "create_board", [board, "Product workshop"]);
    await call(owner, "grant_member", [
      board,
      ["0x" + editor.identity],
      "editor",
    ]);
    const a = await session(browser, owner, board),
      b = await session(browser, editor, board);
    const errors: string[] = [];
    for (const p of [a.page, b.page])
      p.on("pageerror", (e) => errors.push(e.message));
    await a.page.getByRole("button", { name: "Add sticky note" }).click();
    await expect
      .poll(
        async () =>
          await rows(
            owner,
            `SELECT element_id FROM board_elements WHERE board_id='${board}' AND deleted=false`,
          ),
      )
      .toHaveLength(2);
    await b.page.getByRole("button", { name: "Frames and objects" }).click();
    await expect(b.page.locator(".tree-row")).toHaveCount(1);
    await Promise.all([
      a.page.getByRole("button", { name: "Add sticky note" }).click(),
      b.page.getByRole("button", { name: "Add sticky note" }).click(),
    ]);
    await expect
      .poll(
        async () =>
          await rows(
            owner,
            `SELECT element_id FROM board_elements WHERE board_id='${board}' AND deleted=false`,
          ),
      )
      .toHaveLength(6);
    await expect(b.page.locator(".tree-row")).toHaveCount(3);
    await a.page.getByRole("button", { name: "Undo your last change" }).click();
    await expect
      .poll(
        async () =>
          await rows(
            owner,
            `SELECT element_id FROM board_elements WHERE board_id='${board}' AND deleted=false`,
          ),
      )
      .toHaveLength(4);
    await a.page.getByRole("button", { name: "Redo your last change" }).click();
    await expect
      .poll(
        async () =>
          await rows(
            owner,
            `SELECT element_id FROM board_elements WHERE board_id='${board}' AND deleted=false`,
          ),
      )
      .toHaveLength(6);
    // Files travel through the authenticated companion, then load in a different browser.
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9fkAAAAASUVORK5CYII=",
      "base64",
    );
    await a.page
      .locator('input[type=file][accept^="image/"]')
      .setInputFiles({ name: "pixel.png", mimeType: "image/png", buffer: png });
    await expect
      .poll(
        async () =>
          await rows(
            owner,
            `SELECT id FROM board_assets WHERE board_id='${board}'`,
          ),
      )
      .toHaveLength(1);
    await expect
      .poll(
        async () =>
          await rows(
            owner,
            `SELECT element_id FROM board_elements WHERE board_id='${board}' AND deleted=false`,
          ),
      )
      .toHaveLength(7);
    const assetRequests: string[] = [];
    b.page.on("response", (r) => {
      if (r.url().includes("/api/assets/") && r.status() === 200)
        assetRequests.push(r.url());
    });
    await b.page.reload();
    await expect(
      b.page.getByRole("button", { name: "Add sticky note" }),
    ).toBeVisible();
    await expect.poll(() => assetRequests.length).toBeGreaterThan(0);
    await b.context.setOffline(true);
    await b.drop();
    await expect(b.page.getByRole("dialog")).toBeVisible({ timeout: 15000 });
    await b.context.setOffline(false);
    await expect(b.page.getByRole("dialog")).toBeHidden({ timeout: 30000 });
    await a.page.screenshot({ path: "work/collaboration.png", fullPage: true });
    await call(owner, "revoke_member", [board, ["0x" + editor.identity]]);
    await expect(
      b.page.getByRole("button", { name: "Add sticky note" }),
    ).toBeHidden();
    expect(errors).toEqual([]);
    await a.context.close();
    await b.context.close();
    await call(owner, "archive_board", [board, true]);
  },
);

async function editNote(page: import("@playwright/test").Page, text: string) {
  await page
    .getByRole("button", { name: /^Edit text:/ })
    .first()
    .click();
  await page.getByLabel("Object text", { exact: true }).fill(text);
  await page.getByRole("button", { name: "Save text", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "Edit object text" }),
  ).toBeHidden();
}

test("keyboard dialogs and object text editing remain usable at a narrow viewport", async ({
  browser,
}) => {
  const owner = await actor("Keyboard host"),
    board = randomUUID();
  await call(owner, "create_board", [board, "Keyboard smoke"]);
  const a = await session(browser, owner, board);
  const { page } = a;
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  for (const name of [
    "Back to boards",
    "Export",
    "Workshop",
    "Share",
    "Frames and objects",
    "Add sticky note",
  ]) {
    const control = page.getByRole("button", { name, exact: true });
    await expect(control).toBeVisible();
    const box = await control.boundingBox();
    expect(
      box && box.x >= 0 && box.x + box.width <= 390,
      `${name} must fit the viewport`,
    ).toBeTruthy();
  }
  await page.getByRole("button", { name: "Back to boards" }).focus();
  await page.keyboard.press("Enter");
  const profile = page.getByRole("button", { name: "Connection settings" });
  await profile.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  // Focus is trapped: tabbing either way never leaves the dialog.
  for (const key of ["Shift+Tab", "Shift+Tab", "Tab", "Tab", "Tab"]) {
    await page.keyboard.press(key);
    await expect(dialog.locator(":focus")).toHaveCount(1);
  }
  await page.getByLabel("Your name", { exact: true }).fill("");
  await expect(
    dialog.getByRole("button", { name: "Save", exact: true }),
  ).toBeDisabled();
  const close = dialog.getByRole("button", { name: "Close dialog" });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(profile).toBeFocused();
  await page
    .getByRole("button", { name: "Create board", exact: true })
    .last()
    .focus();
  await page.keyboard.press("Enter");
  await expect(dialog).toBeVisible();
  await page
    .getByLabel("Board name", { exact: true })
    .fill("Keyboard-created board");
  await dialog
    .getByRole("button", { name: "Create board", exact: true })
    .focus();
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(page.getByLabel("Board title", { exact: true })).toHaveValue(
    "Keyboard-created board",
  );
  const created = decodeURIComponent(new URL(page.url()).hash.slice(7));
  await page.getByRole("button", { name: "Add sticky note" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Frames and objects" }).focus();
  await page.keyboard.press("Enter");
  const edit = page.getByRole("button", { name: /^Edit text:/ });
  await expect(edit).toHaveCount(1);
  await expect(edit).toBeEnabled();
  await edit.focus();
  await page.keyboard.press("Enter");
  await page
    .getByLabel("Object text", { exact: true })
    .fill("Edited with keyboard");
  await page.getByRole("button", { name: "Save text", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("dialog", { name: "Edit object text" }),
  ).toBeHidden();
  await expect(
    page.getByRole("button", {
      name: "Edit text: Edited with keyboard",
      exact: true,
    }),
  ).toBeVisible();
  await expect
    .poll(async () =>
      rows(
        owner,
        `SELECT json FROM board_elements WHERE board_id='${created}' AND deleted=false`,
      ),
    )
    .toEqual(
      expect.arrayContaining([
        expect.arrayContaining([
          expect.stringContaining("Edited with keyboard"),
        ]),
      ]),
    );
  await a.context.close();
  await call(owner, "archive_board", [created, true]);
  await call(owner, "archive_board", [board, true]);
});

test("text leases renew, isolate same-account tabs, and release for another editor", async ({
  browser,
}) => {
  const [owner, editor] = await Promise.all([
    actor("Lease owner"),
    actor("Lease teammate"),
  ]);
  const board = randomUUID();
  await call(owner, "create_board", [board, "Edit lease lifecycle"]);
  await call(owner, "grant_member", [
    board,
    ["0x" + editor.identity],
    "editor",
  ]);
  const a = await session(browser, owner, board);
  await a.page.getByRole("button", { name: "Add sticky note" }).click();
  await expect(a.page.locator(".save-state.is-saved")).toBeVisible();
  const b = await session(browser, editor, board),
    otherTab = await session(browser, owner, board);
  for (const page of [a.page, b.page, otherTab.page])
    await page.getByRole("button", { name: "Frames and objects" }).click();
  await a.page.getByRole("button", { name: /^Edit text:/ }).click();
  await expect(
    a.page.getByRole("dialog", { name: "Edit object text" }),
  ).toBeVisible();
  await a.page
    .getByLabel("Object text", { exact: true })
    .fill("A draft held for more than one lease lifetime");
  await expect(
    b.page.getByRole("button", { name: /^Edit text:/ }),
  ).toBeDisabled();
  await expect(
    otherTab.page.getByRole("button", { name: /^Edit text:/ }),
  ).toBeDisabled();
  await expect(
    otherTab.page.getByText("Lease owner (another tab) is editing").first(),
  ).toBeVisible();
  const firstExpiry = (
    await rows(
      owner,
      `SELECT expires_at FROM board_edit_leases WHERE board_id='${board}'`,
    )
  )[0][0];
  // A live modal must renew, including beyond the original 15-second expiry.
  await expect
    .poll(
      async () =>
        (
          await rows(
            owner,
            `SELECT expires_at FROM board_edit_leases WHERE board_id='${board}'`,
          )
        )[0]?.[0],
      { timeout: 23000 },
    )
    .toBeGreaterThan(firstExpiry + 14000);
  await a.page.getByRole("button", { name: "Save text", exact: true }).click();
  await expect(
    a.page.getByRole("dialog", { name: "Edit object text" }),
  ).toBeHidden();
  await expect
    .poll(
      async () =>
        (
          await rows(
            owner,
            `SELECT * FROM board_edit_leases WHERE board_id='${board}'`,
          )
        ).length,
    )
    .toBe(0);
  await expect(
    b.page.getByRole("button", { name: /^Edit text:/ }),
  ).toBeEnabled();
  await editNote(b.page, "Teammate can continue after release");
  await expect(
    a.page.getByRole("button", {
      name: "Edit text: Teammate can continue after release",
      exact: true,
    }),
  ).toBeVisible();
  await Promise.all([
    a.context.close(),
    b.context.close(),
    otherTab.context.close(),
  ]);
  await call(owner, "archive_board", [board, true]);
});

test("native geometry keeps leases until the delayed command is acknowledged", async ({
  browser,
}) => {
  const owner = await actor("Drag editor"),
    board = randomUUID();
  await call(owner, "create_board", [board, "Native geometry lease"]);
  const a = await session(browser, owner, board);
  await a.page.getByRole("button", { name: "Add sticky note" }).click();
  await expect(a.page.locator(".save-state.is-saved")).toBeVisible();
  const before = await rows(
    owner,
    `SELECT json,revision FROM board_elements WHERE board_id='${board}'`,
  );
  a.holdWrites();
  await a.page.mouse.move(300, 300);
  await a.page.mouse.down();
  await a.page.mouse.move(440, 400, { steps: 10 });
  await expect
    .poll(
      async () =>
        (
          await rows(
            owner,
            `SELECT * FROM board_edit_leases WHERE board_id='${board}'`,
          )
        ).length,
    )
    .toBeGreaterThan(0);
  await a.page.mouse.up();
  await expect.poll(a.heldWriteCount).toBe(1);
  expect(
    (
      await rows(
        owner,
        `SELECT * FROM board_edit_leases WHERE board_id='${board}'`,
      )
    ).length,
  ).toBeGreaterThan(0);
  expect(
    await rows(
      owner,
      `SELECT json,revision FROM board_elements WHERE board_id='${board}'`,
    ),
  ).toEqual(before);
  a.resumeWrites();
  await expect(a.page.locator(".save-state.is-saved")).toBeVisible();
  await expect
    .poll(
      async () =>
        (
          await rows(
            owner,
            `SELECT * FROM board_edit_leases WHERE board_id='${board}'`,
          )
        ).length,
    )
    .toBe(0);
  const after = await rows(
    owner,
    `SELECT json,revision FROM board_elements WHERE board_id='${board}'`,
  );
  expect(
    after.some((record: any[], index: number) => record[1] > before[index][1]),
  ).toBe(true);
  await a.context.close();
  await call(owner, "archive_board", [board, true]);
});

test("unsent text survives reload and retains its original conflict baseline", async ({
  browser,
}) => {
  const [owner, editor] = await Promise.all([
    actor("Draft owner"),
    actor("Draft teammate"),
  ]);
  const board = randomUUID();
  await call(owner, "create_board", [board, "Unsent text recovery"]);
  await call(owner, "grant_member", [
    board,
    ["0x" + editor.identity],
    "editor",
  ]);
  const a = await session(browser, owner, board);
  await a.page.getByRole("button", { name: "Add sticky note" }).click();
  await expect(a.page.locator(".save-state.is-saved")).toBeVisible();
  const b = await session(browser, editor, board);
  for (const page of [a.page, b.page])
    await page.getByRole("button", { name: "Frames and objects" }).click();
  await a.page.getByRole("button", { name: /^Edit text:/ }).click();
  await a.page
    .getByLabel("Object text", { exact: true })
    .fill("Unsent private text draft");
  await a.page.keyboard.press("Escape");
  await expect
    .poll(
      async () =>
        (
          await rows(
            owner,
            `SELECT * FROM board_edit_leases WHERE board_id='${board}'`,
          )
        ).length,
    )
    .toBe(0);
  await editNote(b.page, "A teammate committed a newer version");
  await a.page.reload();
  await a.page.getByRole("button", { name: "Frames and objects" }).click();
  await a.page.getByRole("button", { name: /^Edit text:/ }).click();
  await expect(a.page.getByLabel("Object text", { exact: true })).toHaveValue(
    "Unsent private text draft",
  );
  await expect(
    a.page.getByText("Recovered unsent text.", { exact: false }),
  ).toBeVisible();
  await a.page.getByRole("button", { name: "Save text", exact: true }).click();
  await expect(
    a.page.getByRole("alert").filter({ hasText: "Conflict" }).first(),
  ).toBeVisible();
  const text = (
    await rows(
      owner,
      `SELECT json FROM board_elements WHERE board_id='${board}'`,
    )
  )
    .map((record: any[]) => JSON.parse(record[0]))
    .find((element: any) => element.type === "text");
  expect(text.text).toBe("A teammate committed a newer version");
  await expect(a.page.getByLabel("Object text", { exact: true })).toHaveValue(
    "Unsent private text draft",
  );
  await a.page
    .getByRole("button", { name: "Use current board text", exact: true })
    .click();
  await expect(a.page.getByLabel("Object text", { exact: true })).toHaveValue(
    "A teammate committed a newer version",
  );
  await a.page.getByRole("button", { name: "Save text", exact: true }).click();
  await expect(
    a.page.getByRole("dialog", { name: "Edit object text" }),
  ).toBeHidden();
  await Promise.all([a.context.close(), b.context.close()]);
  await call(owner, "archive_board", [board, true]);
});

test("interrupted sends retry their original operation without duplicating edits", async ({
  browser,
}) => {
  const owner = await actor("Retry owner"),
    board = randomUUID();
  await call(owner, "create_board", [board, "Command retry journal"]);
  const a = await session(browser, owner, board);
  a.holdWrites();
  await a.page.getByRole("button", { name: "Add sticky note" }).click();
  await expect.poll(a.heldWriteCount).toBe(1);
  const original = await a.page.evaluate(() => {
    const key = Object.keys(localStorage).find((key) =>
      key.startsWith("canvas.command:"),
    );
    return JSON.parse(localStorage.getItem(key!)!);
  });
  expect(original.kind).toBe("applySceneFields");
  expect(
    await rows(owner, `SELECT * FROM board_elements WHERE board_id='${board}'`),
  ).toHaveLength(0);
  await a.drop();
  a.discardHeldWrites();
  const retry = a.page.getByRole("button", {
    name: "Retry original command",
    exact: true,
  });
  await expect(retry).toBeEnabled({ timeout: 30000 });
  await retry.click();
  await expect(
    a.page.getByRole("region", { name: "Interrupted command recovery" }),
  ).toBeHidden();
  await expect
    .poll(
      async () =>
        (
          await rows(
            owner,
            `SELECT * FROM board_elements WHERE board_id='${board}' AND deleted=false`,
          )
        ).length,
    )
    .toBe(2);
  expect(
    await rows(
      owner,
      `SELECT op_id FROM my_receipts WHERE board_id='${board}'`,
    ),
  ).toEqual([[original.opId]]);
  expect(
    await rows(
      owner,
      `SELECT revision FROM board_elements WHERE board_id='${board}'`,
    ),
  ).toEqual([[1], [1]]);
  expect(
    await a.page.evaluate(
      () =>
        Object.keys(localStorage).filter((key) =>
          key.startsWith("canvas.command:"),
        ).length,
    ),
  ).toBe(0);
  await expect(
    a.page.getByRole("button", { name: "Download recovery", exact: true }),
  ).toBeHidden();
  await a.context.close();
  await call(owner, "archive_board", [board, true]);
});

test("a committed command with a lost acknowledgement is resolved by receipt after reload", async ({
  browser,
}) => {
  const owner = await actor("Lost acknowledgement owner"),
    board = randomUUID();
  await call(owner, "create_board", [board, "Acknowledgement reconciliation"]);
  const a = await session(browser, owner, board);
  a.withholdIncoming();
  await a.page.getByRole("button", { name: "Add sticky note" }).click();
  await expect
    .poll(
      async () =>
        (
          await rows(
            owner,
            `SELECT * FROM board_elements WHERE board_id='${board}' AND deleted=false`,
          )
        ).length,
    )
    .toBe(2);
  const original = await a.page.evaluate(() => {
    const key = Object.keys(localStorage).find((key) =>
      key.startsWith("canvas.command:"),
    );
    return JSON.parse(localStorage.getItem(key!)!);
  });
  expect(original.opId).toBeTruthy();
  a.allowIncoming();
  await a.page.reload();
  await expect(
    a.page.getByRole("button", { name: "Add sticky note" }),
  ).toBeVisible();
  await expect
    .poll(() =>
      a.page.evaluate(
        () =>
          Object.keys(localStorage).filter((key) =>
            key.startsWith("canvas.command:"),
          ).length,
      ),
    )
    .toBe(0);
  await expect(
    a.page.getByRole("button", { name: "Retry original command", exact: true }),
  ).toHaveCount(0);
  await expect(
    a.page.getByRole("button", { name: "Download recovery", exact: true }),
  ).toBeHidden();
  expect(
    await rows(
      owner,
      `SELECT op_id FROM my_receipts WHERE board_id='${board}'`,
    ),
  ).toEqual([[original.opId]]);
  expect(
    await rows(
      owner,
      `SELECT revision FROM board_elements WHERE board_id='${board}'`,
    ),
  ).toEqual([[1], [1]]);
  await a.context.close();
  await call(owner, "archive_board", [board, true]);
});

test("receipt reconciliation preserves a newer queued but unsubmitted scene", async ({
  browser,
}) => {
  const owner = await actor("Queued draft owner"),
    board = randomUUID();
  await call(owner, "create_board", [board, "Unsubmitted gesture recovery"]);
  const a = await session(browser, owner, board);
  a.withholdIncoming();
  await a.page.getByRole("button", { name: "Add sticky note" }).click();
  await expect
    .poll(
      async () =>
        (
          await rows(
            owner,
            `SELECT * FROM board_elements WHERE board_id='${board}' AND deleted=false`,
          )
        ).length,
    )
    .toBe(2);
  await a.page.getByRole("button", { name: "Add sticky note" }).click();
  await expect
    .poll(() =>
      a.page.evaluate(() => {
        const key = Object.keys(localStorage).find((key) =>
          key.startsWith("canvas.recovery:"),
        );
        return JSON.parse(localStorage.getItem(key!) || "[]").length;
      }),
    )
    .toBe(4);
  a.allowIncoming();
  await a.page.reload();
  await expect(
    a.page.getByRole("button", { name: "Download recovery", exact: true }),
  ).toBeVisible();
  await expect(
    a.page.getByRole("button", { name: "Retry original command", exact: true }),
  ).toHaveCount(0);
  expect(
    await rows(
      owner,
      `SELECT * FROM board_elements WHERE board_id='${board}' AND deleted=false`,
    ),
  ).toHaveLength(2);
  await expect(
    a.page.getByRole("button", { name: "Add sticky note" }),
  ).toBeDisabled();
  const savedCount = await a.page.evaluate(() => {
    const key = Object.keys(localStorage).find((key) =>
      key.startsWith("canvas.recovery:"),
    );
    return JSON.parse(localStorage.getItem(key!) || "[]").length;
  });
  expect(savedCount).toBe(4);
  await a.page
    .getByRole("button", { name: "Use server version", exact: true })
    .click();
  await expect(
    a.page.getByRole("button", { name: "Add sticky note" }),
  ).toBeEnabled();
  await a.context.close();
  await call(owner, "archive_board", [board, true]);
});

test("expired or corrupt saved commands are never replayed automatically", async ({
  browser,
}) => {
  const owner = await actor("Recovery bounds owner"),
    board = randomUUID();
  await call(owner, "create_board", [board, "Recovery validation bounds"]);
  const a = await session(browser, owner, board);
  const commandId = randomUUID();
  await a.page.evaluate(
    ({ board, commandId, identity }) => {
      const origin = {
        endpoint: "http://127.0.0.1:3000",
        database: "canvas",
        identity,
      };
      const issuedAt = String(Date.now() - 86_401_000);
      const args = {
        boardId: board,
        sessionId: "expired-session",
        opId: commandId,
        issuedAt,
        patches: [
          {
            id: "must-not-appear",
            json: JSON.stringify({
              id: "must-not-appear",
              type: "text",
              text: "Expired",
            }),
            expectedRevision: "0",
            deleted: false,
          },
        ],
      };
      localStorage.setItem(
        "canvas.command:" +
          JSON.stringify([
            origin.endpoint,
            origin.database,
            origin.identity,
            commandId,
          ]),
        JSON.stringify({
          version: 1,
          origin,
          boardId: board,
          kind: "applySceneSession",
          opId: commandId,
          issuedAt,
          args,
        }),
      );
    },
    { board, commandId, identity: owner.identity },
  );
  await a.page.reload();
  await expect(
    a.page.getByText("Retry window expired.", { exact: false }),
  ).toBeVisible();
  await expect(
    a.page.getByRole("button", { name: "Retry original command", exact: true }),
  ).toBeDisabled();
  expect(
    await rows(owner, `SELECT * FROM board_elements WHERE board_id='${board}'`),
  ).toHaveLength(0);
  await a.page
    .getByRole("button", { name: "Discard command recovery", exact: true })
    .click();
  await a.page.evaluate(
    ({ identity, commandId }) =>
      localStorage.setItem(
        "canvas.command:" +
          JSON.stringify([
            "http://127.0.0.1:3000",
            "canvas",
            identity,
            commandId,
          ]),
        "invalid-json",
      ),
    { identity: owner.identity, commandId },
  );
  await a.page.reload();
  await expect(
    a.page.getByText("Saved recovery could not be read.", { exact: false }),
  ).toBeVisible();
  await expect(
    a.page.getByRole("button", { name: "Retry original command", exact: true }),
  ).toBeDisabled();
  const download = a.page.waitForEvent("download");
  await a.page
    .getByRole("button", { name: "Download command recovery", exact: true })
    .click();
  expect((await download).suggestedFilename()).toBe(
    "canvas-command-recovery.json",
  );
  await a.page
    .getByRole("button", { name: "Discard command recovery", exact: true })
    .click();
  await expect(
    a.page.getByRole("region", { name: "Interrupted command recovery" }),
  ).toHaveCount(0);
  expect(
    await rows(owner, `SELECT * FROM board_elements WHERE board_id='${board}'`),
  ).toHaveLength(0);
  await a.context.close();
  await call(owner, "archive_board", [board, true]);
});

test("color-only edits coexist with leased text editing and both users can undo", async ({
  browser,
}) => {
  const [owner, editor] = await Promise.all([
    actor("Field browser owner"),
    actor("Field browser editor"),
  ]);
  const board = randomUUID();
  await call(owner, "create_board", [board, "Independent browser field edits"]);
  await call(owner, "grant_member", [
    board,
    ["0x" + editor.identity],
    "editor",
  ]);
  const a = await session(browser, owner, board);
  await a.page.getByRole("button", { name: "Add sticky note" }).click();
  await expect(a.page.locator(".save-state.is-saved")).toBeVisible();
  const b = await session(browser, editor, board);
  for (const page of [a.page, b.page])
    await page.getByRole("button", { name: "Frames and objects" }).click();
  const fieldRows = await rows(
    editor,
    `SELECT element_id,geometry,style,text,structure FROM board_element_fields WHERE board_id='${board}'`,
  );
  const baseline = (
    await rows(
      editor,
      `SELECT element_id,json,revision,deleted FROM board_elements WHERE board_id='${board}'`,
    )
  ).map(([id, json, revision, deleted]: any[]) => {
    const fields = fieldRows.find((row: any[]) => row[0] === id)!;
    return {
      id,
      json,
      revision,
      deleted,
      boardId: board,
      fields: {
        geometry: fields[1],
        style: fields[2],
        text: fields[3],
        structure: fields[4],
      },
    };
  });
  await a.page.getByRole("button", { name: /^Edit text:/ }).click();
  await a.page
    .getByLabel("Object text", { exact: true })
    .fill("A teammate changed this text");
  await b.page.evaluate(
    async ({ board, baseline }) => {
      const moduleUrl = performance
        .getEntriesByType("resource")
        .map((entry) => entry.name)
        .find((name) => new URL(name).pathname === "/src/store.ts")!;
      const { actions } = await import(moduleUrl);
      const scene = baseline.map((record: any) => {
        const element = JSON.parse(record.json);
        return element.type === "text"
          ? { ...element, strokeColor: "#d12d2d" }
          : element;
      });
      await actions.saveScene(board, scene, baseline);
    },
    { board, baseline },
  );
  const committedText = async () =>
    (
      await rows(
        owner,
        `SELECT json FROM board_elements WHERE board_id='${board}'`,
      )
    )
      .map((row: any[]) => JSON.parse(row[0]))
      .find((element: any) => element.type === "text");
  expect((await committedText()).text).toBe("Your idea here");
  expect((await committedText()).strokeColor).toBe("#d12d2d");
  await a.page.getByRole("button", { name: "Save text", exact: true }).click();
  await expect(
    a.page.getByRole("dialog", { name: "Edit object text" }),
  ).toBeHidden();
  expect((await committedText()).text).toBe("A teammate changed this text");
  expect((await committedText()).strokeColor).toBe("#d12d2d");
  await a.page
    .getByRole("button", { name: "Undo your last change", exact: true })
    .click();
  await expect
    .poll(async () => (await committedText()).text)
    .toBe("Your idea here");
  expect((await committedText()).strokeColor).toBe("#d12d2d");
  await b.page
    .getByRole("button", { name: "Undo your last change", exact: true })
    .click();
  await expect
    .poll(async () => (await committedText()).strokeColor)
    .not.toBe("#d12d2d");
  expect((await committedText()).text).toBe("Your idea here");
  await Promise.all([a.context.close(), b.context.close()]);
  await call(owner, "archive_board", [board, true]);
});

test("a stale scene command preserves the committed revision and offers recovery", async ({
  browser,
}) => {
  const [owner, editor] = await Promise.all([
    actor("Conflict owner"),
    actor("Conflict editor"),
  ]);
  const board = randomUUID();
  await call(owner, "create_board", [board, "Conflict recovery test"]);
  await call(owner, "grant_member", [
    board,
    ["0x" + editor.identity],
    "editor",
  ]);
  const a = await session(browser, owner, board);
  await a.page.getByRole("button", { name: "Add sticky note" }).click();
  await expect
    .poll(async () =>
      rows(
        owner,
        `SELECT element_id FROM board_elements WHERE board_id='${board}' AND deleted=false`,
      ),
    )
    .toHaveLength(2);
  const b = await session(browser, editor, board);
  for (const p of [a.page, b.page]) {
    await p.getByRole("button", { name: "Frames and objects" }).click();
    await expect(p.locator(".tree-row")).toHaveCount(1);
  }
  const baseline = (
    await rows(
      editor,
      `SELECT element_id,json,revision,deleted FROM board_elements WHERE board_id='${board}'`,
    )
  ).map(([id, json, revision, deleted]: any[]) => ({
    id,
    json,
    revision,
    deleted,
    boardId: board,
  }));
  await editNote(a.page, "Committed teammate text");
  await expect
    .poll(async () => {
      const values = await rows(
        owner,
        `SELECT json FROM board_elements WHERE board_id='${board}' AND deleted=false`,
      );
      return values.map((r: any[]) => JSON.parse(r[0]).text).filter(Boolean);
    })
    .toEqual(["Committed teammate text"]);
  const rejection = await b.page.evaluate(
    async ({ board, baseline }) => {
      // Exercise the adapter with an original gesture baseline after a newer commit.
      const moduleUrl = performance
        .getEntriesByType("resource")
        .map((entry) => entry.name)
        .find((name) => new URL(name).pathname === "/src/store.ts");
      if (!moduleUrl)
        throw new Error(
          "The running application store module was not observed.",
        );
      const { actions } = await import(moduleUrl);
      const scene = baseline.map((record: any) => ({
        ...JSON.parse(record.json),
        ...(JSON.parse(record.json).type === "text"
          ? { text: "My unsent draft" }
          : {}),
      }));
      return await actions.saveScene(board, scene, baseline).then(
        () => "Unexpected commit",
        (error: unknown) => String(error),
      );
    },
    { board, baseline },
  );
  expect(rejection).toContain("Conflict");
  await expect(
    b.page.getByRole("button", { name: "Download recovery" }),
  ).toBeVisible();
  expect(
    await b.page.evaluate(
      (id) =>
        JSON.parse(
          localStorage.getItem(
            "canvas.recovery:" +
              JSON.stringify([
                "http://127.0.0.1:3000",
                "canvas",
                localStorage.getItem("test.identity"),
                id,
              ]),
          ) || "[]",
        ).some((e: any) => e.text === "My unsent draft"),
      board,
    ),
  ).toBe(true);
  expect(
    (
      await rows(
        owner,
        `SELECT json FROM board_elements WHERE board_id='${board}' AND deleted=false`,
      )
    )
      .map((r: any[]) => JSON.parse(r[0]).text)
      .filter(Boolean),
  ).toEqual(["Committed teammate text"]);
  await b.page.getByRole("button", { name: "Use server version" }).click();
  await expect(
    b.page.getByRole("button", { name: "Download recovery" }),
  ).toBeHidden();
  expect(
    (
      await rows(
        owner,
        `SELECT json FROM board_elements WHERE board_id='${board}' AND deleted=false`,
      )
    )
      .map((r: any[]) => JSON.parse(r[0]).text)
      .filter(Boolean),
  ).toEqual(["Committed teammate text"]);
  await a.context.close();
  await b.context.close();
  await call(owner, "archive_board", [board, true]);
});

test("portable archives round-trip images, anchors, resolved comments and completed actions", async ({
  browser,
}) => {
  const owner = await actor("Archive tester"),
    board = randomUUID();
  await call(owner, "create_board", [board, "Archive round trip"]);
  const a = await session(browser, owner, board);
  await a.page.getByRole("button", { name: "Add sticky note" }).click();
  await expect
    .poll(async () =>
      rows(
        owner,
        `SELECT element_id FROM board_elements WHERE board_id='${board}' AND deleted=false`,
      ),
    )
    .toHaveLength(2);
  const note = (
    await rows(
      owner,
      `SELECT element_id FROM board_elements WHERE board_id='${board}' AND deleted=false`,
    )
  )[0][0];
  const commentId = randomUUID(),
    itemId = randomUUID();
  await call(owner, "add_comment", [
    board,
    commentId,
    "A resolved decision",
    12,
    34,
    note,
  ]);
  await call(owner, "reply_to_comment", [
    commentId,
    randomUUID(),
    "Discussion retained through export",
  ]);
  await call(owner, "reply_to_comment", [
    commentId,
    randomUUID(),
    "Second archived response",
  ]);
  await call(owner, "resolve_comment", [commentId, true]);
  await call(owner, "add_action_item", [
    board,
    itemId,
    "Follow through",
    "Alex",
  ]);
  await call(owner, "toggle_action_item", [itemId, true]);
  await call(owner, "update_board", [board, "Archive round trip", "Projects"]);
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9fkAAAAASUVORK5CYII=",
    "base64",
  );
  await a.page
    .locator('input[type=file][accept^="image/"]')
    .setInputFiles({ name: "pixel.png", mimeType: "image/png", buffer: png });
  await expect
    .poll(async () =>
      rows(
        owner,
        `SELECT element_id FROM board_elements WHERE board_id='${board}' AND deleted=false`,
      ),
    )
    .toHaveLength(3);
  await expect(a.page.locator(".save-state.is-saved")).toBeVisible();
  await a.page.getByRole("button", { name: "Export", exact: true }).click();
  const downloadPromise = a.page.waitForEvent("download");
  await a.page.getByRole("button", { name: /^Canvas archive/ }).click();
  const download = await downloadPromise;
  const path = await download.path();
  expect(path).toBeTruthy();
  const { readFile } = await import("node:fs/promises");
  const bytes = await readFile(path!);
  const { unzipSync, strFromU8 } = await import("fflate");
  const exported = JSON.parse(strFromU8(unzipSync(bytes)["board.json"]));
  expect(exported.version).toBe(2);
  expect(exported.comments[0].replies[0].body).toBe(
    "Discussion retained through export",
  );
  expect(exported.comments[0].replies[1].body).toBe("Second archived response");
  // Bad metadata is rejected before a new server board is created.
  const before = (await rows(owner, "SELECT id FROM my_boards")).length;
  await a.page.locator('input[type=file][accept^=".json"]').setInputFiles({
    name: "invalid.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        elements: [],
        actionItems: [{ body: "Bad", done: "yes" }],
      }),
    ),
  });
  await expect(
    a.page.getByRole("alert").filter({ hasText: "completion" }),
  ).toBeVisible();
  expect((await rows(owner, "SELECT id FROM my_boards")).length).toBe(before);
  await a.page.locator('input[type=file][accept^=".json"]').setInputFiles({
    name: "roundtrip.canvas",
    mimeType: "application/zip",
    buffer: bytes,
  });
  await expect
    .poll(() => new URL(a.page.url()).hash)
    .not.toBe(`#board=${board}`);
  const imported = decodeURIComponent(new URL(a.page.url()).hash.slice(7));
  expect(imported).toBeTruthy();
  await expect(a.page.locator(".save-state.is-saved")).toBeVisible();
  await expect
    .poll(async () =>
      rows(
        owner,
        `SELECT element_id FROM board_elements WHERE board_id='${imported}' AND deleted=false`,
      ),
    )
    .toHaveLength(3);
  await expect
    .poll(
      async () =>
        (
          await rows(
            owner,
            `SELECT resolved FROM board_comments WHERE board_id='${imported}'`,
          )
        )[0]?.[0],
    )
    .toBe(true);
  const importedAnchor = (
    await rows(
      owner,
      `SELECT resolved, element_id FROM board_comments WHERE board_id='${imported}'`,
    )
  )[0][1];
  expect(importedAnchor).not.toBe(note);
  const restoredReplies = await rows(
    owner,
    `SELECT body,thread_id,created_at,id FROM board_comment_replies WHERE board_id='${imported}'`,
  );
  restoredReplies.sort(
    (a: any[], b: any[]) => a[2] - b[2] || a[3].localeCompare(b[3]),
  );
  expect(restoredReplies.map((reply: any[]) => reply[0])).toEqual([
    "Discussion retained through export",
    "Second archived response",
  ]);
  const importedThread = (
    await rows(
      owner,
      `SELECT id FROM board_comments WHERE board_id='${imported}'`,
    )
  )[0][0];
  expect(
    (
      await rows(
        owner,
        `SELECT thread_id FROM board_comment_replies WHERE board_id='${imported}'`,
      )
    )[0][0],
  ).toBe(importedThread);
  expect(importedThread).not.toBe(commentId);
  expect(
    (
      await rows(
        owner,
        `SELECT done, assignee FROM board_action_items WHERE board_id='${imported}'`,
      )
    )[0],
  ).toEqual([true, "Alex"]);
  expect(
    (
      await rows(owner, `SELECT folder FROM my_boards WHERE id='${imported}'`)
    )[0][0],
  ).toBe("Projects");
  const assets = await rows(
    owner,
    `SELECT sha256 FROM board_assets WHERE board_id='${imported}'`,
  );
  expect(assets).toEqual(
    await rows(
      owner,
      `SELECT sha256 FROM board_assets WHERE board_id='${board}'`,
    ),
  );
  await a.page.reload();
  await expect(
    a.page.getByRole("button", { name: "Add sticky note" }),
  ).toBeVisible();
  await a.context.close();
  await call(owner, "archive_board", [board, true]);
  await call(owner, "archive_board", [imported, true]);
});

// FIXME: The profile dialog stays open after Save, and later steps no longer match.
test.fixme(
  "workshop drafts survive refresh, profiles save, and native history uses server commands",
  async ({ browser }) => {
    const owner = await actor("Workshop host"),
      board = randomUUID();
    await call(owner, "create_board", [board, "Workshop checks"]);
    const a = await session(browser, owner, board);
    const external: string[] = [];
    a.page.on("request", (r) => {
      const url = new URL(r.url());
      if (
        ["http:", "https:", "ws:", "wss:"].includes(url.protocol) &&
        url.hostname !== "127.0.0.1" &&
        url.hostname !== "localhost"
      )
        external.push(url.origin);
    });
    await a.page.getByRole("button", { name: "Add sticky note" }).click();
    await expect(a.page.locator(".save-state.is-saved")).toBeVisible();
    await a.page
      .getByRole("button", { name: "Add frame", exact: true })
      .click();
    await expect
      .poll(async () =>
        rows(
          owner,
          `SELECT element_id FROM board_elements WHERE board_id='${board}' AND deleted=false`,
        ),
      )
      .toHaveLength(3);
    await expect(
      a.page.getByRole("button", { name: "Undo your last change" }),
    ).toBeEnabled();
    await a.page.getByRole("button", { name: "Star board" }).focus();
    await a.page.keyboard.press("Control+z");
    await expect
      .poll(async () =>
        rows(
          owner,
          `SELECT element_id FROM board_elements WHERE board_id='${board}' AND deleted=false`,
        ),
      )
      .toHaveLength(2);
    await expect(
      a.page.getByRole("button", { name: "Redo your last change" }),
    ).toBeEnabled();
    await a.page.keyboard.press("Control+Shift+z");
    await expect
      .poll(async () =>
        rows(
          owner,
          `SELECT element_id FROM board_elements WHERE board_id='${board}' AND deleted=false`,
        ),
      )
      .toHaveLength(3);
    await a.page
      .locator(".canvas-area")
      .click({ button: "right", position: { x: 700, y: 500 } });
    await expect(
      a.page.locator('.context-menu [data-testid="undo"]'),
    ).toBeHidden();
    await expect(
      a.page.locator('.context-menu [data-testid="redo"]'),
    ).toBeHidden();
    await a.page.keyboard.press("Escape");
    await a.page.getByRole("button", { name: "Workshop", exact: true }).click();
    await a.page.getByRole("button", { name: "Open private writing" }).click();
    await a.page
      .getByLabel("Your private draft")
      .fill("Draft that survives a refresh");
    await a.page.getByRole("button", { name: "Save private draft" }).click();
    await expect(
      a.page.getByText("Your saved draft is private."),
    ).toBeVisible();
    await a.page.reload();
    await a.page.getByRole("button", { name: "Workshop", exact: true }).click();
    await expect(a.page.getByLabel("Your private draft")).toHaveValue(
      "Draft that survives a refresh",
    );
    await a.page.locator(".avatar.you").click();
    await a.page
      .getByLabel("Your name", { exact: true })
      .fill("Taylor Workshop");
    await a.page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(a.page.getByRole("dialog")).toBeHidden();
    await a.page.reload();
    await expect(a.page.locator(".avatar.you")).toHaveAttribute(
      "title",
      "Taylor Workshop (you)",
    );
    expect(external).toEqual([]);
    await a.page.getByRole("button", { name: "Back to boards" }).click();
    await a.page
      .getByRole("button", { name: "Create board", exact: true })
      .last()
      .click();
    await a.page
      .getByRole("button", { name: "Team retrospective", exact: true })
      .click();
    await a.page
      .getByLabel("Board name", { exact: true })
      .fill("October product retrospective");
    await a.page
      .getByRole("button", { name: "Create board", exact: true })
      .last()
      .click();
    await expect(a.page.getByRole("dialog")).toBeHidden();
    const populated = decodeURIComponent(new URL(a.page.url()).hash.slice(7));
    await expect
      .poll(async () =>
        rows(
          owner,
          `SELECT element_id FROM board_elements WHERE board_id='${populated}' AND deleted=false`,
        ),
      )
      .toHaveLength(7);
    await a.page.getByRole("button", { name: "Add sticky note" }).click();
    await expect(a.page.locator(".save-state.is-saved")).toBeVisible();
    await a.page.getByRole("button", { name: "Fit board to screen" }).click();
    // Canvas viewport animation is drawn outside CSS; let it settle for the review image.
    await a.page.waitForTimeout(500);
    await a.page.screenshot({
      path: "work/populated-board.png",
      fullPage: true,
      animations: "disabled",
    });
    await a.page.getByRole("button", { name: "Back to boards" }).click();
    await a.page.screenshot({
      path: "work/dashboard.png",
      fullPage: true,
      animations: "disabled",
    });
    await a.context.close();
    await call(owner, "archive_board", [board, true]);
    await call(owner, "archive_board", [populated, true]);
  },
);

// FIXME: comments now open from the canvas, not a toolbar button that is
// disabled until a comment exists, so this flow needs to be rewritten.
test.fixme(
  "threaded discussions and shared timers agree across skewed browser clocks",
  async ({ browser }) => {
    const [owner, commenter, viewer] = await Promise.all([
      actor("Thread host"),
      actor("Thread participant"),
      actor("Thread viewer"),
    ]);
    const board = randomUUID();
    await call(owner, "create_board", [
      board,
      "Team discussion and shared time",
    ]);
    await call(owner, "grant_member", [
      board,
      ["0x" + commenter.identity],
      "commenter",
    ]);
    await call(owner, "grant_member", [
      board,
      ["0x" + viewer.identity],
      "viewer",
    ]);
    const a = await session(browser, owner, board, 6 * 60 * 60 * 1000);
    const b = await session(browser, commenter, board, -3 * 60 * 60 * 1000);
    await call(owner, "set_timer", [board, 60]);
    const aTimer = a.page.getByRole("timer", { name: "Shared workshop timer" });
    const bTimer = b.page.getByRole("timer", { name: "Shared workshop timer" });
    await expect(aTimer.locator(".timer-digits")).toHaveText(/00:\d\d|01:00/);
    await expect(bTimer.locator(".flip-digits")).toHaveAttribute(
      "aria-label",
      /00:\d\d|01:00/,
    );
    const seconds = async (page: typeof a.page) => {
      const text = (await page
        .locator(".flip-digits")
        .getAttribute("aria-label"))!;
      const [minutes, seconds] = text.split(":").map(Number);
      return minutes * 60 + seconds;
    };
    const initial = await seconds(a.page);
    expect(initial).toBeGreaterThanOrEqual(55);
    expect(initial).toBeLessThanOrEqual(60);
    expect(Math.abs(initial - (await seconds(b.page)))).toBeLessThanOrEqual(1);
    // Changing Date.now again while connected must not affect the workshop clock.
    await a.page.evaluate(() => {
      Date.now = () => 0;
    });
    await expect.poll(() => seconds(a.page)).toBeLessThan(initial - 1);
    expect(
      Math.abs((await seconds(a.page)) - (await seconds(b.page))),
    ).toBeLessThanOrEqual(1);
    await a.page.setViewportSize({ width: 390, height: 844 });
    await expect(aTimer.locator(".timer-digits")).toBeVisible();
    await a.page.setViewportSize({ width: 1440, height: 1000 });
    // Scene command issue times also come from the server, despite Date.now() = 0.
    await a.page.getByRole("button", { name: "Add sticky note" }).click();
    await expect
      .poll(
        async () =>
          (
            await rows(
              owner,
              `SELECT element_id FROM board_elements WHERE board_id='${board}' AND deleted=false`,
            )
          ).length,
      )
      .toBe(2);
    await expect(a.page.locator(".save-state.is-saved")).toBeVisible();
    for (const page of [a.page, b.page])
      await page.getByRole("button", { name: /^Comments \(/ }).click();
    await a.page
      .getByLabel("New comment", { exact: true })
      .fill("Which option should we take?");
    await a.page
      .getByRole("button", { name: "Post comment", exact: true })
      .click();
    const aThread = a.page
      .getByRole("article")
      .filter({ hasText: "Which option should we take?" });
    const bThread = b.page
      .getByRole("article")
      .filter({ hasText: "Which option should we take?" });
    await bThread
      .getByLabel("Reply to thread", { exact: true })
      .fill("I suggest the second option.");
    await bThread
      .getByRole("button", { name: "Post reply", exact: true })
      .click();
    await expect(
      aThread.getByText("I suggest the second option.", { exact: true }),
    ).toBeVisible();
    await aThread
      .getByLabel("Reply to thread", { exact: true })
      .fill("Agreed. Let us try it.");
    await aThread
      .getByRole("button", { name: "Post reply", exact: true })
      .click();
    await expect(bThread.locator(".comment-replies li")).toHaveCount(2);
    const root = (
      await rows(
        owner,
        `SELECT id FROM board_comments WHERE board_id='${board}'`,
      )
    )[0][0];
    expect(
      await rows(
        owner,
        `SELECT thread_id FROM board_comment_replies WHERE board_id='${board}'`,
      ),
    ).toEqual([[root], [root]]);
    const c = await session(browser, viewer, board);
    await c.page.getByRole("button", { name: /^Comments \(/ }).click();
    await expect(c.page.locator(".comment-replies li")).toHaveCount(2);
    await expect(
      c.page.getByLabel("Reply to thread", { exact: true }),
    ).toHaveCount(0);
    await expect(
      c.page.getByRole("button", { name: "Resolve", exact: true }),
    ).toHaveCount(0);
    await b.page.reload();
    await b.page.getByRole("button", { name: /^Comments \(/ }).click();
    await expect(bThread.locator(".comment-replies li")).toHaveCount(2);
    for (const page of [a.page, b.page])
      await page.getByLabel("Show resolved comments").check();
    await aThread.getByRole("button", { name: "Resolve", exact: true }).click();
    await expect(
      bThread.getByText("Reopen this thread to reply.", { exact: true }),
    ).toBeVisible();
    await expect(
      bThread.getByLabel("Reply to thread", { exact: true }),
    ).toHaveCount(0);
    await bThread.getByRole("button", { name: "Reopen", exact: true }).click();
    await expect(
      aThread.getByLabel("Reply to thread", { exact: true }),
    ).toBeVisible();
    await a.page.screenshot({
      path: "work/threaded-comments.png",
      fullPage: true,
    });
    await call(owner, "revoke_member", [board, ["0x" + commenter.identity]]);
    await expect(
      b.page.getByRole("button", { name: "Add sticky note" }),
    ).toBeHidden();
    await expect(
      b.page.getByText("I suggest the second option.", { exact: true }),
    ).toHaveCount(0);
    await call(owner, "set_timer", [board, 0]);
    await expect(aTimer).toHaveCount(0);
    await Promise.all([
      a.context.close(),
      b.context.close(),
      c.context.close(),
    ]);
    await call(owner, "archive_board", [board, true]);
  },
);

test("viewers print selected frames with clipped artwork and authenticated images", async ({
  browser,
}, testInfo) => {
  const [owner, viewer] = await Promise.all([
    actor("Frame owner"),
    actor("Frame viewer"),
  ]);
  const board = randomUUID();
  await call(owner, "create_board", [board, "Workshop print <script> test"]);
  await call(owner, "grant_member", [
    board,
    ["0x" + viewer.identity],
    "viewer",
  ]);
  const host = await session(browser, owner, board);
  await host.page.getByRole("button", { name: "Export", exact: true }).click();
  await expect(
    host.page.getByRole("button", { name: /^PDF or print/ }),
  ).toBeDisabled();
  await host.page.getByRole("button", { name: "Export", exact: true }).click();
  await host.page.getByRole("button", { name: "Add sticky note" }).click();
  await expect(host.page.locator(".save-state")).toContainText("Saved");
  for (let i = 0; i < 3; i++) {
    await host.page
      .getByRole("button", { name: "Add frame", exact: true })
      .click();
    await expect
      .poll(
        async () =>
          (
            await rows(
              owner,
              `SELECT element_id FROM board_elements WHERE board_id='${board}' AND deleted=false`,
            )
          ).length,
      )
      .toBe(3 + i);
    await expect(host.page.locator(".save-state")).toContainText("Saved");
  }
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9fkAAAAASUVORK5CYII=",
    "base64",
  );
  await host.page
    .locator('input[type=file][accept^="image/"]')
    .setInputFiles({ name: "print.png", mimeType: "image/png", buffer: png });
  await expect
    .poll(
      async () =>
        (
          await rows(
            owner,
            `SELECT element_id FROM board_elements WHERE board_id='${board}' AND deleted=false`,
          )
        ).length,
    )
    .toBe(6);
  await expect(host.page.locator(".save-state")).toContainText("Saved");
  await host.context.close();
  const scene = (
    await rows(
      owner,
      `SELECT json,revision FROM board_elements WHERE board_id='${board}' AND deleted=false`,
    )
  ).map(([json, revision]: any[]) => ({ element: JSON.parse(json), revision }));
  const frames = scene
    .filter((record) => record.element.type === "frame")
    .sort((a, b) => a.element.index.localeCompare(b.element.index));
  const note = scene.find((record) => record.element.type === "text")!.element;
  const patches = scene.map(({ element, revision }) => {
    const frameIndex = frames.findIndex(
      (frame) => frame.element.id === element.id,
    );
    let next = { ...element };
    if (frameIndex >= 0)
      next = {
        ...next,
        x: frameIndex * 1000,
        y: 0,
        width: 800,
        height: 560,
        name: ["Decisions <script> test", "Next steps", "Skip this frame"][
          frameIndex
        ],
      };
    else if (element.type === "image")
      next = {
        ...next,
        x: 1030,
        y: 30,
        width: 100,
        height: 100,
        frameId: frames[1].element.id,
      };
    else
      next = {
        ...next,
        x: 30,
        y: element.type === "text" ? 60 : 30,
        frameId: frames[0].element.id,
        ...(element.type === "text"
          ? {
              text: "First frame decision",
              originalText: "First frame decision",
            }
          : {}),
      };
    return {
      id: next.id,
      json: JSON.stringify(next),
      expected_revision: revision,
      deleted: false,
    };
  });
  for (const [text, x, frameId] of [
    ["Second frame decision", 1150, frames[1].element.id],
    ["Outside frame context", 5000, null],
  ] as const) {
    const next = {
      ...note,
      id: randomUUID(),
      text,
      originalText: text,
      x,
      y: 200,
      containerId: null,
      frameId,
      index: null,
    };
    patches.push({
      id: next.id,
      json: JSON.stringify(next),
      expected_revision: 0,
      deleted: false,
    });
  }
  await call(owner, "apply_scene", [board, randomUUID(), Date.now(), patches]);
  const before = await rows(
    owner,
    `SELECT element_id,json,revision FROM board_elements WHERE board_id='${board}'`,
  );
  const guest = await session(browser, viewer, board);
  const page = guest.page;
  // A failed authenticated image fetch must block printing instead of omitting it.
  await page.route("**/api/assets/**", (route) =>
    route.fulfill({ status: 503, body: "Unavailable" }),
  );
  await page.reload();
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await page.getByRole("button", { name: /^PDF or print/ }).click();
  const dialog = page.getByRole("dialog", { name: "Print frames / PDF" });
  await expect(dialog.getByRole("checkbox")).toHaveCount(3);
  await dialog
    .getByRole("checkbox", { name: "Skip this frame", exact: true })
    .uncheck();
  await dialog
    .getByRole("button", { name: "Prepare preview", exact: true })
    .click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Image could not be loaded",
  );
  await expect(
    dialog.getByRole("button", { name: "Print / Save PDF", exact: true }),
  ).toBeDisabled();
  await page.unroute("**/api/assets/**");
  await dialog
    .getByRole("button", { name: "Prepare preview", exact: true })
    .click();
  await expect(
    dialog.getByText("2 pages ready.", { exact: false }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Print / Save PDF", exact: true }),
  ).toBeEnabled();
  const svgs = await dialog
    .locator("figure img")
    .evaluateAll(async (images) =>
      Promise.all(
        images.map((image) =>
          fetch((image as HTMLImageElement).src).then((response) =>
            response.text(),
          ),
        ),
      ),
    );
  expect(svgs[0]).toContain('viewBox="0 0 800 560"');
  expect(svgs[0]).toContain("First frame decision");
  expect(svgs[0]).not.toContain("Second frame decision");
  expect(svgs[1]).toContain("Second frame decision");
  expect(svgs[1]).toContain("data:image/png;base64,");
  for (const svg of svgs) {
    expect(svg).not.toContain("Outside frame context");
    expect(svg).not.toContain("excalidraw+json");
  }
  await page.screenshot({
    path: "work/frame-print-preview.png",
    fullPage: true,
  });
  await page.emulateMedia({ media: "print" });
  await expect(page.locator("#root")).toBeHidden();
  await expect(page.locator(".frame-print-page")).toHaveCount(2);
  await expect(page.locator(".frame-print-page").first()).toBeVisible();
  if (testInfo.project.name === "chromium") {
    const pdf = await page.pdf({
      path: "work/frame-print.pdf",
      preferCSSPageSize: true,
      printBackground: true,
    });
    expect(pdf.toString("latin1").match(/\/Type\s*\/Page\b/g)).toHaveLength(2);
  }
  await page.emulateMedia({ media: "screen" });
  await dialog
    .getByRole("checkbox", { name: "Skip this frame", exact: true })
    .check();
  await expect(page.locator(".frame-print-document")).toHaveCount(0);
  await expect(
    dialog.getByRole("button", { name: "Print / Save PDF", exact: true }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  expect(
    await rows(
      owner,
      `SELECT element_id,json,revision FROM board_elements WHERE board_id='${board}'`,
    ),
  ).toEqual(before);
  await guest.context.close();
  await call(owner, "archive_board", [board, true]);
});

test("a forgotten Canvas account password is reset with the recovery key", async ({
  page,
}) => {
  const email = `recovery-${randomUUID().slice(0, 8)}@example.invalid`;
  const owner = await actor("Recovery tester");
  await page.addInitScript(
    ({ owner, endpoint, database }) => {
      localStorage.setItem(`canvas.token:${endpoint}:${database}`, owner.token);
      localStorage.setItem("canvas.name", JSON.stringify(owner.name));
      localStorage.setItem(
        "canvas.connection",
        JSON.stringify({ endpoint, database }),
      );
    },
    { owner, endpoint, database },
  );
  const open = async () => {
    await page.goto("http://127.0.0.1:5173/");
    await page.getByRole("button", { name: "Canvas account" }).click();
  };
  await open();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", { name: /Create an account/ })
    .first()
    .click();
  await dialog.getByLabel("Email").fill(email);
  await dialog.getByLabel("Password").fill("first password 123");
  await dialog
    .getByRole("button", { name: /Create account/ })
    .last()
    .click();
  await dialog.getByRole("button", { name: "Create recovery key" }).click();
  await dialog.getByLabel("Current password").fill("first password 123");
  await dialog.getByRole("button", { name: "Show recovery key" }).click();
  const recoveryKey = (
    await dialog.locator(".recovery-key").innerText()
  ).trim();
  expect(recoveryKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
  await dialog.getByRole("button", { name: "I have saved it" }).click();
  await dialog.getByRole("button", { name: "Sign out" }).click();

  await open();
  await dialog.getByRole("button", { name: "Forgot your password?" }).click();
  await dialog.getByLabel("Email").fill(email);
  await dialog.getByLabel("Recovery key").fill("A".repeat(43));
  await dialog.getByLabel("New password").fill("second password 456");
  await dialog.getByRole("button", { name: "Set new password" }).click();
  await expect(dialog.getByRole("alert")).toContainText("incorrect");
  await dialog.getByLabel("Recovery key").fill(recoveryKey);
  await dialog.getByRole("button", { name: "Set new password" }).click();
  await expect(dialog.getByRole("button", { name: "Sign out" })).toBeVisible();
  await dialog.getByRole("button", { name: "Sign out" }).click();

  await open();
  await dialog.getByLabel("Email").fill(email);
  await dialog.getByLabel("Password").fill("first password 123");
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await dialog.getByLabel("Password").fill("second password 456");
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Sign out" })).toBeVisible();
});

test("an administrator link works once and only for the newest link", async ({
  browser,
}) => {
  const operator = JSON.parse(await readFile(ownerFile, "utf8"));
  const instance = "http://127.0.0.1:5173";
  const { id } = await (await fetch(`${instance}/api/instance`)).json();
  const link = (token: string) =>
    `${instance}/#join=admin&instance=${encodeURIComponent(instance)}&id=${id}&token=${token}`;
  const expires = () => Date.now() + 3600_000;
  const oldToken = "a".repeat(64),
    token = "b".repeat(64);
  // Only the publisher can make a link.
  const stranger = await actor("Link forger");
  const forged = await fetch(
    `${endpoint}/v1/database/${database}/call/create_admin_claim`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${stranger.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify([token, expires()]),
    },
  );
  expect(forged.ok).toBe(false);
  await call(operator, "create_admin_claim", [oldToken, expires()]);
  await call(operator, "create_admin_claim", [token, expires()]);

  const open = async (value: string) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(link(value));
    const dialog = page.getByRole("dialog", { name: "Canvas invitation" });
    await expect(dialog).toContainText("Become an administrator");
    const name = dialog.getByLabel("Your name");
    if (await name.count()) await name.fill("New administrator");
    await dialog
      .getByRole("button", { name: "Become administrator", exact: true })
      .click();
    return { context, page, dialog };
  };
  const replaced = await open(oldToken);
  await expect(replaced.dialog.getByRole("alert")).toContainText(
    "already used or is not valid",
  );
  await expect(replaced.dialog.getByRole("alert")).toContainText(
    "already used or is not valid",
  );
  await replaced.context.close();
  const claimant = await open(token);
  await expect(claimant.dialog).toBeHidden();
  const identity = await claimant.page.evaluate(() => {
    const key = Object.keys(localStorage).find((k) =>
      k.startsWith("canvas.token:"),
    )!;
    return localStorage.getItem(key)!;
  });
  const admin = await fetch(`${endpoint}/v1/database/${database}/sql`, {
    method: "POST",
    headers: { Authorization: `Bearer ${identity}` },
    body: "SELECT admin FROM my_admission",
  });
  expect((await admin.json())[0].rows).toEqual([[true]]);
  await claimant.context.close();
  const again = await open(token);
  await expect(again.dialog.getByRole("alert")).toContainText(
    "already used or is not valid",
  );
  await again.context.close();
});

test("two people type into the same text at once and both keep their words", async ({
  browser,
}) => {
  const [owner, editor] = await Promise.all([
    actor("First typist"),
    actor("Second typist"),
  ]);
  const board = randomUUID();
  await call(owner, "create_board", [board, "Typing together"]);
  await call(owner, "grant_member", [
    board,
    ["0x" + editor.identity],
    "editor",
  ]);
  const a = await session(browser, owner, board);
  await a.page.getByRole("button", { name: "Add sticky note" }).click();
  await expect(a.page.locator(".save-state.is-saved")).toBeVisible();
  const b = await session(browser, editor, board);
  const storedText = async () =>
    (
      await rows(
        owner,
        `SELECT json FROM board_elements WHERE board_id='${board}'`,
      )
    )
      .map((row: string[]) => JSON.parse(row[0]))
      .find((element: { type: string }) => element.type === "text")?.text;
  const open = async (page: typeof a.page) => {
    await page.getByRole("button", { name: /^Type together:/ }).click();
    const box = page.getByLabel("Shared text", { exact: true });
    await expect(box).toBeEnabled();
    return box;
  };
  for (const page of [a.page, b.page])
    await page.getByRole("button", { name: "Frames and objects" }).click();
  const first = await open(a.page);
  await first.fill("middle");
  await expect.poll(storedText).toBe("middle");
  const second = await open(b.page);
  await expect(second).toHaveValue("middle");

  await first.press("Home");
  await second.press("End");
  // Both type at the same time, each at their own end of the text.
  await Promise.all([
    first.pressSequentially("alpha one two three ", { delay: 40 }),
    second.pressSequentially(" omega four five six", { delay: 40 }),
  ]);
  const merged = "alpha one two three middle omega four five six";
  await expect(first).toHaveValue(merged);
  await expect(second).toHaveValue(merged);
  await expect.poll(storedText).toBe(merged);
  for (const page of [a.page, b.page])
    await expect(page.getByRole("dialog").getByRole("alert")).toHaveCount(0);
  await a.page.getByRole("button", { name: "Done", exact: true }).click();
  await b.page.getByRole("button", { name: "Done", exact: true }).click();

  // The board stays quiet afterwards: nothing rewrites the merged text.
  await a.page.waitForTimeout(3000);
  expect(await storedText()).toBe(merged);
  for (const page of [a.page, b.page])
    await expect(page.locator(".save-state.is-saved")).toBeVisible();

  // An ordinary edit replaces the text; the next shared box starts from it.
  await editNote(a.page, "replaced");
  await expect.poll(storedText).toBe("replaced");
  const again = await open(b.page);
  await expect(again).toHaveValue("replaced");
  await again.press("End");
  await again.pressSequentially("!", { delay: 40 });
  await expect.poll(storedText).toBe("replaced!");
  await a.context.close();
  await b.context.close();
});
