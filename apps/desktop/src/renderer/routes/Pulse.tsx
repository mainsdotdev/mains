import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { assistantHref } from "@/features/assistants/lib/assistant-navigation";
import { usePlaybookSupportQuery } from "@/lib/redux/api/playbooksApi";
import { PLAYBOOKS_PATH } from "@/features/playbooks/lib/navigation";
import { Close, Connect, Plus, Search } from "@/components/ui/icons";
import { useGetPulsesQuery, type Pulse } from "@/lib/redux/api/pulseApi";
import { useModeConfig } from "@/hooks/use-mode-config";
import { PulseList } from "@/features/pulse/components/pulse-list";
import { PulseModal } from "@/features/pulse/components/pulse-modal";
import { PulseTemplates } from "@/features/pulse/components/pulse-templates";
import { matchesSearch } from "@/features/pulse/lib/match-search";
import {
  templatesForMode,
  type PulseTemplate,
} from "@/features/pulse/templates";
import { Button, getSegmentedTabId, Heading3, Input, Muted, SegmentedTabs } from "@/components/ui";
import { PageShell } from "@/components/layout/page-shell";
import { MODE_CONFIGS } from "@/lib/mode-config";
import { MODE_ICONS } from "@/lib/mode-icons";

const PULSE_VIEWS = ["developer", "work"] as const;
type PulseView = (typeof PULSE_VIEWS)[number];
const PULSE_VIEW_OPTIONS = PULSE_VIEWS.map((value) => {
  const Icon = MODE_ICONS[value];
  return {
    value,
    label: <span className="flex items-center justify-center gap-1.5">
      <Icon aria-hidden="true" className="size-4" />
      {MODE_CONFIGS[value].label}
    </span>,
  };
});

function pulseView(mode: Pulse["mode"]): PulseView {
  return mode === "developer" ? "developer" : "work";
}

export default function PulsePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { currentData: pulses, isError, isSuccess, refetch } = useGetPulsesQuery(undefined, {
    pollingInterval: 15_000,
    skipPollingIfUnfocused: true,
  });
  const { currentData: supportsPlaybooks } = usePlaybookSupportQuery();
  const { mode: activeMode } = useModeConfig();
  const [selectedView, setSelectedView] = useState<PulseView | null>(null);
  const mode = selectedView ?? activeMode;
  // Work and Chat share the collection view. Existing Chat pulses keep their execution mode.
  const view = pulseView(mode);
  const [query, setQuery] = useState("");
  const [editingPulse, setEditingPulse] = useState<Pulse | null>(null);
  const [activeTemplate, setActiveTemplate] = useState<PulseTemplate | null>(
    null,
  );
  const [modalOpen, setModalOpen] = useState(false);

  const templates = templatesForMode(mode);
  const linkedTemplateId = searchParams.get("template");
  const linkedTemplate = linkedTemplateId
    ? templates.find((template) => template.id === linkedTemplateId) ?? null
    : null;
  const linkedCreate = searchParams.get("new") === "1";
  const linkedModalOpen = linkedCreate || linkedTemplate !== null;

  const searching = query.trim().length > 0;
  const visiblePulses = (pulses ?? []).filter((p) =>
    pulseView(p.mode) === view && matchesSearch(query, p.title, p.prompt),
  );
  const visibleTemplates = templates.filter((t) =>
    matchesSearch(query, t.title, t.description),
  );
  const noMatches =
    isSuccess && searching && visiblePulses.length === 0 && visibleTemplates.length === 0;

  const openCreate = () => {
    setEditingPulse(null);
    setActiveTemplate(null);
    setModalOpen(true);
  };

  const openTemplate = (tpl: PulseTemplate) => {
    setEditingPulse(null);
    setActiveTemplate(tpl);
    setModalOpen(true);
  };

  const openEdit = (pulse: Pulse) => {
    if (pulse.assistantId) { navigate(`${assistantHref(pulse.assistantId)}&tab=routines`); return; }
    setEditingPulse(pulse);
    setActiveTemplate(null);
    setModalOpen(true);
  };

  const closeModal = () => {
    setModalOpen(false);
    setEditingPulse(null);
    setActiveTemplate(null);
    if (linkedModalOpen) setSearchParams({}, { replace: true });
  };

  return (
    <PageShell bottomPadded>
      <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Heading3 className="font-sf-expanded">Pulse</Heading3>
            <SegmentedTabs
              id="pulse-view"
              aria-label="Pulse mode"
              panelId="pulse-mode-panel"
              value={view}
              options={PULSE_VIEW_OPTIONS}
              onChange={setSelectedView}
            />
          </div>
          <Muted className="mt-2">
            Pulse keeps your work in motion with scheduled, automated runs.
          </Muted>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {supportsPlaybooks && <Button variant="ghost" className="gap-1.5"
            tooltip="Open playbooks in Mates" onClick={() => navigate(PLAYBOOKS_PATH)}>
            <Connect aria-hidden className="size-4" /> Playbooks
          </Button>}
          <Button type="button" variant="primary" onClick={openCreate} className="gap-1.5">
            <Plus className="size-4" /> New Pulse
          </Button>
        </div>
      </header>

      <div className="relative mb-10">
        <Search className="pointer-events-none absolute left-3.5 top-1/2 z-10 size-4 -translate-y-1/2 text-primary-400" />
        <Input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && query) {
              e.stopPropagation();
              setQuery("");
            }
          }}
          placeholder="Search pulses and suggestions"
          aria-label="Search pulses and suggestions"
          className={`w-full pl-10 ${query ? "pr-10" : "pr-4"} py-2 text-sm rounded-full bg-primary-100 dark:bg-primary/5 glass-outline`}
        />
        {query && (
          <Button
            variant="icon" iconSize="sm"
            onClick={() => setQuery("")}
            tooltip="Clear search"
            aria-label="Clear search"
            className="absolute right-2.5 top-1/2 z-10 -translate-y-1/2"
          >
            <Close className="size-3" />
          </Button>
        )}
      </div>

      <div id="pulse-mode-panel" role="tabpanel" aria-labelledby={getSegmentedTabId("pulse-view", view)}>
        {noMatches ? (
          <Muted className="px-1">Nothing matches “{query.trim()}”.</Muted>
        ) : (
          <div className="space-y-12">
            <PulseList
              pulses={visiblePulses}
              isLoading={!isSuccess && !isError && !pulses?.length}
              loadFailed={isError}
              onRetry={() => void refetch()}
              searching={searching}
              onEdit={openEdit}
            />
            <PulseTemplates templates={visibleTemplates} onSelect={openTemplate} />
          </div>
        )}
      </div>

      <PulseModal
        mode={mode}
        isOpen={modalOpen || linkedModalOpen}
        onClose={closeModal}
        pulse={linkedModalOpen ? null : editingPulse}
        initialTemplate={linkedModalOpen ? linkedTemplate : activeTemplate}
      />
    </PageShell>
  );
}
