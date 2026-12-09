import { access, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";

const folder = process.argv[2];
if (!folder) throw new Error("Supply the private observer directory.");
const sessionPath = join(folder, "session.json");
await expect
  .poll(
    async () => {
      try {
        await access(sessionPath);
        return true;
      } catch {
        return false;
      }
    },
    {
      timeout: 220_000,
      message: "Wait for the primary to resume after backup",
    },
  )
  .toBe(true);
const session = JSON.parse(await readFile(sessionPath, "utf8"));
const browser = await chromium.launch();
try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  await context.addInitScript(({ origin, token }) => {
    if (location.origin !== origin) return;
    localStorage.setItem(`canvas.token:${origin}:canvas`, token);
    localStorage.setItem(
      "canvas.connection",
      JSON.stringify({ endpoint: origin, database: "canvas" }),
    );
    localStorage.setItem("canvas.name", JSON.stringify("Recovery guest"));
  }, session);
  const page = await context.newPage();
  let disconnectedAt;
  let socketCount = 0;
  page.on("websocket", (socket) => {
    if (!new URL(socket.url()).pathname.endsWith("/subscribe")) return;
    socketCount++;
    socket.on("close", () => {
      disconnectedAt ??= performance.now();
    });
  });
  await page.goto(`${session.origin}/#board=${session.board}`);
  const title = page.getByLabel("Board title", { exact: true });
  const add = page.getByRole("button", {
    name: "Add sticky note",
    exact: true,
  });
  const save = page.locator(".save-state");
  await expect(title).toHaveValue("Compose recovery board", {
    timeout: 20_000,
  });
  await expect(save).toHaveText("All changes saved", { timeout: 20_000 });
  await writeFile(join(folder, "ready"), "ready\n", { flag: "wx" });
  console.log("Browser subscribed on the primary. Waiting for the cutover.");
  await expect
    .poll(() => disconnectedAt !== undefined, { timeout: 30_000 })
    .toBe(true);
  await expect.poll(() => socketCount, { timeout: 120_000 }).toBeGreaterThan(1);
  await expect(add).toBeEnabled({ timeout: 120_000 });
  await expect(save).toHaveText("All changes saved", { timeout: 120_000 });
  await add.click({ timeout: 30_000 });
  await expect(save).toHaveText("All changes saved", { timeout: 25_000 });
  await page
    .getByRole("button", { name: "Objects and frames", exact: true })
    .click();
  await expect(
    page.locator(".object-row").filter({ hasText: "Your idea here" }).first(),
  ).toBeVisible({ timeout: 15_000 });
  await expect
    .poll(async () => {
      const response = await page.request.post(
        `${session.origin}/v1/database/canvas/sql`,
        {
          headers: {
            Authorization: `Bearer ${session.token}`,
            "Content-Type": "text/plain",
          },
          data: `SELECT json FROM board_elements WHERE board_id='${session.board}' AND deleted=false`,
        },
      );
      return (
        response.ok() &&
        (await response.json())[0].rows.some(
          ([json]) => JSON.parse(json).text === "Your idea here",
        )
      );
    })
    .toBe(true);
  const result = {
    result: "PASS",
    socketCloseToSavedEditSeconds:
      Math.round((performance.now() - disconnectedAt) / 10) / 100,
    openedSockets: socketCount,
  };
  await writeFile(
    join(folder, "result.tmp"),
    JSON.stringify(result, null, 2) + "\n",
    { flag: "wx" },
  );
  await rename(join(folder, "result.tmp"), join(folder, "result.json"));
  console.log(JSON.stringify(result));
} finally {
  await browser.close();
}
