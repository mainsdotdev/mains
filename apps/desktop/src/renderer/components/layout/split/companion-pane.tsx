import { lazy, Suspense, useCallback, useContext, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import { useStore } from "react-redux";
import { ErrorBoundary, Muted, Text, toast } from "@/components/ui";
import { FileIconComponent, Review } from "@/components/ui/icons";
import { ClosePaneButton } from "./close-pane-button";
import { useActiveSpace, ActiveSpaceOverrideProvider } from "@/hooks/use-active-space";
import { CompanionContext } from "@/hooks/pane-context";
import { EditorToolbarHost, useEditorToolbarHost } from "@/components/layout/split/editor-toolbar-host";
import type { AtlasPageEditorHandle } from "@/features/atlas/components/atlas-page-editor";
import type { PlaybookEditorHandle } from "@/features/playbooks/components/playbook-editor";
import type { CanvasCopy } from "@/features/playbooks/lib/canvas-copy";
import { useTabEdits } from "@/features/playbooks/hooks/use-playbook-tabs";
import { useGetPlaybookQuery } from "@/lib/redux/api/playbooksApi";
import { useGetWorkspaceQuery } from "@/lib/redux/api/workspaceApi";
import { LazyWorkspaceReview } from "@/features/workspace/components/lazy-workspace-review";
import { PlaybookSessionContext } from "@/features/playbooks/components/playbook-session";
import { getTransport } from "@/lib/transport";
import { cn } from "@/lib/cn";
import { useAppDispatch } from "@/lib/redux/hooks";
import type { RootState } from "@/lib/redux";
import { clearSelectedFile, closeReviewTab, forgetWorkspaceChatDraft } from "@/lib/redux/slices/workspaceSlice";
import { closePlaybookTab, openPlaybookTab, updatePlaybookTab, type PlaybookTab, type PlaybookTabPatch } from "@/lib/redux/slices/playbooksSlice";
import { ShellHeader } from "../shell-header";
import { PaneChromeContext } from "./context";
import { hidePane, type Layout, type Companion } from "./layout";

import { clearWorkspaceTransientUploads } from "@/features/workspace/hooks/use-transient-uploads";

const AtlasPageEditor = lazy(() => import("@/features/atlas/components/atlas-page-editor"));
const PlaybookEditor = lazy(() => import("@/features/playbooks/components/playbook-editor").then(m => ({ default: m.PlaybookEditor })));
const AssistantCompanion = lazy(() => import("@/features/assistants/components/assistant-companion").then(m => ({ default: m.AssistantCompanion })));
const WorkspaceChatCompanion = lazy(() => import("@/features/workspace/components/workspace-chat-companion").then(m => ({ default: m.WorkspaceChatCompanion })));
const EditorContent = lazy(() => import("@/features/workspace/components/editor-content").then(m => ({ default: m.EditorContent })));

export interface EditorSuccessor {
  id: string;
  flush(): Promise<boolean>;
}

function ReviewPane({ id }: { id: string }) {
  const { currentData: workspace, isFetching } = useGetWorkspaceQuery(id);
  if (!workspace) return <Muted className="p-4">{isFetching ? "Loading changes…" : "Workspace unavailable"}</Muted>;
  return <LazyWorkspaceReview workspaceId={id} rootPath={workspace.rootPath} embedded />;
}

interface Props {
  successorRef?: Ref<EditorSuccessor>;
  pane: Companion & { key: string };
  accountId: string;
  owner: string;
  groupId: string;
  setLayout(update: (current: Layout) => Layout): void;
  onChatBusy(id: string, busy: boolean): void;
  closeWorkspaceChatPane(key: string): void;
}

function BookPane({ id, title, accountId, onTitle, onRemoved, editor }: {
  id: string; title: string; accountId: string;
  onTitle(title: string): void; onRemoved(): void; editor: Ref<PlaybookEditorHandle>;
}) {
  const { currentData: book, isLoading } = useGetPlaybookQuery(id, { refetchOnMountOrArgChange: true });
  const dispatch = useAppDispatch();
  const session = useContext(PlaybookSessionContext);
  const ownerKey = session?.ownerKey;
  const saved = session?.tabs.find(item => item.id === id);
  const registered = !!saved;
  useLayoutEffect(() => {
    if (ownerKey && !registered && book) dispatch(openPlaybookTab({ ownerKey, id, title: book.title }));
  }, [dispatch, ownerKey, id, registered, book]);
  // Playbooks opened next to a conversation keep their own local view state.
  const [tab, setTab] = useState<PlaybookTab>({ id, title });
  const [clipboard, setClipboard] = useState<CanvasCopy>();
  const edits = useTabEdits([tab]);
  const update = useCallback((patch: PlaybookTabPatch) => {
    if (patch.title) onTitle(patch.title);
    if (ownerKey) {
      dispatch(updatePlaybookTab({ ownerKey, id, patch }));
      return;
    }
    setTab(current => {
      const next = { ...current, ...patch };
      if (patch.selectedIds && (patch.selectedIds.length !== 1 || patch.selectedIds[0] !== current.selectedIds?.[0])) {
        delete next.stepTest;
      }
      return next;
    });
  }, [dispatch, id, onTitle, ownerKey]);
  if (!book) return <Muted>{isLoading ? "Opening playbook…" : "Playbook unavailable"}</Muted>;
  return <PlaybookEditor ref={editor} accountId={accountId} book={book} tab={saved ?? tab} tabEdits={session?.edits ?? edits}
    clipboard={session ? session.clipboard : clipboard} onCopy={session?.setClipboard ?? setClipboard} onTabChange={update}
    onRemoved={onRemoved}
    onPaneHistory={runId => {
      if (ownerKey) dispatch(openPlaybookTab({ ownerKey, id, title, runId }));
      else setTab(current => ({ ...current, runId }));
    }} />;
}

function PagePane({ id, accountId, owner, onTitle, editor }: {
  id: string; accountId: string; owner: string;
  onTitle(title: string): void; editor: Ref<AtlasPageEditorHandle>;
}) {
  const { activeSpace } = useActiveSpace();
  const space = useMemo(() => activeSpace ? { ...activeSpace, mode: "work" as const } : null, [activeSpace]);
  return <ActiveSpaceOverrideProvider space={space}>
    <AtlasPageEditor accountId={accountId} id={id} handleRef={editor} onTitleChange={onTitle}
      draftScope={owner.startsWith('["local",') ? undefined : owner} />
  </ActiveSpaceOverrideProvider>;
}

export function CompanionPane({ pane, setLayout, owner, groupId, accountId, successorRef, onChatBusy, closeWorkspaceChatPane }: Props) {
  const chrome = useContext(PaneChromeContext);
  const session = useContext(PlaybookSessionContext);
  const dispatch = useAppDispatch();
  const store = useStore<RootState>();
  const page = useRef<AtlasPageEditorHandle>(null);
  const book = useRef<PlaybookEditorHandle>(null);
  const fileSave = useRef<() => Promise<boolean>>(null);
  const closing = useRef(false);
  useImperativeHandle(successorRef, () => ({
    id: pane.id,
    flush: () => page.current?.flush() ?? book.current?.flush() ?? Promise.resolve(true),
  }), [pane.id]);
  const toolbar = useEditorToolbarHost(pane.title);
  const key = pane.key;
  const onDraftBusy = useCallback((busy: boolean) => onChatBusy(pane.id, busy), [onChatBusy, pane.id]);
  const rename = useCallback((title: string) => {
    setLayout(current => {
      const target = current.panes.find(item => item.key === key);
      if (!target || !("title" in target) || target.title === title) return current;
      return { ...current, panes: current.panes.map(item => item === target ? { ...target, title } : item) };
    });
  }, [key, setLayout]);
  const setRunId = useCallback((id: string | null) => {
    setLayout(current => ({ ...current, panes: current.panes.map(item =>
      item.key === key && item.kind === "mate" ? { ...item, runId: id ?? undefined } : item) }));
  }, [key, setLayout]);
  const selectChatRun = useCallback((runId: string) => {
    setLayout(current => ({ ...current, panes: current.panes.map(item =>
      item.key === key && item.kind === "chat" ? { ...item, runId } : item) }));
  }, [key, setLayout]);
  const selectChatSpace = useCallback((spaceId: string) => {
    setLayout(current => ({ ...current, panes: current.panes.map(item =>
      item.key === key && item.kind === "chat" && !item.runId ? { ...item, spaceId } : item) }));
  }, [key, setLayout]);
  const transport = getTransport();
  const isChatCurrent = useCallback((id?: string) => {
    if (getTransport() !== transport || (id && id !== accountId)) return false;
    return Object.values(store.getState().preview.byOwner).some(group => group.split?.owner === owner &&
      group.split.id === groupId && group.split.layout.panes.some(item => item.key === key));
  }, [transport, accountId, store, owner, groupId, key]);
  const remove = () => {
    if (pane.kind === "playbook" && session) dispatch(closePlaybookTab({ ownerKey: session.ownerKey, id: pane.id }));
    if (pane.kind === "chat") closeWorkspaceChatPane(key);
    else setLayout(current => hidePane(current, key, true));
    if (pane.kind === "chat" && !pane.runId) {
      const backendId = store.getState().backends.activeBackendId ?? "local";
      dispatch(forgetWorkspaceChatDraft({ backendId, workspaceId: pane.workspaceId, draftId: pane.id }));
      clearWorkspaceTransientUploads(backendId, pane.workspaceId, pane.id);
    }
  };
  const close = async () => {
    if (closing.current) return;
    closing.current = true;
    const selectedFile = pane.kind === "editor" ? store.getState().workspace.selectedFile : undefined;
    try {
      const saved = page.current?.flush() ?? book.current?.flush() ?? fileSave.current?.();
      if (saved && !await saved) return;
      if (pane.kind === "editor") {
        const { activeWorkspaceId, selectedFile: currentFile } = store.getState().workspace;
        if (activeWorkspaceId !== pane.id || currentFile !== selectedFile) return;
        dispatch(clearSelectedFile());
      }
      if (pane.kind === "review") {
        if (store.getState().workspace.activeWorkspaceId !== pane.id) return;
        dispatch(closeReviewTab());
      }
      remove();
    } catch (error) { toast.error(error instanceof Error ? error.message : String(error)); }
    finally { closing.current = false; }
  };
  const closeEditor = () => void close();
  return <CompanionContext.Provider value>
    <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden rounded-2xl bg-primary dark:bg-primary-950">
      <ShellHeader divider actions={<>
        {pane.kind === "editor" && toolbar.actions}
        {chrome?.minimize}
        {(pane.kind !== "chat" || chrome?.canCloseChat) && <ClosePaneButton title={pane.title} onClose={closeEditor} />}
      </>}>
        {chrome?.grip}
        {pane.kind === "editor" || pane.kind === "review"
          ? <Text as="span" size="s" weight="medium" title={pane.title}
              className={cn("flex min-w-0 items-center gap-1.5 self-center", chrome?.grip ? "ml-1" : "ml-3")}>
              {pane.kind === "review" ? <Review aria-hidden className="size-4 shrink-0" />
                : <FileIconComponent aria-hidden fileName={pane.title.replace(/\.diff$/i, "")} className="size-4 shrink-0" />}
              <span className="truncate">{pane.title}</span>
            </Text>
          : toolbar.header}
      </ShellHeader>
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <ErrorBoundary level="route">
          <Suspense fallback={<Muted>Opening…</Muted>}>
            <EditorToolbarHost.Provider value={toolbar.host}>
              {pane.kind === "page" ? <PagePane id={pane.id} owner={owner} accountId={accountId} onTitle={rename} editor={page} />
              : pane.kind === "playbook" ? <BookPane id={pane.id} title={pane.title} accountId={accountId}
                onTitle={rename} onRemoved={remove} editor={book} />
              : pane.kind === "editor" ? <EditorContent saveRef={fileSave} />
              : pane.kind === "review" ? <ReviewPane id={pane.id} />
              : pane.kind === "chat" ? <WorkspaceChatCompanion pane={pane} accountId={accountId} visible={!!chrome}
                onTitle={rename} selectRun={selectChatRun} selectSpace={selectChatSpace} isCurrent={isChatCurrent} onDraftBusy={onDraftBusy} />
              : <AssistantCompanion assistantId={pane.id} accountId={accountId} runId={pane.runId ?? null}
                ownerKey={JSON.stringify([owner, "split-mate", groupId, pane.id, pane.runId ?? null])}
                onSelectRun={setRunId} onTitle={rename} onClose={remove} />}
            </EditorToolbarHost.Provider>
          </Suspense>
        </ErrorBoundary>
      </div>
    </div>
  </CompanionContext.Provider>;
}
