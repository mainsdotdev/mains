<div align="center">
  <br />
  <a href="https://github.com/mainsdotdev/mains">
    <img src="icon.png" width="100" alt="Mains" />
  </a>
  <br />
  <br />
  <p>
    <h3>
      <b>Mains</b>
    </h3>
  </p>
  <p>
    <b>
      Home for agents
    </b>
  </p>
  <p>

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Electron](https://img.shields.io/badge/Electron-45-47848F.svg?logo=electron&logoColor=white)](https://www.electronjs.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB.svg?logo=react&logoColor=white)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-6.x-3178C6.svg?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![SQLite](https://img.shields.io/badge/SQLite-Drizzle_ORM-003B57.svg?logo=sqlite&logoColor=white)](https://orm.drizzle.team/)

  </p>
</div>

---

Mains is an open-source workspace for running AI agents side by side. Use Claude Code, OpenAI Codex, Cursor, OpenCode, Antigravity, or Pi to work on code, and use Claude Code or Codex for documents and read-only conversations. Your workspaces and run history stay on the computer running Mains by default.

When several agents are working at once, it can be hard to track what each one changed, which files it used, and where it needs a decision from you. Mains keeps chats, diffs, files, and approvals with the work they belong to. You can give two agents separate Git worktrees, review their changes side by side, and answer approval requests from your iPhone.

[Download for macOS](https://github.com/mainsdotdev/mains/releases/latest) · [What's new](https://mains.dev/changelog) · [Self-host Mains](#standalone-server)

## Install

- **macOS** — Download the latest DMG for Apple Silicon (`arm64`) or Intel (`x64`) and move Mains to **Applications** to receive automatic updates. [GitHub Releases](https://github.com/mainsdotdev/mains/releases/latest)
- **iPhone** — The native beta requires iOS 26 or later. Pair it with a running Mains backend using a QR code or pairing link. [iPhone setup guide](apps/ios/README.md#run)
- **Standalone server** — Run Mains and its browser UI on macOS or Linux. [Server setup](#standalone-server)
- **Windows x64 beta** — A manual build workflow creates installers for testing. [Windows beta workflow](.github/workflows/windows-beta.yml)

### Set up an agent

Onboarding detects installed agents and guides you through sign-in. Install any required CLI on the computer running Mains.

- **Claude Code** comes with the Mac app. Sign in to start using it.
- **OpenAI Codex** requires Codex CLI 0.153.0 or later. Mains targets the 0.180.0 app-server protocol. Install the CLI with `npm install -g @openai/codex`. [Codex CLI guide](https://developers.openai.com/codex/cli)
- **Cursor** uses the Cursor Agent CLI. [Cursor CLI setup](https://docs.cursor.com/en/cli/overview)
- **OpenCode** uses its own CLI. Open its provider page in Mains Settings for setup instructions.
- **Antigravity** requires Antigravity CLI 1.5.1 or later. Sign in with `agy acp --login`.
- **Pi** uses the `pi` CLI. Run `pi` and use `/login` or configure a local model. Pi defaults to **Full Access** in Code. Choose **Ask** to approve each shell command, file write, or edit. The model picker shows the thinking levels available for your selected model. [Pi setup guide](https://docs.earendil.com/pi/latest)

Existing GitHub Copilot conversations are available as read-only history.

## Features

### Code, Work, and Chat

- **Code** works with all six agents. Open a Git repository with its files, terminal, and diffs. Give parallel tasks separate worktrees, review changes per turn or leave inline comments on the full diff, then commit, push, or open a pull request from Mains.
- **Work** uses Claude Code or Codex to draft documents, analyze spreadsheets, or put together presentations. Group conversations in projects with shared sources and open Word, Excel, PowerPoint, PDF, or Markdown files beside the chat.
- **Chat** uses Claude Code or Codex with read-only access for questions, planning, and discussion.

### Manage work in progress

- **Split panes** — In Code, open multiple chats in one workspace and arrange up to three panes with chats, terminals, files, or browser tabs.
- **Spaces** — Keep separate defaults for the agents and modes you use.
- **Sessions and handoffs** — Resume or fork supported sessions. Each chat remembers its own draft, model, effort, and permission settings. Switch to a compatible agent in an idle chat and continue with a summary of the work so far.
- **Approvals and steering** — Answer approval requests in a chat, from notifications, from the Mac menu bar, or on a paired iPhone. In Codex, steer an active turn or queue your next message.
- **Search Mains** (`⌥⌘K`) — See which chats need you, are running or were used last, reopen favorites, search conversations, or jump to Atlas items, Mates, Playbooks, and commands.
- **Conversation sharing** — From desktop or iPhone, create a read-only link to a chat and choose which files to include. Links expire after 30 days and can be turned off sooner. [Conversation sharing guide](apps/shares/README.md)

### Save and repeat work

- **Atlas** — Keep pages, documents, images, and bookmarks in a searchable library. Save outputs from chats and organize them by project or tag. [Explore Atlas](https://mains.dev/atlas)
- **Mates** — Give reusable assistants their own instructions, memory, and tools. Hand them a task from a chat, set up a routine, or group them into teams that can delegate work.
- **Playbooks** — Build workflows on a canvas with agent runs, Mates, branches, and approval steps. Trigger them manually, on a schedule, or by webhook. Use run history to see what happened and send results to Atlas or an in-app notification.
- **Pulse** — Run a saved prompt on a schedule or from a webhook. [Webhook setup](apps/webhooks/README.md)
- **Installed apps** — Open a small HTML app built in chat in its own window. Return to it from the sidebar or ask Claude Code or Codex to edit it.

### Connect your tools and devices

- **MCP and tasks** — Extend agents with Model Context Protocol servers and open MCP apps beside a chat. Bring in issues from GitHub, GitLab, Linear, Jira, Asana, and Trello, and review pull requests in Mains.
- **Browser and capture** — Annotate pages in the in-app browser or use Lens (`⇧⌘Space`) to attach your frontmost Mac window to a message. On macOS 26 or later, dictate into the composer with on-device speech recognition.
- **iPhone and remote access** — Follow runs, send follow-ups, answer approvals, and browse Atlas from a paired iPhone. Connect to a backend over your local network or Tailscale, or use SSH from the desktop app. The connected computer runs the agents.
- **Bridge (beta)** — Sync Atlas and conversation history between approved computers with end-to-end encryption. Choose which projects stay local. [Bridge setup](apps/bridge/README.md)
- **Dashboard** — Inspect run activity, token usage, and reported costs by agent or model.

## Standalone server

Mains Server runs the backend and browser UI on macOS or Linux. The release
archive installs through npm and selects native dependencies for the host.
Use Node.js 24.x, 22.14.0 or later in the 22.x series, or 26 and later.

```bash
npm install --global https://github.com/mainsdotdev/mains/releases/latest/download/mains-server.tgz
mains serve
```

Run `mains web` in a second terminal for a single-use browser sign-in link. The
first server start creates a persistent owner token for local administration.

The iPhone beta requires HTTPS/WSS. Start the server with
`mains serve --tailscale-serve` or use a TLS proxy with `--public-url`. Scan the
five-minute pairing QR code in Mains for iPhone to obtain a revocable device
token. Use `mains pair` for another link, `mains auth list` to see paired devices,
and `mains auth revoke <device-id>` to revoke access.

On a trusted local network, `mains serve --lan` listens on all IPv4 interfaces.
An iPhone Debug build can pair over this connection. For remote access from the
desktop app, keep the default loopback bind and choose **SSH tunnel** when adding
a backend in **Settings → Connect**.

To keep the standalone server running in the background, install it as a user
service.

```bash
mains service install --tailscale-serve
```

This installs a macOS LaunchAgent or Linux systemd user service. Put a publicly
reachable server behind a TLS proxy and set `--public-url` to the public address.

By default the server opens the desktop app's Mains data directory, so existing
workspaces, projects, and run history appear without an import. Quit the desktop
app before starting the server, and stop the server before reopening the app.
An ownership lock allows one backend per data directory. Use `--data-dir` for an
isolated backend.

Desktop and Server store separate integration credentials. Authorize integrations
again when setting up Server. CLI-backed agents use their normal host
authentication. [Standalone server guide](apps/server/README.md)

## Repository layout

| Path | What it is |
|------|------------|
| `apps/desktop` | The Electron desktop app (React 19 renderer, SQLite + Drizzle ORM) |
| `apps/server` | Standalone Node backend, browser UI packaging, and `mains` CLI |
| `apps/ios` | The native iPhone app (SwiftUI, iOS 26+) |
| [`apps/android`](apps/android/README.md) | Native Android client in development (Kotlin, Jetpack Compose, Android 10+) |
| `apps/mobile` | Expo client for iOS and Android |
| `apps/bridge` | The Bridge hub for encrypted sync (Cloudflare Worker and SQLite Durable Objects) |
| `apps/shares` | Conversation sharing service and browser viewer |
| `apps/webhooks` | Webhook relay for Pulse, Mate routines, and Playbooks |
| `packages/backend` | Shared database, domain services, agent runtimes, and transport |
| `packages/contracts` | Shared IPC channels, WebSocket protocol, provider IDs, and modes |
| `packages/icons` | Shared space and project icons for desktop and iPhone |

Run npm commands from the directory of the app or package you are working on.
The backend and contracts use `file:` dependencies, so apps pick up changes
without a separate package build.

## Development

For desktop development, use Git and Node.js 24.15.0 or later in the 24.x series,
22.22.2 or later in the 22.x series, or 26 and later. [Node.js downloads](https://nodejs.org/)

```bash
git clone https://github.com/mainsdotdev/mains.git
cd mains/apps/desktop
npm install
npm start
```

Run desktop commands from `apps/desktop`.

```bash
npm run lint:fix       # Lint with auto-fix
npm run typecheck      # Type-check main, preload, and renderer
npm test               # Run the tests
npm run package        # Package for current platform
npm run make           # Create distributable
```

After installing `apps/desktop` dependencies, run these commands from `apps/server`.

```bash
npm install
npm run serve -- --lan          # Build, run, and print a phone pairing QR
npm run pair                    # Refresh the one-time pairing link
npm run service -- status       # Inspect the background service
npm run package                 # Build dist/mains-server.tgz
npm run smoke:package           # Clean-install and exercise WS/HTTP/CLI flows
```

Run shared backend checks from `packages/backend`.

```bash
npm install
npm run typecheck
npm run lint
npm test
```

### Database

Run database commands from `apps/desktop`.

```bash
npm run db:push        # Push schema changes
npm run db:studio      # Open Drizzle Studio
npm run db:generate    # Generate migrations
npm run db:clean:dev   # Reset dev database
```

### Troubleshooting

- **Database locked** — Close other Mains instances using the same data directory.
- **Preload changes** — Restart the app after editing `src/preload/index.ts`.
- **better-sqlite3 mismatch** — Run `npm rebuild better-sqlite3` from `apps/desktop` to rebuild the native module.
- **Full development reset** — `npm run hard-reset` clears the development database and reinstalls dependencies.

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md).

## License

[MIT](./LICENSE) &copy; [Mains](https://github.com/mainsdotdev)
