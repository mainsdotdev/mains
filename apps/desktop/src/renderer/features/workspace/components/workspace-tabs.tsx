import { Note, Picture, Review, Page } from "@/components/ui/icons";
import { getTabTitle } from "./run-tab";
import { EditorTab } from "./editor-tab";
import { IssueTab } from "./issue-tab";
import { BaseTab } from "./base-tab";
import type { Run } from "../types";
import type { IssueWithEntity } from "@/lib/redux/api";
import { TabStrip } from "@/components/ui";
import { getProviderVariantById, type ProviderVariant } from "@/lib/provider-variants";
import { useIsMobile } from "@/lib/platform";
import { ProviderIcon } from "./provider-icon";
import { MobileTabSwitcher, type MobileTab } from "./mobile-tab-switcher";
import { isPreviewableImagePath } from "../lib/previewable-image";
import { ProjectChatHeader } from "./project-chat-header";

interface WorkspaceTabsProps {
  conversation?: Run;
  reviewTabOpen?: boolean;
  onSelectReviewTab?: () => void;
  onCloseReviewTab?: (event: React.MouseEvent) => void;
  activeTab: "editor" | string;
  hasSelectedFile?: boolean;
  fileName?: string;
  issueTabs: IssueWithEntity[];
  onSelectEditorTab: () => void;
  onSelectRunTab: (runId: string) => void;
  onArchiveRun?: (runId: string) => void;
  onSelectIssueTab: (entityId: string) => void;
  onCloseIssueTab: (entityId: string, e: React.MouseEvent) => void;
  onCloseEditorTab?: (e: React.MouseEvent) => void;
  onSelectNewRunTab?: () => void;
  variant?: ProviderVariant;
}

export function WorkspaceTabs({
  conversation,
  reviewTabOpen = false,
  onSelectReviewTab,
  onCloseReviewTab,
  activeTab,
  hasSelectedFile,
  fileName,
  issueTabs,
  variant,
  onSelectEditorTab,
  onSelectRunTab,
  onArchiveRun,
  onSelectIssueTab,
  onCloseIssueTab,
  onCloseEditorTab,
  onSelectNewRunTab,
}: WorkspaceTabsProps) {
  const isMobile = useIsMobile();
  const hasWorkspaceTabs = !!hasSelectedFile || !!issueTabs.length || reviewTabOpen;
  const conversationHeader = <ProjectChatHeader
    title={conversation ? getTabTitle(conversation) : "New chat"}
    run={conversation}
    variant={(conversation && getProviderVariantById(conversation.providerId ?? "")?.variant) ?? variant ?? "codex"}
    previousProviderIds={conversation?.previousProviderIds}
    isActive={conversation ? activeTab === conversation.id : activeTab === "new-run"}
    onSelect={() => conversation ? onSelectRunTab(conversation.id) : onSelectNewRunTab?.()}
    onArchive={conversation && onArchiveRun ? () => onArchiveRun(conversation.id) : undefined}
  />;

  if (!hasWorkspaceTabs) return conversationHeader;

  if (isMobile) {
    const mobileTabs: MobileTab[] = [];
    if (hasSelectedFile) {
      mobileTabs.push({
        id: "editor",
        label: fileName || "Editor",
        icon: fileName && isPreviewableImagePath(fileName)
          ? <Picture className="size-4" />
          : <Page className="size-4" />,
        group: "Editor",
        onSelect: onSelectEditorTab,
        onClose: onCloseEditorTab,
      });
    }
    issueTabs.forEach((it) => {
      const label =
        it.issue.number != null
          ? `#${it.issue.number} ${it.entity.title || ""}`
          : it.entity.title || "Issue";
      mobileTabs.push({
        id: `issue:${it.issue.entityId}`,
        label,
        icon: <ProviderIcon provider={it.issue.provider} />,
        group: "Issues",
        onSelect: () => onSelectIssueTab(it.issue.entityId),
        onClose: (e) => onCloseIssueTab(it.issue.entityId, e),
      });
    });
    if (reviewTabOpen) mobileTabs.push({ id: "review", label: "Review", icon: <Review className="size-4" />, group: "Review",
      onSelect: () => onSelectReviewTab?.(), onClose: onCloseReviewTab });
    return (
      <>
        <MobileTabSwitcher tabs={mobileTabs} activeTab={activeTab} />
        {conversationHeader}
      </>
    );
  }

  const tabs = (
    <TabStrip activeKey={activeTab} className="flex-initial" role="tablist" aria-label="Workspace tabs">
      {[
        hasSelectedFile && (
          <EditorTab
            key="editor"
            isActive={activeTab === "editor"}
            onClick={onSelectEditorTab}
            hasFile={hasSelectedFile}
            fileName={fileName}
            onClose={onCloseEditorTab}
          />
        ),

        ...issueTabs.map((issue) => {
          const tabId = `issue:${issue.issue.entityId}`;
          return (
            <IssueTab
              key={tabId}
              issue={issue}
              isActive={activeTab === tabId}
              onClick={() => onSelectIssueTab(issue.issue.entityId)}
              onClose={(e) => onCloseIssueTab(issue.issue.entityId, e)}
            />
          );
        }),

        reviewTabOpen && <BaseTab key="review" isActive={activeTab === "review"}
          role="tab" ariaLabel="Review" label="Review" icon={<Review className="size-4" />}
          onClick={() => onSelectReviewTab?.()} onClose={onCloseReviewTab} closeLabel="Close Review tab" />,
      ]}
    </TabStrip>
  );

  return <>{tabs}{conversationHeader}</>;
}
