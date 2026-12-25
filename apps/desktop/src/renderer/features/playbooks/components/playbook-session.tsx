import { createContext, useMemo, useState, type ReactNode } from "react";
import { useAppSelector } from "@/lib/redux/hooks";
import type { PlaybookTab } from "@/lib/redux/slices/playbooksSlice";
import type { Entry } from "@/components/layout/split/layout";
import type { CanvasCopy } from "../lib/canvas-copy";
import { useTabEdits } from "../hooks/use-playbook-tabs";

const empty: PlaybookTab[] = [];

// The route and its companions share a clipboard. Edit histories stay keyed
// by playbook when a companion takes over the main pane.
function useSession(ownerKey: string, panes?: Entry[]) {
  const tabs = useAppSelector(state => state.playbooks.byOwner[ownerKey]?.tabs ?? empty);
  const edits = useTabEdits(tabs);
  const [clipboard, setClipboard] = useState<CanvasCopy>();
  const companions = useMemo(() => new Set(panes?.flatMap(pane =>
    pane.kind === "playbook" ? [pane.id] : [])), [panes]);
  return { ownerKey, tabs, edits, clipboard, setClipboard, companions };
}

export const PlaybookSessionContext = createContext<ReturnType<typeof useSession> | null>(null);

export function PlaybookSessionProvider({ ownerKey, panes, children }: {
  ownerKey: string; panes?: Entry[]; children: ReactNode;
}) {
  const session = useSession(ownerKey, panes);
  return <PlaybookSessionContext.Provider value={session}>{children}</PlaybookSessionContext.Provider>;
}
