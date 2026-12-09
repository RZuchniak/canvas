import { useState } from "react";
import {
  AlertTriangle,
  Building2,
  Check,
  ChevronDown,
  Copy,
  Crown,
  KeyRound,
  Link2,
  LogIn,
  RotateCcw,
  Gauge,
  ShieldAlert,
  Settings2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { Modal } from "../App";
import type { CanvasActions, CanvasState } from "../domain";
import { ServerLimits } from "./OperatorPanel";
import { SecurityInbox } from "./SecurityInbox";
import { parseInstanceInvite } from "../instances";
import { collaboratorColor } from "../collab-colors";

type Tab = "members" | "invites" | "general" | "join" | "limits" | "reports";

const initial = (name: string) => (name.trim()[0] || "?").toUpperCase();
const roleName = (role: string) =>
  role === "owner" ? "Owner" : role === "admin" ? "Admin" : "Member";
function expiresIn(at: number) {
  const left = at - Date.now();
  if (left <= 0) return "expired";
  const days = Math.round(left / 86_400_000);
  if (days >= 1) return `${days} ${days === 1 ? "day" : "days"} left`;
  const hours = Math.max(1, Math.round(left / 3_600_000));
  return `${hours} ${hours === 1 ? "hour" : "hours"} left`;
}

/**
 * Workspace settings: who is in the workspace and what they can do, the
 * links that let new people in, and the workspace's name and ownership.
 * Instance operators also get the server's resource controls.
 */
export function WorkspaceDialog({
  state,
  actions,
  close,
}: {
  state: CanvasState;
  actions: CanvasActions;
  close(): void;
}) {
  const workspace = state.workspaces.find(
    (w) => w.id === state.selectedWorkspaceId,
  );
  const owner = !!workspace && workspace.ownerId === state.identity;
  const admin =
    owner ||
    state.members.some(
      (m) =>
        m.workspaceId === workspace?.id &&
        m.identity === state.identity &&
        (m.role === "admin" || m.role === "owner"),
    );
  const operator = !!state.admission?.admin;
  const tabs: {
    id: Tab;
    label: string;
    icon: React.ReactNode;
    blurb: string;
  }[] = [
    ...(workspace
      ? ([
          {
            id: "members",
            label: "Members",
            icon: <Users size={16} />,
            blurb:
              "Everyone here can see the boards shared with the workspace.",
          },
          {
            id: "invites",
            label: "Invitations",
            icon: <Link2 size={16} />,
            blurb:
              "Links that let someone join, each with its own role and expiry.",
          },
          {
            id: "general",
            label: "General",
            icon: <Settings2 size={16} />,
            blurb:
              "The workspace name, boards left without an owner, and who owns it.",
          },
        ] as const)
      : []),
    {
      id: "join",
      label: "Join a workspace",
      icon: <LogIn size={16} />,
      blurb: workspace
        ? "Paste an invitation an admin sent you to join another workspace."
        : "You're in your personal workspace, which is just for you. Paste an invitation from an admin to join a team.",
    },
    ...(operator
      ? ([
          {
            id: "limits",
            label: "Server limits",
            icon: <Gauge size={16} />,
            blurb:
              "What this server stores, and the caps that apply to everyone on it.",
          },
          {
            id: "reports",
            label: "Security reports",
            icon: <ShieldAlert size={16} />,
            blurb: "Private reports sent through this server's reporting form.",
          },
        ] as const)
      : []),
  ];
  const [tab, setTab] = useState<Tab>(tabs[0].id);
  const current = tabs.find((t) => t.id === tab) ?? tabs[0];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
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

  const blocked = state.admission && !state.admission.admitted;
  const people = workspace
    ? state.members.filter((m) => m.workspaceId === workspace.id).length
    : 0;
  const select = (id: Tab) => {
    setTab(id);
    setError("");
  };
  return (
    <Modal
      title={workspace ? workspace.name : "Workspaces"}
      onClose={busy ? undefined : close}
      className={`ws-modal${tabs.length > 1 ? " has-nav" : ""}`}
    >
      <div className="ws-layout">
        {tabs.length > 1 && (
          <nav
            className="ws-nav"
            role="tablist"
            aria-orientation="vertical"
            aria-label="Settings sections"
          >
            {tabs.map((t, i) => (
              <button
                key={t.id}
                role="tab"
                aria-selected={tab === t.id}
                className={`${tab === t.id ? "is-active" : ""}${
                  operator && t.id === "limits" && i > 0 ? " has-divider" : ""
                }`}
                onClick={() => select(t.id)}
              >
                {t.icon}
                <span>{t.label}</span>
              </button>
            ))}
            {workspace && (
              <p className="ws-nav-foot">
                {people} {people === 1 ? "person" : "people"} in this workspace
              </p>
            )}
          </nav>
        )}
        <div className="ws-pane" key={tab}>
          <p className="ws-blurb">{current.blurb}</p>
          {blocked && (
            <p className="ws-notice" role="status">
              <AlertTriangle size={16} aria-hidden="true" />
              {state.admission!.blocked
                ? "Your account is disabled. Contact whoever runs this server."
                : "This server is invitation only. Paste the workspace invitation you were sent to join."}
            </p>
          )}
          <div className="ws-body">
            {workspace && tab === "members" && (
              <Members
                state={state}
                actions={actions}
                workspaceId={workspace.id}
                ownerId={workspace.ownerId}
                admin={admin}
                busy={busy}
                run={run}
                invite={() => select("invites")}
              />
            )}
            {workspace && tab === "invites" && (
              <Invitations
                state={state}
                actions={actions}
                workspaceId={workspace.id}
                admin={admin}
                busy={busy}
                run={run}
              />
            )}
            {workspace && tab === "general" && (
              <General
                state={state}
                actions={actions}
                workspaceId={workspace.id}
                name={workspace.name}
                admin={admin}
                owner={owner}
                busy={busy}
                run={run}
              />
            )}
            {tab === "join" && (
              <JoinWorkspace
                actions={actions}
                busy={busy}
                run={run}
                close={close}
              />
            )}
            {tab === "limits" && operator && (
              <ServerLimits state={state} actions={actions} />
            )}
            {tab === "reports" && operator && (
              <SecurityInbox
                actions={actions}
                origin={state.instance?.origin || ""}
              />
            )}
          </div>
          {error && (
            <p className="ws-error" role="alert">
              {error}
            </p>
          )}
        </div>
      </div>
    </Modal>
  );
}

type Run = (fn: () => Promise<unknown>) => Promise<void>;

function Members({
  state,
  actions,
  workspaceId,
  ownerId,
  admin,
  busy,
  run,
  invite,
}: {
  state: CanvasState;
  actions: CanvasActions;
  workspaceId: string;
  ownerId: string;
  admin: boolean;
  busy: boolean;
  run: Run;
  invite(): void;
}) {
  const members = state.members.filter((m) => m.workspaceId === workspaceId);
  return (
    <>
      <div className="share-section-head">
        <span>People</span>
        {admin && (
          <button className="ws-link" onClick={invite}>
            <UserPlus size={14} aria-hidden="true" />
            Invite someone
          </button>
        )}
      </div>
      <ul className="share-people ws-people">
        {members.map((m) => {
          const you = m.identity === state.identity;
          const isOwner = m.identity === ownerId;
          return (
            <li className="share-person" key={m.id}>
              <span
                className={`avatar ${you ? "you" : ""}`}
                style={
                  you
                    ? undefined
                    : {
                        background: collaboratorColor(m.identity).stroke,
                        color: "#fff",
                      }
                }
              >
                {initial(m.name || "?")}
              </span>
              <span className="share-person-name" title={m.identity}>
                <b>{m.name || "Unnamed member"}</b>
                <small>{you ? "You" : m.identity.slice(0, 12)}</small>
              </span>
              {admin && !isOwner && !you ? (
                <>
                  <span className="share-select">
                    <select
                      aria-label={`Role for ${m.name}`}
                      disabled={busy}
                      value={m.role === "admin" ? "admin" : "member"}
                      onChange={(e) =>
                        void run(() =>
                          actions.setWorkspaceMember(
                            workspaceId,
                            m.identity,
                            e.target.value,
                          ),
                        )
                      }
                    >
                      <option value="member">Member</option>
                      <option value="admin">Admin</option>
                    </select>
                    <ChevronDown size={14} aria-hidden="true" />
                  </span>
                  <button
                    className="share-remove"
                    aria-label={`Remove ${m.name} from the workspace`}
                    title="Remove from workspace"
                    disabled={busy}
                    onClick={() =>
                      void run(() =>
                        actions.setWorkspaceMember(
                          workspaceId,
                          m.identity,
                          "removed",
                        ),
                      )
                    }
                  >
                    <X size={15} />
                  </button>
                </>
              ) : (
                <span className="share-role-tag">
                  {isOwner && <Crown size={12} aria-hidden="true" />}
                  {roleName(isOwner ? "owner" : m.role)}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {!admin && (
        <p className="ws-hint">
          Only admins can change roles or invite people.
        </p>
      )}
    </>
  );
}

function Invitations({
  state,
  actions,
  workspaceId,
  admin,
  busy,
  run,
}: {
  state: CanvasState;
  actions: CanvasActions;
  workspaceId: string;
  admin: boolean;
  busy: boolean;
  run: Run;
}) {
  const [name, setName] = useState("");
  const [role, setRole] = useState("member");
  const [days, setDays] = useState(7);
  const [account, setAccount] = useState("");
  const [lockToAccount, setLockToAccount] = useState(false);
  const [link, setLink] = useState("");
  const [copied, setCopied] = useState(false);
  const invites = state.workspaceInvitations
    .filter((i) => i.workspaceId === workspaceId)
    .sort(
      (a, b) =>
        Number(a.redeemed || a.revoked) - Number(b.redeemed || b.revoked),
    );
  return (
    <>
      {admin ? (
        <>
          <form
            className="share-invite"
            onSubmit={(e) => {
              e.preventDefault();
              if (!name.trim()) return;
              void run(async () => {
                setLink(
                  await actions.createWorkspaceInvite(
                    workspaceId,
                    name.trim(),
                    lockToAccount ? account.trim() : "",
                    role,
                    days,
                  ),
                );
                setCopied(false);
                setName("");
                setAccount("");
              });
            }}
          >
            <span className="share-invite-icon" aria-hidden="true">
              <UserPlus size={18} />
            </span>
            <input
              className="share-invite-who"
              aria-label="Who is this invitation for?"
              placeholder="Who is this for?"
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <span className="share-select">
              <select
                aria-label="Their role"
                value={role}
                onChange={(e) => setRole(e.target.value)}
              >
                <option value="member">Member</option>
                <option value="admin">Admin</option>
              </select>
              <ChevronDown size={14} aria-hidden="true" />
            </span>
            <span className="share-select">
              <select
                aria-label="Link lasts for"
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
              disabled={
                busy || !name.trim() || (lockToAccount && !account.trim())
              }
            >
              Create link
            </button>
          </form>
          <label className="ws-check">
            <input
              type="checkbox"
              checked={lockToAccount}
              onChange={(e) => setLockToAccount(e.target.checked)}
            />
            <span>
              <b>Only let one account use it</b>
              <small>
                Otherwise the first person who opens the link joins, so send it
                privately.
              </small>
            </span>
          </label>
          {lockToAccount && (
            <div className="ws-field-row">
              <KeyRound size={15} aria-hidden="true" />
              <input
                aria-label="Their account ID"
                placeholder="Paste their account ID"
                value={account}
                onChange={(e) => setAccount(e.target.value)}
              />
            </div>
          )}
          {link && (
            <div className="share-link-field ws-result">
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
        </>
      ) : (
        <p className="ws-hint">
          Only admins can invite people to this workspace.
        </p>
      )}
      <div className="share-section-head">
        <span>Invitations sent</span>
        <small>{invites.length || "None yet"}</small>
      </div>
      {invites.length ? (
        <ul className="share-people ws-people">
          {invites.map((i) => {
            const open = !i.redeemed && !i.revoked && i.expiresAt > Date.now();
            return (
              <li
                className={`share-person ${open ? "is-pending" : "is-closed"}`}
                key={i.id}
              >
                <span className="avatar">{initial(i.name)}</span>
                <span className="share-person-name">
                  <b>{i.name}</b>
                  <small>
                    {i.redeemed
                      ? "Joined"
                      : i.revoked
                        ? "Cancelled"
                        : expiresIn(i.expiresAt)}
                  </small>
                </span>
                <span className="share-role-tag">{roleName(i.role)}</span>
                {admin && open && (
                  <button
                    className="share-revoke"
                    disabled={busy}
                    onClick={() =>
                      void run(() => actions.revokeWorkspaceInvite(i.id))
                    }
                  >
                    Cancel
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="ws-empty">
          Links you create show up here until they're used or expire.
        </p>
      )}
    </>
  );
}

function General({
  state,
  actions,
  workspaceId,
  name,
  admin,
  owner,
  busy,
  run,
}: {
  state: CanvasState;
  actions: CanvasActions;
  workspaceId: string;
  name: string;
  admin: boolean;
  owner: boolean;
  busy: boolean;
  run: Run;
}) {
  const [draft, setDraft] = useState(name);
  const [heir, setHeir] = useState("");
  const others = state.members.filter(
    (m) => m.workspaceId === workspaceId && m.identity !== state.identity,
  );
  const orphans = state.orphanBoards.filter(
    (b) => b.workspaceId === workspaceId,
  );
  return (
    <>
      <section className="ws-card">
        <div className="ws-card-head">
          <span className="ws-card-icon" aria-hidden="true">
            <Building2 size={17} />
          </span>
          <div>
            <b>Workspace name</b>
            <small>Everyone in the workspace sees this name.</small>
          </div>
        </div>
        <form
          className="ws-inline"
          onSubmit={(e) => {
            e.preventDefault();
            if (!draft.trim() || draft.trim() === name) return;
            void run(() => actions.renameWorkspace(workspaceId, draft.trim()));
          }}
        >
          <input
            aria-label="Workspace name"
            value={draft}
            maxLength={100}
            disabled={!admin}
            onChange={(e) => setDraft(e.target.value)}
          />
          {admin && (
            <button
              className="button"
              disabled={busy || !draft.trim() || draft.trim() === name}
            >
              Save
            </button>
          )}
        </form>
      </section>
      {admin && orphans.length > 0 && (
        <section className="ws-card">
          <div className="ws-card-head">
            <span className="ws-card-icon is-warn" aria-hidden="true">
              <RotateCcw size={17} />
            </span>
            <div>
              <b>Boards without an owner</b>
              <small>
                Their owner left or their account was turned off. Take one over
                to keep it.
              </small>
            </div>
          </div>
          <ul className="ws-list">
            {orphans.map((b) => (
              <li key={b.id}>
                <span>{b.title}</span>
                <button
                  className="button"
                  disabled={busy}
                  onClick={() =>
                    void run(() =>
                      actions.recoverWorkspaceBoard(b.id, state.identity),
                    )
                  }
                >
                  Take over
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {owner && (
        <section className="ws-card is-danger">
          <div className="ws-card-head">
            <span className="ws-card-icon is-danger" aria-hidden="true">
              <Crown size={17} />
            </span>
            <div>
              <b>Hand over the workspace</b>
              <small>
                The new owner gets full control. You stay on as an admin.
              </small>
            </div>
          </div>
          <div className="ws-inline">
            <span className="share-select ws-wide-select">
              <select
                aria-label="New owner"
                value={heir}
                disabled={!others.length}
                onChange={(e) => setHeir(e.target.value)}
              >
                <option value="">
                  {others.length ? "Choose a member" : "Invite someone first"}
                </option>
                {others.map((m) => (
                  <option key={m.id} value={m.identity}>
                    {m.name || "Unnamed member"}
                  </option>
                ))}
              </select>
              <ChevronDown size={14} aria-hidden="true" />
            </span>
            <button
              className="button danger"
              disabled={busy || !heir}
              onClick={() =>
                void run(async () => {
                  await actions.transferWorkspaceOwnership(workspaceId, heir);
                  setHeir("");
                })
              }
            >
              Make owner
            </button>
          </div>
        </section>
      )}
    </>
  );
}

function JoinWorkspace({
  actions,
  busy,
  run,
  close,
}: {
  actions: CanvasActions;
  busy: boolean;
  run: Run;
  close(): void;
}) {
  const [link, setLink] = useState("");
  return (
    <section className="ws-join">
      <form
        className="share-invite ws-join-form"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            const url = new URL(link.trim(), location.origin);
            const invitation = parseInstanceInvite(url.hash);
            if (invitation) {
              if (invitation.kind !== "workspace")
                throw new Error(
                  "That's a board link. Open it in your browser to join the board.",
                );
              close();
              location.hash = url.hash;
              return;
            }
            await actions.redeemWorkspaceInvite(
              url.searchParams.get("workspaceInvite") || link.trim(),
            );
            setLink("");
          });
        }}
      >
        <span className="share-invite-icon" aria-hidden="true">
          <Link2 size={18} />
        </span>
        <input
          className="share-invite-who"
          aria-label="Invitation link"
          placeholder="Paste an invitation link or code"
          value={link}
          onChange={(e) => setLink(e.target.value)}
        />
        <button
          className="button primary share-invite-go"
          disabled={busy || !link.trim()}
        >
          Join
        </button>
      </form>
      <p className="ws-hint">
        Paste the whole link, or just the code from it. A link to a board opens
        that board instead.
      </p>
    </section>
  );
}
