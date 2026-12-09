import { readFile, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { root } from "./local.mjs";

if (Number(process.versions.node.split(".")[0]) < 22)
  throw new Error("Node.js22 or later is required.");
const sample = await readFile(join(root, "deploy", "env.example"), "utf8");
const configured = sample
  .replace(
    "replace-with-random-32-byte-password",
    randomBytes(32).toString("hex"),
  )
  .replace(
    "replace-with-different-random-32-byte-password",
    randomBytes(32).toString("hex"),
  );
try {
  await writeFile(join(root, ".env"), configured, { flag: "wx", mode: 0o600 });
  console.log("Created private .env with random deployment passwords.");
} catch (error) {
  if (error.code !== "EEXIST") throw error;
  console.log("Existing .env preserved.");
}
console.log("Compose: docker compose up --build -d");
console.log(
  "Native Windows: pwsh -File scripts/setup.ps1 -InstallTools; npm ci; npm run build:all; npm run dev:stack",
);
