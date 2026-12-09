import { useState } from "react";
import { Modal } from "../App";
import type { CanvasActions, CanvasState } from "../domain";

export function OrganizationSharing({
  state,
  actions,
  close,
}: {
  state: CanvasState;
  actions: CanvasActions;
  close: () => void;
}) {
  const [label, setLabel] = useState("");
  const [hours, setHours] = useState(24);
  const [link, setLink] = useState("");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Share organization"
      className="onboarding-modal"
      onClose={busy ? undefined : close}
    >
      <p className="onboarding-description">
        Each invitation gives one person view access to every active board on
        this server, including private boards and boards created later.
      </p>
      {!state.instance && (
        <p>
          Connect using this instance’s browser address to create an invitation
          link.
        </p>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void run(async () => {
            setLink(
              await actions.createOrganizationInvite(label.trim(), hours),
            );
            setCopied(false);
            setLabel("");
          });
        }}
      >
        <label className="field">
          Invitee name
          <input
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            maxLength={100}
            required
          />
        </label>
        <label className="field">
          Link expires in
          <select
            value={hours}
            onChange={(event) => setHours(Number(event.target.value))}
          >
            <option value={1}>1 hour</option>
            <option value={24}>24 hours</option>
            <option value={168}>7 days</option>
          </select>
        </label>
        <button
          className="button primary"
          disabled={busy || !label.trim() || !state.instance}
        >
          Create organization link
        </button>
      </form>
      {link && (
        <>
          <label className="field">
            Organization invitation URL
            <input
              value={link}
              readOnly
              onFocus={(event) => event.currentTarget.select()}
            />
          </label>
          <button
            className="button"
            onClick={() =>
              void run(async () => {
                await navigator.clipboard.writeText(link);
                setCopied(true);
              })
            }
          >
            {copied ? "Copied" : "Copy link"}
          </button>
        </>
      )}
      {state.organizationInvitations.length > 0 && (
        <>
          <h3>Invitations and access</h3>
          <ul className="saved-instances">
            {state.organizationInvitations.map((invite) => (
              <li key={invite.id}>
                <div>
                  <strong>{invite.label}</strong>
                  <span>
                    {invite.redeemed
                      ? "Access granted"
                      : `Link expires ${new Date(invite.expiresAt).toLocaleString()}`}
                  </span>
                </div>
                <button
                  className="text-button danger-text"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await actions.revokeOrganizationInvite(invite.id);
                      setLink("");
                    })
                  }
                >
                  {invite.redeemed ? "Remove access" : "Revoke link"}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {error && (
        <p role="alert" className="inline-error">
          {error}
        </p>
      )}
    </Modal>
  );
}
