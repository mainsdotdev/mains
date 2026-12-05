import { MAX_MATE_SKILLS, type AssistantIntegrationId, type AssistantSkill, type AssistantToolSelection } from "@mains/contracts/assistants";
import { Text } from "@/components/ui";
import { useAssistantCreationCatalogQuery } from "@/lib/redux/api/assistantsApi";
import { AssistantSkillChips, AssistantSkillPicker } from "./assistant-skill-list";
import { AssistantToolFields } from "./assistant-tools";

export interface AssistantCreationAccess {
  skills: AssistantSkill[];
  tools: AssistantToolSelection;
}

export function AssistantCreationTools({
  accountId, spaceId, providerId, required, selection, disabled, onChange, onManagePlugins,
}: {
  accountId: string;
  spaceId: string;
  providerId: string;
  required?: AssistantIntegrationId[];
  selection: AssistantCreationAccess;
  disabled: boolean;
  onChange(update: (selection: AssistantCreationAccess) => AssistantCreationAccess): void;
  onManagePlugins?: () => void;
}) {
  const catalog = useAssistantCreationCatalogQuery({ accountId, spaceId, providerId }, { refetchOnMountOrArgChange: true });
  const { skills: selectedSkills, tools: selectedTools } = selection;
  const choices = (catalog.currentData?.skills ?? []).filter(skill => !selectedSkills.some(selected => selected.id === skill.id));
  const availableIds = new Set(catalog.currentData?.skills.map(skill => skill.id));
  const activeSkills = selectedSkills.filter(skill => !catalog.currentData || availableIds.has(skill.id));
  const unavailableSkills = selectedSkills.filter(skill => catalog.currentData && !availableIds.has(skill.id));

  function removeSkill(id: string) {
    onChange(current => ({ ...current, skills: current.skills.filter(skill => skill.id !== id) }));
  }

  return <>
    <section aria-label="Skills" className="space-y-3">
      <Text as="h3" weight="medium">Skills</Text>
      <AssistantSkillPicker choices={choices} loading={catalog.isFetching} disabled={disabled || selectedSkills.length >= MAX_MATE_SKILLS}
        onSelect={id => {
          const skill = choices.find(option => option.id === id);
          if (skill) onChange(current => current.skills.length < MAX_MATE_SKILLS && !current.skills.some(entry => entry.id === id)
            ? { ...current, skills: [...current.skills, skill] }
            : current);
        }} />
      {!!activeSkills.length && <AssistantSkillChips skills={activeSkills} disabled={disabled} onRemove={removeSkill} />}
      {!!unavailableSkills.length && <>
        <Text tone="subtle" size="xs">Remove unavailable skills before creating this Mate.</Text>
        <AssistantSkillChips skills={unavailableSkills} disabled={disabled} onRemove={removeSkill} unavailable />
      </>}
    </section>
    <AssistantToolFields catalog={catalog.currentData?.tools ?? undefined} providerId={providerId} required={required}
      onManagePlugins={onManagePlugins} showManagePluginsInHeader={false}
      selected={selectedTools} onChange={updateTools => onChange(current => ({ ...current, tools: updateTools(current.tools) }))}
      isLoading={disabled} isFetching={catalog.isFetching}
      error={catalog.error ?? (catalog.currentData?.tools === null ? "Couldn’t load plugins and MCP servers." : undefined)}
      onRefresh={() => void catalog.refetch()} />
  </>;
}
