import { Link } from "react-router-dom";
import { LEGACY_COPILOT_PROVIDER_ID } from "@mains/contracts/provider-ids";
import { WorkspaceProviderPage } from "@/features/workspace/components/workspace-provider-page";
import { useSpaceProviderVariant } from "@/hooks/use-space-provider-variant";
import { useActiveSpace } from "@/hooks/use-active-space";

/**
 * A mode owns one workspace page. Switching provider keeps the transcript
 * cache, open tabs, editor and the composer menu mounted.
 *
 * Renders nothing until the space queries resolve: provider resolution is
 * async, and mounting with the claude fallback would fire wrong-provider
 * queries and immediately remount once the real space arrives.
 */
export default function CodePage() {
  const { activeSpace, isLoaded } = useActiveSpace();
  const provider = useSpaceProviderVariant();

  if (!isLoaded) return <div className="h-full bg-primary dark:bg-primary-950" />;
  if (!activeSpace || (activeSpace.isArchived && activeSpace.providerId === LEGACY_COPILOT_PROVIDER_ID)) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 bg-primary px-6 text-center text-sm text-primary-500 dark:bg-primary-950">
        <p>Enable an agent in Settings to start a chat.</p>
        <Link className="text-accent underline" to="/settings">Manage agents in Settings</Link>
      </div>
    );
  }

  return (
    <WorkspaceProviderPage
      key={activeSpace.mode}
      providerId={provider.providerId}
      variant={provider.variant}
    />
  );
}
