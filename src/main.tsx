import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { QuickLookApp } from "./QuickLookApp";
import { SearchApp } from "./SearchApp";
import { SettingsApp } from "./SettingsApp";
import "./styles.css";

const mode = new URLSearchParams(window.location.search).get("mode");

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {mode === "settings" ? (
      <SettingsApp />
    ) : mode === "search" ? (
      <SearchApp />
    ) : mode === "quicklook" ? (
      <QuickLookApp />
    ) : (
      <App />
    )}
  </React.StrictMode>
);
