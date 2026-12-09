/// <reference types="vite/client" />
// Serve bundled editor fonts from this installation, before importing the editor.
Object.assign(window, {
  EXCALIDRAW_ASSET_PATH: new URL(import.meta.env.BASE_URL, window.location.href).toString(),
});
