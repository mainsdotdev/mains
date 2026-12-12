import { Link } from "react-router-dom";
import { LEGACY_COPILOT_PROVIDER_ID } from "@mains/contracts/provider-ids";
import { WorkspaceProviderPage } from "@/features/workspace/components/workspace-provider-page";
import { useSpaceProviderVariant } from "@/hooks/use-space-provider-variant";
import { useActiveSpace } from "@/hooks/use-active-space";

/**
 * Unified agent workspace route — hosts every provider. Which provider it
 * drives comes from the active space (`space.providerId`). Provider or mode
 * changes remount the page via `key`, so run UI state cannot leak into a
 * different experience.
 *
 * Renders nothing until the space queries resolve: provider resolution is
 * async, and mounting with the claude fallback would fire wrong-provider
 * queries and immediately remount once the real space arrives.
 */
export default function CodePage() {
  const { activeSpace, isLoaded } = useActiveSpace();
  const provider = useSpaceProviderVariant();

  if (!isLoaded) return null;
  if (!activeSpace || (activeSpace.isArchived && activeSpace.providerId === LEGACY_COPILOT_PROVIDER_ID)) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-sm text-primary-500">
        <p>Select an agent in the sidebar to start a chat.</p>
        <Link className="text-accent underline" to="/settings">Manage agents in Settings</Link>
      </div>
    );
  }

  return (
    <WorkspaceProviderPage
      key={`${provider.providerId}:${activeSpace.mode}`}
      providerId={provider.providerId}
      variant={provider.variant}
    />
  );
}
