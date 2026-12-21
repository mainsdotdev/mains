import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Alert,
  Body,
  Button,
  Caption,
  Checkbox,
  getSegmentedTabId,
  Input,
  Muted,
  SegmentedTabs,
  StatusBadge,
  toast,
  Text,
} from "@/components/ui";
import {
  Archive,
  Bot,
  Close,
  Search,
  Trash,
  Warning,
} from "@/components/ui/icons";
import { extractErrorMessage } from "@/lib/extract-error-message";
import { formatAbsoluteDate } from "@/lib/format-date";
import { ProjectIcon } from "@/components/layout/sidebar/project-icon";
import DeleteConfirmationModal from "@/components/layout/sidebar/delete-confirmation-modal";
import { getProviderVariantById } from "@/lib/provider-variants";
import { getTransport } from "@/lib/transport";
import { AssistantAvatar } from "@/features/assistants/components/assistant-avatar";
import { assistantHref } from "@/features/assistants/lib/assistant-navigation";
import { RunProviderIcons } from "@/features/workspace/components/run-provider-icons";
import {
  useDeleteRunMutation,
  useDeleteWorkspaceMutation,
  useListArchivedRunsQuery,
  useListArchivedWorkspacesQuery,
  useUnarchiveRunMutation,
  useUnarchiveWorkspaceMutation,
  type ArchivedRun,
  type ArchivedWorkspace,
} from "@/lib/redux/api";
import { SettingsPageShell, SettingsSection } from "../settings-layout";

type ArchiveTab = "workspaces" | "runs";


/** Settings › Archive — recovery and permanent deletion for workspaces and runs. */
export default function ArchiveSettings() {
  const [activeTab, setActiveTab] = useState<ArchiveTab>("workspaces");
  const workspacesQuery = useListArchivedWorkspacesQuery();
  const runsQuery = useListArchivedRunsQuery();

  const isLoading =
    activeTab === "workspaces"
      ? workspacesQuery.isLoading
      : runsQuery.isLoading;
  const error =
    activeTab === "workspaces" ? workspacesQuery.error : runsQuery.error;

  return (
    <SettingsPageShell
      title="Archive"
      headerActions={
        <SegmentedTabs
          id="archive-tabs"
          value={activeTab}
          onChange={setActiveTab}
          options={[
            {
              value: "workspaces",
              label: `Workspaces`,
            },
            {
              value: "runs",
              label: `Runs`,
            },
          ]}
          panelId="archive-panel"
          aria-label="Archive type"
          className="min-w-40"
        />
      }
    >
      <div
        id="archive-panel"
        role="tabpanel"
        aria-labelledby={getSegmentedTabId("archive-tabs", activeTab)}
      >
        {isLoading ? (
          <Muted>Loading...</Muted>
        ) : error ? (
          <Muted>{`Unable to load archived ${activeTab}.`}</Muted>
        ) : activeTab === "workspaces" ? (
          <ArchivedWorkspacesPanel workspaces={workspacesQuery.data ?? []} />
        ) : (
          <ArchivedRunsPanel runs={runsQuery.data ?? []} />
        )}
      </div>
    </SettingsPageShell>
  );
}

function ArchivedWorkspacesPanel({
  workspaces,
}: {
  workspaces: ArchivedWorkspace[];
}) {
  const [unarchiveWorkspace] = useUnarchiveWorkspaceMutation();
  const [deleteWorkspace, { isLoading: isDeleting }] =
    useDeleteWorkspaceMutation();
  const [pendingDelete, setPendingDelete] = useState<ArchivedWorkspace | null>(
    null,
  );
  const [removeWorktree, setRemoveWorktree] = useState(false);
  const [search, setSearch] = useState("");

  // Everything the row prints, plus the paths behind it — a workspace is as
  // often remembered by its folder or branch as by its name.
  const matches = useMemo(() => {
    const normalizedSearch = search.trim().toLowerCase();
    if (!normalizedSearch) return workspaces;
    return workspaces.filter((workspace) =>
      [
        workspace.name,
        workspace.projectName,
        workspace.worktree?.name,
        workspace.baseBranch,
        workspace.rootPath,
      ]
        .filter(Boolean)
        .some((value) => value!.toLowerCase().includes(normalizedSearch)),
    );
  }, [workspaces, search]);

  const handleUnarchive = async (workspace: ArchivedWorkspace) => {
    try {
      await unarchiveWorkspace(workspace.id).unwrap();
      toast.success(`${workspace.name} restored`);
    } catch (err: any) {
      toast.error(extractErrorMessage(err, "Failed to unarchive workspace"));
    }
  };

  const openDelete = (workspace: ArchivedWorkspace) => {
    setPendingDelete(workspace);
    setRemoveWorktree(false);
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete) return;
    const { id, name, worktree } = pendingDelete;
    try {
      await deleteWorkspace({
        id,
        removeWorktree: removeWorktree && !!worktree,
      }).unwrap();
      toast.success(`${name} deleted`);
      setPendingDelete(null);
    } catch (err: any) {
      toast.error(extractErrorMessage(err, "Failed to delete workspace"));
    }
  };

  if (workspaces.length === 0) {
    return (
      <ArchiveEmptyState
        title="No archived workspaces"
        description="Workspaces you archive from the sidebar will appear here."
      />
    );
  }

  return (
    <>
      <ArchiveSearch
        value={search}
        onChange={setSearch}
        label="Search archived workspaces"
      />

      {matches.length === 0 ? (
        <div className="py-14 text-center">
          <Muted>No archived workspaces match “{search}”.</Muted>
        </div>
      ) : (
        <SettingsSection
          title={`${matches.length} archived workspace${matches.length === 1 ? "" : "s"}`}
        >
          {matches.map((workspace, index) => (
            <div
              key={workspace.id}
              className={
                index > 0
                  ? "border-t border-primary-200/60 dark:border-primary-800/20"
                  : undefined
              }
            >
              <ArchivedWorkspaceRow
                workspace={workspace}
                onUnarchive={() => handleUnarchive(workspace)}
                onDelete={() => openDelete(workspace)}
              />
            </div>
          ))}
        </SettingsSection>
      )}

      <Alert
        isOpen={!!pendingDelete}
        title="Delete workspace?"
        description={`${pendingDelete?.name ?? "This workspace"} will be permanently deleted along with its runs and review history. This cannot be undone.`}
        primaryButtonText="Delete"
        secondaryButtonText="Cancel"
        primaryButtonVariant="danger"
        isPrimaryLoading={isDeleting}
        onPrimary={handleConfirmDelete}
        onSecondary={() => setPendingDelete(null)}
      >
        {pendingDelete?.worktree ? (
          <label className="flex cursor-pointer items-center gap-2.5">
            <Checkbox
              checked={removeWorktree}
              onChange={setRemoveWorktree}
              aria-label="Also remove the worktree from disk"
            />
            <Caption tone="default">
              Also remove the worktree from disk
            </Caption>
          </label>
        ) : (
          <Caption className="block opacity-70">
            The folder at {pendingDelete?.rootPath} is left untouched — it is
            your repository, not a worktree Mains created.
          </Caption>
        )}
      </Alert>
    </>
  );
}

type RunSectionKey = "code" | "chats" | "mates";

interface RunGroup {
  key: string;
  /** Mate, workspace, or project name. */
  title: string;
  /** The group's own icon, or null to fall back to a plain folder. */
  icon: string | null;
  assistant?: ArchivedRun["assistant"];
  workspaceArchived: boolean;
  runs: ArchivedRun[];
}

const RUN_SECTIONS: readonly {
  key: RunSectionKey;
  label: string;
  /** Singular noun for the per-group count. */
  noun: string;
}[] = [
  { key: "code", label: "Code", noun: "run" },
  { key: "chats", label: "Chats", noun: "chat" },
  { key: "mates", label: "Mate chats", noun: "chat" },
];

/**
 * Filters archived runs by `search` and lays them out as sections of groups.
 * A Mate owns its chat even when that chat ran in a workspace.
 */
export function groupArchivedRuns(runs: ArchivedRun[], search: string) {
  const normalizedSearch = search.trim().toLowerCase();
  const buckets: Record<RunSectionKey, Map<string, RunGroup>> = {
    code: new Map(),
    chats: new Map(),
    mates: new Map(),
  };

  for (const run of runs) {
    const section = run.assistantId ? "mates" : run.mode === "developer" ? "code" : "chats";
    const owner = section === "mates" ? run.assistant
      : section === "code" ? run.workspace
      : run.collection;
    if (normalizedSearch) {
      const providerNames = [run.providerId, ...(run.previousProviderIds ?? [])]
        .map(id => getProviderVariantById(id)?.label ?? id);
      const matches = [run.title, run.goal, run.model, owner?.name, ...providerNames]
        .some(value => value?.toLowerCase().includes(normalizedSearch));
      if (!matches) continue;
    }

    const bucket = buckets[section];
    const key = run.assistantId ?? owner?.id ?? (section === "code" ? "unassigned" : "unfiled");
    const group = bucket.get(key) ?? {
      key,
      title: owner?.name ?? (section === "mates" ? "Unknown Mate"
        : section === "code" ? "No workspace" : "No project"),
      icon: owner && "icon" in owner ? owner.icon : null,
      assistant: run.assistant,
      workspaceArchived: section === "code" && !!run.workspace?.isArchived,
      runs: [],
    };
    group.runs.push(run);
    bucket.set(key, group);
  }

  return RUN_SECTIONS.map((section) => ({
    ...section,
    groups: [...buckets[section.key].values()],
  })).filter((section) => section.groups.length > 0);
}

/**
 * The filter box both tabs sit behind — right-aligned and narrow so it reads as
 * a filter over the list rather than the page's own header.
 */
function ArchiveSearch({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
}) {
  return (
    <div className="mb-7 flex justify-end">
      <div className="relative w-64 max-w-full">
        <Search className="pointer-events-none absolute left-3 top-1/2 z-10 size-4 -translate-y-1/2 text-primary-400" />
        <Input
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={label}
          aria-label={label}
          className={`bg-primary-100 dark:bg-primary-900 pl-9 ${value ? "pr-9" : "pr-3"}`}
        />
        {value && (
          <Button
            variant="icon" iconSize="sm"
            onClick={() => onChange("")}
            tooltip="Clear search"
            aria-label="Clear search"
            className="absolute right-2 top-1/2 z-10 -translate-y-1/2"
          >
            <Close className="size-3" />
          </Button>
        )}
      </div>
    </div>
  );
}

function ArchivedRunsPanel({ runs }: { runs: ArchivedRun[] }) {
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const [pendingDelete, setPendingDelete] = useState<ArchivedRun | null>(null);
  const [pendingGroupDelete, setPendingGroupDelete] = useState<{ group: RunGroup; noun: string } | null>(null);
  const [isDeletingGroup, setIsDeletingGroup] = useState(false);
  const [unarchiveRun, { isLoading: isRestoring, originalArgs: restoringRunId }] = useUnarchiveRunMutation();
  const [deleteRun, { isLoading: isDeleting }] = useDeleteRunMutation();
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const sections = useMemo(
    () => groupArchivedRuns(runs, search),
    [runs, search],
  );

  const hasMatches = sections.length > 0;

  const handleUnarchive = async (run: ArchivedRun) => {
    const transport = getTransport();
    try {
      const restored = await unarchiveRun(run.id).unwrap();
      if (!mounted.current || getTransport() !== transport) return;
      toast.success(`${runDisplayTitle(run)} restored`);
      const mateId = restored.assistantId ?? run.assistantId;
      if (mateId) navigate(assistantHref(mateId, restored.id, "chats"));
    } catch (err) {
      if (mounted.current && getTransport() === transport) {
        toast.error(extractErrorMessage(err, "Failed to unarchive run"));
      }
    }
  };

  const handleDelete = async () => {
    if (!pendingDelete) return;
    try {
      await deleteRun(pendingDelete.id).unwrap();
      toast.success(`${runDisplayTitle(pendingDelete)} deleted`);
      setPendingDelete(null);
    } catch (err: any) {
      toast.error(extractErrorMessage(err, "Failed to delete run"));
    }
  };

  // One run at a time through the same delete path as a single row, so each
  // run's provider-side cleanup (Codex threads) runs exactly as it would alone.
  const handleDeleteGroup = async () => {
    if (!pendingGroupDelete) return;
    const { group, noun } = pendingGroupDelete;
    const total = group.runs.length;
    const transport = getTransport();
    const isCurrent = () => mounted.current && getTransport() === transport;
    let deleted = 0;
    setIsDeletingGroup(true);
    try {
      for (const run of group.runs) {
        if (!isCurrent()) return;
        await deleteRun(run.id).unwrap();
        deleted += 1;
      }
      if (isCurrent()) toast.success(`${total} ${noun}s deleted from ${group.title}`);
    } catch (err) {
      if (isCurrent()) {
        const message = extractErrorMessage(err, `Failed to delete ${noun}`);
        toast.error(deleted > 0 ? `Deleted ${deleted} of ${total} ${noun}s. ${message}` : message);
      }
    } finally {
      // Close even after a failure: the group the dialog captured is stale once
      // any of its runs is gone, and the refreshed list offers a fresh retry.
      if (mounted.current) {
        setIsDeletingGroup(false);
        setPendingGroupDelete(null);
      }
    }
  };

  if (runs.length === 0) {
    return (
      <ArchiveEmptyState
        title="No archived runs"
        description="Archived workspace runs, chats, and Mate chats appear here."
      />
    );
  }

  return (
    <>
      <ArchiveSearch
        value={search}
        onChange={setSearch}
        label="Search archived runs"
      />

      {!hasMatches ? (
        <div className="py-14 text-center">
          <Muted>No archived runs match “{search}”.</Muted>
        </div>
      ) : (
        sections.map((section) => (
          <div key={section.key} className="mb-10 last:mb-0">
            <Text
              as="h3"
              size="xs"
              tone="secondary"
              weight="medium"
              className="mb-3 px-1 uppercase tracking-wide"
            >
              {section.label}
            </Text>

            {section.groups.map((group) => (
              <section key={group.key} className="mb-8 last:mb-0">
                <div className="mb-3 flex items-center gap-2 px-1">
                  {group.assistant ? (
                    <AssistantAvatar
                      avatar={group.assistant.avatar}
                      seed={group.assistant.id}
                      animated={false}
                      className="size-6 shrink-0"
                    />
                  ) : section.key === "mates" ? (
                    <Bot aria-hidden="true" className="size-5 shrink-0" />
                  ) : (
                    <span className="flex size-4 shrink-0 items-center justify-center">
                      <ProjectIcon icon={group.icon} projectName={group.title} />
                    </span>
                  )}
                  <Body className="truncate">{group.title}</Body>
                  <div className="ml-auto flex shrink-0 items-center gap-3">
                    {group.runs.length > 1 && (
                      <Button
                        variant="ghost"
                        onClick={() => setPendingGroupDelete({ group, noun: section.noun })}
                        aria-label={`Delete all ${section.noun}s in ${group.title}`}
                        className="min-h-6 gap-1.5 rounded-lg px-2 text-xs font-normal text-primary-700 dark:text-primary-300"
                      >
                        <Trash className="size-3.5" />
                        Delete all
                      </Button>
                    )}
                    <Caption className="opacity-70">
                      {group.runs.length} {section.noun}
                      {group.runs.length === 1 ? "" : "s"}
                    </Caption>
                  </div>
                  {group.workspaceArchived && (
                    <StatusBadge tone="neutral" icon={Archive}>Workspace archived</StatusBadge>
                  )}
                </div>

                <div className="rounded-3xl glass-surface px-4 py-1">
                  {group.runs.map((run, index) => (
                    <div
                      key={run.id}
                      className={
                        index > 0
                          ? "border-t border-primary-200/60 dark:border-primary-800/20"
                          : undefined
                      }
                    >
                      <ArchivedRunRow
                        run={run}
                        restorePending={!!isRestoring}
                        restoring={!!isRestoring && restoringRunId === run.id}
                        onUnarchive={() => handleUnarchive(run)}
                        onDelete={() => setPendingDelete(run)}
                      />
                    </div>
                  ))}
                </div>
              </section>
            ))}
          </div>
        ))
      )}

      <Alert
        isOpen={!!pendingDelete}
        title="Delete run?"
        description="This permanently deletes the run and its stored history from Mains. For Codex runs, the Codex thread and its spawned descendant threads are deleted too. This cannot be undone."
        primaryButtonText="Delete"
        secondaryButtonText="Cancel"
        primaryButtonVariant="danger"
        isPrimaryLoading={isDeleting}
        onPrimary={handleDelete}
        onSecondary={() => setPendingDelete(null)}
      />

      <DeleteConfirmationModal
        isOpen={!!pendingGroupDelete}
        isDeleting={isDeletingGroup}
        title={`Delete all ${pendingGroupDelete?.noun ?? "run"}s?`}
        description={pendingGroupDelete
          ? `${pendingGroupDelete.group.runs.length} archived ${pendingGroupDelete.noun}s in ${pendingGroupDelete.group.title} will be permanently deleted along with their stored history. For Codex runs, the Codex threads and their spawned descendant threads are deleted too. This cannot be undone.`
          : undefined}
        onConfirm={handleDeleteGroup}
        onCancel={() => { if (!isDeletingGroup) setPendingGroupDelete(null); }}
      />
    </>
  );
}

export function ArchivedWorkspaceRow({
  workspace,
  onUnarchive,
  onDelete,
}: {
  workspace: ArchivedWorkspace;
  onUnarchive: () => void;
  onDelete: () => void;
}) {
  const branch = workspace.worktree?.name ?? workspace.baseBranch;
  const projectMissing = workspace.projectName === null;

  return (
    <div className="flex flex-col gap-3 py-3 md:flex-row md:items-center md:justify-between md:gap-8">
      <div className="min-w-0 md:flex-1">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Body className="truncate">{workspace.name}</Body>
          {branch && <Body className="truncate opacity-70">• {branch}</Body>}
          {!workspace.pathExists && (
            <StatusBadge tone="warning" icon={Warning}>Folder missing</StatusBadge>
          )}
          {projectMissing && (
            <StatusBadge tone="warning" icon={Warning}>Project missing</StatusBadge>
          )}
        </div>

        <div className="mt-0.5 flex min-w-0 items-center gap-1">
          <Caption className="truncate opacity-70">
            {formatAbsoluteDate(workspace.updatedAt)}
          </Caption>
        </div>
      </div>

      <ArchiveRowActions
        onDelete={onDelete}
        onUnarchive={onUnarchive}
        unarchiveDisabled={projectMissing}
        unarchiveTooltip={
          projectMissing
            ? "This workspace's Project is missing and it cannot be restored"
            : undefined
        }
      />
    </div>
  );
}

function ArchivedRunRow({
  run,
  onUnarchive,
  onDelete,
  restorePending,
  restoring,
}: {
  run: ArchivedRun;
  onUnarchive: () => void;
  onDelete: () => void;
  restorePending: boolean;
  restoring: boolean;
}) {
  const provider = getProviderVariantById(run.providerId);
  const title = runDisplayTitle(run);
  const unarchiveUnavailableReason = run.assistantId && run.assistant === null
    ? "This chat’s Mate is unavailable"
    : !run.workspace && run.mode === "developer"
      ? "This Code run has no workspace and cannot be restored"
      : run.workspace?.isArchived
        ? "Unarchive the workspace before restoring this run"
        : undefined;

  return (
    <div className="flex flex-col gap-3 py-3 md:flex-row md:items-center md:justify-between md:gap-8">
      <div className="min-w-0 md:flex-1">
        <Body className="block truncate">{title}</Body>

        <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <RunProviderIcons provider={provider} previousProviderIds={run.previousProviderIds} small />
          <Caption className="opacity-70">
            {formatAbsoluteDate(run.updatedAt)}
          </Caption>
        </div>
      </div>

      <ArchiveRowActions
        onDelete={onDelete}
        onUnarchive={onUnarchive}
        unarchiveDisabled={Boolean(unarchiveUnavailableReason) || restorePending}
        unarchiving={restoring}
        unarchiveLabel={run.assistantId ? "Restore" : undefined}
        unarchiveTooltip={unarchiveUnavailableReason}
      />
    </div>
  );
}

function ArchiveRowActions({
  onDelete,
  onUnarchive,
  unarchiveDisabled = false,
  unarchiving = false,
  unarchiveLabel = "Unarchive",
  unarchiveTooltip,
}: {
  onDelete: () => void;
  onUnarchive: () => void;
  unarchiveDisabled?: boolean;
  unarchiving?: boolean;
  unarchiveLabel?: string;
  unarchiveTooltip?: string;
}) {
  return (
    <div className="flex shrink-0 items-center gap-2">
      <Button
        variant="ghost"
        onClick={onDelete}
        tooltip="Delete permanently"
        className="flex rounded-full px-2 py-1 text-primary-700 dark:text-primary-300"
      >
        <Trash className="size-4" />
      </Button>
      <Button
        variant="secondary"
        onClick={onUnarchive}
        disabled={unarchiveDisabled}
        isLoading={unarchiving}
        tooltip={unarchiveTooltip}
      >
        {unarchiveLabel}
      </Button>
    </div>
  );
}

function ArchiveEmptyState({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <div className="flex flex-col items-center gap-2 py-16 text-center">
      <Archive className="size-5 text-primary-600 dark:text-primary-400" />
      <Muted>{title}.</Muted>
      <Caption>{description}</Caption>
    </div>
  );
}

function runDisplayTitle(run: ArchivedRun): string {
  return run.title || run.goal || `Run ${run.id.slice(0, 8)}`;
}
