import {
  ArrowUp,
  AssistantSteps,
  Bridge,
  ChevronUp,
  Clock,
  Home,
  Lock,
  Mains,
  New,
  Option,
  Playbooks,
  Plugin,
  Plus,
  ProjectFolder,
  Search,
  Task,
} from "@/components/ui/icons";
import { Globe, User } from "@/components/ui/icons/space";
import { DEFAULT_MODE_ID, MODE_IDS, providerModes } from "@mains/contracts/modes";
import { WorkspaceEmptyState } from "@/features/workspace/components/workspace-empty-state";
import type { ThemeAppearance } from "@/lib/app-themes";
import { MODE_CONFIGS } from "@/lib/mode-config";
import { MODE_ICONS } from "@/lib/mode-icons";
import { getProviderVariant, type ProviderVariant } from "@/lib/provider-variants";

interface ThemePreviewProps {
  appearance: ThemeAppearance;
  variant: ProviderVariant | null;
}

const RAIL_ICONS = [AssistantSteps, Playbooks, Globe, Plugin, Task, Clock, Bridge, Option];
const { sidebar, composerPlaceholder } = MODE_CONFIGS[DEFAULT_MODE_ID];
const newChatLabel = `${sidebar.actionPrefix} ${sidebar.title}`;

/** The Code home shell, with sample content and no live workspace data. */
export function ThemePreview({ appearance, variant }: ThemePreviewProps) {
  const provider = variant ? getProviderVariant(variant) : null;
  const ProviderIcon = provider?.accentIcon ?? provider?.icon ?? Mains;
  const modes = provider ? providerModes(provider.providerId) : MODE_IDS;

  return (
    <div
      className="onboarding-app-preview glass-outline glass-outline-soft"
      role="img"
      aria-label={`Mains Code home in the ${appearance} theme`}
    >
      <div className="onboarding-preview-shell" aria-hidden="true">
        <div className="onboarding-preview-navigation">
          <Mains />
          <div className="onboarding-preview-rail glass-outline">
            <span className="onboarding-preview-rail-item" data-active><Home filled /></span>
            {RAIL_ICONS.map((Icon, index) => (
              <span className="onboarding-preview-rail-item" key={index}><Icon /></span>
            ))}
          </div>
          <span className="onboarding-preview-profile"><User /></span>
        </div>

        <div className="onboarding-preview-sidebar">
          <div className="onboarding-preview-sidebar-header">
            <strong>Mains</strong>
            <div className="onboarding-preview-modes">
              {modes.map((mode) => {
                const Icon = MODE_ICONS[mode];
                const active = mode === DEFAULT_MODE_ID;
                return (
                  <span key={mode} className="onboarding-preview-mode" data-active={active || undefined}>
                    <Icon />
                    {active && <span>{MODE_CONFIGS[mode].label}</span>}
                  </span>
                );
              })}
            </div>
            <Search />
          </div>
          <div className="onboarding-preview-new">
            <New /><span>{newChatLabel}</span>
          </div>
          <div className="onboarding-preview-section">
            <span>Projects</span><Plus />
          </div>
          <div className="onboarding-preview-project">
            <ProjectFolder /><span>My project</span>
          </div>
          <div className="onboarding-preview-section">Recents</div>
          <div className="onboarding-preview-chat glass-outline glass-outline-soft">
            <ProviderIcon className={provider?.accentClassName} /><span>{newChatLabel}</span>
          </div>
        </div>

        <div className="onboarding-preview-content">
          <div className="onboarding-preview-header">
            <ProviderIcon className={provider?.accentClassName} />
            <span>{newChatLabel}</span>
            <Plus className="onboarding-preview-header-action" />
          </div>
          <div className="onboarding-preview-home">
            <WorkspaceEmptyState />
            <div className="onboarding-preview-prompt">
              <div className="onboarding-preview-context glass-outline glass-outline-soft">
                <ProjectFolder /><span>No workspace</span><ArrowUp className="rotate-180" />
              </div>
              <div className="onboarding-preview-composer glass-outline">
                <span className="onboarding-preview-placeholder">{composerPlaceholder.initial}</span>
                <div className="onboarding-preview-toolbar">
                  <Plus />
                  <span className="onboarding-preview-model">
                    <ProviderIcon className={provider?.accentClassName} />
                    <span>{provider?.label ?? "Choose a model"}</span>
                  </span>
                  <Lock className="onboarding-preview-permissions" />
                  <span className="onboarding-preview-send"><ChevronUp /></span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
