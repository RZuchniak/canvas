import { useEffect, useId, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Download,
  PenLine,
  Server,
} from "lucide-react";
import { Modal } from "../App";
import { LandingArt } from "./LandingArt";
import { QuietBoundary } from "./QuietBoundary";
import type { CanvasActions, CanvasState } from "../domain";
import { instanceOrigin, type parseInstanceSetup } from "../instances";
import type { ConnectedInstance } from "../connected-instances";
import { InstanceSwitcher } from "./InstanceSwitcher";

export function BackendSetupDialog({
  available,
  onClose,
}: {
  available: boolean;
  onClose: () => void;
}) {
  return (
    <Modal
      title="Host your own Canvas server"
      className="onboarding-modal"
      onClose={onClose}
    >
      <p className="onboarding-description">
        Run a board server on a laptop for a quick trial, or on a Linux server
        for something that stays up.
      </p>
      <section className="guide-setup">
        <h3>Try it from a laptop</h3>
        <p>
          On a Mac, Windows or Linux laptop with Docker Desktop, you can run a
          server without opening any ports. The script below starts Canvas and a
          temporary Cloudflare address that guests can open. The address changes
          every time you restart it, so use this for trials and demos.
        </p>
        <pre>
          {
            "git clone https://github.com/RZuchniak/canvas\ncd canvas\n./scripts/host-on-laptop.sh"
          }
        </pre>
        <p>
          <a href="https://github.com/RZuchniak/canvas/blob/main/docs/host-on-your-laptop.md">
            Laptop hosting guide
          </a>
        </p>
      </section>
      <section className="guide-setup">
        <h3>Run it on a server</h3>
        <p className="onboarding-description">
          Run Canvas on a Linux x86-64 server with Docker Engine and Docker
          Compose v2. Point a DNS hostname at the server and allow inbound TCP
          ports 80 and 443.
        </p>
        {available ? (
          <a
            className="button primary"
            href="/downloads/canvas-linux-amd64.tar.gz"
            download
          >
            <Download size={16} /> Download Linux backend
          </a>
        ) : (
          <p className="onboarding-description">
            A packaged download is unavailable on this frontend. Repository
            collaborators can build the package from the source.
          </p>
        )}
      </section>
      <section className="guide-setup">
        <h3>Install the downloaded package</h3>
        <p>
          Copy the archive to your server and extract it. Replace{" "}
          <code>VERSION</code> with the directory suffix and{" "}
          <code>YOUR_HOSTNAME</code> with your DNS hostname.
        </p>
        <pre>
          {
            "tar -xzf canvas-linux-amd64.tar.gz\ncd canvas-VERSION\n./canvas start YOUR_HOSTNAME"
          }
        </pre>
        <p>
          Choose the first administrator’s username and password when prompted.
          Open the URL printed by the installer and select{" "}
          <strong>Sign in with your team account</strong>. Create a board and
          use <strong>Share</strong> to send a guest invitation.
        </p>
        <p>
          <a href="https://github.com/RZuchniak/canvas/blob/main/docs/self-hosting.md">
            Self-hosting guide for repository collaborators
          </a>
        </p>
      </section>
    </Modal>
  );
}

export function InvitationPaste({
  onInvitation,
}: {
  onInvitation: (value: string) => void;
}) {
  const linkInput = useId();
  const [invitation, setInvitation] = useState("");
  const [error, setError] = useState("");
  return (
    <form
      className="invite-inline"
      onSubmit={(event) => {
        event.preventDefault();
        try {
          onInvitation(invitation.trim());
          setError("");
        } catch (failure) {
          setError(
            failure instanceof Error ? failure.message : String(failure),
          );
        }
      }}
    >
      <div className="field">
        <label htmlFor={linkInput}>Invitation link</label>
        <span className="input-row">
          <input
            id={linkInput}
            type="url"
            value={invitation}
            required
            placeholder="Paste the link you were sent"
            onChange={(event) => {
              setInvitation(event.target.value);
              setError("");
            }}
          />
          <button
            className="button primary"
            type="submit"
            disabled={!invitation.trim()}
          >
            Open invitation
          </button>
        </span>
      </div>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

export function InstanceConnectionGuide({
  setup,
  startAtAddress = false,
  connect,
  onConnected,
  onClose,
}: {
  setup: ReturnType<typeof parseInstanceSetup>;
  /** Skip the setup guide and ask for the server address straight away. */
  startAtAddress?: boolean;
  connect: CanvasActions["connectInstance"];
  onConnected: (origin: string) => void;
  onClose: () => void;
}) {
  const [step, setStep] = useState<"guide" | "address">(
    setup || startAtAddress ? "address" : "guide",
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
          <section className="guide-setup">
            <h3>Set up your own server</h3>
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
              under Connection settings, with Advanced settings switched on.
            </p>
          </section>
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
              onConnected(origin);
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
  onLocal,
  onLocalWorkspace,
  onHost,
  onServer,
  remembered = [],
  onSelectInstance,
  onAccount,
  onClose,
  landing = false,
  loading = false,
  behindDialog = false,
  onInvitation,
}: {
  state: CanvasState;
  actions: CanvasActions;
  settings: boolean;
  onGuide: () => void;
  onLocal?: () => void;
  onLocalWorkspace?: () => void;
  onHost?: () => void;
  /** Open the plain server-address form (invitation-only frontends). */
  onServer?: () => void;
  remembered?: ConnectedInstance[];
  onSelectInstance?: (instance: ConnectedInstance) => void;
  onAccount?: () => void;
  onClose: () => void;
  landing?: boolean;
  /** Startup is still settling; hold a steady placeholder instead of flashing states. */
  loading?: boolean;
  behindDialog?: boolean;
  onInvitation?: (value: string) => void;
}) {
  const online =
    state.status === "online" &&
    (!state.invitationEntry ||
      !!state.admission?.admitted ||
      state.boards.length > 0 ||
      state.workspaces.length > 0 ||
      state.organizationMember);
  const [nameOverride, setName] = useState<string>();
  const name = nameOverride ?? state.displayName;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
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
      : state.invitationEntry
        ? "Join a workspace"
        : "Open your workspace";
  const drawLocally = landing && onLocal && (
    <button className="button" type="button" onClick={onLocal}>
      <PenLine size={16} />
      Draw locally
    </button>
  );
  const content = (
    <>
      {landing && remembered.length > 0 && onSelectInstance && (
        <InstanceSwitcher
          active={online ? state.instance : null}
          instances={remembered}
          onLocal={onLocalWorkspace}
          onInstance={onSelectInstance}
          onConnect={onGuide}
          onServer={onServer}
          connectLabel={
            state.invitationEntry ? "Join with an invitation" : undefined
          }
        />
      )}
      {!online && state.invitationEntry && (
        <p className="onboarding-description">
          Paste the Canvas invitation your host sent you, or draw locally.
        </p>
      )}
      {state.invitationEntry && onInvitation && (
        <InvitationPaste onInvitation={onInvitation} />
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
              Choose the name teammates will see when you join a shared board.
              Your access is stored as a key in this browser. Ask the host for
              an account if you need to keep it permanently or use another
              device.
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
            <div className="onboarding-choices">
              <button
                className="button primary"
                disabled={busy || !name.trim()}
              >
                {busy ? "Saving…" : "Continue to boards"}
                <ArrowRight size={16} />
              </button>
              {drawLocally}
            </div>
          )}
        </form>
      )}
      {!online && drawLocally && (
        <div className="onboarding-choices onboarding-local">{drawLocally}</div>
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
      {!state.invitationEntry && (settings || landing || !online) && (
        <ConnectForm
          key={`${state.endpoint}|${state.database}`}
          state={state}
          busy={busy}
          showAddress={!online}
          onGuide={onGuide}
          connectInstance={(address) =>
            run(async () => {
              await actions.connectInstance(instanceOrigin(address));
              if (state.displayName) onClose();
            })
          }
          connectEndpoint={(endpoint, database, token) =>
            run(async () => {
              await actions.connect(endpoint, database, token);
              if (state.displayName) onClose();
            })
          }
          reconnect={
            !online && state.displayName && state.status !== "connecting"
              ? () => void run(actions.reconnect)
              : undefined
          }
        />
      )}
      {!settings && !online && state.status === "connecting" && (
        <p className="connection-progress" role="status">
          Connecting to your server…
        </p>
      )}
      {!state.invitationEntry && onInvitation && (
        <InvitationPaste onInvitation={onInvitation} />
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
      {landing && state.invitationEntry && (onServer || onHost) && (
        <p className="connection-account">
          {onServer && (
            <button className="text-button" type="button" onClick={onServer}>
              Connect to your own server
            </button>
          )}
          {onHost && (
            <button className="text-button" type="button" onClick={onHost}>
              Download and host Canvas
            </button>
          )}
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
        <QuietBoundary>
          <LandingArt />
        </QuietBoundary>
        <section
          className="onboarding-modal landing-content"
          aria-busy={loading || undefined}
        >
          <div className="landing-wordmark is-floating">
            <span className="brand-mark" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            canvas
          </div>
          {loading ? (
            <>
              <div className="landing-loading" role="status">
                <span className="visually-hidden">Loading canvas…</span>
                <div className="sk-line title" />
                <div className="sk-line" />
                <div className="sk-line short" />
                <div className="sk-field" />
                <div className="sk-button" />
              </div>
              {drawLocally && (
                <div className="onboarding-choices">{drawLocally}</div>
              )}
            </>
          ) : (
            <div className="landing-swap" key={title}>
              <h1>{title}</h1>
              {content}
            </div>
          )}
        </section>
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

// Connect from the page itself: the server address and one button. The
// Advanced switch slides in the lower-level fields without a collapsible.
export function ConnectForm({
  state,
  busy,
  showAddress,
  onGuide,
  connectInstance,
  connectEndpoint,
  reconnect,
}: {
  state: CanvasState;
  busy: boolean;
  showAddress: boolean;
  onGuide: () => void;
  connectInstance: (address: string) => void;
  connectEndpoint: (endpoint: string, database: string, token?: string) => void;
  reconnect?: () => void;
}) {
  const [address, setAddress] = useState(state.instance?.origin || "");
  const [advanced, setAdvanced] = useState(false);
  const [endpoint, setEndpoint] = useState(state.endpoint);
  const [database, setDatabase] = useState(state.database);
  const [token, setToken] = useState("");
  const switchId = useId();
  const useEndpoint = advanced && (!showAddress || !address.trim());
  return (
    <form
      className="connect-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (useEndpoint)
          connectEndpoint(endpoint, database, token || undefined);
        else connectInstance(address);
      }}
    >
      {showAddress && (
        <label className="field">
          Canvas server address
          <span className="input-row">
            <input
              type="url"
              autoCapitalize="none"
              autoComplete="url"
              spellCheck={false}
              disabled={busy}
              required={!advanced}
              value={address}
              placeholder="https://canvas.example.org"
              onChange={(event) => setAddress(event.target.value)}
            />
            <button
              className="button primary"
              disabled={busy || (!address.trim() && !useEndpoint)}
            >
              {busy ? "Connecting…" : "Connect"}
            </button>
          </span>
        </label>
      )}
      <div
        className={`advanced-wrap ${advanced ? "is-open" : ""}`}
        inert={!advanced || undefined}
        aria-hidden={!advanced || undefined}
      >
        <div className="advanced-fields">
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
          <div className="field-pair">
            <label className="field">
              Server endpoint
              <input
                required={useEndpoint}
                value={endpoint}
                onChange={(event) => setEndpoint(event.target.value)}
              />
            </label>
            <label className="field">
              Database
              <input
                required={useEndpoint}
                value={database}
                onChange={(event) => setDatabase(event.target.value)}
              />
            </label>
          </div>
          <label className="field">
            Identity token (optional)
            <input
              type="password"
              autoComplete="off"
              value={token}
              onChange={(event) => setToken(event.target.value)}
            />
          </label>
          {!showAddress || !address.trim() ? (
            <button className="button" disabled={busy}>
              Connect with endpoint
            </button>
          ) : (
            <p className="field-hint">
              Clear the server address to connect with these instead.
            </p>
          )}
          <a
            className="text-button connection-report"
            href={`${state.instance?.origin || ""}/security/report`}
            target="_blank"
            rel="noopener noreferrer"
          >
            Report a security issue privately
          </a>
        </div>
      </div>
      <div className="connect-links">
        <label className="switch" htmlFor={switchId}>
          <input
            id={switchId}
            type="checkbox"
            role="switch"
            checked={advanced}
            onChange={(event) => setAdvanced(event.target.checked)}
          />
          <span aria-hidden="true" />
          Advanced settings
        </label>
        {reconnect && (
          <button
            type="button"
            className="text-button"
            disabled={busy}
            onClick={reconnect}
          >
            Reconnect
          </button>
        )}
        {showAddress && (
          <button type="button" className="text-button" onClick={onGuide}>
            Run your own server
          </button>
        )}
      </div>
    </form>
  );
}
