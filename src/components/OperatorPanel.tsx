import { saveFile } from "../download";
import { useEffect, useMemo, useState } from "react";
import { Braces, Download, RefreshCw, SlidersHorizontal } from "lucide-react";
import type { CanvasActions, CanvasState } from "../domain";

/** Server defaults, mirrored from `ResourceLimits::default` in the module. */
const DEFAULTS: Record<string, number> = {
  boards: 0,
  boards_per_identity: 0,
  accounts: 0,
  workspaces: 0,
  members_per_workspace: 500,
  scene_bytes: 8 * 1024 * 1024,
  live_elements: 5000,
  retained_elements: 10000,
  comments_per_board: 5000,
  comment_bytes_per_board: 16 * 1024 * 1024,
  assets_per_board: 2000,
  asset_bytes_per_board: 512 * 1024 * 1024,
  asset_bytes_per_identity: 0,
  asset_bytes: 0,
  database_content_bytes: 256 * 1024 * 1024,
  generations_per_board: 20,
};

// Listed by column: the first two groups on the left, the last on the right.
const GROUPS: { title: string; fields: [string, string][] }[] = [
  {
    title: "Accounts and boards",
    fields: [
      ["accounts", "Accounts"],
      ["workspaces", "Workspaces"],
      ["members_per_workspace", "Members per workspace"],
      ["boards", "Boards in total"],
      ["boards_per_identity", "Boards per person"],
    ],
  },
  {
    title: "Storage",
    fields: [
      ["asset_bytes_per_identity", "Images per person"],
      ["asset_bytes", "Images in total"],
      ["database_content_bytes", "Database content"],
    ],
  },
  {
    title: "Each board",
    fields: [
      ["scene_bytes", "Drawing size"],
      ["live_elements", "Objects on the board"],
      ["retained_elements", "Objects kept, incl. deleted"],
      ["comments_per_board", "Comments"],
      ["comment_bytes_per_board", "Comment text"],
      ["assets_per_board", "Images"],
      ["asset_bytes_per_board", "Image storage"],
      ["generations_per_board", "Saved versions"],
    ],
  },
];

const MB = 1024 * 1024;
const isBytes = (key: string) => key.endsWith("bytes") || key.endsWith("Bytes");
function pretty(key: string, value: unknown) {
  if (value === null || value === undefined) return "None";
  if (typeof value !== "number") return String(value);
  if (key.endsWith("At")) return new Date(value).toLocaleString();
  if (!isBytes(key)) return value.toLocaleString();
  if (value < 1024) return `${value} B`;
  if (value < MB) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 * MB) return `${(value / MB).toFixed(1)} MB`;
  return `${(value / 1024 / MB).toFixed(2)} GB`;
}
const label = (key: string) => {
  const words = key
    .replace(/([A-Z])/g, " $1")
    .replace(/_/g, " ")
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/**
 * The server's resource controls for instance operators: a compact usage
 * summary, and the limits as a form (with the raw JSON one click away).
 */
export function ServerLimits({
  state,
  actions,
}: {
  state: CanvasState;
  actions: CanvasActions;
}) {
  const diagnostics = useMemo(() => {
    try {
      return state.diagnostics ? JSON.parse(state.diagnostics) : null;
    } catch {
      return null;
    }
  }, [state.diagnostics]);
  const [limits, setLimits] = useState<Record<string, number>>(DEFAULTS);
  const [json, setJson] = useState("");
  const [raw, setRaw] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (dirty) return;
    const next = { ...DEFAULTS, ...(diagnostics?.limits || {}) };
    setLimits(next);
    setJson(JSON.stringify(next, null, 2));
  }, [diagnostics, dirty]);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    setSaved(false);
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
  const usage = Object.entries(
    (diagnostics?.usage || {}) as Record<string, unknown>,
  );
  const edit = (key: string, value: number) => {
    const next = { ...limits, [key]: value };
    setLimits(next);
    setJson(JSON.stringify(next, null, 2));
    setDirty(true);
  };
  const download = () =>
    saveFile(
      new Blob([JSON.stringify(diagnostics, null, 2)], {
        type: "application/json",
      }),
      "canvas-diagnostics.json",
    );
  return (
    <section className="ws-server" aria-label="Server limits">
      <div className="ws-server-head">
        <h3>Usage</h3>
        {diagnostics?.sampledAt && (
          <small>
            Checked {new Date(diagnostics.sampledAt).toLocaleTimeString()}
          </small>
        )}
        <span className="ws-server-tools">
          <button
            className="icon-button"
            title="Check again"
            aria-label="Check usage again"
            disabled={busy}
            onClick={() => void run(() => actions.refreshDiagnostics())}
          >
            <RefreshCw size={15} />
          </button>
          <button
            className="icon-button"
            title="Download diagnostics"
            aria-label="Download diagnostics"
            disabled={!diagnostics}
            onClick={download}
          >
            <Download size={15} />
          </button>
        </span>
      </div>
      {usage.length ? (
        <dl className="ws-stats">
          {usage.map(([key, value]) => (
            <div key={key}>
              <dt>{label(key)}</dt>
              <dd>{pretty(key, value)}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="ws-hint">
          {diagnostics ? "No usage figures yet." : "Checking usage…"}
        </p>
      )}

      <form
        className="ws-limits"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            await actions.configureResources(
              raw ? json : JSON.stringify(limits),
            );
            setDirty(false);
            setSaved(true);
          });
        }}
      >
        <div className="ws-server-head">
          <h3>Limits</h3>
          <small>0 means no limit. Sizes are in MB.</small>
          <span className="ws-server-tools">
            <button
              type="button"
              className={`ws-toggle${raw ? " is-on" : ""}`}
              aria-pressed={raw}
              onClick={() => setRaw(!raw)}
            >
              {raw ? <SlidersHorizontal size={14} /> : <Braces size={14} />}
              {raw ? "Form" : "JSON"}
            </button>
          </span>
        </div>
        {raw ? (
          <textarea
            className="ws-json"
            aria-label="Resource policy JSON"
            spellCheck={false}
            maxLength={8192}
            value={json}
            onChange={(e) => {
              setJson(e.target.value);
              setDirty(true);
            }}
          />
        ) : (
          <div className="ws-limit-groups">
            {[GROUPS.slice(0, 2), GROUPS.slice(2)].map((column, i) => (
              <div key={i} className="ws-limit-column">
                {column.map((g) => (
                  <fieldset key={g.title}>
                    <legend>{g.title}</legend>
                    {g.fields.map(([key, name]) => {
                      const bytes = isBytes(key);
                      const value = limits[key] ?? 0;
                      return (
                        <label key={key} className="ws-limit">
                          <span>{name}</span>
                          <input
                            type="number"
                            min={0}
                            step={bytes ? 0.5 : 1}
                            inputMode="decimal"
                            value={bytes ? +(value / MB).toFixed(2) : value}
                            onChange={(e) => {
                              const n = Math.max(
                                0,
                                Number(e.target.value) || 0,
                              );
                              edit(
                                key,
                                bytes ? Math.round(n * MB) : Math.round(n),
                              );
                            }}
                          />
                        </label>
                      );
                    })}
                  </fieldset>
                ))}
              </div>
            ))}
          </div>
        )}
        <div className="ws-limits-foot">
          <small>
            {saved
              ? "Saved. New limits apply to everyone right away."
              : "Lowering a limit keeps existing data, but can block new edits until there's room."}
          </small>
          <button
            className="button primary"
            disabled={busy || !dirty || (raw && !json.trim())}
          >
            Save limits
          </button>
        </div>
      </form>
      {error && (
        <p className="ws-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
