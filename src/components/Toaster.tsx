import { useEffect, useRef, useState } from "react";
import { AlertCircle, Check, Info, X } from "lucide-react";
import { dismissToast, subscribeToasts, type Toast } from "../toast";

const icons = {
  error: <AlertCircle size={15} strokeWidth={2.5} />,
  success: <Check size={14} strokeWidth={3} />,
  info: <Info size={15} strokeWidth={2.5} />,
};

/** Toasts stack in the bottom-right corner, newest at the bottom. */
export function Toaster() {
  const [list, setList] = useState<Toast[]>([]);
  // Toasts that have gone stay a moment longer to animate out.
  const [leaving, setLeaving] = useState<Toast[]>([]);
  const shown = useRef<Toast[]>([]);
  useEffect(
    () =>
      subscribeToasts((next) => {
        const gone = shown.current.filter(
          (t) => !next.some((n) => n.id === t.id || n.message === t.message),
        );
        shown.current = next;
        setList(next);
        if (gone.length) {
          setLeaving((l) => [...l, ...gone]);
          setTimeout(
            () =>
              setLeaving((l) => l.filter((t) => !gone.some((g) => g.id === t.id))),
            220,
          );
        }
      }),
    [],
  );
  const all = [...leaving, ...list];
  return (
    <div className="toaster" aria-live="polite">
      {all.map((t) => (
        <ToastItem
          key={t.message + t.tone}
          toast={t}
          leaving={leaving.includes(t)}
        />
      ))}
    </div>
  );
}

function ToastItem({ toast, leaving }: { toast: Toast; leaving: boolean }) {
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (leaving || paused || !toast.duration) return;
    const t = setTimeout(() => dismissToast(toast.id), toast.duration);
    return () => clearTimeout(t);
  }, [toast.id, paused, leaving]);
  return (
    <div
      className={`toast is-${toast.tone} ${leaving ? "is-leaving" : ""}`}
      role={toast.tone === "error" ? "alert" : "status"}
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={() => setPaused(false)}
    >
      <span className="toast-icon" aria-hidden="true">
        {icons[toast.tone]}
      </span>
      <span className="toast-text">{toast.message}</span>
      {toast.action && (
        <button
          className="toast-action"
          onClick={() => {
            toast.action?.run();
            dismissToast(toast.id, true);
          }}
        >
          {toast.action.label}
        </button>
      )}
      <button
        className="toast-close"
        aria-label="Dismiss"
        onClick={() => dismissToast(toast.id)}
      >
        <X size={15} />
      </button>
    </div>
  );
}
