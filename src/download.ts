/** Save a file to the user's device. */
export function saveFile(blob: Blob, name: string) {
  if (import.meta.env.MODE === "mock") {
    // The preview's host blocks downloads, so show the file instead.
    void import("./mock/savePreview").then((m) => m.showFile(blob, name));
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
