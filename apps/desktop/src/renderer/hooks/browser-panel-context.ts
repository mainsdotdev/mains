import { createContext, useContext } from "react";
import type { PreviewHtmlAppPayload } from "@mains/contracts/html-apps";
import type { FloatingChatMode } from "../../shared/floating-chat";

export interface BrowserPanelContextValue {
  isOpen: boolean;
  isExpanded: boolean;
  canExpand: boolean;
  chatMode: FloatingChatMode;
  chatVisible: boolean;
  chatHost: HTMLDivElement | null;
  nativeOverlay: boolean;
  ownerKey: string;
  tabOwnerKey: string;
  composerDirectories?: string[];
  providerSpaceIds?: string[];
  open: () => void;
  newTab: () => Promise<void>;
  openUrl: (url: string) => Promise<void>;
  openHtmlFile: (filePath: string) => Promise<void>;
  openHtmlAppPreview?: (app: PreviewHtmlAppPayload) => Promise<void>;
  close: () => void;
  toggle: () => void;
  toggleExpanded: () => void;
  setChatMode: (mode: FloatingChatMode) => void;
  setChatVisible: (visible: boolean) => void;
  setChatHost: (node: HTMLDivElement | null) => void;
}

// Fast Refresh can replace a provider while its consumers are still mounted.
export const BrowserPanelContext = createContext<BrowserPanelContextValue | null>(null);

export function useBrowserPanel(): BrowserPanelContextValue {
  const ctx = useContext(BrowserPanelContext);
  return ctx ?? {
    isOpen: false,
    isExpanded: false,
    canExpand: false,
    chatMode: "input",
    chatVisible: false,
    chatHost: null,
    nativeOverlay: false,
    ownerKey: "default",
    tabOwnerKey: "default",
    open: () => {},
    newTab: async () => {},
    openUrl: async () => {},
    openHtmlFile: async () => {},
    close: () => {},
    toggle: () => {},
    toggleExpanded: () => {},
    setChatMode: () => {},
    setChatVisible: () => {},
    setChatHost: () => {},
  };
}
