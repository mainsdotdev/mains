import type { ReactNode } from "react";
import type { ProviderId } from "@mains/contracts/provider-ids";
import { Button, Text, Tooltip } from "@/components/ui";
import { Brain, Handoff } from "@/components/ui/icons";
import { cn } from "@/lib/cn";
import { formatComposerModelName, resolveModelDisplayName } from "@/lib/model-display";
import { getProviderVariantById, type ProviderVariant } from "@/lib/provider-variants";
import type { ModelInfo } from "@/lib/redux/api";
import type { ModelChangeMarker } from "../lib/transcript-rows";

function ChangeSeparator({ label, children }: { label: string; children: ReactNode }) {
  const rule = <span aria-hidden="true" className="min-w-6 flex-1 border-t border-dashed border-primary-300/80 dark:border-primary-800" />;
  return (
    <div role="note" aria-label={label} className="flex items-center gap-3 py-1">
      {rule}
      <Text as="div" size="s" tone="faint" className="flex min-w-0 items-center gap-1.5">
        {children}
      </Text>
      {rule}
    </div>
  );
}

function handoffEndpoint(providerId: ProviderId, model: string) {
  const provider = getProviderVariantById(providerId)!;
  // Use the version recorded on this turn, even if a rolling alias in the
  // current catalog now points at another release.
  const name = formatComposerModelName(model, provider.variant);
  const label = name.replace(/^(GPT|Claude)\s+/i, "");
  const Icon = provider.accentIcon ?? provider.icon;
  return {
    label: label || provider.label,
    description: label ? `${provider.label} (${label})` : provider.label,
    icon: <Icon aria-hidden="true" className={cn("size-3.5 shrink-0", provider.accentClassName)} />,
  };
}

export function ModelChangeNotice({ fromModel, toModel, handoff, variant, models }: ModelChangeMarker & {
  variant: ProviderVariant;
  models: ModelInfo[];
}) {
  if (handoff) {
    const from = handoffEndpoint(handoff.fromProviderId, fromModel);
    const to = handoffEndpoint(handoff.toProviderId, toModel);
    const sameLabel = from.label === to.label;
    const endpoint = (item: typeof from) => (
      <span className="inline-flex min-w-0 items-center gap-1.5" title={item.description}>
        {item.icon}
        <span className="truncate">{sameLabel ? item.description : item.label}</span>
      </span>
    );
    return (
      <ChangeSeparator label={`Context handoff from ${from.description} to ${to.description}`}>
        <span className="flex min-w-0 flex-wrap items-center justify-center gap-x-2 gap-y-1">
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <Handoff className="size-4 shrink-0" aria-hidden />
            Context handoff
          </span>
          <span className="inline-flex min-w-0 max-w-full items-center gap-1.5">
            {endpoint(from)}
            <span aria-hidden="true">→</span>
            {endpoint(to)}
          </span>
        </span>
      </ChangeSeparator>
    );
  }

  const fromLabel = resolveModelDisplayName(fromModel, models, variant);
  const toLabel = resolveModelDisplayName(toModel, models, variant);
  const label = `Model changed from ${fromLabel} to ${toLabel}`;
  return (
    <ChangeSeparator label={label}>
      <Brain className="size-4 shrink-0" aria-hidden />
      <span>{label}.</span>
      <Tooltip
        position="top-left"
        className="max-w-72 whitespace-normal px-3 py-2 text-center"
        content={
          <span>
            A different model may interpret the conversation differently.
            <br />
            Earlier context may be condensed to fit the new model.
          </span>
        }
      >
        <Button
          aria-label="About changing models"
          className="flex size-4 shrink-0 items-center justify-center rounded-full border border-current text-[10px] font-semibold leading-none opacity-90 transition-opacity hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none"
        >
          i
        </Button>
      </Tooltip>
    </ChangeSeparator>
  );
}
