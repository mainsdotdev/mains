import { ASSISTANT_TOOL_LABELS } from "./assistant-tool-content";
import {
  AppWindow,
  AssistantSteps,
  AtlasTool,
  Bash,
  Box,
  BrowserCursor,
  Chat,
  Check,
  Clock,
  Edit,
  EnterPlan,
  ExitPlan,
  Export,
  Glob,
  Grep,
  Infinite,
  MainsStroke,
  Picture,
  Plus,
  Question,
  Read,
  Search,
  SendMessage,
  Sparkles,
  Sql,
  Task,
  Trash,
  View,
  ViewFile,
  Web,
  Workflow,
  Write,
} from "@/components/ui/icons";
import { FolderIcon } from "@/components/ui/icons/file-icons";

export interface VerbInfo {
  /** Past-tense label used in display, e.g. "listed" → "Linear listed issues". */
  label: string;
  icon: React.ReactNode;
}

export interface VendorInfo {
  id: string;
  /** Human-readable vendor label, e.g. "Linear", "GitHub". */
  label: string;
  category: string;
  /** Tool name prefixes (with trailing separator) that identify this vendor. */
  prefixes: string[];
  icon: React.ReactNode;
  /**
   * Direct mapping from tool name (after prefix strip, lowercased) to a fixed
   * displayName. Used for tools that have specialized renderers in
   * `tool-call-item.tsx` (Mains: SaveReview, CheckPackage, …).
   */
  specialTools?: Record<string, string>;
  /** Verb-level overrides; merged onto DEFAULT_VERBS. */
  verbs?: Record<string, VerbInfo>;
}

export interface BuiltinTool {
  /** Canonical display name, e.g. "Read", "Bash". */
  displayName: string;
  /** Stable grouping key (lowercase). Tools that share a key group together. */
  groupKey: string;
  category: string;
  icon: React.ReactNode;
  /**
   * Lowercased tool-name aliases that resolve to this builtin. Order matters —
   * earlier entries win when matched via prefix/contains rules.
   */
  aliases: string[];
}

/** App-owned Page operations have the same presentation over MCP and dynamic tools. */
export const ATLAS_PAGE_TOOLS: BuiltinTool[] = [
  {
    displayName: "Read Atlas page",
    groupKey: "atlasreadpage",
    category: "Atlas",
    icon: <AtlasTool action="read" className="size-4" />,
    aliases: ["atlasreadpage"],
  },
  {
    displayName: "Updated Atlas page",
    groupKey: "atlasupdatepage",
    category: "Atlas",
    icon: <AtlasTool action="update" className="size-4" />,
    aliases: ["atlasupdatepage"],
  },
  {
    displayName: "Created Atlas page",
    groupKey: "atlascreatepage",
    category: "Atlas",
    icon: <AtlasTool action="create" className="size-4" />,
    aliases: ["atlascreatepage"],
  },
  {
    displayName: "Listed Atlas covers",
    groupKey: "atlaslistcovers",
    category: "Atlas",
    icon: <AtlasTool action="covers" className="size-4" />,
    aliases: ["atlaslistcovers"],
  },
];

/** App-owned registrations: a standalone app, or a file handed to the user. */
export const REGISTER_TOOLS: BuiltinTool[] = [
  {
    displayName: "RegisterApp",
    groupKey: "registerapp",
    category: "Apps",
    icon: <AppWindow className="size-4" />,
    aliases: ["registerapp"],
  },
  {
    displayName: "Registered file",
    groupKey: "registerdeliverable",
    category: "Deliverables",
    icon: <Export className="size-4" />,
    aliases: ["registerdeliverable"],
  },
];

/** Conversation and workspace tools share their labels across MCP and native providers. */
export const CHAT_TOOLS: BuiltinTool[] = [
  {
    displayName: "Wait for workspace setup",
    groupKey: "waitforworkspacesetup",
    category: "Workspace",
    icon: <Clock className="size-4" />,
    aliases: ["waitforworkspacesetup"],
  },
  {
    displayName: "Read chat",
    groupKey: "readchat",
    category: "Chats",
    icon: <Chat className="size-4" />,
    aliases: ["readchat"],
  },
];

/** One clause of a tool group's summary sentence — see `PHRASES_BY_GROUP_KEY`. */
export interface ToolPhrase {
  /** Past tense, exactly one call: "edited a file". */
  one: string;
  /** Past tense for several calls, with a count where it belongs in the label. */
  many: string | ((count: number) => string);
  /**
   * Where the clause sits in the sentence; lower comes first. Ordering by rank
   * rather than by when the call happened keeps the header still while a group
   * is streaming in — a late `Bash` does not reshuffle the words in front of
   * it — and reads as a summary ("Edited a file, read files, ran commands")
   * rather than as a log.
   */
  rank: number;
}

/** Past-tense verb labels used for any vendor that doesn't override them. */
export const DEFAULT_VERBS: Record<string, VerbInfo> = {
  list: { label: "listed", icon: <Search className="size-3.5" /> },
  get: { label: "got", icon: <View className="size-4" /> },
  view: { label: "viewed", icon: <ViewFile className="size-4" /> },
  fetch: { label: "fetched", icon: <View className="size-4" /> },
  read: { label: "read", icon: <Read className="size-4" /> },
  search: { label: "searched", icon: <Search className="size-3.5" /> },
  research: { label: "researched", icon: <Search className="size-3.5" /> },
  save: { label: "saved", icon: <Edit className="size-3.5" /> },
  create: { label: "created", icon: <Plus className="size-4" /> },
  update: { label: "updated", icon: <Edit className="size-3.5" /> },
  delete: { label: "deleted", icon: <Trash className="size-3.5" /> },
  archive: { label: "archived", icon: <Trash className="size-3.5" /> },
  extract: { label: "extracted", icon: <View className="size-4" /> },
  add: { label: "added", icon: <Plus className="size-4" /> },
  remove: { label: "removed", icon: <Trash className="size-3.5" /> },
  send: { label: "sent", icon: <SendMessage className="size-4" /> },
  run: { label: "ran", icon: <Bash className="size-4" /> },
  draft: { label: "drafted", icon: <Edit className="size-3.5" /> },
  reply: { label: "replied", icon: <SendMessage className="size-4" /> },
  open: { label: "opened", icon: <View className="size-4" /> },
  close: { label: "closed", icon: <Trash className="size-3.5" /> },
};

/**
 * Vendor registry. Add a new MCP provider here — its tools will be parsed as
 * `{verb}_{entity}` automatically and rendered through `McpDisplay` without
 * any further wiring.
 */
export const VENDORS: VendorInfo[] = [
  {
    // The computer-use REPL. Registered for its label alone: without it the
    // generic MCP path names the group after the server slug ("Cua repl"),
    // which matches neither the rows underneath nor the composer's pill.
    // Its single tool (`js`) renders through CuaReplDisplay, matched on the
    // `vendorId` this entry fixes.
    id: "cua_repl",
    label: "Computer use",
    category: "MCP",
    prefixes: ["mcp__cua_repl__"],
    icon: <BrowserCursor className="size-4" />,
  },
  {
    id: "mains",
    label: "Mains",
    category: "Review",
    prefixes: ["mcp__mains__"],
    icon: <MainsStroke className="size-4" />,
    // These have specialized renderers in tool-call-item.tsx — keep their
    // displayNames stable so the dispatch keeps matching.
    specialTools: {
      savereview: "SaveReview",
      savefinding: "SaveFinding",
      savefindings: "SaveFindings",
      checkpackage: "CheckPackage",
    },
  },
];

export const ASSISTANT_TOOLS: BuiltinTool[] = Object.keys(ASSISTANT_TOOL_LABELS).map(name => ({
  displayName: name, groupKey: name.toLowerCase(), category: "Assistants",
  icon: <AssistantSteps className="size-4" aria-hidden />, aliases: [name.toLowerCase()],
}));

/**
 * Built-in (non-MCP) tools. Order is significant for the contains-fallback
 * resolution path — more specific aliases must come before less specific ones
 * (e.g. `webfetch` before `fetch`).
 */
export const BUILTIN_TOOLS: BuiltinTool[] = [
  // Task plan tools — claude_code emits TaskCreate (one call per item) +
  // TaskUpdate (taskId/status). They share the `task-plan` groupKey so
  // `stripTaskPlanEvents` strips them from the timeline and the
  // `TodoSummaryBar` aggregator picks them up as the source of truth.
  // TaskGet / TaskList are read-only queries → own keys.
  {
    displayName: "TaskCreate",
    groupKey: "task-plan",
    category: "Todo",
    icon: <Check className="size-4" />,
    aliases: ["taskcreate"],
  },
  {
    displayName: "TaskUpdate",
    groupKey: "task-plan",
    category: "Todo",
    icon: <Check className="size-4" />,
    aliases: ["taskupdate"],
  },
  // Copilot's full-snapshot todo writes (synthesized from session.todos_changed).
  // Shares the `task-plan` groupKey so `stripTaskPlanEvents` removes the raw
  // cards from the timeline and the TodoSummaryBar renders the latest snapshot.
  {
    displayName: "UpdateTodos",
    groupKey: "task-plan",
    category: "Todo",
    icon: <Check className="size-4" />,
    aliases: ["updatetodos"],
  },
  {
    displayName: "TaskGet",
    groupKey: "taskget",
    category: "Todo",
    icon: <View className="size-4" />,
    aliases: ["taskget"],
  },
  {
    displayName: "TaskList",
    groupKey: "tasklist",
    category: "Todo",
    icon: <Search className="size-3.5" />,
    aliases: ["tasklist"],
  },
  {
    displayName: "Task",
    groupKey: "task",
    category: "Agent",
    icon: <Task className="size-4" />,
    aliases: ["task"],
  },
  {
    displayName: "Agent",
    groupKey: "agent",
    category: "Agent",
    icon: <Task className="size-4" />,
    aliases: ["agent"],
  },
  // Multi-agent orchestration tool. Input carries the workflow `script`
  // (meta.name / description / phases) or a scriptPath+resumeFromRunId; output
  // is the launch receipt. Rendered by WorkflowDisplay in tool-call-item.tsx.
  {
    displayName: "Workflow",
    groupKey: "workflow",
    category: "Agent",
    icon: <Workflow className="size-4" />,
    aliases: ["workflow"],
  },
  // Agent-to-agent message. Input carries `to` + `summary` + `message` (plain
  // text, or a protocol object for shutdown / plan-approval handshakes); output
  // is the delivery receipt. Rendered by SendMessageDisplay in tool-call-item.tsx.
  {
    displayName: "SendMessage",
    groupKey: "sendmessage",
    category: "Agent",
    icon: <SendMessage className="size-4" />,
    aliases: ["sendmessage", "send_message"],
  },
  // Background watch. Input carries the `description` plus either a shell
  // `command` (each stdout line is an event) or a `ws` endpoint (each text
  // frame is an event), bounded by `timeout_ms` unless `persistent`.
  // Rendered by MonitorDisplay in tool-call-item.tsx.
  {
    displayName: "Monitor",
    groupKey: "monitor",
    category: "Shell",
    icon: <Infinite className="size-4" />,
    aliases: ["monitor"],
  },
  // Input is always `{}`; output is the CLI's plan-mode instructions to the
  // model. Rendered by EnterPlanDisplay in tool-call-item.tsx.
  {
    displayName: "EnterPlanMode",
    groupKey: "enterplanmode",
    category: "Todo",
    icon: <EnterPlan className="size-4" />,
    aliases: ["enterplanmode"],
  },
  {
    displayName: "ExitPlanMode",
    groupKey: "exitplanmode",
    category: "Todo",
    icon: <ExitPlan className="size-4" />,
    aliases: ["exitplanmode"],
  },
  {
    displayName: "Plan",
    groupKey: "plan",
    category: "Todo",
    icon: <EnterPlan className="size-4" />,
    aliases: ["plan", "create plan"],
  },
  {
    displayName: "Skill",
    groupKey: "skill",
    category: "Skill",
    icon: <Box className="size-4" />,
    aliases: ["skill"],
  },
  {
    displayName: "AskUserQuestion",
    groupKey: "askuserquestion",
    category: "Interaction",
    icon: <Question className="size-4" />,
    aliases: ["askuserquestion", "ask_user", "askuser"],
  },
  {
    displayName: "WebFetch",
    groupKey: "webfetch",
    category: "Search",
    icon: <Web className="size-4" />,
    aliases: ["webfetch", "web_fetch", "[permission:url]"],
  },
  {
    displayName: "WebSearch",
    groupKey: "websearch",
    category: "Search",
    icon: <Web className="size-4" />,
    aliases: ["websearch", "web_search"],
  },
  {
    displayName: "ToolSearch",
    groupKey: "toolsearch",
    category: "Search",
    icon: <Search className="size-3.5" />,
    aliases: ["toolsearch"],
  },
  {
    displayName: "Intent",
    groupKey: "intent",
    category: "Agent",
    icon: <Sparkles className="size-4" />,
    aliases: ["report_intent"],
  },
  {
    displayName: "Read",
    groupKey: "read",
    category: "File",
    icon: <Read className="size-4" />,
    aliases: ["read", "read_file", "[permission:read]"],
  },
  {
    displayName: "ImageView",
    groupKey: "imageview",
    category: "File",
    icon: <Picture className="size-4" />,
    aliases: ["imageview", "image_view"],
  },
  {
    displayName: "View",
    groupKey: "view",
    category: "File",
    icon: <ViewFile className="size-4" />,
    aliases: ["view"],
  },
  {
    displayName: "Edit",
    groupKey: "edit",
    category: "File",
    icon: <Edit className="size-3.5" />,
    aliases: ["edit", "replace", "edit_file", "[permission:write]"],
  },
  {
    displayName: "Write",
    groupKey: "write",
    category: "File",
    icon: <Write className="size-3.5" />,
    aliases: ["write", "writeifempty", "create_file", "write_file"],
  },
  // Copilot CLI's file-creation tool. Distinct alias (`create`) so it isn't
  // confused with `create_file`; rendered like Write (path + content diff)
  // via the `Create` renderers in tool-input-preview / write-display.
  {
    displayName: "Create",
    groupKey: "create",
    category: "File",
    icon: <FolderIcon className="size-4" />,
    aliases: ["create"],
  },
  {
    displayName: "Delete",
    groupKey: "delete",
    category: "File",
    icon: <Trash className="size-3.5" />,
    aliases: ["delete", "delete_file"],
  },
  // Copilot CLI's patch tool — input is a raw `*** Begin Patch …` envelope.
  // Rendered as a diff by ApplyPatchDisplay (timeline) / the Apply_patch
  // renderer (approval); registering it here gives the approval header a
  // proper Edit glyph + "Apply Patch" label instead of the generic MCP icon.
  {
    displayName: "Apply Patch",
    groupKey: "apply_patch",
    category: "File",
    icon: <Edit className="size-3.5" />,
    aliases: ["apply_patch"],
  },
  {
    displayName: "Bash",
    groupKey: "bash",
    category: "Shell",
    icon: <Bash className="size-4" />,
    aliases: ["bash", "terminal", "[permission:shell]"],
  },
  {
    displayName: "Shell",
    groupKey: "shell",
    category: "Shell",
    icon: <Bash className="size-4" />,
    aliases: ["shell"],
  },
  {
    displayName: "Glob",
    groupKey: "glob",
    category: "File",
    icon: <Glob className="size-4" />,
    aliases: ["glob", "find"],
  },
  {
    displayName: "Grep",
    groupKey: "grep",
    category: "Search",
    icon: <Grep className="size-3.5" />,
    aliases: ["grep"],
  },
  // Copilot CLI's ripgrep tool. Shares Grep's classification key and is
  // rendered by GrepDisplay (timeline) and the Rg renderer (approval).
  {
    displayName: "Search",
    groupKey: "grep",
    category: "Search",
    icon: <Grep className="size-3.5" />,
    aliases: ["rg"],
  },
  // Copilot CLI's `sql` tool — runs queries against its session-state todo DB
  // (plan/todo bookkeeping). Input is { description, query }.
  {
    displayName: "SQL",
    groupKey: "sql",
    category: "Database",
    icon: <Sql className="size-4" />,
    aliases: ["sql"],
  },
  {
    displayName: "Search",
    groupKey: "search",
    category: "Search",
    icon: <Search className="size-3.5" />,
    aliases: ["search"],
  },
  {
    displayName: "CheckPackage",
    groupKey: "checkpackage",
    category: "Code",
    icon: <MainsStroke className="size-4" />,
    aliases: ["checkpackage"],
  },
  {
    displayName: "SaveReview",
    groupKey: "savereview",
    category: "Code",
    icon: <MainsStroke className="size-4" />,
    aliases: ["savereview"],
  },
  {
    displayName: "SaveFinding",
    groupKey: "savefinding",
    category: "Code",
    icon: <MainsStroke className="size-4" />,
    aliases: ["savefinding"],
  },
  {
    displayName: "SaveFindings",
    groupKey: "savefindings",
    category: "Code",
    icon: <MainsStroke className="size-4" />,
    aliases: ["savefindings"],
  },
];

/**
 * What a tool group's header says the agent *did*, keyed by `groupKey` rather
 * than by builtin entry: two entries can share a key (`Grep` and Copilot's
 * `rg`), and they must never produce two different clauses for the same work.
 *
 * A key with no entry here still gets a clause — `summarizeToolCalls` falls
 * back to the resolved label ("used Glob") — so an unregistered tool degrades
 * to a duller sentence instead of vanishing from the header.
 */
export const PHRASES_BY_GROUP_KEY: Record<string, ToolPhrase> = {
  atlasreadpage: {
    one: "read an Atlas page",
    many: "read Atlas pages",
    rank: 30,
  },
  atlasupdatepage: {
    one: "updated an Atlas page",
    many: "updated Atlas pages",
    rank: 20,
  },
  atlascreatepage: {
    one: "created an Atlas page",
    many: "created Atlas pages",
    rank: 20,
  },
  atlaslistcovers: {
    one: "browsed Atlas covers",
    many: "browsed Atlas covers",
    rank: 30,
  },
  "atlasreadpage:failed": {
    one: "tried to read an Atlas page",
    many: "tried to read Atlas pages",
    rank: 30,
  },
  "atlasupdatepage:failed": {
    one: "tried to update an Atlas page",
    many: "tried to update Atlas pages",
    rank: 20,
  },
  "atlascreatepage:failed": {
    one: "tried to create an Atlas page",
    many: "tried to create Atlas pages",
    rank: 20,
  },
  "atlaslistcovers:failed": {
    one: "tried to browse Atlas covers",
    many: "tried to browse Atlas covers",
    rank: 30,
  },
  waitforworkspacesetup: { one: "waited for workspace setup", many: "waited for workspace setup", rank: 10 },
  "waitforworkspacesetup:failed": { one: "tried to check workspace setup", many: "tried to check workspace setup", rank: 10 },
  readchat: { one: "read a chat", many: "read chats", rank: 30 },
  "readchat:failed": { one: "tried to read a chat", many: "tried to read chats", rank: 30 },

  // Setup / intent — what the agent reached for before doing the work.
  skill: { one: "loaded a tool", many: "loaded tools", rank: 10 },
  intent: { one: "stated its intent", many: "stated its intent", rank: 10 },
  enterplanmode: {
    one: "entered plan mode",
    many: "entered plan mode",
    rank: 12,
  },
  exitplanmode: { one: "shared a plan", many: "shared a plan", rank: 12 },
  plan: { one: "wrote a plan", many: "wrote plans", rank: 12 },
  taskget: { one: "checked the plan", many: "checked the plan", rank: 12 },
  tasklist: { one: "listed the plan", many: "listed the plan", rank: 12 },

  // Writes.
  edit: { one: "edited a file", many: "edited files", rank: 20 },
  write: { one: "wrote a file", many: "wrote files", rank: 20 },
  create: { one: "created a file", many: "created files", rank: 20 },
  apply_patch: { one: "applied a patch", many: "applied patches", rank: 20 },
  delete: { one: "deleted a file", many: "deleted files", rank: 22 },

  // Reads and searches.
  read: { one: "read a file", many: "read files", rank: 30 },
  view: { one: "viewed a file", many: "viewed files", rank: 30 },
  imageview: { one: "viewed an image", many: (count) => `viewed ${count} images`, rank: 30 },
  glob: { one: "looked for files", many: "looked for files", rank: 32 },
  grep: { one: "searched the code", many: "searched the code", rank: 32 },
  search: { one: "searched", many: "searched", rank: 32 },
  toolsearch: { one: "looked up a tool", many: "looked up tools", rank: 32 },
  webfetch: { one: "read a page", many: "read pages", rank: 35 },
  websearch: { one: "searched the web", many: "searched the web", rank: 35 },

  // Shell and data.
  bash: { one: "ran a command", many: "ran commands", rank: 40 },
  shell: { one: "ran a command", many: "ran commands", rank: 40 },
  monitor: { one: "watched a command", many: "watched commands", rank: 42 },
  sql: { one: "ran a query", many: "ran queries", rank: 42 },

  // Delegation and interaction.
  task: { one: "ran an agent", many: "ran agents", rank: 50 },
  agent: { one: "ran an agent", many: "ran agents", rank: 50 },
  workflow: { one: "ran a workflow", many: "ran workflows", rank: 50 },
  sendmessage: { one: "messaged an agent", many: "messaged agents", rank: 52 },
  askuserquestion: {
    one: "asked a question",
    many: "asked questions",
    rank: 54,
  },

  // Mains tools.
  checkpackage: {
    one: "checked a package",
    many: "checked packages",
    rank: 60,
  },
  savereview: { one: "saved a review", many: "saved reviews", rank: 60 },
  savefinding: { one: "saved a finding", many: "saved findings", rank: 60 },
  savefindings: { one: "saved findings", many: "saved findings", rank: 60 },
  registerapp: { one: "registered an app", many: "registered apps", rank: 60 },
  registerdeliverable: {
    one: "registered a file",
    many: (count) => `registered ${count} files`,
    rank: 60,
  },
  "registerdeliverable:failed": {
    one: "tried to register a file",
    many: (count) => `tried to register ${count} files`,
    rank: 60,
  },
};

/**
 * Where "used the X integration" sits. Ahead of the writes: which outside
 * system the agent went through frames everything that follows.
 */
export const VENDOR_PHRASE_RANK = 15;
