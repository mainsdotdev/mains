import { useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { assistantIntegrationName, assistantIntegrationProvider, type Assistant, type AssistantIntegrationId, type AssistantIntegrationOption, type AssistantToolCatalog, type AssistantToolSelection } from "@mains/contracts/assistants";
import { Button, Input, Modal, ModalHeader, Text, Toggle } from "@/components/ui";
import { Apps, Close, Refresh, Search } from "@/components/ui/icons";
import { proxiedImageSrc } from "@/lib/proxied-image-src";
import { useAssistantMcpCatalogQuery, useSetAssistantMcpServersMutation } from "@/lib/redux/api/assistantsApi";
import { AssistantPanelEmptyState, AssistantPanelSection } from "./assistant-panel-section";
import { AssistantSkillsFields } from "./assistant-skills-fields";
import { errorText } from "../lib/assistant-ui";

type PluginSelection = "integrations" | "skillPlugins";
export const EMPTY_ASSISTANT_TOOLS: AssistantToolSelection = { servers: [], integrations: [], skillPlugins: [] };

const pluginName = (plugin: AssistantIntegrationOption) => plugin.name ?? assistantIntegrationName(plugin.id);
const pluginStatus = { connected: "Connected", signInRequired: "Sign in required", unavailable: "Unavailable", noTools: "No tools" };

function PluginIcon({ src }: { src?: string }) {
  const [failed, setFailed] = useState<string>();
  return src && src !== failed ? <img src={proxiedImageSrc(src)} alt="" loading="lazy" className="size-7 shrink-0 rounded-lg object-contain" onError={() => setFailed(src)} />
    : <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-primary-950/5 text-primary-500 dark:bg-primary/8">
      <Apps aria-hidden="true" className="size-4" />
    </span>;
}

export function AssistantTools({ assistant, editable }: { assistant: Assistant; editable: boolean }) {
  const navigate = useNavigate();
  const owner = { accountId: assistant.accountId, id: assistant.id };
  const { currentData, error, isFetching, refetch } = useAssistantMcpCatalogQuery(owner, { skip: !editable, refetchOnMountOrArgChange: true });
  const [save, { isLoading }] = useSetAssistantMcpServersMutation();
  const [draft, setDraft] = useState<{ selected: AssistantToolSelection; expected: AssistantToolSelection }>();
  const [failure, setFailure] = useState("");
  const saving = useRef(false);
  const saved: AssistantToolSelection = {
    servers: currentData?.selected ?? assistant.mcpServers ?? [],
    integrations: currentData?.assignedIntegrations ?? assistant.integrationIds ?? [],
    skillPlugins: currentData?.assignedSkillPlugins ?? assistant.skillPluginIds ?? [],
  };
  function changeSelection(update: (selection: AssistantToolSelection) => AssistantToolSelection) {
    setFailure("");
    setDraft(current => {
      const expected = current?.expected ?? saved;
      const next = update(current?.selected ?? saved);
      return JSON.stringify(next) === JSON.stringify(expected) ? undefined : { expected, selected: next };
    });
  }

  async function submit() {
    if (!draft || !editable || saving.current) return;
    saving.current = true;
    setFailure("");
    try {
      const { selected, expected } = draft;
      await save({ ...owner, servers: selected.servers, expectedServers: expected.servers,
        ...(JSON.stringify(selected.integrations) !== JSON.stringify(expected.integrations) && {
          integrationChange: { ids: selected.integrations, expectedIds: expected.integrations },
        }),
        ...(JSON.stringify(selected.skillPlugins) !== JSON.stringify(expected.skillPlugins) && {
          skillPluginChange: { ids: selected.skillPlugins, expectedIds: expected.skillPlugins },
        }),
      }).unwrap();
      setDraft(undefined);
    } catch (cause) {
      setFailure(errorText(cause));
    } finally {
      saving.current = false;
    }
  }

  const actions = editable && draft && <div className="flex flex-wrap items-center justify-end gap-2">
    {failure && <p role="alert" className="min-w-0 flex-1 text-xs text-danger">{failure}</p>}
    <Button variant="ghost" disabled={isLoading} onClick={() => { setDraft(undefined); setFailure(""); }}>Cancel</Button>
    <Button variant="primary" isLoading={isLoading} onClick={() => void submit()}>Save</Button>
  </div>;

  return <AssistantToolFields catalog={currentData} providerId={assistant.providerId} editable={editable}
    required={assistant.requiredIntegrations} saved={saved} selected={draft?.selected ?? saved} onChange={changeSelection}
    error={error} isFetching={isFetching} isLoading={isLoading} onRefresh={() => void refetch()}
    onManagePlugins={() => navigate(`/plugins?provider=${assistant.providerId}`)} actions={actions}
    renderLayout={(fields, footer) => <AssistantPanelSection footer={footer}>
      <div className="space-y-6">
        <div className="space-y-3">
          <AssistantSkillsFields assistant={assistant} canManage={editable} disabled={isLoading} />
        </div>
        {fields}
      </div>
    </AssistantPanelSection>} />;
}

export function AssistantToolFields({
  catalog, providerId, selected, onChange, onRefresh, onManagePlugins, error, isFetching, isLoading,
  editable = true, showManagePluginsInHeader = true, required = [], saved = EMPTY_ASSISTANT_TOOLS, actions, renderLayout,
}: {
  catalog?: AssistantToolCatalog;
  providerId: string;
  selected: AssistantToolSelection;
  onChange(update: (selection: AssistantToolSelection) => AssistantToolSelection): void;
  onRefresh(): void;
  onManagePlugins?: () => void;
  showManagePluginsInHeader?: boolean;
  error?: unknown;
  isFetching?: boolean;
  isLoading?: boolean;
  editable?: boolean;
  required?: AssistantIntegrationId[];
  saved?: AssistantToolSelection;
  actions?: ReactNode;
  renderLayout?: (fields: ReactNode, footer: ReactNode) => ReactNode;
}) {
  const [search, setSearch] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const [inspectedId, setInspectedId] = useState<AssistantIntegrationId>();
  const available = new Set(catalog?.available);
  const names = [...new Set([...available, ...saved.servers, ...selected.servers])].sort();
  const provider = providerId === "codex" ? "Codex" : "Claude";
  const retainedTools = new Set([...saved.integrations, ...selected.integrations]);
  const retainedSkills = new Set([...saved.skillPlugins, ...selected.skillPlugins]);
  const pluginRows = new Map((catalog?.integrations ?? []).map(plugin => [plugin.id, plugin]));
  for (const id of [...retainedTools, ...retainedSkills]) {
    if (!pluginRows.has(id) && assistantIntegrationProvider(id) === providerId) pluginRows.set(id, { id, status: "unavailable", tools: [] });
  }
  const hasTools = (plugin: AssistantIntegrationOption) => plugin.status === "connected" || plugin.status === "signInRequired" || retainedTools.has(plugin.id);
  const hasSkills = (plugin: AssistantIntegrationOption) => !!plugin.skills?.length || retainedSkills.has(plugin.id);
  const plugins = [...pluginRows.values()]
    .filter(plugin => hasTools(plugin) || hasSkills(plugin))
    .sort((a, b) => Number(b.status === "connected") - Number(a.status === "connected") || pluginName(a).localeCompare(pluginName(b)));
  const visiblePlugins = plugins.filter(plugin => pluginName(plugin).toLowerCase().includes(search.trim().toLowerCase()));
  const checkingTools = editable && isFetching && !catalog;
  const emptyPlugins = !!catalog && !plugins.length;
  const managePlugins = onManagePlugins && <Button variant="secondary" disabled={isLoading} onClick={onManagePlugins}>Manage plugins</Button>;
  const inspected = inspectedId && pluginRows.get(inspectedId);
  const inspectionHasSkills = inspected && hasSkills(inspected);
  const inspectionHasTools = inspected && hasTools(inspected);
  const inspectionLabel = inspectionHasSkills ? (inspectionHasTools ? "skills and tools" : "skills") : "tools";
  const hiddenRequirements = catalog ? required.filter(id => assistantIntegrationProvider(id) === providerId &&
    !plugins.some(plugin => plugin.id === id)) : [];

  function assignmentToggle(plugin: AssistantIntegrationOption, kind: PluginSelection) {
    const isSkill = kind === "skillPlugins";
    const assigned = selected[kind].includes(plugin.id);
    const available = isSkill ? !!plugin.skills?.length : plugin.status === "connected";
    return <Toggle aria-label={`Assign ${pluginName(plugin)}${isSkill ? " skills" : ""}`} enabled={assigned}
      disabled={!editable || isLoading || (!available && !assigned)} onChange={() => onChange(current => ({
        ...current,
        [kind]: current[kind].includes(plugin.id)
          ? current[kind].filter(id => id !== plugin.id)
          : [...current[kind], plugin.id].sort(),
      }))} />;
  }

  const fields = <>
    <section aria-label="Plugins" className="space-y-3">
      <div className="flex min-h-8 items-center justify-between gap-2">
        <Text as="h3" weight="medium">Plugins</Text>
        {editable && <div className="flex items-center gap-2">
          <Button variant="icon" iconSize="lg" aria-label="Refresh tools" tooltip="Refresh tools" disabled={isLoading || isFetching} onClick={onRefresh}>
            <Refresh aria-hidden="true" className="size-4" />
          </Button>
          {showManagePluginsInHeader && !emptyPlugins && managePlugins}
        </div>}
      </div>
      {checkingTools && <p role="status" className="py-3 text-center text-sm text-primary-500">Checking available tools…</p>}
      {!!error && <div className="flex items-center justify-between gap-3" role="alert">
        <p className="text-sm text-danger">{errorText(error)}</p>
        <Button variant="ghost" disabled={isLoading || isFetching} onClick={onRefresh}>Retry</Button>
      </div>}
      {required.filter(id => assistantIntegrationProvider(id) !== providerId).map(id => <p key={id} className="text-sm text-primary-500">
        The package requests {assistantIntegrationName(id)}. Assign it from a {assistantIntegrationProvider(id) === "codex" ? "Codex" : "Claude"} Mate.
      </p>)}
      {hiddenRequirements.map(id => <p key={id} className="text-sm text-primary-500">
        The Mate package requests {pluginRows.get(id)?.name ?? assistantIntegrationName(id)}. Check its availability in Plugins.
      </p>)}
      {!checkingTools && !emptyPlugins && (plugins.length > 6 || search) && <div className="relative">
        <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-primary-500" />
        <Input ref={searchInput} aria-label="Search plugins" placeholder="Search plugins" value={search} onChange={event => setSearch(event.target.value)}
          className="bg-primary-200/55 pl-9 pr-9 dark:bg-primary-800/70" />
        {search && <Button variant="icon" iconSize="sm" aria-label="Clear search" tooltip="Clear search"
          className="absolute right-1.5 top-1/2 -translate-y-1/2" onClick={() => {
            setSearch("");
            searchInput.current?.focus();
          }}>
          <Close aria-hidden="true" className="size-3" />
        </Button>}
      </div>}
      {!checkingTools && visiblePlugins.length > 0 && <div className="glass-card divide-y divide-primary-200/70 rounded-2xl px-3.5 dark:divide-primary-800/60">
        {visiblePlugins.map(plugin => {
          const name = pluginName(plugin);
          const tools = hasTools(plugin);
          const skills = hasSkills(plugin);
          const mixed = tools && skills;
          const toolCount = plugin.tools.length;
          const skillCount = plugin.skills?.length ?? 0;
          const contents = [skillCount ? `${skillCount} ${skillCount === 1 ? "skill" : "skills"}` : "",
            toolCount ? `${toolCount} ${toolCount === 1 ? "tool" : "tools"}` : ""].filter(Boolean).join(" · ");
          const status = [
            tools ? (plugin.readOnly && plugin.status === "connected" ? "Connected · Read-only" : pluginStatus[plugin.status]) : "",
            mixed && selected.integrations.includes(plugin.id) ? "Tools assigned" : "",
            selected.skillPlugins.includes(plugin.id) ? (skillCount ? "Skills assigned" : "Skills unavailable") : "",
          ].filter(Boolean).join(" · ");
          return <div key={plugin.id} className="flex min-h-14 items-center gap-2.5 py-2">
            <PluginIcon src={plugin.iconUrl} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium" title={name}>{name}</p>
              {status && <p className="truncate text-xs text-primary-500" title={status}>{status}</p>}
              {required.includes(plugin.id) && <p className="truncate text-xs text-primary-500">Requested by the Mate package</p>}
            </div>
            {(contents || mixed) && <Button variant="ghost" aria-label={`View ${mixed ? "skills and tools" : skills ? "skills" : "tools"} for ${name}`} aria-haspopup="dialog"
              onClick={() => setInspectedId(plugin.id)}>{contents || "Manage"}</Button>}
            {!mixed && assignmentToggle(plugin, skills ? "skillPlugins" : "integrations")}
          </div>;
        })}
      </div>}
      {editable && catalog && !visiblePlugins.length && (emptyPlugins ? <div className="flex flex-col items-center gap-3 py-3 text-center">
        <Text tone="subtle">No connected plugins</Text>
        {managePlugins}
      </div> : <AssistantPanelEmptyState>No matching plugins</AssistantPanelEmptyState>)}
    </section>
    <section aria-label="MCP servers" className="space-y-3">
      <Text as="h3" weight="medium">MCP servers</Text>
      {names.length > 0 && <div className="glass-card divide-y divide-primary-200/70 rounded-2xl px-3.5 dark:divide-primary-800/60">
        {names.map(name => <div key={name} className="flex min-h-11 items-center justify-between gap-2">
          <span className="min-w-0 truncate text-sm" title={name}>{name}</span>
          {editable && catalog && !available.has(name) && <span className="ml-auto text-xs text-primary-500">Unavailable</span>}
          <Toggle aria-label={name} enabled={selected.servers.includes(name)}
            disabled={!editable || isLoading || (!available.has(name) && !selected.servers.includes(name))}
            onChange={() => onChange(current => ({
              ...current,
              servers: current.servers.includes(name) ? current.servers.filter(server => server !== name) : [...current.servers, name].sort(),
            }))} />
        </div>)}
      </div>}
      {editable && catalog && !names.length && <Text tone="subtle" align="center" className="px-4 py-6 leading-relaxed">
        Configure an MCP server in {provider} to assign it here.
      </Text>}
    </section>
    {!editable && <p className="text-sm text-primary-500">Open an active, set-up Mate to manage its tools.</p>}
    {inspected && <Modal isOpen onClose={() => setInspectedId(undefined)}
      className="max-h-[min(32rem,75dvh)] w-full max-w-md text-primary-900 dark:text-primary-100">
      <ModalHeader onClose={() => setInspectedId(undefined)}>
        <PluginIcon src={inspected.iconUrl} />
        <h3 className="wrap-anywhere font-medium">{pluginName(inspected)} {inspectionLabel}</h3>
      </ModalHeader>
      <div role="region" aria-label={`Available ${inspectionLabel}`} tabIndex={0}
        className="min-h-0 overflow-y-auto overscroll-contain px-6 pb-5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">
        {inspected.description && <Text as="p" tone="subtle" className="mb-3 wrap-anywhere">{inspected.description}</Text>}
        {inspectionHasSkills && <section aria-label="Skills" className="mb-3">
          <div className="flex min-h-9 items-center justify-between gap-2">
            <Text as="h4" weight="medium">Skills</Text>
            {assignmentToggle(inspected, "skillPlugins")}
          </div>
          {inspected.skills?.length ? <ul className="divide-y divide-primary-200/70 dark:divide-primary-800/60">
            {inspected.skills.map(skill => <li key={skill.id} className="wrap-anywhere py-2">
              <Text>{skill.name}</Text>
              {skill.description && <Text as="p" size="xs" tone="subtle">{skill.description}</Text>}
            </li>)}
          </ul> : <Text as="p" size="xs" tone="subtle">Assigned skills are unavailable.</Text>}
        </section>}
        {inspectionHasTools && <section aria-label="Tools">
          {inspectionHasSkills && <div className="flex min-h-9 items-center justify-between gap-2">
            <Text as="h4" weight="medium">Tools</Text>
            {assignmentToggle(inspected, "integrations")}
          </div>}
          {inspected.tools.length > 0 ? <ul className="divide-y divide-primary-200/70 dark:divide-primary-800/60">
            {inspected.tools.map(tool => <Text as="li" key={tool} className="wrap-anywhere py-2">{tool}</Text>)}
          </ul> : <Text as="p" size="xs" tone="subtle">{pluginStatus[inspected.status]}</Text>}
        </section>}
      </div>
      {actions && <div className="shrink-0 border-t border-primary-200/70 px-6 py-3 dark:border-primary-800/60">{actions}</div>}
    </Modal>}
  </>;
  return renderLayout ? renderLayout(fields, !inspected && actions) : fields;
}
