import { useEffect, useState } from "react";
import type { CanvasActions, CanvasState } from "../domain";
import { SecurityInbox } from "./SecurityInbox";
export function OperatorPanel({
  state,
  actions,
}: {
  state: CanvasState;
  actions: CanvasActions;
}) {
  const [policy, setPolicy] = useState("{}");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  let diagnostics: any = null;
  try {
    diagnostics = state.diagnostics ? JSON.parse(state.diagnostics) : null;
  } catch {
    /* A fresh sample is available below. */
  }
  useEffect(() => {
    if (!dirty && diagnostics?.limits)
      setPolicy(JSON.stringify(diagnostics.limits, null, 2));
  }, [state.diagnostics, dirty]);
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
  useEffect(() => {
    void run(() => actions.refreshDiagnostics());
  }, []);
  return (
    <section aria-label="Instance resource controls">
      <h3>Instance resources</h3>
      <p className="muted">
        Limits apply on the server to every client. Board and account counts
        include retained data. Zero means unlimited except for scene sizes and
        object counts.
      </p>
      <button
        className="button"
        disabled={busy}
        onClick={() => void run(() => actions.refreshDiagnostics())}
      >
        Refresh diagnostics
      </button>
      {diagnostics && (
        <>
          <p>Sampled {new Date(diagnostics.sampledAt).toLocaleString()}</p>
          <table>
            <tbody>
              {Object.entries(diagnostics.usage || {}).map(([key, value]) => (
                <tr key={key}>
                  <th scope="row">{key.replace(/([A-Z])/g, " $1")}</th>
                  <td>{value === null ? "None" : String(value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted">{diagnostics.measurement}</p>
          <button
            className="button"
            onClick={() => {
              const url = URL.createObjectURL(
                new Blob([JSON.stringify(diagnostics, null, 2)], {
                  type: "application/json",
                }),
              );
              const a = document.createElement("a");
              a.href = url;
              a.download = "canvas-diagnostics.json";
              a.click();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
            }}
          >
            Download diagnostic sample
          </button>
        </>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            await actions.configureResources(policy);
            setDirty(false);
          });
        }}
      >
        <label className="field">
          Resource policy JSON
          <textarea
            aria-label="Resource policy JSON"
            rows={14}
            maxLength={8192}
            value={policy}
            onChange={(e) => {
              setPolicy(e.target.value);
              setDirty(true);
            }}
          />
        </label>
        <p className="muted">
          Saving replaces the policy; omitted fields use defaults. A lower limit
          keeps existing data. Content-budget enforcement can block edits until
          the storage worker drains archives or an administrator raises the
          budget. Reads and exports remain available.
        </p>
        <button className="button primary" disabled={busy || !policy.trim()}>
          Save resource limits
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      <SecurityInbox actions={actions} origin={state.instance?.origin || ""} />
    </section>
  );
}
