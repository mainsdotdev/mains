import type { IssueWithEntity, SignalWithEntity } from "@/lib/redux/api";
import type { ReviewTab } from "@/lib/redux/slices/workspaceSlice";
import type { Run } from "../types";

/** Matches the leading tab in WorkspaceTabs, including pinned workspace chats. */
export function isFirstWorkspaceTabActive(params: {
  selectedFile: unknown | null | undefined;
  activeTab: "editor" | string;
  openIssueTabs: IssueWithEntity[];
  openSignalTabs: SignalWithEntity[];
  openNoteTabs: ReviewTab[];
  runs: Run[];
  pinnedRunsFirst: boolean;
  showNewRunTab?: boolean;
  reviewTabOpen?: boolean;
}): boolean {
  const {
    selectedFile,
    activeTab,
    openIssueTabs,
    openSignalTabs,
    openNoteTabs,
    runs,
    pinnedRunsFirst,
    showNewRunTab,
    reviewTabOpen,
  } = params;

  const pinnedRun = pinnedRunsFirst ? runs.find((run) => run.pinnedAt != null) : undefined;
  if (pinnedRun) return activeTab === pinnedRun.id;
  if (selectedFile) {
    return activeTab === "editor";
  }
  if (openIssueTabs.length > 0) {
    return activeTab === `issue:${openIssueTabs[0].issue.entityId}`;
  }
  if (openSignalTabs.length > 0) {
    return activeTab === `signal:${openSignalTabs[0].signal.entityId}`;
  }
  if (openNoteTabs.length > 0) {
    return activeTab === `note:${openNoteTabs[0].id}`;
  }
  if (reviewTabOpen) return activeTab === "review";
  if (runs.length > 0) {
    return activeTab === runs[0].id;
  }
  if (showNewRunTab) {
    return activeTab === "new-run";
  }
  return false;
}
