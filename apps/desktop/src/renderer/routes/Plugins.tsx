import { lazy, Suspense } from "react";
import { Navigate, useSearchParams } from "react-router-dom";
import { CircleSpinner, getSegmentedTabId, Heading3, Muted, SegmentedTabs } from "@/components/ui";
import { PageShell } from "@/components/layout/page-shell";
import { useActiveSpace } from "@/hooks/use-active-space";
import { usePluginProviders } from "@/hooks/use-plugin-providers";
import { cn } from "@/lib/cn";

const ProviderPlugins = lazy(() => import("@/features/settings/components/provider-plugins"));

function catalogParams(current: URLSearchParams, providerId: string) {
  const next = new URLSearchParams(current);
  next.set("provider", providerId);
  next.delete("plugin");
  return next;
}

function LoadingPlugins() {
  return (
    <div role="status" className="flex items-center gap-2 text-primary-500">
      <CircleSpinner className="size-4" />
      <Muted>Loading plugins…</Muted>
    </div>
  );
}

export default function PluginsPage() {
  const { activeSpace, isLoaded } = useActiveSpace();
  const { providers, isLoading, disabledReason } = usePluginProviders();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedProvider = searchParams.get("provider");
  // A link can target a different catalog without switching the user's chat.
  const providerId = providers.find((item) => item.providerId === requestedProvider)?.providerId
    ?? providers.find((item) => item.providerId === activeSpace?.providerId)?.providerId
    ?? providers[0]?.providerId;
  const loading = !isLoaded || isLoading;

  return (
    <PageShell className="max-w-360 px-6 pt-8 md:px-12 md:pt-10 xl:px-16">
      <div className="mb-6 flex flex-wrap items-center gap-4">
        <Heading3 className="font-sf-expanded">Plugins</Heading3>
        {!loading && providerId && (
          <SegmentedTabs
            id="plugin-providers"
            aria-label="Plugin provider"
            panelId="plugin-catalog"
            value={providerId}
            onChange={(next) => {
              if (next !== providerId) setSearchParams(catalogParams(searchParams, next));
            }}
            options={providers.map(({ providerId, label, icon, accentIcon, accentClassName }) => {
              const Icon = accentIcon ?? icon;
              return {
                value: providerId,
                label: <span className="flex items-center justify-center gap-1.5">
                  <Icon aria-hidden="true" className={cn("size-4", accentClassName)} />
                  {label}
                </span>,
              };
            })}
          />
        )}
      </div>

      {loading ? <LoadingPlugins /> : providerId ? (
        <div id="plugin-catalog" role="tabpanel" aria-labelledby={getSegmentedTabId("plugin-providers", providerId)}>
          {requestedProvider && requestedProvider !== providerId ? (
            <Navigate replace to={{ search: catalogParams(searchParams, providerId).toString() }} />
          ) : (
            <Suspense fallback={<LoadingPlugins />}>
              <ProviderPlugins providerId={providerId} />
            </Suspense>
          )}
        </div>
      ) : (
        <Muted>{disabledReason}</Muted>
      )}
    </PageShell>
  );
}
