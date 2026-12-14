import "./styles/style.css";
import React from "react";
import { createRoot } from "react-dom/client";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { App } from "./app/App";
import { UpdateCenter } from "./app/updates/UpdateCenter";
import "./app/updates/updates.css";
import "./features/mail/gmail.css";
import "./features/settings/settings.css";
import "./styles/ui-consistency.css";
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <UpdateCenter>
        <App />
      </UpdateCenter>
    </ErrorBoundary>
  </React.StrictMode>,
);
