// Serve bundled editor fonts from this installation, before importing the editor.
Object.assign(window, {
  EXCALIDRAW_ASSET_PATH: new URL("/", window.location.href).toString(),
});
