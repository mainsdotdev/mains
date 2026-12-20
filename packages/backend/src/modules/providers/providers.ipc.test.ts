import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";
import { invokeHandler } from "../../ipc-kit/handler-registry";
import { createTestDb } from "../../../test/setup-db";
import { createAccount, createProvider } from "../../../test/factories";
import type { DatabaseInstance } from "../../db/types";
import type { ProviderResponse } from "./providers.dto";
import { registerProvidersIpc, unregisterProvidersIpc } from "./providers.ipc";
import { providersService } from "./providers.service";
import type { PluginInfo, SkillInfo } from "../../../shared/adapter.types";
import { installTestBackendRuntime } from "../../../test/backend-runtime";
import { PAIRED_DEVICE_CHANNELS } from "../backend/backend.service";
import { decodeWsMessage, encodeWsMessage, MAX_DEVICE_MESSAGE_BYTES } from "@mains/contracts/ws-protocol";
import { serveConnection, type WsConnection } from "../../ipc-kit/ws-server";
import { WebSocketSink } from "../../ipc-kit/websocket-sink";

let db: DatabaseInstance;
let cleanup: () => void;

vi.mock("../../db/client", () => ({ getDb: () => db }));
vi.mock("./adapters", () => ({ refreshWorkAdapterConfig: vi.fn() }));

describe("providers IPC for paired devices", () => {
  beforeEach(() => {
    ({ db, cleanup } = createTestDb());
    createAccount(db, { id: "default" });
    createProvider(db, {
      id: "claude_code",
      config: JSON.stringify({
        apiKey: "secret",
        baseUrl: "http://internal",
        effortLevel: "high",
        thinkingMode: true,
      }),
    });
    registerProvidersIpc();
  });

  afterEach(() => {
    unregisterProvidersIpc();
    vi.restoreAllMocks();
    cleanup();
  });

  it("forwards optional rate-limit summaries through the existing read channel", async () => {
    const read = vi.spyOn(providersService, "getRateLimits").mockResolvedValue({ rateLimitResetCredits: { availableCount: 1 } });
    await invokeHandler(CHANNELS.providers.getRateLimits, ["codex", "summary"]);
    expect(read).toHaveBeenLastCalledWith("codex", "summary");
    await invokeHandler(CHANNELS.providers.getRateLimits, ["codex"]);
    expect(read).toHaveBeenLastCalledWith("codex", undefined);
  });

  it("returns the Codex connection report through the settings channel", async () => {
    const report = { steps: [{ step: "cli", status: "failed", detail: "CLI unavailable" }] } as const;
    const test = vi.spyOn(providersService, "testCodexConnection").mockResolvedValue({ steps: [...report.steps] });
    const channel = CHANNELS.providers.testCodexConnection;
    await expect(invokeHandler(channel, [])).resolves.toEqual({ success: true, data: report });
    expect(test).toHaveBeenCalledExactlyOnceWith();
  });

  it("serves every skill to a paired phone when full-size plugin artwork exceeds the wire limit", async () => {
    const icon = "data:image/png;base64," + "A".repeat(160_000);
    const skills: SkillInfo[] = Array.from({ length: 24 }, (_, index) => ({
      name: `plugin-${index}`, displayName: `Plugin ${index}`, description: `Description ${index}`,
      shortDescription: `Summary ${index}`, scope: "plugin", path: `/plugins/${index}/SKILL.md`, userInvokable: true,
      iconSmall: icon, iconLarge: icon, brandColor: "#123456", defaultPrompt: "Not needed by a context picker",
    }));
    vi.spyOn(providersService, "getSkills").mockResolvedValue(skills);
    const local = await invokeHandler(CHANNELS.providers.getSkills, ["codex", "/repo"]);
    expect(Buffer.byteLength(encodeWsMessage({ kind: "response", id: 1, result: local }))).toBeGreaterThan(MAX_DEVICE_MESSAGE_BYTES);

    let receive!: (data: string) => void;
    const sent: string[] = [];
    const conn: WsConnection = {
      id: "context-phone", deviceId: "paired-phone", allowedChannels: new Set([CHANNELS.providers.getSkills]),
      send: (value) => sent.push(value), onMessage: (callback) => { receive = callback; }, onClose: () => undefined,
    };
    serveConnection(conn, new WebSocketSink());
    receive(encodeWsMessage({ kind: "invoke", id: 2, channel: CHANNELS.providers.getSkills, args: ["codex", "/repo"] }));
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const reply = decodeWsMessage(sent[0]);
    expect(reply.kind).toBe("response");
    if (reply.kind !== "response") return;
    expect(reply.result.success).toBe(true);
    if (!reply.result.success) return;
    const projected = reply.result.data as SkillInfo[];
    expect(projected.map(({ name, path, description, shortDescription }) => ({ name, path, description, shortDescription })))
      .toEqual(skills.map(({ name, path, description, shortDescription }) => ({ name, path, description, shortDescription })));
    expect(Buffer.byteLength(sent[0])).toBeLessThan(512 * 1024);
    expect(projected.every((skill) => !skill.iconSmall && !skill.iconLarge && !("defaultPrompt" in skill))).toBe(true);
    expect(local).toEqual({ success: true, data: skills });
    expect(skills[0].iconLarge).toBe(icon);
  });

  it("returns the installed plugin's logo for vendor aliases without exposing the catalog", async () => {
    const logo = Buffer.from("desktop logo");
    const thumbnail = Buffer.from("thumbnail");
    const github: PluginInfo = {
      id: "github@catalog", name: "app-123", source: { type: "local", path: "/private/plugin" },
      installed: true, enabled: true, installPolicy: "AVAILABLE", authPolicy: "ON_INSTALL",
      interface: {
        displayName: "GitHub", logo: "data:image/png;base64," + logo.toString("base64"),
        composerIcon: "data:image/png;base64," + Buffer.from("composer art").toString("base64"),
        capabilities: [], screenshots: ["https://example.com/screenshot"],
      },
    };
    const list = vi.spyOn(providersService, "getInstalledPlugins").mockResolvedValue({
      marketplaces: [{ name: "Test", path: "/private/catalog", interface: null, plugins: [
        github, { ...github, id: "gdrive@catalog", name: "gdrive", interface: {
          displayName: "Google Drive", brandColor: "#123456", capabilities: [], screenshots: [],
        } }, { ...github, id: "missing@catalog", name: "missing", installed: false },
      ] }],
      marketplaceLoadErrors: [], remoteSyncError: null, featuredPluginIds: [],
    });
    const resize = vi.fn(async () => ({ bytes: thumbnail, mime: "image/png" as const, width: 64, height: 64 }));
    const restore = installTestBackendRuntime({ imagePreview: { resize } });
    try {
      const channel = CHANNELS.providers.getMobilePluginIcons;
      expect(PAIRED_DEVICE_CHANNELS.has(channel)).toBe(true);
      expect(PAIRED_DEVICE_CHANNELS.has(CHANNELS.providers.getInstalledPlugins)).toBe(false);
      const result = await invokeHandler(channel, [["Git Hub", "app-123", "google_drive", "missing"]], { deviceId: "phone" });
      expect(result).toEqual({ success: true, data: [
        { vendorId: "app123", label: "GitHub", imageBase64: thumbnail.toString("base64") },
        { vendorId: "github", label: "GitHub", imageBase64: thumbnail.toString("base64") },
        { vendorId: "googledrive", label: "Google Drive", brandColor: "#123456" },
      ] });
      expect(list).toHaveBeenCalledExactlyOnceWith("codex");
      expect(resize).toHaveBeenCalledExactlyOnceWith(logo, 64, true);
    } finally { restore(); }
  });

  it("cancels a catalog only for its requesting client, provider and request id", async () => {
    let signal!: AbortSignal;
    vi.spyOn(providersService, "getPlugins").mockImplementation((_id, captured) => {
      signal = captured!;
      return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    });
    const pending = invokeHandler(CHANNELS.providers.getPlugins, ["codex", "request"], { clientId: "first" });
    await invokeHandler(CHANNELS.providers.cancelPluginCatalog, ["codex", "request"], { clientId: "second" });
    await invokeHandler(CHANNELS.providers.cancelPluginCatalog, ["claude_code", "request"], { clientId: "first" });
    await invokeHandler(CHANNELS.providers.cancelPluginCatalog, ["codex", "other"], { clientId: "first" });
    expect(signal.aborted).toBe(false);
    await invokeHandler(CHANNELS.providers.cancelPluginCatalog, ["codex", "request"], { clientId: "first" });
    expect(signal.aborted).toBe(true);
    await expect(pending).resolves.toEqual({ success: false, error: "Plugin catalog request cancelled" });
  });

  it("retires outstanding catalog reads when the provider handlers shut down", async () => {
    let signal!: AbortSignal;
    vi.spyOn(providersService, "getPlugins").mockImplementation((_id, captured) => {
      signal = captured!;
      return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    });
    const pending = invokeHandler(CHANNELS.providers.getPlugins, ["codex", "request"]);
    unregisterProvidersIpc();
    expect(signal.aborted).toBe(true);
    await expect(pending).resolves.toEqual({ success: false, error: "Plugin catalog request cancelled" });
  });

  it("projects the update response like getEnabled, even for an empty patch", async () => {
    const context = { deviceId: "phone" };
    const updated = await invokeHandler(
      CHANNELS.providers.updateRunSettings,
      ["claude_code", {}],
      context,
    );
    const enabled = await invokeHandler(CHANNELS.providers.getEnabled, [], context);

    expect(updated.success).toBe(true);
    expect(enabled.success).toBe(true);
    if (!updated.success || !enabled.success) return;

    const provider = updated.data as ProviderResponse;
    expect(provider.config).toEqual({ effortLevel: "high", thinkingMode: true });
    expect(provider).toEqual((enabled.data as ProviderResponse[])[0]);
  });

  it("keeps the full response for a local caller", async () => {
    const updated = await invokeHandler(
      CHANNELS.providers.updateRunSettings,
      ["claude_code", {}],
    );

    expect(updated.success).toBe(true);
    if (!updated.success) return;
    expect((updated.data as ProviderResponse).config).toMatchObject({
      apiKey: "secret",
      baseUrl: "http://internal",
      effortLevel: "high",
      thinkingMode: true,
    });
  });
});
