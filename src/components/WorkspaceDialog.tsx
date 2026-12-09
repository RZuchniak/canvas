import { useState } from "react";
import { Modal } from "../App";
import type { CanvasActions, CanvasState } from "../domain";
import { OperatorPanel } from "./OperatorPanel";
import { parseInstanceInvite } from "../instances";

export function WorkspaceDialog({
  state,
  actions,
  close,
}: {
  state: CanvasState;
  actions: CanvasActions;
  close(): void;
}) {
  const [name, setName] = useState("");
  const [inviteName, setInviteName] = useState("");
  const [target, setTarget] = useState("");
  const [role, setRole] = useState("member");
  const [days, setDays] = useState(7);
  const [link, setLink] = useState("");
  const [redeem, setRedeem] = useState("");
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const workspace = state.workspaces.find(
    (w) => w.id === state.selectedWorkspaceId,
  );
  const admin = state.members.some(
    (m) =>
      m.workspaceId === workspace?.id &&
      m.identity === state.identity &&
      m.role === "admin",
  );
  const run = async (fn: () => Promise<unknown>) => {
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
  return (
    <Modal title="Workspaces and members" onClose={close}>
      <p className="muted">
        Boards are private until their owner shares them. Workspace
        administrators manage membership and can recover boards whose owner has
        left.
      </p>
      {state.admission && !state.admission.admitted && (
        <p role="status">
          {state.admission.blocked
            ? "Your account is disabled. Contact your instance operator."
            : "This instance requires an invitation. Sign in, then redeem your workspace invitation below."}
        </p>
      )}
      <label className="field">
        Workspace
        <select
          aria-label="Workspace"
          value={state.selectedWorkspaceId}
          onChange={(e) => {
            actions.selectWorkspace(e.target.value);
            setLink("");
          }}
        >
          <option value="">Personal and guest boards</option>
          {state.workspaces.map((w) => (
            <option value={w.id} key={w.id}>
              {w.name}
            </option>
          ))}
        </select>
      </label>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            const url = new URL(redeem, location.origin);
            const invitation = parseInstanceInvite(url.hash);
            if (invitation) {
              if (invitation.kind !== "workspace")
                throw new Error(
                  "This is a board link. Open it to join the board.",
                );
              close();
              location.hash = url.hash;
              return;
            }
            await actions.redeemWorkspaceInvite(
              url.searchParams.get("workspaceInvite") || redeem.trim(),
            );
            setRedeem("");
          });
        }}
      >
        <label className="field">
          Workspace invitation
          <input
            required
            value={redeem}
            onChange={(e) => setRedeem(e.target.value)}
            placeholder="Paste your invitation link or token"
          />
        </label>
        <button className="button" disabled={busy || !redeem.trim()}>
          Join workspace
        </button>
      </form>
      {state.admission?.admitted && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await actions.createWorkspace(name.trim());
              setName("");
            });
          }}
        >
          <label className="field">
            New workspace name
            <input
              required
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <button className="button" disabled={busy || !name.trim()}>
            Create workspace
          </button>
        </form>
      )}
      {workspace && (
        <>
          <h3>Members of {workspace.name}</h3>
          {state.members
            .filter((m) => m.workspaceId === workspace.id)
            .map((m) => (
              <div className="member-row" key={m.id}>
                <span className="member-name" title={m.identity}>
                  {m.name}
                  {m.identity === state.identity ? " (you)" : ""}
                </span>
                {admin && m.identity !== workspace.ownerId ? (
                  <>
                    <select
                      aria-label={`Workspace role for ${m.name}`}
                      disabled={busy}
                      value={m.role}
                      onChange={(e) =>
                        void run(() =>
                          actions.setWorkspaceMember(
                            workspace.id,
                            m.identity,
                            e.target.value,
                          ),
                        )
                      }
                    >
                      <option value="member">Member</option>
                      <option value="admin">Administrator</option>
                    </select>
                    <button
                      className="button"
                      disabled={busy}
                      onClick={() =>
                        void run(() =>
                          actions.setWorkspaceMember(
                            workspace.id,
                            m.identity,
                            "removed",
                          ),
                        )
                      }
                    >
                      Remove {m.name}
                    </button>
                  </>
                ) : (
                  <span>{m.role}</span>
                )}
              </div>
            ))}
          {admin && (
            <>
              {state.orphanBoards
                .filter((b) => b.workspaceId === workspace.id)
                .map((b) => (
                  <div className="member-row" key={b.id}>
                    <span>{b.title} · owner departed or disabled</span>
                    <button
                      className="button"
                      disabled={busy}
                      onClick={() =>
                        void run(() =>
                          actions.recoverWorkspaceBoard(b.id, state.identity),
                        )
                      }
                    >
                      Recover {b.title}
                    </button>
                  </div>
                ))}
              {workspace.ownerId === state.identity &&
                state.members
                  .filter(
                    (m) =>
                      m.workspaceId === workspace.id &&
                      m.identity !== state.identity,
                  )
                  .map((m) => (
                    <button
                      key={m.id}
                      className="button"
                      disabled={busy}
                      onClick={() =>
                        void run(() =>
                          actions.transferWorkspaceOwnership(
                            workspace.id,
                            m.identity,
                          ),
                        )
                      }
                    >
                      Transfer workspace ownership to {m.name}
                    </button>
                  ))}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void run(async () => {
                    await actions.renameWorkspace(workspace.id, name.trim());
                    setName("");
                  });
                }}
              >
                <label className="field">
                  Rename workspace
                  <input
                    value={name}
                    maxLength={100}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                <button className="button" disabled={busy || !name.trim()}>
                  Save workspace name
                </button>
              </form>
              <h3>Invite a named member</h3>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void run(async () => {
                    setLink(
                      await actions.createWorkspaceInvite(
                        workspace.id,
                        inviteName.trim(),
                        target,
                        role,
                        days,
                      ),
                    );
                  });
                }}
              >
                <label className="field">
                  Invitee name
                  <input
                    required
                    maxLength={100}
                    value={inviteName}
                    onChange={(e) => setInviteName(e.target.value)}
                  />
                </label>
                <label className="field">
                  Account identity (optional)
                  <input
                    value={target}
                    onChange={(e) => setTarget(e.target.value)}
                    placeholder="Bind this invitation to an existing account"
                  />
                </label>
                <p className="muted">
                  Without an account identity, the first signed-in person with
                  this single-use link can join. Send it privately to the named
                  person.
                </p>
                <label className="field">
                  Workspace invitation role
                  <select
                    value={role}
                    onChange={(e) => setRole(e.target.value)}
                  >
                    <option value="member">Member</option>
                    <option value="admin">Administrator</option>
                  </select>
                </label>
                <label className="field">
                  Expires in days
                  <input
                    type="number"
                    min={1}
                    max={30}
                    value={days}
                    onChange={(e) => setDays(Number(e.target.value))}
                  />
                </label>
                <button
                  className="button primary"
                  disabled={busy || !inviteName.trim()}
                >
                  Create workspace invitation
                </button>
              </form>
              {link && (
                <label className="field">
                  Workspace invitation link
                  <input
                    readOnly
                    value={link}
                    onFocus={(e) => e.currentTarget.select()}
                  />
                </label>
              )}
              {state.workspaceInvitations
                .filter((i) => i.workspaceId === workspace.id)
                .map((i) => (
                  <div className="member-row" key={i.id}>
                    <span>
                      {i.name} ·{" "}
                      {i.redeemed
                        ? "joined"
                        : i.revoked
                          ? "revoked"
                          : `expires ${new Date(i.expiresAt).toLocaleString()}`}
                    </span>
                    {!i.redeemed && !i.revoked && (
                      <button
                        className="button"
                        disabled={busy}
                        onClick={() =>
                          void run(() => actions.revokeWorkspaceInvite(i.id))
                        }
                      >
                        Revoke {i.name}
                      </button>
                    )}
                  </div>
                ))}
            </>
          )}
        </>
      )}
      {state.admission?.admitted && (
        <>
          <h3>Folders</h3>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                await actions.createFolder(folder.trim());
                setFolder("");
              });
            }}
          >
            <label className="field">
              New folder name
              <input
                required
                value={folder}
                maxLength={100}
                onChange={(e) => setFolder(e.target.value)}
              />
            </label>
            <button className="button" disabled={busy || !folder.trim()}>
              Create folder
            </button>
          </form>
          {state.folders
            .filter((f) => f.workspaceId === state.selectedWorkspaceId)
            .map((f) => (
              <FolderRow
                key={f.id}
                folder={f}
                actions={actions}
                editable={!workspace || admin}
                busy={busy}
                run={run}
              />
            ))}
        </>
      )}
      {state.admission?.admin && (
        <OperatorPanel state={state} actions={actions} />
      )}
      {error && <p role="alert">{error}</p>}
    </Modal>
  );
}
function FolderRow({
  folder,
  actions,
  editable,
  busy,
  run,
}: {
  folder: CanvasState["folders"][number];
  actions: CanvasActions;
  editable: boolean;
  busy: boolean;
  run(fn: () => Promise<unknown>): Promise<void>;
}) {
  const [name, setName] = useState(folder.name);
  return (
    <div className="member-row">
      <input
        aria-label={`Folder name for ${folder.name}`}
        value={name}
        disabled={!editable}
        onChange={(e) => setName(e.target.value)}
      />
      {editable && (
        <>
          <button
            className="button"
            disabled={busy || !name.trim() || name === folder.name}
            onClick={() =>
              void run(() =>
                actions.updateFolder(folder.id, name.trim(), false),
              )
            }
          >
            Rename folder
          </button>
          <button
            className="button"
            disabled={busy}
            onClick={() =>
              void run(() => actions.updateFolder(folder.id, "", true))
            }
          >
            Remove folder
          </button>
        </>
      )}
    </div>
  );
}
