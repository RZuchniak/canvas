import { saveFile } from "../download";
import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import type { CanvasActions } from "../domain";
import { GhostEmpty } from "./GhostEmpty";
export function SecurityInbox({
  actions,
  origin,
}: {
  actions: CanvasActions;
  origin: string;
}) {
  const [reports, setReports] = useState<
    Awaited<ReturnType<CanvasActions["listSecurityReports"]>>
  >([]);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [closed, setClosed] = useState(false),
    [confirm, setConfirm] = useState("");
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
  const refresh = async () => setReports(await actions.listSecurityReports());
  useEffect(() => {
    void run(refresh);
  }, []);
  const shown = reports.filter((report) => closed || !report.closed);
  return (
    <section className="ws-server" aria-label="Private security reports">
      <div className="ws-server-head">
        <h3>Reports</h3>
        <small>
          Sent through{" "}
          <a
            className="text-button"
            href={`${origin}/security/report`}
            target="_blank"
            rel="noopener noreferrer"
          >
            your reporting form
          </a>
          . They stay on this server.
        </small>
        <span className="ws-server-tools">
          <label className="ws-check is-small">
            <input
              type="checkbox"
              checked={closed}
              onChange={(e) => setClosed(e.target.checked)}
            />
            <span>Show closed</span>
          </label>
          <button
            className="icon-button"
            title="Check again"
            aria-label="Check for new reports"
            disabled={busy}
            onClick={() => void run(refresh)}
          >
            <RefreshCw size={15} />
          </button>
        </span>
      </div>
      {!shown.length && (
        <GhostEmpty title={closed ? "No reports" : "No open reports"} rows={3}>
          New reports will show up here.
        </GhostEmpty>
      )}
      {shown.map((report) => (
        <details key={report.id} className="security-report">
          <summary>
            {report.title} · {report.closed ? "Closed" : "Open"}
          </summary>
          <p>
            {new Date(report.createdAt * 1000).toLocaleString()} · Canvas{" "}
            {report.version} · {report.id}
          </p>
          <pre>{report.details}</pre>
          <p>Reporter contact: {report.contact || "Not provided"}</p>
          <button
            className="button"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await actions.setSecurityReportStatus(
                  report.id,
                  !report.closed,
                );
                await refresh();
              })
            }
          >
            {report.closed ? "Reopen report" : "Close report"}
          </button>
          <button
            className="button"
            onClick={() => {
              saveFile(
                new Blob([JSON.stringify(report, null, 2)], {
                  type: "application/json",
                }),
                `canvas-security-${report.id}.json`,
              );
            }}
          >
            Download private report
          </button>
          {report.closed &&
            (confirm === report.id ? (
              <>
                <p>
                  Delete this closed report from the live inbox? Existing
                  backups may still contain it.
                </p>
                <button
                  className="button"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await actions.deleteSecurityReport(report.id);
                      setConfirm("");
                      await refresh();
                    })
                  }
                >
                  Confirm delete report
                </button>
                <button className="button" onClick={() => setConfirm("")}>
                  Cancel deletion
                </button>
              </>
            ) : (
              <button
                className="button"
                disabled={busy}
                onClick={() => setConfirm(report.id)}
              >
                Delete closed report
              </button>
            ))}
        </details>
      ))}
      {error && (
        <p className="ws-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
