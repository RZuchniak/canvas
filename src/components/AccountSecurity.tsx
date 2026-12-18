import { useState } from "react";
import type { useCanvasAccount } from "../control-plane";

type Account = ReturnType<typeof useCanvasAccount>;

function useAction() {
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
  return { busy, error, run };
}

function PasswordField({
  label,
  value,
  onChange,
  disabled,
  isNew,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  isNew?: boolean;
}) {
  return (
    <label className="field">
      {label}
      <input
        type="password"
        required
        minLength={isNew ? 10 : undefined}
        maxLength={128}
        autoComplete={isNew ? "new-password" : "current-password"}
        disabled={disabled}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

/** Password change and recovery key, for someone who is signed in. */
export function AccountSecurity({ account }: { account: Account }) {
  const [open, setOpen] = useState<"" | "password" | "recovery">("");
  const [password, setPassword] = useState("");
  const [next, setNext] = useState("");
  const [recoveryKey, setRecoveryKey] = useState("");
  const [note, setNote] = useState("");
  const { busy, error, run } = useAction();
  const show = (form: typeof open) => {
    setOpen(form);
    setPassword("");
    setNext("");
    setNote("");
  };

  return (
    <section>
      <h3>Password and recovery</h3>
      {!account.profile?.recovery && !recoveryKey && (
        <p className="account-permissions">
          No recovery key yet. A forgotten password would lose your saved keys.
        </p>
      )}
      {recoveryKey ? (
        <div>
          <p className="account-permissions">
            Store this recovery key somewhere safe. It is shown only now, and
            anyone who has it and your email can take over this account.
          </p>
          <code className="recovery-key">{recoveryKey}</code>
          <div className="connection-options">
            <button
              className="button"
              onClick={() =>
                void run(async () => {
                  await navigator.clipboard.writeText(recoveryKey);
                  setNote("Copied.");
                })
              }
            >
              Copy
            </button>
            <button
              className="button primary"
              onClick={() => {
                setRecoveryKey("");
                setNote("");
              }}
            >
              I have saved it
            </button>
          </div>
        </div>
      ) : (
        <div className="connection-options">
          <button
            className="button"
            aria-expanded={open === "recovery"}
            onClick={() => show(open === "recovery" ? "" : "recovery")}
          >
            {account.profile?.recovery
              ? "Replace recovery key"
              : "Create recovery key"}
          </button>
          <button
            className="button"
            aria-expanded={open === "password"}
            onClick={() => show(open === "password" ? "" : "password")}
          >
            Change password
          </button>
        </div>
      )}
      {open && !recoveryKey && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () => {
              if (open === "recovery") {
                setRecoveryKey(await account.makeRecoveryKey(password));
                show("");
              } else {
                await account.changePassword(password, next);
                show("");
                setNote("Password changed. Other sign-ins were ended.");
              }
            });
          }}
        >
          <PasswordField
            label="Current password"
            value={password}
            onChange={setPassword}
            disabled={busy}
          />
          {open === "password" && (
            <PasswordField
              label="New password"
              value={next}
              onChange={setNext}
              disabled={busy}
              isNew
            />
          )}
          <button className="button primary" disabled={busy}>
            {busy
              ? "Working…"
              : open === "password"
                ? "Set new password"
                : "Show recovery key"}
          </button>
        </form>
      )}
      {note && <p role="status">{note}</p>}
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/** Sets a new password with the recovery key, for someone who cannot sign in. */
export function AccountRecovery({
  account,
  onBack,
}: {
  account: Account;
  onBack: () => void;
}) {
  const [email, setEmail] = useState("");
  const [recoveryKey, setRecoveryKey] = useState("");
  const [password, setPassword] = useState("");
  const { busy, error, run } = useAction();

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void run(async () => {
          await account.recover(email, recoveryKey, password);
          onBack();
        });
      }}
    >
      <p className="onboarding-description">
        Enter your recovery key to set a new password. Without a recovery key,
        Canvas cannot restore access to the account.
      </p>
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
      <label className="field">
        Recovery key
        <input
          required
          autoComplete="off"
          spellCheck={false}
          disabled={busy}
          value={recoveryKey}
          onChange={(event) => setRecoveryKey(event.target.value)}
        />
      </label>
      <PasswordField
        label="New password"
        value={password}
        onChange={setPassword}
        disabled={busy}
        isNew
      />
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      <button className="button primary full-width" disabled={busy}>
        {busy ? "Recovering…" : "Set new password"}
      </button>
      <button
        type="button"
        className="text-button"
        disabled={busy}
        onClick={onBack}
      >
        Back to sign in
      </button>
    </form>
  );
}
