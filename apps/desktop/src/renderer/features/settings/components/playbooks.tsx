import { ConditionModel } from "@/features/playbooks/components/condition-model";
import { useGetAppSettingsQuery } from "@/lib/redux/api/appSettingsApi";
import { SETTINGS_SEARCH } from "../lib/settings-search";
import { SettingsPageShell, SettingsRow, SettingsSection } from "./settings-layout";

export default function PlaybookSettings() {
  const query = useGetAppSettingsQuery();
  const initial = query.currentData?.playbookCondition;
  return <SettingsPageShell title="Playbooks" isLoading={query.isLoading} error={query.error}
    loadingMessage="Loading playbook settings…" errorMessage="Could not load playbook settings">
    <SettingsSection title="Decisions">
      <SettingsRow {...SETTINGS_SEARCH.playbooks.model} description="All Agent Conditions use this model to choose one of your exits. Rule-based decisions run locally.">
        <div className="w-full md:w-72"><ConditionModel key={JSON.stringify(initial)} initial={initial} /></div>
      </SettingsRow>
    </SettingsSection>
  </SettingsPageShell>;
}
