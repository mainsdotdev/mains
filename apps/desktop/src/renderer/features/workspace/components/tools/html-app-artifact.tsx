import { useState } from "react";
import type { PreviewHtmlAppPayload } from "@mains/contracts/html-apps";
import { Button, toast } from "@/components/ui";
import { useBrowserPanel } from "@/hooks/use-browser-panel";
import { useHtmlAppIcon } from "@/hooks/use-html-app-icon";
import { isElectron } from "@/lib/platform";
import { useAppSelector } from "@/lib/redux/hooks";
import { ARTIFACT_ACTION, ArtifactCard } from "./artifact-card";

export function HtmlAppArtifact({ name, app, replica }: {
  name: string;
  app: PreviewHtmlAppPayload | null;
  replica: boolean;
}) {
  const { nativeOverlay, openHtmlAppPreview } = useBrowserPanel();
  const remote = useAppSelector((state) => state.backends.activeBackendId !== null);
  const [opening, setOpening] = useState(false);
  const sourceDesktop = isElectron && !replica && !remote;
  const preview = sourceDesktop && nativeOverlay ? openHtmlAppPreview : undefined;
  const icon = useHtmlAppIcon(preview ? app : null);
  const subtitle = sourceDesktop
    ? preview && app ? "App" : "Preview unavailable"
    : "Preview from the source desktop";

  async function openPreview() {
    if (!app || !preview || opening) return;
    setOpening(true);
    try {
      await preview(app);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not preview the app.");
    } finally {
      setOpening(false);
    }
  }

  return (
    <ArtifactCard kind="app" icon={icon} name={name} subtitle={subtitle}>
      {preview && app && (
        <Button type="button" className={ARTIFACT_ACTION} onClick={() => void openPreview()} isLoading={opening}
          aria-label={`Preview ${name}`}>
          Preview
        </Button>
      )}
    </ArtifactCard>
  );
}
