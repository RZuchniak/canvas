import { useEffect, useState } from "react";
import type { AiBoardPlan } from "./templates";

export type SavedBackend = { origin: string; instanceId: string };
type Profile = { email: string; credits: number; backends: SavedBackend[] };
type Capability = {
  protocol: number;
  ai: boolean;
  demo: boolean;
  signupCodeRequired?: boolean;
};
const service = "/control/v1";
const sessionKey = "canvas.account.session";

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
    throw new Error(data?.error || "Canvas account service is unavailable.");
  return data;
}

export function useCanvasAccount() {
  const [capability, setCapability] = useState<Capability | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [token, setToken] = useState(
    () => sessionStorage.getItem(sessionKey) || "",
  );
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
    async authenticate(
      signup: boolean,
      email: string,
      password: string,
      signupCode?: string,
    ) {
      const { token: credential, ...account } = await api<
        Profile & { token: string }
      >(signup ? "/sign-up" : "/sign-in", "POST", "", {
        email,
        password,
        ...(signupCode ? { signupCode } : {}),
      });
      sessionStorage.setItem(sessionKey, credential);
      setToken(credential);
      setProfile(account);
    },
    async signOut() {
      await api("/session", "DELETE", token);
      sessionStorage.removeItem(sessionKey);
      setToken("");
      setProfile(null);
    },
    async save(backend: SavedBackend) {
      setProfile(await api<Profile>("/backends", "PUT", token, backend));
    },
    async remove(origin: string) {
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
