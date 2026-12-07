import { Suspense, useMemo } from "react";
import { Navigate, useLocation, useSearchParams } from "react-router-dom";
import {
  getSettingsRouteId,
  getSettingsSection,
} from "@/features/settings/settings-sections";
import { SettingsPageShell, SettingsSearchTarget } from "@/features/settings/components/settings-layout";
import { PageShell } from "@/components/layout/page-shell";

export default function SettingsPage() {
  const [searchParams] = useSearchParams();
  const { key: navigationKey } = useLocation();
  const settingId = searchParams.get("setting");
  // Reopening a result focuses its control again without remounting the page.
  const target = useMemo(
    () => settingId ? { id: settingId, navigationKey } : null,
    [settingId, navigationKey],
  );
  if (searchParams.get("section") === "bridge") {
    return <Navigate to="/bridge" replace />;
  }
  // Connections are hidden from Settings for now; /tasks owns them.
  if (searchParams.get("section") === "connections") {
    return <Navigate to="/tasks" replace />;
  }

  const activeSection = getSettingsRouteId(searchParams.get("section"));
  const section = getSettingsSection(activeSection);
  const { Component } = section;

  return (
    <PageShell>
      <Suspense
        key={section.id}
        fallback={<SettingsPageShell title={section.label} isLoading />}
      >
        <SettingsSearchTarget.Provider value={target}>
          <Component />
        </SettingsSearchTarget.Provider>
      </Suspense>
    </PageShell>
  );
}
