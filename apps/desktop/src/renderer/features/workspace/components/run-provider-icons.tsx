import { cn } from "@/lib/cn";
import { getProviderVariantById, type ProviderVariantDescriptor } from "@/lib/provider-variants";

/** Last-used order puts the current provider in front, with its full mark visible. */
export function RunProviderIcons({ provider, previousProviderIds, small }: {
  provider?: ProviderVariantDescriptor;
  previousProviderIds?: readonly string[];
  small?: boolean;
}) {
  if (!provider) return null;
  const providers: ProviderVariantDescriptor[] = [];
  for (const id of new Set(previousProviderIds)) {
    const previous = getProviderVariantById(id);
    if (previous && id !== provider.providerId) providers.push(previous);
  }
  providers.push(provider);
  const title = providers.length === 1 ? provider.label
    : providers.map(item => item === provider ? `${item.label} (current)` : item.label).join(", ");

  return (
    <span aria-hidden="true" title={title} className={cn(
      "inline-flex shrink-0 items-center text-primary-800 dark:text-primary-200",
      small ? "-space-x-1.25" : "-space-x-1.5",
    )}>
      {providers.map((item) => {
        const Icon = item.accentIcon ?? item.icon;
        return <Icon key={item.providerId} className={cn(
          small ? "size-3.5" : "size-4", item.accentClassName,
          // Cut around the next icon so the gap follows hover and selection backgrounds.
          item !== provider && (small
            ? "[mask-image:radial-gradient(circle_at_16px_50%,transparent_8px,currentColor_8.5px)]"
            : "[mask-image:radial-gradient(circle_at_18px_50%,transparent_9px,currentColor_9.5px)]"),
        )} />;
      })}
    </span>
  );
}
