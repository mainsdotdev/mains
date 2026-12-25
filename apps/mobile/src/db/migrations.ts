/**
 * Ordered, append-only migrations. Index N brings the database from
 * `user_version` N to N+1. Never edit a shipped entry — add the next one.
 * Hand-written on purpose: the schema is small and phone-owned, and this
 * avoids a drizzle-kit/Metro `.sql` bundling setup for now.
 */
export interface MigrationDatabase {
  execSync(source: string): void;
  getFirstSync<T>(source: string): T | null;
  getAllSync<T>(source: string): T[];
  withTransactionSync(task: () => void): void;
}

export const MIGRATIONS: readonly (string | ((database: MigrationDatabase) => void))[] = [
  // v1 — backends, workspaces, runs, run_turns, tool_calls, sync_cursors
  `
  CREATE TABLE backends (
    backend_id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    app_version TEXT,
    protocol_version INTEGER,
    last_synced_at INTEGER
  );
  CREATE TABLE workspaces (
    backend_id TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    project_id TEXT,
    is_archived INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (backend_id, id)
  );
  CREATE TABLE runs (
    backend_id TEXT NOT NULL,
    id TEXT NOT NULL,
    title TEXT,
    status TEXT NOT NULL,
    mode TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    model TEXT,
    workspace_id TEXT,
    collection_id TEXT,
    started_at INTEGER,
    ended_at INTEGER,
    last_error TEXT,
    is_archived INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (backend_id, id)
  );
  CREATE INDEX idx_runs_backend_updated ON runs (backend_id, updated_at);
  CREATE TABLE run_turns (
    backend_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    turn_index INTEGER NOT NULL,
    prompt_content TEXT,
    response_content TEXT,
    status TEXT NOT NULL,
    started_at INTEGER,
    ended_at INTEGER,
    elapsed_ms INTEGER,
    model TEXT,
    PRIMARY KEY (backend_id, run_id, turn_index)
  );
  CREATE TABLE tool_calls (
    backend_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    id INTEGER NOT NULL,
    tool_name TEXT NOT NULL,
    status TEXT NOT NULL,
    input_json TEXT,
    output_json TEXT,
    error TEXT,
    started_at INTEGER,
    ended_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (backend_id, run_id, id)
  );
  CREATE INDEX idx_tool_calls_run ON tool_calls (backend_id, run_id, created_at);
  CREATE TABLE sync_cursors (
    backend_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    tool_updated_at INTEGER,
    full_synced_at INTEGER,
    PRIMARY KEY (backend_id, run_id)
  );
  `,
  // v2 — run_artifacts (the transcript's real source) + artifact cursor
  `
  CREATE TABLE run_artifacts (
    backend_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    content TEXT,
    path TEXT,
    metadata_json TEXT,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (backend_id, run_id, id)
  );
  CREATE INDEX idx_run_artifacts_run ON run_artifacts (backend_id, run_id, created_at);
  ALTER TABLE sync_cursors ADD COLUMN artifact_id INTEGER;
  `,
  // v3 — pending_approvals (agent requests waiting on the user)
  `
  CREATE TABLE pending_approvals (
    backend_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    tool_name TEXT NOT NULL,
    header TEXT,
    question TEXT,
    options_json TEXT,
    multi_select INTEGER NOT NULL DEFAULT 0,
    description TEXT,
    tool_input_json TEXT,
    requested_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (backend_id, request_id)
  );
  CREATE INDEX idx_pending_approvals_run ON pending_approvals (backend_id, run_id);
  `,
  // v4 — answer UI fields on pending_approvals
  `
  ALTER TABLE pending_approvals ADD COLUMN is_other INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE pending_approvals ADD COLUMN is_secret INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE pending_approvals ADD COLUMN elicitation_mode TEXT;
  ALTER TABLE pending_approvals ADD COLUMN url TEXT;
  `,
  // v5 — run targets: spaces, collections, providers, remembered targets
  `
  CREATE TABLE spaces (
    backend_id TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    icon TEXT,
    provider_id TEXT NOT NULL,
    mode TEXT NOT NULL,
    model TEXT,
    sort_order INTEGER,
    is_archived INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (backend_id, id)
  );
  CREATE TABLE collections (
    backend_id TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    icon TEXT,
    is_archived INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (backend_id, id)
  );
  CREATE TABLE providers (
    backend_id TEXT NOT NULL,
    id TEXT NOT NULL,
    display_name TEXT NOT NULL,
    is_enabled INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (backend_id, id)
  );
  CREATE TABLE space_targets (
    backend_id TEXT NOT NULL,
    space_id TEXT NOT NULL,
    workspace_id TEXT,
    collection_id TEXT,
    PRIMARY KEY (backend_id, space_id)
  );
  ALTER TABLE backends ADD COLUMN last_space_id TEXT;
  `,
  // v6 — the composer's model picker: models per provider, effort, the phone's choice
  `
  ALTER TABLE providers ADD COLUMN effort_level TEXT;
  ALTER TABLE providers ADD COLUMN thinking_mode INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE models (
    backend_id TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    id TEXT NOT NULL,
    display_name TEXT NOT NULL,
    description TEXT,
    is_default INTEGER NOT NULL DEFAULT 0,
    effort_levels TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (backend_id, provider_id, id)
  );
  CREATE TABLE model_choices (
    backend_id TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    model_id TEXT NOT NULL,
    PRIMARY KEY (backend_id, provider_id)
  );
  `,
  // v7 — the rest of the composer toolbar: permission mode, fast / goal / plan
  `
  ALTER TABLE providers ADD COLUMN permission_mode TEXT;
  ALTER TABLE providers ADD COLUMN fast_mode INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE providers ADD COLUMN goal_mode INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE providers ADD COLUMN plan_mode INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE models ADD COLUMN supports_fast_mode INTEGER NOT NULL DEFAULT 0;
  `,
  // v8 — the Code sidebar: projects, workspace status and recency
  `
  CREATE TABLE projects (
    backend_id TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    icon TEXT,
    is_archived INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (backend_id, id)
  );
  ALTER TABLE workspaces ADD COLUMN status TEXT;
  ALTER TABLE workspaces ADD COLUMN updated_at INTEGER;
  `,
  // v9 — workspace rows: branch, folder presence, last diff size
  `
  ALTER TABLE workspaces ADD COLUMN branch TEXT;
  ALTER TABLE workspaces ADD COLUMN path_exists INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE workspaces ADD COLUMN diff_additions INTEGER;
  ALTER TABLE workspaces ADD COLUMN diff_deletions INTEGER;
  `,
  // v10 — the composer's context picker: what a provider offers behind @ / $ / /
  `
  CREATE TABLE skills (
    backend_id TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    name TEXT NOT NULL,
    display_name TEXT,
    description TEXT,
    short_description TEXT,
    argument_hint TEXT,
    icon_small TEXT,
    icon_large TEXT,
    brand_color TEXT,
    scope TEXT,
    path TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (backend_id, provider_id, name)
  );
  CREATE TABLE commands (
    backend_id TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    argument_hint TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (backend_id, provider_id, name)
  );
  `,
  // v11 — a workspace's path on the Mac: skills and commands are listed against it
  `
  ALTER TABLE workspaces ADD COLUMN root_path TEXT;
  `,
  // v12 — explicit third-party AI data-sharing permission, local to this phone
  `
  CREATE TABLE ai_data_consents (
    backend_id TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    disclosure_version INTEGER NOT NULL,
    accepted_at INTEGER NOT NULL,
    PRIMARY KEY (backend_id, provider_id)
  );
  `,
  // v13 — subagent identity, parent linkage and lifecycle metadata on tool calls
  `
  ALTER TABLE tool_calls ADD COLUMN tool_id TEXT;
  ALTER TABLE tool_calls ADD COLUMN parent_tool_call_id TEXT;
  ALTER TABLE tool_calls ADD COLUMN metadata_json TEXT;
  CREATE INDEX idx_tool_calls_parent ON tool_calls (backend_id, run_id, parent_tool_call_id);
  UPDATE sync_cursors SET tool_updated_at = NULL;
  `,
  // v14 — this phone's own settings (appearance), never written by sync
  `
  CREATE TABLE preferences (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL
  );
  `,
  // v15 — conversation preferences, separate from provider-wide settings
  `
  ALTER TABLE providers ADD COLUMN run_settings_json TEXT;
  ALTER TABLE runs ADD COLUMN config_snapshot_json TEXT;
  ALTER TABLE models ADD COLUMN service_tiers_json TEXT;
  CREATE TABLE composer_settings (
    backend_id TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    settings_json TEXT NOT NULL,
    PRIMARY KEY (backend_id, provider_id, kind)
  );
  `,
  // v16 — early development installs ran v15 before it included service tiers.
  // Leave the applied entry alone and only add the missing column. Complete
  // v15 installs already have it and must retain their existing tier data.
  (database) => {
    const columns = database.getAllSync<{ name: string }>("PRAGMA table_info(models)");
    if (!columns.some((column) => column.name === "service_tiers_json")) {
      database.execSync("ALTER TABLE models ADD COLUMN service_tiers_json TEXT;");
    }
  },
  // v17 — Bridge ownership: another computer's runs and workspaces are read-only here
  `
  ALTER TABLE runs ADD COLUMN owner_backend_id TEXT;
  ALTER TABLE runs ADD COLUMN is_replica INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE workspaces ADD COLUMN owner_backend_id TEXT;
  ALTER TABLE workspaces ADD COLUMN is_replica INTEGER NOT NULL DEFAULT 0;
  `,
  // v18 — form schemas and per-request permission limits on pending approvals
  `
  ALTER TABLE pending_approvals ADD COLUMN requested_schema_json TEXT;
  ALTER TABLE pending_approvals ADD COLUMN suppress_always_allow_rule INTEGER NOT NULL DEFAULT 0;
  `,
  // v19 — compact execution progress and changes for the selected history window
  `
  ALTER TABLE run_turns ADD COLUMN id INTEGER;
  ALTER TABLE run_turns ADD COLUMN created_at INTEGER;
  ALTER TABLE run_turns ADD COLUMN metadata_json TEXT;
  ALTER TABLE run_turns ADD COLUMN changes_json TEXT;
  `,
  // v20 — output descriptors and downloaded-file references (never file bodies)
  `
  CREATE TABLE run_outputs (
    backend_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    artifact_id INTEGER NOT NULL,
    descriptor_json TEXT NOT NULL,
    version TEXT NOT NULL,
    local_uri TEXT,
    last_opened_at INTEGER,
    PRIMARY KEY (backend_id, run_id, artifact_id)
  );
  `,
  // v21 — downloaded prompt documents, isolated from generated outputs
  `
  CREATE TABLE run_attachment_files (
    backend_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    attachment_id TEXT NOT NULL,
    descriptor_json TEXT NOT NULL,
    version TEXT NOT NULL,
    local_uri TEXT,
    last_opened_at INTEGER,
    PRIMARY KEY (backend_id, run_id, attachment_id)
  );
  `,
  // v22 — correlate answers with one broker approval incarnation
  `ALTER TABLE pending_approvals ADD COLUMN approval_token TEXT;`,
  // v23 — Pi used to cache Ask for every new chat. Keep drafts and runs intact.
  `
  UPDATE composer_settings
  SET settings_json = json_set(settings_json, '$.config.permissionMode', 'full-access')
  WHERE provider_id = 'pi' AND kind = 'defaults'
    AND CASE WHEN json_valid(settings_json) THEN json_extract(settings_json, '$.config.permissionMode') = 'default' ELSE 0 END;
  `,
];

export function migrateDatabase(database: MigrationDatabase): void {
  const row = database.getFirstSync<{ user_version: number }>("PRAGMA user_version");
  let version = row?.user_version ?? 0;
  while (version < MIGRATIONS.length) {
    const next = version + 1;
    database.withTransactionSync(() => {
      const migration = MIGRATIONS[version];
      if (typeof migration === "string") database.execSync(migration);
      else migration(database);
      database.execSync(`PRAGMA user_version = ${next}`);
    });
    version = next;
  }
}
