import { useState } from "react";
import { Button, Select, Text, toast } from "@/components/ui";
import { SettingsSection, SettingsRow, SettingsDivider } from "./settings-layout";
import { SETTINGS_SEARCH } from "../lib/settings-search";
import { useCapabilities } from "@/lib/platform";
import { HomeCardSettings } from "./home-card-settings";
import {
  ProviderAccountSection,
  ProviderCliSection,
  ProviderSettingsLayout,
  ProviderUsageSection,
  selectedSchemaLabel,
  useProviderSettings,
} from "./provider-settings-shared";
import { StructuredOutputsModal } from "./structured-outputs-modal";
import type { ClaudeCodeAdapterConfig } from "../../../../shared/adapter.types";
import { PROVIDER_IDS } from "../../../../shared/provider-ids";
import { getProviderVariant } from "@/lib/provider-variants";
import {
  useGetProviderAccountInfoQuery,
  useGetProviderRateLimitsQuery,
} from "@/lib/redux/api";
import { buildClaudeUsageRows } from "../lib/claude-usage";
import { CLAUDE_PERMISSION_MODES } from "@/lib/provider-modes";
import {
  DEFAULT_CLAUDE_PERMISSION_MODE,
  type ClaudePermissionMode,
} from "../../../../shared/claude-permission-modes";

const SETTINGS_PERMISSION_MODES = CLAUDE_PERMISSION_MODES.map((mode) => ({
  value: mode.value,
  label: mode.label,
  description: mode.description,
}));

const OUTPUT_STYLE_OPTIONS = [
  {
    value: "",
    label: "Use Claude Code settings",
    description: "Use Claude Code's saved style; if none is set, use Default.",
  },
  {
    value: "default",
    label: "Default (standard)",
    description: "Use the standard style, overriding saved Claude Code styles.",
  },
  {
    value: "Proactive",
    label: "Proactive",
    description: "Start work promptly and make routine decisions",
  },
  {
    value: "Concise",
    label: "Concise",
    description: "Lead with the result and keep responses short",
  },
  {
    value: "Explanatory",
    label: "Explanatory",
    description: "Explain implementation choices as you work",
  },
  {
    value: "Learning",
    label: "Learning",
    description: "Teach through small hands-on coding tasks",
  },
];

export default function ClaudeSettings() {
  const {
    provider,
    isLoading,
    error,
    updating,
    config,
    updateConfig,
  } = useProviderSettings<ClaudeCodeAdapterConfig>(PROVIDER_IDS.claude);

  const [isStructuredOutputsModalOpen, setIsStructuredOutputsModalOpen] =
    useState(false);

  const { data: accountInfo, isLoading: isLoadingAccount } =
    useGetProviderAccountInfoQuery(PROVIDER_IDS.claude);
  const account = accountInfo?.account;
  const cli = accountInfo?.cli;
  const { data: rateLimits, isLoading: isLoadingRateLimits } =
    useGetProviderRateLimitsQuery(PROVIDER_IDS.claude, {
      pollingInterval: 60000,
    });
  const usageRows = buildClaudeUsageRows(rateLimits);

  const permissionMode = config.permissionMode ?? DEFAULT_CLAUDE_PERMISSION_MODE;
  const outputStyle = config.outputStyle ?? "";
  const outputStyleOptions = OUTPUT_STYLE_OPTIONS.some(
    (option) => option.value === outputStyle,
  )
    ? OUTPUT_STYLE_OPTIONS
    : [
        ...OUTPUT_STYLE_OPTIONS,
        { value: outputStyle, label: outputStyle, description: "Custom output style" },
      ];
  const selectedSchemaName = selectedSchemaLabel(config);

  const handlePermissionModeChange = async (mode: ClaudePermissionMode) => {
    if (!provider || updating) return;
    await updateConfig({ permissionMode: mode });
  };

  const openPath = (targetPath: string) => {
    window.api.shell.openPath(targetPath);
  };

  const homedir = window.api.platform.homedir;
  const { revealInFolder } = useCapabilities();

  return (
    <ProviderSettingsLayout
      title={getProviderVariant("claude").label}
      provider={provider}
      isLoading={isLoading}
      error={error}
    >
      {/* Account info — from the Claude Code login session */}
      <ProviderAccountSection
        providerId={PROVIDER_IDS.claude}
        isLoading={isLoadingAccount}
        signedIn={
          account?.type === "claude"
            ? {
                title: account.email,
                description: "Signed in",
                plan: account.planType || "Claude",
              }
            : null
        }
        isApiKey={account?.type === "apiKey"}
        notSignedInDescription="Open a Claude chat and choose Sign in to connect your account."
      />

      {/* The runtime used for chats; bundled Claude updates with Mains. */}
      <ProviderCliSection
        providerId={PROVIDER_IDS.claude}
        cliName="Claude Code CLI"
        shortName={getProviderVariant("claude").label}
        cli={cli}
      />

      <HomeCardSettings providerId={PROVIDER_IDS.claude} providerEnabled={provider?.isEnabled === true} />

      <SettingsSection  title="Configuration">
        <SettingsRow
          {...SETTINGS_SEARCH.claude.permissions}
          description="Controls how the agent handles tool permissions during runs."
        >
          <Select
            value={permissionMode}
            aria-label="Permission mode"
            options={SETTINGS_PERMISSION_MODES}
            onChange={handlePermissionModeChange}
          />
        </SettingsRow>
        <SettingsDivider />
        <SettingsRow
          {...SETTINGS_SEARCH.claude.outputStyle}
          description={
            <>
              Changes to this setting apply to new chats. Existing chats keep
              their selected style.{" "}
              <a
                href="https://code.claude.com/docs/en/output-styles"
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary-600 hover:text-primary-700 dark:text-primary-400 dark:hover:text-primary-300 underline"
              >
                Learn about output styles
              </a>
            </>
          }
        >
          <Select
            value={outputStyle}
            aria-label="Output style"
            options={outputStyleOptions}
            showOptionDescriptionTooltip
            disabled={updating}
            onChange={async (value) => {
              if (await updateConfig({ outputStyle: value || null })) {
                const label = outputStyleOptions.find((option) => option.value === value)?.label;
                toast.success(`Output style: ${label ?? value}`);
              }
            }}
          />
        </SettingsRow>
        <SettingsDivider />
        <SettingsRow
          {...SETTINGS_SEARCH.claude.structuredOutput}
          description={
            <>
              Define JSON Schemas to constrain the agent&apos;s output format.{" "}
              <a
                href="https://platform.claude.com/docs/en/agent-sdk/structured-outputs"
                target="_blank"
                rel="noopener noreferrer"
                className="ml-1 text-primary-600 hover:text-primary-700 dark:text-primary-400 dark:hover:text-primary-300 underline"
              >
                Learn more about structured outputs
              </a>
            </>
          }
        >
          <div className="flex items-center gap-3">
            <Text as="span" tone="subtle">
              {selectedSchemaName}
            </Text>
            <Button
              variant="secondary"
              onClick={() => setIsStructuredOutputsModalOpen(true)}
            >
              Edit
            </Button>
          </div>
        </SettingsRow>
      </SettingsSection>


      {revealInFolder && (
        <SettingsSection title="Capabilities">
        <SettingsRow
          {...SETTINGS_SEARCH.claude.mcpServers}
          description={
            <>
              Connect external tools via the Model Context Protocol. Servers
              configured here are passed to the SDK programmatically. The CLI also
              auto-loads .mcp.json from the project root.{" "}
              <a
                href="https://platform.claude.com/docs/en/agent-sdk/mcp"
                target="_blank"
                rel="noopener noreferrer"
                className="ml-1 text-primary-600 hover:text-primary-700 dark:text-primary-400 dark:hover:text-primary-300 underline"
              >
                Learn more about MCP
              </a>
            </>
          }
        >
          <Button
            variant="secondary"
            onClick={() => openPath(`${homedir}/.claude.json`)}
          >
            Open Config
          </Button>
        </SettingsRow>
        <SettingsDivider />
        <SettingsRow
          {...SETTINGS_SEARCH.claude.skills}
          description={
            <>
              SKILL.md files that extend Claude&apos;s capabilities. Located in
              ~/.claude/skills/ (user) and .claude/skills/ (project).{" "}
              <a
                href="https://platform.claude.com/docs/en/agent-sdk/skills"
                target="_blank"
                rel="noopener noreferrer"
                className="ml-1 text-primary-600 hover:text-primary-700 dark:text-primary-400 dark:hover:text-primary-300 underline"
              >
                Learn more about skills
              </a>
            </>
          }
        >
          <Button
            variant="secondary"
            onClick={() => openPath(`${homedir}/.claude/skills`)}
          >
            Open Folder
          </Button>
        </SettingsRow>
        <SettingsDivider />
        <SettingsRow
          {...SETTINGS_SEARCH.claude.agents}
          description={
            <>
              Define agents as markdown files in ~/.claude/agents/.{" "}
              <a
                href="https://platform.claude.com/docs/en/agent-sdk/subagents"
                target="_blank"
                rel="noopener noreferrer"
                className="ml-1 text-primary-600 hover:text-primary-700 dark:text-primary-400 dark:hover:text-primary-300 underline"
              >
                Learn more about subagents
              </a>
            </>
          }
        >
          <Button
            variant="secondary"
            onClick={() => openPath(`${homedir}/.claude/agents`)}
          >
            Open Folder
          </Button>
        </SettingsRow>
        <SettingsDivider />
        <SettingsRow
          {...SETTINGS_SEARCH.claude.slashCommands}
          description={
            <>
              Custom slash commands available during agent sessions. Discovered
              from the Claude CLI.{" "}
              <a
                href="https://platform.claude.com/docs/en/agent-sdk/slash-commands"
                target="_blank"
                rel="noopener noreferrer"
                className="ml-1 text-primary-600 hover:text-primary-700 dark:text-primary-400 dark:hover:text-primary-300 underline"
              >
                Learn more about slash commands
              </a>
            </>
          }
        >
          <Button
            variant="secondary"
            onClick={() => openPath(`${homedir}/.claude/commands`)}
          >
            Open Folder
          </Button>
        </SettingsRow>
        </SettingsSection>
      )}

      <ProviderUsageSection
        isLoading={isLoadingRateLimits}
        rows={usageRows}
        readout="percentLeft"
      />

      <StructuredOutputsModal
        isOpen={isStructuredOutputsModalOpen}
        onClose={() => setIsStructuredOutputsModalOpen(false)}
        providerId={PROVIDER_IDS.claude}
      />
    </ProviderSettingsLayout>
  );
}
