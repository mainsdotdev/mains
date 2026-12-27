import { createContext } from "react";

// Only the focused pane should respond to document-wide shortcuts.
export const PaneFocusContext = createContext(true);
// Minimized panes stay mounted but hidden.
export const PaneVisibleContext = createContext(true);
export const CompanionContext = createContext(false);
// Split Mate chats own their draft and attachments without claiming the main
// route's composer, browser captures or right panel.
export const ComposerOwnerContext = createContext<string | undefined>(undefined);
