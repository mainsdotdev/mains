# CLAUDE.md

This file provides guidance to coding agents working with code in this repository. It is kept byte-identical to its companion instruction file apart from the heading — update both together.

`CONTEXT.md` is the companion document: it holds the shared domain vocabulary (ServiceResponse, handle, aggregate modules, provider adapters, provider variants, transcript rows, run cache) with explicit _Avoid_ rules. Read it before making architectural changes — this file describes *what exists*, CONTEXT.md describes *what the words mean and which shapes are forbidden*.

## Development Commands

```bash
# Start development server
npm start                   # portable Forge launcher (raises macOS ulimit to 65536)
npm run serve               # start with MAINS_SERVE=1 (backend exposed over WebSocket)
npm run serve:tailscale     # serve + MAINS_TAILSCALE_SERVE=1 (Tailscale HTTPS exposure)
npm run build:web           # build the renderer as a standalone web client → dist-web/

# Database operations
npm run db:generate     # Generate migrations from schema changes
npm run db:push         # Push schema to dev database
npm run db:studio       # Open Drizzle Studio (dev database)
npm run db:studio:runtime  # Open Drizzle Studio (runtime database)
npm run db:clean:dev    # Reset dev database
npm run db:clean:runtime  # Reset runtime database (~/Library/Application Support/mains/)
npm run db:clean:all    # Reset both databases

# Tests & types
npm test                # vitest run (auto-rebuilds better-sqlite3 first)
npm run test:watch      # vitest in watch mode
npm run test:coverage   # vitest with coverage
npm run typecheck       # tsc --noEmit across main, preload, and renderer tsconfigs

# Run a single test file or pattern
npx vitest run path/to/file.test.ts
npx vitest run -t "describes substring"

# Linting
npm run lint            # Run ESLint on src/
npm run lint:fix        # Run ESLint with auto-fix

# Build & Package
npm run package         # Package app for current platform
npm run make            # Create distributable
npm run publish         # Publish via electron-forge

# Codex app-server protocol
npm run codex:protocol:generate  # Regenerate the typed codex app-server protocol
npm run codex:protocol:smoke     # Smoke-test the generated protocol

# Maintenance
npm run clean           # Remove build artifacts (.vite, dist, out, caches)
npm run reset           # Rebuild better-sqlite3 + reset dev database
npm run hard-reset      # Full reset (reset + nuke node_modules + reinstall)
npm run licenses:generate  # Regenerate THIRD-PARTY-NOTICES.txt
```

The standalone Node application, CLI, packaging, and server release checks live
in `../server`. Keep server-only composition code out of this Electron app.

For a second development backend, set `MAINS_DEV_USER_DATA` to an absolute
disposable directory before `npm start`. Unpackaged Electron then isolates both
Chromium state and `mains.db` there, before acquiring its instance/database locks.
For a packaged app, launch its executable with `--user-data-dir=/absolute/path`
to select an isolated profile before those same locks. Without an explicit path,
unpackaged Electron uses its own `mains-dev` profile (with `.data/mains.db`) and the
packaged app keeps the canonical `mains` profile, so their Bridge identities, files
and instance locks never collide.
Do not redirect HOME or use the installed app's profile for replica tests. Bridge
starts after Bridge sign-in and key approval, or with an explicit
`<userData>/bridge/dev.json` / `MAINS_BRIDGE_CONFIG`;
see `../bridge/README.md` for the two-backend demo and acceptance commands.

Local renderer previews and test fixtures must use their own Vite `cacheDir`
inside an ignored disposable directory. Never share the app's dependency cache:
another Vite server can replace its prebundles and break later dynamic imports.

Tests require `better-sqlite3` to be rebuilt against the local Node ABI — the `test*` scripts handle this automatically, but running `vitest` directly will fail if you skip that step (use `npm rebuild better-sqlite3` first). Desktop-adapter tests live next to the file under test; backend tests and shared fixtures/factories live in `../../packages/backend`.

## Architecture Overview

Mains is an Electron 45 desktop app (React 19 renderer, SQLite + Drizzle ORM). CommonJS package with ESM Vite configs (`.mjs`). Tagged releases ship on **macOS** (Apple Silicon and Intel). **Windows x64** is a beta target with a manual build workflow and a package smoke test. Lens, Dock icon customization and file-handler discovery remain macOS-only. Workspace Open With supports macOS apps and Windows File Explorer, PowerShell and detected editors. Windows 11 22H2+ translucent sidebars use native Acrylic with Window Controls Overlay. Windows uses PowerShell and manual installer upgrades. [Windows beta build and acceptance](docs/design/windows-x64-beta.md)

### Process Boundaries

**Main Process** (`src/main/`)
- Entry point: `src/main/index.ts` — initializes database, registers IPC handlers, registers the BrowserWindow event sink, creates the window
- Database client: `../../packages/backend/src/db/client.ts` — singleton with better-sqlite3, Drizzle ORM; runs migrations + seeds at init
- Backend: `../../packages/backend/` — Electron-free database, domains, provider runtimes, IPC/WebSocket transport, and serve lifecycle
- Desktop adapters: `src/main/modules/` — Electron-only browser, dialogs, protocols, notifications, updates, capture, and remote-host integrations
- IPC plumbing: `../../packages/backend/src/ipc-kit/` — see **IPC Transport** below

**Preload** (`src/preload/index.ts`)
- Exposes `window.api` object with typed IPC methods
- Namespaced by domain: `api.account`, `api.app`, `api.appSettings`, `api.automations`, `api.bridge`, `api.browser`, `api.connections`, `api.dictation`, `api.documents`, `api.entities`, `api.fileExplorer`, `api.gitFlow`, `api.imageProxy`, `api.issues`, `api.localBackend`, `api.platform`, `api.projects`, `api.providers`, `api.pullRequests`, `api.pulse`, `api.remoteBackends`, `api.runs`, `api.runArtifacts`, `api.runContext`, `api.runTurns`, `api.shell`, `api.space`, `api.ssh`, `api.stats`, `api.sync`, `api.terminal`, `api.toolCalls`, `api.updates`, `api.workspace`
- The `workspace` namespace is an aggregate — it covers workspace lifecycle and diffs. Connection credentials/states are folded into `api.connections`.
- **There is no `api.git`.** The `git` module is main-process-internal (see **Git Module**); renderer git effects go through `api.workspace.*`, `api.gitFlow.*`, and `projects:listBranches`.
- After modifying preload, restart dev server to pick up changes
- Loaded backend/provider adapters also require a main-process restart (`rs` in the running Forge terminal); a renderer refresh does not replace them.

**Renderer** (`src/renderer/`)
- React app with Redux Toolkit, React Router (HashRouter), `@/` alias → `src/renderer/`
- Routes: `/` (default route), `/code[/:workspaceId]` (unified agent workspace — all providers), `/settings` (including Mains Connect remote control), `/plugins`, `/pulse`, `/bridge` (account sync), `/tasks` (issue + pull-request inbox). Legacy `/relay` redirects to Settings › Mains Connect.
- `/code` hosts every agent provider. The composer lists compatible Space profiles beside their models. Sidebar chats and workspace tabs span providers within the selected mode. [Provider IDs](../../packages/contracts/src/provider-ids.ts)
- The effective workspace mode (`developer`, `work`, `chat` — see `@mains/contracts/modes`) selects the UI shape via `src/renderer/lib/mode-config.ts` (`MODE_CONFIGS`, read through `useModeConfig`). This includes the `/` redirect and capability flags such as `showGitActions`, `showSessionPanel`, and `showTerminal`. Code shows workspace tools and run sources in the Session panel. The Running servers list is available across the app in Code mode and opens the owning terminal. Work shows deliverables in the conversation. Chat keeps a read-only conversation surface. The agent-side half of a mode is the **mode harness** (`src/shared/mode-harness.ts`, see Provider Adapters).
- Route table lives in `src/renderer/components/layout/main/main-routes.tsx`; page components in `src/renderer/routes/`

### IPC Transport (`../../packages/backend/src/ipc-kit/`, `@mains/contracts`)

The wire-level pieces — the channel map, the WS protocol, `ServiceResponse`, provider ids, modes, effort levels, run settings — live in the shared `@mains/contracts` package (`packages/contracts/src`, plain TS source linked via `file:`); `src/shared` keeps re-export shims at the old paths, so existing imports still resolve. New code imports from `@mains/contracts/...`.

The IPC layer is transport-agnostic so the same handlers can serve a local renderer *or* a remote client:

- `ipc-main.ts` — drop-in shim for Electron's `ipcMain` used by every `*.ipc.ts`. Each registration is also recorded in the handler registry. Import `ipcMain` from here, not from `electron`.
- `handler-registry.ts` — channel → handler map, keyed by `"domain:action"`. Handlers keep the `(ctx, ...args)` shape; `ctx` is the Electron `IpcMainInvokeEvent` locally or a synthetic `{ clientId }` over WebSocket. Handlers that genuinely need the Electron event (terminal streaming via `event.sender`) stay on raw `ipcMain` and are not registered.
- `handle.ts` — the wrapper at the IPC seam: resolved value → `ok(data)`, throw → log + `fail(message)`. Every `*.ipc.ts` handler uses it except the handful needing the invoke context (native dialog, terminal streaming, imageProxy signing, localBackend).
- `event-bus.ts` — the single outbound path for main → client events (`emit`), Electron-free. Sinks: `browser-window-sink.ts` (local renderer) and `websocket-sink.ts` (remote clients).
- `ws-server.ts` / `ws-server-host.ts` / `ws-auth.ts` — WebSocket router + in-process host + token auth; wire format in `@mains/contracts/ws-protocol`.

See the [remote access lifecycle](docs/design/remote-access-lifecycle.md) for host exposure and browser login. The [pairing and authentication lifecycle](docs/design/pairing-auth-lifecycle.md) covers device credentials.

### Module Architecture (`../../packages/backend/src/modules/`)

Each domain module follows a layered pattern (see `../../packages/backend/src/modules/account/` as reference):

| File | Role |
|------|------|
| `{name}.ipc.ts` | `registerXxxIpc()` / `unregisterXxxIpc()` using the `ipcMain` shim + `handle()` — calls `xxxService` directly |
| `{name}.service.ts` | Object literal with business logic, uses `this` for sibling calls. **Throw-style**: returns plain `T` / `T \| null` and throws on failure. |
| `{name}.repo.ts` | Object literal, calls `getDb()` per method, Drizzle queries. **Module-internal** — never exported from the barrel. |
| `{name}.dto.ts` | Types via `typeof table.$inferSelect`, formatter functions |
| `{name}.validation.ts` | Hand-rolled allowlist validation (no zod/yup) |
| `index.ts` | Barrel exports (service + dto + selected named functions; never the repo) |

**Critical**: All layers are **plain object literals**, never classes. No DI — repos call `getDb()` inline.

**Throw-style, not envelopes.** Services do *not* return `ServiceResponse`. They return plain values and throw; the `ok()`/`fail()` envelope is constructed once at the IPC seam by `handle()`. The **absence rule**: single-item *reads* return `T | null` (absence is a legitimate state); *mutations* whose target is missing throw (`"Workspace not found"`). Error messages travel to the renderer as-is — write messages users can read.

**No controller layer.** Earlier versions had a `{name}.controller.ts` between `ipc.ts` and `service.ts`. It was a pure pass-through and has been removed. Argument unpacking (e.g. `{ id, payload }` → two args) lives at the `ipc.ts` call site.

**Cross-module access** goes through service methods or named barrel functions (`recordWorkspaceDiff`, `getConnectionWithSecrets`) — never another module's repo.

Shared backend domains: `account`, `appSettings`, `automations`, `backend`, `bridge`, `collections`, `connections`, `entities`, `fileExplorer`, `git`, `gitFlow`, `imageProxy`, `projects`, `providers`, `pullRequests`, `pulse`, `runs`, `search`, `space`, `stats`, `sync`, `tailscale`, `terminal`, `tools`, `workspace`. Desktop-only adapters and integrations remain under `src/main/modules/`: `appshots`, `browser`, `dictation`, `keyboardShortcuts`, `localBackend`, `mcpApps`, `remoteBackends`, `ssh`, and `updates`, plus the native halves of split domains.

Not every domain has all six files. Domains that own no tables skip `repo`/`dto`, and `git` / `tailscale` have no `ipc.ts` at all. When adding a domain, match a sibling with similar responsibilities rather than blindly copying `account/`; keep native host adapters out of the backend package.

**Aggregate modules** — one folder owns several tables (details in CONTEXT.md):
- `workspace` → `workspaces`, `workspace_diffs`
- `connections` → `connections`, `connection_tokens`, `connection_states`

### IPC Convention

Channel format: `"domain:action"` (e.g. `"entities:getAll"`). All channels are defined once in `@mains/contracts/channels` as a typed map (`CHANNELS.entities.getAll`). Main, preload, and renderer all import and reference values from that map — never type the channel string literally. Adding a channel = one edit; renaming = one edit; typo = compile-time error.

Sites that reference the registry:

1. `src/preload/index.ts` — `ipcRenderer.invoke(CHANNELS.entities.getAll, ...)`
2. `../../packages/backend/src/modules/{name}/{name}.ipc.ts` — `ipcMain.handle(CHANNELS.entities.getAll, ...)`
3. `src/renderer/lib/redux/api/{name}Api.ts` — `{ handler: CHANNELS.entities.getAll }`

Channel namespaces: `account`, `app`, `appSettings`, `automations`, `backend`, `bridge`, `browser`, `connections`, `dictation`, `documents`, `entities`, `fileExplorer`, `gitFlow`, `imageProxy`, `issues`, `localBackend`, `projects`, `providers`, `pullRequests`, `pulse`, `remoteBackends`, `runArtifacts`, `runContext`, `runToolCalls`, `runTurns`, `runs`, `search`, `shell`, `space`, `ssh`, `stats`, `sync`, `terminal`, `toolCalls`, `updates`, `workspace`.

All IPC responses use the `ServiceResponse<T>` envelope: `{ success: true, data }` or `{ success: false, error }`, built by `ok()` / `fail()` from `@mains/contracts/service-response`. The renderer unwraps it exactly once, in `ipcBaseQuery` — never in `transformResponse`.

### Data Flow

1. **IPC Communication**: Renderer calls `window.api.namespace.method()` → Preload invokes IPC → handler registry → Main handles
2. **Module Flow**: IPC handler (`handle()`) → Service (throws) → Repository → Database
3. **Redux Integration**: `src/renderer/lib/redux/api/baseApi.ts` wraps IPC in RTK Query with custom `ipcBaseQuery` (no HTTP)
4. **State Management**: RTK Query for server state, Redux slices for UI state (`appSettingsSlice`, `backendsSlice`, `workspaceSlice`)

### Database Schema (`../../packages/backend/src/db/schema.ts`)

Conventions:
- Text primary keys (UUIDs or string literals), timestamps as `integer("col", { mode: "timestamp" })` with `default(sql\`(unixepoch())\`)`
- Snake_case SQL columns, camelCase TypeScript — Drizzle handles mapping
- Booleans: `integer("col", { mode: "boolean" })`, enums: `text("col", { enum: [...] })`
- Updates must manually set `updatedAt: sql\`(unixepoch())\``
- Index naming: `idx_{table}_{col}`, unique: `uniq_{table}_{desc}`
- JSON columns use `check()` constraints: `json_valid(col) OR col IS NULL`

Core tables:
- `accounts` — User profiles (display name, email, bio, avatar)
- `appSettings` — App-level config (activeSpaceId, notifyOnRunComplete, seedVersion)
- `providers` — Agent runtimes keyed by the canonical IDs from `@mains/contracts/provider-ids`
- `projects` — Groups workspaces by shared remote origin (rootPath, workspacesPath, defaultBranch, scripts)
- `workspaces` — Local repos with status tracking (backlog → todo → in_progress → in_review → done → canceled → duplicate)
- `entities` — Unified canonical content,
- `issues` — Domain-specific view on entities
- `issueStatuses` — Mains' own issue statuses, each `open` or `closed`; `issues.state` keeps the provider's raw state name, `issues.statusId` the mapped status the inbox filters on (see CONTEXT.md "issue status")
- `issueStatusMappings` / `syncCursors` — owned by `sync`: the user's provider-state → status overrides, and each incremental fetcher's last sync per resource
- `connections` / `connectionTokens` / `connectionResources` / `connectionStates` — External service connections, encrypted token blobs, linked resources, integration state
- `spaces` — User-defined UI/prompt configurations. `providerId` and `mode` drive `/code`. Claude Code and Codex support all three modes. Cursor, OpenCode, Antigravity and Pi support Code (`developer`). [Provider mode contract](../../packages/contracts/src/modes.ts)
- `runs` / `runTurns` / `runContext` / `runArtifacts` — Agent run flow with session resumption via `sessionId` and turn tracking
- `runTurnChanges` — What each turn did to the working tree: the turn's patch (binary hunks included), per-file stats, and `undoneAt`
- `toolCalls` — Tool invocation tracking with nested calls (`parentToolCallId`). There is no `tools` table — the registry is in-code.
- `automations` / `automationRuns` — Scheduled/triggered automation definitions and their execution records
- `pulses` — Scheduled automation definitions backing the `/pulse` route; each carries a `mode` (fixed at creation) and targets a workspace (developer) or an optional collection (work/chat)
- `workspaceDiffs` — Git diffs captured per workspace/run (base ref, diff text, files, stats)

### Key Subsystems

**Sync System** (`../../packages/backend/src/modules/sync/`)
- `sync.service.ts` — Orchestrates fetching from all connections
- `connections/` — Provider-specific fetchers (GitHub, GitLab, Linear, Jira, Asana, Trello, Sentry), each with tests
- Produces `EntityInput[]` which gets persisted to the `entities` table
- Issue fetchers are **incremental**: `sync_cursors` holds each resource's last sync, the next run asks only for changes (closed issues included) and pages up to 1000 items; they throw rather than return `[]` on failure (see CONTEXT.md "sync cursor"). Manual sync lives in the Tasks sidebar

**Workspace System** (`../../packages/backend/src/modules/workspace/`)
- Aggregate module: workspaces and diffs under one 6-file layout and one `workspace:*` channel namespace
- **Workspace intake**: `workspace:createFromSource` turns a repo into a project + workspace pair. Project creation (`folder`, `clone`, `init`) uses the checkout in place. Only explicit `worktree` and `chat-worktree` requests create an isolated checkout for an existing project. All five paths share workspace registration and initial diff capture. Never re-inline this at call sites.
- **Workspace git operations**: `workspace:createBranch`, `workspace:renameBranch`, `workspace:switchBranch`, `workspace:discardPaths`, `workspace:listGitStates` (+ the `workspace:gitStateChanged` watcher event). The current branch is read live from git; its only persisted form is `metadata.lastBranch`, a last-known hint that Bridge replicas show for other devices' checkouts and that this device never reads back.
- **Branch model**: `projects.defaultBranch` = repository integration branch; `workspaces.baseBranch` = that workspace's PR target (repointed at the parent branch by `workspace:createBranch`); the checked-out branch lives only in git.
- Cross-module writers use the named barrel functions `recordWorkspaceDiff` and `clearWorkspaceDiff`.

**Runs System** (`../../packages/backend/src/modules/runs/`)
- Runs track agent sessions with turns, context, artifacts, and tool calls
- `run-session.ts` / `run-session-registry.ts` own the live session lifecycle and event persistence
- Tool approval broker (`user-input-broker.ts`) bridges main↔renderer for interactive tool approvals
- **Codex permissions**: Native profiles are project-scoped and selected through `permissionProfile` in conversation settings. The shared acquisition path rereads managed requirements and sends `permissions` without legacy `sandbox` overrides; Chat stays read-only. `providers:getCodexPermissions` exposes only a safe catalog to desktop/web/phone. Native queue migration is designed in `docs/design/codex-native-queue.md`; delivery still uses the existing local queue.
- **MCP forms**: Codex routes `form`, `openai/form` and legacy `openaiForm` field requests through `kind: "elicitation"`. `@mains/contracts/mcp-elicitation` owns the flat schema model, input conversion and validation shared by desktop, mobile and the provider response seam. Defaults, titled single/multiple choices and primitive constraints are supported; unsupported fields block submission. Answers travel as JSON in the existing `answer` string, and `approved: false, answer: "cancel"` distinguishes cancellation. Forms with fields always request fresh input; session approval caching applies only to empty confirmations. Form state is scoped to request identity and pending requests stay in memory.
- **Approval notifications**: the broker's OS notification can answer on its own — Allow/Deny for a tool permission, option buttons for a single-choice question, inline reply for an open one (`approval-notification.ts`, pure; `run-notifications.ts`, Electron). Plan review, forms, multi-select and secrets stay click-to-open. Every settlement closes the notification. A click opens the run through a window request (see Menu Bar)
- Runs support session resumption and continuation via `sessionId`
- Every run snapshots its execution mode (`runs.mode`) at start; `resolveRunMode` + the mode-harness composition in `runs.service` decide the prompt delta, tool policy, and config snapshot a run carries — resume and fork re-derive from the row, so a run keeps its harness even if the space's mode changes
- Run archiving: `runs:archive` / `runs:listArchived` / `runs:unarchive`, surfaced in Settings → Archive alongside archived workspaces. The service keeps the provider-side session in sync via the adapter's optional `archiveSession` / `unarchiveSession` (Codex threads are archived/unarchived on the app server)
- **Turn changes**: `RunSession` snapshots the working tree (`gitService.snapshotWorkingTree`) at each turn boundary and stores the turn's patch in `run_turn_changes`; the summary rides on `RunTurnResponse.changes`, `runTurns:getChangesDiff` loads the patch for Review, `runTurns:undoChanges` reverse-applies it. Rendered by `turn-changes-card.tsx`, gated by the mode flag `showTurnChanges`. See CONTEXT.md "turn changes"

**Menu Bar & Dock** (`src/main/status/`)
- Not a domain module: app shell like `windows/`. Two surfaces over one **status feed** (`status-feed.ts`): an event-bus sink (`runs:statusChanged`, approval request/resolved, `updates:status` — no call site knows it exists) plus a 60s heartbeat for what nothing announces; it runs only while subscribed. `status-actions.ts` is what their items do
- Menu bar icon (`tray.ts`, setting `showMenuBarIcon`): running-run count as title, a badged icon while a request waits (`drawBadge` on the template bitmap). Its menu is built fresh on every open: Needs you (answered with the same `describeApprovalNotification` / `responseFromNotification` as the notification), Running (Open / Stop), Recently finished, next pulse, remote access, New Chat, Lens capture, Prevent Sleep, update
- Dock menu (`dock.ts`, always on for the GUI app): Needs you, Running, Recent Workspaces, New Chat — re-set on every status change, since macOS reads it ahead of time. Section titles are greyed rows (the Dock skips header items); no Show / Quit (macOS adds its own)
- Both layouts are pure functions in `status-menus.ts` (`buildTrayMenu`, `buildDockMenu`). Settings the menu bar writes are announced on `appSettings:changed`
- **Window requests** (`windows/window-requests.ts`, `shared/window-request.ts`): how the menu bar, the Dock menu and notifications drive the window — `openRun` / `openWorkspace` / `newChat` / `navigate` / `installUpdate`. `requestWindow` re-opens the window, parks the request and pings `app:windowRequest`; the renderer's `useWindowRequests` collects it over local-only `app:consumeWindowRequest` (never on WS), so it survives a window that had to be re-created. Runs open via `useJumpToRun`, shared with the background-run dock

**Native theme** (`src/main/windows/theme-source.ts`)
- The renderer's theme preference (`use-dark-mode.ts`) only styles our content; AppKit-drawn chrome — vibrancy behind transparent surfaces, menus (tray included), dialogs — follows `nativeTheme.themeSource`. The renderer hands its preference over `app:setThemeSource` (local only); main saves it to `userData/theme-source.json` and re-applies it before the splash on the next launch
- `themeSource` also drives the renderer's `prefers-color-scheme`, which `use-dark-mode` reads only for "system" — exactly when main leaves it tracking the OS

**Window crash recovery** (`src/main/windows/crash-recovery.ts`)
- A crashed main-window renderer reloads on its own (Cmd+R is disabled, so there is no other way back); 3 crashes within a minute stop that and ask Reload / Quit. A hung renderer (`unresponsive`) gets a Wait / Reload prompt that closes itself on `responsive`; Reload kills the renderer (`forcefullyCrashRenderer`) so the reload gets a fresh process. Quitting and clean exits are ignored. Other helper processes (GPU, utilities) are logged via `child-process-gone`

**Projects System** (`../../packages/backend/src/modules/projects/`)
- Groups workspaces by shared git remote origin
- Tracks rootPath, workspacesPath (worktree dir), branches, scripts (setup, run, archive) and the owner-local `waitForSetup` preference. A new Code worktree runs setup alongside the agent by default. Opting into **Wait for setup** requires a successful script before the first send or voice start.
- `findByRemoteOrigin`, `findOrCreate`, archive, and `listBranchNames`

**Provider Adapters** (`../../packages/backend/src/modules/providers/adapters/`)
- `WorkRunAdapter` gives provider SDKs and CLI drivers a common execution interface and typed events (`log`, `tool_call`, `command`, `artifact`, `status`, `plan_update`). Providers can implement `archiveSession` and `unarchiveSession` for persisted native sessions.
- `adapter.factory.ts` — creates the correct driver by provider id
- `claude.driver.ts` — Claude Code via `@anthropic-ai/claude-agent-sdk`
- `codex.driver.ts` — OpenAI Codex CLI, decomposed into `codex-app-server.client.ts` (process/transport), `codex-session-acquisition.ts` (create/resume/fork/review), `codex-turn-input.ts` (shared native turn input), `codex-run-coordinator.ts` (live run state, steering, routing, finalization), `codex-capabilities.ts` (models/accounts/skills/plugins), `codex-event-mapper.ts` (notification → event projection), `codex-request-broker.ts` (server-request policy), plus the generated `codex-app-server-protocol/`
- Codex runtime statuses (verification, response buffering, automatic safety review and hooks) project through `codex-runtime-status.ts` into stable transcript rows. They never finish a run by themselves. Live patch revisions replace pending approval evidence and rotate its decision token; stale clients cannot approve an older diff. `skills/changed` refreshes provider-scoped skill lists over local and remote transports.
- Codex app-server bindings target CLI 0.180.0. The minimum supported CLI is 0.153.0. Set `CODEX_BINARY` to the target CLI when running `codex:protocol:generate` and `codex:protocol:smoke`. Keep the generated manifest, `CODEX_APP_SERVER_PROTOCOL_VERSION` and CI matrix in sync.
- `humanCommand` requests require a fresh one-call human decision via the shared approval broker. `availableDecisions` constrains native responses. The existing `suppressAlwaysAllowRule` restriction covers desktop, web and mobile, including backend validation of session grants.
- `codex-realtime.ts` — experimental native voice through `thread/realtime/start|stop`, v3 WebRTC and app-server authentication. Voice can open a new conversation: the dedicated `runs:createRealtimeConversation` seam validates and stores an idle run without a prompt, then voice preparation starts and persists an empty native thread, or resumes an existing one. The coordinator keeps voice ownership across server-created work turns; each delegation gets a fresh `RunSession` with existing approval/tool routing. Voice preparation never starts a text turn or changes a tracked goal. The first completed user speech supplies the empty conversation's goal.
- `voice-task-coordinator.ts` (runs module) — live voice delegates substantial work to separate visible chats through session-scoped `mains_voice` MCP tools (start/list/read/wait/send/stop/end). Existing run services execute workers with inherited workspace, settings and permissions. Task links and prompt attribution use existing artifact/context metadata; no migration. Same-task follow-ups steer running work or continue idle work. Status notifications use the native v3 `session.context.append` format (UTF-8 chunks of at most 500 bytes) for quiet context or spoken verified results; closing voice removes its listener/timers/bridge and leaves workers running. `voice-task-card.tsx` opens the actual worker chat; scoped `runs:updated` notifications add background-created workspace tabs without stealing selection. Only the session-local coordination bridge is pre-approved; workers and other MCP tools retain their own permission policies.
- `cursor.driver.ts` — Cursor agent via `@cursor/sdk`
- `opencode/opencode.driver.ts` and `antigravity/antigravity.driver.ts` — OpenCode and Antigravity CLI drivers
- `pi/pi.driver.ts` — Pi Code sessions over JSONL RPC with a Mains approval extension
- `fake.driver.ts` — in-memory driver used by tests
- `work-run-core.ts` — shared run loop / event plumbing used by every driver
- `adapter.shared.ts` — common helpers used by every driver
- `mains-mcp-server.ts`, `mains-tools.core.ts`, `mains-tools.schemas.ts`, `mains-tools.registry.ts` — in-process MCP server and the **mains tools** (including `RegisterDeliverable`, `ReadChat`, `RegisterApp` and the Code-only `WaitForWorkspaceSetup`). Handler logic lives once in core, the Zod schema once in schemas, assembly once in the registry with `providers` and `modes` allowlists (`RegisterDeliverable` is available in Code and Work, and a separate voice scope exposes Codex coordination tools in all modes). Git is not among them: commits and PRs are the user's job through the git-actions panel, or the agent's through the shell. Never hand-write a tool definition inside a driver.
- **Mode harness** (`src/shared/mode-harness.ts`) — per-mode prompt delta, tool policy, and per-provider config defaults/overrides, resolved once per run in `runs.service` (never inside a driver, never via the cached `AdapterConfig`). Drivers receive the resolved values on the per-run request (`extraInstructions`, `toolPolicy`, `configSnapshot`) and apply them natively: claude appends to the `claude_code` system-prompt preset + allow/disallow lists, codex sends `developerInstructions` + sandbox override (chat = `read-only`) + `personality` (work/chat = `friendly`) + `planMode`/`goalMode` pinned off (plan in work/chat, goal in chat — on create, resume, and fork), cursor prefixes the prompt + agent mode (chat = `ask`). Continue/fork re-derive the harness from the run row's `mode` snapshot.
- Hook system for pre/post tool execution and subagent coordination; pre-approved tool list (Bash, Read, Glob, Grep, …) with interactive approval for others

**Git Module** (`../../packages/backend/src/modules/git/`)
- **Main-process-internal**: no IPC channels, no preload namespace, no renderer caller. Do not re-add a `git:*` namespace.
- Git operations via `simple-git`: status, log, diff, branches, remotes, worktree create/remove, clone/init/import
- Throw-style pilot: methods return plain values and throw
- `captureDiffSnapshot(rootPath, baseRef)` is the single diff-capture operation (unified diff + synthetic untracked hunks + untracked-aware shortstat, all-or-throw). Do not hand-compose diffs elsewhere.
- `git-snapshot.ts` handles snapshot plumbing (including non-ASCII paths)
- Semantics-bearing methods are tested against real temporary git repos, not a mocked `simple-git`

**Git Flow Module** (`../../packages/backend/src/modules/gitFlow/`)
- Deterministic commit / push / pull / PR orchestration for the UI git-actions panel: `getStatus`, `getBranchDiff` / `listCommits` / `getCommitDiff` (Review's Branch and Commits views, read live and never stored), `generateCommitMessage`, `generatePrBody`, `commit`, `push`, `pull`, `createPr`, `publish`, `getPublishPreflight`
- The only home for that git work — there is no agent-facing commit/PR tool
- Stages with `simple-git`, generates messages via a one-shot headless `adapter.generateText` call, creates PRs with `gh`
- Renderer side: `features/workspace/components/session-panel/git-actions/` — one component per row (Files / Changes / branch / commit / pull / PR / publish). Files opens the shared workspace explorer. Git rows own their form state, with no form for Pull. `useGitActionsPanel` holds only what several rows share: the status query + `refreshStatus`, the accordion, and the single `pending` action. Publish replaces PR when the repo has no remote. See CONTEXT.md for the rules.

**Remote Backend** (`src/main/modules/localBackend/`, `ssh/`, `remoteBackends/`; shared `../../packages/backend/src/modules/tailscale/` and `backend/`)
- `localBackend` — turns the running desktop app into a backend other clients can drive (phone browser, LAN device, another mains over SSH), via an in-process WS host on a fixed port over the same handler registry + DB. Two access paths: network bind (token-gated) and Tailscale HTTPS.
- `tailscale` — wraps the `tailscale` CLI (`tailscale serve`) to expose an HTTPS MagicDNS URL; no DB tables
- `ssh` — local `ssh` client forwards a loopback port to a remote `mains serve`, so the renderer connects to `ws://127.0.0.1:<port>` with all traffic tunneled
- `remoteBackends` — pairing tokens encrypted at rest via Electron `safeStorage`, stored under userData (never in renderer localStorage)
- Renderer state lives in `backendsSlice`. [Backend switching lifecycle](docs/design/backend-switch-lifecycle.md)

**Terminal Module** (`../../packages/backend/src/modules/terminal/`)
- Pseudoterminal emulation via `node-pty`
- IPC channels: `terminal:create`, `terminal:write`, `terminal:resize`, `terminal:destroy`
- Streams output to renderer via `terminal:data` (hand-written handlers — these need the Electron `event.sender`)

**File Explorer Module** (`../../packages/backend/src/modules/fileExplorer/`; native Save As adapter in `src/main/modules/fileExplorer/`)
- Secure filesystem operations within workspace boundaries
- Path traversal prevention, symlink escape detection, file size limits (2MB), binary detection
- `fileExplorer:writeFileText` backs auto-save in the code viewer: overwrites an existing regular file only (no creation), same 2MB cap as reads, optional `expectedMtimeMs` optimistic-concurrency guard ("File changed on disk") so a stale editor buffer can't clobber agent writes

**Assistants** (`../../packages/backend/src/modules/assistants/`; `/assistants`)
- The desktop creation form collects name and avatar, with team, provider, model and effort visible in the form. Its reserved welcome conversation guides the user through profile setup. Accepted answers, at most one follow-up and a reviewable profile draft persist in the welcome record. Draft generation uses the pinned model and effort in isolation. Saving commits description and instructions together, then unlocks the same conversation for real tasks. Legacy creation callers and stored welcomes retain the first-task flow.
- Local-backend assistants pin Space/provider/model/effort at creation; runs carry `assistantId`. Team memory and durable assignment delivery are independent of the active rail Space. See `docs/design/assistants-v1.md` and CONTEXT.md.
- `/assistants` uses the shared sidebar for assistant identities in collapsible team groups. The desktop labels this feature Mates. Like Atlas, the sidebar has a title above the primary action. New mate sits on the left and a search icon on the right expands leftward to filter assistant names and responsibilities. The Mates header uses the same pane controls as Atlas and Playbooks. New offers only Mates and Browser. The first Mate fills the main pane, and additional chats and browser tabs can be reordered, minimized, restored or closed. In split view, the last open Mate chat can be minimized. Closing the primary Mate is available when another Mate chat is open, and promotes that chat. Each chat centers the avatar above the name in its header. Hover or keyboard focus reveals a right chevron. The header identity and the sidebar avatar open Mate details in the chat area. Details slide down and scroll without a visible scrollbar. The centered welcome avatar is decorative. Closing details or pressing Escape returns focus to the header and keeps the mounted conversation and draft. The Chats tab lists the 100 most recently active conversations with titles and relative activity. Selecting a chat or choosing New chat returns to the conversation. The main pane reuses `WorkspaceEvents`, `WorkspaceInput`, `useRunHistory` and stream reconciliation. Its assistant appearance wraps reply prose in slightly lighter bubbles, reveals the response footer on hover/keyboard focus (always available on touch), and uses a compact growing composer with uploads above and no model/focus-hint labels. Single-line drafts keep upload/send beside the text; multiline drafts place those controls below. Workspace edit/review cards stay hidden on this surface. Each pane can display Overview, Tools, Chats, Memory, Assignments or Routines. Details leave adjacent previews open. Reuse the chat renderer and keep the conversation as the primary view. The selected conversation and legacy conversation IDs persist in the `assistants` Redux slice by backend/account/assistant; removing the tab presentation never archives or deletes chats.
- Runs with `assistantId` appear only under their assistant, including repository-backed Developer runs. Workspace lists exclude them before pagination, while retaining workspace ownership for execution and lifecycle operations. The renderer also filters stale lists/pushes and removes legacy saved workspace tabs without archiving their chats. Old local Code run links redirect to the owning assistant conversation. Ordinary source chats that delegated work remain in their project/workspace.
- Mode and workspace belong to a conversation/assignment, not its assistant identity. New standalone assistant chats, welcome answers and manually assigned tasks always start in Work with a managed per-run directory. There is no repository picker on the assistant surface; legacy persisted repo draft preferences are ignored and no longer saved. Code callers inherit their persisted workspace, or supply an explicit validated task execution through the backend API. Existing conversations and already accepted welcomes retain their execution snapshots on resume, fork and delivery checks; removing the picker never retargets accepted work. Legacy `assistants.mode/workspace_id` remain for migration compatibility only.
- Creation occupies the main content pane with the sidebar available. Its centered header tab shares the profile tab surface and previews the draft name and avatar. The close action appears on hover or keyboard focus and stays visible on touch. Closing returns to the selected conversation. It uses desktop Label/Input/Textarea/Select/ModelSelectDropdown/Button controls. The avatar picker groups silhouettes into Mosaic, Badge and Felt, with a scrollable shape row for each family and eight shared palette colors. Mosaic tiles scale across avatar sizes and use the shared SquareCell pulse for activity. Badge and Felt use a light pulse across the surface. All families share eye blinks and pointer tracking. Working assistants retain their character, with activity projected in the overview. Offscreen and hidden avatars pause, and reduced motion stays static. Legacy circle, square and cross values normalize to sphere, cube and arch on read. Team selection reads the account-scoped overview; New team opens an inline library form using the existing createTeam API, selects the returned team before the overview refresh, and passes its id when creating the assistant. Creation defaults to No team. The user can choose or create a team during setup or in Details. No workspace is required. The model control hides Ultracode orchestration because the assistant pins an ordinary supported effort.
- Ordinary Code and Work composers use the existing `@` menu and Redux `ContextItem` union for user-selected Mates. Work mentions start separate Work runs, and Code mentions inherit their repository workspace. A durable `assistant_mention` context binds the selected identity to the exact accepted prompt id/text and the dispatcher reconciles it into one assignment. Task artifacts show live results in the source transcript. Ordinary Code chats get public task tools. Private memory, history and reporting tools require an assistant identity.
- Details displays the saved team as text. Edit lets users change the assistant’s name, avatar, description, instructions and team with an account-scoped Select. Save commits these changes and any private-note scope updates atomically, advancing note revisions when the assistant changes teams. Later turns read the saved instructions. Shared memories, assignments and chat history retain their identities and original scope. Active conversations, open assignments, unsettled deliveries and generating/starting welcomes block the move. Assignment admission rechecks membership after asynchronous execution validation.
- Automatic assignment requests, follow-ups, statuses and reports are correlated with durable assistant deliveries by run, message id and exact content. Prompt artifacts retain their native content and user-prompt turn boundaries; assistantTaskInput metadata renders the worker’s initial request as a shared glass task card and keeps subsequent automation inside that card’s bounded activity section. History pages project the same metadata for legacy artifacts without rewriting them. Never hide ordinary user messages by matching text prefixes. Source and worker chats may display the same task card; unrelated chats cannot.
- The information panel’s Routines tab creates and manages assistant-bound Pulse schedules using desktop controls, the shared schedule picker and glass-card surfaces. Routines default to Work; an optional repository target at creation selects Developer for scheduled work. Each occurrence enters the durable assistant assignment queue under the frozen profile, with stable scheduled task keys and separate manual keys. An open previous task blocks accumulating another. Editing, pause/resume, Run now, confirmed deletion and opening the last chat are available; ordinary chat/manual assignment forms remain Work-only. Archiving an assistant pauses its routines. Deleting a routine preserves its accepted assignments and chats. Migration 0047 adds local assistant/last-assignment links to Pulse; Bridge never transfers those identity links. The dedicated pulse:createRoutine command prevents old backends from silently creating unbound Pulses.
- Assistant conversations also expose ListAssistantRoutines, ReadAssistantRoutine, CreateAssistantRoutine, UpdateAssistantRoutine and DeleteAssistantRoutine on Claude/Codex in Work and Developer. The persisted run supplies identity/account/execution; only that assistant’s locally owned schedules can be managed. Creation inherits the conversation’s Work/repository execution and uses a conversation-scoped stable request key to deduplicate retries. Updates keep the accepted execution. List/read precedes changes; confirmations use the saved schedule and IANA timezone. An omitted creation timezone uses the owning backend’s zone, which is included in context and list results. Use these Pulse tools instead of provider-native schedulers. Successful changes emit assistants.changed so the existing panel cache refreshes.
- `assistant-work.ts` owns dispatch/recovery/shutdown; native execution and approvals stay in runs/providers. Space/provider/model/effort profiles are immutable in V1; team membership is editable. Delivery checks preserve the original dispatch error and explicit terminal task reports; receipt uncertainty never replays work or erases a reported completion. Native Codex writer conflicts explain that another Codex application holds the session; do not steal that lock or fork a replacement conversation.

**Space System** (`../../packages/backend/src/modules/space/`)
- User-defined profiles with systemPrompt, model, icon, themeConfig, `providerId`, `mode`, sortOrder, archive flag; `mode` is the backend default. `SpaceModePicker` remembers the Home mode locally per backend, independently of the selected Space. A conversation route displays the run’s mode for that visit. `systemPrompt` reaches every run through the mode-harness composition
- Space-level overrides for connections, resources, apps, and tool permissions
- `appSettings.activeSpaceId` follows the selected draft profile, active local chat and successful handoff. New Run prefers the Space, provider, model and effort of the last accepted workspace message on this backend. If unavailable for this mode, it uses the active compatible Space or the first compatible profile. Each existing chat retains its own Space, provider and mode.

**Tools System** (`../../packages/backend/src/modules/tools/`)
- Registry for local and provider-builtin tools; tool call tracking with nested calls (`parentToolCallId`)

**Pull Requests Module** (`../../packages/backend/src/modules/pullRequests/`)
- Live PR inbox behind the `/tasks` screen — no DB tables (PRs are view models, never entities; see CONTEXT.md). Channels: `pullRequests:getAvailability`, `pullRequests:search`, `pullRequests:getDetail`, cursor-paged `pullRequests:getCommits` / `pullRequests:getActivity`, `pullRequests:getDiff` (unified diff, truncated at a file boundary past 300k chars), plus the actions `pullRequests:merge`, `pullRequests:markReady`, `pullRequests:addComment`, `pullRequests:addReviewComment` (new review thread on a diff line), `pullRequests:submitReview` (whole-PR review: comment, approve or request changes), `pullRequests:replyToThread`, `pullRequests:resolveThread`.
- `sources/` holds the per-provider `PrSource` interface (mirrors sync's `ResourceFetcher` pattern): `github.source.ts` runs GraphQL search/detail and the write mutations with the stored connection token via `getConnectionWithSecrets` — no `gh` CLI dependency. GitLab/Bitbucket land as new source files behind `source.factory.ts`.
- Search defaults to the repos selected on the connection (the same set issue sync pulls from, via `getSelectedResources`); with none selected it falls back to a global `involves:@me` search. An explicit `repos` filter overrides the default scope.

**Shared PR view** (`src/renderer/features/pull-requests/`)
- `PullRequestView` takes a provider/repository/number reference, with an optional inbox summary for the initial header. Tasks renders it in its detail drawer; preview renders it in a native `pull-request` tab. Summary, Changes, CI, comments, review threads and merge actions share the same live RTK Query endpoints. Summary includes author metadata, an expandable commit list (SHA/message/author/date), and a provider-filtered activity timeline for comments, reviews and lifecycle events. Commits load on expansion; both lists page backwards through RTK infinite queries and retain cached pages on retry. The CI card shows live/completed durations and provider detail links, with all check-context pages read from the same rollup id. Timers and polling stop in hidden previews.
- `useOpenPullRequest` recognizes supported GitHub PR URLs before browser routing and selects a stable tab identity within the existing preview owner. Mains PR creation opens the returned URL there. Live shell PR creation is announced by `runs:pullRequestCreated`: RunSession recognizes a successful `gh pr create` result paired with its live tool start. The app-scoped `useCreatedPullRequests` adds a background tab to the originating preview owner, and activates it only while that exact chat is visible. Historical messages and duplicate completions never reopen tabs.
- `pr-review-action.tsx` owns the Review button and dialog. It appears on open PRs that the viewer did not write (`viewerDidAuthor` from the detail read), since GitHub refuses a decision on your own PR. Comment and Request changes need a note.
- PR URL parsing and reference identity live in `@mains/contracts/pull-requests`; renderer helpers re-export them.
- PR preview tabs retain comment drafts while hidden; inactive views stop polling and unmount their diff. Detail and diff reads carry the Connection tag so connecting or replacing credentials refreshes failed views.

**Preview tabs** (`src/renderer/features/workspace/components/preview-panel.tsx`)
- Browser pages, pull requests, MCP App instances and actual document files share one right-edge tab strip, resize handle and expansion state. The `+` create action follows the preview tabs and opens a new default browser page. The fixed toggle immediately left of RightPanel shows the selected browser tab or creates a blank page when there are no browser tabs. While previews are visible, the same button becomes `×` and hides them. MCP apps use their existing launchers, and documents open from selected files.
- In Code, New → Terminal opens a separate split pane and PTY in the current workspace. The terminal shortcut toggles the last selected shell. Minimizing or navigating away detaches the view and keeps the process running. Closing the pane stops that terminal instance. Provider sign-in terminals remain temporary and separate.
- `previewSlice` owns session-only descriptors/order/selection by backend+workspace in Code and conversation owner in Work/Chat. Draft tabs move to their created run. Atlas has its own docked preview group. The existing browser width preference is shared across preview types.
- Native browser views/history remain in `browserService`; documents retain per-file renderers; MCP instances retain their own connection and original conversation. Tab selection/hiding does not close another resource. Explicit app close waits for widget-state saving; native browser close honors `beforeunload`.

**Browser Module** (`src/main/modules/browser/`)
- Drives an embedded `WebContentsView` panel inside the Electron window — attach/detach, set bounds, navigate, capture screenshots
- Panel attachment and requested visibility are separate from overlay suppression. `useSuppressBrowserView` acquires a unique `browser:setSuppressed` lease; releasing it cannot reopen a detached panel or override another overlay. Annotation dropdowns leave the live page visible.
- `inspector.script.ts` injects a theme-aware shadow-root editor for multi-element annotations. Clicks toggle selections; Add captures one highlighted viewport with a shared comment and leaves annotation mode active. `browser:navState` streams nav state changes to the renderer

**Dictation Module** (`src/main/modules/dictation/`; `features/workspace/hooks/use-composer-dictation.ts`)
- Apple's on-device `DictationTranscriber`, macOS 26 or later. `isDictationSupported` (`src/shared/dictation.ts`) is the one gate: preload leaves `api.dictation` undefined elsewhere, and `capabilities.dictation` hides the composer button and Settings › General › Dictation. Older macOS, Windows and web show nothing.
- `native/dictation-helper.swift` runs as one process per attempt and reports JSON lines. `stop` on stdin finalizes; killing it or closing stdin releases the microphone. The main-process build compiles it as a universal binary, so building on macOS needs Xcode with the macOS 26 SDK. Forge unpacks it from `app.asar`.
- Local Electron IPC only, accepted from the main window. The microphone is on this Mac even when the selected backend is remote; do not add it to the WebSocket handler registry.
- `dictation-terms.ts` lists developer words that the recognizer should expect. Add a word there when dictation keeps getting it wrong.
- `lib/dictation-controller.ts` owns the one microphone for all composers. The transcript is written into the draft as it arrives; typing, changing chats or starting a voice call closes the microphone and keeps the text. Send waits for the final words.
- A language model downloads on first use (about 40 seconds). The helper reports Apple's progress; the composer announces the language in a toast and the button shows a progress ring until listening starts.
- The first dictation without a chosen language first shows an alert that it follows the system language (`dictation-language-hint.tsx`, remembered as `appSettings.dictationHintSeen`). The microphone stays closed until the user continues.

**Automations Module** (`../../packages/backend/src/modules/automations/`)
- User-defined scheduled / triggered automations (cron-style routines that fan out into runs) plus their run records

**Pulse Module** (`../../packages/backend/src/modules/pulse/`)
- Scheduled prompts that fan out into runs — backs the `/pulse` route (templates, single-timer scheduler, catch-up on start)
- Assistant-bound pulses enqueue ordinary assignments instead of directly creating unowned runs. The Pulse page lists them and routes edits to the assistant’s Routines panel. Routine wall times honor the saved IANA timezone independently of the backend timezone, skip nonexistent spring-forward times and fire daily/weekly at most once on fall-back dates. Existing standalone Pulse scheduling retains its prior device-local behavior.
- Mode-aware: a pulse snapshots its `mode` at creation and passes that mode explicitly at execution. Space selection prefers a matching default and can fall back to a Space of the same account and provider. Developer pulses require a workspace; work/chat pulses run workspace-less (managed execution dir) and may target a collection, whose sources travel into the run. Templates carry a `modes` allowlist (`features/pulse/templates.ts`) — the original corpus is developer-only, work/chat get folder/source-centric sets

**Image Proxy** (`../../packages/backend/src/modules/imageProxy/`; Electron protocol adapter in `src/main/modules/imageProxy/`)
- Custom protocol handler that fetches and serves remote images to the renderer (avoids CSP / mixed-content issues)
- Interactive HTML shares the backend visualization wrapper across hosts. Its sandbox runtime owns variant DOM visibility, theme-aware `.viz-dotted-background`, and the before-fragment `Tweak` bindings. Validated catalogs and commands cross the iframe's existing MessagePort using `@mains/contracts/visualization`. The renderer's `visualization-controls.tsx` supplies variant navigation and settings with the shared Select, Slider, Button, Toggle and Input components. Edits survive variant switches, support reset/original preview, and enter the existing follow-up composer. Retire controls with their iframe connection; never add duplicate iframe controls or grant preload access.
- Pairs with `src/renderer/lib/proxied-image-src.ts` + `local-image-url.ts` and the `useLocalImageUrl` hook — use these instead of `<img src={remoteUrl}>`
- Backs the in-app **document viewer** too (`documents:sign`): Office formats (`.docx/.xlsx/.pptx`) render from bytes behind a shadow root, PDFs render page by page onto canvases via lazily loaded `pdfjs-dist` (`document-viewer/pdf-document.tsx`), markdown renders as React through the shared markdown components. `classifyDocType` (`renderer/lib/document-viewer.ts`) is the one table saying what the viewer can show
- Also backs the `api.documents` namespace (`documents:sign`) for serving local document files
- PPTX, PDF and DOCX share document annotation mode. `document-selection.ts` owns object/text-range/area selection and normalized page geometry; `document-annotations.tsx` owns themed selection chrome. PDF pages retain a virtualized PDF.js text layer alongside each visible canvas; DOCX exposes paragraphs, tables and images, while `presentation-selection.ts` conservatively matches PPTX shape identities. New drafts use `kind: "document"`, and shared validated `documentAnnotations` metadata retains sent context. Legacy presentation drafts/history remain readable. Page captures travel as ordinary image attachments and stay out of the output library; compact thumbnails and theme-aware edit actions are shared across formats.

**Atlas bookmarks** (`../../packages/backend/src/modules/atlas/`; `features/atlas/`)
- Bookmarks are `atlas_items` rows, alongside Pages, documents and images; tags have stable ids in `atlas_tags`, with user/AI provenance and exclusions in `atlas_item_tags`.
- Bookmark URL/description/note columns are shared-contract fields; OG details use `metadata.bookmark`. `bookmark_job` is durable device-local enrichment work and never syncs. The Atlas IPC lifecycle owns its worker.
- Atlas library, Page editing, bookmarks and image creation are available from every Space. `supportsAtlas` limits the Page chat composer to enabled Claude and Codex profiles. Each Page owns its chat selection. New non-file kinds require explicit handling wherever callers previously assumed a non-Page was a file.
- Automatic tagging is configured in Settings › Atlas (`/settings?section=atlas`), is opt-in and uses an independently chosen provider/model. See CONTEXT.md for queue, metadata, tag and Bridge semantics.

**Stats Module** (`../../packages/backend/src/modules/stats/`) — Dashboard statistics and analytics (joins `workspace_diffs` via its own repo)

**Updates Module** (`src/main/modules/updates/`) — Application update checking and management. Self-update only works from `/Applications`: a copy run from the DMG or a translocated zip in Downloads can't replace itself, so `src/main/move-to-applications.ts` offers the move at launch (before the splash; packaged macOS only; "Don't ask again" persists in `userData/move-to-applications.json`). The feed serves only published stable releases: a preview build (`isPrereleaseVersion`) updates to the next stable release, a stable build is never offered a preview, and newer previews are installed by hand from the releases page Settings links to. Every "Restart & Update" goes through `renderer/lib/restart-to-update.ts`, which saves registered drafts first (the menu bar reaches it with the `installUpdate` window request). Main then ignores `beforeunload` vetoes, because the native install waits for every window to close

**Database Seeding** (`../../packages/backend/src/db/seeds/`)
- Not a domain module and has no IPC surface. A versioned, idempotent runner: each `v{N}.ts` exports `run(db)`, the runner tracks `appSettings.seedVersion`, and `db/client.ts` calls `runSeeds(db)` at init. Fixtures live in `../../packages/backend/src/db/data/` (accounts, connectionStates, providers, spaces).

### Configuration

- `drizzle.config.ts` — Drizzle Kit config (dev database: `.data/mains.db`)
- `drizzle.config.runtime.ts` — Runtime database config (`~/Library/Application Support/mains/mains.db`)
- Vite copies migrations to `.vite/build/db/migrations`. Forge keeps the SQL and `meta/_journal.json` in `app.asar` and removes schema snapshots from the staging copy after native rebuilds.
- `forge.config.js`, `vite.{main,preload,renderer}.config.mjs`, `entitlements.plist`

### Frontend Conventions

- **Redux**: RTK Query with custom `ipcBaseQuery`, `baseApi.injectEndpoints()` per domain
- **Redux API files** (`src/renderer/lib/redux/api/`): `accountApi`, `appSettingsApi`, `automationsApi`, `connectionsApi`, `entitiesApi`, `gitFlowApi`, `projectsApi`, `providersApi`, `pullRequestsApi`, `pulseApi`, `runsApi`, `shellApi`, `spaceApi`, `statsApi`, `syncApi`, `toolsApi`, `updatesApi`, `workspaceApi` — all built on `baseApi.ts`. The barrel is `export * from "./xApi"` per file — adding an endpoint is one edit, in the file that owns it; only `baseApi` itself is re-exported explicitly, since its IPC base query is not public. Aggregate APIs use split RTK Query tag types (e.g. `workspaceApi`: `Workspaces`, `WorkspaceDiffs`) so UI sections refresh independently.
- **Redux slices** (`src/renderer/lib/redux/slices/`): `appSettingsSlice`, `backendsSlice`, `workspaceSlice`, `assistantsSlice`
- **Hooks**: `use-kebab-case.ts` filenames, `useCamelCase` export names
- **Components**: `kebab-case.tsx` filenames in feature dirs under `src/renderer/features/{name}/components/`
- **Feature dirs**: `onboarding`, `pulse`, `relay`, `settings`, `stats`, `tasks`, `workspace`
- **Feature internals**: a feature dir holds `components/`, `hooks/`, `lib/`, and `types/`. Non-component logic goes in `lib/` — there is no separate `utils/` (`features/workspace` had both, with no rule telling them apart, and they imported each other). Tests sit next to the file under test.
- **Layering**: `components/ui/` holds feature-agnostic primitives and may NOT import from `@/features/` (ESLint-enforced). `components/layout/` is the app shell — `main/`, `sidebar/`, `split/`, `page-shell`, `resize-handle` — and composing features there is correct. Feature panels do not belong in `layout/`: the session panel (environment, sources, deliverables) and subagent panel live under `features/workspace/components/` and are rendered from `App.tsx`.
- **Shared input UI**: `src/renderer/components/ui/input/` (`input-form`, `rich-input-form`, `permission-mode-dropdown`, `model-select-dropdown`, `fast-mode-button`, `goal-button`, `dictation-button`, `file-upload-dropdown`, `compact-composer-controls`, `send-button`)
- **Select**: `components/ui/select.tsx` supports single selection and `multiple` selection with search, removable selections, an optional `onCreateOption` callback and `maxSelected`. Multiple values are typed arrays; existing single-select callers keep the same API.
- **Routing**: HashRouter — page components in `src/renderer/routes/`
- **Settings Routing**: `/settings?section={id}` — section ids live in `src/renderer/features/settings/settings-sections.tsx`: `general`, `appearance`, `atlas`, `connections`, `backends`, `bridge`, `dashboard`, `archive`, `claude`, `codex`, `codex-plugins`, `cursor`, `notifications`, `schedules`, `security`, `projects`
- **Styling**: Tailwind CSS v4 (PostCSS-based)
- **Colors come from theme tokens, never literals.** App themes (`src/renderer/lib/app-themes.ts`, Settings › Appearance, per provider) re-derive the tokens at runtime, so anything painted outside them ignores the theme:
  - Surfaces, borders, hovers, and text use the neutral scale `primary` / `primary-50` … `primary-950`; links, focus, and selection use `accent`, with `accent-foreground` for text on an accent fill; submit buttons use the fixed `action` color. No hex (`bg-[#…]`, inline `style` colors), no Tailwind palette classes (`blue-500`, `gray-*`), no `bg-white` / `text-white`.
  - A fill between two steps is a `color-mix` of scale steps, like the `--glass-fill-*` tokens in `index.css`.
  - The scale runs light → dark in both modes (light mode paints surfaces with low steps, dark mode with high ones); the theme engine pins its ends by appearance, so never flip it per mode.
  - A new themeable token goes in `@theme static`, not `@theme inline` — inline bakes the literal into every utility and no theme can reach it.
  - Status colors (`danger`, `success`, `warning`, `action`), provider brand colors (`--color-claude`, …), and the `--viz-cat-*` data-viz slots are fixed on purpose.

### Provider Variants (renderer)

The `/code` route uses a renderer **provider variant**. `useSpaceProviderVariant` maps the current conversation or draft Space to its renderer variant. Resolve each chat row and tab from its own `providerId`. [Provider variants](src/renderer/lib/provider-variants.ts)

`src/renderer/lib/provider-variants.ts` is the single **variant descriptor** table: each variant's `providerId`, icon/accent classes, and capability facts (`permissionKey`, `permissionDefault`, `effortKey`, `thinkingCoupledToEffort`, `fastMode`, `authLoginCommand`, `supportsUltracode` / `supportsPlanMode` / `supportsGoalMode` / `supportsSkills`, plus `/code` wiring like `planExit`, `enableForkRun`, `enableSuggestions`). Read fields from `getProviderVariant(variant)` — never branch with an inline `variant === "..."` ternary or re-declare the union.

### Icon System

- Icon registry: `src/renderer/lib/icon-registry.tsx` — maps icon names to components in `src/renderer/components/ui/icons/`
- Stored icon values take the form `emoji:<char>`, `icon:<name>`, or `icon:<name>|<color>`. `parseIcon()` returns `{ type: "emoji", value }` or `{ type: "icon", value: Component, color? }`; `formatIcon(mode, value, color)` builds the stored value (the default tint is omitted).
- Colors come from `ICON_COLORS`; `iconColorClass(color)` resolves the text class
- To add an icon: drop the component in `components/ui/icons/` and register it in `iconRegistry`

**App Icon Generation** (macOS)

`npm run icons:generate` renders light/dark PNGs from the Icon Composer sources in
`src/renderer/public/icons/` and regenerates the packaged default PNG/ICNS.
The development app's Default choice uses `mains-staging.icon`, including its
real `construction-grid.svg` layer; the packaged app uses `mains-default.icon`.
Regenerate the PNGs after editing an Icon Composer source.

```bash
# From src/renderer/public/ — regenerate iconset from icon.png (must be 1024x1024+)
sips -z 16 16 icon.png --out icon.iconset/icon_16x16.png
sips -z 32 32 icon.png --out icon.iconset/icon_16x16@2x.png
sips -z 32 32 icon.png --out icon.iconset/icon_32x32.png
sips -z 64 64 icon.png --out icon.iconset/icon_32x32@2x.png
sips -z 128 128 icon.png --out icon.iconset/icon_128x128.png
sips -z 256 256 icon.png --out icon.iconset/icon_128x128@2x.png
sips -z 256 256 icon.png --out icon.iconset/icon_256x256.png
sips -z 512 512 icon.png --out icon.iconset/icon_256x256@2x.png
sips -z 512 512 icon.png --out icon.iconset/icon_512x512.png
sips -z 1024 1024 icon.png --out icon.iconset/icon_512x512@2x.png
iconutil -c icns icon.iconset -o icon.icns
```

### Input Toolbar (`src/renderer/features/workspace/components/input-toolbar.tsx`)

- The toolbar reads provider capabilities from the shared variant descriptor
- **Permission modes**: `default`, `acceptEdits`, `plan`, `bypassPermissions`, `dontAsk`, `auto` — each has a distinct icon and color (`bypassPermissions` uses yellow); rendered by `permission-mode-dropdown.tsx`
- **Effort levels**: per-model identifiers come from `modelEffortLevelsByDisplayName`; display `xhigh` as "Extra High". Codex accepts the app-server's `model/list` values (including `ultra` and future identifiers) unchanged through conversation settings, paired-device settings and Pulse; validate their type, not a static allowlist. Pi reads `get_available_thinking_levels` after selecting each model and preserves native identifiers, including `off`. An empty Pi preference uses the CLI default. `EFFORT_LEVELS` ranks known defaults and validates providers with fixed vocabularies.
- **Speed**: boolean Fast toggle for most providers. Codex exposes Standard plus the selected model's advertised `serviceTiers` (including Fast/Ultrafast) in desktop, floating and compact composers. Standard explicitly sends `default`; legacy `priority` maps to `fast` when advertised. Unsupported tiers are corrected only after a settled catalog fetch, with automatic provenance so new-chat defaults are preserved.
- **Ultracode**: Claude only — bottom entry of the effort dropdown
- **Thinking mode**: orange-themed toggle with Brain icon plus effort dropdown
- **Native voice**: desktop Codex capability `supportsRealtime`; `use-realtime-voice.ts` mounts one app-scoped media owner. The owning chat shows only the reactive orb above its composer. `composer-controls.ts` resolves one primary button for both new and existing chats: an owned voice call keeps Stop priority; a running turn shows Send for text, attachments or explicit context when its composer supports queued/steered messages, including saving queue edits, and Stop when its draft is empty or that capability is unavailable. An empty idle draft starts voice with the microphone icon; other idle drafts use Send. The composer Stop closes its voice call and stops its current work turn independently, so pending native closure cannot delay run cancellation. Icon-only mute/unmute appears immediately before that button only for an owned open call. There is no separate voice-start button. Other chats' text controls remain independent of the call. Lifecycle-level error notifications replace status/error text around the orb. Speech streams directly in the chat through existing ephemeral snapshots; final artifacts retain the same stream id and speech-start timestamp. Voice previews survive work completion and retire when their persisted identity arrives. Final user and assistant speech remains in normal chat history after voice ends. Native voice work freezes its inputSource, call/turn ids and outcome in existing metadata. The pure voice-transcript-view.ts hides only the non-voice assistant report messages of voice-originated work; spoken conversation, tools, logs, plans, MCP Apps and generated files stay in the ordinary timeline. Hidden written duplicates stay hidden after closure and reload; a subsequent typed turn keeps its normal assistant replies. Raw artifacts remain intact. The renderer owns WebRTC audio; backend IPC carries signaling and transcript events. Final speech uses existing artifacts, while pending media/call state stays in memory. Stop closes media before waiting for RPC, and late events are scoped by connection id. A rejected or disconnected stop keeps a retryable closure state and blocks another call/text response; success is never inferred from a failed IPC response. New text responses in the coordinator require ending voice first; separately delegated worker chats keep their ordinary text flow. Chat, editor and route navigation keep the app-scoped call alive. The actual main transcript registers local presence through `use-voice-chat-presence.ts`; composer targets and floating children do not. The full orb appears only in the call's own visible chat; outside that chat, `realtime-voice-dock.tsx` occupies a 32px slot in the navigation rail immediately above spaces with a divider. Its reactive orb opens a menu for mute/end/retry and returning to the original run via `useJumpToRun`. Narrow layouts without a rail retain a compact floating fallback. Presence and media state stay in memory. Transport disconnection/replacement, unload and app-shell disposal still stop the call. A model-requested end releases renderer media immediately and uses the same confirmed/retryable stop path.

- **Voice visualization**: `realtime-voice-audio.ts` attaches analysis-only Web Audio branches to the controller's existing microphone/remote streams. `VoiceOrb` reads smoothed levels imperatively and draws clouds, a grainy lit sphere, or glassy aurora ribbons through one small shader; no frame-level React/Redux updates or IPC audio. Muting clears the input visual while output remains reactive. Stop disposes analysis before waiting for native closure. Hidden/offscreen orbs pause; reduced motion and unavailable WebGL use a static gradient. Settings › Codex reuses the orb and stores `realtimeVoice` / `voiceOrbColor` / `voiceOrbStyle` in existing provider JSON. Cloud remains the default; Sphere adds independently flowing multicolor clouds, gentle rotation, hemisphere lighting and stable grain. Aurora folds smooth pearl ribbons through a shaded glass volume with narrow luminous hems and reflections. Sphere and Aurora use faster resting flow while retaining the same voice envelope. `voice-orb-styles.ts` owns the picker choices and style normalization. Style changes update a uniform without replacing the shader or resetting audio-driven flow, and static CSS/SVG artwork covers reduced motion or unavailable WebGL. The voice catalog comes from `providers:getRealtimeVoices` → native `thread/realtime/listVoices` (v3 uses its v1 family); the driver reads the current voice on each new call. Theme plus five fixed palettes share `voice-orb-colors.ts`; Sphere and Aurora mix two companion hues into each palette, while theme companion hues derive from the current accent. Local CSS token changes update the shader without restarting its animation. `use-voice-preview.ts` plays bundled English WAV samples on voice selection or an explicit replay, replaces prior playback, and releases media on stop/unmount; it never opens realtime or a microphone. Preview assets live in `features/settings/assets/voice-previews`, independently of the server-provided voice catalog. `voice-preview-audio.ts` analyzes the same sample element through a single speaker route and supplies smoothed output levels to the existing orb; `voice-audio-levels.ts` shares the speech envelope with realtime. A stable getter reads levels without frame-level React state, and stopping or leaving settings closes analysis with playback.

### Transcript & Run State (renderer)

- `features/workspace/lib/transcript-rows.ts` — pure (React-free) layout plan for the run transcript. Public: `buildTurnRenderRows(groups)` and `matchTurnsToGroups(...)`; speech and native voice tools stay in chronological flat rows while typed turns keep regular accordions. `voice-transcript-view.ts` selects visible speech/work events from persisted provenance. Voice work has no separate disclosure or placeholder card. Keep turn-grouping / accordion / session-bar math out of `workspace-events.tsx`.
- `features/workspace/lib/run-cache.ts` — `createRunCache()` factory owning the retained-run LRU, incremental-sync cursors, loaded/finalized sets, and in-flight dedup behind `use-workspace-runs.ts`. Cursors are monotonic (`Math.max`); `touch(runId)` prunes evicted runs' cursors.
- `use-workspace-runs.ts` holds run state + loading and delegates two subjects: `use-run-operations.ts` (execute / continue / fork / review / canResume, plus the `isLoading` + `error` they drive) and `use-run-sync.ts` (transcript push, status push, polling fallback, `finalizeRun`). Both reach back through exactly three callbacks — `registerNewRun`, `loadRunDetails`, `onRunUpdated` — never raw setters.
- **Structural plan snapshots** arrive as `plan_update` adapter events and are merged into `run_turns.metadata.codexPlan`, so `TodoSummaryBar` recovers state after reload — not stored as fake tool calls.

### Composer Context (renderer)

Everything the composer attaches to the next message — files, issues, skills, browser selections, Lens captures, code selections — is one tagged union, not parallel lists. See CONTEXT.md for the vocabulary.

- `features/workspace/lib/composer-context.ts` — the `ContextItem` union plus its identity rules (`contextItemKey` for removal, `isSameContextItem` for dedupe) and `groupContextItems` for the per-kind views. The only home for these types.
- `features/workspace/hooks/use-composer-context.ts` — the read path (`items`, the grouped views, `add` / `remove` / `update` / `clear` / route reset). Updates use the existing keyed context replacement. Route reset preserves global Lens captures and drops workspace-scoped context. Components read it directly; never pass context lists or `onRemoveContextX` down as props. A component that only attaches dispatches `addContextItem` instead of subscribing.
- **Prompt recall** (↑ / ↓): `lib/sent-prompts.ts` picks the typed prompts out of the transcript and restores their mentions. Each composer host passes `useSentPrompts(events, runId, historical)` as `sentPrompts`; `use-prompt-recall.ts` holds the position. `RichInputForm` only decides when an arrow is free (`onRecall`). A new composer with a transcript needs the same prop.
- **Chat mentions** (`@`): `packages/backend/src/modules/runs/run-chat-mentions.ts` lists the chats, writes the summary and serves `ReadChat`. Every path that starts or adds to a turn calls `prepareChatMentions` and saves the context rows before the provider gets the message; a new path must do both, or `ReadChat` refuses the chat. In the renderer a mention is the `chat` context kind, and `use-open-chat-mention.ts` opens it, relaying to the main window from the browser's floating chat.
- `features/workspace/lib/run-context-payload.ts` — `buildRunContextPayload(items, uploads)` shapes context for `runs:execute` / `runs:continue`. `executeRun` / `continueRun` take one `ContextItem[]`, never per-kind parameters.
- Store side: a single `workspace.contextItems` array behind `addContextItem` / `removeContextItem` / `clearContextItems`.
- Claude and Codex queues use the unpersisted `runQueueSlice` plus `features/workspace/lib/run-queue-controller.ts`; `use-run-message-queue-controller.ts` mounts one consumer at app scope. Queue snapshots use the shared context payload builder. Files stay in `use-transient-uploads`, outside Redux.
- `use-composer-run-queue.ts` owns enqueue/edit/cancel/remove/reorder controls; `composer-run-queue.tsx` presents the rows above every composer with the shared `SortableList`. Reordering preserves message/file identities and is locked during editing, sending or uncertain delivery. `run-queue-preview.ts` selects one representative attachment and mirrors a small cached thumbnail to the native floating renderer, which relays actions and never starts a second queue consumer. Stop/failure/disconnection pause delivery, and uncertain acceptance is checked by client message id before input is removed.

### Lens (macOS desktop; internal name `appshots`)

- `features/settings/components/lens.tsx` owns the standalone Settings › Lens page (`?section=lens`). Keep Lens controls out of General.
- `main/modules/appshots` owns the global shortcut, frontmost-window capture, permissions, and pending delivery. It is local Electron IPC only; do not add it to the WebSocket handler registry.
- `renderer/hooks/use-appshots.ts` is the one main→composer bridge. A capture adds draft context and navigates to `/code`; it never starts or continues a run.
- Lens PNGs live in the existing trusted, size-bounded `userData/browser-captures` directory. Explicit removal and route discard delete unused captures; a successfully sent capture stays cached long enough for the background provider session to copy it, then normal cache eviction removes it.

### Code Style

- Strict TypeScript, but `any` is allowed (`no-explicit-any: off`)
- Unused vars prefixed with `_` (warn, not error)
- No Prettier — formatting via editor settings + ESLint
- No `import React` needed (`react-jsx` transform)

### Connections (External Services)

Each connection type has:
- Modal in `src/renderer/features/settings/components/connections/`
- Fetcher in `../../packages/backend/src/modules/sync/connections/`
- Channels under `connections:*` for credentials, resources, and states

Supported: GitHub, GitLab, Linear, Jira, Asana, Trello, and Sentry.

GitHub additionally offers **OAuth device flow** sign-in next to the PAT form (`connections:githubDeviceStart` / `connections:githubDevicePoll`, main-process only because GitHub's OAuth endpoints send no CORS headers). The flow yields a plain access token that the renderer saves through the normal `connections:saveCredentials` path — storage, sync, and the PR inbox are method-agnostic. Requires a GitHub OAuth App client id, supplied as `MAINS_GITHUB_CLIENT_ID` at **build** time — `.env.local` locally (loaded by `forge.config.js`), the repo secret of the same name in `release.yml`. It is the one MAINS_* env var the main process does not read at runtime: `vite.main.config.mjs` bakes it into the bundle via `define`, because a released app has no build environment left to read. Unset, the button reports sign-in as unconfigured and the token tab still works. The credential-step tabs come from `ResourceWizardConfig.credentialAlternative` — provider-agnostic, GitHub is just the first user.

**Credential Storage (Encrypted JSON Blob)**

All provider secrets are stored as a single encrypted JSON blob in `connectionTokens.accessTokenEnc`. Each provider declares its secret fields in `PROVIDER_SECRET_FIELDS` (`connections.utils.ts`), shaped as `{ required: string[]; optional?: string[] }`:

| Provider  | Secret fields | Non-secret metadata |
|-----------|--------------|---------------------|
| GitHub    | `token` | — |
| Linear    | `apiKey` | — |
| Jira      | `apiToken` | `domain`, `email` |
| GitLab    | `token` | `domain` |
| Asana     | `accessToken` | — |
| Trello    | `token`, `apiKey` | — |
| Sentry    | `token` | — |
| Socket.dev | `apiToken` | — |

Key functions (in `connections.utils.ts` unless noted):
- `encryptSecrets(secrets)` / `decryptSecrets(buffer)` — encrypt/decrypt the JSON blob
- `parseProviderCredentials(provider, credentials)` — validates and extracts secrets per provider config
- `createTokenHash`, `parseConnectionMetadata` — module-internal helpers, not re-exported
- `getConnectionWithSecrets(provider)` (in `connections.service.ts`, exported from the barrel) — returns `{ id, secrets, metadata }` for sync fetchers and the image proxy
- `getConnectionAndSecrets(connectionId)` — same pattern for connection operations

To add a new provider's secrets: add an entry to `PROVIDER_SECRET_FIELDS`. Non-secret fields (domain, email) go in `PROVIDER_METADATA_FIELDS` in `connections.service.ts`. Never import the crypto helpers across modules — call `getConnectionWithSecrets`.

### Troubleshooting

- **Preload changes not taking effect**: Restart the dev server completely; changes to `src/preload/index.ts` require a full restart
- **Database locked errors**: Close all app instances, then `npm run db:clean:dev && npm run db:push`
- **Dual DB paths**: `.data/mains.db` (dev) vs `~/Library/Application Support/mains/mains.db` (packaged)
- **`vitest` fails on better-sqlite3**: run `npm rebuild better-sqlite3` (the `npm test` scripts do this for you)
