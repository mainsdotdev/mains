import { useState } from "react";
import type { PreviewHtmlAppPayload } from "@mains/contracts/html-apps";
import { Button, Text, toast } from "@/components/ui";
import { AppWindow } from "@/components/ui/icons";
import { useBrowserPanel } from "@/hooks/use-browser-panel";
import { useHtmlAppIcon } from "@/hooks/use-html-app-icon";
import { isElectron } from "@/lib/platform";
import { useAppSelector } from "@/lib/redux/hooks";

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
    <div className="flex w-full max-w-transcript-bubble items-center gap-3 rounded-2xl bg-primary-50 px-3 py-2.5 dark:bg-primary-900/85">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary-100/60 dark:bg-primary-800/40">
        {icon
          ? <img src={icon} alt="" className="size-8 object-contain" draggable={false} />
          : <AppWindow className="size-5 text-primary-500 dark:text-primary-400" aria-hidden />}
      </span>
      <div className="min-w-0 flex-1">
        <Text as="div" size="sm" tone="contrast" weight="medium" className="truncate">{name}</Text>
        <Text as="div" size="xs" tone="subtle">{subtitle}</Text>
      </div>
      {preview && app && (
        <Button type="button" variant="secondary" className="shrink-0" onClick={() => void openPreview()} isLoading={opening}
          aria-label={`Preview ${name}`}>
          Preview
        </Button>
      )}
    </div>
  );
}
