import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { assistantHref } from "@/features/assistants/lib/assistant-navigation";
import { Close, Plus, Search } from "@/components/ui/icons";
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
import { Button, Heading3, Input, Muted } from "@/components/ui";
import { PageShell } from "@/components/layout/page-shell";

export default function PulsePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { currentData: pulses, isError, isSuccess, refetch } = useGetPulsesQuery(undefined, {
    pollingInterval: 15_000,
    skipPollingIfUnfocused: true,
  });
  const { mode } = useModeConfig();
  const [query, setQuery] = useState("");
  const [editingPulse, setEditingPulse] = useState<Pulse | null>(null);
  const [activeTemplate, setActiveTemplate] = useState<PulseTemplate | null>(
    null,
  );
  const [modalOpen, setModalOpen] = useState(false);

  const linkedTemplateId = searchParams.get("template");
  const linkedTemplate = linkedTemplateId
    ? templatesForMode(mode).find((template) => template.id === linkedTemplateId) ?? null
    : null;
  const linkedCreate = searchParams.get("new") === "1";
  const linkedModalOpen = linkedCreate || linkedTemplate !== null;

  const searching = query.trim().length > 0;
  const visiblePulses = (pulses ?? []).filter((p) =>
    matchesSearch(query, p.title, p.prompt),
  );
  const visibleTemplates = templatesForMode(mode).filter((t) =>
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
      <header className="flex items-start justify-between mb-6">
        <div>
          <Heading3 className="font-sf-expanded">Pulse</Heading3>
          <Muted className="mt-1">
            Pulse keeps your work in motion with scheduled, automated runs.
          </Muted>
        </div>
        <Button
          type="button"
          variant="primary"
          onClick={openCreate}
          className="flex items-center gap-1.5 cursor-pointer"
        >
          <Plus className="size-4" />
          New Pulse
        </Button>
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

      <PulseModal
        isOpen={modalOpen || linkedModalOpen}
        onClose={closeModal}
        pulse={linkedModalOpen ? null : editingPulse}
        initialTemplate={linkedModalOpen ? linkedTemplate : activeTemplate}
      />
    </PageShell>
  );
}
