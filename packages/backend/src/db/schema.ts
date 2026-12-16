import { sql } from "drizzle-orm";
import {
  sqliteTable,
  text,
  integer,
  blob,
  index,
  uniqueIndex,
  check,
  primaryKey,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";
import { LEGACY_COPILOT_PROVIDER_ID, PROVIDER_IDS, SUPPORTED_PROVIDER_IDS } from "@mains/contracts/provider-ids";
import { PLAYBOOK_SOURCES, PLAYBOOK_STATUSES, type PlaybookAnnotation, type PlaybookGroup, type PlaybookStep, type PlaybookVersion, type PlaybookTrace, type PlaybookModel } from "@mains/contracts/playbooks";
import { DEFAULT_MODE_ID, MODE_IDS } from "@mains/contracts/modes";
import { ISSUE_STATUS_CATEGORIES } from "@mains/contracts/issue-status";
import { PULSE_FREQUENCIES, type RoutineSchedule } from "@mains/contracts/routine-schedule";

/* -----------------------------
   ACCOUNTS / SETTINGS
------------------------------ */

export const accounts = sqliteTable(
  "accounts",
  {
    id: text("id").primaryKey().notNull().default("default"),
    displayName: text("display_name"),
    email: text("email"),
    company: text("company"),
    jobTitle: text("job_title"),
    timezone: text("timezone"),
    locale: text("locale"),
    website: text("website"),
    avatarUrl: text("avatar_url"),
    bio: text("bio"),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => [
    index("idx_accounts_email").on(t.email),
    index("idx_accounts_display_name").on(t.displayName),
  ],
);

/** Only native Pages and files explicitly saved to Atlas live here. */
export const atlasItems = sqliteTable("atlas_items", {
  id: text("id").primaryKey().notNull(),
  accountId: text("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  kind: text("kind", { enum: ["page", "file", "image", "bookmark"] }).notNull(),
  title: text("title").notNull(),
  metadata: text("metadata"),
  url: text("url"),
  normalizedUrl: text("normalized_url"),
  description: text("description"),
  note: text("note"),
  // Durable device-local enrichment work; never replayed on another backend.
  bookmarkJob: text("bookmark_job"),
  collectionId: text("collection_id").references(() => collections.id, { onDelete: "set null" }),
  sourceRunId: text("source_run_id").references(() => runs.id, { onDelete: "set null" }),
  // Stable origin identity survives deletion of the source conversation.
  sourceKey: text("source_key"),
  storageKey: text("storage_key"),
  fileName: text("file_name"),
  mimeType: text("mime_type"),
  byteSize: integer("byte_size"),
  contentHash: text("content_hash"),
  isFavorite: integer("is_favorite", { mode: "boolean" }).notNull().default(false),
  trashedAt: integer("trashed_at", { mode: "timestamp" }),
  currentRevisionId: text("current_revision_id").references((): AnySQLiteColumn => atlasPageRevisions.id, { onDelete: "set null" }),
  version: integer("version").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
}, (t) => [
  index("idx_atlas_items_account_updated").on(t.accountId, t.updatedAt),
  index("idx_atlas_items_collection").on(t.collectionId),
  uniqueIndex("uniq_atlas_items_source").on(t.accountId, t.sourceKey),
  check("check_atlas_items_kind", sql`${t.kind} IN ('page', 'file', 'image', 'bookmark')`),
  check("check_atlas_items_metadata_json", sql`json_valid(${t.metadata}) OR ${t.metadata} IS NULL`),
  check("check_atlas_items_bookmark_job_json", sql`json_valid(${t.bookmarkJob}) OR ${t.bookmarkJob} IS NULL`),
]);

export const atlasSourceRemovals = sqliteTable("atlas_source_removals", {
  id: text("id").primaryKey().notNull(),
  accountId: text("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  sourceKey: text("source_key").notNull(),
  kind: text("kind", { enum: ["file", "image"] }).notNull(),
  title: text("title").notNull(),
  contentHash: text("content_hash"),
  // A null date keeps the source hidden after its Trash entry is cleared.
  trashedAt: integer("trashed_at", { mode: "timestamp" }),
}, (t) => [
  uniqueIndex("uniq_atlas_source_removals_source").on(t.accountId, t.sourceKey),
  index("idx_atlas_source_removals_hash").on(t.accountId, t.kind, t.contentHash),
  index("idx_atlas_source_removals_trash").on(t.accountId, t.trashedAt),
  check("check_atlas_source_removals_kind", sql`${t.kind} IN ('file', 'image')`),
]);

export const atlasTags = sqliteTable("atlas_tags", {
  id: text("id").primaryKey().notNull(),
  accountId: text("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  normalizedName: text("normalized_name").notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
}, (t) => [uniqueIndex("uniq_atlas_tags_name").on(t.accountId, t.normalizedName)]);

export const atlasItemTags = sqliteTable("atlas_item_tags", {
  itemId: text("item_id").notNull().references(() => atlasItems.id, { onDelete: "cascade" }),
  tagId: text("tag_id").notNull().references(() => atlasTags.id, { onDelete: "cascade" }),
  source: text("source", { enum: ["user", "ai"] }).notNull().default("user"),
  // A user removal survives another AI analysis, without a separate ledger.
  isExcluded: integer("is_excluded", { mode: "boolean" }).notNull().default(false),
}, (t) => [primaryKey({ columns: [t.itemId, t.tagId] }), index("idx_atlas_item_tags_tag").on(t.tagId),
  check("check_atlas_item_tags_source", sql`${t.source} IN ('user', 'ai')`)]);

export const atlasPageRevisions = sqliteTable("atlas_page_revisions", {
  id: text("id").primaryKey().notNull(),
  itemId: text("item_id").notNull().references(() => atlasItems.id, { onDelete: "cascade" }),
  parentRevisionId: text("parent_revision_id").references((): AnySQLiteColumn => atlasPageRevisions.id, { onDelete: "set null" }),
  mergedRevisionId: text("merged_revision_id").references((): AnySQLiteColumn => atlasPageRevisions.id, { onDelete: "set null" }),
  version: integer("version").notNull(),
  schemaVersion: integer("schema_version").notNull().default(1),
  title: text("title").notNull(),
  blocksJson: text("blocks_json").notNull(),
  markdown: text("markdown").notNull(),
  actor: text("actor", { enum: ["user", "agent", "restore"] }).notNull(),
  sourceRunId: text("source_run_id").references(() => runs.id, { onDelete: "set null" }),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
}, (t) => [
  uniqueIndex("uniq_atlas_page_revisions_version").on(t.itemId, t.version),
  index("idx_atlas_page_revisions_parent").on(t.parentRevisionId),
  index("idx_atlas_page_revisions_merged").on(t.mergedRevisionId),
  check("check_atlas_page_revisions_blocks_json", sql`json_valid(${t.blocksJson})`),
]);

// Embedded files stay available for every restorable Page revision.
export const atlasPageFileRefs = sqliteTable("atlas_page_file_refs", {
  revisionId: text("revision_id").notNull().references(() => atlasPageRevisions.id, { onDelete: "cascade" }),
  fileId: text("file_id").notNull().references(() => atlasItems.id, { onDelete: "restrict" }),
}, (t) => [
  primaryKey({ columns: [t.revisionId, t.fileId] }),
  index("idx_atlas_page_file_refs_file").on(t.fileId),
]);

/** Local receipts join revision deleted ACKs to the later Page tombstone. */
export const bridgeAtlasRecoveries = sqliteTable("bridge_atlas_recoveries", {
  revisionId: text("revision_id").primaryKey().notNull(),
  recoveredItemId: text("recovered_item_id").notNull(),
});

export const appSettings = sqliteTable("app_settings", {
  id: text("id").primaryKey().notNull().default("default"),
  accountId: text("account_id")
    .notNull()
    .references(() => accounts.id, { onDelete: "cascade" }),

  activeSpaceId: text("active_space_id").references(() => spaces.id, {
    onDelete: "set null",
  }),

  // Off for fresh installs: most people start on one repo and one branch, and
  // the isolated copy only earns its keep once several tasks run at once. The
  // default is read at insert time only, so installs that already carry a
  // value — including everyone seeded before this flipped — keep theirs.
  enableWorktrees: integer("enable_worktrees", { mode: "boolean" })
    .notNull()
    .default(false),

  showToolCalls: integer("show_tool_calls", { mode: "boolean" })
    .notNull()
    .default(true),

  preventSleepDuringRuns: integer("prevent_sleep_during_runs", { mode: "boolean" })
    .notNull()
    .default(false),

  notifyOnRunComplete: integer("notify_on_run_complete", { mode: "boolean" })
    .notNull()
    .default(true),

  notifyOnToolApproval: integer("notify_on_tool_approval", { mode: "boolean" })
    .notNull()
    .default(true),

  showMenuBarIcon: integer("show_menu_bar_icon", { mode: "boolean" })
    .notNull()
    .default(true),

  // Global macOS capture shortcut. The capture remains local draft context
  // until the user explicitly sends a composer message.
  appshotsEnabled: integer("appshots_enabled", { mode: "boolean" })
    .notNull()
    .default(true),
  appshotsShortcut: text("appshots_shortcut")
    .notNull()
    .default("Command+Shift+Space"),

  // Device-local in-app shortcut overrides. Lens deliberately keeps its own
  // constrained global shortcut fields above; this JSON only covers commands
  // dispatched while the Mains window (or its embedded browser) has focus.
  keyboardShortcutOverrides: text("keyboard_shortcut_overrides")
    .notNull()
    .default("{}"),

  // "This machine" backend exposure — persisted so it survives an app restart.
  backendRemoteAccess: integer("backend_remote_access", { mode: "boolean" })
    .notNull()
    .default(false),
  backendLanAccess: integer("backend_lan_access", { mode: "boolean" })
    .notNull()
    .default(false),
  backendTailscaleHttps: integer("backend_tailscale_https", { mode: "boolean" })
    .notNull()
    .default(false),
  keepAwakeForRemoteAccess: integer("keep_awake_for_remote_access", {
    mode: "boolean",
  })
    .notNull()
    .default(false),
  // Stable identity of THIS install as a backend. Minted on first use and never
  // rotated: a paired phone keys its saved backend on it, so it must outlive
  // restarts and owner-token changes. Null until first minted.
  backendId: text("backend_id"),

  commitInstructions: text("commit_instructions").notNull().default(""),
  prInstructions: text("pr_instructions").notNull().default(""),
  playbookCondition: text("playbook_condition", { mode: "json" }).$type<PlaybookModel>(),
  atlasAutoTagging: text("atlas_auto_tagging"),

  seedVersion: integer("seed_version").notNull().default(0),

  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
  updatedAt: integer("updated_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

/* -----------------------------
   PAIRED DEVICES (phones / remote clients of THIS backend)
------------------------------ */

export const pairedDevices = sqliteTable(
  "paired_devices",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    platform: text("platform", { enum: ["ios", "android", "web", "unknown"] })
      .notNull()
      .default("unknown"),
    appVersion: text("app_version"),
    // sha256 hex of the device token; the token itself is never stored.
    tokenHash: text("token_hash").notNull(),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
    lastSeenAt: integer("last_seen_at", { mode: "timestamp" }),
    // Revoked rows stay for the audit trail but no longer authenticate.
    revokedAt: integer("revoked_at", { mode: "timestamp" }),
  },
  (t) => [
    uniqueIndex("uniq_paired_devices_token_hash").on(t.tokenHash),
    index("idx_paired_devices_revoked_at").on(t.revokedAt),
  ],
);

/* -----------------------------
   COMMAND RECEIPTS (idempotent mutations from paired devices)
------------------------------ */

export const commandReceipts = sqliteTable(
  "command_receipts",
  {
    deviceId: text("device_id")
      .notNull()
      .references(() => pairedDevices.id, { onDelete: "cascade" }),
    /** Chosen by the device; the same id on a retry replays `result`. */
    commandId: text("command_id").notNull(),
    channel: text("channel").notNull(),
    // The ServiceResponse the command produced, wire-encoded (Date tags and
    // all) so a replay sends byte-for-byte what the first attempt got.
    result: text("result").notNull(),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => [
    primaryKey({ columns: [t.deviceId, t.commandId] }),
    index("idx_command_receipts_created_at").on(t.createdAt),
  ],
);

export const homeCardFeeds = sqliteTable("home_card_feeds", {
  accountId: text("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  providerId: text("provider_id").notNull(),
  settings: text("settings", { mode: "json" }).notNull(),
  state: text("state", { mode: "json" }).notNull(),
}, (t) => [primaryKey({ columns: [t.accountId, t.providerId] })]);

export const homeCardCompletions = sqliteTable("home_card_completions", {
  accountId: text("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  providerId: text("provider_id").notNull(),
  source: text("source").notNull(),
  itemId: text("item_id").notNull(),
  contentVersion: text("content_version").notNull(),
}, (t) => [primaryKey({ columns: [t.accountId, t.providerId, t.source, t.itemId, t.contentVersion] })]);

export const homeCardArtwork = sqliteTable("home_card_artwork", {
  accountId: text("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  providerId: text("provider_id").notNull(),
  key: text("key").notNull(),
  mime: text("mime", { enum: ["image/png", "image/jpeg"] }).notNull(),
  bytes: blob("bytes", { mode: "buffer" }).notNull(),
  width: integer("width").notNull(),
  height: integer("height").notNull(),
  lastUsedAt: integer("last_used_at").notNull(),
}, (t) => [primaryKey({ columns: [t.accountId, t.providerId, t.key] })]);

/* -----------------------------
   PROVIDERS (LLM / agent runtimes)
   - shared by runs (terminal/code-writing flow)
------------------------------ */

export const providers = sqliteTable(
  "providers",
  {
    id: text("id").primaryKey(), // "codex" | "claude_code" | ...
    kind: text("kind", { enum: ["llm_runtime", "agent_runtime"] }).notNull(),
    displayName: text("display_name").notNull(),
    isEnabled: integer("is_enabled", { mode: "boolean" })
      .notNull()
      .default(true),

    // e.g. { baseUrl, binaryPath, envVarHints, ... }
    config: text("config"), // JSON

    // e.g. { toolCalling: true, streaming: true, jsonSchema: true, ... }
    capabilities: text("capabilities"), // JSON

    defaultModel: text("default_model"),

    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => [
    index("idx_providers_kind").on(t.kind),
    index("idx_providers_enabled").on(t.isEnabled),
    index("idx_providers_updated").on(t.updatedAt),
    check(
      "check_providers_config_json",
      sql`json_valid(${t.config}) OR ${t.config} IS NULL`,
    ),
    check(
      "check_providers_capabilities_json",
      sql`json_valid(${t.capabilities}) OR ${t.capabilities} IS NULL`,
    ),
  ],
);

/* -----------------------------
   PROJECTS (group workspaces by shared remote origin)
------------------------------ */

export const projects = sqliteTable(
  "projects",
  {
    id: text("id").primaryKey(),
    ownerBackendId: text("owner_backend_id").notNull().default(""),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    rootPath: text("root_path").notNull(), // original clone/source repo path
    workspacesPath: text("workspaces_path"), // worktree directory for this project
    branches: text("branches"), // JSON array of branch names
    remoteOrigin: text("remote_origin"), // normalized origin URL — null for local-only projects
    defaultBranch: text("default_branch"),
    setupScript: text("setup_script"),
    runScript: text("run_script"),
    archiveScript: text("archive_script"),
    icon: text("icon"), // "icon:rocket", "emoji:🚀", or null
    sortOrder: integer("sort_order").notNull().default(0),
    commitInstructions: text("commit_instructions"),
    prInstructions: text("pr_instructions"),
    isArchived: integer("is_archived", { mode: "boolean" })
      .notNull()
      .default(false),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => [
    uniqueIndex("uniq_projects_account_origin")
      .on(t.accountId, t.ownerBackendId, t.remoteOrigin)
      .where(sql`${t.remoteOrigin} IS NOT NULL`),
    uniqueIndex("uniq_projects_account_root")
      .on(t.accountId, t.ownerBackendId, t.rootPath)
      .where(sql`${t.remoteOrigin} IS NULL`),
    index("idx_projects_account").on(t.accountId),
    index("idx_projects_remote_origin").on(t.remoteOrigin),
    index("idx_projects_updated").on(t.updatedAt),
    index("idx_projects_account_sort").on(t.accountId, t.sortOrder),
    check(
      "check_projects_branches_json",
      sql`json_valid(${t.branches}) OR ${t.branches} IS NULL`,
    ),
  ],
);

/* -----------------------------
   WORKSPACES (local projects / repos)
------------------------------ */

export const workspaces = sqliteTable(
  "workspaces",
  {
    id: text("id").primaryKey(), // uuid
    ownerBackendId: text("owner_backend_id").notNull().default(""),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    projectId: text("project_id").references(() => projects.id, {
      onDelete: "restrict",
    }).notNull(),

    name: text("name").notNull(),
    rootPath: text("root_path").notNull(), // local absolute path
    repoUrl: text("repo_url"),
    baseBranch: text("base_branch"), // PR target; current branch is always read live from git
    metadata: text("metadata"), // JSON (optional)
    status: text("status", {
      enum: ["backlog", "todo", "in_progress", "in_review", "done", "canceled", "duplicate"],
    })
      .notNull()
      .default("todo"),
    isArchived: integer("is_archived", { mode: "boolean" })
      .notNull()
      .default(false),

    sortOrder: integer("sort_order").notNull().default(0),
    pinnedAt: integer("pinned_at", { mode: "timestamp" }),

    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => [
    index("idx_workspaces_account").on(t.accountId),
    index("idx_workspaces_project").on(t.projectId),
    uniqueIndex("uniq_workspaces_account_root").on(t.accountId, t.ownerBackendId, t.rootPath),
    index("idx_workspaces_status").on(t.status),
    index("idx_workspaces_updated").on(t.updatedAt),
    index("idx_workspaces_account_sort").on(t.accountId, t.sortOrder),
    index("idx_workspaces_pinned").on(t.pinnedAt),
    check(
      "check_workspaces_metadata_json",
      sql`json_valid(${t.metadata}) OR ${t.metadata} IS NULL`,
    ),
  ],
);

/* -----------------------------
   PROJECT RESOURCES (pivot table)
   Links projects to connection_resources
------------------------------ */

export const projectResources = sqliteTable(
  "project_resources",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    resourceId: text("resource_id")
      .notNull()
      .references(() => connectionResources.id, { onDelete: "cascade" }),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => [
    uniqueIndex("uniq_project_resources").on(t.projectId, t.resourceId),
    index("idx_project_resources_project").on(t.projectId),
    index("idx_project_resources_resource").on(t.resourceId),
  ],
);

/* -----------------------------
   COLLECTIONS (group non-developer runs)
------------------------------ */

export const collections = sqliteTable(
  "collections",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    icon: text("icon"),
    isArchived: integer("is_archived", { mode: "boolean" })
      .notNull()
      .default(false),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => [
    index("idx_collections_account").on(t.accountId),
    index("idx_collections_account_sort").on(t.accountId, t.sortOrder),
    index("idx_collections_updated").on(t.updatedAt),
  ],
);

/* -----------------------------
   COLLECTION SOURCES (canonical context owned by a Collection)
------------------------------ */

export const collectionSources = sqliteTable(
  "collection_sources",
  {
    id: text("id").primaryKey(),
    collectionId: text("collection_id")
      .notNull()
      .references(() => collections.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["file", "text"] }).notNull(),
    name: text("name").notNull(),
    mimeType: text("mime_type").notNull(),
    byteSize: integer("byte_size").notNull(),
    contentHash: text("content_hash").notNull(),
    storageKey: text("storage_key").notNull(),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => [
    index("idx_collection_sources_collection").on(t.collectionId),
    uniqueIndex("uniq_collection_sources_content").on(
      t.collectionId,
      t.contentHash,
    ),
    check("check_collection_sources_kind", sql`${t.kind} IN ('file', 'text')`),
    check("check_collection_sources_byte_size", sql`${t.byteSize} >= 0`),
  ],
);

/* -----------------------------
   RUNS (terminal/code-writing flow)
------------------------------ */

export const chatSections = sqliteTable(
  "chat_sections",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    normalizedName: text("normalized_name").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [uniqueIndex("uniq_chat_sections_account_name").on(t.accountId, t.normalizedName)],
);

export const runs = sqliteTable(
  "runs",
  {
    id: text("id").primaryKey(), // uuid
    ownerBackendId: text("owner_backend_id").notNull().default(""),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),

    workspaceId: text("workspace_id").references(() => workspaces.id, {
      onDelete: "set null",
    }),

    collectionId: text("collection_id").references(() => collections.id, {
      onDelete: "set null",
    }),

    chatSectionId: text("chat_section_id").references(() => chatSections.id, {
      onDelete: "set null",
    }),

    // Local assistant identity; intentionally no FK because run replicas may omit profiles.
    assistantId: text("assistant_id"),

    // optional: which space/profile initiated this run (tool policies etc.)
    spaceId: text("space_id").references(() => spaces.id, {
      onDelete: "set null",
    }),

    providerId: text("provider_id")
      .notNull()
      .references(() => providers.id, { onDelete: "restrict" }),

    // Execution mode snapshot: ordinary runs use the Space, assistant runs use
    // the task. Rendering/resume retain it even if the Space later changes.
    mode: text("mode", { enum: MODE_IDS }).notNull().default(DEFAULT_MODE_ID),

    model: text("model"), // snapshot
    title: text("title"),
    goal: text("goal"), // user intent

    status: text("status", {
      enum: ["queued", "running", "succeeded", "failed", "canceled"],
    })
      .notNull()
      .default("queued"),

    // snapshots for reproducibility
    systemPrompt: text("system_prompt"),
    configSnapshot: text("config_snapshot"), // JSON (temp/top_p/max_tokens/etc)
    toolPolicySnapshot: text("tool_policy_snapshot"), // JSON (allow/deny, etc)

    startedAt: integer("started_at", { mode: "timestamp" }),
    endedAt: integer("ended_at", { mode: "timestamp" }),
    lastError: text("last_error"),
    stopReason: text("stop_reason"),
    sessionId: text("session_id"),
    isArchived: integer("is_archived", { mode: "boolean" })
      .notNull()
      .default(false),

    // When the user pinned this chat to the top of the sidebar; null means
    // unpinned. A timestamp rather than a flag because the pinned group has to
    // be ordered somehow, and "most recently pinned first" comes free with it.
    pinnedAt: integer("pinned_at", { mode: "timestamp" }),

    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => [
    index("idx_runs_account_created").on(t.accountId, t.createdAt),
    index("idx_runs_chat_section_activity").on(t.chatSectionId, t.providerId, t.updatedAt, t.id),
    index("idx_runs_account_status").on(t.accountId, t.status),
    index("idx_runs_provider").on(t.providerId),
    index("idx_runs_mode").on(t.mode),
    index("idx_runs_workspace").on(t.workspaceId),
    index("idx_runs_collection").on(t.collectionId),
    index("idx_runs_space").on(t.spaceId),
    index("idx_runs_updated").on(t.updatedAt),
    index("idx_runs_pinned").on(t.pinnedAt),
    check(
      "check_runs_config_snapshot_json",
      sql`json_valid(${t.configSnapshot}) OR ${t.configSnapshot} IS NULL`,
    ),
    check(
      "check_runs_tool_policy_snapshot_json",
      sql`json_valid(${t.toolPolicySnapshot}) OR ${t.toolPolicySnapshot} IS NULL`,
    ),
  ],
);

/** Immutable originals, shared by run references when a conversation forks. */
export const runAttachments = sqliteTable(
  "run_attachments",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    type: text("type", { enum: ["image", "document"] }).notNull(),
    mimeType: text("mime_type").notNull(),
    storageKey: text("storage_key").notNull(),
    byteSize: integer("byte_size").notNull(),
    contentHash: text("content_hash").notNull(),
    createdAt: integer("created_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
  },
  (t) => [uniqueIndex("uniq_run_attachments_storage_key").on(t.storageKey)],
);

export const runAttachmentRefs = sqliteTable(
  "run_attachment_refs",
  {
    runId: text("run_id").notNull().references(() => runs.id, { onDelete: "cascade" }),
    attachmentId: text("attachment_id").notNull().references(() => runAttachments.id, { onDelete: "restrict" }),
    inputKey: text("input_key").notNull(),
    ordinal: integer("ordinal").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.runId, t.attachmentId] }),
    uniqueIndex("uniq_run_attachment_refs_input").on(t.runId, t.inputKey, t.ordinal),
    index("idx_run_attachment_refs_attachment").on(t.attachmentId),
  ],
);

/* -----------------------------
   RUN TURNS (per-turn tracking with usage)
------------------------------ */
export const runTurns = sqliteTable(
  "run_turns",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    runId: text("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    turnIndex: integer("turn_index").notNull(),
    promptContent: text("prompt_content"),
    responseContent: text("response_content"),
    startedAt: integer("started_at", { mode: "timestamp" }),
    endedAt: integer("ended_at", { mode: "timestamp" }),
    elapsedMs: integer("elapsed_ms"),
    status: text("status", { enum: ["active", "completed"] })
      .notNull()
      .default("active"),
    // Usage fields
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    cacheReadTokens: integer("cache_read_tokens"),
    cacheWriteTokens: integer("cache_write_tokens"),
    costMicros: integer("cost_micros"), // USD * 1_000_000
    model: text("model"),
    modelUsage: text("model_usage"), // JSON: Record<modelName, { costUSD, inputTokens, outputTokens, cacheReadInputTokens, cacheCreationInputTokens }>
    metadata: text("metadata"),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => [
    index("idx_run_turns_run").on(t.runId),
    index("idx_run_turns_run_index").on(t.runId, t.turnIndex),
    check(
      "check_run_turns_metadata_json",
      sql`json_valid(${t.metadata}) OR ${t.metadata} IS NULL`,
    ),
  ],
);

/* -----------------------------
   RUN TURN CHANGES (what each turn did to the working tree)
------------------------------ */

export const runTurnChanges = sqliteTable(
  "run_turn_changes",
  {
    id: text("id").primaryKey(), // uuid
    runId: text("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    turnId: integer("turn_id")
      .notNull()
      .references(() => runTurns.id, { onDelete: "cascade" }),
    // Patch between the working tree at turn start and at turn end, binary
    // hunks included so it reverse-applies exactly. Stored here rather than as
    // git refs so the record outlives the repo, its worktree, and git's gc.
    diffText: text("diff_text").notNull(),
    filesJson: text("files_json").notNull(), // JSON array of TreeDiffFile
    additions: integer("additions").notNull().default(0),
    deletions: integer("deletions").notNull().default(0),
    // Legacy rows may contain a file-boundary-truncated patch. New rows keep
    // the complete patch so binary and large-file turns remain undoable.
    truncated: integer("truncated", { mode: "boolean" })
      .notNull()
      .default(false),
    undoneAt: integer("undone_at", { mode: "timestamp" }),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => [
    index("idx_run_turn_changes_run").on(t.runId),
    uniqueIndex("uniq_run_turn_changes_turn").on(t.turnId),
    check(
      "check_run_turn_changes_files_json",
      sql`json_valid(${t.filesJson})`,
    ),
  ],
);

/* -----------------------------
   RUN CONTEXT (what the run looked at / was given)
------------------------------ */

export const runContext = sqliteTable(
  "run_context",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    runId: text("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),

    kind: text("kind", {
      enum: ["file", "selection", "diff", "git", "terminal", "env", "note"],
    }).notNull(),

    // path / commit / command / etc.
    ref: text("ref"),

    // small context inline; if large, store as entity + chunks and link via entityId
    content: text("content"),
    entityId: text("entity_id").references(() => entities.id, {
      onDelete: "set null",
    }),

    contentHash: text("content_hash"), // sha256/xxhash as string
    metadata: text("metadata"), // JSON (line ranges, mime, size, etc.)

    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => [
    index("idx_run_context_run").on(t.runId),
    index("idx_run_context_kind").on(t.kind),
    index("idx_run_context_entity").on(t.entityId),
    index("idx_run_context_hash").on(t.contentHash),
    check(
      "check_run_context_metadata_json",
      sql`json_valid(${t.metadata}) OR ${t.metadata} IS NULL`,
    ),
  ],
);

/* -----------------------------
   RUN ARTIFACTS (patches, logs, files, reports)
------------------------------ */

// SQLite matches expression indexes by syntax. Use these same expressions in
// single-table history queries. A recording can be saved long after speech began.
// Drizzle Kit splits SQLite index expressions on commas, so use the JSON operators.
export const artifactHistoryTime = sql<number>`CASE
  WHEN json_valid(metadata) AND (metadata ->> '$.voice') = 1
    AND CASE json_type(metadata -> '$.voiceStartedAt') WHEN 'integer' THEN 1 WHEN 'real' THEN 1 ELSE 0 END
  THEN CAST(metadata ->> '$.voiceStartedAt' AS INTEGER)
  ELSE created_at * 1000 END`;
export const toolHistoryTime = sql<number>`created_at * 1000`;

export const runArtifacts = sqliteTable(
  "run_artifacts",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    runId: text("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),

    kind: text("kind", {
      enum: [
        "patch",
        "file",
        "log",
        "report",
        "command_result",
        "result",
        "prompt_suggestion",
        "image",
        "document",
        "visualization",
      ],
    }).notNull(),

    // for files/patches
    path: text("path"),
    content: text("content"),
    blobData: blob("blob_data"),

    // or store big content as entity
    entityId: text("entity_id").references(() => entities.id, {
      onDelete: "set null",
    }),

    contentHash: text("content_hash"),
    metadata: text("metadata"), // JSON (exitCode, bytes, language, etc.)

    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => [
    index("idx_run_artifacts_run").on(t.runId),
    index("idx_run_artifacts_history").on(t.runId, artifactHistoryTime),
    index("idx_run_artifacts_kind").on(t.kind),
    index("idx_run_artifacts_path").on(t.path),
    index("idx_run_artifacts_entity").on(t.entityId),
    index("idx_run_artifacts_hash").on(t.contentHash),
    check(
      "check_run_artifacts_metadata_json",
      sql`json_valid(${t.metadata}) OR ${t.metadata} IS NULL`,
    ),
  ],
);
/* -----------------------------
   WORKSPACE DIFFS (git diff captured after a run, persisted per workspace)
------------------------------ */

export const workspaceDiffs = sqliteTable(
  "workspace_diffs",
  {
    id: text("id").primaryKey(), // uuid
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    runId: text("run_id").references(() => runs.id, { onDelete: "set null" }),

    baseRef: text("base_ref"), // HEAD sha captured at run start
    diffText: text("diff_text").notNull(), // unified diff patch
    filesJson: text("files_json"), // JSON array of changed file paths
    statsJson: text("stats_json"), // JSON object { shortstat, files, newFiles }
    // JSON array — the subset of files_json that wasn't tracked at capture
    // time. The diff text can't carry this: a staged-new file and an untracked
    // one both render as `new file mode …`.
    untrackedJson: text("untracked_json"),

    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => [
    index("idx_workspace_diffs_workspace").on(t.workspaceId),
    index("idx_workspace_diffs_created").on(t.createdAt),
    check(
      "check_workspace_diffs_files_json",
      sql`json_valid(${t.filesJson}) OR ${t.filesJson} IS NULL`,
    ),
    check(
      "check_workspace_diffs_stats_json",
      sql`json_valid(${t.statsJson}) OR ${t.statsJson} IS NULL`,
    ),
    check(
      "check_workspace_diffs_untracked_json",
      sql`json_valid(${t.untrackedJson}) OR ${t.untrackedJson} IS NULL`,
    ),
  ],
);

/* -----------------------------
   REVIEWS (workspace-level review records)
------------------------------ */

export const reviews = sqliteTable(
  "reviews",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").references(() => workspaces.id, {
      onDelete: "set null",
    }),
    title: text("title").notNull(),
    summary: text("summary"),
    status: text("status", {
      enum: ["open", "in_review", "approved", "rejected"],
    })
      .notNull()
      .default("open"),
    runId: text("run_id").references(() => runs.id, { onDelete: "set null" }),
    metadata: text("metadata"),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => [
    index("idx_reviews_workspace").on(t.workspaceId),
    index("idx_reviews_status").on(t.status),
    index("idx_reviews_updated").on(t.updatedAt),
    check(
      "check_reviews_metadata_json",
      sql`json_valid(${t.metadata}) OR ${t.metadata} IS NULL`,
    ),
  ],
);

/* -----------------------------
   REVIEW FINDINGS (file-level review results)
------------------------------ */

export const reviewFindings = sqliteTable(
  "review_findings",
  {
    id: text("id").primaryKey(),
    reviewId: text("review_id")
      .notNull()
      .references(() => reviews.id, { onDelete: "cascade" }),
    severity: text("severity", {
      enum: ["critical", "warning", "info"],
    }).notNull(),
    file: text("file").notNull(),
    lineStart: integer("line_start"),
    lineEnd: integer("line_end"),
    message: text("message").notNull(),
    reason: text("reason").notNull(),
    suggestion: text("suggestion"),
    validated: integer("validated", { mode: "boolean" })
      .notNull()
      .default(false),
    isApproved: integer("is_approved", { mode: "boolean" })
      .notNull()
      .default(false),
    metadata: text("metadata"),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => [
    index("idx_review_findings_review").on(t.reviewId),
    index("idx_review_findings_severity").on(t.severity),
    check(
      "check_review_findings_metadata_json",
      sql`json_valid(${t.metadata}) OR ${t.metadata} IS NULL`,
    ),
  ],
);

/* -----------------------------
   WORKSPACE ACTIVITY (unified activity timeline)
------------------------------ */

export const workspaceActivity = sqliteTable(
  "workspace_activity",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    type: text("type", {
      enum: ["diff", "review", "finding", "commit", "pr", "push", "pull"],
    }).notNull(),
    title: text("title").notNull(),
    summary: text("summary"),
    metadata: text("metadata"),
    refId: text("ref_id"),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => [
    index("idx_workspace_activity_workspace").on(t.workspaceId),
    index("idx_workspace_activity_type").on(t.type),
    index("idx_workspace_activity_created").on(t.createdAt),
    check(
      "check_workspace_activity_metadata_json",
      sql`json_valid(${t.metadata}) OR ${t.metadata} IS NULL`,
    ),
  ],
);


/* -----------------------------
   TOOL CALLS (invocation log)
   - can be used by  runs
   - link to runId when terminal/code-writing
------------------------------ */

// tool_calls
export const toolCalls = sqliteTable(
  "tool_calls",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),

    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),

    runId: text("run_id").references(() => runs.id, { onDelete: "cascade" }),

    providerId: text("provider_id").references(() => providers.id, {
      onDelete: "set null",
    }),

    // ✅ NEW: provider tool call correlation id (toolu_..., call_id, etc.)
    toolCallId: text("tool_call_id"),

    // ✅ NEW (optional): nested/child tool call linkage
    parentToolCallId: text("parent_tool_call_id"),

    toolName: text("tool_name").notNull(),

    status: text("status", {
      enum: ["queued", "running", "done", "error", "canceled"],
    })
      .notNull()
      .default("queued"),

    input: text("input"),
    output: text("output"),
    error: text("error"),

    startedAt: integer("started_at", { mode: "timestamp" }),
    endedAt: integer("ended_at", { mode: "timestamp" }),

    latencyMs: integer("latency_ms"),
    costMicros: integer("cost_micros"),

    metadata: text("metadata"),

    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),

    // Bumped on every update (status/output/etc.). Lets the renderer fetch only
    // rows changed since its last sync instead of re-reading the whole run.
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => [
    index("idx_tool_calls_account_created").on(t.accountId, t.createdAt),
    index("idx_tool_calls_run").on(t.runId),
    index("idx_tool_calls_history").on(t.runId, toolHistoryTime),
    index("idx_tool_calls_provider").on(t.providerId),
    index("idx_tool_calls_status").on(t.status),

    // ✅ NEW: fast lookup for end event updates
    index("idx_tool_calls_run_toolcallid").on(t.runId, t.toolCallId),

    // Incremental sync cursor: changed-since-timestamp lookups per run.
    index("idx_tool_calls_run_updated").on(t.runId, t.updatedAt),

    check(
      "check_tool_calls_input_json",
      sql`json_valid(${t.input}) OR ${t.input} IS NULL`,
    ),
    check(
      "check_tool_calls_output_json",
      sql`json_valid(${t.output}) OR ${t.output} IS NULL`,
    ),
    check(
      "check_tool_calls_metadata_json",
      sql`json_valid(${t.metadata}) OR ${t.metadata} IS NULL`,
    ),
  ],
);
/* -----------------------------
   CONNECTIONS / TOKENS / SYNC
------------------------------ */

export const connections = sqliteTable(
  "connections",
  {
    id: text("id").primaryKey(),
    provider: text("provider").notNull(), // github|linear|notion|gmail|rss|...
    type: text("type").notNull(), // oauth|api_key|local|...
    displayName: text("display_name"),
    description: text("description"),
    status: text("status", {
      enum: ["active", "revoked", "error", "disabled"],
    })
      .notNull()
      .default("active"),
    scopes: text("scopes"), // JSON
    metadata: text("metadata"), // JSON
    connectedAt: integer("connected_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => [
    index("idx_connections_provider").on(t.provider),
    index("idx_connections_status").on(t.status),
    index("idx_connections_connected_at").on(t.connectedAt),
    index("idx_connections_updated_at").on(t.updatedAt),
    check(
      "check_connections_metadata_json",
      sql`json_valid(${t.metadata}) OR ${t.metadata} IS NULL`,
    ),
    check(
      "check_connections_scopes_json",
      sql`json_valid(${t.scopes}) OR ${t.scopes} IS NULL`,
    ),
  ],
);

export const connectionTokens = sqliteTable(
  "connection_tokens",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    connectionId: text("connection_id")
      .notNull()
      .references(() => connections.id, { onDelete: "cascade" }),
    accessTokenEnc: blob("access_token_enc"),
    refreshTokenEnc: blob("refresh_token_enc"),
    tokenType: text("token_type"),
    expiresAt: integer("expires_at", { mode: "timestamp" }),
    tokenHash: blob("token_hash"),
    keyVersion: integer("key_version").notNull().default(1),
    encryptionFormat: text("encryption_format", {
      enum: [
        "unversioned",
        "electron-safe-storage-v1",
        "mns1-aes-gcm-v1",
      ],
    })
      .notNull()
      .default("unversioned"),
    isCurrent: integer("is_current", { mode: "boolean" })
      .notNull()
      .default(true),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => [
    index("idx_ct_conn").on(t.connectionId),
    index("idx_ct_current").on(t.isCurrent),
    index("idx_ct_expires").on(t.expiresAt),
    index("idx_ct_created_at").on(t.createdAt),
    index("idx_ct_token_hash").on(t.tokenHash),
    index("idx_ct_encryption_format").on(t.encryptionFormat),
    uniqueIndex("uniq_ct_conn_format_current")
      .on(t.connectionId, t.encryptionFormat)
      .where(sql`${t.isCurrent} = 1`),
  ],
);


export const connectionResources = sqliteTable(
  "connection_resources",
  {
    id: text("id").primaryKey(),
    connectionId: text("connection_id")
      .notNull()
      .references(() => connections.id, { onDelete: "cascade" }),
    externalId: text("external_id").notNull(), // repo full_name, notion db id, ...
    kind: text("kind").notNull(), // github_repo|notion_db|rss_feed|...
    name: text("name"),
    url: text("url"),
    selected: integer("selected", { mode: "boolean" }).notNull().default(true),
    metadata: text("metadata"), // JSON
    lastSeenAt: integer("last_seen_at", { mode: "timestamp" }),
  },
  (t) => [
    uniqueIndex("uniq_resources_conn_ext").on(t.connectionId, t.externalId),
    index("idx_resources_kind").on(t.kind),
    index("idx_resources_selected").on(t.selected),
    index("idx_resources_conn").on(t.connectionId),
    index("idx_resources_last_seen").on(t.lastSeenAt),
    check(
      "check_resources_metadata_json",
      sql`json_valid(${t.metadata}) OR ${t.metadata} IS NULL`,
    ),
  ],
);

/**
 * When an incremental fetcher last synced a resource (owned by the `sync`
 * module). The next run asks the provider only for what changed since then —
 * closed issues included, which an open-only fetch never sees again.
 */
export const syncCursors = sqliteTable(
  "sync_cursors",
  {
    fetcherId: text("fetcher_id").notNull(), // ResourceFetcher.id, e.g. "linear:issues"
    resourceId: text("resource_id")
      .notNull()
      .references(() => connectionResources.id, { onDelete: "cascade" }),
    syncedAt: integer("synced_at", { mode: "timestamp" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.fetcherId, t.resourceId] })],
);

/* -----------------------------
   SPACES / CONNECTION STATE
------------------------------ */

export const connectionStates = sqliteTable(
  "connection_states",
  {
    id: text("id").primaryKey(), // "github" | "notion" | "raindrop" | ...
    isConnected: integer("is_connected", { mode: "boolean" })
      .notNull()
      .default(false),
    connectionId: text("connection_id").references(() => connections.id, {
      onDelete: "set null",
    }),
    displayName: text("display_name"),
    category: text("category"),
    iconPath: text("icon_path"),
    sortOrder: integer("sort_order").notNull().default(0),
    enabledFeatures: text("enabled_features"), // JSON
    config: text("config"), // JSON
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },

  (t) => [
    index("idx_connection_states_connected").on(t.isConnected),
    index("idx_connection_states_sort").on(t.sortOrder),
    index("idx_connection_states_updated_at").on(t.updatedAt),
    index("idx_connection_states_created_at").on(t.createdAt),
    check(
      "check_enabled_features_json",
      sql`json_valid(${t.enabledFeatures}) OR ${t.enabledFeatures} IS NULL`,
    ),
    check(
      "check_config_json",
      sql`json_valid(${t.config}) OR ${t.config} IS NULL`,
    ),
  ],
);

export const spaces = sqliteTable(
  "spaces",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    description: text("description"),
    systemPrompt: text("system_prompt"),
    model: text("model"),
    icon: text("icon"),
    themeConfig: text("theme_config"), // JSON
    // Agent engine this space drives on /code. Enum (not FK) so tests can
    // insert spaces without seeding providers. Old spaces remain readable,
    // while space.validation.ts only accepts providers that can run today.
    providerId: text("provider_id", { enum: [...SUPPORTED_PROVIDER_IDS, LEGACY_COPILOT_PROVIDER_ID] })
      .notNull()
      .default(PROVIDER_IDS.claude),
    // Experience the space drives (developer / work / chat) — UI shape comes
    // from the renderer's MODE_CONFIGS table keyed by this value.
    mode: text("mode", { enum: MODE_IDS }).notNull().default(DEFAULT_MODE_ID),
    isArchived: integer("is_archived", { mode: "boolean" })
      .notNull()
      .default(false),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => [
    index("idx_spaces_account_slug").on(t.accountId, t.slug),
    index("idx_spaces_account_name").on(t.accountId, t.name),
    index("idx_spaces_account").on(t.accountId),
    index("idx_spaces_sort").on(t.sortOrder),
    index("idx_spaces_updated").on(t.updatedAt),
    check(
      "check_spaces_theme_json",
      sql`json_valid(${t.themeConfig}) OR ${t.themeConfig} IS NULL`,
    ),
  ],
);




/* -----------------------------
   UNIFIED CANONICAL CONTENT: ENTITIES
------------------------------ */

export const entities = sqliteTable(
  "entities",
  {
    id: text("id").primaryKey(), // uuid
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),

    // What is it?
    kind: text("kind").notNull(),
    // examples: task|issue|doc|bookmark|rss_article|podcast_episode|playlist|email|video|hn_item

    // Source / mapping
    connectionId: text("connection_id").references(() => connections.id, {
      onDelete: "set null",
    }),
    resourceId: text("resource_id").references(() => connectionResources.id, {
      onDelete: "set null",
    }),
    externalId: text("external_id"), // provider id
    url: text("url"),

    // Common searchable content
    title: text("title"),
    body: text("body"), // markdown/plain (long)
    summary: text("summary"), // short (for lists/LLM)
    metadata: text("metadata"), // JSON provider-specific

    // Timestamps
    occurredAt: integer("occurred_at", { mode: "timestamp" }), // publishedAt / happenedAt
    sourceUpdatedAt: integer("source_updated_at", { mode: "timestamp" }),
    etag: text("etag"),
    isDeleted: integer("is_deleted", { mode: "boolean" })
      .notNull()
      .default(false),

    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => [
    uniqueIndex("uniq_entities_source").on(
      t.connectionId,
      t.kind,
      t.externalId,
    ),
    index("idx_entities_account_kind").on(t.accountId, t.kind),
    index("idx_entities_conn").on(t.connectionId),
    index("idx_entities_resource").on(t.resourceId),
    index("idx_entities_occurred").on(t.occurredAt),
    index("idx_entities_updated").on(t.updatedAt),
    check(
      "check_entities_metadata_json",
      sql`json_valid(${t.metadata}) OR ${t.metadata} IS NULL`,
    ),
  ],
);


/* -----------------------------
   ACTIONABLE DOMAIN TABLES
   - keep canonical text in entities
   - keep queryable state here
------------------------------ */

export const tasks = sqliteTable(
  "tasks",
  {
    entityId: text("entity_id")
      .primaryKey()
      .references(() => entities.id, { onDelete: "cascade" }),

    status: text("status", { enum: ["todo", "doing", "done", "canceled"] })
      .notNull()
      .default("todo"),
    dueAt: integer("due_at", { mode: "timestamp" }),
    priority: integer("priority").notNull().default(0),
    labels: text("labels"), // JSON array
  },
  (t) => [
    index("idx_tasks_status").on(t.status),
    index("idx_tasks_due").on(t.dueAt),
    check(
      "check_tasks_labels_json",
      sql`json_valid(${t.labels}) OR ${t.labels} IS NULL`,
    ),
  ],
);

/**
 * Mains' own issue statuses (`@mains/contracts/issue-status`). The defaults are
 * seeded by the migration that created the table. `category` is what the inbox
 * filters and counts on.
 */
export const issueStatuses = sqliteTable("issue_statuses", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  category: text("category", { enum: ISSUE_STATUS_CATEGORIES }).notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
  updatedAt: integer("updated_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

/**
 * The user's override of how sync maps one provider workflow state onto a
 * Mains status, per resource (owned by the `sync` module). Without a row, sync
 * keeps its automatic pick. Applied when issues are written, and re-applied
 * to existing issues whenever a mapping changes.
 */
export const issueStatusMappings = sqliteTable(
  "issue_status_mappings",
  {
    resourceId: text("resource_id")
      .notNull()
      .references(() => connectionResources.id, { onDelete: "cascade" }),
    stateId: text("state_id").notNull(), // issues.state_id
    statusId: text("status_id")
      .notNull()
      .references(() => issueStatuses.id, { onDelete: "cascade" }),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => [primaryKey({ columns: [t.resourceId, t.stateId] })],
);

export const issues = sqliteTable(
  "issues",
  {
    entityId: text("entity_id")
      .primaryKey()
      .references(() => entities.id, { onDelete: "cascade" }),

    provider: text("provider").notNull(), // github|linear|jira
    // The provider's own workflow state, as the user named it ("Todo", "Ready
    // for QA", a Trello list). A display label — never filter on it.
    state: text("state").notNull(),
    // The provider's stable id for `state` (Linear state, Jira status, Trello
    // list, Asana section), which survives the user renaming it.
    stateId: text("state_id"),
    // → issue_statuses.id. No FK: SQLite cannot add a NOT NULL column with a
    // reference to an existing table; sync only writes ids it knows.
    statusId: text("status_id").notNull().default("todo"),
    number: integer("number"), // github issue no
    // What the provider shows as the issue's handle: "MAI-200", "PROJ-12",
    // "#42". Null where there is none (Asana).
    identifier: text("identifier"),
    repo: text("repo"), // owner/name or project key
    assignee: text("assignee"),
    assigneeAvatarUrl: text("assignee_avatar_url"),
    labels: text("labels"), // JSON array of names
    labelColors: text("label_colors"), // JSON object: label name → "#rrggbb"
    // The provider's grouping above the issue: a Linear project, a GitHub /
    // GitLab milestone, a Jira epic.
    groupName: text("group_name"),
    groupColor: text("group_color"), // "#rrggbb"
    dueAt: integer("due_at", { mode: "timestamp" }),
    closedAt: integer("closed_at", { mode: "timestamp" }),
    // Linear's scale for every provider: 0 none, 1 urgent, 2 high, 3 medium, 4 low.
    priority: integer("priority").notNull().default(0),
  },
  (t) => [
    index("idx_issues_provider_state").on(t.provider, t.state),
    index("idx_issues_status").on(t.statusId),
    index("idx_issues_repo").on(t.repo),
    check(
      "check_issues_labels_json",
      sql`json_valid(${t.labels}) OR ${t.labels} IS NULL`,
    ),
  ],
);

/* -----------------------------
   SIGNALS (error reports, crashes, alerts, feedback)
------------------------------ */

export const signals = sqliteTable(
  "signals",
  {
    entityId: text("entity_id")
      .primaryKey()
      .references(() => entities.id, { onDelete: "cascade" }),

    source: text("source").notNull(), // sentry|crashlytics|slack|manual|datadog|logr ocket|...
    level: text("level", {
      enum: ["fatal", "critical", "error", "warning", "info"],
    })
      .notNull()
      .default("error"),
    category: text("category", {
      enum: ["crash", "bug", "alert", "feedback", "exception", "other"],
    })
      .notNull()
      .default("bug"),

    state: text("state", {
      enum: ["open", "resolved", "ignored", "regressed"],
    })
      .notNull()
      .default("open"),

    // Sentry/Crashlytics specific but universally useful
    eventCount: integer("event_count").notNull().default(1),
    affectedUsers: integer("affected_users"),
    firstSeenAt: integer("first_seen_at", { mode: "timestamp" }),
    lastSeenAt: integer("last_seen_at", { mode: "timestamp" }),

    // Code context
    stackTrace: text("stack_trace"),
    file: text("file"),         // source file path
    function: text("function"), // function/method name
    line: integer("line"),

    assignee: text("assignee"),
    labels: text("labels"),     // JSON array
    priority: integer("priority").notNull().default(0),

    // Link to project (optional — for filtering signals by project)
    projectId: text("project_id").references(() => projects.id, {
      onDelete: "set null",
    }),

    resolvedAt: integer("resolved_at", { mode: "timestamp" }),
  },
  (t) => [
    index("idx_signals_source").on(t.source),
    index("idx_signals_level").on(t.level),
    index("idx_signals_category").on(t.category),
    index("idx_signals_state").on(t.state),
    index("idx_signals_project").on(t.projectId),
    index("idx_signals_last_seen").on(t.lastSeenAt),
    check(
      "check_signals_labels_json",
      sql`json_valid(${t.labels}) OR ${t.labels} IS NULL`,
    ),
  ],
);

/* -----------------------------
   AUTOMATIONS (scheduled jobs)
------------------------------ */

export const automations = sqliteTable(
  "automations",
  {
    id: text("id").primaryKey(),
    ownerBackendId: text("owner_backend_id").notNull().default(""),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),

    name: text("name").notNull(),
    kind: text("kind", {
      enum: ["sync", "report", "cleanup", "custom"],
    }).notNull(),

    // What to run: "sync:github", "sync:all", "report:daily", etc.
    action: text("action").notNull(),

    // Simple interval in minutes (no cron complexity for a desktop app)
    intervalMinutes: integer("interval_minutes").notNull(),

    isActive: integer("is_active", { mode: "boolean" })
      .notNull()
      .default(true),

    // Optional: filter/config for the action
    config: text("config"), // JSON

    // Tracking
    lastRunAt: integer("last_run_at", { mode: "timestamp" }),
    nextRunAt: integer("next_run_at", { mode: "timestamp" }),
    lastError: text("last_error"),
    consecutiveErrors: integer("consecutive_errors").notNull().default(0),

    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => [
    index("idx_automations_account").on(t.accountId),
    index("idx_automations_kind").on(t.kind),
    index("idx_automations_active").on(t.isActive),
    index("idx_automations_next_run").on(t.nextRunAt),
    check(
      "check_automations_config_json",
      sql`json_valid(${t.config}) OR ${t.config} IS NULL`,
    ),
  ],
);

/* -----------------------------
   AUTOMATION RUNS (execution log)
------------------------------ */

export const automationRuns = sqliteTable(
  "automation_runs",
  {
    id: text("id").primaryKey(),
    automationId: text("automation_id")
      .notNull()
      .references(() => automations.id, { onDelete: "cascade" }),

    status: text("status", {
      enum: ["running", "success", "error"],
    }).notNull(),

    result: text("result"), // JSON — action-specific output (SyncJobResult, etc.)
    error: text("error"),

    startedAt: integer("started_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
    completedAt: integer("completed_at", { mode: "timestamp" }),
    durationMs: integer("duration_ms"),
  },
  (t) => [
    index("idx_automation_runs_automation").on(t.automationId),
    index("idx_automation_runs_status").on(t.status),
    index("idx_automation_runs_started").on(t.startedAt),
    check(
      "check_automation_runs_result_json",
      sql`json_valid(${t.result}) OR ${t.result} IS NULL`,
    ),
  ],
);

/* Playbooks belong to this backend, like the Mate assignments they coordinate. */
export const playbookFiles = sqliteTable("playbook_files", {
  id: text("id").primaryKey().notNull(),
  accountId: text("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  bytes: blob("bytes", { mode: "buffer" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
});

export const playbooks = sqliteTable("playbooks", {
  id: text("id").primaryKey().notNull(),
  accountId: text("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  revision: integer("revision").notNull().default(1),
  steps: text("steps", { mode: "json" }).$type<PlaybookStep[]>().notNull(),
  annotations: text("annotations", { mode: "json" }).$type<PlaybookAnnotation[]>().notNull().default([]),
  groups: text("canvas_groups", { mode: "json" }).$type<PlaybookGroup[]>().notNull().default([]),
  lockedIds: text("canvas_locked_ids", { mode: "json" }).$type<string[]>().notNull().default([]),
  scheduled: text("scheduled", { mode: "json" }).$type<PlaybookVersion & {
    /** Sorted by due time. */
    slots: { entryId: string; at: number }[];
  }>(),
  nextRunAt: integer("next_run_at", { mode: "timestamp" }),
  scheduleError: text("schedule_error"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
}, t => [
  index("idx_playbooks_account").on(t.accountId, t.updatedAt),
  index("idx_playbooks_next_run").on(t.nextRunAt),
  check("check_playbooks_steps", sql`json_valid(${t.steps})`),
  check("check_playbooks_scheduled", sql`json_valid(${t.scheduled}) OR ${t.scheduled} IS NULL`),
]);

export const playbookRuns = sqliteTable("playbook_runs", {
  id: text("id").primaryKey().notNull(),
  playbookId: text("playbook_id").notNull().references(() => playbooks.id, { onDelete: "cascade" }),
  requestKey: text("request_key").notNull(),
  source: text("source", { enum: PLAYBOOK_SOURCES }).notNull(),
  snapshot: text("snapshot", { mode: "json" }).$type<PlaybookVersion>().notNull(),
  status: text("status", { enum: PLAYBOOK_STATUSES }).notNull(),
  startedAt: integer("started_at", { mode: "timestamp" }).notNull(),
  finishedAt: integer("finished_at", { mode: "timestamp" }),
}, t => [
  index("idx_playbook_runs_history").on(t.playbookId, t.startedAt),
  uniqueIndex("uniq_playbook_runs_request").on(t.playbookId, t.requestKey),
  uniqueIndex("uniq_playbook_runs_active").on(t.playbookId).where(sql`${t.status} IN ('running', 'waiting', 'blocked')`),
  check("check_playbook_runs_snapshot", sql`json_valid(${t.snapshot})`),
]);

export const playbookAttempts = sqliteTable("playbook_attempts", {
  id: text("id").primaryKey().notNull(),
  runId: text("run_id").notNull().references(() => playbookRuns.id, { onDelete: "cascade" }),
  stepId: text("step_id").notNull(),
  attempt: integer("attempt").notNull().default(1),
  status: text("status", { enum: PLAYBOOK_STATUSES }).notNull(),
  input: text("input").notNull(),
  result: text("result"),
  evidence: text("evidence", { mode: "json" }).$type<string[]>().notNull(),
  error: text("error"),
  assignmentId: text("assignment_id"),
  workerRunId: text("worker_run_id"),
  trace: text("trace", { mode: "json" }).$type<PlaybookTrace>(),
  startedAt: integer("started_at", { mode: "timestamp" }).notNull(),
  finishedAt: integer("finished_at", { mode: "timestamp" }),
}, t => [
  uniqueIndex("uniq_playbook_attempts_step").on(t.runId, t.stepId, t.attempt),
  check("check_playbook_attempts_evidence", sql`json_valid(${t.evidence})`),
]);

/** One committed delivery per run and Output card, independent of how many attempts it took. */
export const playbookDeliveries = sqliteTable("playbook_deliveries", {
  stepId: text("step_id").notNull(),
  runId: text("run_id").notNull().references(() => playbookRuns.id, { onDelete: "cascade" }),
  destination: text("destination", { enum: ["atlas", "notification"] }).notNull(),
  title: text("title").notNull(),
  pageId: text("page_id"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
}, t => [primaryKey({ columns: [t.runId, t.stepId] })]);

/* -----------------------------
   PULSES (scheduled work runs)
------------------------------ */

export const pulses = sqliteTable(
  "pulses",
  {
    id: text("id").primaryKey(),
    ownerBackendId: text("owner_backend_id").notNull().default(""),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),

    // Assistant identities and assignments stay local to the owning backend.
    assistantId: text("assistant_id"),
    lastAssignmentId: text("last_assignment_id"),

    // Developer pulses run in a workspace; work/chat pulses run workspace-less
    // (managed execution dir) and may target a collection instead.
    workspaceId: text("workspace_id").references(() => workspaces.id, {
      onDelete: "cascade",
    }),

    collectionId: text("collection_id").references(() => collections.id, {
      onDelete: "set null",
    }),

    // Experience mode the pulse's runs execute under (see shared/modes.ts).
    mode: text("mode", { enum: MODE_IDS }).notNull().default(DEFAULT_MODE_ID),

    providerId: text("provider_id")
      .notNull()
      .references(() => providers.id, { onDelete: "restrict" }),

    model: text("model").notNull(),

    title: text("title").notNull(),
    prompt: text("prompt").notNull(),

    frequency: text("frequency", {
      enum: PULSE_FREQUENCIES,
    }).notNull(),

    dayOfWeek: integer("day_of_week"), // 0=Sun..6=Sat, only for weekly
    hour: integer("hour").notNull().default(9), // 0-23, ignored for hourly
    minute: integer("minute").notNull().default(0), // 0-59
    timezone: text("timezone").notNull(),
    schedule: text("schedule", { mode: "json" }).$type<RoutineSchedule>(),

    thinkingMode: integer("thinking_mode", { mode: "boolean" })
      .notNull()
      .default(false),
    effortLevel: text("effort_level"), // "" | minimal | low | medium | high | max | xhigh

    isActive: integer("is_active", { mode: "boolean" })
      .notNull()
      .default(true),

    scheduleEnabled: integer("schedule_enabled", { mode: "boolean" }).notNull().default(true),

    lastRunAt: integer("last_run_at", { mode: "timestamp" }),
    nextRunAt: integer("next_run_at", { mode: "timestamp" }),
    lastRunId: text("last_run_id").references(() => runs.id, {
      onDelete: "set null",
    }),
    lastError: text("last_error"),

    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => [
    index("idx_pulses_account").on(t.accountId),
    index("idx_pulses_assistant").on(t.assistantId),
    index("idx_pulses_workspace").on(t.workspaceId),
    index("idx_pulses_active_next_run").on(t.isActive, t.nextRunAt),
    check(
      "check_pulses_frequency_dow",
      sql`(${t.frequency} = 'weekly' AND ${t.dayOfWeek} BETWEEN 0 AND 6) OR (${t.frequency} <> 'weekly' AND ${t.dayOfWeek} IS NULL)`,
    ),
    check("check_pulses_hour", sql`${t.hour} BETWEEN 0 AND 23`),
    check("check_pulses_minute", sql`${t.minute} BETWEEN 0 AND 59`),
  ],
);

export const pulseWebhooks = sqliteTable("pulse_webhooks", {
  pulseId: text("pulse_id").primaryKey().notNull(),
  id: text("id").notNull().unique(),
  relayUrl: text("relay_url").notNull(),
  publicKey: text("public_key").notNull(),
  credentials: blob("credentials", { mode: "buffer" }).notNull(),
  registered: integer("registered", { mode: "boolean" }).notNull().default(false),
  acceptAfter: integer("accept_after").notNull(),
});

export const pulseWebhookIdentity = sqliteTable("pulse_webhook_identity", {
  relayUrl: text("relay_url").primaryKey().notNull(),
  token: blob("token", { mode: "buffer" }).notNull(),
});

export const pulseWebhookReceipts = sqliteTable("pulse_webhook_receipts", {
  id: text("id").primaryKey().notNull(),
  hookId: text("hook_id").notNull().references(() => pulseWebhooks.id, { onDelete: "cascade" }),
  receivedAt: integer("received_at").notNull(),
  status: text("status", { enum: ["starting", "started", "failed", "skipped", "uncertain"] }).notNull(),
  isTest: integer("is_test", { mode: "boolean" }).notNull().default(false),
  runId: text("run_id"),
  error: text("error"),
}, (table) => [index("idx_pulse_webhook_receipts_hook_time").on(table.hookId, table.receivedAt)]);

/** Shared transaction flag; B2's applier and capture triggers use this singleton. */
export const bridgeState = sqliteTable("bridge_state", {
  id: integer("id").primaryKey(),
  applying: integer("applying", { mode: "boolean" }).notNull().default(false),
}, (t) => [check("check_bridge_state_singleton", sql`${t.id} = 1`)]);

// Bridge's durable bookkeeping is local to each backend, never replicated.
export const bridgeConfig = sqliteTable("bridge_config", {
  id: integer("id").primaryKey(),
  backendId: text("backend_id").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
  atlasEnabled: integer("atlas_enabled", { mode: "boolean" }).notNull().default(false),
  backfillTable: text("backfill_table"),
  backfillPk: text("backfill_pk"),
  backfillDone: integer("backfill_done", { mode: "boolean" }).notNull().default(false),
  blobRootsVersion: integer("blob_roots_version").notNull().default(0),
  accountFingerprint: text("account_fingerprint"),
  trackingEnabled: integer("tracking_enabled", { mode: "boolean" }).notNull().default(false),
  bridgeAccountId: text("account_id"), hubOrigin: text("hub_origin"),
  enrollmentStaging: integer("enrollment_staging", { mode: "boolean" }).notNull().default(false),
  devDisabled: integer("dev_disabled", { mode: "boolean" }).notNull().default(false),
  logoutPending: integer("logout_pending", { mode: "boolean" }).notNull().default(false),
  logoutRevoked: integer("logout_revoked", { mode: "boolean" }).notNull().default(false),
  logoutRemoveSynced: integer("logout_remove_synced", { mode: "boolean" }).notNull().default(false),
}, (t) => [check("check_bridge_config_singleton", sql`${t.id} = 1`)]);

/** Last observed device labels/presence survive restarts; online is never persisted. */
export const bridgePeers = sqliteTable("bridge_peers", {
  backendId: text("backend_id").primaryKey().notNull(),
  label: text("label").notNull(),
  platform: text("platform"),
  lastSeenMs: integer("last_seen_ms"),
});

export const bridgeClock = sqliteTable("bridge_clock", {
  id: integer("id").primaryKey(),
  physicalMs: integer("physical_ms").notNull().default(0),
  counter: integer("counter").notNull().default(0),
  generation: integer("generation").notNull().default(0),
}, (t) => [check("check_bridge_clock_singleton", sql`${t.id} = 1`)]);

export const bridgePublications = sqliteTable("bridge_publications", {
  tableName: text("table_name").notNull(), pk: text("pk").notNull(), register: text("register").notNull(), stream: text("stream").notNull(),
  image: text("image").notNull(), envelope: text("envelope").notNull(),
}, (t) => [primaryKey({ columns: [t.tableName, t.pk, t.register, t.stream] })]);

export const bridgeOutbox = sqliteTable("bridge_outbox", {
  tableName: text("table_name").notNull(), pk: text("pk").notNull(), register: text("register").notNull(),
  op: text("op", { enum: ["upsert", "delete"] }).notNull(),
  generation: integer("generation").notNull(),
  stream: text("stream").notNull(), owner: text("owner"), runId: text("run_id"),
  changedAt: integer("changed_at").notNull(),
  retryGeneration: integer("retry_generation"), retryAttempts: integer("retry_attempts").notNull().default(0),
  retryAfterMs: integer("retry_after_ms").notNull().default(0), retryError: text("retry_error"),
}, (t) => [primaryKey({ columns: [t.tableName, t.pk, t.register] }), index("idx_bridge_outbox_stream").on(t.stream, t.generation)]);

export const bridgeRowClock = sqliteTable("bridge_row_clock", {
  tableName: text("table_name").notNull(), pk: text("pk").notNull(), register: text("register").notNull(),
  physicalMs: integer("physical_ms").notNull(), counter: integer("counter").notNull(), origin: text("origin").notNull(),
  syncedSeq: integer("synced_seq"),
  lastAckMs: integer("last_ack_ms"),
  dirty: integer("dirty", { mode: "boolean" }).notNull().default(false), projectId: text("project_id"),
  // Latest register image also retains losing aliases' values for deterministic projection.
  valuesJson: text("values_json").notNull(), refsJson: text("refs_json").notNull().default("{}"),
  // NULL means this local generation has not prepared its file manifest yet.
  blobRefsJson: text("blob_refs_json"),
  portable: integer("portable", { mode: "boolean" }).notNull().default(false),
}, (t) => [primaryKey({ columns: [t.tableName, t.pk, t.register] })]);

export const bridgeCursors = sqliteTable("bridge_cursors", {
  stream: text("stream").primaryKey().notNull(), seq: integer("seq").notNull().default(0),
});

export const bridgeParked = sqliteTable("bridge_parked", {
  stream: text("stream").notNull(), seq: integer("seq").notNull(), envelope: text("envelope").notNull(), reason: text("reason").notNull(),
}, (t) => [primaryKey({ columns: [t.stream, t.seq] })]);

export const bridgePendingLinks = sqliteTable("bridge_pending_links", {
  tableName: text("table_name").notNull(), pk: text("pk").notNull(), register: text("register").notNull(), column: text("column_name").notNull(),
  parentTable: text("parent_table").notNull(), parentPk: text("parent_pk").notNull(), owner: text("owner").notNull(),
  physicalMs: integer("physical_ms").notNull(), counter: integer("counter").notNull(), origin: text("origin").notNull(),
}, (t) => [primaryKey({ columns: [t.tableName, t.pk, t.register, t.column] })]);

export const bridgeIdMap = sqliteTable("bridge_id_map", {
  ownerBackendId: text("owner_backend_id").notNull(), tableName: text("table_name").notNull(), remoteId: text("remote_id").notNull(), localId: integer("local_id").notNull(),
}, (t) => [primaryKey({ columns: [t.ownerBackendId, t.tableName, t.remoteId] })]);

export const bridgeAliases = sqliteTable("bridge_aliases", {
  tableName: text("table_name").notNull(), aliasPk: text("alias_pk").notNull(), canonicalPk: text("canonical_pk").notNull(),
}, (t) => [primaryKey({ columns: [t.tableName, t.aliasPk] }), index("idx_bridge_aliases_canonical").on(t.tableName, t.canonicalPk)]);

export const bridgeTombstones = sqliteTable("bridge_tombstones", {
  tableName: text("table_name").notNull(), pk: text("pk").notNull(),
  // Locally captured tombstones are sealed when the outbox is read; remote ones stay whole.
  envelope: text("envelope"),
  stream: text("stream").notNull().default("account"), owner: text("owner"), runId: text("run_id"), projectId: text("project_id"),
}, (t) => [primaryKey({ columns: [t.tableName, t.pk] })]);

export const bridgeExclusions = sqliteTable("bridge_exclusions", {
  tableName: text("table_name").notNull(), pk: text("pk").notNull(),
  reason: text("reason").notNull().default("manual"),
}, (t) => [primaryKey({ columns: [t.tableName, t.pk] })]);

/* Assistants are local-backend identities; provider Spaces remain independent. */
export const assistantTeams = sqliteTable("assistant_teams", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
}, (t) => [index("idx_assistant_teams_account").on(t.accountId)]);

export const assistants = sqliteTable("assistants", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  teamId: text("team_id").references(() => assistantTeams.id, { onDelete: "restrict" }),
  name: text("name").notNull(), description: text("description").notNull().default(""),
  instructions: text("instructions").notNull(),
  spaceId: text("space_id").notNull(), providerId: text("provider_id").notNull(),
  // Legacy profile execution columns remain for migration compatibility only;
  // new executions use the run/assignment snapshot and DTOs omit these values.
  mode: text("mode", { enum: MODE_IDS }).notNull(), model: text("model").notNull(), effort: text("effort").notNull(),
  // Retain the original SQLite default; DTOs normalize legacy circle/square settings.
  avatar: text("avatar").notNull().default('{"shape":"circle","color":"blue"}'),
  settings: text("settings").notNull(), spaceSnapshot: text("space_snapshot").notNull(),
  workspaceId: text("workspace_id").references(() => workspaces.id, { onDelete: "set null" }),
  isArchived: integer("is_archived", { mode: "boolean" }).notNull().default(false),
  pinnedAt: integer("pinned_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
}, (t) => [index("idx_assistants_account_team").on(t.accountId, t.teamId), check("check_assistants_avatar_json", sql`json_valid(${t.avatar})`), check("check_assistants_settings_json", sql`json_valid(${t.settings})`), check("check_assistants_space_json", sql`json_valid(${t.spaceSnapshot})`)]);

export const assistantWelcomes = sqliteTable("assistant_welcomes", {
  assistantId: text("assistant_id").primaryKey().references(() => assistants.id, { onDelete: "cascade" }),
  runId: text("run_id").notNull(),
  state: text("state", { enum: ["pending", "generating", "ready", "skipped", "starting", "started", "failed"] }).notNull().default("pending"),
  wasSkipped: integer("was_skipped", { mode: "boolean" }).notNull().default(false),
  question: text("question"), setupPrompt: text("setup_prompt"), answer: text("answer"), error: text("error"),
  execution: text("execution").notNull().default('{"mode":"work"}'),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
}, (t) => [uniqueIndex("uniq_assistant_welcomes_run").on(t.runId), check("check_assistant_welcome_question_json", sql`json_valid(${t.question}) OR ${t.question} IS NULL`)]);

export const assistantMemories = sqliteTable("assistant_memories", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  teamId: text("team_id").references(() => assistantTeams.id, { onDelete: "cascade" }),
  assistantId: text("assistant_id").references(() => assistants.id, { onDelete: "cascade" }),
  title: text("title").notNull(), content: text("content").notNull(),
  pinned: integer("pinned", { mode: "boolean" }).notNull().default(false), revision: integer("revision").notNull().default(1),
  sourceRunId: text("source_run_id"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
}, (t) => [
  index("idx_assistant_memories_scope").on(t.accountId, t.teamId, t.assistantId),
  check("check_assistant_memory_owner", sql`${t.teamId} IS NOT NULL OR ${t.assistantId} IS NOT NULL`),
]);

export const assistantAssignments = sqliteTable("assistant_assignments", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  teamId: text("team_id").references(() => assistantTeams.id, { onDelete: "restrict" }),
  fromAssistantId: text("from_assistant_id").references(() => assistants.id),
  toAssistantId: text("to_assistant_id").notNull().references(() => assistants.id),
  fromRunId: text("from_run_id"), parentId: text("parent_id"),
  execution: text("execution").notNull().default('{"mode":"work"}'),
  sourcePromptId: text("source_prompt_id"),
  sourceContextId: integer("source_context_id"),
  context: text("context").notNull().default('{}'),
  taskKey: text("task_key").notNull(), dedupeKey: text("dedupe_key").notNull(),
  title: text("title").notNull(), prompt: text("prompt").notNull(),
  status: text("status", { enum: ["queued", "running", "blocked", "completed", "failed", "canceled", "uncertain"] }).notNull().default("queued"),
  workerRunId: text("worker_run_id"), result: text("result"), evidence: text("evidence").notNull().default("[]"), error: text("error"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
}, (t) => [uniqueIndex("uniq_assistant_assignments_context").on(t.sourceContextId), uniqueIndex("uniq_assistant_assignments_key").on(t.accountId, t.dedupeKey), index("idx_assistant_assignments_team").on(t.teamId, t.createdAt), check("check_assistant_execution_json", sql`json_valid(${t.execution})`), check("check_assistant_task_context_json", sql`json_valid(${t.context})`), check("check_assistant_evidence_json", sql`json_valid(${t.evidence})`)]);

export const assistantMessages = sqliteTable("assistant_messages", {
  id: text("id").primaryKey(), assignmentId: text("assignment_id").notNull().references(() => assistantAssignments.id, { onDelete: "cascade" }),
  kind: text("kind", { enum: ["request", "followup", "result"] }).notNull(),
  targetRunId: text("target_run_id"), content: text("content").notNull(),
  status: text("status", { enum: ["queued", "dispatching", "delivered", "uncertain", "canceled"] }).notNull().default("queued"),
  error: text("error"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull().default(sql`(unixepoch())`),
}, (t) => [index("idx_assistant_messages_pending").on(t.status, t.createdAt)]);
