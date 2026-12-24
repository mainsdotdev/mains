import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import fuzzysort from "fuzzysort";
import { Button, Text } from "@/components/ui";
import { cn } from "@/lib/cn";
import { ProjectIcon } from "./project-icon";
import SearchBar from "./search-bar";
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
  type SettingsRouteId,
} from "@/features/settings/settings-sections";
import { getSearchableSettings } from "@/features/settings/lib/settings-search";
import { useKeyboardShortcut } from "@/providers/keyboard-shortcuts-provider";

interface SettingsViewProps {
  onClose: () => void;
}

interface SettingsNavLink {
  key: string;
  sectionId: SettingsRouteId;
  title: string;
  subtitle: string;
  keywords: string;
  icon: ReactNode;
  href: string;
  isActive: boolean;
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
  const navRef = useRef<HTMLElement>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const query = searchQuery.trim();
  const navigate = useNavigate();
  const location = useLocation();
  const dispatch = useAppDispatch();
  const isMobile = useIsMobile();
  useKeyboardShortcut("app.closeSettings", onClose, {
    allowInEditable: true,
  });

  useLayoutEffect(() => {
    if (navRef.current) navRef.current.scrollTop = 0;
  }, [query]);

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
  const activeSetting = searchParams.get("setting");

  const { data: account } = useGetAccountQuery();
  const { data: codeProjects = [] } = useListProjectsQuery();
  const { data: collections = [] } = useListCollectionsQuery(
    { accountId: account?.id ?? "" },
    { skip: !account?.id },
  );

  const groups = SETTINGS_NAV_GROUPS.map((group) => ({
    id: group.id,
    label: group.label,
    links: group.items.map<SettingsNavLink>((item) => ({
      key: item.id,
      sectionId: item.id,
      title: item.label,
      subtitle: group.label,
      keywords: item.id,
      icon: item.icon
        ? <item.icon className={cn("size-3.5", item.id === "pi" && "[&_path]:fill-current")} />
        : <span className="size-4 rounded bg-primary-300 dark:bg-primary-700" />,
      href: `/settings?section=${item.id}`,
      isActive: isOnSettingsPage && isSettingsNavItemActive(item, activeSection),
    })),
  }));
  // Both kinds show in every mode. Code project settings are device-local: another
  // device's checkout of the same repository is managed on that device, so only
  // this device's projects show.
  const projectGroups = [
    {
      kind: "code",
      label: "Code Projects",
      projects: codeProjects.filter((project) => !project.isReplica),
    },
    {
      kind: "collection",
      label: "Work Projects",
      projects: collections.filter((collection) => !collection.isArchived),
    },
  ].map(({ kind, label, projects }) => ({
    kind,
    label,
    links: projects.map<SettingsNavLink>((project) => ({
      key: `project:${kind}:${project.id}`,
      sectionId: "projects",
      title: project.name,
      subtitle: label,
      keywords: `${label} ${kind} ${project.name}`,
      icon: <ProjectIcon icon={project.icon} projectName={project.name} />,
      href: `/settings?section=projects&kind=${kind}&id=${encodeURIComponent(project.id)}`,
      isActive: isOnSettingsPage && activeSection === "projects" && activeId === project.id,
    })),
  }));

  const results = query
    ? fuzzysort.go(query, [
        ...groups.flatMap((group) => group.links.flatMap((link) => [
          { ...link, isActive: link.isActive && !activeSetting },
          ...getSearchableSettings(link.sectionId).map<SettingsNavLink>((setting) => ({
            ...link,
            key: `${link.key}:${setting.searchId}`,
            title: setting.title,
            subtitle: link.title,
            keywords: `${link.title} ${setting.title} ${setting.keywords}`,
            href: `${link.href}&setting=${setting.searchId}`,
            isActive: isOnSettingsPage && activeSection === link.sectionId && activeSetting === setting.searchId,
          })),
        ])),
        ...projectGroups.flatMap((group) => group.links),
      ], { keys: ["title", "keywords"], threshold: 0.5 }).map((result) => result.obj)
    : [];

  const renderLink = (link: SettingsNavLink) => (
    <Button
      key={link.key}
      aria-label={query ? `${link.title}, ${link.subtitle}` : undefined}
      aria-current={link.isActive ? "page" : undefined}
      onClick={() => goTo(link.href)}
      className={cn(
        "flex w-full gap-2 rounded-xl px-2.5 py-1.5 text-left text-sm",
        query ? "items-start" : "items-center",
        link.isActive
          ? "glass-outline bg-shell-selection text-primary-900 dark:text-primary-100"
          : "bg-transparent text-primary-800 hover:bg-primary/50 dark:text-primary-200 dark:hover:bg-primary/5",
        link.isActive && link.sectionId !== "projects" && "glass-outline-soft",
      )}
    >
      <span aria-hidden="true" className={cn("flex size-4 shrink-0 items-center justify-center", query && "mt-0.5")}>
        {link.icon}
      </span>
      <span className="min-w-0">
        <span className={cn("block", link.sectionId === "projects" && "truncate")}>{link.title}</span>
        {query && <Text as="span" size="xs" tone="subtle" className="mt-0.5 block">{link.subtitle}</Text>}
      </span>
    </Button>
  );

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-col items-start pt-12 pb-1 px-5 md:pt-2">
        <Text as="h2" id={headingId} size="base" weight="medium" className="font-sf-expanded">
          Settings
        </Text>
      </div>

      <form
        role="search"
        aria-label="Settings"
        className="my-3 h-8 shrink-0 px-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (results[0]) goTo(results[0].href);
        }}
      >
        <SearchBar
          persistent
          searchQuery={searchQuery}
          searchLabel="Search settings"
          onSearchChange={setSearchQuery}
          onClear={() => setSearchQuery("")}
        />
      </form>

      <nav
        ref={navRef}
        aria-labelledby={headingId}
        className="scroll-bounce noscrollbar mb-1 min-h-0 flex-1 overflow-y-auto px-3"
      >
        {query ? (
          results.length > 0 ? (
            <div className="space-y-0.5">{results.map(renderLink)}</div>
          ) : (
            <Text size="sm" tone="subtle" role="status" className="px-2.5 py-3">
              No settings found
            </Text>
          )
        ) : (
          <>
            {groups.map((group) => (
              <SettingsNavGroup key={group.id} label={group.label}>
                {group.links.map(renderLink)}
              </SettingsNavGroup>
            ))}
            {projectGroups.map((group) => group.links.length > 0 && (
              <SettingsNavGroup key={group.kind} label={group.label}>
                {group.links.map(renderLink)}
              </SettingsNavGroup>
            ))}
          </>
        )}
      </nav>
    </div>
  );
}
