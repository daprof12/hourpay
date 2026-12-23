import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../../../design-system/tokens.css";
import "./app.css";
import { App } from "./App";

// Theme follows the OS unless the user picked one in My Profile → Appearance.
const saved = localStorage.getItem("hp.theme");
if (saved === "light" || saved === "dark") document.documentElement.setAttribute("data-theme", saved);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
