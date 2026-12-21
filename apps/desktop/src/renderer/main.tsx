// Must be first: in a browser (no Electron preload) this installs the window.api
// shim and points the transport at the backend over WebSocket, before any app
// module loads. No-op under Electron. See docs/design/remote-backend.md.
import "./lib/platform/web-bootstrap";
import React from "react";
import ReactDOM from "react-dom/client";
import { announceOnboardingStartup } from "./lib/onboarding-startup";
import { isMacDesktop } from "./lib/platform/platform";
import "./index.css";

if (isMacDesktop) {
  document.documentElement.classList.add("mains-macos");
}

const root = ReactDOM.createRoot(
  document.getElementById("root") as HTMLElement
);
const isBrowserChatOverlay = new URLSearchParams(window.location.search).has("browserChatOverlay");
if (!isBrowserChatOverlay) void announceOnboardingStartup();
const rootModule = isBrowserChatOverlay
  ? import("./browser-chat-app")
  : import("./App");
void rootModule.then(({ default: AppRoot }) => {
  root.render(
    <React.StrictMode>
      <AppRoot />
    </React.StrictMode>,
  );
});
