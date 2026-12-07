import { useId, useState, useSyncExternalStore, type ReactNode } from "react";
import type { CodexHook } from "@mains/contracts/codex-hooks";
import { Button, Caption, Input, Select, Text, Textarea, Toggle, toast } from "@/components/ui";
import { ArrowUp } from "@/components/ui/icons";
import { extractErrorMessage } from "@/lib/extract-error-message";
import { useListCodexHooksQuery, useListWorkspacesQuery, useSetCodexHookEnabledMutation } from "@/lib/redux/api";
import { getTransport, onTransportChange } from "@/lib/transport/registry";
import { SettingsSection } from "./settings-layout";
import { SETTINGS_SEARCH } from "../lib/settings-search";

const SOURCE_LABELS: Record<string, string> = {
  user: "User config",
  project: "Workspace config",
  system: "System config",
  plugin: "Plugin hooks",
  sessionFlags: "Session config",
};

function groupHooks(hooks: CodexHook[]) {
  const groups = new Map<string, { title: string; hooks: CodexHook[] }>();
  for (const hook of hooks) {
    const key = hook.pluginId ? `plugin:${hook.pluginId}` : hook.source;
    const group = groups.get(key);
    if (group) {
      group.hooks.push(hook);
    } else {
      const title = hook.pluginId || SOURCE_LABELS[hook.source] || (hook.managed ? "Managed config" : "Other config");
      groups.set(key, { title, hooks: [hook] });
    }
  }
  return groups;
}

function HookDisclosure({ title, description, children }: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const contentId = useId();
  const titleId = `${contentId}-title`;
  const descriptionId = `${contentId}-description`;

  return (
    <div className="min-w-0 flex-1">
      <Button
        variant="bare"
        aria-expanded={expanded}
        aria-controls={contentId}
        aria-labelledby={description ? `${titleId} ${descriptionId}` : titleId}
        onClick={() => setExpanded((open) => !open)}
        className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2 py-2 text-left hover:bg-primary-300/20 dark:hover:bg-primary/5"
      >
        <Text as="span" id={titleId} size="s" weight="medium" className="min-w-0 break-words">{title}</Text>
        {description && <Caption id={descriptionId} tone="subtle" className="shrink-0">{description}</Caption>}
        <ArrowUp
          aria-hidden="true"
          className={`ml-auto size-3.5 shrink-0 text-primary-500 transition-transform duration-200 motion-reduce:transition-none ${expanded ? "rotate-180" : "rotate-90"}`}
        />
      </Button>
      <div id={contentId} hidden={!expanded}>{children}</div>
    </div>
  );
}

function HookField({ label, value, multiline }: { label: string; value: string; multiline?: boolean }) {
  const id = useId();
  const controlProps = {
    id,
    value,
    readOnly: true,
    spellCheck: false,
    className: "block font-mono text-xs focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent",
  };

  return <>
    <dt className="sm:pt-2"><label htmlFor={id}>{label}</label></dt>
    <dd className="min-w-0">
      {multiline ? <Textarea {...controlProps} rows={5} /> : <Input {...controlProps} />}
    </dd>
  </>;
}

function HookRow({ hook, busy, onChange }: {
  hook: CodexHook;
  busy: boolean;
  onChange: (hook: CodexHook, enabled: boolean) => void;
}) {
  const event = hook.eventName.charAt(0).toUpperCase() + hook.eventName.slice(1);
  const status = hook.statusMessage?.trim();
  const trust = hook.managed ? "Managed by your organization"
    : hook.trustStatus === "modified" ? "Changed since approval"
    : hook.trustStatus === "untrusted" ? "Awaiting approval in Codex"
    : undefined;
  const handler = hook.handler;

  return (
    <div className="flex items-start gap-3 py-2.5">
      <HookDisclosure title={status || event} description={status ? event : undefined}>
        {trust && <Caption className="block px-2 pb-1">{trust}</Caption>}
        <Text as="dl" size="xs" className="my-2 grid min-w-0 gap-x-4 gap-y-2 rounded-xl bg-primary-100/60 p-3 dark:bg-primary-900/60 sm:grid-cols-[auto_minmax(0,1fr)]">
          <HookField label="Source" value={hook.sourcePath} />
          {handler.type === "command" && (
            <HookField label={handler.background ? "Background command" : "Command"} value={handler.command} multiline />
          )}
          {handler.type === "mcpTool" && <HookField label="MCP tool" value={`${handler.server} / ${handler.tool}`} />}
          {hook.matcher && <HookField label="Matcher" value={hook.matcher} />}
          {hook.timeoutSeconds !== null && <HookField label="Timeout" value={`${hook.timeoutSeconds}s`} />}
        </Text>
      </HookDisclosure>
      <div className="flex shrink-0 items-center gap-2">
        {hook.managed && <Caption>Managed</Caption>}
        <Toggle
          enabled={hook.enabled}
          aria-label={status ? `${event}: ${status}` : event}
          disabled={busy || hook.managed}
          onChange={(enabled) => onChange(hook, enabled)}
        />
      </div>
    </div>
  );
}

export function CodexHooksSettings({ providerEnabled }: { providerEnabled: boolean }) {
  const transport = useSyncExternalStore(onTransportChange, getTransport);
  const [scope, setScope] = useState("");
  const workspaceQuery = useListWorkspacesQuery(undefined, { skip: !providerEnabled });
  const workspaces = workspaceQuery.currentData?.filter((workspace) => !workspace.isReplica && !workspace.isArchived) ?? [];
  const workspaceId = workspaces.find(({ id }) => id === scope)?.id;
  const inventory = useListCodexHooksQuery(workspaceId, { skip: !providerEnabled, refetchOnMountOrArgChange: true });
  const [setEnabled, mutation] = useSetCodexHookEnabledMutation();
  const catalog = inventory.currentData;
  const busy = inventory.isFetching || mutation.isLoading;

  async function update(hook: CodexHook, enabled: boolean) {
    if (busy || transport !== getTransport()) return;
    try {
      await setEnabled({ workspaceId, key: hook.key, revision: hook.revision, enabled }).unwrap();
    } catch (error) {
      if (transport === getTransport()) toast.error(extractErrorMessage(error, "Could not update the Codex hook."));
    }
  }

  let body;
  if (!providerEnabled) {
    body = <Caption className="py-3">Enable Codex to view hooks.</Caption>;
  } else if (inventory.error) {
    body = <Text size="s" tone="danger" className="break-words py-3" role="alert">
      {extractErrorMessage(inventory.error, "Could not load Codex hooks.")}
    </Text>;
  } else if (!catalog) {
    body = <Caption className="py-3" role="status">Loading hooks…</Caption>;
  } else if (!catalog.supported) {
    body = <Caption className="py-3">Update the Codex CLI to manage hooks.</Caption>;
  } else {
    body = <>
      <Caption className="py-3">Hook changes apply to Codex on this backend.</Caption>
      {catalog.notices.map((notice, index) => (
        <Text key={`${index}-${notice}`} size="s" tone="warning" className="break-words pb-3">{notice}</Text>
      ))}
      {catalog.hooks.length === 0 && <Caption className="pb-3">No hooks found for this scope.</Caption>}
      {[...groupHooks(catalog.hooks)].map(([key, group]) => (
        <div key={key} className="border-t border-primary-200/60 py-1 dark:border-primary-800/40">
          <HookDisclosure title={group.title} description={`${group.hooks.length} ${group.hooks.length === 1 ? "hook" : "hooks"}`}>
            <div className="divide-y divide-primary-200/60 dark:divide-primary-800/40">
              {group.hooks.map((hook) => <HookRow key={hook.key} hook={hook} busy={busy} onChange={update} />)}
            </div>
          </HookDisclosure>
        </div>
      ))}
    </>;
  }

  return (
    <SettingsSection
      {...SETTINGS_SEARCH.codex.hooks}
      titleActions={workspaces.length > 0 && (
        <Select
          size="sm"
          className="min-w-28"
          value={workspaceId ?? ""}
          aria-label="Hook scope"
          options={[{ value: "", label: "All projects" }, ...workspaces.map(({ id, name }) => ({ value: id, label: name }))]}
          disabled={mutation.isLoading}
          onChange={setScope}
        />
      )}
      actions={providerEnabled && (
        <Button variant="secondary" disabled={busy} onClick={() => { void inventory.refetch(); }}>
          Refresh hooks
        </Button>
      )}
    >
      {body}
    </SettingsSection>
  );
}
