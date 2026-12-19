import { useCallback, useContext, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { Button, Muted, Text } from "@/components/ui";
import { useAppSelector } from "@/lib/redux/hooks";
import { useGetAccountQuery } from "@/lib/redux/api/accountApi";
import { usePlaybookSupportQuery } from "@/lib/redux/api/playbooksApi";
import { useSetMainHeader } from "@/hooks/use-main-header";
import { useAssistantUpdates } from "@/features/assistants/hooks/use-assistant-updates";
import { PlaybookLibrary } from "@/features/playbooks/components/playbook-library";
import { PlaybookEditor } from "@/features/playbooks/components/playbook-editor";
import { PlaybookSessionContext, PlaybookSessionProvider } from "@/features/playbooks/components/playbook-session";
import { Playbooks } from "@/components/ui/icons";
import { ClosePaneButton } from "@/components/layout/split/close-pane-button";
import { PaneChromeContext } from "@/components/layout/split/context";
import { EditorToolbarHost, useEditorToolbarHost } from "@/components/layout/split/editor-toolbar-host";
import { usePlaybookTabs } from "@/features/playbooks/hooks/use-playbook-tabs";

function Loading() {
  return <div role="status" className="grid h-full place-items-center text-s text-primary-500">Loading playbooks…</div>;
}

function LoadError({ onRetry }: { onRetry(): void }) {
  return <div role="alert" className="flex h-full items-center justify-center gap-3 text-sm">
    Unable to load playbooks.
    <Button variant="secondary" onClick={onRetry}>Try again</Button>
  </div>;
}

export default function PlaybooksPage() {
  const session = useContext(PlaybookSessionContext);
  const navigate = useNavigate();
  const backendId = useAppSelector(state => state.backends.activeBackendId ?? "local");
  const support = usePlaybookSupportQuery();
  const account = useGetAccountQuery();
  useAssistantUpdates();
  if (support.isError || account.isError) return <LoadError onRetry={() => {
    if (support.isError) void support.refetch();
    if (account.isError) void account.refetch();
  }} />;
  if (support.currentData === false) {
    return <div className="flex h-full flex-col items-center justify-center gap-3">
      <Muted>Update this backend to use Playbooks.</Muted>
      <Button variant="secondary" onClick={() => navigate("/")}>Go to Home</Button>
    </div>;
  }
  if (!support.currentData || !account.currentData) return <Loading />;
  const ownerKey = JSON.stringify([backendId, account.currentData.id]);
  const content = <PlaybookSession accountId={account.currentData.id} />;
  return session?.ownerKey === ownerKey ? content :
    <PlaybookSessionProvider key={ownerKey} ownerKey={ownerKey}>{content}</PlaybookSessionProvider>;
}

const libraryHeader = (
  <Text as="span" size="s" weight="medium" className="flex items-center gap-2 self-center pl-3">
    <Playbooks aria-hidden className="size-4" />
    Playbooks
  </Text>
);

function PlaybookSession({ accountId }: { accountId: string }) {
  const { ownerKey, tabs, edits, clipboard, setClipboard, companions } = useContext(PlaybookSessionContext)!;
  const pane = useContext(PaneChromeContext);
  const { current, book, editor, playbookId, updateTab, close } = usePlaybookTabs(ownerKey, tabs, companions);
  const title = current?.title || book.currentData?.title || "Untitled playbook";
  const { host, header } = useEditorToolbarHost(title);
  const closeEditor = useCallback(() => void close(), [close]);
  const closeAction = useMemo(() => playbookId
    ? <ClosePaneButton title={title} onClose={closeEditor} /> : null, [playbookId, title, closeEditor]);
  useSetMainHeader(playbookId ? header : pane && libraryHeader, false, closeAction);

  if (!playbookId) return <PlaybookLibrary tabEdits={edits} />;
  if (book.isError && !book.currentData) return <LoadError onRetry={() => void book.refetch()} />;
  if (book.currentData === null) return <div className="flex h-full flex-col items-center justify-center gap-3">
    <Muted>Playbook not found</Muted>
    <Button variant="secondary" onClick={closeEditor}>All playbooks</Button>
  </div>;
  if (!book.currentData) return <Loading />;
  return <EditorToolbarHost.Provider value={host}>
    <PlaybookEditor key={playbookId} ref={editor} book={book.currentData} accountId={accountId} tabEdits={edits}
      clipboard={clipboard} onCopy={setClipboard}
      tab={current} onTabChange={updateTab} onRemoved={() => void close(true)} />
  </EditorToolbarHost.Provider>;
}
