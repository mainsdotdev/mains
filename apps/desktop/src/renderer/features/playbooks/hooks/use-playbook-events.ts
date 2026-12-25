import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { useNavigate } from "react-router-dom";
import { CHANNELS } from "@mains/contracts/channels";
import type { PlaybookChange } from "@mains/contracts/playbooks";
import { toast } from "@/components/ui";
import { useAppDispatch } from "@/lib/redux/hooks";
import { playbooksApi } from "@/lib/redux/api/playbooksApi";
import { getTransport, onTransportChange } from "@/lib/transport";
import { playbookHref } from "../lib/navigation";

function resultTitle(title: string) {
  const text = Array.from(title.replace(/\s+/g, " ").trim());
  return text.length > 48 ? text.slice(0, 47).join("").trimEnd() + "…" : text.join("");
}

export function usePlaybookEvents() {
  const dispatch = useAppDispatch();
  const transport = useSyncExternalStore(onTransportChange, getTransport, getTransport);
  const navigate = useNavigate();
  const open = useRef(navigate);
  useLayoutEffect(() => { open.current = navigate; }, [navigate]);
  useEffect(() => {
    const toasts = new Map<string, string>();
    const results = new Set<string>();
    const changed = new Set<string>();
    const runs = new Set<string>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      timer = undefined;
      if (getTransport() !== transport) return;
      dispatch(playbooksApi.util.invalidateTags([
        { type: "Playbooks", id: "directory" },
        ...Array.from(changed, id => ({ type: "Playbooks" as const, id })),
        ...Array.from(runs, id => ({ type: "PlaybookRuns" as const, id })),
      ]));
      changed.clear();
      runs.clear();
    };
    const off = transport.subscribe(CHANNELS.playbooks.changed, payload => {
      const event = payload as PlaybookChange;
      if (!event?.playbookId || getTransport() !== transport) return;
      changed.add(event.playbookId);
      const runId = event.runId;
      if (runId) {
        runs.add(runId);
        // A decision or a retry retires the previous attention request for this run.
        const previous = toasts.get(runId);
        if (previous && !results.has(runId)) toast.dismiss(previous);
      }
      timer ??= setTimeout(refresh, 80);
      if (event.notice && runId) {
        const notice = event.notice;
        const result = notice.kind === "result";
        const prior = toasts.get(runId);
        if (result && notice.update && !prior) return;
        if (result) results.add(runId);
        const notify = result ? toast.success : toast;
        const message = result ? resultTitle(notice.title) : `${notice.title} · ${notice.body}`;
        const id = notify(message, {
          ...(result && notice.update && { id: prior }),
          duration: 12_000,
          ...(result && notice.pageId && { secondaryAction: { label: "Open Atlas", onClick: () => {
            if (getTransport() === transport) open.current(`/atlas/${encodeURIComponent(notice.pageId!)}`);
          } } }),
          action: { label: result ? "View result" : "View run", onClick: () => {
            if (getTransport() === transport) open.current(playbookHref(event.playbookId, runId, result ? notice.stepId : undefined));
          } },
          onDismiss: value => { if (toasts.get(runId) === value) { toasts.delete(runId); results.delete(runId); } },
        });
        toasts.set(runId, id);
      }
    });
    const reconnect = transport.onStatusChange(status => {
      if (status === "connected" && getTransport() === transport) {
        dispatch(playbooksApi.util.invalidateTags(["Playbooks", "PlaybookRuns"]));
      }
    });
    return () => {
      clearTimeout(timer);
      off();
      reconnect();
      for (const id of toasts.values()) toast.dismiss(id);
    };
  }, [dispatch, transport]);
}
