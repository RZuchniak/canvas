import { useSyncExternalStore } from "react";
import { instanceOrigin } from "./instances";

export type ConnectedInstance = { origin: string; id: string };

const key = "canvas.connected-instances";
const listeners = new Set<() => void>();
let instances: ConnectedInstance[] = [];

function valid(value: unknown): value is ConnectedInstance {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<ConnectedInstance>;
  if (
    typeof entry.origin !== "string" ||
    typeof entry.id !== "string" ||
    !/^[a-f0-9]{64}$/.test(entry.id)
  )
    return false;
  try {
    return instanceOrigin(entry.origin) === entry.origin;
  } catch {
    return false;
  }
}

function read() {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(stored) ? stored.filter(valid) : [];
  } catch {
    return [];
  }
}

export function instanceChoices(...lists: ConnectedInstance[][]) {
  const byOrigin = new Map<string, ConnectedInstance>();
  const ids = new Set<string>();
  for (const entry of lists.flat()) {
    if (valid(entry) && !byOrigin.has(entry.origin) && !ids.has(entry.id)) {
      byOrigin.set(entry.origin, { origin: entry.origin, id: entry.id });
      ids.add(entry.id);
    }
  }
  return [...byOrigin.values()];
}

instances = instanceChoices(read());
const snapshot = () => instances;
const notify = () => listeners.forEach((listener) => listener());

export function rememberConnectedInstance(instance: ConnectedInstance) {
  if (!valid(instance)) return;
  instances = instanceChoices([instance], read(), instances);
  try {
    localStorage.setItem(key, JSON.stringify(instances));
  } catch {
    // The switcher still works for this tab when persistent storage is unavailable.
  }
  notify();
}

function subscribe(listener: () => void) {
  const changed = (event: StorageEvent) => {
    if (event.key === key || event.key === null) {
      instances = instanceChoices(read());
      listener();
    }
  };
  listeners.add(listener);
  window.addEventListener("storage", changed);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", changed);
  };
}

export function useConnectedInstances() {
  return useSyncExternalStore(subscribe, snapshot);
}
