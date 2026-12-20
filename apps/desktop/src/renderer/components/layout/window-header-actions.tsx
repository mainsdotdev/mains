import type { WorkspaceChatPane } from "./split/layout";
import { NewMenuButton } from "./new-menu-button";
import { ChatActionsMenu } from "@/features/workspace/components/chat-actions-menu";
import { useMeasuredLayoutWidth } from "@/hooks/use-layout-width-vars";
import { LAYOUT_TOGGLE_WIDTH_VAR } from "@/lib/layout";

export function WindowHeaderActions({ showChatActions, previewOpen, browserEnabled, newChat }: {
  showChatActions: boolean;
  previewOpen: boolean;
  browserEnabled: boolean;
  newChat?: Pick<WorkspaceChatPane, "workspaceId" | "spaceId">;
}) {
  const controlsRef = useMeasuredLayoutWidth(LAYOUT_TOGGLE_WIDTH_VAR);

  return (
    <div
      data-layout-toggle=""
      ref={controlsRef}
      className="pointer-events-none fixed z-(--z-panel-toggle) flex h-(--shell-header-height) items-center gap-1 *:pointer-events-auto"
      style={{ top: "calc(var(--shell-header-top) + env(safe-area-inset-top))", right: "0.8125rem" }}
    >
      {showChatActions && <ChatActionsMenu aboveBrowser={previewOpen} />}
      <NewMenuButton previewOpen={previewOpen} browserEnabled={browserEnabled} newChat={newChat} />
    </div>
  );
}
