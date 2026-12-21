import type { Space } from "@/lib/redux/api";
import { Button } from "@/components/ui";
import { getProviderVariantById } from "@/lib/provider-variants";
import { ProviderUsageTooltip } from "@/features/settings/components/provider-usage-tooltip";

interface ComposerProviderListProps {
  spaces: Space[];
  activeSpaceId: string;
  onSpaceChange: (spaceId: string) => void;
  handoff?: boolean;
  disabled?: boolean;
}

/** Multiple profiles for one provider stay individually selectable. */
export default function ComposerProviderList({
  spaces, activeSpaceId, onSpaceChange, handoff, disabled,
}: ComposerProviderListProps) {
  const hasCurrent = spaces.some((space) => space.id === activeSpaceId);
  return (
    <div role="group" aria-label={handoff ? "Handoff to another provider" : "Providers"}
      className={`flex w-fit gap-0.5 p-1 ${hasCurrent ? "flex-col" : "flex-row"}`}>
      {spaces.map((space) => {
        const descriptor = getProviderVariantById(space.providerId);
        if (!descriptor) return null;
        const Icon = descriptor.accentIcon ?? descriptor.icon;
        const active = activeSpaceId === space.id;
        const multiple = spaces.some((other) => other.id !== space.id && other.providerId === space.providerId);
        const name = multiple ? descriptor.label + " · " + space.name : descriptor.label;
        const label = handoff && !active ? "Handoff to " + name : name;
        return (
          <ProviderUsageTooltip key={space.id} id={`space-usage-${space.id}`}
            providerId={space.providerId} name={label} position="left">
            <Button type="button" variant="bare" disabled={disabled && !active}
              onClick={() => onSpaceChange(space.id)}
              aria-label={label} aria-pressed={active} aria-describedby={`space-usage-${space.id}`}
              className={`flex size-8 items-center justify-center rounded-xl transition-colors disabled:opacity-50 ${
                active ? "bg-primary-200/70 text-primary-950 dark:bg-primary-800 dark:text-primary"
                  : "text-primary-700 enabled:hover:bg-primary-200/40 dark:text-primary-300 dark:enabled:hover:bg-primary-800"
              }`}>
              <Icon aria-hidden="true" className={`size-4 shrink-0 ${descriptor.accentClassName}`} />
            </Button>
          </ProviderUsageTooltip>
        );
      })}
    </div>
  );
}
