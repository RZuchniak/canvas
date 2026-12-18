// The key vault of a Canvas account. Everything here runs in the browser: the
// account service receives a derived sign-in key and two ciphertexts, never the
// password or the key that opens them.

export type VaultEntry = { origin: string; instanceId: string; token: string };

const ITERATIONS = 600_000;
const VERSION = "v1";
const text = new TextEncoder();

function encode(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function decode(value: string) {
  return Uint8Array.from(
    atob(value.replaceAll("-", "+").replaceAll("_", "/")),
    (char) => char.charCodeAt(0),
  );
}

export const accountEmail = (email: string) => email.trim().toLowerCase();

/** Both results come from the password, and neither reveals the other. */
export async function deriveAccountKeys(email: string, password: string) {
  const source = await crypto.subtle.importKey(
    "raw",
    text.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const master = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: text.encode(`canvas-vault-${VERSION}:${accountEmail(email)}`),
      iterations: ITERATIONS,
    },
    source,
    256,
  );
  const expander = await crypto.subtle.importKey("raw", master, "HKDF", false, [
    "deriveBits",
    "deriveKey",
  ]);
  const hkdf = (info: string) => ({
    name: "HKDF",
    hash: "SHA-256",
    salt: new Uint8Array(),
    info: text.encode(info),
  });
  const authKey = encode(
    new Uint8Array(
      await crypto.subtle.deriveBits(hkdf("canvas-sign-in"), expander, 256),
    ),
  );
  const wrapKey = await crypto.subtle.deriveKey(
    hkdf("canvas-wrap"),
    expander,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  return { authKey, wrapKey };
}

async function seal(key: CryptoKey, data: Uint8Array, context: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: text.encode(context) },
    key,
    data as BufferSource,
  );
  return `${VERSION}.${encode(iv)}.${encode(new Uint8Array(sealed))}`;
}

async function open(key: CryptoKey, value: string, context: string) {
  const [version, iv, sealed] = value.split(".");
  if (version !== VERSION || !iv || !sealed)
    throw new Error("This key vault uses an unsupported format.");
  try {
    return new Uint8Array(
      await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: decode(iv),
          additionalData: text.encode(context),
        },
        key,
        decode(sealed),
      ),
    );
  } catch {
    throw new Error("Canvas could not decrypt your key vault.");
  }
}

const importVaultKey = (raw: Uint8Array) =>
  crypto.subtle.importKey("raw", raw as BufferSource, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);

/** A random vault key, stored wrapped so a password change need not re-encrypt. */
export async function createVaultKey(wrapKey: CryptoKey, email: string) {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const protectedKey = await seal(wrapKey, raw, `key:${accountEmail(email)}`);
  return { protectedKey, vaultKey: await importVaultKey(raw) };
}

export async function openVaultKey(
  wrapKey: CryptoKey,
  protectedKey: string,
  email: string,
) {
  return importVaultKey(
    await open(wrapKey, protectedKey, `key:${accountEmail(email)}`),
  );
}

/** Re-locks the same vault key, so the vault itself need not be re-encrypted. */
export async function rewrapVaultKey(
  from: CryptoKey,
  protectedKey: string,
  to: CryptoKey,
  email: string,
) {
  const context = `key:${accountEmail(email)}`;
  return seal(to, await open(from, protectedKey, context), context);
}

/** Shown to the owner once. It is random, so it needs no password stretching. */
export const createRecoveryKey = () =>
  encode(crypto.getRandomValues(new Uint8Array(32)));

export async function deriveRecoveryKeys(recoveryKey: string) {
  const value = recoveryKey.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9_-]{43}$/.test(value))
    throw new Error("Enter the whole recovery key: 43 characters.");
  const source = await crypto.subtle.importKey(
    "raw",
    decode(value) as BufferSource,
    "HKDF",
    false,
    ["deriveBits", "deriveKey"],
  );
  const hkdf = (info: string) => ({
    name: "HKDF",
    hash: "SHA-256",
    salt: new Uint8Array(),
    info: text.encode(info),
  });
  return {
    recoveryAuthKey: encode(
      new Uint8Array(
        await crypto.subtle.deriveBits(
          hkdf("canvas-recovery-auth"),
          source,
          256,
        ),
      ),
    ),
    wrapKey: await crypto.subtle.deriveKey(
      hkdf("canvas-recovery-wrap"),
      source,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    ),
  };
}

export function sealVault(
  vaultKey: CryptoKey,
  email: string,
  entries: VaultEntry[],
) {
  return seal(
    vaultKey,
    text.encode(JSON.stringify(entries)),
    `vault:${accountEmail(email)}`,
  );
}

export async function openVault(
  vaultKey: CryptoKey,
  email: string,
  data: string,
): Promise<VaultEntry[]> {
  const bytes = await open(vaultKey, data, `vault:${accountEmail(email)}`);
  return JSON.parse(new TextDecoder().decode(bytes));
}
