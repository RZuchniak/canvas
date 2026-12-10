import { useId, useState } from "react";
import { ArrowRight, Server } from "lucide-react";
import type { SavedBackend, useCanvasAccount } from "../control-plane";

export function CanvasAccount({
  account,
  connected,
  connect,
  forAi,
  onGuide,
  invitationEntry,
}: {
  account: ReturnType<typeof useCanvasAccount>;
  connected: SavedBackend | null;
  connect: (saved: SavedBackend) => Promise<void>;
  forAi: boolean;
  onGuide: () => void;
  invitationEntry?: boolean;
}) {
  const [signup, setSignup] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [signupCode, setSignupCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const credentialsId = useId();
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
  const profile = account.profile;
  const saved = profile?.backends ?? [];
  const currentSaved = saved.find(({ origin }) => origin === connected?.origin);
  const matchesConnection = (backend: SavedBackend) =>
    backend.origin === connected?.origin &&
    backend.instanceId === connected.instanceId;

  return (
    <>
      {profile ? (
        <>
          <div className="account-summary">
            <strong>{profile.email}</strong>
            {account.capability?.ai && (
              <span>
                {profile.credits} AI{" "}
                {profile.credits === 1 ? "credit" : "credits"}
                {account.capability.demo ? " · sample previews" : ""}
              </span>
            )}
          </div>
          <h3>Saved instances</h3>
          {saved.length ? (
            <ul className="saved-instances">
              {saved.map((item) => (
                <li key={item.origin}>
                  <Server size={17} />
                  <div>
                    <strong>{item.origin}</strong>
                    {matchesConnection(item) && <span>Connected</span>}
                  </div>
                  {!matchesConnection(item) && (
                    <button
                      className="button"
                      disabled={busy}
                      aria-label={`Open saved instance ${item.origin}`}
                      onClick={() => void run(() => connect(item))}
                    >
                      Open
                    </button>
                  )}
                  <button
                    className="text-button"
                    disabled={busy}
                    aria-label={`Forget saved instance ${item.origin}`}
                    onClick={() => void run(() => account.remove(item.origin))}
                  >
                    Forget
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="onboarding-description">
              Save a connected instance to find it again when you sign in on
              another device.
            </p>
          )}
          {connected && currentSaved && !matchesConnection(currentSaved) && (
            <p className="inline-error">
              This address points to a different server now. Forget the saved
              entry before adding it again.
            </p>
          )}
          <div className="connection-options">
            {connected && !currentSaved && (
              <button
                className="button primary"
                disabled={busy}
                onClick={() => void run(() => account.save(connected))}
              >
                Save current instance
              </button>
            )}
            <button className="button" disabled={busy} onClick={onGuide}>
              {invitationEntry
                ? "Join with an invitation"
                : "Connect to an instance"}
            </button>
          </div>
          <p className="account-permissions">
            Each instance manages your board access.
          </p>
          {error && (
            <p className="inline-error" role="alert">
              {error}
            </p>
          )}
          <div className="modal-footer">
            <button
              className="button"
              disabled={busy}
              onClick={() => void run(account.signOut)}
            >
              Sign out
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="onboarding-description">
            {forAi
              ? "Sign in to generate an AI board preview. You’ll return to your board setup after signing in."
              : "Use a Canvas account for saved instances and AI previews. Board access is managed by your server."}
          </p>
          <div
            className="account-modes"
            role="group"
            aria-label="Canvas account options"
          >
            {[
              { create: false, label: "Sign in" },
              { create: true, label: "Create an account" },
            ].map(({ create, label }) => (
              <button
                key={label}
                type="button"
                aria-pressed={signup === create}
                disabled={busy}
                onClick={() => {
                  if (signup === create) return;
                  setSignup(create);
                  setPassword("");
                  setSignupCode("");
                  setError("");
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void run(async () => {
                await account.authenticate(
                  signup,
                  email,
                  password,
                  signup ? signupCode.trim() : undefined,
                );
                setPassword("");
                setSignupCode("");
              });
            }}
          >
            <label className="field">
              Email
              <input
                type="email"
                required
                autoComplete="username"
                disabled={busy}
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </label>
            <div className="field">
              <label htmlFor={`${credentialsId}-password`}>Password</label>
              <input
                id={`${credentialsId}-password`}
                type="password"
                required
                minLength={signup ? 10 : undefined}
                maxLength={128}
                autoComplete={signup ? "new-password" : "current-password"}
                disabled={busy}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                aria-describedby={
                  signup ? `${credentialsId}-password-hint` : undefined
                }
              />
              {signup && (
                <span
                  id={`${credentialsId}-password-hint`}
                  className="field-hint"
                >
                  Use at least 10 characters.
                </span>
              )}
            </div>
            {signup && account.capability?.signupCodeRequired && (
              <div className="field">
                <label htmlFor={`${credentialsId}-code`}>
                  Account setup code
                </label>
                <input
                  id={`${credentialsId}-code`}
                  type="password"
                  required
                  maxLength={128}
                  autoComplete="off"
                  disabled={busy}
                  value={signupCode}
                  onChange={(event) => setSignupCode(event.target.value)}
                  aria-describedby={`${credentialsId}-code-hint`}
                />
                <span id={`${credentialsId}-code-hint`} className="field-hint">
                  Ask your Canvas account operator for this code.
                </span>
              </div>
            )}
            {error && (
              <p className="inline-error" role="alert">
                {error}
              </p>
            )}
            <button className="button primary full-width" disabled={busy}>
              {busy
                ? signup
                  ? "Creating account…"
                  : "Signing in…"
                : signup
                  ? "Create account"
                  : "Continue"}
              <ArrowRight size={16} />
            </button>
          </form>
        </>
      )}
    </>
  );
}
