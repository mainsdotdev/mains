import { Note, Picture, Review, Page } from "@/components/ui/icons";
import { getTabTitle } from "./run-tab";
import { EditorTab } from "./editor-tab";
import { IssueTab } from "./issue-tab";
import { SignalTab } from "./signal-tab";
import { NoteTab } from "./note-tab";
import { BaseTab } from "./base-tab";
import type { Run } from "../types";
import type { IssueWithEntity, SignalWithEntity } from "@/lib/redux/api";
import type { ReviewTab as ReviewTabType } from "@/lib/redux/slices/workspaceSlice";
import { TabStrip } from "@/components/ui";
import { getProviderVariantById, type ProviderVariant } from "@/lib/provider-variants";
import { useIsMobile } from "@/lib/platform";
import { ProviderIcon } from "./provider-icon";
import { MobileTabSwitcher, type MobileTab } from "./mobile-tab-switcher";
import { isPreviewableImagePath } from "../lib/previewable-image";
import { ProjectChatHeader } from "./project-chat-header";

const EMPTY_NOTE_TABS: ReviewTabType[] = [];

interface WorkspaceTabsProps {
  conversation?: Run;
  reviewTabOpen?: boolean;
  onSelectReviewTab?: () => void;
  onCloseReviewTab?: (event: React.MouseEvent) => void;
  activeTab: "editor" | string;
  hasSelectedFile?: boolean;
  fileName?: string;
  issueTabs: IssueWithEntity[];
  signalTabs?: SignalWithEntity[];
  noteTabs?: ReviewTabType[];
  onSelectEditorTab: () => void;
  onSelectRunTab: (runId: string) => void;
  onArchiveRun?: (runId: string) => void;
  onSelectIssueTab: (entityId: string) => void;
  onCloseIssueTab: (entityId: string, e: React.MouseEvent) => void;
  onSelectSignalTab?: (entityId: string) => void;
  onCloseSignalTab?: (entityId: string, e: React.MouseEvent) => void;
  onSelectNoteTab?: (noteId: string) => void;
  onCloseNoteTab?: (noteId: string, e: React.MouseEvent) => void;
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
  signalTabs = [],
  variant,
  noteTabs = EMPTY_NOTE_TABS,
  onSelectEditorTab,
  onSelectRunTab,
  onArchiveRun,
  onSelectIssueTab,
  onCloseIssueTab,
  onSelectSignalTab,
  onCloseSignalTab,
  onSelectNoteTab,
  onCloseNoteTab,
  onCloseEditorTab,
  onSelectNewRunTab,
}: WorkspaceTabsProps) {
  const isMobile = useIsMobile();
  const hasWorkspaceTabs = !!hasSelectedFile || !!issueTabs.length || !!signalTabs.length || !!noteTabs.length || reviewTabOpen;
  const conversationHeader = <ProjectChatHeader
    title={conversation ? getTabTitle(conversation) : "New chat"}
    run={conversation}
    variant={(conversation && getProviderVariantById(conversation.providerId ?? "")?.variant) ?? variant ?? "codex"}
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
    signalTabs.forEach((s) => {
      mobileTabs.push({
        id: `signal:${s.signal.entityId}`,
        label: s.entity.title || "Signal",
        icon: <ProviderIcon provider={s.signal.source} />,
        group: "Signals",
        onSelect: () => onSelectSignalTab?.(s.signal.entityId),
        onClose: (e) => onCloseSignalTab?.(s.signal.entityId, e),
      });
    });
    noteTabs.forEach((n) => {
      mobileTabs.push({
        id: `note:${n.id}`,
        label: n.title,
        icon: <Note className="size-4" />,
        group: "Notes",
        onSelect: () => onSelectNoteTab?.(n.id),
        onClose: (e) => onCloseNoteTab?.(n.id, e),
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
            isFirst
            onClick={onSelectEditorTab}
            hasFile={hasSelectedFile}
            fileName={fileName}
            onClose={onCloseEditorTab}
          />
        ),

        ...issueTabs.map((issue, i) => {
          const tabId = `issue:${issue.issue.entityId}`;
          return (
            <IssueTab
              key={tabId}
              issue={issue}
              isActive={activeTab === tabId}
              isFirst={!hasSelectedFile && i === 0}
              onClick={() => onSelectIssueTab(issue.issue.entityId)}
              onClose={(e) => onCloseIssueTab(issue.issue.entityId, e)}
            />
          );
        }),

        ...signalTabs.map((signal, i) => {
          const tabId = `signal:${signal.signal.entityId}`;
          return (
            <SignalTab
              key={tabId}
              signal={signal}
              isActive={activeTab === tabId}
              isFirst={!hasSelectedFile && issueTabs.length === 0 && i === 0}
              onClick={() => onSelectSignalTab?.(signal.signal.entityId)}
              onClose={(e) => onCloseSignalTab?.(signal.signal.entityId, e)}
            />
          );
        }),

        ...noteTabs.map((note, i) => {
          const tabId = `note:${note.id}`;
          return (
            <NoteTab
              key={tabId}
              review={note}
              isActive={activeTab === tabId}
              isFirst={!hasSelectedFile && issueTabs.length === 0 && signalTabs.length === 0 && i === 0}
              onClick={() => onSelectNoteTab?.(note.id)}
              onClose={(e) => onCloseNoteTab?.(note.id, e)}
            />
          );
        }),

        reviewTabOpen && <BaseTab key="review" isActive={activeTab === "review"}
          isFirst={!hasSelectedFile && !issueTabs.length && !signalTabs.length && !noteTabs.length}
          role="tab" ariaLabel="Review" label="Review" icon={<Review className="size-4" />}
          onClick={() => onSelectReviewTab?.()} onClose={onCloseReviewTab} closeLabel="Close Review tab" />,
      ]}
    </TabStrip>
  );

  return <>{tabs}{conversationHeader}</>;
}
