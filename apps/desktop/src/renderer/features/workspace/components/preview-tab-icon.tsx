import { Page, Plugin, PullRequest } from "@/components/ui/icons";
import { Compass } from "@/components/ui/icons/space";
import { useMcpAppInstances } from "@/hooks/use-mcp-app-panel";
import { cn } from "@/lib/cn";
import type { PreviewTab } from "@/lib/redux/slices/previewSlice";
import { BrowserTabIcon } from "./browser-tab-strip";
import { DOC_TYPE_ICONS } from "./document-viewer/doc-type-icons";
import { McpAppTabIcon } from "./mcp-app-tab-icon";

function AppIcon({ id, className }: { id: string; className: string }) {
  const instance = useMcpAppInstances().find(item => item.document?.id === id);
  return instance?.document && instance.scope
    ? <McpAppTabIcon app={instance.document.app} providerId={instance.scope.providerId} className={className} />
    : <Plugin aria-hidden className={className} />;
}

export function PreviewTabIcon({ tab, split, className }: { tab: PreviewTab; split?: boolean; className?: string }) {
  const size = cn("size-4 shrink-0", className);
  if (tab.kind === "browser") return <BrowserTabIcon {...tab} tabId={tab.id} fallbackIcon={split ? Compass : undefined} className={size} />;
  if (tab.kind === "app") return <AppIcon id={tab.id} className={size} />;
  const Icon = tab.kind === "document" ? DOC_TYPE_ICONS[tab.doc.docType] ?? Page : PullRequest;
  return <Icon aria-hidden className={size} />;
}
