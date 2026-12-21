import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { sendErrorReport } from "./api.ts";
import { watchErrors } from "./errors/watch.ts";
import "./styles.css";

watchErrors(window, sendErrorReport);

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
