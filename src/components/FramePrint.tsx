import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { exportToSvg } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { Printer } from "lucide-react";
import { Modal } from "../App";
import { loadBoardAssets } from "../store";

type PrintPage = { id: string; name: string; url: string };

export function FramePrint({
  api,
  boardId,
  title,
  onClose,
}: {
  api: ExcalidrawImperativeAPI;
  boardId: string;
  title: string;
  onClose: () => void;
}) {
  const [frames] = useState(() =>
    api.getSceneElements().filter((element) => element.type === "frame"),
  );
  const [selected, setSelected] = useState(() =>
    frames.map((frame) => frame.id),
  );
  const [pages, setPages] = useState<PrintPage[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef(0);
  const urls = useRef<string[]>([]);
  const discardPreview = () => {
    urls.current.forEach((url) => URL.revokeObjectURL(url));
    urls.current = [];
    setPages([]);
  };
  useEffect(
    () => () => {
      generation.current++;
      urls.current.forEach((url) => URL.revokeObjectURL(url));
    },
    [],
  );
  const prepare = async () => {
    const request = ++generation.current;
    const created: string[] = [];
    setBusy(true);
    setError("");
    discardPreview();
    try {
      // Resolve authenticated images before taking the export snapshot. Missing
      // images must fail visibly rather than produce an incomplete workshop PDF.
      const assets = await loadBoardAssets(boardId);
      const files = { ...api.getFiles() };
      for (const asset of assets)
        files[asset.id] = {
          id: asset.id as never,
          dataURL: asset.dataURL as never,
          mimeType: asset.mimeType as never,
          created: Date.now(),
        };
      const elements = api.getSceneElements();
      const appState = api.getAppState();
      const prepared: PrintPage[] = [];
      for (const id of selected) {
        const frame = elements.find(
          (element) => element.id === id && element.type === "frame",
        );
        if (!frame || frame.type !== "frame")
          throw new Error(
            "A selected frame was removed. Close and reopen frame export.",
          );
        const svg = await exportToSvg({
          elements,
          appState: {
            ...appState,
            exportBackground: true,
            exportEmbedScene: false,
            exportWithDarkMode: false,
            exportScale: 1,
          },
          files,
          exportingFrame: frame,
        });
        const url = URL.createObjectURL(
          new Blob([svg.outerHTML], { type: "image/svg+xml" }),
        );
        created.push(url);
        const image = new Image();
        image.src = url;
        await image.decode();
        prepared.push({
          id,
          name: frame.name || `Frame ${prepared.length + 1}`,
          url,
        });
      }
      if (request !== generation.current) {
        created.forEach((url) => URL.revokeObjectURL(url));
        return;
      }
      urls.current = created;
      setPages(prepared);
    } catch (failure) {
      created.forEach((url) => URL.revokeObjectURL(url));
      if (request === generation.current)
        setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (request === generation.current) setBusy(false);
    }
  };
  return (
    <>
      <Modal title="Print frames / PDF" onClose={onClose}>
        <p className="muted">
          Choose frames in board order. Each frame fits one landscape page. Use
          your browser’s print dialog to print or save a PDF.
        </p>
        <fieldset className="frame-print-options" disabled={busy}>
          <legend>Frames to export</legend>
          {frames.map((frame, index) => (
            <label key={frame.id}>
              <input
                type="checkbox"
                checked={selected.includes(frame.id)}
                onChange={(event) => {
                  const next = event.target.checked
                    ? [...selected, frame.id]
                    : selected.filter((id) => id !== frame.id);
                  setSelected(
                    frames
                      .filter((item) => next.includes(item.id))
                      .map((item) => item.id),
                  );
                  discardPreview();
                }}
              />
              {frame.name || `Frame ${index + 1}`}
            </label>
          ))}
        </fieldset>
        {error && <p role="alert">{error}</p>}
        <div className="frame-print-actions">
          <button
            className="button"
            disabled={busy || !selected.length}
            onClick={() => void prepare()}
          >
            {busy ? "Preparing frames…" : "Prepare preview"}
          </button>
          <button
            className="button primary"
            disabled={busy || !pages.length}
            onClick={() => window.print()}
          >
            <Printer size={16} /> Print / Save PDF
          </button>
        </div>
        {pages.length > 0 && (
          <div className="frame-print-preview" aria-label="Frame print preview">
            <p className="muted">
              {pages.length} {pages.length === 1 ? "page" : "pages"} ready. This
              preview captures the board when prepared.
            </p>
            {pages.map((page) => (
              <figure key={page.id}>
                <img src={page.url} alt={page.name} />
                <figcaption>{page.name}</figcaption>
              </figure>
            ))}
          </div>
        )}
      </Modal>
      {pages.length > 0 &&
        createPortal(
          <div className="frame-print-document" aria-hidden="true">
            {pages.map((page) => (
              <section className="frame-print-page" key={page.id}>
                <h1>{title}</h1>
                <h2>{page.name}</h2>
                <img src={page.url} alt={page.name} />
              </section>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
