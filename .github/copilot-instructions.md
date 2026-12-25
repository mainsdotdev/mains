# Copilot instructions for Mains

Follow the repository guidance and the `AGENTS.md` for the part of the
monorepo you are editing. Run npm commands from the corresponding app or package
directory. [Repository guidance](../AGENTS.md) · [Contributing](../CONTRIBUTING.md)

For desktop work, use the desktop guide for development commands and process
boundaries. Use its companion context for domain vocabulary and lifecycle rules.
[Desktop guide](../apps/desktop/AGENTS.md) · [Desktop context](../apps/desktop/CONTEXT.md)

Shared backend implementation belongs in `packages/backend`. IPC channel names
and device-facing types belong in `packages/contracts`. Electron-specific
adapters live in `apps/desktop`, and the standalone Node entry point lives in
`apps/server`. [Backend guide](../packages/backend/AGENTS.md) · [Server guide](../apps/server/AGENTS.md)
