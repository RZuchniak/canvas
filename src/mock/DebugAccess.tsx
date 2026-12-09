// Preview-only switch for the dashboard's sign-up gate: what someone sees
// with full access, before redeeming an invitation, with an organization
// view-only link, or with a disabled account. App loads this only when the
// app is built with `--mode mock`.
import { useEffect, useState, useSyncExternalStore } from "react";
import { ChevronDown, ShieldCheck } from "lucide-react";
import { debugAccess, type AccessPreview } from "./store";
import "./debug-peer.css";

const OPEN_KEY = "canvas.mock.debug-access.open";
const OPTIONS: { id: AccessPreview; label: string; hint: string }[] = [
  { id: "member", label: "Full access", hint: "Can create boards" },
  { id: "invite", label: "Needs an invitation", hint: "Invite-only server" },
  {
    id: "organization",
    label: "Organization viewer",
    hint: "View access only",
  },
  {
    id: "disabled",
    label: "Account disabled",
    hint: "Blocked by the operator",
  },
];

export default function DebugAccess() {
  const current = useSyncExternalStore(debugAccess.subscribe, debugAccess.get);
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(OPEN_KEY) === "1";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(OPEN_KEY, open ? "1" : "0");
    } catch {
      /* memory only */
    }
  }, [open]);
  const chosen = OPTIONS.find((o) => o.id === current) ?? OPTIONS[0];
  if (!open)
    return (
      <button
        className="debug-peer-pill debug-access-pill"
        onClick={() => setOpen(true)}
      >
        <ShieldCheck size={15} />
        Access: {chosen.label}
      </button>
    );
  return (
    <section className="debug-peer debug-access" aria-label="Access preview">
      <header>
        <ShieldCheck size={16} />
        <strong>Access preview</strong>
        <span className="debug-peer-tag">Preview only</span>
        <button
          className="debug-peer-close"
          aria-label="Hide access preview"
          onClick={() => setOpen(false)}
        >
          <ChevronDown size={16} />
        </button>
      </header>
      <div className="debug-access-options" role="radiogroup">
        {OPTIONS.map((o) => (
          <button
            key={o.id}
            role="radio"
            aria-checked={current === o.id}
            className={current === o.id ? "is-on" : ""}
            onClick={() => debugAccess.set(o.id)}
          >
            <span className="debug-access-dot" aria-hidden="true" />
            <span>
              <b>{o.label}</b>
              <small>{o.hint}</small>
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
