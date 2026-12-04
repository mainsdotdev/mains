import { useId, type ReactNode } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { Button, Text } from "@/components/ui";
import { ProjectIcon } from "./project-icon";
import {
  useGetAccountQuery,
  useListCollectionsQuery,
  useListProjectsQuery,
} from "@/lib/redux/api";
import { useAppDispatch } from "@/lib/redux/hooks";
import { setSidebarCollapsed } from "@/lib/redux/slices/appSettingsSlice";
import { useIsMobile } from "@/lib/platform";
import {
  getSettingsRouteId,
  isSettingsNavItemActive,
  SETTINGS_NAV_GROUPS,
  type SettingsNavItem,
  type SettingsRouteId,
} from "@/features/settings/settings-sections";
import { useActiveSpace } from "@/hooks/use-active-space";
import { useKeyboardShortcut } from "@/providers/keyboard-shortcuts-provider";

interface SettingsViewProps {
  onClose: () => void;
}

function SettingsNavGroup({ label, children }: { label: string; children: ReactNode }) {
  const headingId = useId();

  return (
    <div role="group" aria-labelledby={headingId} className="py-3 first:pt-0 last:pb-1">
      <Text as="h3" id={headingId} size="xs" tone="subtle" weight="semibold" className="mb-1.5 px-2.5">
        {label}
      </Text>
      <div className="space-y-0.5">{children}</div>
    </div>
  );
}

export default function SettingsView({ onClose }: SettingsViewProps) {
  const headingId = useId();
  const navigate = useNavigate();
  const location = useLocation();
  const dispatch = useAppDispatch();
  const isMobile = useIsMobile();
  const { activeSpace } = useActiveSpace();
  const showCollections = activeSpace?.mode !== "developer";
  useKeyboardShortcut("app.closeSettings", onClose, {
    allowInEditable: true,
  });

  // The settings nav lives in the sidebar; on mobile that's an overlay drawer, so
  // close it after picking a section/project to reveal the content underneath.
  const goTo = (url: string) => {
    navigate(url);
    if (isMobile) dispatch(setSidebarCollapsed(true));
  };

  const isOnSettingsPage = location.pathname === "/settings";
  const searchParams = new URLSearchParams(location.search);
  const activeSection = getSettingsRouteId(searchParams.get("section"));
  const activeId = searchParams.get("id");

  const { data: account } = useGetAccountQuery();
  const { data: codeProjects = [] } = useListProjectsQuery(undefined, {
    skip: showCollections,
  });
  const { data: collections = [] } = useListCollectionsQuery(
    { accountId: account?.id ?? "" },
    { skip: !showCollections || !account?.id },
  );
  // Project settings are device-local: another device's checkout of the same
  // repository is managed on that device, so only this device's projects show.
  const projects = showCollections
    ? collections.filter((collection) => !collection.isArchived)
    : codeProjects.filter((project) => !project.isReplica);
  const projectKind = showCollections ? "collection" : "code";

  const handleSectionClick = (sectionId: SettingsRouteId) => {
    goTo(`/settings?section=${sectionId}`);
  };

  const renderSectionButton = (item: SettingsNavItem) => {
    const IconComponent = item.icon;
    const isActive = isOnSettingsPage && isSettingsNavItemActive(item, activeSection);
    return (
      <Button
        key={item.id}
        aria-current={isActive ? "page" : undefined}
        onClick={() => handleSectionClick(item.id)}
        className={`w-full cursor-pointer text-left px-2.5 py-1.5 rounded-xl text-sm  transition-all flex items-center gap-2
          ${
            isActive
              ? " glass-outline-soft glass-outline bg-primary-200/50 dark:bg-primary/5 text-primary-900 dark:text-primary-100"
              : "text-primary-800 dark:text-primary-200 bg-transparent hover:bg-primary/50 dark:hover:bg-primary/5"
          }
          `}
      >
        {IconComponent ? (
          <IconComponent className="size-3.5 shrink-0" />
        ) : (
          <div className="size-4 rounded bg-primary-300 dark:bg-primary-700" />
        )}
        <span>{item.label}</span>
      </Button>
    );
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-col items-start pt-12 pb-1 px-5 md:pt-2">
        <Text as="h2" id={headingId} size="base" weight="medium" className="font-sf-expanded">
          Settings
        </Text>
      </div>

      <nav
        aria-labelledby={headingId}
        className="scroll-bounce noscrollbar mt-2 mb-1 min-h-0 flex-1 overflow-y-auto px-3"
      >
        {SETTINGS_NAV_GROUPS.map((group) => (
          <SettingsNavGroup key={group.id} label={group.label}>
            {group.items.map(renderSectionButton)}
          </SettingsNavGroup>
        ))}

        {projects.length > 0 && (
          <SettingsNavGroup label="Projects">
            {projects.map((project) => {
              const isActive =
                isOnSettingsPage &&
                activeSection === "projects" &&
                activeId === project.id;
              return (
                <Button
                  key={project.id}
                  aria-current={isActive ? "page" : undefined}
                  onClick={() =>
                    goTo(
                      `/settings?section=projects&kind=${projectKind}&id=${encodeURIComponent(project.id)}`,
                    )
                  }
                  className={`w-full cursor-pointer text-left px-2.5 py-1.5 rounded-xl text-sm transition-all flex items-center gap-2
                    ${
                      isActive
                        ? " glass-outline bg-primary-200/50 dark:bg-primary/5 text-primary-900 dark:text-primary-100"
                        : "text-primary-800 dark:text-primary-200 bg-transparent hover:bg-primary/50 dark:hover:bg-primary/5"
                    }
                    `}
                >
                  <div className="size-4 rounded-md flex items-center justify-center text-t text-primary-900 dark:text-primary-100 shrink-0">
                    <ProjectIcon icon={project.icon} projectName={project.name} />
                  </div>
                  <span className="truncate">{project.name}</span>
                </Button>
              );
            })}
          </SettingsNavGroup>
        )}
      </nav>
    </div>
  );
}
