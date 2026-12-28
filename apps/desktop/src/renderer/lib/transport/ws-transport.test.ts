import { afterEach, describe, expect, it, vi } from "vitest";
import { WsTransport, type WebSocketLike } from "./ws-transport";
import type { TransportStatus } from "./types";
import { CHANNELS } from "@mains/contracts/channels";

class FakeSocket implements WebSocketLike {
  readyState = 0; // CONNECTING
  sent: string[] = [];
  onopen: ((ev?: unknown) => void) | null = null;
  onclose: ((ev?: unknown) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;

  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.readyState = 3;
    this.onclose?.();
  }

  // ── test drivers ──
  open(): void {
    this.readyState = 1; // OPEN
    this.onopen?.();
  }
  emit(data: unknown): void {
    this.onmessage?.({ data });
  }
  serverClose(): void {
    this.readyState = 3;
    this.onclose?.();
  }
}

function harness(
  options: { invokeTimeoutMs?: number; reconnect?: boolean; token?: string } = {},
) {
  const sockets: FakeSocket[] = [];
  const scheduled: Array<{ fn: () => void; ms: number }> = [];
  const protocolsSeen: Array<string[] | undefined> = [];
  const transport = new WsTransport("ws://test", {
    factory: (_url, protocols) => {
      protocolsSeen.push(protocols);
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    token: options.token,
    schedule: (fn, ms) => { scheduled.push({ fn, ms }); },
    connectTimeoutMs: 0,
    invokeTimeoutMs: options.invokeTimeoutMs ?? 0,
    reconnect: options.reconnect ?? true,
  });
  return { transport, sockets, scheduled, protocolsSeen };
}

const responseFrame = (id: number, data: unknown) =>
  JSON.stringify({ kind: "response", id, result: { success: true, data } });

describe("WsTransport", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("offers the pairing token as a subprotocol", () => {
    const withToken = harness({ token: "secret" });
    withToken.transport.connect();
    expect(withToken.protocolsSeen[0]).toEqual([
      "mains.v1",
      "mains.token.secret",
    ]);

    const without = harness();
    without.transport.connect();
    expect(without.protocolsSeen[0]).toEqual(["mains.v1"]);
  });

  it("transitions connecting → connected on open", () => {
    const { transport, sockets } = harness();
    const seen: TransportStatus[] = [];
    transport.onStatusChange((s) => seen.push(s));

    transport.connect();
    expect(transport.status()).toBe("connecting");

    sockets[0].open();
    expect(transport.status()).toBe("connected");
    expect(seen).toEqual(["connecting", "connected"]);
  });

  it("resolves an invoke when the matching response arrives", async () => {
    const { transport, sockets } = harness();
    transport.connect();
    sockets[0].open();

    const pending = transport.invoke("runs:execute", [{ a: 1 }]);
    expect(JSON.parse(sockets[0].sent[0])).toMatchObject({
      kind: "invoke",
      id: 1,
      channel: "runs:execute",
      args: [{ a: 1 }],
    });

    sockets[0].emit(responseFrame(1, "ok"));
    await expect(pending).resolves.toEqual({ success: true, data: "ok" });
  });

  it("waits beyond the ordinary timeout for PR media uploads", async () => {
    vi.useFakeTimers();
    const { transport, sockets } = harness({ invokeTimeoutMs: 30_000 });
    transport.connect(); sockets[0].open();
    const pending = transport.invoke(CHANNELS.gitFlow.createPr, [{ attachmentIds: ["media"] }]);
    const result = vi.fn(); void pending.then(result);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(result).not.toHaveBeenCalled();
    sockets[0].emit(responseFrame(1, { url: "pr" }));
    await expect(pending).resolves.toEqual({ success: true, data: { url: "pr" } });
    transport.dispose();
  });

  it.each([
    [CHANNELS.gitFlow.generateCommitMessage, 60_000], [CHANNELS.gitFlow.commit, 60_000],
    [CHANNELS.gitFlow.generatePrBody, 90_000], [CHANNELS.gitFlow.createPr, 90_000],
  ])("lets the backend's own limit end %s first", async (channel, backendLimitMs) => {
    vi.useFakeTimers();
    const { transport, sockets } = harness({ invokeTimeoutMs: 30_000 });
    transport.connect(); sockets[0].open();
    const settled = vi.fn(); void transport.invoke(channel, [{}]).then(settled, settled);
    await vi.advanceTimersByTimeAsync(backendLimitMs + 30_000);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled).toHaveBeenCalledOnce();
    transport.dispose();
  });

  it.each(["clone", "chat-worktree"])("waits for a long %s intake without timing out", async (kind) => {
    vi.useFakeTimers();
    const { transport, sockets } = harness({ invokeTimeoutMs: 30_000 });
    transport.connect(); sockets[0].open();
    const pending = transport.invoke(CHANNELS.workspace.createFromSource, [{
      accountId: "account", source: { kind, url: "https://github.com/org/repo.git", targetPath: "/tmp" },
    }]);
    const settled = vi.fn(); void pending.then(settled, settled);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(settled).not.toHaveBeenCalled();
    sockets[0].emit(responseFrame(1, { id: "workspace" }));
    await expect(pending).resolves.toEqual({ success: true, data: { id: "workspace" } });
    transport.dispose();
  });

  it("still rejects a pending clone when the connection closes", async () => {
    const { transport, sockets } = harness({ invokeTimeoutMs: 30_000 });
    transport.connect(); sockets[0].open();
    const pending = transport.invoke(CHANNELS.workspace.createFromSource, [{ source: { kind: "clone" } }]);
    sockets[0].serverClose();
    await expect(pending).rejects.toThrow(/closed/);
    transport.dispose();
  });

  it("queues invokes sent before the socket opens, then flushes", () => {
    const { transport, sockets } = harness();
    transport.connect();

    void transport.invoke("a:b");
    expect(sockets[0].sent).toHaveLength(0); // queued while connecting

    sockets[0].open();
    expect(sockets[0].sent).toHaveLength(1); // flushed on open
  });

  it("dispatches events to channel listeners and stops after unsubscribe", () => {
    const { transport, sockets } = harness();
    transport.connect();
    const seen: unknown[] = [];
    const off = transport.subscribe("runs:ephemeralEvent", (p) => seen.push(p));

    sockets[0].emit(
      JSON.stringify({ kind: "event", channel: "runs:ephemeralEvent", payload: 1 }),
    );
    expect(seen).toEqual([1]);

    off();
    sockets[0].emit(
      JSON.stringify({ kind: "event", channel: "runs:ephemeralEvent", payload: 2 }),
    );
    expect(seen).toEqual([1]);
  });

  it("ignores malformed frames and unknown response ids", async () => {
    const { transport, sockets } = harness();
    transport.connect();
    sockets[0].open();
    const pending = transport.invoke("a:b");

    expect(() => sockets[0].emit("not json")).not.toThrow();
    expect(() => sockets[0].emit(responseFrame(999, "x"))).not.toThrow();

    sockets[0].emit(responseFrame(1, "real"));
    await expect(pending).resolves.toEqual({ success: true, data: "real" });
  });

  it("rejects pending invokes and schedules a reconnect on close", async () => {
    const { transport, sockets, scheduled } = harness();
    transport.connect();
    sockets[0].open();
    const pending = transport.invoke("a:b");

    sockets[0].serverClose();

    await expect(pending).rejects.toThrow(/closed/);
    expect(transport.status()).toBe("reconnecting");
    expect(scheduled).toHaveLength(1);

    scheduled[0].fn(); // fire the backoff
    expect(sockets).toHaveLength(2); // a new socket was opened
  });

  it("ignores a retired socket's late open, close, response and event callbacks", async () => {
    const { transport, sockets, scheduled } = harness();
    transport.connect(); sockets[0].open();
    const old = sockets[0];
    old.serverClose(); scheduled[0].fn(); sockets[1].open();
    const pending = transport.invoke("runs:getAll");
    const settled = vi.fn(); void pending.then(settled, settled);
    const event = vi.fn(); transport.subscribe("runs:statusChanged", event);
    old.open(); old.emit(responseFrame(1, "stale"));
    old.emit(JSON.stringify({ kind: "event", channel: "runs:statusChanged", payload: "stale" }));
    old.serverClose();
    await Promise.resolve();
    expect(transport.status()).toBe("connected");
    expect(settled).not.toHaveBeenCalled();
    expect(event).not.toHaveBeenCalled();
    sockets[1].emit(responseFrame(1, "current"));
    await expect(pending).resolves.toEqual({ success: true, data: "current" });
    transport.dispose();
  });

  it("does not reconnect when disabled", () => {
    const { transport, sockets, scheduled } = harness({ reconnect: false });
    transport.connect();
    sockets[0].open();

    sockets[0].serverClose();

    expect(transport.status()).toBe("offline");
    expect(scheduled).toHaveLength(0);
  });

  it("can enable reconnect after a verified preflight connection", () => {
    const { transport, sockets, scheduled } = harness({ reconnect: false });
    transport.connect();
    sockets[0].open();

    transport.enableReconnect();
    sockets[0].serverClose();

    expect(transport.status()).toBe("reconnecting");
    expect(scheduled).toHaveLength(1);
  });

  it("disposes: closes the socket, goes offline, rejects further invokes", async () => {
    const { transport, sockets } = harness();
    transport.connect();
    sockets[0].open();

    transport.dispose();

    expect(sockets[0].readyState).toBe(3);
    expect(transport.status()).toBe("offline");
    await expect(transport.invoke("a:b")).rejects.toThrow(/disposed/);
  });

  it("times out an invoke that never gets a response", async () => {
    vi.useFakeTimers();
    const { transport, sockets } = harness({
      invokeTimeoutMs: 1000,
      reconnect: false,
    });
    transport.connect();
    sockets[0].open();

    const pending = transport.invoke("a:b");
    const assertion = expect(pending).rejects.toThrow(/timed out/);
    await vi.advanceTimersByTimeAsync(1000);
    await assertion;
  });

  it("does not flush an invoke that timed out while queued", async () => {
    vi.useFakeTimers();
    const { transport, sockets } = harness({
      invokeTimeoutMs: 1000,
      reconnect: false,
    });
    transport.connect();

    const expired = transport.invoke("runs:continue", [{ runId: "expired" }]);
    const expiredAssertion = expect(expired).rejects.toThrow(/timed out/);
    await vi.advanceTimersByTimeAsync(500);

    const active = transport.invoke("runs:continue", [{ runId: "active" }]);
    await vi.advanceTimersByTimeAsync(500);
    await expiredAssertion;

    sockets[0].open();
    expect(sockets[0].sent.map((frame) => JSON.parse(frame))).toEqual([
      expect.objectContaining({ id: 2, args: [{ runId: "active" }] }),
    ]);

    sockets[0].emit(responseFrame(2, "ok"));
    await expect(active).resolves.toEqual({ success: true, data: "ok" });
  });

  it("does not flush queued invokes rejected by a failed connection", async () => {
    const { transport, sockets, scheduled } = harness();
    transport.connect();

    const rejected = transport.invoke("runs:continue", [{ runId: "rejected" }]);
    const rejectedAssertion = expect(rejected).rejects.toThrow(/closed/);
    sockets[0].serverClose();
    await rejectedAssertion;

    const active = transport.invoke("runs:continue", [{ runId: "active" }]);
    scheduled[0].fn();
    sockets[1].open();

    expect(sockets[1].sent.map((frame) => JSON.parse(frame))).toEqual([
      expect.objectContaining({ id: 2, args: [{ runId: "active" }] }),
    ]);

    sockets[1].emit(responseFrame(2, "ok"));
    await expect(active).resolves.toEqual({ success: true, data: "ok" });
  });
});
