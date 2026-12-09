import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export const enrollmentPattern = /^[0-9a-f]{64}$/;
export const connectorTokenPattern = /^[A-Za-z0-9_+/=-]{16,4096}$/;
export const setupPath = "/v1/remote-sharing";

export function httpsOrigin(address, loopback = false) {
  const url = URL.parse(address ?? "");
  if (
    !url ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.href !== `${url.origin}/` ||
    (url.protocol !== "https:" &&
      !(
        loopback &&
        url.protocol === "http:" &&
        ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
      ))
  )
    throw new Error(
      "Use an HTTPS origin without a path, query, or credentials.",
    );
  return url.origin;
}

export async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return null;
  }
}

export async function writePrivate(path, content) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, content, { flag: "wx", mode: 0o600 });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}
