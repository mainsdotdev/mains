import { createContext, type ReactNode } from "react";
import type { ConversationSettings } from "@mains/contracts/run-settings";
import type { Companion, FileEditorPane } from "./layout";

export type ChatDraft = { selection?: string; settings?: ConversationSettings };
export type OpenSplit = (pane: Companion | { kind: "preview" }, draft?: ChatDraft) => void;
export const AddChatQuoteContext = createContext<((runId: string, text: string) => void) | null>(null);
export const OpenSplitContext = createContext<OpenSplit | null>(null);
export const OpenWorkspaceEditorPaneContext = createContext<((pane: FileEditorPane) => void) | null>(null);
export const OpenWorkspaceReviewPaneContext = createContext<((workspaceId: string) => void) | null>(null);

export const PaneChromeContext = createContext<{
  grip: ReactNode;
  minimize: ReactNode;
  position: number;
  closeMate?: () => void;
  closeChat?: ReactNode;
  canCloseChat?: boolean;
  multipleWorkspaceChats?: boolean;
  /** A remaining editor must save before it takes over the primary route. */
  prepareNextEditor?: () => Promise<string | null | false>;
} | null>(null);

// Resource hosts stay mounted when the split is hidden or a different chat
// takes over. Only their surrounding tracks and controls change.
export const PreviewLayoutContext = createContext<{
  active: boolean;
  visible: string[];
  browserId?: string;
  browserPosition?: number;
  browserFocused?: boolean;
  wrap(id: string, content: ReactNode, browser?: boolean): ReactNode;
} | null>(null);
