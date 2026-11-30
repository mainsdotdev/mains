import { useCallback } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { atlasPageHref } from "@mains/contracts/atlas";
import { toast } from "@/components/ui";
import { extractErrorMessage } from "@/lib/extract-error-message";
import { useGetAccountQuery } from "@/lib/redux/api/accountApi";
import { useAppSelector } from "@/lib/redux/hooks";
import { requestAtlasPage } from "../lib/page-actions";

export function useOpenAtlasPage() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { currentData: account } = useGetAccountQuery();
  const backendId = useAppSelector((state) => state.backends.activeBackendId);
  const ownerKey = useAppSelector((state) => state.workspace.composerContextKey);

  return useCallback(async (pageId: string) => {
    try {
      if (new URLSearchParams(window.location.search).has("browserChatOverlay")) {
        const response = await window.api.browserChat.postAction({ type: "openAtlasPage", ownerKey, pageId });
        if (!response.success) throw new Error(response.error);
        return;
      }
      if (pathname === "/atlas" || pathname.startsWith("/atlas/")) {
        if (!account) throw new Error("Account unavailable");
        requestAtlasPage({ ownerKey: JSON.stringify([backendId ?? "local", account.id]), id: pageId });
        return;
      }
      await navigate(atlasPageHref(pageId));
    } catch (error) {
      toast.error(extractErrorMessage(error, "Failed to open Atlas page"));
    }
  }, [navigate, pathname, account, backendId, ownerKey]);
}
