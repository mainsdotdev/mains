import { useEffect, useState } from "react";
import type { HtmlAppIconTarget } from "../../shared/html-apps";

export function useHtmlAppIcon(target: HtmlAppIconTarget | null, ready = true): string | null {
  const tabId = target && "tabId" in target ? target.tabId : null;
  const runId = target && "runId" in target ? target.runId : null;
  const artifactId = target && "artifactId" in target ? target.artifactId : null;
  const key = tabId ? `tab:${tabId}` : runId ? `artifact:${runId}:${artifactId}` : null;
  const [resolved, setResolved] = useState<{ key: string; icon: string | null } | null>(null);

  useEffect(() => {
    const api = window.api?.htmlApps;
    const request = tabId ? { tabId } : runId && artifactId ? { runId, artifactId } : null;
    if (!api?.getIcon || !request || !key || !ready) return;

    let latest = 0;
    const refresh = async () => {
      const current = ++latest;
      const result = await api.getIcon(request).catch(() => null);
      if (current === latest) setResolved({ key, icon: result?.success ? result.data : null });
    };
    const unsubscribe = api.onIconsChanged(refresh);
    void refresh();
    return () => {
      latest++;
      unsubscribe();
    };
  }, [artifactId, key, ready, runId, tabId]);

  return resolved && resolved.key === key ? resolved.icon : null;
}
