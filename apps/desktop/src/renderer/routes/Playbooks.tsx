import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button, Muted } from "@/components/ui";
import { useAppSelector } from "@/lib/redux/hooks";
import { useGetAccountQuery } from "@/lib/redux/api/accountApi";
import { usePlaybookSupportQuery } from "@/lib/redux/api/playbooksApi";
import { useSetMainHeader } from "@/hooks/use-main-header";
import { useAssistantUpdates } from "@/features/assistants/hooks/use-assistant-updates";
import { PlaybookLibrary } from "@/features/playbooks/components/playbook-library";
import { PlaybookEditor } from "@/features/playbooks/components/playbook-editor";
import { PlaybookTabs } from "@/features/playbooks/components/playbook-tabs";
import { usePlaybookTabs } from "@/features/playbooks/hooks/use-playbook-tabs";
import type { CanvasCopy } from "@/features/playbooks/lib/canvas-copy";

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
  return <PlaybookSession key={ownerKey} ownerKey={ownerKey} accountId={account.currentData.id} />;
}

function PlaybookSession({ ownerKey, accountId }: { ownerKey: string; accountId: string }) {
  // Share canvas items across tabs only within this backend and account.
  const [clipboard, setClipboard] = useState<CanvasCopy>();
  const { tabs, current, book, editor, edits, playbookId, select, close, updateTab, removed } = usePlaybookTabs(ownerKey);
  const header = useMemo(() => tabs.length ? <PlaybookTabs tabs={tabs} activeId={playbookId}
    onSelect={select} onClose={close} /> : null, [tabs, playbookId, select, close]);
  useSetMainHeader(header, !!playbookId && tabs[0]?.id === playbookId);

  if (playbookId && book.isError && !book.currentData) return <LoadError onRetry={() => void book.refetch()} />;
  if (playbookId && book.currentData === null) return <div className="flex h-full flex-col items-center justify-center gap-3">
    <Muted>Playbook not found</Muted>
    <Button variant="secondary" onClick={() => select("")}>All playbooks</Button>
  </div>;
  if (playbookId && !book.currentData) return <Loading />;
  return <div className="h-full" id="playbook-panel" role={tabs.length ? "tabpanel" : undefined}
    aria-labelledby={tabs.length ? `playbook-tab-${playbookId ?? ""}` : undefined}>
    {playbookId && book.currentData
      ? <PlaybookEditor key={playbookId} ref={editor} book={book.currentData} accountId={accountId} tabEdits={edits}
        clipboard={clipboard} onCopy={setClipboard}
        tab={current} onTabChange={updateTab} onRemoved={removed} />
      : <PlaybookLibrary tabEdits={edits} />}
  </div>;
}
