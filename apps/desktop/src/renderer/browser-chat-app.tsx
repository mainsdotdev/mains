import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { ErrorBoundary, Toaster } from "@/components/ui";
import { ReduxProvider } from "@/providers/redux-provider";
import { KeyboardShortcutsProvider } from "@/providers/keyboard-shortcuts-provider";
import { BrowserChatWindowProvider, useBrowserPanel } from "@/hooks/use-browser-panel";
import { ActiveSpaceOverrideProvider } from "@/hooks/use-active-space";
import { McpAppToolOpenerProvider } from "@/hooks/use-mcp-app-tool-opener";
import type { McpAppToolOpen } from "@mains/contracts/mcp-apps";
import { WorkspaceProviderPage } from "@/features/workspace/components/workspace-provider-page";
import { AssistantChat } from "@/features/assistants/components/assistant-chat";
import { getProviderVariantById } from "@/lib/provider-variants";
import { applyGlassEffects } from "@/lib/app-themes";
import { scheduleAppReady } from "@/lib/app-ready";
import { useAppDispatch } from "@/lib/redux/hooks";
import { persistor } from "@/lib/redux";
import { mirrorRunQueue, type ConversationQueue } from "@/lib/redux/slices/runQueueSlice";
import {
  setActiveTab,
  setDraftText,
  setSelectedCollectionId,
  setWorkspaceModel,
  setConversationSettings,
  setContextItemsForKey,
} from "@/lib/redux/slices/workspaceSlice";
import type { ContextItem } from "@/features/workspace/lib/composer-context";
import { deserializeBrowserChatUploads } from "@/features/workspace/lib/upload-bridge";
import { setTransientUploadsForOwner } from "@/features/workspace/hooks/use-transient-uploads";
import { isBrowserChatInteractiveTarget } from "@/features/workspace/lib/browser-chat-pointer";
import type { BrowserChatContext } from "../shared/browser-chat-window";

// Both renderers read the same saved UI state on boot. Only the main renderer
// may write it; a second redux-persist writer would race drafts and tab state.
persistor.pause();

function ChatHost() {
  const { setChatHost } = useBrowserPanel();
  return <div ref={setChatHost} className="pointer-events-none absolute inset-0" />;
}

function SyncContext({ context }: { context: BrowserChatContext }) {
  useEffect(scheduleAppReady, []);
  const navigate = useNavigate();
  const location = useLocation();
  const dispatch = useAppDispatch();
  const openTool = useCallback((result: McpAppToolOpen, automatic = false) => {
    void window.api.browserChat.postAction({ type: "openMcpApp", ownerKey: context.ownerKey, result, automatic });
  }, [context.ownerKey]);

  useLayoutEffect(() => {
    if (location.pathname !== context.route) navigate(context.route, { replace: true });
  }, [context.route, location.pathname, navigate]);

  useLayoutEffect(() => {
    if (location.pathname !== context.route) return;
    if (!context.assistant) {
      dispatch(setActiveTab(context.activeTab));
      dispatch(setWorkspaceModel({ providerId: context.providerId, model: context.selectedModel }));
      if (context.conversationSettings) dispatch(setConversationSettings({ key: context.ownerKey, settings: context.conversationSettings }));
      dispatch(setSelectedCollectionId(context.selectedCollectionId));
      dispatch(mirrorRunQueue({ ownerKey: context.ownerKey, queue: context.runQueue as ConversationQueue | undefined }));
    }
    dispatch(setContextItemsForKey({ key: context.ownerKey, items: context.contextItems as ContextItem[] }));
  }, [context, dispatch, location.pathname]);

  // The child owns live typing. Parent context messages echo the previous
  // keystroke asynchronously, so applying each echo would undo fast typing.
  // A different composer owner starts from its saved draft in the main window.
  useLayoutEffect(() => {
    dispatch(setDraftText({ key: context.ownerKey, text: context.draft }));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [context.ownerKey, context.draftRevision, dispatch]);

  useLayoutEffect(() => {
    setTransientUploadsForOwner(
      context.ownerKey,
      deserializeBrowserChatUploads(context.uploads),
    );
  // The payload is cloned on every context message. Only a new upload version
  // should replace File objects and revoke their image preview URLs.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [context.ownerKey, context.uploadsVersion]);

  const variant = context.assistant ? null : getProviderVariantById(context.providerId)?.variant;
  return (
    <BrowserChatWindowProvider context={context}>
      <ChatHost />
      <McpAppToolOpenerProvider openTool={openTool}><Routes>
        {context.assistant ? <Route path="/assistants" element={
          <AssistantChat key={context.ownerKey} assistant={context.assistant} welcome={context.welcome}
            selectedRunId={context.selectedRunId} browserWindow={context}
            onSelectRun={runId => { if (runId) void window.api.browserChat.postAction({ type: "selectRun", ownerKey: context.ownerKey, runId }); }}
            onOpenDetails={() => { void window.api.browserChat.postAction({ type: "assistantPanel", ownerKey: context.ownerKey, tab: "profile" }); }}
            onOpenChats={() => { void window.api.browserChat.postAction({ type: "assistantPanel", ownerKey: context.ownerKey, tab: "chats" }); }} />
        } /> : variant && <>
          <Route path="/code" element={<WorkspaceProviderPage providerId={context.providerId} variant={variant} browserChatOnly />} />
          <Route path="/code/runs/:runId" element={<WorkspaceProviderPage providerId={context.providerId} variant={variant} browserChatOnly />} />
          <Route path="/code/:workspaceId" element={<WorkspaceProviderPage providerId={context.providerId} variant={variant} browserChatOnly />} />
        </>}
      </Routes></McpAppToolOpenerProvider>
    </BrowserChatWindowProvider>
  );
}

function usePassThroughMouse() {
  useEffect(() => {
    let last: "card" | "portal" | "none" | null = null;
    const update = (region: "card" | "portal" | "none") => {
      if (last === region) return;
      last = region;
      void window.api.browserChat.setInteractive(region !== "none");
    };
    const onMove = (event: MouseEvent) => {
      const element = document.elementFromPoint(event.clientX, event.clientY);
      update(element?.closest("[data-floating-chat-surface]")
        ? "card"
        : isBrowserChatInteractiveTarget(element, document) ? "portal" : "none");
    };
    const onLeave = () => update("none");
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseleave", onLeave);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseleave", onLeave);
      update("none");
    };
  }, []);
}

function applyParentTheme(context: BrowserChatContext) {
  const root = document.documentElement;
  root.classList.toggle("dark", context.dark);
  applyGlassEffects(document, context.glassEffects === true);
  root.style.cssText = context.rootStyle;
  let style = document.getElementById("mains-app-theme");
  if (!context.themeCss) {
    style?.remove();
    return;
  }
  if (!style) {
    style = document.createElement("style");
    style.id = "mains-app-theme";
    document.head.appendChild(style);
  }
  if (style.textContent !== context.themeCss) style.textContent = context.themeCss;
}

export default function BrowserChatApp() {
  const [context, setContext] = useState<BrowserChatContext | null>(null);
  usePassThroughMouse();

  useEffect(() => {
    let disposed = false;
    let receivedEvent = false;
    const off = window.api.browserChat.onContext((next) => {
      if (!disposed) {
        receivedEvent = true;
        setContext(next);
      }
    });
    void window.api.browserChat.getContext().then((response) => {
      if (!disposed && !receivedEvent && response?.success && response.data) {
        setContext(response.data);
      }
    });
    return () => {
      disposed = true;
      off();
    };
  }, []);

  useLayoutEffect(() => {
    if (context) applyParentTheme(context);
  }, [context]);

  if (!context) return null;
  return (
    <ErrorBoundary level="app">
      <ReduxProvider>
        <ActiveSpaceOverrideProvider space={context.assistant ? null : context.activeSpace}>
          <MemoryRouter initialEntries={[context.route]}>
            <KeyboardShortcutsProvider>
              <SyncContext context={context} />
              <Toaster />
            </KeyboardShortcutsProvider>
          </MemoryRouter>
        </ActiveSpaceOverrideProvider>
      </ReduxProvider>
    </ErrorBoundary>
  );
}
