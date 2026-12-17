// The per-instance identity tokens this browser holds, and how vault keys are
// written into and removed from that storage.
import type { VaultEntry } from "./vault";

const restoredKey = "canvas.restored-keys";

export const tokenKey = (endpoint: string, database: string) =>
  `canvas.token:${endpoint}:${database}`;

const entryKey = (entry: { origin: string; instanceId: string }) =>
  tokenKey(entry.origin, entry.instanceId);

export const storedToken = (entry: { origin: string; instanceId: string }) =>
  localStorage.getItem(entryKey(entry)) || "";

function claims(token: string): Record<string, unknown> | null {
  try {
    const payload = token.split(".")[1];
    return JSON.parse(atob(payload.replaceAll("-", "+").replaceAll("_", "/")));
  } catch {
    return null;
  }
}

/**
 * Only the database's own non-expiring identities are worth carrying to another
 * browser. Account sign-in tokens expire and can be issued again.
 */
export function isPortableToken(token: string) {
  const payload = claims(token);
  return payload?.iss === "localhost" && payload.exp == null;
}

export function sameIdentity(first: string, second: string) {
  const [a, b] = [claims(first), claims(second)];
  return !!a && !!b && a.iss === b.iss && a.sub === b.sub;
}

function restored(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(restoredKey) || "{}");
  } catch {
    return {};
  }
}

function write(entry: VaultEntry) {
  const key = entryKey(entry);
  localStorage.setItem(key, entry.token);
  localStorage.setItem(
    restoredKey,
    JSON.stringify({ ...restored(), [key]: entry.token }),
  );
}

/** Adds keys this browser does not have. It never replaces one it does. */
export function restoreMissingKeys(entries: VaultEntry[]) {
  for (const entry of entries) if (!storedToken(entry)) write(entry);
}

/** The explicit replacement. The previous key is kept under a backup name. */
export function replaceWithVaultKey(entry: VaultEntry) {
  const current = storedToken(entry);
  if (current && !sameIdentity(current, entry.token))
    localStorage.setItem(`canvas.token-backup:${entryKey(entry)}`, current);
  write(entry);
}

/**
 * Signing out takes back the keys the account brought to this browser. Returns
 * the storage names it cleared.
 */
export function removeRestoredKeys() {
  const removed = Object.entries(restored())
    .filter(([key, token]) => localStorage.getItem(key) === token)
    .map(([key]) => key);
  for (const key of removed) localStorage.removeItem(key);
  localStorage.removeItem(restoredKey);
  return removed;
}
