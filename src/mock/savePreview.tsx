import { useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Copy } from "lucide-react";
import { Modal } from "../App";
import { toast } from "../toast";

// The preview runs in a host that blocks file downloads. Rather than fail,
// show what would have been saved so it can still be kept by hand.
let root: Root | null = null;

export function showFile(blob: Blob, name: string) {
  const image = blob.type.startsWith("image/");
  const text = /^(text\/|application\/json)/.test(blob.type) || /\.(json|csv|svg|txt)$/i.test(name);
  if (!image && !text) {
    toast({
      tone: "info",
      message: `Downloads are turned off in this preview, so ${name} can't be saved here. The real app saves it to your device.`,
    });
    return;
  }
  if (!root) {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  }
  root.render(
    <FilePreview
      key={Date.now()}
      blob={blob}
      name={name}
      image={image}
      onClose={() => root?.render(null)}
    />,
  );
}

function FilePreview({
  blob,
  name,
  image,
  onClose,
}: {
  blob: Blob;
  name: string;
  image: boolean;
  onClose(): void;
}) {
  const [url] = useState(() => URL.createObjectURL(blob));
  const [content, setContent] = useState("");
  useEffect(() => {
    if (!image) void blob.text().then(setContent);
    return () => URL.revokeObjectURL(url);
  }, []);
  const copy = () =>
    navigator.clipboard
      .writeText(content)
      .then(() => toast.success("Copied to your clipboard"))
      .catch(() =>
        toast.error(
          "This preview can't reach your clipboard. Select the text and copy it instead.",
        ),
      );
  return (
    <Modal title={name} className="file-preview" onClose={onClose}>
      <p className="file-preview-note">
        {image
          ? "Downloads are turned off in this preview. Right-click the image and choose Save image as to keep it. The real app saves it to your device."
          : "Downloads are turned off in this preview, so here's the file to copy. The real app saves it to your device."}
      </p>
      {image ? (
        <div className="file-preview-image">
          <img src={url} alt={name} />
        </div>
      ) : (
        <>
          <pre className="file-preview-text">
            {content.length > 40000
              ? content.slice(0, 40000) + "\n…"
              : content}
          </pre>
          <div className="file-preview-actions">
            <button className="button primary" onClick={copy}>
              <Copy size={15} /> Copy
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
