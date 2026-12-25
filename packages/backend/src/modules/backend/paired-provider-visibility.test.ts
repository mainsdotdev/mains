import { once } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { CHANNELS } from "@mains/contracts/channels";
import { buildSubprotocols, decodeWsMessage, encodeWsMessage, WS_ANTIGRAVITY_SUBPROTOCOL } from "@mains/contracts/ws-protocol";
import { createProvider, createRun, createSpace, createWorkspace } from "../../../test/factories";
import { createTestDb } from "../../../test/setup-db";
import { clearHandlers } from "../../ipc-kit/handler-registry";
import { startWsHost, type WsHost } from "../../ipc-kit/ws-server-host";
import { registerProvidersIpc } from "../providers/providers.ipc";
import { registerRunsIpc } from "../runs/runs.ipc";
import { registerSearchIpc } from "../search/search.ipc";
import { registerSpaceIpc } from "../space/space.ipc";
import { backendService, clearPairingCodes } from "./backend.service";

let database: ReturnType<typeof createTestDb> | undefined;
let host: WsHost | undefined;
vi.mock("../../db/client", () => ({ getDb: () => database!.db, getSqlite: () => database!.sqlite }));

afterEach(async () => {
  await host?.close();
  clearPairingCodes();
  clearHandlers();
  database?.cleanup();
});

async function invoke(socket: WebSocket, channel: string, args: unknown[] = [], commandId?: string) {
  const message = once(socket, "message");
  socket.send(encodeWsMessage({ kind: "invoke", id: 1, channel, args, commandId }));
  const [frame] = await message;
  const reply = decodeWsMessage(frame.toString());
  if (reply.kind !== "response") throw new Error("Expected an invocation response");
  return reply.result;
}

it("only hides Antigravity from paired iOS sockets without support", async () => {
  database = createTestDb();
  const { db } = database;
  const workspace = createWorkspace(db);
  for (const providerId of ["codex", "antigravity"] as const) {
    createProvider(db, { id: providerId, isEnabled: true });
    createSpace(db, { id: providerId, providerId, mode: "developer", name: providerId });
    createRun(db, {
      id: `${providerId}-run`, providerId, mode: "developer", spaceId: providerId, workspaceId: workspace.id,
      title: "Release checks", status: "queued", createdAt: new Date(providerId === "codex" ? 2000 : 3000),
    });
  }

  registerProvidersIpc();
  registerRunsIpc();
  registerSearchIpc();
  registerSpaceIpc();
  const ownerToken = "release-fixture-owner";
  host = await startWsHost({
    host: "127.0.0.1", port: 0, token: ownerToken,
    verifyDeviceToken: (token) => backendService.verifyDeviceToken(token),
    commandReceipts: backendService.commandReceipts,
  });
  const address = `127.0.0.1:${host.port}`;
  async function pair(platform: "ios" | "android") {
    const { code } = await backendService.createPairingCode([`http://${address}`]);
    return (await backendService.pairDevice({ code, platform, deviceName: "Test phone" })).deviceToken;
  }
  const iosToken = await pair("ios");
  const androidToken = await pair("android");
  async function connect(token: string, supportsAntigravity = false) {
    const protocols = buildSubprotocols(token);
    if (supportsAntigravity) protocols.push(WS_ANTIGRAVITY_SUBPROTOCOL);
    const socket = new WebSocket(`ws://${address}`, protocols);
    await once(socket, "open");
    return socket;
  }

  const [olderIOS, currentIOS, android, owner] = await Promise.all([
    connect(iosToken), connect(iosToken, true), connect(androidToken), connect(ownerToken),
  ]);
  const codex = expect.objectContaining({ id: "codex" });
  for (const channel of [CHANNELS.space.getAll, CHANNELS.providers.getEnabled]) {
    expect(await invoke(olderIOS, channel)).toEqual({ success: true, data: [codex] });
    for (const socket of [currentIOS, android, owner]) {
      expect(await invoke(socket, channel)).toEqual({ success: true, data: expect.arrayContaining([codex, expect.objectContaining({ id: "antigravity" })]) });
    }
  }

  const codexRun = expect.objectContaining({ id: "codex-run" });
  expect(await invoke(olderIOS, CHANNELS.runs.getAll, [1])).toEqual({ success: true, data: [codexRun] });
  expect(await invoke(olderIOS, CHANNELS.runs.getByWorkspace, [workspace.id, { limit: 1 }])).toEqual({ success: true, data: [codexRun] });
  expect(await invoke(olderIOS, CHANNELS.runs.listActive)).toEqual({ success: true, data: [codexRun] });
  expect(await invoke(olderIOS, CHANNELS.runs.getById, ["antigravity-run"])).toEqual({
    success: false, error: "Update Mains on your iPhone to use this provider.",
  });

  const search = [{ accountId: "default", query: "Release checks", limit: 1 }];
  expect(await invoke(olderIOS, CHANNELS.search.conversations, search)).toEqual({
    success: true, data: { items: [expect.objectContaining({ runId: "codex-run" })], nextCursor: null },
  });
  expect(await invoke(currentIOS, CHANNELS.search.conversations, search)).toMatchObject({
    success: true, data: { items: [{ runId: "antigravity-run" }], nextCursor: { runId: "antigravity-run" } },
  });

  const cachedRequest = { accountId: "default", providerId: "antigravity", spaceId: "antigravity", goal: "Run from a cached draft" };
  expect(await invoke(olderIOS, CHANNELS.runs.execute, [cachedRequest], "cached-antigravity-send")).toEqual({
    success: false, error: "Update Mains on your iPhone to use this provider.",
  });
});
