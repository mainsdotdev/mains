import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { atlasPageHref } from "@mains/contracts/atlas";
import { toast, type UploadedFile } from "@/components/ui";
import { useBrowserChatPublisher } from "@/hooks/use-browser-chat-publisher";
import { useBrowserPanel } from "@/hooks/use-browser-panel";
import { useMcpAppPanel } from "@/hooks/use-mcp-app-panel";
import { useAppDispatch } from "@/lib/redux/hooks";
import { setContextItemsForKey, setDraftText } from "@/lib/redux/slices/workspaceSlice";
import { useOpenChatMention } from "@/features/workspace/hooks/use-open-chat-mention";
import { setTransientUploadsForOwner } from "@/features/workspace/hooks/use-transient-uploads";
import type { ContextItem } from "@/features/workspace/lib/composer-context";
import { deserializeBrowserChatUploads } from "@/features/workspace/lib/upload-bridge";
import type { AssistantBrowserChatContext, AssistantBrowserChatInput } from "../../../../shared/browser-chat-window";

type ChatContent = Pick<AssistantBrowserChatContext, "assistant" | "selectedRunId" | "welcome" |
  "ownerKey" | "draft" | "draftRevision" | "contextItems" | "pendingMessage" | "submitting" | "failure">;

/** The main window owns Mate delivery, including a retry after the browser is collapsed. */
export function AssistantBrowserChatHost({ content, files, onSubmit, onSelectRun, onOpenChats, onOpenDetails }: {
  content: ChatContent;
  files: UploadedFile[];
  onSubmit(input: AssistantBrowserChatInput): void;
  onSelectRun(runId: string): void;
  onOpenChats(): void;
  onOpenDetails(): void;
}) {
  const { isExpanded, chatVisible, ownerKey, chatMode, setChatMode, openHtmlAppPreview } = useBrowserPanel();
  const visible = isExpanded && chatVisible && ownerKey === content.ownerKey;
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const openChat = useOpenChatMention();
  const openTool = useMcpAppPanel()?.openTool;
  useBrowserChatPublisher(visible ? { ...content, route: "/assistants", mode: chatMode } : null, files);

  useEffect(() => window.api.browserChat.onAction(action => {
    if (action.type === "mode" || action.type === "pagePointerDown") {
      if (visible && action.type === "mode") setChatMode(action.mode);
      if (visible && action.type === "pagePointerDown" && chatMode === "details") setChatMode("input");
      return;
    }
    if (!("ownerKey" in action) || action.ownerKey !== content.ownerKey) return;
    switch (action.type) {
      case "assistantSubmit": onSubmit(action); break;
      case "draft": dispatch(setDraftText({ key: action.ownerKey, text: action.draft })); break;
      case "uploads": setTransientUploadsForOwner(action.ownerKey, deserializeBrowserChatUploads(action.uploads)); break;
      case "contextItems": dispatch(setContextItemsForKey({ key: action.ownerKey, items: action.items as ContextItem[] })); break;
      case "assistantPanel":
        if (action.tab === "chats") onOpenChats(); else onOpenDetails();
        break;
      case "selectRun":
        if (content.welcome?.runId === action.runId) onSelectRun(action.runId);
        break;
      case "openAtlasPage": void navigate(atlasPageHref(action.pageId)); break;
      case "openChat": void openChat(action.runId); break;
      case "openMcpApp":
        if (action.result.runId === content.selectedRunId) openTool?.(action.result, action.automatic);
        break;
      case "openHtmlApp":
        if (action.app.runId === content.selectedRunId) void openHtmlAppPreview?.(action.app).catch(error =>
          toast.error(error instanceof Error ? error.message : "Could not preview the app."));
        break;
    }
  }), [visible, chatMode, setChatMode, content.ownerKey, content.selectedRunId, content.welcome?.runId,
    dispatch, navigate, openChat, onSubmit, onSelectRun, onOpenChats, onOpenDetails, openTool, openHtmlAppPreview]);
  return null;
}
