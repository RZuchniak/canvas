import { useEffect, useId, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, CheckCircle2, Server } from "lucide-react";
import { Modal } from "../App";
import type { CanvasActions, CanvasState } from "../domain";
import { instanceOrigin, type parseInstanceSetup } from "../instances";

export function InstanceConnectionGuide({
  setup,
  connect,
  onConnected,
  onClose,
}: {
  setup: ReturnType<typeof parseInstanceSetup>;
  connect: CanvasActions["connectInstance"];
  onConnected: () => void;
  onClose: () => void;
}) {
  const [step, setStep] = useState<"guide" | "address">(
    setup ? "address" : "guide",
  );
  const [address, setAddress] = useState(setup?.origin || "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const continueButton = useRef<HTMLButtonElement>(null);
  const previousStep = useRef(step);
  useEffect(() => {
    if (previousStep.current === step) return;
    previousStep.current = step;
    if (step === "address") input.current?.focus();
    else continueButton.current?.focus();
  }, [step]);

  return (
    <Modal
      title="Connect to an instance"
      className="onboarding-modal instance-guide"
      onClose={busy ? undefined : onClose}
    >
      {step === "guide" ? (
        <>
          <p className="onboarding-description">
            An instance is the Canvas server that stores your boards and manages
            who can access them.
          </p>
          <ol className="guide-steps">
            <li>
              <strong>Get the server address</strong>
              <span>
                Ask your team for its Canvas URL, or set up a server you
                control.
              </span>
            </li>
            <li>
              <strong>Connect this browser</strong>
              <span>
                Enter the full address, including HTTPS. Your server controls
                sign-in and board access.
              </span>
            </li>
          </ol>
          <details className="onboarding-details">
            <summary>Set up my own server</summary>
            <p>
              From your Canvas checkout on a Linux server with Docker Compose,
              run the installer. Point your hostname at the server and allow
              inbound ports 80 and 443.
            </p>
            <pre>sh scripts/install.sh canvas.example.org</pre>
            <p>
              If this frontend is served from a different address, add{" "}
              <code>--frontend https://app.example.org</code> with its origin.
              Return here with the URL printed by the installer.
            </p>
            <p>
              After connecting, the installer may ask for your identity. Find it
              under Connection settings → Advanced connection settings.
            </p>
          </details>
          <div className="modal-footer">
            <button
              ref={continueButton}
              type="button"
              className="button primary"
              onClick={() => setStep("address")}
            >
              I have a server address <ArrowRight size={16} />
            </button>
          </div>
        </>
      ) : (
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            if (busy) return;
            setError("");
            setBusy(true);
            try {
              const origin = instanceOrigin(address);
              await connect(
                origin,
                setup?.origin === origin ? setup.id : undefined,
              );
              onConnected();
            } catch (failure) {
              setError(
                failure instanceof Error ? failure.message : String(failure),
              );
            } finally {
              setBusy(false);
            }
          }}
        >
          <p className="onboarding-description">
            {setup
              ? "This setup link provided a server address. Confirm it to connect."
              : "Use the Canvas address your team opens in a browser."}
          </p>
          <label className="field">
            Canvas instance URL
            <input
              ref={input}
              type="url"
              required
              autoCapitalize="none"
              autoComplete="url"
              spellCheck={false}
              disabled={busy}
              value={address}
              placeholder="https://canvas.example.org"
              onChange={(event) => {
                setAddress(event.target.value);
                setError("");
              }}
            />
          </label>
          {error && (
            <p className="inline-error" role="alert">
              {error}
            </p>
          )}
          <div className="modal-footer split-footer">
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => {
                setError("");
                setStep("guide");
              }}
            >
              <ArrowLeft size={15} /> Setup guide
            </button>
            <button
              className="button primary"
              disabled={busy || !address.trim()}
            >
              {busy ? "Connecting…" : "Connect"}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}

export function ConnectionDialog({
  state,
  actions,
  settings,
  onGuide,
  onAccount,
  onClose,
  landing = false,
  behindDialog = false,
  onInvitation,
}: {
  state: CanvasState;
  actions: CanvasActions;
  settings: boolean;
  onGuide: () => void;
  onAccount?: () => void;
  onClose: () => void;
  landing?: boolean;
  behindDialog?: boolean;
  onInvitation?: (value: string) => void;
}) {
  const online = state.status === "online";
  const [nameOverride, setName] = useState<string>();
  const name = nameOverride ?? state.displayName;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [invitation, setInvitation] = useState("");
  const [inviteError, setInviteError] = useState("");
  const profileForm = useId();
  const canClose = settings || (online && !!state.displayName);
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
  const title = settings
    ? "Connection settings"
    : online
      ? "Set up your profile"
      : "Welcome to Canvas";
  const content = (
    <>
      {!online && !settings && (
        <p className="onboarding-description">
          Open a shared board, join your organization, or connect a Canvas
          server you run.
        </p>
      )}
      {online && (
        <form
          id={profileForm}
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () => {
              await actions.setName(name.trim());
              onClose();
            });
          }}
        >
          {!settings && (
            <p className="onboarding-description">
              Use the name teammates should see on the board.
            </p>
          )}
          <label className="field">
            Your name
            <input
              required
              maxLength={80}
              autoComplete="name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Display name"
            />
          </label>
          {landing && (
            <button className="button primary" disabled={busy || !name.trim()}>
              {busy ? "Saving…" : "Continue to boards"}
              <ArrowRight size={16} />
            </button>
          )}
        </form>
      )}
      {settings && (
        <div className="connection-summary">
          {online ? <CheckCircle2 size={20} /> : <Server size={20} />}
          <div>
            <strong>
              {online
                ? "Connected"
                : state.status === "connecting"
                  ? "Connecting…"
                  : "Disconnected"}
            </strong>
            {(state.instance || online) && (
              <span>{state.instance?.origin || state.endpoint}</span>
            )}
          </div>
        </div>
      )}
      {(settings || landing || !online) && (
        <div className="connection-options">
          <button
            type="button"
            className={online ? "button" : "button primary"}
            disabled={busy}
            onClick={onGuide}
          >
            <Server size={16} /> Connect to an instance
          </button>
          {!online && state.displayName && state.status !== "connecting" && (
            <button
              className="button"
              disabled={busy}
              onClick={() => void run(actions.reconnect)}
            >
              Reconnect
            </button>
          )}
        </div>
      )}
      {!settings && !online && state.status === "connecting" && (
        <p className="connection-progress" role="status">
          Connecting to your server…
        </p>
      )}
      {onInvitation && (
        <details className="onboarding-details">
          <summary>Use an invitation link</summary>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              try {
                onInvitation(invitation.trim());
                setInviteError("");
              } catch (failure) {
                setInviteError(
                  failure instanceof Error ? failure.message : String(failure),
                );
              }
            }}
          >
            <label className="field">
              Invitation URL
              <input
                type="url"
                value={invitation}
                required
                onChange={(event) => {
                  setInvitation(event.target.value);
                  setInviteError("");
                }}
              />
            </label>
            {inviteError && (
              <p className="inline-error" role="alert">
                {inviteError}
              </p>
            )}
            <button className="button" disabled={!invitation.trim()}>
              Open invitation
            </button>
          </form>
        </details>
      )}
      {state.authEnabled && (
        <div className="connection-options">
          <button
            className="button"
            disabled={busy}
            onClick={() => void run(actions.signIn)}
          >
            Sign in with your team account
          </button>
          {settings && (
            <button
              className="text-button"
              disabled={busy}
              onClick={actions.signOut}
            >
              Sign out of this identity
            </button>
          )}
        </div>
      )}
      {(settings || !online) && (
        <details className="onboarding-details">
          <summary>Advanced connection settings</summary>
          {state.identity && (
            <label className="field">
              Your identity
              <input
                readOnly
                value={state.identity}
                onFocus={(event) => event.currentTarget.select()}
              />
            </label>
          )}
          <AdvancedConnection
            key={`${state.endpoint}|${state.database}`}
            endpoint={state.endpoint}
            database={state.database}
            busy={busy}
            connect={(endpoint, database, token) =>
              void run(async () => {
                await actions.connect(endpoint, database, token);
                if (state.displayName) onClose();
              })
            }
          />
          <a
            className="text-button connection-report"
            href={`${state.instance?.origin || ""}/security/report`}
            target="_blank"
            rel="noopener noreferrer"
          >
            Report a security issue privately
          </a>
        </details>
      )}
      {(error || state.error) && (
        <p className="inline-error" role="alert">
          {error || state.error}
        </p>
      )}
      {onAccount && (settings || landing || !online) && (
        <p className="connection-account">
          <button className="text-button" disabled={busy} onClick={onAccount}>
            Canvas account
          </button>
          <span>Saved instances and AI credits</span>
        </p>
      )}
      {online && !landing && (
        <div className="modal-footer">
          {settings && (
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => {
                actions.disconnect();
                onClose();
              }}
            >
              Disconnect
            </button>
          )}
          <button
            className="button primary"
            form={profileForm}
            disabled={busy || !name.trim()}
          >
            {busy
              ? "Saving…"
              : settings
                ? "Save profile"
                : "Continue to boards"}
            <ArrowRight size={16} />
          </button>
        </div>
      )}
    </>
  );
  if (landing)
    return (
      <main className="canvas-landing" inert={behindDialog || undefined}>
        <section className="onboarding-modal landing-content">
          <div className="landing-wordmark">
            <span className="brand-mark" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            Canvas
          </div>
          <h1>{title}</h1>
          {content}
        </section>
        <div className="landing-art" aria-hidden="true">
          <div className="landing-preview">
            <span />
            <span />
            <span />
            <span />
            <span />
          </div>
        </div>
      </main>
    );
  return (
    <Modal
      title={title}
      className="onboarding-modal"
      onClose={canClose && !busy ? onClose : undefined}
    >
      {content}
    </Modal>
  );
}

function AdvancedConnection({
  endpoint,
  database,
  busy,
  connect,
}: {
  endpoint: string;
  database: string;
  busy: boolean;
  connect: (endpoint: string, database: string, token?: string) => void;
}) {
  const [address, setAddress] = useState(endpoint);
  const [name, setName] = useState(database);
  const [token, setToken] = useState("");
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        connect(address, name, token || undefined);
      }}
    >
      <label className="field">
        Server endpoint
        <input
          required
          value={address}
          onChange={(event) => setAddress(event.target.value)}
        />
      </label>
      <label className="field">
        Database
        <input
          required
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <label className="field">
        Identity token (optional)
        <input
          type="password"
          autoComplete="off"
          value={token}
          onChange={(event) => setToken(event.target.value)}
        />
      </label>
      <button className="button" disabled={busy}>
        Connect with endpoint
      </button>
    </form>
  );
}
