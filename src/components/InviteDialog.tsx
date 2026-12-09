import { useState } from "react";
import {
  Check,
  ChevronDown,
  Copy,
  Link2,
  Lock,
  Settings,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { Modal } from "../App";
import type { CanvasActions, CanvasState } from "../domain";

const ROLES = [
  { value: "member", label: "Member" },
  { value: "admin", label: "Admin" },
] as const;

function initial(name: string) {
  return (name.trim()[0] || "?").toUpperCase();
}

function expiresIn(at: number) {
  const left = at - Date.now();
  if (left <= 0) return "expired";
  const days = Math.round(left / 86_400_000);
  if (days >= 1) return `${days} ${days === 1 ? "day" : "days"} left`;
  const hours = Math.max(1, Math.round(left / 3_600_000));
  return `${hours} ${hours === 1 ? "hour" : "hours"} left`;
}

/**
 * "Invite someone" from the workspace overview. In a team workspace it makes
 * a named, single-use workspace invitation link. In the personal workspace
 * it first offers to start a team workspace, then carries on to the invite.
 */
export function InviteDialog({
  state,
  actions,
  close,
  manage,
}: {
  state: CanvasState;
  actions: CanvasActions;
  close(): void;
  manage(): void;
}) {
  const [name, setName] = useState("");
  const [role, setRole] = useState("member");
  const [days, setDays] = useState(7);
  const [link, setLink] = useState("");
  const [copied, setCopied] = useState(false);
  const [workspaceName, setWorkspaceName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const workspace = state.workspaces.find(
    (w) => w.id === state.selectedWorkspaceId,
  );
  const me = state.members.find(
    (m) => m.workspaceId === workspace?.id && m.identity === state.identity,
  );
  const canInvite =
    !!workspace &&
    (workspace.ownerId === state.identity ||
      me?.role === "admin" ||
      me?.role === "owner");
  const members = state.members.filter((m) => m.workspaceId === workspace?.id);
  const pending = state.workspaceInvitations.filter(
    (i) => i.workspaceId === workspace?.id && !i.redeemed && !i.revoked,
  );
  const run = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (!workspace)
    return (
      <Modal
        title="Invite someone"
        className="share-modal invite-modal"
        onClose={busy ? undefined : close}
      >
        <p className="share-lede">
          Your personal workspace is just for you. Start a team workspace to
          invite people and share boards with them.
        </p>
        <form
          className="invite-start"
          onSubmit={(e) => {
            e.preventDefault();
            if (!workspaceName.trim()) return;
            void run(() => actions.createWorkspace(workspaceName.trim()));
          }}
        >
          <span className="share-invite-icon" aria-hidden="true">
            <Users size={18} />
          </span>
          <input
            autoFocus
            aria-label="Team workspace name"
            placeholder="Name your team workspace"
            maxLength={100}
            value={workspaceName}
            onChange={(e) => setWorkspaceName(e.target.value)}
          />
          <button
            className="workspace-create-confirm"
            aria-label="Create team workspace"
            title="Create team workspace"
            aria-busy={busy}
            disabled={busy || !workspaceName.trim()}
          >
            <Check size={16} strokeWidth={2.4} />
          </button>
        </form>
        {error && (
          <p className="inline-error" role="alert">
            {error}
          </p>
        )}
        <footer className="modal-footer share-footer">
          <span className="share-footnote">
            <Lock size={14} aria-hidden="true" />
            Your personal boards stay private
          </span>
          <button className="button" onClick={close}>
            Cancel
          </button>
        </footer>
      </Modal>
    );

  return (
    <Modal
      title={`Invite to ${workspace.name}`}
      className="share-modal invite-modal"
      onClose={busy ? undefined : close}
    >
      <p className="share-lede">
        Teammates can open the boards shared with the workspace. Each link works
        once, for the person you name.
      </p>
      {canInvite ? (
        <form
          className="share-invite"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            void run(async () => {
              setLink(
                await actions.createWorkspaceInvite(
                  workspace.id,
                  name.trim(),
                  "",
                  role,
                  days,
                ),
              );
              setCopied(false);
              setName("");
            });
          }}
        >
          <span className="share-invite-icon" aria-hidden="true">
            <UserPlus size={18} />
          </span>
          <input
            autoFocus
            className="share-invite-who"
            aria-label="Who are you inviting?"
            placeholder="Who are you inviting?"
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <span className="share-select">
            <select
              aria-label="Workspace role"
              value={role}
              onChange={(e) => setRole(e.target.value)}
            >
              {ROLES.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
            <ChevronDown size={14} aria-hidden="true" />
          </span>
          <span className="share-select">
            <select
              aria-label="Link expiry"
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
            >
              <option value={1}>1 day</option>
              <option value={7}>7 days</option>
              <option value={30}>30 days</option>
            </select>
            <ChevronDown size={14} aria-hidden="true" />
          </span>
          <button
            className="button primary share-invite-go"
            disabled={busy || !name.trim()}
          >
            Create link
          </button>
        </form>
      ) : (
        <p className="invite-note">
          Only workspace admins can invite people. Ask an admin to send you a
          link for your teammate.
        </p>
      )}
      {link && (
        <div className="share-link-field invite-result">
          <Link2 size={15} aria-hidden="true" />
          <input
            aria-label="Invitation link"
            readOnly
            value={link}
            onFocus={(e) => e.currentTarget.select()}
          />
          <button
            className={`share-copy ${copied ? "is-copied" : ""}`}
            aria-label={copied ? "Copied" : "Copy link"}
            title={copied ? "Copied" : "Copy link"}
            onClick={() =>
              void run(async () => {
                await navigator.clipboard.writeText(link);
                setCopied(true);
              })
            }
          >
            {copied ? <Check size={16} /> : <Copy size={16} />}
          </button>
        </div>
      )}
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      <div className="share-section-head">
        <span>In this workspace</span>
        <small>
          {members.length} {members.length === 1 ? "person" : "people"}
        </small>
      </div>
      <ul className="share-people">
        {members.map((m) => (
          <li className="share-person" key={m.id}>
            <span
              className={`avatar ${m.identity === state.identity ? "you" : ""}`}
            >
              {initial(m.name || "?")}
            </span>
            <span className="share-person-name">
              <b>{m.name || "Unnamed member"}</b>
              {m.identity === state.identity && <small>You</small>}
            </span>
            <span className="share-role-tag">
              {m.role === "owner"
                ? "Owner"
                : m.role === "admin"
                  ? "Admin"
                  : "Member"}
            </span>
          </li>
        ))}
        {pending.map((i) => (
          <li className="share-person is-pending" key={i.id}>
            <span className="avatar">{initial(i.name)}</span>
            <span className="share-person-name">
              <b>{i.name}</b>
              <small>Invited · {expiresIn(i.expiresAt)}</small>
            </span>
            <span className="share-role-tag">
              {i.role === "admin" ? "Admin" : "Member"}
            </span>
            {canInvite && (
              <button
                className="share-remove"
                aria-label={`Cancel the invitation for ${i.name}`}
                title="Cancel invitation"
                onClick={() =>
                  void run(() => actions.revokeWorkspaceInvite(i.id))
                }
              >
                <X size={15} />
              </button>
            )}
          </li>
        ))}
      </ul>
      <footer className="modal-footer share-footer">
        <button className="share-footnote invite-manage" onClick={manage}>
          <Settings size={14} aria-hidden="true" />
          Workspace settings
        </button>
        <button className="button primary" onClick={close}>
          Done
        </button>
      </footer>
    </Modal>
  );
}
