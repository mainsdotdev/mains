import { Textarea, Toggle } from "@/components/ui";
import { SettingsSection, SettingsRow, SettingsDivider } from "../settings-layout";

interface ProjectScriptsSectionProps {
  setupScript: string;
  waitForSetup?: boolean;
  onWaitForSetupChange: (value: boolean) => void;
  archiveScript: string;
  onFieldChange: (field: "setupScript" | "archiveScript", value: string) => void;
}

export function ProjectScriptsSection({ setupScript, waitForSetup, onWaitForSetupChange, archiveScript, onFieldChange }: ProjectScriptsSectionProps) {
  return (
    <SettingsSection title="Scripts">
      <SettingsRow
        variant="detail"
        title="Setup"
        description="Runs after a new workspace is created, e.g. installing dependencies."
      >
        <Textarea
          value={setupScript}
          onChange={(e) => onFieldChange("setupScript", e.target.value)}
          placeholder="e.g., npm i && npm run build"
          rows={2}
          className="not-dark:bg-primary-200/60 not-dark:placeholder:text-primary-600"
        />
      </SettingsRow>
      <SettingsDivider />
      <SettingsRow
        variant="detail"
        title="Archive"
        description="Runs when archiving a workspace, e.g. cleaning up node_modules."
      >
        <Textarea
          value={archiveScript}
          onChange={(e) => onFieldChange("archiveScript", e.target.value)}
          placeholder="e.g., rm -rf node_modules"
          rows={2}
          className="not-dark:bg-primary-200/60 not-dark:placeholder:text-primary-600"
        />
      </SettingsRow>
      {waitForSetup !== undefined && (
        <>
          <SettingsDivider />
          <SettingsRow
            title="Wait for setup"
            description="Start the agent in a new worktree only after setup succeeds. Leave off to run both in parallel."
          >
            <Toggle aria-label="Wait for setup" enabled={waitForSetup} onChange={onWaitForSetupChange} />
          </SettingsRow>
        </>
      )}
    </SettingsSection>
  );
}
