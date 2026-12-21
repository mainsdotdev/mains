import { createContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { toast } from "@/components/ui";
import { isRunTab } from "@/features/workspace/lib/repo-utils";
import type { WorkspaceState } from "@/lib/redux/slices/workspaceSlice";
import { isRunOwnerKey, isWorkspaceDraftOwnerKey } from "../../../../shared/ui-state-keys";
import { useCreateTerminalMutation, useGetTerminalSessionsQuery } from "@/lib/redux/api/terminalApi";
import type { Workspace } from "@/lib/redux/api/workspaceApi";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { requestTerminal, selectTerminal, terminalWorkspaceKey } from "@/lib/redux/slices/terminalSlice";
import { hidePane, type TerminalPane } from "./layout";
import type { SplitController } from "./use-split-layout";

interface TerminalActions {
  scope: string;
  isOpen: boolean;
  create(): Promise<void>;
  toggle(): void;
}

export const TerminalActionsContext = createContext<TerminalActions | null>(null);

// During server navigation the destination workspace can precede its chat.
// Keep the request pending until the destination owns the split.
export function isTerminalOwnerReady(workspace: WorkspaceState, backend: string): boolean {
  const { activeTab, activeWorkspaceId, composerContextKey } = workspace;
  if (!activeWorkspaceId) return false;
  if (activeTab === "editor" && workspace.workspaceViewNeedsDefaultRun && !workspace.selectedFile) return false;
  if (isRunTab(activeTab)) return isRunOwnerKey(composerContextKey, backend, activeTab);
  const run = activeTab === "review" ? workspace.reviewRunId : activeTab === "editor" ? workspace.previousNonEditorTab : null;
  return isWorkspaceDraftOwnerKey(composerContextKey, backend, activeWorkspaceId) ||
    (!!run && isRunOwnerKey(composerContextKey, backend, run));
}

export function useTerminalPanes(workspaceId?: string) {
  const { currentData, isError, refetch } = useGetTerminalSessionsQuery(undefined, {
    skip: !workspaceId,
    selectFromResult: ({ currentData, isError }) => ({ currentData, isError }),
  });
  const panes = useMemo<TerminalPane[]>(() => (currentData ?? [])
    .filter(session => session.workspaceId === workspaceId)
    .map(({ id, title, instanceId }) => ({ kind: "terminal", id, title, instanceId })), [currentData, workspaceId]);
  return { panes, loaded: !!currentData, isError, refetch };
}

export function useTerminalActions(
  workspace: Pick<Workspace, "id" | "name" | "rootPath"> | undefined,
  catalog: ReturnType<typeof useTerminalPanes>,
  split: SplitController,
): TerminalActions | null {
  const dispatch = useAppDispatch();
  const backend = useAppSelector(state => state.backends.activeBackendId ?? "local");
  const key = terminalWorkspaceKey(backend, workspace?.id ?? "");
  const selected = useAppSelector(state => state.terminal.selectedByWorkspace[key]);
  const pending = useAppSelector(state => state.terminal.pendingByWorkspace[key]);
  const [create, creation] = useCreateTerminalMutation();
  const { layout, open, setLayout, preview, capacity } = split;
  const enabled = !!workspace && !!open;
  const requested = pending?.find(id => catalog.panes.some(pane => pane.id === id));
  const target = catalog.panes.find(pane => pane.id === requested);

  useLayoutEffect(() => {
    if (!enabled || !open || !target) return;
    open(target);
    dispatch(selectTerminal({ key, id: target.id }));
  }, [enabled, open, key, target, dispatch]);

  const start = useCallback(async (initial: boolean) => {
    if (!workspace) return;
    try {
      // Two shortcut presses while the first shell starts attach to one PTY.
      // New always gets a distinct process, even with an open terminal.
      const { session } = await create({
        id: initial ? `terminal-${workspace.id}` : `terminal-${crypto.randomUUID()}`,
        cwd: workspace.rootPath,
        workspaceId: workspace.id,
        workspaceName: workspace.name,
      }).unwrap();
      dispatch(requestTerminal({ key, id: session.id }));
    } catch (error) {
      toast.error(typeof error === "string" ? error : "Could not create terminal.");
    }
  }, [create, workspace, dispatch, key]);

  const last = catalog.panes.find(pane => pane.id === selected) ?? catalog.panes.at(-1);
  // A shortcut during startup must wait for any existing shells to arrive.
  const waiting = useRef<string | null>(null);
  useEffect(() => {
    if (!enabled || waiting.current !== key || catalog.isError) {
      waiting.current = null;
      return;
    }
    if (!catalog.loaded) return;
    waiting.current = null;
    if (last) open(last);
    else if (!creation.isLoading) void start(true);
  }, [enabled, key, catalog.loaded, catalog.isError, last, open, creation.isLoading, start]);

  if (!enabled) return null;
  const paneKey = last && "terminal:" + last.id;
  const isOpen = !!paneKey && !preview.isExpanded && layout.recent.slice(-capacity).includes(paneKey);
  return {
    scope: key,
    isOpen,
    create: () => start(false),
    toggle() {
      if (isOpen && paneKey) setLayout(current => hidePane(current, paneKey));
      else if (last) open(last);
      else if (catalog.isError) {
        void catalog.refetch();
        toast.error("Could not load terminals. Retrying…");
      } else if (!catalog.loaded) waiting.current = key;
      else if (!creation.isLoading) void start(true);
    },
  };
}
