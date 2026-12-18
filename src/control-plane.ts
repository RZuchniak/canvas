import { useEffect, useRef, useState } from "react";
import type { AiBoardPlan } from "./templates";
import {
  isPortableToken,
  removeRestoredKeys,
  restoreMissingKeys,
  storedToken,
} from "./instance-keys";
import {
  accountEmail,
  createRecoveryKey,
  createVaultKey,
  deriveAccountKeys,
  deriveRecoveryKeys,
  rewrapVaultKey,
  openVault,
  openVaultKey,
  sealVault,
  type VaultEntry,
} from "./vault";

export type SavedBackend = { origin: string; instanceId: string };
type Profile = {
  email: string;
  credits: number;
  recovery: boolean;
  backends: SavedBackend[];
};
type Session = Profile & { token: string; protectedKey: string };
type Capability = {
  protocol: number;
  ai: boolean;
  demo: boolean;
  signupCodeRequired?: boolean;
};
const service = "/control/v1";
const sessionKey = "canvas.account.session";
type Vault = { data: string | null; revision: number };

class ServiceError extends Error {
  constructor(
    message: string,
    readonly detail: { upgrade?: boolean; stale?: boolean },
  ) {
    super(message);
  }
}

async function api<T>(
  path: string,
  method = "GET",
  token = "",
  body?: object,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(`${service}${path}`, {
    method,
    signal,
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body && JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data)
    throw new ServiceError(
      data?.error || "Canvas account service is unavailable.",
      data ?? {},
    );
  return data;
}

export function useCanvasAccount() {
  const [capability, setCapability] = useState<Capability | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [token, setToken] = useState(
    () => sessionStorage.getItem(sessionKey) || "",
  );
  // The vault key and the decrypted keys live only in memory, so a reload locks
  // the vault until the password is entered again.
  const vaultKey = useRef<CryptoKey | null>(null);
  const [keys, setKeys] = useState<VaultEntry[] | null>(null);

  async function readVault(credential: string, key: CryptoKey, email: string) {
    const vault = await api<Vault>("/vault", "GET", credential);
    return {
      revision: vault.revision,
      entries: vault.data ? await openVault(key, email, vault.data) : [],
    };
  }
  async function changeVault(change: (entries: VaultEntry[]) => VaultEntry[]) {
    const key = vaultKey.current;
    if (!key || !profile) throw new Error("Unlock your saved keys first.");
    for (let attempt = 0; ; attempt++) {
      const { entries, revision } = await readVault(token, key, profile.email);
      const next = change(entries);
      try {
        await api<Vault>("/vault", "PUT", token, {
          data: await sealVault(key, profile.email, next),
          revision,
        });
        setKeys(next);
        return;
      } catch (failure) {
        const stale = failure instanceof ServiceError && failure.detail.stale;
        if (!stale || attempt) throw failure;
      }
    }
  }

  async function open(session: Session, wrapKey: CryptoKey) {
    const { token: credential, protectedKey, ...account } = session;
    const key = await openVaultKey(wrapKey, protectedKey, account.email);
    const { entries } = await readVault(credential, key, account.email);
    restoreMissingKeys(entries);
    vaultKey.current = key;
    setKeys(entries);
    sessionStorage.setItem(sessionKey, credential);
    setToken(credential);
    setProfile(account);
  }
  /** Proves the password and returns what is needed to re-lock the vault key. */
  async function confirm(password: string) {
    if (!profile) throw new Error("Sign in to your Canvas account.");
    const { authKey, wrapKey } = await deriveAccountKeys(
      profile.email,
      password,
    );
    const { protectedKey } = await api<Session>("/sign-in", "POST", "", {
      email: profile.email,
      authKey,
    });
    return { email: profile.email, authKey, wrapKey, protectedKey };
  }

  useEffect(() => {
    const controller = new AbortController();
    void api<Capability>("/info", "GET", "", undefined, controller.signal)
      .then((info) => {
        if (info.protocol === 1) setCapability(info);
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (!capability || !token) return;
    const controller = new AbortController();
    void api<Profile>("/account", "GET", token, undefined, controller.signal)
      .then(setProfile)
      .catch(() => {});
    return () => controller.abort();
  }, [capability, token]);

  return {
    capability,
    profile,
    keys,
    async authenticate(
      signup: boolean,
      email: string,
      password: string,
      signupCode?: string,
    ) {
      const address = accountEmail(email);
      const { authKey, wrapKey } = await deriveAccountKeys(address, password);
      const enter = (body: object) =>
        api<Session>(signup ? "/sign-up" : "/sign-in", "POST", "", body);
      const base = { email: address, authKey };
      const fresh = async () =>
        (await createVaultKey(wrapKey, address)).protectedKey;
      let session: Session;
      if (signup)
        session = await enter({
          ...base,
          protectedKey: await fresh(),
          ...(signupCode ? { signupCode } : {}),
        });
      else
        session = await enter(base).catch(async (failure) => {
          if (!(failure instanceof ServiceError && failure.detail.upgrade))
            throw failure;
          // Accounts made before the key vault send the password one last time.
          return enter({ ...base, password, protectedKey: await fresh() });
        });
      await open(session, wrapKey);
    },
    async changePassword(current: string, next: string) {
      const old = await confirm(current);
      const fresh = await deriveAccountKeys(old.email, next);
      const session = await api<Session>("/password", "PUT", token, {
        authKey: old.authKey,
        newAuthKey: fresh.authKey,
        protectedKey: await rewrapVaultKey(
          old.wrapKey,
          old.protectedKey,
          fresh.wrapKey,
          old.email,
        ),
      });
      await open(session, fresh.wrapKey);
    },
    /** Returns the new recovery key. It is not stored anywhere in the browser. */
    async makeRecoveryKey(password: string) {
      const old = await confirm(password);
      const recoveryKey = createRecoveryKey();
      const recovery = await deriveRecoveryKeys(recoveryKey);
      setProfile(
        await api<Profile>("/recovery", "PUT", token, {
          authKey: old.authKey,
          recoveryAuthKey: recovery.recoveryAuthKey,
          protectedKey: await rewrapVaultKey(
            old.wrapKey,
            old.protectedKey,
            recovery.wrapKey,
            old.email,
          ),
        }),
      );
      return recoveryKey;
    },
    async recover(email: string, recoveryKey: string, password: string) {
      const address = accountEmail(email);
      const recovery = await deriveRecoveryKeys(recoveryKey);
      const proof = {
        email: address,
        recoveryAuthKey: recovery.recoveryAuthKey,
      };
      const { protectedKey } = await api<{ protectedKey: string }>(
        "/recovery-key",
        "POST",
        "",
        proof,
      );
      const fresh = await deriveAccountKeys(address, password);
      const session = await api<Session>("/recover", "POST", "", {
        ...proof,
        authKey: fresh.authKey,
        protectedKey: await rewrapVaultKey(
          recovery.wrapKey,
          protectedKey,
          fresh.wrapKey,
          address,
        ),
      });
      await open(session, fresh.wrapKey);
    },
    /** Returns the browser storage names whose restored keys were removed. */
    async signOut() {
      // An expired session or an unreachable service must not leave the keys behind.
      await api("/session", "DELETE", token).catch(() => {});
      sessionStorage.removeItem(sessionKey);
      vaultKey.current = null;
      setKeys(null);
      setToken("");
      setProfile(null);
      return removeRestoredKeys();
    },
    async save(backend: SavedBackend) {
      setProfile(await api<Profile>("/backends", "PUT", token, backend));
      const current = storedToken(backend);
      if (vaultKey.current && isPortableToken(current))
        await changeVault((entries) => [
          ...entries.filter((entry) => entry.origin !== backend.origin),
          { ...backend, token: current },
        ]);
    },
    async remove(origin: string) {
      await changeVault((entries) =>
        entries.filter((entry) => entry.origin !== origin),
      );
      setProfile(await api<Profile>("/backends", "DELETE", token, { origin }));
    },
    async generate(prompt: string, signal: AbortSignal) {
      const { draft, ...account } = await api<Profile & { draft: AiBoardPlan }>(
        "/board-draft",
        "POST",
        token,
        { prompt, requestId: crypto.randomUUID() },
        signal,
      );
      setProfile(account);
      return draft;
    },
  };
}
