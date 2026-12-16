import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { PageShell } from "@/components/layout/page-shell";
import { Button, Heading3, HorizontalFadeScroller, Input, Muted } from "@/components/ui";
import { Chat, ChevronLeft, Clock, Document, Plan, Playbooks, Plus, Search, Sun } from "@/components/ui/icons";
import { Rocket, Telescope } from "@/components/ui/icons/space";
import { errorText } from "@/features/assistants/lib/assistant-ui";
import { useCreatePlaybookMutation, useGetPlaybooksQuery } from "@/lib/redux/api/playbooksApi";
import { getTransport } from "@/lib/transport";
import { needsPlaybookReview, playbookHref } from "../lib/navigation";
import { timeLabel } from "../lib/steps";
import { newPlaybook, playbookTemplates, type PlaybookTemplate } from "../lib/templates";
import { PlaybookStatusBadge } from "./playbook-status-badge";

const templateIcons = {
  sun: { Icon: Sun, color: "text-[var(--viz-cat-4)]" },
  document: { Icon: Document, color: "text-[var(--viz-cat-1)]" },
  telescope: { Icon: Telescope, color: "text-[var(--viz-cat-3)]" },
  chat: { Icon: Chat, color: "text-[var(--viz-cat-5)]" },
  rocket: { Icon: Rocket, color: "text-[var(--viz-cat-2)]" },
  plan: { Icon: Plan, color: "text-accent" },
};

export function PlaybookLibrary() {
  const navigate = useNavigate();
  const { currentData: books, isError, refetch } = useGetPlaybooksQuery(undefined, { refetchOnMountOrArgChange: true });
  const [create, creating] = useCreatePlaybookMutation();
  const templates = useMemo(() => playbookTemplates(), []);
  const [search, setSearch] = useState("");
  const pending = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const query = search.trim().toLowerCase();
  const visible = books?.filter(book => book.title.toLowerCase().includes(query))
    .sort((a, b) => Number(needsPlaybookReview(b)) - Number(needsPlaybookReview(a)));
  async function start(template?: PlaybookTemplate) {
    if (pending.current) return;
    const owner = getTransport();
    pending.current = true;
    try {
      const result = await create(newPlaybook(template));
      if (mounted.current && result.data && getTransport() === owner) navigate(playbookHref(result.data.id));
    } finally { pending.current = false; }
  }
  return <PageShell bottomPadded className="max-w-none px-4 text-primary-900 md:px-6 md:pt-6 dark:text-primary-100">
    <header className="mb-9">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Heading3 className="font-sf-expanded">Playbooks</Heading3>
        <Button variant="primary" className="gap-1.5" isLoading={creating.isLoading} onClick={() => void start()}>
          <Plus className="size-4" />New playbook
        </Button>
      </div>
      <Muted className="mt-2">Connect your Mates and run repeatable tasks together.</Muted>
    </header>
    {creating.error != null && <p role="alert" className="mb-4 text-s text-danger">{errorText(creating.error)}</p>}
    <section aria-label="Playbook templates">
      <h2 className="mb-4 text-sm font-medium">Start with a template</h2>
      <HorizontalFadeScroller arrows className="scroll-px-12 overscroll-x-contain pb-2" contentClassName="flex w-max min-w-full gap-3">
        {templates.map(template => {
          const { Icon, color } = templateIcons[template.icon];
          return (
            <Button
              key={template.title}
              aria-description={template.description}
              disabled={creating.isLoading}
              onClick={() => void start(template)}
              className="flex min-h-24 min-w-64 flex-1 flex-col items-start justify-center gap-3 rounded-3xl bg-(--glass-fill-surface) px-4 py-2 text-left focus-visible:ring-accent/40"
            >
              <Icon aria-hidden className={`size-5 ${color}`} />
              <span className="whitespace-nowrap text-s text-primary-800 dark:text-primary-200">{template.title}</span>
            </Button>
          );
        })}
      </HorizontalFadeScroller>
    </section>
    <section aria-label="Saved playbooks" className="mt-10">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-medium">Your playbooks</h2>
        {(!!books?.length || !!search) && <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-primary-500" />
          <Input type="search" aria-label="Search playbooks" placeholder="Search playbooks" className="rounded-full py-1.5 pl-8 text-s dark:bg-primary/5"
            value={search} onChange={event => setSearch(event.target.value)} />
        </div>}
      </div>
      {isError ? <div role="alert" className="flex items-center gap-3 text-s text-danger">
        Could not load your playbooks. <Button variant="ghost" onClick={() => void refetch()}>Try again</Button>
      </div> : !books ? <Muted role="status">Loading playbooks…</Muted>
        : !books.length ? <Button disabled={creating.isLoading} className="flex w-full items-center gap-3 rounded-2xl border border-dashed border-primary-300 p-4 text-left hover:bg-primary-50 dark:border-primary-700 dark:hover:bg-primary/5"
          onClick={() => void start()}>
          <span className="grid size-9 place-items-center rounded-xl bg-primary-100 dark:bg-primary/5"><Plus className="size-4" /></span>
          <span className="flex flex-col gap-1"><span className="text-s font-medium">Start from scratch</span>
            <span className="text-xs text-primary-500">Build your own playbook on a blank canvas.</span></span>
        </Button> : !visible?.length ? <Muted>No matching playbooks</Muted> :
          <ul className="divide-y divide-primary-100 dark:divide-primary/5">{visible.map(item => {
            const latest = item.latest;
            const attention = latest && (needsPlaybookReview(item) || latest.status === "failed");
            return <li key={item.id}>
              <Button className="flex w-full items-center gap-3 rounded-xl px-2 py-3 text-left hover:bg-primary-100/70 dark:hover:bg-primary/5"
                onClick={() => navigate(playbookHref(item.id, attention ? latest.id : undefined))}>
                <Playbooks aria-hidden className="size-4 shrink-0 text-primary-500" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-s font-medium">{item.title}</span>
                  <span className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-primary-500">
                    {item.stepCount} {item.stepCount === 1 ? "step" : "steps"}
                    {item.nextRunAt != null && <><Clock className="ml-1 size-3" />Next {timeLabel(item.nextRunAt)}</>}
                  </span>
                </span>
                {latest ? <PlaybookStatusBadge status={latest.status} />
                  : <span className="text-xs text-primary-500">{item.nextRunAt != null ? "Scheduled" : item.scheduledRevision != null ? "Webhook enabled" : "Draft"}</span>}
                <ChevronLeft aria-hidden className="size-3.5 rotate-180 text-primary-400" />
              </Button>
            </li>;
          })}</ul>}
    </section>
  </PageShell>;
}
