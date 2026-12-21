import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useAppDispatch } from "@/lib/redux/hooks";
import { useGetPlaybookQuery, useGetPlaybooksQuery } from "@/lib/redux/api/playbooksApi";
import { closePlaybookTab, openPlaybookTab, updatePlaybookTab, type PlaybookTab, type PlaybookTabPatch } from "@/lib/redux/slices/playbooksSlice";
import { appApi, getTransport } from "@/lib/transport";
import type { PlaybookEditorHandle } from "../components/playbook-editor";
import { undoFileIds, type TabEdits } from "../lib/draft-edits";
import { PLAYBOOKS_PATH, playbookHref } from "../lib/navigation";

import { PaneChromeContext } from "@/components/layout/split/context";

// Keep undo stacks in the owning Playbooks session, outside persistent storage.
export function useTabEdits(tabs: Pick<PlaybookTab, "id">[]) {
  const [edits] = useState<TabEdits>(() => new Map());
  const [owner] = useState(getTransport);
  const forget = useCallback((id: string) => {
    const entry = edits.get(id);
    edits.delete(id);
    if (entry && owner === getTransport() && undoFileIds(entry.edits).length) {
      // A disconnected client leaves unreferenced files for startup cleanup.
      void appApi.playbooks.releaseUndoFiles({ id, revision: entry.revision }).catch(() => {});
    }
  }, [edits, owner]);
  useLayoutEffect(() => {
    for (const id of edits.keys()) if (!tabs.some(tab => tab.id === id)) forget(id);
  }, [tabs, edits, forget]);
  useLayoutEffect(() => () => {
    for (const id of edits.keys()) forget(id);
  }, [edits, forget]);
  return edits;
}

export function usePlaybookTabs(ownerKey: string, tabs: PlaybookTab[], companions: ReadonlySet<string>) {
  const prepareNextEditor = useContext(PaneChromeContext)?.prepareNextEditor;
  const location = useLocation();
  const { playbookId } = useParams();
  const [params] = useSearchParams();
  const runId = params.get("history") || undefined;
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const editor = useRef<PlaybookEditorHandle>(null);
  const route = useRef<string | null>(null);
  useLayoutEffect(() => {
    route.current = location.key;
    return () => { route.current = null; };
  }, [location.key]);
  // An inactive tab can close while the current editor is still saving.
  const openTabs = useRef(tabs);
  useLayoutEffect(() => { openTabs.current = tabs; }, [tabs]);
  const current = tabs.find(tab => tab.id === playbookId);
  const book = useGetPlaybookQuery(playbookId ?? "", { skip: !playbookId, refetchOnMountOrArgChange: true });
  const directory = useGetPlaybooksQuery(undefined, { skip: !tabs.length, refetchOnMountOrArgChange: true });

  // Route changes also cover templates, duplicates and links to a specific run.
  const title = book.currentData?.title;
  const missing = book.currentData === null;
  useLayoutEffect(() => {
    if (!playbookId || !route.current) return;
    if (missing) dispatch(closePlaybookTab({ ownerKey, id: playbookId }));
    else if (title != null) dispatch(openPlaybookTab({ ownerKey, id: playbookId, title, runId }));
  }, [dispatch, ownerKey, playbookId, title, missing, runId]);

  // Other clients can rename or remove a background tab's playbook.
  const byId = useMemo(() => directory.currentData && new Map(directory.currentData.map(item => [item.id, item])),
    [directory.currentData]);
  useLayoutEffect(() => {
    if (!byId || directory.isFetching || directory.isError) return;
    for (const tab of tabs) {
      if (tab.id === playbookId || companions.has(tab.id)) continue;
      const saved = byId.get(tab.id);
      if (!saved) dispatch(closePlaybookTab({ ownerKey, id: tab.id }));
      else if (tab.title !== saved.title) dispatch(updatePlaybookTab({ ownerKey, id: tab.id, patch: { title: saved.title } }));
    }
  }, [byId, directory.isFetching, directory.isError, tabs, playbookId, companions, dispatch, ownerKey]);

  const updateTab = useCallback((patch: PlaybookTabPatch) => {
    if (playbookId) dispatch(updatePlaybookTab({ ownerKey, id: playbookId, patch }));
  }, [dispatch, ownerKey, playbookId]);

  const close = useCallback(async (removed = false) => {
    if (!playbookId) return;
    const current = () => route.current === location.key;
    if (!removed && editor.current && !await editor.current.flush()) return;
    if (!current()) return;
    const nextId = await prepareNextEditor?.();
    if (!current() || nextId === false) return;
    const next = openTabs.current.find(tab => tab.id === nextId);
    // A save can refresh the query before React commits the navigation.
    // Stop that response from registering the closed editor again.
    route.current = null;
    dispatch(closePlaybookTab({ ownerKey, id: playbookId }));
    navigate(nextId ? playbookHref(nextId, next?.runId) : PLAYBOOKS_PATH, { replace: true });
  }, [dispatch, location.key, navigate, ownerKey, playbookId, prepareNextEditor]);

  return { editor, current, playbookId, book, updateTab, close };
}
