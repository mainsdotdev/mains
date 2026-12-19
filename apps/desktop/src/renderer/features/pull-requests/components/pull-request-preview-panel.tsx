import { lazy, Suspense } from "react";
import { PreviewSurface } from "@/features/workspace/components/preview-surface";
import { Text } from "@/components/ui";
import { usePreviewPanel } from "@/hooks/use-preview-panel";
import { useAppSelector } from "@/lib/redux/hooks";
import type { PreviewTab } from "@/lib/redux/slices/previewSlice";
import { runIdFromOwnerKey } from "../../../../shared/ui-state-keys";

type PullRequestPreviewTab = Extract<PreviewTab, { kind: "pull-request" }>;

const PullRequestView = lazy(() => import("./pull-request-view").then((module) => ({ default: module.PullRequestView })));

export function PullRequestPreviewPanel() {
  const preview = usePreviewPanel();
  const runId = useAppSelector((state) => state.workspace.composerContextReady
    ? runIdFromOwnerKey(state.workspace.composerContextKey, state.backends.activeBackendId ?? "local") : null);
  return preview.group.tabs.filter((tab): tab is PullRequestPreviewTab => tab.kind === "pull-request").map((tab) => {
    return <PreviewSurface key={preview.ownerKey + ":" + tab.id} id={tab.id} selected={preview.isOpen && preview.activeTab?.id === tab.id}>
      {active => <div hidden={!active} inert={!active}
        className={active ? "absolute inset-0 flex min-h-0 flex-col" : "hidden"}>
        <Suspense fallback={<div role="status" className="flex justify-center py-12"><Text size="xs" className="shine-text">Loading pull request…</Text></div>}>
          <PullRequestView prRef={tab.prRef} url={tab.url} active={active} watchRunId={runId} />
        </Suspense>
      </div>}
    </PreviewSurface>;
  });
}
