import { Popover } from "./Popover";
import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Plus, Settings2, UserPlus } from "lucide-react";
import type { CanvasActions, CanvasState } from "../domain";

function hash(seed: string) {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
/** A small seeded pattern: a soft two-tone gradient with a few shapes. */
export function WorkspaceAvatar({ name, id }: { name: string; id: string }) {
  const seed = hash(id || `home:${name}`);
  let n = seed;
  const next = () => {
    n = Math.imul(n ^ (n >>> 15), 2246822507) >>> 0;
    n = Math.imul(n ^ (n >>> 13), 3266489909) >>> 0;
    return ((n ^= n >>> 16) >>> 0) / 4294967296;
  };
  const hue = Math.floor(next() * 360);
  const hue2 = (hue + 40 + Math.floor(next() * 80)) % 360;
  const gid = `wa${seed.toString(36)}`;
  const layout = Math.floor(next() * 3);
  const shapes =
    layout === 0 ? (
      <>
        <circle
          cx={6 + next() * 8}
          cy={6 + next() * 8}
          r={7 + next() * 3}
          fill="#fff"
          opacity="0.32"
        />
        <circle
          cx={16 + next() * 6}
          cy={16 + next() * 6}
          r={4 + next() * 3}
          fill="#fff"
          opacity="0.55"
        />
      </>
    ) : layout === 1 ? (
      <>
        <rect
          x={-4}
          y={8 + next() * 6}
          width={34}
          height={6}
          rx={3}
          fill="#fff"
          opacity="0.3"
          transform={`rotate(${-30 + next() * 60} 13 13)`}
        />
        <circle
          cx={8 + next() * 10}
          cy={7 + next() * 6}
          r={3.5}
          fill="#fff"
          opacity="0.6"
        />
      </>
    ) : (
      <>
        <path
          d={`M0 ${16 + next() * 6} Q 13 ${6 + next() * 8} 26 ${14 + next() * 8} V26 H0Z`}
          fill="#fff"
          opacity="0.35"
        />
        <rect
          x={5 + next() * 10}
          y={4 + next() * 5}
          width={7}
          height={7}
          rx={2.2}
          fill="#fff"
          opacity="0.55"
          transform={`rotate(${next() * 45} 13 9)`}
        />
      </>
    );
  return (
    <span className="workspace-avatar" aria-hidden="true" title={name}>
      <svg viewBox="0 0 26 26" width="100%" height="100%">
        <defs>
          <linearGradient id={gid} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor={`hsl(${hue} 70% 62%)`} />
            <stop offset="1" stopColor={`hsl(${hue2} 65% 52%)`} />
          </linearGradient>
        </defs>
        <rect width="26" height="26" fill={`url(#${gid})`} />
        <g opacity="0.6">{shapes}</g>
        {/* The canvas mark: three falling bars, tilted like the logo. */}
        <g transform="rotate(-12 13 13)" fill="#fff">
          <rect x="6.9" y="6.6" width="3.3" height="12.8" rx="1.2" />
          <rect
            x="11.35"
            y="8.1"
            width="3.3"
            height="9.8"
            rx="1.2"
            opacity="0.92"
          />
          <rect
            x="15.8"
            y="9.9"
            width="3.3"
            height="6.2"
            rx="1.2"
            opacity="0.84"
          />
        </g>
      </svg>
    </span>
  );
}

// The sidebar's workspace picker: a dropdown of the workspaces this person
// belongs to, with room to make a new one and a link to the fuller settings.
export function WorkspaceSwitcher({
  state,
  actions,
  onManage,
  onSwitched,
  createRequest = 0,
}: {
  state: CanvasState;
  actions: CanvasActions;
  onManage(): void;
  onSwitched(): void;
  /** Bumped from elsewhere to open the menu at "New workspace". */
  createRequest?: number;
}) {
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    if (!createRequest) return;
    setOpen(true);
    setCreating(true);
  }, [createRequest]);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const homeName = state.organizationMember
    ? "Organization boards"
    : "My server boards";
  const options = [
    {
      id: "",
      seed: `home:${state.identity}`,
      name: homeName,
      hint: state.organizationMember
        ? "Shared across your organization"
        : "Your own boards",
    },
    ...state.workspaces.map((w) => {
      const count =
        state.members.filter((m) => m.workspaceId === w.id).length || 1;
      return {
        id: w.id,
        seed: w.id,
        name: w.name,
        hint: count === 1 ? "1 member" : `${count} members`,
      };
    }),
  ];
  const current =
    options.find((o) => o.id === state.selectedWorkspaceId) ?? options[0];
  useEffect(() => {
    if (!open) {
      setCreating(false);
      setName("");
      setError("");
    }
  }, [open]);
  const canCreate = state.status === "online" && !!state.admission?.admitted;
  return (
    <div className="workspace-menu" ref={wrap}>
      <button
        ref={trigger}
        className="workspace-switch"
        aria-label={`Team workspaces: ${current.name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <WorkspaceAvatar name={current.name} id={current.seed} />
        <span>
          {current.name}
          <small>{current.id ? "Team workspace" : current.hint}</small>
        </span>
        <ChevronDown size={15} />
      </button>
      {
        <Popover
          open={open}
          anchor={trigger.current}
          align="start"
          width={trigger.current?.offsetWidth}
          className="workspace-dropdown"
          onClose={() => setOpen(false)}
        >
          {options.length > 1 && (
            <div className="dropdown-label">Switch to</div>
          )}
          {options
            .filter((o) => o.id !== current.id)
            .map((o) => (
              <button
                key={o.id || "home"}
                role="menuitem"
                className="workspace-option"
                onClick={() => {
                  actions.selectWorkspace(o.id);
                  setOpen(false);
                  onSwitched();
                }}
              >
                <WorkspaceAvatar name={o.name} id={o.seed} />
                <span>
                  {o.name}
                  <small>{o.hint}</small>
                </span>
              </button>
            ))}
          {options.length > 1 && <div className="dropdown-divider" />}
          {creating ? (
            <form
              className="workspace-create"
              onSubmit={(e) => {
                e.preventDefault();
                if (!name.trim()) return;
                setBusy(true);
                setError("");
                actions
                  .createWorkspace(name.trim())
                  .then(() => setOpen(false))
                  .catch((err) =>
                    setError(err instanceof Error ? err.message : String(err)),
                  )
                  .finally(() => setBusy(false));
              }}
            >
              <input
                autoFocus
                aria-label="Workspace name"
                placeholder="Workspace name"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <button
                className="workspace-create-confirm"
                aria-label="Create workspace"
                title="Create workspace"
                aria-busy={busy}
                disabled={busy || !name.trim()}
              >
                <Check size={16} strokeWidth={2.4} />
              </button>
              {error && <p className="inline-error">{error}</p>}
            </form>
          ) : (
            <button
              role="menuitem"
              disabled={!canCreate}
              onClick={() => setCreating(true)}
            >
              <Plus size={16} />
              New workspace
            </button>
          )}
          <button
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onManage();
            }}
          >
            <UserPlus size={16} />
            Join with an invitation
          </button>
          <button
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onManage();
            }}
          >
            <Settings2 size={16} />
            Members and settings
          </button>
        </Popover>
      }
    </div>
  );
}
