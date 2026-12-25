import { AsciiSpinner, Text } from "@/components/ui";
import type { ProviderVariant } from "@/lib/provider-variants";
import type { RunEvent } from "../types";
import { resolveTool } from "../lib/resolve-tool";
import { coerceToolOutput, parseToolContent, previewParams } from "../lib/parse-tool-content";
import { shortFileName } from "../lib/path-utils";
import { toPresentTense } from "./tools/_shared";
import { useIsToolVisible } from "../lib/tool-activity-presence";
import { plainActivityText } from "../lib/run-activity";

export { AsciiSpinner };

const TOOL_ACTIONS: Record<string, string> = {
  read: "Reading",
  edit: "Editing",
  write: "Writing",
  create: "Creating",
  delete: "Deleting",
  apply_patch: "Applying patch",
  bash: "Running",
  shell: "Running",
  sql: "Querying",
  glob: "Searching files",
  grep: "Searching",
  search: "Searching",
  websearch: "Searching the web",
  webfetch: "Fetching",
  toolsearch: "Searching tools",
  imageview: "Viewing",
  view: "Viewing",
  skill: "Using skill",
  agent: "Running agent",
  task: "Running task",
  workflow: "Running workflow",
  askuserquestion: "Waiting for input",
  "task-plan": "Updating plan",
};

const FILE_TOOLS = new Set(["read", "edit", "write", "create", "delete", "imageview", "view"]);

function ToolActivity({ event }: { event: RunEvent }) {
  const parsed = parseToolContent(event.content);
  const resolved = resolveTool(typeof event.metadata?.toolName === "string"
    ? event.metadata.toolName : parsed.toolName);
  const rawInput = coerceToolOutput(event.metadata?.input);
  const params = rawInput && typeof rawInput === "object" && !Array.isArray(rawInput)
    ? rawInput as Record<string, unknown> : parsed.params;
  const filePath = params?.file_path ?? params?.path ?? params?.filePath;
  const detail = FILE_TOOLS.has(resolved.groupKey) && typeof filePath === "string"
    ? shortFileName(filePath)
    : previewParams(params) || (parsed.summary !== parsed.toolName ? parsed.summary : "");
  const action = TOOL_ACTIONS[resolved.groupKey] ??
    (resolved.vendorId ? toPresentTense(resolved.displayName) : `Using ${resolved.displayName}`);

  return (
    <>
      <span className="shrink-0 text-primary-500">{resolved.icon}</span>
      <Text as="span" size="sm" tone="inherit" className="shine-text min-w-0 truncate max-w-120">
        {action}{detail ? ` ${detail}` : ""}
      </Text>
    </>
  );
}

export function AsciiLoader({
  className,
  thinkingText,
  activeTool,
  sleeping = false,
}: {
  className?: string;
  variant?: ProviderVariant;
  thinkingText?: string;
  activeTool?: RunEvent;
  sleeping?: boolean;
}) {
  const toolVisible = useIsToolVisible(activeTool?.id);
  const thought = thinkingText && plainActivityText(thinkingText);
  if (!sleeping && toolVisible && !thought) return null;
  return (
    <div role={sleeping ? "status" : undefined} className={`flex min-w-0 items-center gap-2 ${className || ""}`}>
      {!sleeping && !thought && activeTool ? <ToolActivity event={activeTool} /> : (
        <Text as="span" size="sm" tone="inherit" className={sleeping ? "truncate max-w-120" : "shine-text truncate max-w-120"}>
          {sleeping ? "Sleeping" : thought || "Thinking"}
        </Text>
      )}
    </div>
  );
}
