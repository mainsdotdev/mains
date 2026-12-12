// @vitest-environment jsdom

import { createElement } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProtocolError, ProtocolErrorCode, SdkError, SdkErrorCode } from "@modelcontextprotocol/client";
import { McpUiMessageRequestSchema } from "@modelcontextprotocol/ext-apps/app-bridge";

const mocks = vi.hoisted(() => ({
  connect: vi.fn(),
  readResource: vi.fn(),
  callTool: vi.fn(),
  sendMessage: vi.fn(),
  openUrl: vi.fn(),
  openExternal: vi.fn(),
  bridges: [] as Array<{
    onrequestdisplaymode?: (request: {
      mode: "inline" | "fullscreen" | "pip";
    }) => Promise<{ mode: string }>;
    oninitialized?: () => void;
    oncalltool?: (request: {
      name: string;
      arguments?: Record<string, unknown>;
    }) => Promise<unknown>;
    onopenlink?: (request: { url: string }) => Promise<unknown>;
    receiveMessage: (request: MessageRequest, signal?: AbortSignal) => Promise<unknown>;
    onupdatemodelcontext?: (context: unknown) => Promise<unknown>;
    close: ReturnType<typeof vi.fn>;
    connect: ReturnType<typeof vi.fn>;
    sendToolInput: ReturnType<typeof vi.fn>;
    sendToolResult: ReturnType<typeof vi.fn>;
    capabilities: Record<string, unknown>;
    getAppCapabilities: ReturnType<typeof vi.fn>;
    setHostContext: ReturnType<typeof vi.fn>;
    teardownResource: ReturnType<typeof vi.fn>;
  }>,
}));

type MessageRequest = { content: unknown; _meta?: Record<string, unknown> };

vi.mock("@/hooks/use-is-dark-mode", () => ({ useIsDarkMode: () => false }));
vi.mock("@/hooks/use-browser-panel", () => ({
  useBrowserPanel: () => ({ openUrl: mocks.openUrl }),
}));
vi.mock(
  "@modelcontextprotocol/ext-apps/app-bridge",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@modelcontextprotocol/ext-apps/app-bridge")
    >()),
    AppBridge: class {
      onrequestdisplaymode?: (request: {
        mode: "inline" | "fullscreen" | "pip";
      }) => Promise<{ mode: string }>;
      oninitialized?: () => void;
      getAppCapabilities = vi.fn();
      setHostContext = vi.fn();
      connect = vi.fn(() => mocks.connect());
      close = vi.fn().mockResolvedValue(undefined);
      sendToolInput = vi.fn().mockResolvedValue(undefined);
      sendToolResult = vi.fn().mockResolvedValue(undefined);
      teardownResource = vi.fn().mockResolvedValue({});
      onmessage!: (
        params: { content: unknown },
        context: { mcpReq: { signal: AbortSignal; _meta?: Record<string, unknown> } },
      ) => Promise<unknown>;
      receiveMessage(request: MessageRequest, signal = new AbortController().signal) {
        const params = McpUiMessageRequestSchema.shape.params.parse({ role: "user", ...request });
        return this.onmessage(params, { mcpReq: { signal, _meta: request._meta } });
      }
      capabilities: Record<string, unknown>;
      constructor(
        _client: unknown,
        _info: unknown,
        capabilities: Record<string, unknown>,
      ) {
        this.capabilities = capabilities;
        mocks.bridges.push(this);
      }
    },
    PostMessageTransport: class {},
    buildAllowAttribute: () => "",
  }),
);

import { McpAppDisplay } from "./mcp-app-display";

const app = {
  server: "codex_apps",
  tool: "show_map",
  resourceUri: "ui://maps/results.html",
  originCallId: "call-1",
  connectorId: "maps",
  linkId: "account-2",
};

function renderApp(
  availableDisplayModes?: string[],
  preferredModelDisplayMode?: "inline" | "fullscreen",
) {
  mocks.readResource.mockResolvedValue({
    success: true,
    data: {
      url: "about:blank",
      mimeType: "text/html;profile=mcp-app",
      meta: { availableDisplayModes },
    },
  });
  render(
    createElement(McpAppDisplay, {
      runId: "run-1",
      app: { ...app, preferredModelDisplayMode },
      input: {},
      title: "Trip map",
    }),
  );
}

beforeEach(() => {
  mocks.connect.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal("__APP_VERSION__", "0.12.0");
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callback(0);
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  Object.defineProperty(window, "api", {
    configurable: true,
    value: {
      mcpApps: {
        readResource: mocks.readResource,
        callTool: mocks.callTool,
        sendMessage: mocks.sendMessage,
      },
      shell: { openExternal: mocks.openExternal },
    },
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  mocks.bridges.length = 0;
});

describe("MCP App tool synchronization", () => {
  const props = {
    runId: "run-1",
    presentation: "page" as const,
    panelDisplayMode: "inline" as const,
    app,
    input: { origin: "IST" },
    title: "Flights",
  };
  const output = {
    content: [],
    structuredContent: { flights: ["IST → TYO"] },
    _meta: { searchId: "search-1" },
  };

  it("binds the resource and UI callbacks to one environment and retires the old bridge on change", async () => {
    mocks.readResource.mockResolvedValue({ success: true, data: {
      url: "about:blank", mimeType: "text/html;profile=mcp-app", meta: { availableDisplayModes: ["inline", "fullscreen"] },
    } });
    mocks.callTool.mockResolvedValue({ success: true, data: { content: [] } });
    const display = (environmentId: string) => createElement(McpAppDisplay, {
      ...props, app: { ...app, environmentId }, output,
    });
    const view = render(display("local"));
    await waitFor(() => expect(mocks.bridges).toHaveLength(1));
    const local = mocks.bridges[0];
    expect(mocks.readResource).toHaveBeenCalledWith(expect.objectContaining({ environmentId: "local" }));
    await act(async () => { await local.oncalltool?.({ name: "lookup" }); });
    expect(mocks.callTool).toHaveBeenCalledWith(expect.objectContaining({ environmentId: "local" }));
    view.rerender(display("remote"));
    await waitFor(() => expect(mocks.bridges).toHaveLength(2));
    expect(local.close).toHaveBeenCalledOnce();
    expect(mocks.readResource).toHaveBeenLastCalledWith(expect.objectContaining({ environmentId: "remote" }));
    await expect(local.oncalltool?.({ name: "lookup" })).rejects.toThrow("closed");
    await act(async () => { await mocks.bridges[1].oncalltool?.({ name: "lookup" }); });
    expect(mocks.callTool).toHaveBeenLastCalledWith(expect.objectContaining({ environmentId: "remote" }));
    expect(mocks.callTool).toHaveBeenCalledTimes(2);
  });

  it.each([
    new ProtocolError(ProtocolErrorCode.InternalError, "Could not save the draft"),
    new SdkError(SdkErrorCode.RequestTimeout, "App save timed out"),
  ])("keeps a failed app state save visible to the suspend/close barrier and allows retry (%s)", async (error) => {
    mocks.readResource.mockResolvedValue({ success: true, data: { url: "about:blank", mimeType: "text/html;profile=mcp-app", meta: { availableDisplayModes: ["inline", "fullscreen"] } } });
    let prepare!: () => Promise<void>;
    render(createElement(McpAppDisplay, { ...props, output,
      registerBeforeSuspend: (callback) => { prepare = callback; return () => {}; } }));
    await waitFor(() => expect(mocks.bridges).toHaveLength(1));
    const bridge = mocks.bridges[0];
    act(() => bridge.oninitialized?.());
    bridge.teardownResource.mockRejectedValueOnce(error);
    await expect(prepare()).rejects.toBe(error);
    expect(screen.getByTitle("Flights interactive app")).toBeTruthy();
    expect(bridge.close).not.toHaveBeenCalled();
    await expect(prepare()).resolves.toBeUndefined();
    expect(bridge.teardownResource).toHaveBeenCalledTimes(2);
  });

  it("allows teardown when an initialized app explicitly does not implement the optional method", async () => {
    mocks.readResource.mockResolvedValue({ success: true, data: { url: "about:blank", mimeType: "text/html;profile=mcp-app", meta: { availableDisplayModes: ["inline", "fullscreen"] } } });
    let prepare!: () => Promise<void>;
    render(createElement(McpAppDisplay, { ...props, output,
      registerBeforeSuspend: (callback) => { prepare = callback; return () => {}; } }));
    await waitFor(() => expect(mocks.bridges).toHaveLength(1));
    const bridge = mocks.bridges[0];
    act(() => bridge.oninitialized?.());
    bridge.teardownResource.mockRejectedValueOnce(new ProtocolError(ProtocolErrorCode.MethodNotFound, "Unsupported method"));
    await expect(prepare()).resolves.toBeUndefined();
  });

  it("shows a readable fallback for an omitted bootstrap result without creating an iframe or bridge", () => {
    render(
      createElement(McpAppDisplay, {
        ...props,
        output: {
          content: [{ type: "text", text: "Flight preview" }],
          structuredContentOmitted: true,
          _meta: { token: "private-token" },
        },
      }),
    );
    expect(screen.getByRole("status").textContent).toContain("too large");
    expect(screen.getByText("Flight preview")).toBeTruthy();
    expect(screen.queryByTitle("Flights interactive app")).toBeNull();
    expect(screen.queryByText(/private-token/)).toBeNull();
    expect(mocks.readResource).not.toHaveBeenCalled();
    expect(mocks.bridges).toHaveLength(0);
  });

  it("replaces a running widget with the incomplete result and recovers on the next full result", async () => {
    const { view, iframe, bridge } = await renderFlights();
    view.rerender(
      createElement(McpAppDisplay, {
        ...props,
        output: {
          content: [{ type: "text", text: "Partial flight summary" }],
          structuredContentOmitted: true,
        },
      }),
    );
    expect(screen.queryByTitle("Flights interactive app")).toBeNull();
    expect(screen.getByText("Partial flight summary")).toBeTruthy();
    expect(bridge.close).toHaveBeenCalledOnce();
    view.rerender(createElement(McpAppDisplay, { ...props, output }));
    await screen.findByTitle("Flights interactive app");
    await waitFor(() => expect(mocks.bridges).toHaveLength(2));
    expect(screen.getByTitle("Flights interactive app")).not.toBe(iframe);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("keeps a widget usable while explaining an omitted tool callback result", async () => {
    const { iframe, bridge } = await renderFlights();
    mocks.callTool.mockResolvedValue({
      success: true,
      data: {
        content: [{ type: "text", text: "Available callback text" }],
        structuredContentOmitted: true,
        structuredContent: { stale: true },
        _meta: { token: "hidden" },
      },
    });
    let result: any;
    await act(async () => {
      result = await bridge.oncalltool?.({ name: "lookup" });
    });
    expect(result).toMatchObject({
      structuredContentOmitted: true,
      content: [{ type: "text", text: "Available callback text" }],
    });
    expect(result).not.toHaveProperty("structuredContent");
    expect(result).not.toHaveProperty("isError");
    expect(screen.getByRole("status").textContent).toContain("too large");
    expect(screen.getByText("Available callback text")).toBeTruthy();
    expect(screen.queryByText(/hidden/)).toBeNull();
    expect(screen.getByTitle("Flights interactive app")).toBe(iframe);
    mocks.callTool.mockResolvedValue({ success: true, data: output });
    await act(async () => {
      await bridge.oncalltool?.({ name: "lookup", arguments: { limit: 10 } });
    });
    expect(screen.queryByRole("status")).toBeNull();
    expect(bridge.close).not.toHaveBeenCalled();
  });

  it("preserves omitted callback results on the compatibility wire as usable text", async () => {
    const { iframe, postMessage } = await renderFlights();
    mocks.callTool.mockResolvedValue({
      success: true,
      data: {
        content: [{ type: "text", text: "Compatibility preview" }],
        structuredContentOmitted: true,
      },
    });
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: iframe.contentWindow,
          data: {
            type: "mains:mcp-app-request",
            id: 18,
            method: "tools/call",
            params: { name: "lookup" },
          },
        }),
      );
    });
    expect(postMessage).toHaveBeenCalledWith(
      {
        type: "mains:mcp-app-response",
        id: 18,
        result: {
          content: [{ type: "text", text: "Compatibility preview" }],
          structuredContentOmitted: true,
        },
      },
      "*",
    );
    expect(screen.getByText("Compatibility preview")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("too large");
  });

  it("starts initial and reloaded panels on an inert document while the resource is loading", async () => {
    mocks.readResource.mockImplementation(() => new Promise(() => undefined));
    const initial = render(createElement(McpAppDisplay, props));
    expect(
      screen.getByTitle("Flights interactive app").getAttribute("src"),
    ).toBe("about:blank");
    expect(mocks.bridges).toHaveLength(0);
    initial.unmount();

    render(createElement(McpAppDisplay, props));
    expect(
      screen.getByTitle("Flights interactive app").getAttribute("src"),
    ).toBe("about:blank");
    expect(mocks.bridges).toHaveLength(0);
  });

  async function renderFlights(onRequestClose?: () => Promise<void>) {
    mocks.readResource.mockResolvedValue({
      success: true,
      data: {
        url: "about:blank",
        meta: { availableDisplayModes: ["inline", "fullscreen"] },
      },
    });
    const view = render(createElement(McpAppDisplay, { ...props, onRequestClose }));
    const iframe = await screen.findByTitle<HTMLIFrameElement>(
      "Flights interactive app",
    );
    await waitFor(() => expect(mocks.bridges).toHaveLength(1));
    await waitFor(() => expect(iframe.getAttribute("src")).toBe("about:blank"));
    const postMessage = vi
      .spyOn(iframe.contentWindow!, "postMessage")
      .mockImplementation(() => undefined);
    return { view, iframe, postMessage, bridge: mocks.bridges[0] };
  }

  it("accepts a close request only from the app's own iframe", async () => {
    const closeTab = vi.fn(async () => {});
    const { iframe } = await renderFlights(closeTab);
    const data = { type: "mains:mcp-app-request", id: 1, method: "mains/request-close", params: {} };

    act(() => window.dispatchEvent(new MessageEvent("message", { source: window, data })));
    expect(closeTab).not.toHaveBeenCalled();
    act(() => window.dispatchEvent(new MessageEvent("message", { source: iframe.contentWindow, data })));
    expect(closeTab).toHaveBeenCalledOnce();
  });

  function compatibilityReady(
    iframe: HTMLIFrameElement,
    source = iframe.contentWindow,
  ) {
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source,
          data: { type: "mains:mcp-app-ready" },
        }),
      );
    });
  }

  it("ignores a retired bridge's late initialization after its resource is replaced", async () => {
    const { view, bridge } = await renderFlights();
    view.rerender(createElement(McpAppDisplay, { ...props, app: { ...app, resourceUri: "ui://maps/replacement.html" } }));
    await waitFor(() => expect(mocks.bridges).toHaveLength(2));
    act(() => bridge.oninitialized?.());
    expect(bridge.sendToolInput).not.toHaveBeenCalled();
    expect(bridge.sendToolResult).not.toHaveBeenCalled();
    expect(mocks.bridges[1].sendToolInput).not.toHaveBeenCalled();
    act(() => mocks.bridges[1].oninitialized?.());
    expect(mocks.bridges[1].sendToolInput).toHaveBeenCalledOnce();
    await expect(bridge.oncalltool?.({ name: "do-not-run" })).rejects.toThrow("closed");
    expect(mocks.callTool).not.toHaveBeenCalled();
  });

  it.each(["resolve", "reject"] as const)("ignores a retired connection's late %s without navigating or failing its replacement", async (receipt) => {
    let resolve!: () => void, reject!: (error: Error) => void;
    mocks.connect.mockImplementationOnce(() => new Promise<void>((yes, no) => { resolve = yes; reject = no; }));
    const resource = (id: string) => ({ success: true, data: { url: `mains-mcp-app://resource/${id}`, meta: { availableDisplayModes: ["fullscreen"] } } });
    mocks.readResource.mockResolvedValueOnce(resource("first")).mockResolvedValueOnce(resource("next"));
    const view = render(createElement(McpAppDisplay, props));
    await waitFor(() => expect(mocks.bridges).toHaveLength(1));
    view.rerender(createElement(McpAppDisplay, { ...props, app: { ...app, resourceUri: "ui://maps/next" } }));
    await waitFor(() => expect(mocks.bridges).toHaveLength(2));
    const frame = screen.getByTitle("Flights interactive app");
    await waitFor(() => expect(frame.getAttribute("src")).toBe("mains-mcp-app://resource/next"));
    await act(async () => { if (receipt === "resolve") resolve(); else reject(new Error("Retired connection failed")); });
    expect(frame.getAttribute("src")).toBe("mains-mcp-app://resource/next");
    expect(screen.queryByText("Retired connection failed")).toBeNull();
    expect(mocks.bridges[1].close).not.toHaveBeenCalled();
  });

  it.each(["resolve", "reject"] as const)("ignores an obsolete resource lookup's late %s", async (receipt) => {
    const resource = (id: string) => ({ success: true, data: { url: `mains-mcp-app://resource/${id}`, meta: { availableDisplayModes: ["fullscreen"] } } });
    let resolve!: (value: ReturnType<typeof resource>) => void, reject!: (error: Error) => void;
    mocks.readResource.mockImplementationOnce(() => new Promise((yes, no) => { resolve = yes; reject = no; }))
      .mockResolvedValueOnce(resource("next"));
    const view = render(createElement(McpAppDisplay, props));
    view.rerender(createElement(McpAppDisplay, { ...props, app: { ...app, resourceUri: "ui://maps/next" } }));
    await waitFor(() => expect(mocks.bridges).toHaveLength(1));
    const frame = screen.getByTitle("Flights interactive app");
    await waitFor(() => expect(frame.getAttribute("src")).toBe("mains-mcp-app://resource/next"));
    await act(async () => { if (receipt === "resolve") resolve(resource("first")); else reject(new Error("Obsolete resource failed")); });
    expect(frame.getAttribute("src")).toBe("mains-mcp-app://resource/next");
    expect(screen.queryByText("Obsolete resource failed")).toBeNull();
    expect(mocks.bridges).toHaveLength(1);
  });

  it.each([
    [{ type: "text", text: "2026-10-12T14:59:37.924Z" }],
    '[{"type":"text","text":"2026-10-12T14:59:37.924Z"}]',
    "2026-10-12T14:59:37.924Z",
  ])("sends legacy text-only results to the app as MCP content blocks", async (legacyOutput) => {
    const { view, bridge } = await renderFlights();
    view.rerender(createElement(McpAppDisplay, { ...props, output: legacyOutput }));
    act(() => bridge.oninitialized?.());
    expect(bridge.sendToolResult).toHaveBeenCalledExactlyOnceWith({
      content: [{ type: "text", text: "2026-10-12T14:59:37.924Z" }],
    });
    expect(mocks.readResource).toHaveBeenCalledOnce();
  });

  it.each([false, 0, "", ["IST", "TYO"]].map((value) => ({ value })))(
    "wraps $value for MCP Apps and keeps the original value for the compatibility API",
    async ({ value }) => {
      const { view, iframe, postMessage, bridge } = await renderFlights();
      compatibilityReady(iframe);
      act(() => bridge.oninitialized?.());
      const content = [{ type: "text", text: "Fallback" }];
      const result = { content, structuredContent: value };
      view.rerender(createElement(McpAppDisplay, { ...props, output: result }));
      expect(bridge.sendToolResult).toHaveBeenCalledExactlyOnceWith({
        content, structuredContent: { result: value },
      });
      expect(postMessage).toHaveBeenCalledWith({
        type: "mains:mcp-app-globals",
        globals: { toolOutput: value, toolResponseMetadata: undefined },
      }, "*");
      mocks.callTool.mockResolvedValueOnce({ success: true, data: { content: [], structuredContent: value } });
      await act(async () => {
        await expect(bridge.oncalltool?.({ name: "lookup" })).resolves.toEqual({
          content: [{ type: "text", text: JSON.stringify(value) }],
          structuredContent: { result: value },
        });
      });
    },
  );

  it("keeps text output when Codex reports no structured content", async () => {
    const { view, iframe, postMessage, bridge } = await renderFlights();
    compatibilityReady(iframe);
    act(() => bridge.oninitialized?.());
    const content = [{ type: "text", text: "Fallback" }];
    view.rerender(createElement(McpAppDisplay, { ...props, output: { content, structuredContent: null } }));
    expect(bridge.sendToolResult).toHaveBeenCalledExactlyOnceWith({ content });
    expect(postMessage).toHaveBeenCalledWith({
      type: "mains:mcp-app-globals",
      globals: { toolOutput: content, toolResponseMetadata: undefined },
    }, "*");
  });

  it("renders a late result in a compatibility app without reloading or a standard handshake", async () => {
    const { view, iframe, postMessage, bridge } = await renderFlights();
    // A compatibility widget displays results from globals; it never initializes AppBridge.
    postMessage.mockImplementation((message) => {
      if (
        message.type !== "mains:mcp-app-globals" ||
        !("toolOutput" in message.globals)
      )
        return;
      iframe.contentDocument!.body.textContent =
        message.globals.toolOutput?.flights?.join(", ") ?? "";
    });
    fireEvent.load(iframe);
    compatibilityReady(iframe);
    expect(iframe.contentDocument!.body.textContent).toBe("");
    postMessage.mockClear();

    view.rerender(createElement(McpAppDisplay, { ...props, output }));

    expect(iframe.contentDocument!.body.textContent).toBe("IST → TYO");
    expect(postMessage).toHaveBeenCalledWith(
      {
        type: "mains:mcp-app-globals",
        globals: {
          toolOutput: output.structuredContent,
          toolResponseMetadata: output._meta,
        },
      },
      "*",
    );
    expect(
      postMessage.mock.calls.some(
        ([message]) => message.globals && "widgetState" in message.globals,
      ),
    ).toBe(false);
    expect(screen.getByTitle("Flights interactive app")).toBe(iframe);
    expect(mocks.readResource).toHaveBeenCalledOnce();
    expect(mocks.bridges).toHaveLength(1);
    expect(bridge.sendToolResult).not.toHaveBeenCalled();
  });

  it("updates compatibility tool arguments without replaying bootstrap state", async () => {
    const { view, iframe, postMessage, bridge } = await renderFlights();
    compatibilityReady(iframe);
    postMessage.mockClear();
    const input = { origin: "IST", destination: "TYO" };

    view.rerender(createElement(McpAppDisplay, { ...props, input }));

    expect(postMessage).toHaveBeenCalledExactlyOnceWith(
      {
        type: "mains:mcp-app-globals",
        globals: {
          toolInput: input,
        },
      },
      "*",
    );
    expect(bridge.sendToolInput).not.toHaveBeenCalled();
    view.rerender(
      createElement(McpAppDisplay, { ...props, input: { ...input } }),
    );
    expect(postMessage).toHaveBeenCalledTimes(1);
  });

  it("flushes the latest data when compatibility readiness arrives after the result", async () => {
    const { view, iframe, postMessage, bridge } = await renderFlights();
    const input = { origin: "IST", destination: "TYO" };
    view.rerender(createElement(McpAppDisplay, { ...props, input, output }));
    expect(postMessage).not.toHaveBeenCalled();

    compatibilityReady(iframe);

    expect(postMessage).toHaveBeenCalledWith(
      {
        type: "mains:mcp-app-globals",
        globals: expect.objectContaining({
          toolInput: input,
          toolOutput: output.structuredContent,
          toolResponseMetadata: output._meta,
        }),
      },
      "*",
    );
    expect(bridge.sendToolInput).not.toHaveBeenCalled();
    expect(bridge.sendToolResult).not.toHaveBeenCalled();
  });

  it("still delivers the latest data through the standard bridge when it initializes later", async () => {
    const { view, iframe, postMessage, bridge } = await renderFlights();
    compatibilityReady(iframe);
    view.rerender(createElement(McpAppDisplay, { ...props, output }));
    act(() => bridge.oninitialized?.());
    expect(bridge.sendToolInput).toHaveBeenCalledExactlyOnceWith({
      arguments: props.input,
    });
    expect(bridge.sendToolResult).toHaveBeenCalledExactlyOnceWith(output);
    postMessage.mockClear();
    bridge.sendToolResult.mockClear();

    view.rerender(
      createElement(McpAppDisplay, { ...props, output: { ...output } }),
    );
    expect(postMessage).not.toHaveBeenCalled();
    expect(bridge.sendToolResult).not.toHaveBeenCalled();
    const nextOutput = {
      ...output,
      structuredContent: { flights: ["IST → LHR"] },
    };
    view.rerender(
      createElement(McpAppDisplay, { ...props, output: nextOutput }),
    );
    expect(bridge.sendToolResult).toHaveBeenCalledExactlyOnceWith(nextOutput);
    expect(postMessage).toHaveBeenCalledExactlyOnceWith(
      {
        type: "mains:mcp-app-globals",
        globals: {
          toolOutput: nextOutput.structuredContent,
          toolResponseMetadata: nextOutput._meta,
        },
      },
      "*",
    );
  });

  it("delivers results when the standard bridge initializes before the compatibility shim", async () => {
    const { view, iframe, postMessage, bridge } = await renderFlights();
    act(() => bridge.oninitialized?.());
    view.rerender(createElement(McpAppDisplay, { ...props, output }));
    expect(bridge.sendToolResult).toHaveBeenCalledExactlyOnceWith(output);
    expect(postMessage).not.toHaveBeenCalled();

    compatibilityReady(iframe);
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        globals: expect.objectContaining({
          toolOutput: output.structuredContent,
        }),
      }),
      "*",
    );
    expect(bridge.sendToolResult).toHaveBeenCalledTimes(1);
  });

  it("waits for the replacement document's own readiness before forwarding updates", async () => {
    const { view, iframe, bridge } = await renderFlights();
    compatibilityReady(iframe);
    mocks.readResource.mockResolvedValue({
      success: true,
      data: {
        url: "about:blank#replacement",
        meta: { availableDisplayModes: ["inline", "fullscreen"] },
      },
    });
    const nextProps = {
      ...props,
      app: { ...app, resourceUri: "ui://maps/another.html" },
    };
    view.rerender(createElement(McpAppDisplay, nextProps));
    await waitFor(() =>
      expect(iframe.getAttribute("src")).toBe("about:blank#replacement"),
    );
    expect(bridge.close).toHaveBeenCalledOnce();
    const postMessage = vi
      .spyOn(iframe.contentWindow!, "postMessage")
      .mockImplementation(() => undefined);
    view.rerender(createElement(McpAppDisplay, { ...nextProps, output }));
    expect(postMessage).not.toHaveBeenCalled();

    compatibilityReady(iframe);
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        globals: expect.objectContaining({
          toolOutput: output.structuredContent,
        }),
      }),
      "*",
    );
    expect(mocks.bridges[1].sendToolResult).not.toHaveBeenCalled();
  });

  it("ignores readiness from another window", async () => {
    const { view, iframe, postMessage } = await renderFlights();
    compatibilityReady(iframe, window);
    view.rerender(createElement(McpAppDisplay, { ...props, output }));
    expect(postMessage).not.toHaveBeenCalled();
    compatibilityReady(iframe);
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        globals: expect.objectContaining({
          toolOutput: output.structuredContent,
        }),
      }),
      "*",
    );
  });
});

describe("MCP App display modes", () => {
  it("starts the bridge when an initially unavailable iframe browsing context becomes ready", async () => {
    const original = Object.getOwnPropertyDescriptor(
      HTMLIFrameElement.prototype,
      "contentWindow",
    )!.get!;
    let ready = false;
    const getter = vi
      .spyOn(HTMLIFrameElement.prototype, "contentWindow", "get")
      .mockImplementation(function (this: HTMLIFrameElement) {
        return ready ? original.call(this) : null;
      });
    mocks.readResource.mockResolvedValue({
      success: true,
      data: {
        url: "about:blank",
        meta: { availableDisplayModes: ["inline", "fullscreen"] },
      },
    });
    const props = {
      sessionId: "app-session",
      presentation: "page" as const,
      panelDisplayMode: "fullscreen" as const,
      app,
      input: {},
      title: "MagicPath",
      isActive: false,
    };
    const view = render(createElement(McpAppDisplay, props));
    try {
      await waitFor(() =>
        expect(screen.queryByText("Loading app…")).toBeNull(),
      );
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(mocks.bridges).toHaveLength(1);
      expect(mocks.bridges[0].connect).not.toHaveBeenCalled();
      ready = true;
      view.rerender(createElement(McpAppDisplay, { ...props, isActive: true }));
      fireEvent.load(screen.getByTitle("MagicPath interactive app"));
      await waitFor(() => expect(mocks.bridges).toHaveLength(1));
      await waitFor(() =>
        expect(mocks.bridges[0].connect).toHaveBeenCalledOnce(),
      );
      await waitFor(() =>
        expect(
          screen.getByTitle("MagicPath interactive app").getAttribute("src"),
        ).toBe("about:blank"),
      );
      view.rerender(
        createElement(McpAppDisplay, { ...props, isActive: false }),
      );
      view.rerender(createElement(McpAppDisplay, { ...props, isActive: true }));
      expect(mocks.bridges).toHaveLength(1);
      expect(mocks.bridges[0].close).not.toHaveBeenCalled();
    } finally {
      getter.mockRestore();
    }
  });

  it.each(["timeout", "unmount"])(
    "ends iframe readiness waiting on %s",
    async (end) => {
      vi.useFakeTimers();
      const getter = vi
        .spyOn(HTMLIFrameElement.prototype, "contentWindow", "get")
        .mockReturnValue(null);
      mocks.readResource.mockResolvedValue({
        success: true,
        data: {
          url: "about:blank",
          meta: { availableDisplayModes: ["fullscreen"] },
        },
      });
      const view = render(
        createElement(McpAppDisplay, {
          sessionId: "app-session",
          presentation: "page",
          app,
          input: {},
          title: "MagicPath",
        }),
      );
      try {
        await act(async () => {
          await Promise.resolve();
        });
        expect(mocks.bridges).toHaveLength(1);
        expect(mocks.bridges[0].connect).not.toHaveBeenCalled();
        if (end === "unmount") view.unmount();
        act(() => vi.advanceTimersByTime(10_000));
        if (end === "timeout")
          expect(
            screen.getByText(/The app frame could not start/),
          ).toBeTruthy();
        else expect(mocks.bridges[0].close).toHaveBeenCalledOnce();
        expect(mocks.bridges[0].connect).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        view.unmount();
        getter.mockRestore();
        vi.useRealTimers();
      }
    },
  );

  it("keeps a tool-opened canvas connected through panel changes and resolves its bare UI tools", async () => {
    mocks.readResource.mockResolvedValue({
      success: true,
      data: {
        url: "about:blank",
        meta: { availableDisplayModes: ["inline", "fullscreen"] },
      },
    });
    mocks.callTool.mockResolvedValue({ success: true, data: { content: [] } });
    const changeMode = vi.fn();
    const props = {
      resourceRunId: "source-run",
      runId: "source-run",
      presentation: "page" as const,
      panelDisplayMode: "inline" as const,
      onDisplayModeChange: changeMode,
      onMessage: vi.fn(),
      app: {
        ...app,
        tool: "magicpath.open_magicpath_canvas",
        resourceUri: "ui://magicpath/canvas",
      },
      input: {},
      title: "MagicPath",
    };
    const view = render(createElement(McpAppDisplay, props));
    const iframe = await screen.findByTitle("MagicPath interactive app");
    await waitFor(() => expect(mocks.bridges).toHaveLength(1));
    const bridge = mocks.bridges[0];
    act(() => bridge.oninitialized?.());
    await bridge.oncalltool?.({
      name: "create_canvas_app_session",
      arguments: { projectId: "existing-project" },
    });
    expect(mocks.callTool).toHaveBeenLastCalledWith(
      expect.objectContaining({
        runId: "source-run",
        tool: "magicpath.create_canvas_app_session",
        arguments: { projectId: "existing-project" },
      }),
    );
    await act(async () => {
      expect(
        await bridge.onrequestdisplaymode?.({ mode: "fullscreen" }),
      ).toEqual({ mode: "fullscreen" });
    });
    expect(changeMode).toHaveBeenCalledWith("fullscreen");
    view.rerender(
      createElement(McpAppDisplay, {
        ...props,
        runId: "next-chat",
        panelDisplayMode: "fullscreen",
      }),
    );
    await bridge.oncalltool?.({ name: "create_canvas_app_session" });
    expect(mocks.callTool).toHaveBeenLastCalledWith(
      expect.objectContaining({
        runId: "source-run",
        tool: "magicpath.create_canvas_app_session",
      }),
    );
    expect(screen.getByTitle("MagicPath interactive app")).toBe(iframe);
    expect(mocks.readResource).toHaveBeenCalledTimes(1);
    expect(mocks.bridges).toHaveLength(1);
    expect(bridge.close).not.toHaveBeenCalled();
  });

  it("keeps the app document connected when its draft becomes a real conversation", async () => {
    mocks.readResource.mockResolvedValue({
      success: true,
      data: {
        url: "about:blank",
        meta: { availableDisplayModes: ["fullscreen"] },
      },
    });
    mocks.callTool.mockResolvedValue({ success: true, data: { content: [] } });
    const firstMessage = vi.fn().mockResolvedValue(undefined);
    const nextMessage = vi.fn().mockResolvedValue(undefined);
    const updateContext = vi
      .fn()
      .mockResolvedValue({
        updateId: "update-1",
        content: [{ type: "text", text: "Canvas 1" }],
      });
    const props = {
      sessionId: "app-session",
      presentation: "page" as const,
      app: { ...app, originCallId: undefined },
      input: {},
      title: "MagicPath",
      onMessage: firstMessage,
      onModelContextChange: updateContext,
      modelContext: null,
    };
    const page = render(createElement(McpAppDisplay, props));
    const iframe = await screen.findByTitle("MagicPath interactive app");
    await waitFor(() => expect(mocks.bridges).toHaveLength(1));
    const bridge = mocks.bridges[0];
    act(() => bridge.oninitialized?.());
    expect(bridge.capabilities.message).toEqual({ text: {} });
    expect(bridge.capabilities.experimental).toEqual({
      "openai/modelContext": {},
      "openai/message": {},
    });
    let firstSend!: Promise<unknown>;
    act(() => {
      firstSend = bridge.receiveMessage({
        content: [{ type: "text", text: "Start from the canvas" }],
      });
    });
    expect(firstMessage).not.toHaveBeenCalled();
    expect(
      (
        (await screen.findByRole("textbox", {
          name: "App prompt",
        })) as HTMLTextAreaElement
      ).value,
    ).toBe("Start from the canvas");
    await userEvent.setup().click(screen.getByRole("button", { name: "Send" }));
    await firstSend;
    expect(firstMessage).toHaveBeenCalledWith(
      [{ type: "text", text: "Start from the canvas" }],
      {},
    );
    // The browser callback changes with the composer owner, too.
    mocks.openUrl = vi.fn();
    page.rerender(
      createElement(McpAppDisplay, {
        ...props,
        runId: "real-run",
        onMessage: nextMessage,
        modelContext: {
          updateId: "update-1",
          content: [{ type: "text" as const, text: "Canvas 1" }],
        },
      }),
    );
    expect(screen.getByTitle("MagicPath interactive app")).toBe(iframe);
    expect(mocks.bridges).toHaveLength(1);
    expect(bridge.close).not.toHaveBeenCalled();
    expect(mocks.readResource).toHaveBeenCalledTimes(1);
    let nextSend!: Promise<unknown>;
    act(() => {
      nextSend = bridge.receiveMessage({
        content: [{ type: "text", text: "Another idea" }],
        _meta: { "openai/message": { target: "new" } },
      });
    });
    const user = userEvent.setup();
    const editor = await screen.findByRole("textbox", { name: "App prompt" });
    expect(nextMessage).not.toHaveBeenCalled();
    expect(screen.getByText("This will start a new chat.")).toBeTruthy();
    await user.clear(editor);
    expect(
      (screen.getByRole("button", { name: "Send" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    await user.type(editor, "My edited idea");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await nextSend;
    expect(nextMessage).toHaveBeenCalledWith(
      [{ type: "text", text: "My edited idea" }],
      { target: "new" },
    );
    await bridge.oncalltool?.({ name: "show_map" });
    expect(mocks.callTool).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "app-session", runId: "real-run" }),
    );
    expect(
      await bridge.onupdatemodelcontext?.({
        content: [{ type: "text", text: "Canvas 1" }],
      }),
    ).toEqual({ _meta: { "openai/modelContext": { updateId: "update-1" } } });
    page.rerender(
      createElement(McpAppDisplay, {
        ...props,
        runId: "real-run",
        onMessage: nextMessage,
        modelContext: null,
      }),
    );
    expect(bridge.setHostContext).toHaveBeenLastCalledWith(
      expect.objectContaining({
        "openai/modelContext": null,
        displayMode: "fullscreen",
        toolInfo: expect.any(Object),
      }),
    );
    expect(mocks.bridges).toHaveLength(1);
  });

  it("reports a failed UI message instead of acknowledging it as sent", async () => {
    mocks.readResource.mockResolvedValue({
      success: true,
      data: {
        url: "about:blank",
        meta: { availableDisplayModes: ["fullscreen"] },
      },
    });
    render(
      createElement(McpAppDisplay, {
        sessionId: "app-session",
        presentation: "page",
        app,
        input: {},
        title: "Canvas",
        onMessage: vi
          .fn()
          .mockRejectedValue(new Error("Wait for the current response")),
      }),
    );
    await screen.findByTitle("Canvas interactive app");
    await waitFor(() => expect(mocks.bridges).toHaveLength(1));
    let sent!: Promise<unknown>;
    act(() => {
      sent = mocks.bridges[0].receiveMessage({
        content: [{ type: "text", text: "Next" }],
      });
    });
    const rejected = expect(sent).rejects.toThrow(
      "Wait for the current response",
    );
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Send" }));
    await rejected;
  });

  it.each(["Cancel", "Escape", "Close"])(
    "sends nothing when the user dismisses the preview with %s",
    async (dismiss) => {
      mocks.readResource.mockResolvedValue({
        success: true,
        data: {
          url: "about:blank",
          meta: { availableDisplayModes: ["fullscreen"] },
        },
      });
      const onMessage = vi.fn();
      render(
        createElement(McpAppDisplay, {
          sessionId: "app-session",
          presentation: "page",
          app,
          input: {},
          title: "Canva",
          onMessage,
        }),
      );
      await screen.findByTitle("Canva interactive app");
      await waitFor(() => expect(mocks.bridges).toHaveLength(1));
      let sent!: Promise<unknown>;
      act(() => {
        sent = mocks.bridges[0].receiveMessage({
          content: [{ type: "text", text: "Design a presentation" }],
        });
      });
      const editor = await screen.findByRole("textbox", { name: "App prompt" });
      expect(document.activeElement).toBe(editor);
      const user = userEvent.setup();
      if (dismiss === "Escape") await user.keyboard("{Escape}");
      else
        await user.click(
          screen.getByRole("button", {
            name: dismiss === "Close" ? "Cancel app prompt" : "Cancel",
          }),
        );
      expect(await sent).toEqual({ isError: true });
      expect(onMessage).not.toHaveBeenCalled();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(mocks.bridges[0].close).not.toHaveBeenCalled();
    },
  );

  it("cancels pending previews on RPC abort or navigation and rejects overlapping app requests", async () => {
    mocks.readResource.mockResolvedValue({
      success: true,
      data: {
        url: "about:blank",
        meta: { availableDisplayModes: ["fullscreen"] },
      },
    });
    const onMessage = vi.fn();
    const page = render(
      createElement(McpAppDisplay, {
        sessionId: "app-session",
        presentation: "page",
        app,
        input: {},
        title: "Canva",
        onMessage,
      }),
    );
    await screen.findByTitle("Canva interactive app");
    await waitFor(() => expect(mocks.bridges).toHaveLength(1));
    const bridge = mocks.bridges[0];
    const controller = new AbortController();
    const request = { content: [{ type: "text", text: "Review this" }] };
    let sent!: Promise<unknown>;
    act(() => {
      sent = bridge.receiveMessage(request, controller.signal);
    });
    await screen.findByRole("textbox", { name: "App prompt" });
    await expect(bridge.receiveMessage(request)).rejects.toThrow(
      "current prompt first",
    );
    act(() => controller.abort());
    expect(await sent).toEqual({ isError: true });
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => {
      sent = bridge.receiveMessage(request);
    });
    await screen.findByRole("textbox", { name: "App prompt" });
    page.unmount();
    expect(await sent).toEqual({ isError: true });
    expect(onMessage).not.toHaveBeenCalled();
  });

  it("cancels a pending review when a retained app switches conversations", async () => {
    mocks.readResource.mockResolvedValue({ success: true, data: { url: "about:blank", meta: { availableDisplayModes: ["fullscreen"] } } });
    const firstSend = vi.fn(), nextSend = vi.fn();
    const props = { sessionId: "app-session", runId: "first-run", presentation: "page" as const, app, input: {}, title: "Canvas" };
    const page = render(createElement(McpAppDisplay, { ...props, onMessage: firstSend }));
    await waitFor(() => expect(mocks.bridges).toHaveLength(1));
    let sent!: Promise<unknown>;
    act(() => { sent = mocks.bridges[0].receiveMessage({ content: [{ type: "text", text: "Only for the first conversation" }] }); });
    await screen.findByRole("textbox", { name: "App prompt" });
    page.rerender(createElement(McpAppDisplay, { ...props, runId: "next-run", onMessage: nextSend }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await sent).toEqual({ isError: true });
    expect(firstSend).not.toHaveBeenCalled(); expect(nextSend).not.toHaveBeenCalled();
    expect(mocks.bridges).toHaveLength(1);
    expect(mocks.bridges[0].close).not.toHaveBeenCalled();
  });

  it("refuses new message reviews while the retained app is hidden", async () => {
    mocks.readResource.mockResolvedValue({ success: true, data: { url: "about:blank", meta: { availableDisplayModes: ["fullscreen"] } } });
    const onMessage = vi.fn();
    render(createElement(McpAppDisplay, { sessionId: "hidden-session", presentation: "page", isActive: false, app, input: {}, title: "Hidden canvas", onMessage }));
    await waitFor(() => expect(mocks.bridges).toHaveLength(1));
    let sent!: Promise<unknown>;
    act(() => { sent = mocks.bridges[0].receiveMessage({ content: [{ type: "text", text: "Do not interrupt another app" }] }); });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await sent).toEqual({ isError: true });
    expect(onMessage).not.toHaveBeenCalled();
  });

  it("does not retarget an approved message when its conversation changes before dispatch", async () => {
    mocks.readResource.mockResolvedValue({ success: true, data: { url: "about:blank", meta: { availableDisplayModes: ["fullscreen"] } } });
    const firstSend = vi.fn(), nextSend = vi.fn();
    const props = { sessionId: "app-session", runId: "first-run", presentation: "page" as const, app, input: {}, title: "Canvas" };
    const page = render(createElement(McpAppDisplay, { ...props, onMessage: firstSend }));
    await waitFor(() => expect(mocks.bridges).toHaveLength(1));
    let sent!: Promise<unknown>;
    act(() => { sent = mocks.bridges[0].receiveMessage({ content: [{ type: "text", text: "Keep the original owner" }] }); });
    await screen.findByRole("textbox", { name: "App prompt" });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      page.rerender(createElement(McpAppDisplay, { ...props, runId: "next-run", onMessage: nextSend }));
    });
    expect(await sent).toEqual({ isError: true });
    expect(firstSend).not.toHaveBeenCalled(); expect(nextSend).not.toHaveBeenCalled();
  });

  it("keeps a late context receipt from overwriting the replacement conversation's context", async () => {
    mocks.readResource.mockResolvedValue({ success: true, data: { url: "about:blank", meta: { availableDisplayModes: ["fullscreen"] } } });
    const oldContext = { updateId: "old-context", structuredContent: { selected: "old" } };
    const nextContext = { updateId: "next-context", structuredContent: { selected: "next" } };
    let finish!: (value: typeof oldContext) => void;
    const update = vi.fn(() => new Promise<typeof oldContext>((resolve) => { finish = resolve; }));
    const props = { sessionId: "app-session", runId: "first-run", presentation: "page" as const, app, input: {}, title: "Canvas", onModelContextChange: update };
    const page = render(createElement(McpAppDisplay, props));
    await waitFor(() => expect(mocks.bridges).toHaveLength(1));
    const bridge = mocks.bridges[0]; act(() => bridge.oninitialized?.());
    const updating = bridge.onupdatemodelcontext!({ structuredContent: { selected: "old" } });
    page.rerender(createElement(McpAppDisplay, { ...props, runId: "next-run", modelContext: nextContext }));
    await act(async () => { finish(oldContext); await updating; });
    expect(bridge.setHostContext).toHaveBeenLastCalledWith(expect.objectContaining({ "openai/modelContext": nextContext }));
    expect(mocks.bridges).toHaveLength(1);
  });

  it("reviews legacy app messages through the same editable dialog", async () => {
    mocks.readResource.mockResolvedValue({
      success: true,
      data: {
        url: "about:blank",
        meta: { availableDisplayModes: ["fullscreen"] },
      },
    });
    const onMessage = vi.fn().mockResolvedValue(undefined);
    render(
      createElement(McpAppDisplay, {
        sessionId: "app-session",
        presentation: "page",
        app,
        input: {},
        title: "Canva",
        onMessage,
      }),
    );
    const iframe = (await screen.findByTitle(
      "Canva interactive app",
    )) as HTMLIFrameElement;
    await waitFor(() => expect(mocks.bridges).toHaveLength(1));
    const response = vi.spyOn(iframe.contentWindow!, "postMessage");
    act(() =>
      window.dispatchEvent(
        new MessageEvent("message", {
          source: iframe.contentWindow,
          data: {
            type: "mains:mcp-app-request",
            id: 12,
            method: "ui/message",
            params: {
              content: [{ type: "text", text: "Original" }],
              _meta: { "openai/message": { target: "new" } },
            },
          },
        }),
      ),
    );
    expect(onMessage).not.toHaveBeenCalled();
    const user = userEvent.setup();
    const editor = await screen.findByRole("textbox", { name: "App prompt" });
    await user.clear(editor);
    await user.type(editor, "Edited from the app");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(onMessage).toHaveBeenCalledWith(
        [{ type: "text", text: "Edited from the app" }],
        { target: "new" },
      ),
    );
    expect(response).toHaveBeenCalledWith(
      { type: "mains:mcp-app-response", id: 12, result: {} },
      "*",
    );
  });

  it("also reviews messages from an inline app before using the run's IPC path", async () => {
    mocks.sendMessage.mockResolvedValue({ success: true, data: {} });
    renderApp();
    await screen.findByTitle("Trip map interactive app");
    await waitFor(() => expect(mocks.bridges).toHaveLength(1));
    let sent!: Promise<unknown>;
    act(() => {
      sent = mocks.bridges[0].receiveMessage({
        content: [{ type: "text", text: "Review the map" }],
      });
    });
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Send" }));
    expect(await sent).toEqual({});
    expect(mocks.sendMessage).toHaveBeenCalledWith({
      runId: "run-1",
      content: [{ type: "text", text: "Review the map" }],
      modelContext: undefined,
    });
  });

  it("hides the host Expand button until a widget opts into fullscreen", async () => {
    renderApp(undefined, "inline");
    await screen.findByTitle("Trip map interactive app");
    await waitFor(() => expect(mocks.bridges).toHaveLength(1));
    const bridge = mocks.bridges[0];

    act(() => bridge.oninitialized?.());

    expect(
      screen.queryByRole("button", { name: "Expand Trip map" }),
    ).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("accepts a fullscreen request from a widget without a mode declaration", async () => {
    renderApp(undefined, "inline");
    await screen.findByTitle("Trip map interactive app");
    await waitFor(() => expect(mocks.bridges).toHaveLength(1));
    const bridge = mocks.bridges[0];
    act(() => bridge.oninitialized?.());
    expect(
      screen.queryByRole("button", { name: "Expand Trip map" }),
    ).toBeNull();

    await act(async () => {
      expect(
        await bridge.onrequestdisplaymode?.({ mode: "fullscreen" }),
      ).toEqual({ mode: "fullscreen" });
    });

    expect(
      screen.getByRole("dialog", { name: "Trip map interactive app" }),
    ).toBeTruthy();
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Return to chat" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Expand Trip map" }),
    ).toBeTruthy();
  });

  it("offers fullscreen after the widget announces support at initialization", async () => {
    renderApp();
    await screen.findByTitle("Trip map interactive app");
    await waitFor(() => expect(mocks.bridges).toHaveLength(1));
    const bridge = mocks.bridges[0];
    bridge.getAppCapabilities.mockReturnValue({
      availableDisplayModes: ["inline", "fullscreen"],
    });

    act(() => bridge.oninitialized?.());

    expect(
      screen.getByRole("button", { name: "Expand Trip map" }),
    ).toBeTruthy();
  });

  it("expands and returns to the conversation without replacing the iframe", async () => {
    renderApp(["inline", "fullscreen"]);
    const expand = await screen.findByRole("button", {
      name: "Expand Trip map",
    });
    const iframe = screen.getByTitle("Trip map interactive app");
    const user = userEvent.setup();
    await waitFor(() => expect(mocks.bridges).toHaveLength(1));
    act(() => mocks.bridges[0].oninitialized?.());

    await user.click(expand);
    expect(
      screen.getByRole("dialog", { name: "Trip map interactive app" }),
    ).toBeTruthy();
    expect(screen.getByTitle("Trip map interactive app")).toBe(iframe);
    await waitFor(() =>
      expect(mocks.bridges[0]?.setHostContext).toHaveBeenCalledWith(
        expect.objectContaining({ displayMode: "fullscreen" }),
      ),
    );

    await user.click(screen.getByRole("button", { name: "Return to chat" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTitle("Trip map interactive app")).toBe(iframe);
    expect(document.activeElement).toBe(expand);
    expect(mocks.bridges).toHaveLength(1);
    expect(mocks.readResource).toHaveBeenCalledWith(
      expect.objectContaining({
        connectorId: "maps",
        linkId: "account-2",
      }),
    );
  });

  it("honors a widget display-mode request and reports the actual mode", async () => {
    renderApp(["inline", "fullscreen"]);
    await screen.findByRole("button", { name: "Expand Trip map" });
    await waitFor(() => expect(mocks.bridges).toHaveLength(1));
    const bridge = mocks.bridges[0];

    await act(async () => {
      expect(
        await bridge.onrequestdisplaymode?.({ mode: "fullscreen" }),
      ).toEqual({ mode: "fullscreen" });
    });
    expect(screen.getByRole("dialog")).toBeTruthy();

    await act(async () => {
      expect(await bridge.onrequestdisplaymode?.({ mode: "pip" })).toEqual({
        mode: "fullscreen",
      });
    });
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("opens a fullscreen-only widget directly and collapses it on close", async () => {
    renderApp(["fullscreen"], "fullscreen");
    await screen.findByRole("dialog", { name: "Trip map interactive app" });
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Return to chat" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("Open app")).toBeTruthy();
    await userEvent.setup().click(screen.getByText("Open app"));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("uses capabilities announced during initialization to limit app modes", async () => {
    renderApp(["inline", "fullscreen"], "fullscreen");
    await screen.findByRole("dialog", { name: "Trip map interactive app" });
    await waitFor(() => expect(mocks.bridges).toHaveLength(1));
    const bridge = mocks.bridges[0];
    const iframe = screen.getByTitle("Trip map interactive app");
    bridge.getAppCapabilities.mockReturnValue({
      availableDisplayModes: ["inline"],
    });

    act(() => bridge.oninitialized?.());

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTitle("Trip map interactive app")).toBe(iframe);
    expect(
      screen.queryByRole("button", { name: "Expand Trip map" }),
    ).toBeNull();
    expect(bridge.setHostContext).toHaveBeenCalledWith(
      expect.objectContaining({
        displayMode: "inline",
        availableDisplayModes: ["inline", "fullscreen"],
      }),
    );
    await act(async () => {
      expect(
        await bridge.onrequestdisplaymode?.({ mode: "fullscreen" }),
      ).toEqual({ mode: "inline" });
    });
  });

  it("hosts a sidebar app as a page and routes tools through its session without advertising chat", async () => {
    mocks.readResource.mockResolvedValue({
      success: true,
      data: {
        url: "about:blank",
        meta: { availableDisplayModes: ["fullscreen"] },
      },
    });
    mocks.callTool.mockResolvedValue({ success: true, data: { content: [] } });
    render(
      createElement(McpAppDisplay, {
        sessionId: "app-session",
        presentation: "page",
        app: { ...app, originCallId: undefined },
        input: {},
        title: "tldraw",
      }),
    );
    await screen.findByTitle("tldraw interactive app");
    await waitFor(() => expect(mocks.bridges).toHaveLength(1));
    const bridge = mocks.bridges[0];
    act(() => bridge.oninitialized?.());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: "Return to chat" })).toBeNull();
    expect(bridge.capabilities.message).toBeUndefined();
    expect(bridge.setHostContext).toHaveBeenCalledWith(
      expect.objectContaining({
        displayMode: "fullscreen",
        availableDisplayModes: ["fullscreen"],
      }),
    );
    await bridge.oncalltool?.({ name: "_dotcom_boards" });
    expect(mocks.callTool).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "app-session",
        tool: "_dotcom_boards",
      }),
    );
    expect(await bridge.onrequestdisplaymode?.({ mode: "inline" })).toEqual({
      mode: "fullscreen",
    });
    await bridge.onopenlink?.({ url: "https://www.tldraw.com/" });
    expect(mocks.openExternal).toHaveBeenCalledWith("https://www.tldraw.com/");
    expect(mocks.openUrl).not.toHaveBeenCalled();
    expect(mocks.callTool).toHaveBeenCalledTimes(1);
  });
});
