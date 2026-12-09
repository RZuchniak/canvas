import { useEffect, useState } from "react";
import type { CanvasActions } from "../domain";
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
  return (
    <section aria-label="Private security reports">
      <h3>Private security reports</h3>
      <p>
        Review reports sent to{" "}
        <a
          className="text-button"
          href={`${origin}/security/report`}
          target="_blank"
          rel="noopener noreferrer"
        >
          your instance’s reporting form
        </a>
        . Reports stay on this server; no email or external notification is
        sent.
      </p>
      <button
        className="button"
        disabled={busy}
        onClick={() => void run(refresh)}
      >
        Refresh private reports
      </button>
      <label className="toggle-label">
        <input
          type="checkbox"
          checked={closed}
          onChange={(e) => setClosed(e.target.checked)}
        />
        Show closed security reports
      </label>
      {!reports.some((report) => closed || !report.closed) && (
        <p>No matching security reports.</p>
      )}
      {reports
        .filter((report) => closed || !report.closed)
        .map((report) => (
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
                const url = URL.createObjectURL(
                  new Blob([JSON.stringify(report, null, 2)], {
                    type: "application/json",
                  }),
                );
                const link = document.createElement("a");
                link.href = url;
                link.download = `canvas-security-${report.id}.json`;
                link.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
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
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
