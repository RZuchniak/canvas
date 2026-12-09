import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  cp,
  mkdir,
  readdir,
  readFile,
  writeFile,
  lstat,
} from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { root, work, wasm, environment, standalone, exe } from "./local.mjs";

// Private native-development checkpoint. Compose installations use backup.py.
const ports = [3000, 3001, 5173];
async function assertStopped() {
  const { createServer } = await import("node:net");
  for (const port of ports) {
    await new Promise((accept, reject) => {
      const probe = createServer();
      probe.once("error", () =>
        reject(
          new Error(
            `Port ${port} is occupied; stop the development stack before checkpointing`,
          ),
        ),
      );
      probe.listen(port, "127.0.0.1", () => probe.close(accept));
    });
  }
}
async function digest(path) {
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  return hash.digest("hex");
}
async function files(folder) {
  const result = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isSymbolicLink())
      throw new Error(`Checkpoint refuses links: ${path}`);
    if (entry.isDirectory()) result.push(...(await files(path)));
    else if (entry.isFile()) result.push(path);
    else throw new Error(`Checkpoint refuses special files: ${path}`);
  }
  return result.sort();
}
async function verify(folder) {
  const manifest = JSON.parse(
    await readFile(join(folder, "manifest.json"), "utf8"),
  );
  if (manifest.format !== 1 || manifest.complete !== true)
    throw new Error("Incomplete or unsupported native checkpoint");
  for (const [name, hash] of Object.entries(manifest.checksums)) {
    const path = resolve(folder, name);
    if (
      !path.startsWith(resolve(folder) + sep) ||
      (await lstat(path)).isSymbolicLink()
    )
      throw new Error("Invalid checkpoint path");
    if ((await digest(path)) !== hash)
      throw new Error(`Checkpoint checksum mismatch: ${name}`);
  }
  console.log(
    `Verified ${Object.keys(manifest.checksums).length} private checkpoint files: ${folder}`,
  );
}
if (process.argv[2] === "--verify") {
  if (!process.argv[3])
    throw new Error("Pass the checkpoint directory after --verify");
  await verify(resolve(process.argv[3]));
} else if (process.argv.length > 2) {
  console.log(
    "node scripts/checkpoint.mjs: copy a stopped native development installation to a new private work/checkpoints directory. Stop all direct writers first. Includes credentials; not a Docker backup. --verify DIRECTORY checks its manifest.",
  );
} else {
  await assertStopped();
  const parent = join(work, "checkpoints");
  await mkdir(parent, { recursive: true });
  const destination = join(
    parent,
    `native-${new Date().toISOString().replace(/[:.]/g, "-")}`,
  );
  await mkdir(destination, { mode: 0o700 });
  const manifest = {
    format: 1,
    complete: false,
    private: true,
    createdAt: new Date().toISOString(),
    scope:
      "Stopped Windows native development copy; no active writes. Not Docker/POSIX graceful backup.",
    runtime: "2.12.0",
    checksums: {},
  };
  const manifestPath = join(destination, "manifest.json");
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  for (const name of [
    "stdb-data",
    "stdb-keys",
    "cli",
    "assets",
    "archives",
    "security-reports",
  ]) {
    await cp(join(work, name), join(destination, "state", name), {
      recursive: true,
      errorOnExist: true,
      force: false,
    });
  }
  await mkdir(join(destination, "source"));
  const omit = new Set([
    ".git",
    "work",
    "node_modules",
    "dist",
    "data",
    "test-results",
    "playwright-report",
    "tsconfig.tsbuildinfo",
  ]);
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (omit.has(entry.name)) continue;
    await cp(join(root, entry.name), join(destination, "source", entry.name), {
      recursive: true,
      errorOnExist: true,
      force: false,
      filter: (path) =>
        !["target", "__pycache__", "node_modules", "data"].includes(
          path.split(sep).at(-1),
        ) && !path.endsWith(".pyc"),
    });
  }
  await mkdir(join(destination, "artifacts"));
  for (const path of [
    wasm,
    join(environment().CARGO_TARGET_DIR, "debug", `canvas-companion${exe}`),
  ]) {
    await cp(path, join(destination, "artifacts", path.split(sep).at(-1)), {
      errorOnExist: true,
      force: false,
    });
  }
  manifest.standaloneSha256 = await digest(standalone);
  for (const path of await files(destination)) {
    if (path !== manifestPath)
      manifest.checksums[relative(destination, path).split(sep).join("/")] =
        await digest(path);
  }
  await assertStopped();
  manifest.complete = true;
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  await verify(destination);
  await writeFile(
    join(work, "latest-checkpoint.json"),
    JSON.stringify(
      { path: destination, createdAt: manifest.createdAt, complete: true },
      null,
      2,
    ) + "\n",
  );
}
