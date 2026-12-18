import { describe, afterEach, beforeEach, expect, test, vi, it } from "vitest";
import {
  isPortableToken,
  removeRestoredKeys,
  replaceWithVaultKey,
  restoreMissingKeys,
  storedToken,
} from "./instance-keys";
import {
  createVaultKey,
  deriveAccountKeys,
  openVault,
  openVaultKey,
  sealVault,
  createRecoveryKey,
  deriveRecoveryKeys,
  rewrapVaultKey,
} from "./vault";

const jwt = (claims: object) => `x.${btoa(JSON.stringify(claims))}.y`;
const token = (sub: string) => jwt({ iss: "localhost", sub, exp: null });
const entry = {
  origin: "https://one.example.invalid",
  instanceId: "a".repeat(64),
  token: token("vault"),
};

let stored: Map<string, string>;
beforeEach(() => {
  stored = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  });
});
afterEach(() => vi.unstubAllGlobals());

test("only the right password opens the vault", async () => {
  const email = "person@example.invalid";
  const keys = await deriveAccountKeys(
    " Person@Example.invalid ",
    "right one!",
  );
  const again = await deriveAccountKeys(email, "right one!");
  expect(again.authKey).toBe(keys.authKey);
  expect(keys.authKey).toMatch(/^[A-Za-z0-9_-]{43}$/);

  const { protectedKey, vaultKey } = await createVaultKey(keys.wrapKey, email);
  const data = await sealVault(vaultKey, email, [entry]);
  expect(data).not.toContain(btoa(entry.origin).slice(0, 20));
  const reopened = await openVaultKey(again.wrapKey, protectedKey, email);
  expect(await openVault(reopened, email, data)).toEqual([entry]);

  const wrong = await deriveAccountKeys(email, "wrong one!");
  expect(wrong.authKey).not.toBe(keys.authKey);
  await expect(
    openVaultKey(wrong.wrapKey, protectedKey, email),
  ).rejects.toThrow("could not decrypt");
  await expect(
    openVault(reopened, "other@example.invalid", data),
  ).rejects.toThrow("could not decrypt");
}, 30_000);

test("restoring never silently replaces a browser's own key", () => {
  restoreMissingKeys([entry]);
  expect(storedToken(entry)).toBe(entry.token);
  expect(removeRestoredKeys()).toHaveLength(1);
  expect(storedToken(entry)).toBe("");

  const key = `canvas.token:${entry.origin}:${entry.instanceId}`;
  stored.set(key, token("local"));
  restoreMissingKeys([entry]);
  expect(storedToken(entry)).toBe(token("local"));
  // Signing out leaves a key the account did not bring here.
  expect(removeRestoredKeys()).toEqual([]);

  replaceWithVaultKey(entry);
  expect(storedToken(entry)).toBe(entry.token);
  expect(stored.get(`canvas.token-backup:${key}`)).toBe(token("local"));
});

test("expiring sign-in tokens stay out of the vault", () => {
  expect(isPortableToken(entry.token)).toBe(true);
  expect(isPortableToken(jwt({ iss: "https://idp.invalid", exp: 1 }))).toBe(
    false,
  );
  expect(isPortableToken("")).toBe(false);
});

describe("recovery key", () => {
  it("reopens the same vault under a new password", async () => {
    const email = "owner@example.invalid";
    const old = await deriveAccountKeys(email, "first password");
    const { protectedKey, vaultKey } = await createVaultKey(old.wrapKey, email);
    const data = await sealVault(vaultKey, email, []);
    const recovery = await deriveRecoveryKeys(createRecoveryKey());
    const spare = await rewrapVaultKey(
      old.wrapKey,
      protectedKey,
      recovery.wrapKey,
      email,
    );
    const next = await deriveAccountKeys(email, "second password");
    const renewed = await rewrapVaultKey(
      recovery.wrapKey,
      spare,
      next.wrapKey,
      email,
    );
    const reopened = await openVaultKey(next.wrapKey, renewed, email);
    expect(await openVault(reopened, email, data)).toEqual([]);
    await expect(deriveRecoveryKeys("too short")).rejects.toThrow("43");
  }, 30_000);
});
