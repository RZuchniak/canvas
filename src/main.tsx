import "./assets";
import React from "react";
import { createRoot } from "react-dom/client";
import CanvasEntry from "./CanvasEntry";
import "@excalidraw/excalidraw/index.css";
import "./styles.css";
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <CanvasEntry />
  </React.StrictMode>,
);
