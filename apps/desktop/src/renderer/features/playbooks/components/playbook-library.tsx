import { useMemo, useRef, useState } from "react";
import { isPlaybookTask, type PlaybookSummary } from "@mains/contracts/playbooks";
import { PageShell } from "@/components/layout/page-shell";
import { Alert, Button, Heading3, HorizontalFadeScroller, Input, LibraryLayoutToggle, Modal, ModalHeader, Muted } from "@/components/ui";
import { Calendar, Chart, Chat, Clipboard, Condition, Document, DocumentSparkle, Fork, Github, Plan, Plus, Search, Sun, Webhook } from "@/components/ui/icons";
import { Rocket, Telescope } from "@/components/ui/icons/space";
import { useGetPlaybooksQuery } from "@/lib/redux/api/playbooksApi";
import { usePlaybookLibraryActions } from "../hooks/use-playbook-library-actions";
import type { TabEdits } from "../lib/draft-edits";
import { needsPlaybookReview } from "../lib/navigation";
import { playbookTemplates, playbookTitleLimit, type PlaybookTemplate } from "../lib/templates";
import { FileInput } from "./file-card";
import { PlaybookLibraryItem, type LibraryAction } from "./playbook-library-item";

const templateIcons = {
  sun: { Icon: Sun, color: "text-[var(--viz-cat-4)]" },
  document: { Icon: Document, color: "text-[var(--viz-cat-1)]" },
  telescope: { Icon: Telescope, color: "text-[var(--viz-cat-3)]" },
  chat: { Icon: Chat, color: "text-[var(--viz-cat-5)]" },
  rocket: { Icon: Rocket, color: "text-[var(--viz-cat-2)]" },
  plan: { Icon: Plan, color: "text-accent" },
  file: { Icon: DocumentSparkle, color: "text-[var(--viz-cat-5)]" },
  parallel: { Icon: Fork, color: "text-[var(--viz-cat-1)]" },
  condition: { Icon: Condition, color: "text-violet-500" },
  webhook: { Icon: Webhook, color: "text-[var(--viz-cat-3)]" },
  chart: { Icon: Chart, color: "text-[var(--viz-cat-1)]" },
  github: { Icon: Github, color: "text-primary-800 dark:text-primary-200" },
  calendar: { Icon: Calendar, color: "text-[var(--viz-cat-2)]" },
  clipboard: { Icon: Clipboard, color: "text-[var(--viz-cat-3)]" },
};

function TemplateCard({ template, busy, loading, onStart }: {
  template: PlaybookTemplate; busy: boolean; loading: boolean; onStart(files?: File[]): void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const { Icon, color } = templateIcons[template.icon];
  const tasks = template.steps.filter(isPlaybookTask);
  const schedules = template.steps.filter(step => step.kind === "entry" && step.timing).length;
  const meta = [
    schedules > 1 ? `${schedules} schedules` : schedules === 1 && "Scheduled",
    template.steps.some(step => step.kind === "entry" && step.webhook) && "Webhook",
    template.steps.some(step => step.kind === "parallel") && "Parallel",
    template.steps.some(step => step.kind === "condition" && step.mode === "ai") && "Agent Condition",
    template.steps.some(step => step.kind === "condition" && step.mode === "rule") && "Rule",
    ...(["mate", "run"] as const).map(kind => {
      const count = tasks.filter(task => task.kind === kind).length;
      const name = kind === "mate" ? "Mate" : "Run";
      return count > 1 ? `${count} ${name}s` : count === 1 && name;
    }),
  ].filter(Boolean).join(" · ");
  return <>
    <Button
      aria-label={template.title}
      aria-description={`${meta}. ${template.description}`}
      disabled={busy}
      isLoading={loading}
      onClick={() => template.pickFiles ? input.current?.click() : onStart()}
      className="flex flex-col items-start gap-1 rounded-3xl bg-(--glass-fill-surface) p-4 text-left enabled:hover:bg-primary-200/70 dark:enabled:hover:bg-primary/10"
    >
      <span className="mb-1.5 flex w-full items-center justify-between gap-2">
        <Icon aria-hidden className={`size-5 shrink-0 ${color}`} />
        <span className="text-right text-xs text-balance text-primary-600 dark:text-primary-400">{meta}</span>
      </span>
      <span className="text-s font-medium">{template.title}</span>
      <span className="text-xs leading-4 text-primary-600 dark:text-primary-400">{template.description}</span>
    </Button>
    {template.pickFiles && <FileInput ref={input} onFiles={({ files }) => onStart(files)} />}
  </>;
}

const layoutKey = "mains.playbooks.layout";

function initialGrid() {
  try { return localStorage.getItem(layoutKey) !== "list"; }
  catch { return true; }
}

function RenameDialog({ book, busy, onRename, onClose }: {
  book: PlaybookSummary; busy: boolean; onRename(title: string): void; onClose(): void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(book.title);
  const title = name.trim();
  const valid = !!title && title !== book.title;
  return <Modal isOpen className="w-full max-w-sm" initialFocusRef={input} onClose={onClose}>
    <ModalHeader onClose={onClose}>Rename playbook</ModalHeader>
    <form className="space-y-5 px-6 pb-5" onSubmit={event => {
      event.preventDefault();
      if (valid && !busy) onRename(title);
    }}>
      <Input ref={input} aria-label="Playbook name" className="w-full" value={name} maxLength={playbookTitleLimit}
        onFocus={event => event.currentTarget.select()} disabled={busy} onChange={event => setName(event.target.value)} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={!valid} isLoading={busy}>Rename</Button>
      </div>
    </form>
  </Modal>;
}

export function PlaybookLibrary({ tabEdits }: { tabEdits: TabEdits }) {
  const [grid, setGrid] = useState(initialGrid);
  const { data: books, isError, refetch } = useGetPlaybooksQuery(grid ? { includePreview: true } : undefined,
    { refetchOnMountOrArgChange: true });
  const { busy, start, duplicate, rename, deleteBook } = usePlaybookLibraryActions(tabEdits);
  const templates = useMemo(() => playbookTemplates(), []);
  const [search, setSearch] = useState("");
  const [dialog, setDialog] = useState<{ action: "rename" | "delete"; book: PlaybookSummary }>();
  const choose = (book: PlaybookSummary, action: LibraryAction) => {
    if (action === "duplicate") void duplicate(book);
    else setDialog({ action, book });
  };
  const changeLayout = (value: boolean) => {
    setGrid(value);
    try { localStorage.setItem(layoutKey, value ? "grid" : "list"); }
    catch { /* The current view is still usable without local storage. */ }
  };
  const query = search.trim().toLowerCase();
  const visible = books?.filter(book => book.title.toLowerCase().includes(query))
    .sort((a, b) => Number(needsPlaybookReview(b)) - Number(needsPlaybookReview(a)));
  return <PageShell bottomPadded className="max-w-none px-4 text-primary-900 md:px-6 md:pt-6 dark:text-primary-100">
    <header className="mb-9">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Heading3 className="font-sf-expanded">Playbooks</Heading3>
        <Button variant="primary" className="gap-1.5" disabled={!!busy} isLoading={busy === "blank"} onClick={() => void start()}>
          <Plus className="size-4" />New playbook
        </Button>
      </div>
      <Muted className="mt-2">Combine Runs, Mates and decisions to automate repeatable tasks.</Muted>
    </header>
    <section aria-label="Playbook templates">
      <h2 className="mb-4 text-sm font-medium">Start with a template</h2>
      <HorizontalFadeScroller arrows className="scroll-px-12 overscroll-x-contain pb-2"
        contentClassName="grid grid-flow-col auto-cols-[minmax(16rem,1fr)] grid-rows-1 gap-3">
        {templates.map(template => <TemplateCard key={template.title} template={template} busy={!!busy}
          loading={busy === template} onStart={files => void start(template, files)} />)}
      </HorizontalFadeScroller>
    </section>
    <section aria-label="Saved playbooks" className="mt-10">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-medium">Your playbooks</h2>
        {(!!books?.length || !!search) && <div className="flex min-w-0 items-center gap-3">
          <LibraryLayoutToggle grid={grid} onChange={changeLayout} />
          <div className="relative min-w-0">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-primary-500" />
            <Input type="search" aria-label="Search playbooks" placeholder="Search playbooks" className="w-full rounded-full py-1.5 pl-8 text-s dark:bg-primary/5"
              value={search} onChange={event => setSearch(event.target.value)} />
          </div>
        </div>}
      </div>
      {isError ? <div role="alert" className="flex items-center gap-3 text-s text-danger">
        Could not load your playbooks. <Button variant="ghost" onClick={() => void refetch()}>Try again</Button>
      </div> : !books ? <Muted role="status">Loading playbooks…</Muted>
        : !books.length ? <Button disabled={!!busy} className="flex w-full items-center gap-3 rounded-2xl border border-dashed border-primary-300 p-4 text-left hover:bg-primary-50 dark:border-primary-700 dark:hover:bg-primary/5"
          onClick={() => void start()}>
          <span className="grid size-9 place-items-center rounded-xl bg-primary-100 dark:bg-primary/5"><Plus className="size-4" /></span>
          <span className="flex flex-col gap-1"><span className="text-s font-medium">Start from scratch</span>
            <span className="text-xs text-primary-500">Build your own playbook on a blank canvas.</span></span>
        </Button> : !visible?.length ? <Muted>No matching playbooks</Muted> :
          <ul className={grid ? "grid grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] gap-4" : undefined}>
            {visible.map(book => <PlaybookLibraryItem key={book.id} book={book} grid={grid} busy={!!busy}
              onAction={action => choose(book, action)} />)}
          </ul>}
    </section>
    {dialog?.action === "rename" && <RenameDialog book={dialog.book} busy={!!busy} onClose={() => !busy && setDialog(undefined)}
      onRename={title => void rename(dialog.book, title).then(() => setDialog(undefined))} />}
    {dialog?.action === "delete" && <Alert isOpen title="Delete playbook?"
      description={`This deletes “${dialog.book.title}”, its triggers and run history. Chats and Atlas pages will stay available.`}
      primaryButtonText="Delete" primaryButtonVariant="danger" secondaryButtonText="Cancel" isPrimaryLoading={!!busy}
      onPrimary={() => void deleteBook(dialog.book).then(() => setDialog(undefined))}
      onSecondary={() => setDialog(undefined)} />}
  </PageShell>;
}
