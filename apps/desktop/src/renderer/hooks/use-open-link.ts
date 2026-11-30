import { useCallback } from "react";

import { toast } from "@/components/ui";
import { extractErrorMessage } from "@/lib/extract-error-message";
import { isWeb } from "@/lib/platform";
import { useBrowserPanel } from "@/hooks/use-browser-panel";
import { atlasPageIdFromHref } from "@/features/atlas/lib/page-link";
import { useOpenAtlasPage } from "@/features/atlas/hooks/use-open-atlas-page";
import { useOpenPullRequest } from "@/features/pull-requests/hooks/use-open-pull-request";

/** Only URLs the embedded browser explicitly supports belong in its panel. */
export function isInAppBrowserUrl(rawUrl: string): boolean {
  try {
    const protocol = new URL(rawUrl).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Page references open the app editor; web URLs use the desktop browser panel
 * or the external-link fallback for unsupported schemes and web mode.
 */
export function useOpenLink(): (url: string) => Promise<void> {
  const { openUrl } = useBrowserPanel();
  const openPullRequest = useOpenPullRequest();
  const openAtlasPage = useOpenAtlasPage();

  return useCallback(
    async (url: string) => {
      try {
        const pageId = atlasPageIdFromHref(url, window.location.href);
        if (pageId) {
          await openAtlasPage(pageId);
          return;
        }
        if (openPullRequest(url)) return;
        if (!isWeb && isInAppBrowserUrl(url)) {
          await openUrl(url);
          return;
        }
        await window.api.shell.openExternal(url);
      } catch (error) {
        toast.error(extractErrorMessage(error, "Failed to open link"));
      }
    },
    [openUrl, openPullRequest, openAtlasPage],
  );
}
