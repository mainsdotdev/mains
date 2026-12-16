import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { useGetPlaybookQuery, useGetPlaybooksQuery } from "@/lib/redux/api/playbooksApi";
import { closePlaybookTab, openPlaybookTab, updatePlaybookTab, type PlaybookTab, type PlaybookTabPatch } from "@/lib/redux/slices/playbooksSlice";
import { appApi, getTransport } from "@/lib/transport";
import type { PlaybookEditorHandle } from "../components/playbook-editor";
import { undoFileIds, type TabEdits } from "../lib/draft-edits";
import { PLAYBOOKS_PATH, playbookHref } from "../lib/navigation";

const empty: PlaybookTab[] = [];

// Only the active editor is mounted. Keep undo stacks in the owning Playbooks
// session, across tab switches and outside Redux and persistent storage.
function useTabEdits(tabs: PlaybookTab[]) {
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

export function usePlaybookTabs(ownerKey: string) {
  const { playbookId } = useParams();
  const [params] = useSearchParams();
  const runId = params.get("history") || undefined;
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const editor = useRef<PlaybookEditorHandle>(null);
  const view = useAppSelector(state => state.playbooks.byOwner[ownerKey]);
  const tabs = view?.tabs ?? empty;
  const edits = useTabEdits(tabs);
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
    if (!playbookId) return;
    if (missing) dispatch(closePlaybookTab({ ownerKey, id: playbookId }));
    else if (title != null) dispatch(openPlaybookTab({ ownerKey, id: playbookId, title, runId }));
  }, [dispatch, ownerKey, playbookId, title, missing, runId]);

  // Other clients can rename or remove a background tab's playbook.
  const byId = useMemo(() => directory.currentData && new Map(directory.currentData.map(item => [item.id, item])),
    [directory.currentData]);
  useLayoutEffect(() => {
    if (!byId || directory.isFetching || directory.isError) return;
    for (const tab of tabs) {
      if (tab.id === playbookId) continue;
      const saved = byId.get(tab.id);
      if (!saved) dispatch(closePlaybookTab({ ownerKey, id: tab.id }));
      else if (tab.title !== saved.title) dispatch(updatePlaybookTab({ ownerKey, id: tab.id, patch: { title: saved.title } }));
    }
  }, [byId, directory.isFetching, directory.isError, tabs, playbookId, dispatch, ownerKey]);

  const updateTab = useCallback((patch: PlaybookTabPatch) => {
    if (playbookId) dispatch(updatePlaybookTab({ ownerKey, id: playbookId, patch }));
  }, [dispatch, ownerKey, playbookId]);

  const visit = useCallback((tab?: PlaybookTab, replace = false) => {
    navigate(tab ? playbookHref(tab.id, tab.runId) : PLAYBOOKS_PATH, { replace });
  }, [navigate]);
  const select = useCallback((id: string) => {
    if (id === (playbookId ?? "")) return;
    const finish = () => {
      const next = openTabs.current.find(tab => tab.id === id);
      if (next || !id) visit(next);
    };
    if (editor.current) editor.current.beforeLeave(finish);
    else finish();
  }, [playbookId, visit]);
  const close = useCallback((id: string) => {
    if (!id) {
      visit(tabs.find(tab => tab.id === view?.lastId) ?? tabs.at(-1), true);
      return;
    }
    const finish = () => {
      dispatch(closePlaybookTab({ ownerKey, id }));
      if (id !== playbookId) return;
      const remaining = openTabs.current;
      const index = remaining.findIndex(tab => tab.id === id);
      visit(remaining[index + 1] ?? remaining[index - 1], true);
    };
    if (id === playbookId && editor.current) editor.current.beforeLeave(finish);
    else finish();
  }, [dispatch, ownerKey, playbookId, tabs, view?.lastId, visit]);
  const removed = () => {
    if (playbookId) dispatch(closePlaybookTab({ ownerKey, id: playbookId }));
    visit(undefined, true);
  };

  return { editor, edits, tabs, current, playbookId, book, updateTab, select, close, removed };
}
