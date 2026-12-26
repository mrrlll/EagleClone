import React from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "./style.css";
import "./styles/base.css";
import "./library-theme.css";
import "./styles/tokens.css";
import "./styles/overlays.css";
import { App } from "./app/App";
import { initializePreferences } from "./store";
import { initializeExplorers } from "./explorer/explorerStore";
import { loadSettings } from "./settings/settingsStore";
import { ViewerWindow } from "./viewer/ViewerWindow";
import { loadAudioPrefs } from "./audio/audioStore";

import { listenForExitSave } from "./app/exitSave";

const client = new QueryClient();

async function start() {
  await listenForExitSave();
  const viewer = new URLSearchParams(location.search).get("viewer");
  if (viewer) loadSettings();
  else {
    void loadAudioPrefs();
    await initializeExplorers(await initializePreferences());
  }
  createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <QueryClientProvider client={client}>
        {viewer ? <ViewerWindow assetId={viewer} /> : <App />}
      </QueryClientProvider>
    </React.StrictMode>,
  );
}
void start();
