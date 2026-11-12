import React from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "./style.css";
import "./library-theme.css";
import "./styles/tokens.css";
import "./styles/overlays.css";
import { App } from "./app/App";
import { initializePreferences } from "./store";

const client = new QueryClient();

async function start() {
  await initializePreferences();
  createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <QueryClientProvider client={client}>
        <App />
      </QueryClientProvider>
    </React.StrictMode>,
  );
}
void start();
