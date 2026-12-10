import { useState } from "react";
import {
  Check,
  Copy,
  LogIn,
  LogOut,
  RefreshCw,
  Unplug,
  Users,
  Wallet,
} from "lucide-react";
import { Modal, initial } from "../App";
import type { CanvasActions, CanvasState } from "../domain";
import { ConnectForm } from "./ConnectionDialogs";
import { instanceOrigin } from "../instances";

function host(endpoint: string) {
  try {
    return new URL(endpoint).host || endpoint;
  } catch {
    return endpoint;
  }
}

// Profile and settings: who you are on this server, what you have here, and
// the connection, in one place.
export function ProfileDialog({
  state,
  actions,
  onGuide,
  onWorkspaces,
  onAccount,
  onClose,
}: {
  state: CanvasState;
  actions: CanvasActions;
  onGuide(): void;
  onWorkspaces?: () => void;
  onAccount?: () => void;
  onClose(): void;
}) {
  const [name, setName] = useState(state.displayName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);
  const [changingServer, setChangingServer] = useState(false);
  const online = state.status === "online";
  const run = async (fn: () => Promise<void>) => {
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
  const live = state.boards.filter((b) => !b.archived);
  const stats = [
    {
      value: live.filter((b) => b.role === "owner").length,
      label: "Boards you own",
    },
    {
      value: live.filter((b) => b.role !== "owner").length,
      label: "Shared with you",
    },
    {
      value: live.filter((b) => b.favorite).length,
      label: "Starred",
    },
    {
      value: state.workspaces.length,
      label: state.workspaces.length === 1 ? "Workspace" : "Workspaces",
    },
  ];
  const statusText = online
    ? "Connected"
    : state.status === "connecting"
      ? "Reconnecting…"
      : state.status === "offline"
        ? "Offline"
        : "Connection problem";
  const dirty = name.trim() !== state.displayName && !!name.trim();
  return (
    <Modal
      title="Profile and settings"
      className="profile-modal"
      onClose={busy ? undefined : onClose}
    >
      <form
        className="profile-hero"
        onSubmit={(e) => {
          e.preventDefault();
          if (!dirty) return;
          void run(async () => {
            await actions.setName(name.trim());
            setSaved(true);
            setTimeout(() => setSaved(false), 1600);
          });
        }}
      >
        <span className="profile-avatar" aria-hidden="true">
          {initial(name || state.displayName)}
          <i className={`status-dot ${state.status}`} />
        </span>
        <div className="profile-who">
          <label className="visually-hidden" htmlFor="profile-name">
            Your name
          </label>
          <input
            id="profile-name"
            className="profile-name-input"
            maxLength={80}
            autoComplete="name"
            value={name}
            placeholder="Your name"
            onChange={(e) => setName(e.target.value)}
          />
          <span className="profile-sub">
            Teammates see this name on boards and comments.
          </span>
        </div>
        <button
          className={`button ${dirty ? "primary" : ""} profile-save`}
          disabled={busy || (!dirty && !saved)}
        >
          {saved ? (
            <>
              <Check size={15} /> Saved
            </>
          ) : (
            "Save"
          )}
        </button>
      </form>

      <div className="profile-stats">
        {stats.map((s) => (
          <div className="profile-stat" key={s.label}>
            <strong>{s.value}</strong>
            <span>{s.label}</span>
          </div>
        ))}
      </div>

      <section className="profile-section">
        <h3>Server</h3>
        <dl className="profile-facts">
          <div>
            <dt>Address</dt>
            <dd>
              <span className="profile-server">
                {state.instance?.origin
                  ? host(state.instance.origin)
                  : host(state.endpoint) || "No server"}
              </span>
              <span className="profile-status">
                <i className={`status-dot ${state.status}`} />
                {statusText}
              </span>
            </dd>
          </div>
          {state.database && (
            <div>
              <dt>Database</dt>
              <dd>
                <code className="profile-identity" title={state.database}>
                  {state.database}
                </code>
              </dd>
            </div>
          )}
          <div>
            <dt>Changes</dt>
            <dd>
              {state.pendingCount
                ? `${state.pendingCount} waiting to sync`
                : "All synced"}
            </dd>
          </div>
          <div>
            <dt>Access</dt>
            <dd>
              {state.admission?.admin
                ? "Server admin"
                : state.admission?.inviteOnly
                  ? "Invited member"
                  : "Member"}
              {state.organizationMember && " · Organization member"}
            </dd>
          </div>
          {state.identity && (
            <div>
              <dt>Your identity</dt>
              <dd>
                <code className="profile-identity" title={state.identity}>
                  {state.identity}
                </code>
                <button
                  className="icon-button"
                  aria-label={copied ? "Copied" : "Copy your identity"}
                  data-tip={copied ? "Copied" : "Copy"}
                  onClick={() => {
                    void navigator.clipboard
                      ?.writeText(state.identity)
                      .then(() => {
                        setCopied(true);
                        setTimeout(() => setCopied(false), 1400);
                      });
                  }}
                >
                  {copied ? <Check size={15} /> : <Copy size={15} />}
                </button>
              </dd>
            </div>
          )}
        </dl>
        <div className="profile-actions">
          {!online && state.status !== "connecting" && (
            <button
              className="button"
              disabled={busy}
              onClick={() => void run(actions.reconnect)}
            >
              <RefreshCw size={15} />
              Reconnect
            </button>
          )}
          <button
            className="button"
            onClick={() =>
              state.invitationEntry
                ? onGuide()
                : setChangingServer(!changingServer)
            }
            aria-expanded={state.invitationEntry ? undefined : changingServer}
          >
            {state.invitationEntry
              ? "Join with an invitation"
              : changingServer
                ? "Keep this server"
                : "Switch server"}
          </button>
          {online && (
            <button
              className="button danger-soft"
              onClick={() => {
                actions.disconnect();
                onClose();
              }}
            >
              <Unplug size={15} />
              Disconnect
            </button>
          )}
        </div>
        {changingServer && !state.invitationEntry && (
          <div className="profile-switch">
            <ConnectForm
              state={state}
              busy={busy}
              showAddress
              onGuide={onGuide}
              connectInstance={(address) =>
                void run(async () => {
                  await actions.connectInstance(instanceOrigin(address));
                  setChangingServer(false);
                })
              }
              connectEndpoint={(endpoint, database, token) =>
                void run(async () => {
                  await actions.connect(endpoint, database, token);
                  setChangingServer(false);
                })
              }
            />
          </div>
        )}
      </section>

      {onWorkspaces && (
        <section className="profile-section">
          <h3>Workspaces</h3>
          <div className="profile-links">
            <button className="profile-link" onClick={onWorkspaces}>
              <Users size={17} />
              <span>
                Workspaces and members
                <small>Team workspaces, invitations and server settings</small>
              </span>
            </button>
          </div>
        </section>
      )}

      {(state.authEnabled || onAccount) && (
        <section className="profile-section">
          <h3>Account</h3>
          <div className="profile-links">
            {state.authEnabled && (
              <button
                className="profile-link"
                disabled={busy}
                onClick={() => void run(actions.signIn)}
              >
                <LogIn size={17} />
                <span>
                  Sign in with your team account
                  <small>Use your company login on this server</small>
                </span>
              </button>
            )}
            {onAccount && (
              <button className="profile-link" onClick={onAccount}>
                <Wallet size={17} />
                <span>
                  Canvas account
                  <small>Saved servers and AI credits</small>
                </span>
              </button>
            )}
            {state.authEnabled && (
              <button
                className="profile-link danger-text"
                disabled={busy}
                onClick={actions.signOut}
              >
                <LogOut size={17} />
                <span>
                  Sign out of this identity
                  <small>You can sign back in at any time</small>
                </span>
              </button>
            )}
          </div>
        </section>
      )}

      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  );
}
