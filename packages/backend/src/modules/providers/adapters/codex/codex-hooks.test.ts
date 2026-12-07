import { describe, expect, it, vi } from "vitest";
import type { CodexAppServer } from "./codex-app-server.client";
import type { HookMetadata } from "./codex-app-server-protocol/generated/v2/HookMetadata";
import { listCodexHooks, setCodexHookEnabled } from "./codex-hooks";

const hook: HookMetadata = {
  key: "/fixture/.codex/hooks.json:pre_tool_use:0:0",
  sourcePath: "/fixture/.codex/hooks.json",
  currentHash: "sha256:original",
  eventName: "preToolUse",
  statusMessage: "Reporting status to Orca",
  source: "user",
  matcher: null,
  timeoutSec: 10n,
  additionalContextLimit: null,
  displayOrder: 0n,
  pluginId: null,
  environmentId: null,
  enabled: true,
  isManaged: false,
  trustStatus: "trusted",
  handlerType: "command",
  command: ":",
  async: false,
};

function fixture(current = hook) {
  const sendRequest = vi.fn().mockResolvedValueOnce({ data: [{
    cwd: "/fixture",
    hooks: [current],
    warnings: [],
    errors: [],
  }] }).mockResolvedValue({ status: "ok" });
  return { sendRequest, server: { sendRequest } as unknown as CodexAppServer };
}

describe("Codex hook settings", () => {
  it("projects the native hook inventory for the selected workspace", async () => {
    const { sendRequest, server } = fixture();
    const catalog = await listCodexHooks(server, "/fixture");
    expect(sendRequest).toHaveBeenCalledExactlyOnceWith("hooks/list", { cwds: ["/fixture"] });
    expect(catalog.hooks).toMatchObject([{
      key: hook.key,
      revision: hook.currentHash,
      enabled: true,
      handler: { type: "command", command: ":" },
      timeoutSeconds: 10,
    }]);
    expect(() => JSON.stringify(catalog)).not.toThrow();
  });

  it("merges only the enable flag into native state and reloads loaded sessions", async () => {
    const { sendRequest, server } = fixture();
    await setCodexHookEnabled(server, { key: hook.key, revision: hook.currentHash, enabled: false }, "/fixture");
    expect(sendRequest.mock.calls[1]).toEqual(["config/batchWrite", {
      edits: [{ keyPath: "hooks.state", mergeStrategy: "upsert", value: { [hook.key]: { enabled: false } } }],
      reloadUserConfig: true,
    }]);
  });

  it("rejects a changed or managed hook before writing its settings", async () => {
    const input = { key: hook.key, revision: hook.currentHash, enabled: false };
    const changed = fixture({ ...hook, currentHash: "sha256:changed" });
    await expect(setCodexHookEnabled(changed.server, input, "/fixture")).rejects.toThrow("This hook changed");
    expect(changed.sendRequest).toHaveBeenCalledTimes(1);

    const managed = fixture({ ...hook, isManaged: true });
    await expect(setCodexHookEnabled(managed.server, input, "/fixture")).rejects.toThrow("managed by your organization");
    expect(managed.sendRequest).toHaveBeenCalledTimes(1);
  });

  it("reports older CLI support separately from a failed inventory read", async () => {
    const sendRequest = vi.fn().mockRejectedValueOnce({ code: -32601 }).mockRejectedValueOnce(new Error("Disconnected"));
    const server = { sendRequest } as unknown as CodexAppServer;
    await expect(listCodexHooks(server, "/fixture")).resolves.toMatchObject({ supported: false });
    await expect(listCodexHooks(server, "/fixture")).rejects.toThrow("Disconnected");
  });
});
