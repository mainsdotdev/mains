import type { BrowserTabViewModel } from "../components/browser-tab-strip";
import type { PreviewTab } from "@/lib/redux/slices/previewSlice";

export function browserPreviewTab(tab: Pick<BrowserTabViewModel, "tabId" | "title" | "faviconUrl" | "isLoading" | "isCrashed" | "isHtmlPreview">): Extract<PreviewTab, { kind: "browser" }> {
  return { kind: "browser", id: tab.tabId, title: tab.title || "New tab", faviconUrl: tab.faviconUrl,
    isLoading: tab.isLoading, isCrashed: tab.isCrashed, ...(tab.isHtmlPreview ? { isHtmlPreview: true } : {}) };
}
