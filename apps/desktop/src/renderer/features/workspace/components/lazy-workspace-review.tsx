import { lazy, Suspense, useState, type ComponentProps } from "react";
import { ErrorBoundary } from "@/components/ui";

type Review = typeof import("./workspace-review").WorkspaceReview;
let loaded: Review | undefined;

async function loadReview() {
  const { WorkspaceReview } = await import("./workspace-review");
  loaded = WorkspaceReview;
  return { default: WorkspaceReview };
}

export function preloadWorkspaceReview() {
  // A speculative failure should not interrupt the current conversation.
  if (!loaded) void loadReview().catch(() => {});
}

function ReviewContent(props: ComponentProps<Review>) {
  // React.lazy remembers rejections. A boundary retry remounts this component
  // with a fresh loader, while a successfully loaded viewer opens immediately.
  const [Viewer] = useState(() => loaded ?? lazy(loadReview));
  return (
    <Suspense fallback={
      <div role="status" className="flex h-full items-center justify-center text-xs text-primary-500">
        Loading changes…
      </div>
    }>
      <Viewer {...props} />
    </Suspense>
  );
}

export function LazyWorkspaceReview(props: ComponentProps<Review>) {
  return (
    <ErrorBoundary level="route">
      <ReviewContent {...props} />
    </ErrorBoundary>
  );
}
