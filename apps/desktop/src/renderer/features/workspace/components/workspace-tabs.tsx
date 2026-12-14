import { Plus, Note, Picture, Review, Page } from "@/components/ui/icons";
import { RunTab, TabIcon, getTabTitle } from "./run-tab";
import { EditorTab } from "./editor-tab";
import { IssueTab } from "./issue-tab";
import { SignalTab } from "./signal-tab";
import { NoteTab } from "./note-tab";
import { BaseTab } from "./base-tab";
import type { Run } from "../types";
import type { IssueWithEntity, SignalWithEntity } from "@/lib/redux/api";
import type { ReviewTab as ReviewTabType } from "@/lib/redux/slices/workspaceSlice";
import { Button, TabStrip } from "@/components/ui";
import { cn } from "@/lib/cn";
import { getProviderVariant, getProviderVariantById, type ProviderVariant } from "@/lib/provider-variants";
import { useIsMobile } from "@/lib/platform";
import { ProviderIcon } from "./provider-icon";
import { MobileTabSwitcher, type MobileTab } from "./mobile-tab-switcher";
import { isPreviewableImagePath } from "../lib/previewable-image";
import { ConversationTab } from "./conversation-tab";

const EMPTY_NOTE_TABS: ReviewTabType[] = [];

interface WorkspaceTabsProps {
  runs: Run[];
  conversationPresentation?: "tabs" | "single";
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
  onCloseTab: (runId: string) => void;
  onToggleRunPin?: (run: Run) => void;
  onArchiveRun?: (runId: string) => void;
  onRenameRun: (runId: string, newTitle: string) => void;
  onNewRun: () => void;
  onSelectIssueTab: (entityId: string) => void;
  onCloseIssueTab: (entityId: string, e: React.MouseEvent) => void;
  onSelectSignalTab?: (entityId: string) => void;
  onCloseSignalTab?: (entityId: string, e: React.MouseEvent) => void;
  onSelectNoteTab?: (noteId: string) => void;
  onCloseNoteTab?: (noteId: string, e: React.MouseEvent) => void;
  onCloseEditorTab?: (e: React.MouseEvent) => void;
  showNewRunTab?: boolean;
  onSelectNewRunTab?: () => void;
  onCloseNewRunTab?: (e: React.MouseEvent) => void;
  variant?: ProviderVariant;
}

export function WorkspaceTabs({
  runs,
  conversationPresentation = "tabs",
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
  onCloseTab,
  onToggleRunPin,
  onArchiveRun,
  onRenameRun,
  onNewRun,
  onSelectIssueTab,
  onCloseIssueTab,
  onSelectSignalTab,
  onCloseSignalTab,
  onSelectNoteTab,
  onCloseNoteTab,
  onCloseEditorTab,
  showNewRunTab,
  onSelectNewRunTab,
  onCloseNewRunTab,
}: WorkspaceTabsProps) {
  const isMobile = useIsMobile();
  const showConversationTabs = conversationPresentation === "tabs";
  const hasWorkspaceTabs = !!hasSelectedFile || !!issueTabs.length || !!signalTabs.length || !!noteTabs.length || reviewTabOpen;
  const visibleRuns = showConversationTabs ? runs : [];
  const showDraftTab = showConversationTabs && showNewRunTab;
  const conversation = showNewRunTab ? undefined : runs[0];
  const conversationTab = !showConversationTabs && <ConversationTab key="conversation"
    title={conversation ? getTabTitle(conversation) : "New run"}
    run={conversation}
    variant={(conversation && getProviderVariantById(conversation.providerId ?? "")?.variant) ?? variant ?? "codex"}
    isActive={conversation ? activeTab === conversation.id : activeTab === "new-run"}
    isFirst={!hasWorkspaceTabs}
    onSelect={() => conversation ? onSelectRunTab(conversation.id) : onSelectNewRunTab?.()}
  />;

  if (isMobile && (showConversationTabs || hasWorkspaceTabs)) {
    // Mirrors the previous ternary's final fallback (undefined → Codex).
    const { icon, accentIcon, accentClassName } = getProviderVariant(variant ?? "codex");
    const MobileProviderIcon = accentIcon ?? icon;
    const providerIcon = (
      <MobileProviderIcon className={cn("size-4", accentClassName)} />
    );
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
    const mobileRuns = showConversationTabs ? runs : conversation ? [conversation] : [];
    mobileRuns.forEach((r) => {
      const isPinned = showConversationTabs && r.pinnedAt != null;
      const descriptor = getProviderVariantById(r.providerId ?? "") ?? getProviderVariant(variant ?? "codex");
      mobileTabs.push({
        id: r.id,
        label: getTabTitle(r),
        icon: <TabIcon run={r} variant={descriptor.variant} pinned={isPinned} />,
        group: "Runs",
        onSelect: () => onSelectRunTab(r.id),
        isPinned,
        onTogglePin: showConversationTabs && onToggleRunPin && !r.isReplica ? () => onToggleRunPin(r) : undefined,
        onClose: showConversationTabs ? () => onCloseTab(r.id) : undefined,
      });
    });
    if (showNewRunTab || (!showConversationTabs && !conversation)) {
      mobileTabs.push({
        id: "new-run",
        label: showConversationTabs ? "New Run" : "New run",
        icon: providerIcon,
        group: "Runs",
        onSelect: () => onSelectNewRunTab?.(),
        onClose: showConversationTabs ? (e) => onCloseNewRunTab?.(e) : undefined,
      });
    }
    return (
      <MobileTabSwitcher
        tabs={mobileTabs}
        activeTab={activeTab}
        onNewRun={showConversationTabs ? onNewRun : undefined}
      />
    );
  }

  const pinnedRuns = visibleRuns.filter((run) => run.pinnedAt != null);
  const unpinnedRuns = visibleRuns.filter((run) => run.pinnedAt == null);
  const hasLeadingPins = pinnedRuns.length > 0;
  const renderRunTab = (run: Run, isFirst: boolean) => (
    <RunTab key={run.id} variant={getProviderVariantById(run.providerId ?? "")?.variant ?? variant} run={run} isActive={run.id === activeTab} isFirst={isFirst}
      onClick={() => onSelectRunTab(run.id)} onClose={() => onCloseTab(run.id)}
      onTogglePin={onToggleRunPin && !run.isReplica ? () => onToggleRunPin(run) : undefined}
      onArchive={onArchiveRun ? () => onArchiveRun(run.id) : undefined}
      onRename={(newTitle) => onRenameRun(run.id, newTitle)} title={getTabTitle(run)} />
  );

  return (
    <TabStrip activeKey={activeTab}
      className={showConversationTabs ? "mr-6" : undefined}
      role={showConversationTabs ? undefined : "tablist"}
      aria-label={showConversationTabs ? undefined : "Workspace tabs"}
      createAction={showConversationTabs &&
      <Button variant="icon" onClick={onNewRun} className="p-1! rounded-lg hover:bg-primary/5!" title="New run" aria-label="New run">
        <Plus className="size-4.5" />
      </Button>
    }>
      {[
        ...pinnedRuns.map((run, index) => renderRunTab(run, index === 0)),
        hasSelectedFile && (
          <EditorTab
            key="editor"
            isActive={activeTab === "editor"}
            isFirst={!hasLeadingPins}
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
              isFirst={!hasLeadingPins && !hasSelectedFile && i === 0}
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
              isFirst={!hasLeadingPins && !hasSelectedFile && issueTabs.length === 0 && i === 0}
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
              isFirst={!hasLeadingPins && !hasSelectedFile && issueTabs.length === 0 && signalTabs.length === 0 && i === 0}
              onClick={() => onSelectNoteTab?.(note.id)}
              onClose={(e) => onCloseNoteTab?.(note.id, e)}
            />
          );
        }),

        reviewTabOpen && <BaseTab key="review" isActive={activeTab === "review"}
          isFirst={!hasLeadingPins && !hasSelectedFile && !issueTabs.length && !signalTabs.length && !noteTabs.length}
          role="tab" ariaLabel="Review" label="Review" icon={<Review className="size-4" />}
          onClick={() => onSelectReviewTab?.()} onClose={onCloseReviewTab} closeLabel="Close Review tab" />,

        conversationTab,
        ...unpinnedRuns.map((run, index) => renderRunTab(run, !hasLeadingPins && !hasWorkspaceTabs && index === 0)),
        showDraftTab && (
          <div key="new-run" className="animate-slide-in-left flex shrink basis-(--shell-tab-width) min-w-(--shell-tab-min-width)">
            <NewRunTab
              variant={variant!}
              isActive={activeTab === "new-run"}
              isFirst={!hasWorkspaceTabs && visibleRuns.length === 0}
              onClick={() => onSelectNewRunTab?.()}
              onClose={(e) => onCloseNewRunTab?.(e)}
            />
          </div>
        ),
      ]}
    </TabStrip>
  );
}

function NewRunTab({
  isActive,
  isFirst,
  variant,
  onClick,
  onClose,
}: {
  isActive: boolean;
  isFirst?: boolean;
  variant: ProviderVariant;
  onClick: () => void;
  onClose: (e: React.MouseEvent) => void;
}) {
  const { icon, accentIcon, accentClassName } = getProviderVariant(variant);
  const ProviderIcon = accentIcon ?? icon;

  return (
    <BaseTab
      isActive={isActive}
      isFirst={isFirst}
      onClick={onClick}
      onClose={onClose}
      icon={<ProviderIcon className={cn( "size-4", accentClassName)} />}
      label="New Run"
    />
  );
}
