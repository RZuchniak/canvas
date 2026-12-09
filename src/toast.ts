import { useEffect } from "react";

export type ToastTone = "error" | "success" | "info";
export type Toast = {
  id: number;
  tone: ToastTone;
  message: string;
  action?: { label: string; run(): void };
  duration: number;
  onClose?: () => void;
};
type Input = Partial<Omit<Toast, "id" | "message">> & { message: string };

let next = 1;
let toasts: Toast[] = [];
const listeners = new Set<(list: Toast[]) => void>();
const emit = () => listeners.forEach((fn) => fn(toasts));

/** Show a toast in the bottom-right corner. Returns its id. */
export function toast(input: Input | string): number {
  const t = typeof input === "string" ? { message: input } : input;
  const tone = t.tone || "info";
  // The same message again restarts the one already showing.
  const same = toasts.find((x) => x.message === t.message && x.tone === tone);
  if (same) {
    const fresh = { ...same, ...t, tone, id: next++ };
    toasts = toasts.map((x) => (x === same ? fresh : x));
    emit();
    return fresh.id;
  }
  const item: Toast = {
    duration: tone === "error" ? 8000 : 4500,
    ...t,
    tone,
    id: next++,
  };
  toasts = [...toasts, item].slice(-4);
  emit();
  return item.id;
}
toast.error = (message: string, rest?: Omit<Input, "message" | "tone">) =>
  toast({ ...rest, message, tone: "error" });
toast.success = (message: string, rest?: Omit<Input, "message" | "tone">) =>
  toast({ ...rest, message, tone: "success" });

/** Remove a toast. `silent` skips its onClose, for when the caller cleared it. */
export function dismissToast(id: number, silent = false) {
  const item = toasts.find((x) => x.id === id);
  if (!item) return;
  toasts = toasts.filter((x) => x.id !== id);
  emit();
  if (!silent) item.onClose?.();
}

export function subscribeToasts(fn: (list: Toast[]) => void) {
  listeners.add(fn);
  fn(toasts);
  return () => {
    listeners.delete(fn);
  };
}

/** Show `message` as a toast while it is set; `clear` runs when the toast goes. */
export function useMessageToast(
  message: string | undefined,
  clear: () => void,
  tone: ToastTone = "error",
) {
  useEffect(() => {
    if (!message) return;
    const id = toast({ message, tone, onClose: clear });
    return () => dismissToast(id, true);
  }, [message]);
}
