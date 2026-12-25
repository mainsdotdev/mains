import { describe, expect, it, vi } from "vitest";
import { createApprovalLifecycle } from "../../../runs/user-input-lifecycle";
import type {
  ToolApprovalRequest,
  ToolApprovalResponse,
} from "../../../runs/runs.dto";
import type { CommandExecutionRequestApprovalParams } from "./codex-app-server-protocol/generated/v2/CommandExecutionRequestApprovalParams";
import {
  createCodexRequestBroker,
  type CodexRequestRunState,
  type CodexServerResponder,
} from "./codex-request-broker";

function createResponder() {
  const responses: Array<{
    id: number | string;
    result: unknown;
  }> = [];
  const errors: Array<{
    id: number | string;
    code: number;
    message: string;
  }> = [];
  const server: CodexServerResponder = {
    respondToRequest: (id, result) => {
      responses.push({ id, result });
    },
    respondToRequestError: (id, code, message) => {
      errors.push({ id, code, message });
    },
  };
  return { errors, responses, server };
}

function createHarness(
  approval: (
    request: ToolApprovalRequest,
  ) => Promise<ToolApprovalResponse> = async (request) => ({
    requestId: request.requestId,
    approved: true,
    answer: "acceptForSession",
  }),
) {
  const runState: CodexRequestRunState = {
    fileChangeItems: new Map(),
    approvedElicitationServers: new Set(),
  };
  const requestApproval = vi.fn(approval);
  const updateApproval = vi.fn(() => true);
  const dispatchTool = vi.fn(async () => ({
    content: [{ type: "text" as const, text: "tool-result" }],
    isError: false,
  }));
  const openExternal = vi.fn(async () => undefined);
  const broker = createCodexRequestBroker({
    getRunState: (runId) =>
      runId === "run-1" ? runState : undefined,
    getMainsToolContext: (runId) =>
      runId === "run-1"
        ? {
            workspaceId: "workspace-1",
            rootPath: "/workspace",
            runId: "run-1",
          }
        : undefined,
    requestApproval,
    updateApproval,
    dispatchTool,
    openExternal,
    now: () => 1_720_000_000_000,
  });
  return {
    broker,
    dispatchTool,
    openExternal,
    requestApproval,
    runState,
    updateApproval,
  };
}

async function handle(
  broker: ReturnType<typeof createCodexRequestBroker>,
  server: CodexServerResponder,
  method: string,
  params: unknown = {},
  runIsDead = false,
) {
  await broker.handleRequest({
    server,
    id: 42,
    method,
    params,
    runId: "run-1",
    runIsDead,
  });
}

describe("Codex request broker", () => {
  it("records ordinary Mate questions and their exact answers without recording secret prompts", async () => {
    const { broker } = createHarness(async (request) => ({
      requestId: request.requestId, approved: true, answer: request.isSecret ? "private answer" : "Tokyo, or Osaka",
    }));
    const { server, responses } = createResponder();
    const onUserInputEvent = vi.fn();
    await broker.handleRequest({
      server, id: 42, method: "item/tool/requestUserInput", runId: "run-1", runIsDead: false, onUserInputEvent,
      params: { itemId: "item-1", questions: [
        { id: "city", question: "Where to?", options: [{ label: "Tokyo" }, { label: "Kyoto" }] },
        { id: "secret", question: "Secret?", isSecret: true },
      ] },
    });
    expect(onUserInputEvent).toHaveBeenCalledTimes(2);
    expect(onUserInputEvent).toHaveBeenNthCalledWith(1, expect.objectContaining({
      toolName: "UserInput", input: expect.objectContaining({ question: "Where to?" }),
      metadata: { phase: "start", toolCallId: "codex-user-input-item-1-0" },
    }));
    expect(onUserInputEvent).toHaveBeenNthCalledWith(2, expect.objectContaining({
      output: { status: "answered", answer: "Tokyo, or Osaka" },
      metadata: { phase: "complete", toolCallId: "codex-user-input-item-1-0" },
    }));
    expect(responses).toEqual([{ id: 42, result: { answers: {
      city: { answers: ["Tokyo", "or Osaka"] }, secret: { answers: ["private answer"] },
    } } }]);
  });

  it("refreshes only the matching pending file approval and releases it after the decision", async () => {
    let respond!: (response: ToolApprovalResponse) => void;
    const h = createHarness(() => new Promise((resolve) => { respond = resolve; }));
    h.runState.threadId = "parent";
    h.runState.fileChangeItems.set("child:change", [{ path: "child.ts", kind: "update", diff: "old" }]);
    h.runState.fileChangeItems.set("change", [{ path: "parent.ts", kind: "update", diff: "parent" }]);
    const responder = createResponder();
    const pending = handle(h.broker, responder.server, "item/fileChange/requestApproval", { threadId: "child", itemId: "change" });
    expect(h.requestApproval).toHaveBeenCalledWith(expect.objectContaining({ toolInput: { file_path: "child.ts", diff: "old" } }));
    h.runState.fileChangeItems.set("child:change", [{ path: "child.ts", kind: "delete", diff: "new" }]);
    h.broker.refreshFileApprovals("other-run", "child", "change");
    h.broker.refreshFileApprovals("run-1", "parent", "change");
    expect(h.updateApproval).not.toHaveBeenCalled();
    h.broker.refreshFileApprovals("run-1", "child", "change");
    expect(h.updateApproval).toHaveBeenCalledExactlyOnceWith("42", { toolName: "Delete", toolInput: { file_path: "child.ts", diff: "new" } });
    respond({ requestId: "42", approved: false });
    await pending;
    h.broker.refreshFileApprovals("run-1", "child", "change");
    expect(h.updateApproval).toHaveBeenCalledTimes(1);
  });

  it("requires a fresh one-call decision for human commands, including a replayed request", async () => {
    const pending = vi.fn();
    const lifecycle = createApprovalLifecycle({ pending, settled: vi.fn() });
    const { broker, requestApproval } = createHarness((request) => lifecycle.request(request));
    const responder = createResponder();
    const params = {
      kind: "humanCommand", command: "deploy production", startedAtMs: 1_700_000_000_000,
      availableDecisions: ["accept", "acceptForSession", "decline", "cancel"],
    };
    try {
      const first = handle(broker, responder.server, "item/commandExecution/requestApproval", params);
      await vi.waitFor(() => expect(pending).toHaveBeenCalledTimes(1));
      const replay = handle(broker, responder.server, "item/commandExecution/requestApproval", { ...params });
      await vi.waitFor(() => expect(requestApproval).toHaveBeenCalledTimes(2));
      expect(pending).toHaveBeenCalledTimes(1);
      const approval = lifecycle.list()[0];
      expect(approval).toMatchObject({ suppressAlwaysAllowRule: true, timestamp: params.startedAtMs });
      lifecycle.respond({ requestId: approval.requestId, approvalToken: approval.approvalToken, approved: true, answer: "acceptForSession" });
      await Promise.all([first, replay]);
      expect(responder.responses).toEqual([
        { id: 42, result: { decision: "accept" } },
        { id: 42, result: { decision: "accept" } },
      ]);

      const next = handle(broker, responder.server, "item/commandExecution/requestApproval", { ...params, startedAtMs: params.startedAtMs + 1 });
      await vi.waitFor(() => expect(pending).toHaveBeenCalledTimes(2));
      const nextApproval = lifecycle.list()[0];
      expect(nextApproval.approvalToken).not.toBe(approval.approvalToken);
      expect(() => lifecycle.respond({ requestId: approval.requestId, approvalToken: approval.approvalToken, approved: true })).toThrow("changed");
      lifecycle.respond({ requestId: nextApproval.requestId, approvalToken: nextApproval.approvalToken, approved: false });
      await next;
      expect(responder.responses.at(-1)?.result).toEqual({ decision: "decline" });
    } finally { lifecycle.close(); }
  });

  it("keeps a sandbox retry approval separate from the original command approval", async () => {
    const lifecycle = createApprovalLifecycle({ pending: vi.fn(), settled: vi.fn() });
    const { broker } = createHarness((request) => lifecycle.request(request));
    const responder = createResponder();
    const request = {
      server: responder.server,
      method: "item/commandExecution/requestApproval",
      runId: "run-1",
      runIsDead: false,
    };
    const params: CommandExecutionRequestApprovalParams = {
      kind: "command",
      threadId: "thread-1",
      turnId: "turn-1",
      itemId: "command-1",
      startedAtMs: 1_700_000_000_000,
      approvalId: null,
      environmentId: null,
      command: "read report",
      availableDecisions: ["accept", "acceptForSession", "decline", "cancel"],
    };

    try {
      const original = broker.handleRequest({ ...request, id: 42, params });
      await vi.waitFor(() => expect(lifecycle.list()).toHaveLength(1));
      const [originalApproval] = lifecycle.list();
      const originalDecision = {
        requestId: originalApproval.requestId,
        approvalToken: originalApproval.approvalToken,
        approved: true,
        answer: "acceptForSession",
      };
      lifecycle.respond(originalDecision);
      await original;

      const retry = broker.handleRequest({
        ...request,
        id: 43,
        params: {
          ...params,
          approvalId: "retry-approval-id",
          startedAtMs: params.startedAtMs + 1,
          availableDecisions: ["accept", "decline", "cancel"],
        } satisfies CommandExecutionRequestApprovalParams,
      });
      await vi.waitFor(() => expect(lifecycle.list()).toHaveLength(1));
      const [retryApproval] = lifecycle.list();
      expect(retryApproval).toMatchObject({ requestId: "43", suppressAlwaysAllowRule: true });
      expect(retryApproval.approvalToken).not.toBe(originalApproval.approvalToken);

      lifecycle.respond(originalDecision);
      expect(lifecycle.list()).toEqual([retryApproval]);
      expect(responder.responses).toEqual([{ id: 42, result: { decision: "acceptForSession" } }]);

      lifecycle.respond({
        requestId: retryApproval.requestId,
        approvalToken: retryApproval.approvalToken,
        approved: false,
      });
      await retry;
      expect(responder.responses).toEqual([
        { id: 42, result: { decision: "acceptForSession" } },
        { id: 43, result: { decision: "decline" } },
      ]);
      expect(lifecycle.list()).toEqual([]);
    } finally {
      lifecycle.close();
    }
  });

  it.each([{ availableDecisions: undefined }, { availableDecisions: ["accept", "decline", "cancel"] }])("never returns a session grant for a human command with decisions $availableDecisions", async ({ availableDecisions }) => {
    const { broker, requestApproval } = createHarness();
    const responder = createResponder();
    await handle(broker, responder.server, "item/commandExecution/requestApproval", {
      kind: "humanCommand", command: "deploy production", availableDecisions,
    });
    expect(requestApproval).toHaveBeenCalledWith(expect.objectContaining({ suppressAlwaysAllowRule: true }));
    expect(responder.responses).toEqual([{ id: 42, result: { decision: "accept" } }]);
  });

  it("hides unsupported session grants and forwards requested extra permissions", async () => {
    const { broker, requestApproval } = createHarness();
    const responder = createResponder();
    await handle(broker, responder.server, "item/commandExecution/requestApproval", {
      kind: "command", command: "read protected files", availableDecisions: ["accept", "decline"],
      additionalPermissions: { fileSystem: { read: ["/protected"] } },
    });
    expect(requestApproval).toHaveBeenCalledWith(expect.objectContaining({
      suppressAlwaysAllowRule: true,
      toolInput: expect.objectContaining({ additionalPermissions: { fileSystem: { read: ["/protected"] } } }),
    }));
    expect(responder.responses).toEqual([{ id: 42, result: { decision: "accept" } }]);
  });

  it.each([false, true])("uses the offered cancel decision for denied or dead commands (dead=%s)", async (dead) => {
    const { broker, requestApproval } = createHarness(async (request) => ({ requestId: request.requestId, approved: false }));
    const responder = createResponder();
    const params = { kind: "humanCommand", command: "deploy production", availableDecisions: ["accept", "cancel"] };
    await handle(broker, responder.server, "item/commandExecution/requestApproval", params, dead);
    broker.rejectInactive(responder.server, "inactive", "item/commandExecution/requestApproval", params);
    expect(responder.responses).toEqual([
      { id: 42, result: { decision: "cancel" } }, { id: "inactive", result: { decision: "cancel" } },
    ]);
    expect(requestApproval).toHaveBeenCalledTimes(dead ? 0 : 1);
  });

  it("preserves an explicit cancellation when the server offers it", async () => {
    const { broker } = createHarness(async (request) => ({ requestId: request.requestId, approved: false, answer: "cancel" }));
    const responder = createResponder();
    await handle(broker, responder.server, "item/commandExecution/requestApproval", {
      command: "deploy production", availableDecisions: ["accept", "decline", "cancel"],
    });
    expect(responder.responses).toEqual([{ id: 42, result: { decision: "cancel" } }]);
  });

  it.each([
    { availableDecisions: ["decline"] },
    { availableDecisions: ["acceptForSession", "decline"] },
    { availableDecisions: [{ acceptWithExecpolicyAmendment: { execpolicy_amendment: ["deploy"] } }, "decline"] },
  ])("does not offer a one-call button when the server only offers $availableDecisions", async ({ availableDecisions }) => {
    const { broker, requestApproval } = createHarness();
    const responder = createResponder();
    await handle(broker, responder.server, "item/commandExecution/requestApproval", { command: "deploy production", availableDecisions });
    expect(requestApproval).not.toHaveBeenCalled();
    expect(responder.responses).toEqual([{ id: 42, result: { decision: "decline" } }]);
  });

  it.each([{ availableDecisions: [] }, { availableDecisions: ["accept"] }])("fails closed when there is no supported rejection in $availableDecisions", async ({ availableDecisions }) => {
    const { broker, requestApproval } = createHarness();
    const responder = createResponder();
    await handle(broker, responder.server, "item/commandExecution/requestApproval", { availableDecisions });
    expect(requestApproval).not.toHaveBeenCalled();
    expect(responder.responses).toEqual([]);
    expect(responder.errors).toEqual([{ id: 42, code: -32602, message: "Codex offered no supported command approval decision." }]);
  });

  it("declines UI requests from dead or inactive runs without prompting", async () => {
    const { broker, requestApproval } = createHarness();
    const dead = createResponder();
    const inactive = createResponder();

    await handle(
      broker,
      dead.server,
      "item/commandExecution/requestApproval",
      { command: "npm install unsafe-package" },
      true,
    );
    broker.rejectInactive(
      inactive.server,
      "request-2",
      "mcpServer/elicitation/request",
    );

    expect(dead.responses).toEqual([
      { id: 42, result: { decision: "decline" } },
    ]);
    expect(inactive.responses).toEqual([
      {
        id: "request-2",
        result: {
          action: "cancel",
          content: null,
          _meta: null,
        },
      },
    ]);
    expect(requestApproval).not.toHaveBeenCalled();
  });

  it("forwards network approvals and preserves session decisions", async () => {
    const { broker, requestApproval } = createHarness();
    const responder = createResponder();

    await handle(
      broker,
      responder.server,
      "item/commandExecution/requestApproval",
      {
        command: "",
        reason: "Fetch dependency metadata",
        networkApprovalContext: {
          host: "registry.npmjs.org",
          protocol: "https",
        },
        proposedNetworkPolicyAmendments: ["registry.npmjs.org"],
      },
    );

    expect(requestApproval).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: "42",
        runId: "run-1",
        toolName: "Bash",
        toolInput: expect.objectContaining({
          command:
            "Network access: https://registry.npmjs.org",
          description: "Fetch dependency metadata",
          networkApprovalContext: {
            host: "registry.npmjs.org",
            protocol: "https",
          },
        }),
        timestamp: 1_720_000_000_000,
      }),
    );
    expect(responder.responses).toEqual([
      { id: 42, result: { decision: "acceptForSession" } },
    ]);
  });

  it("routes package install commands through normal command approval", async () => {
    const { broker, requestApproval } = createHarness();
    const responder = createResponder();

    await handle(
      broker,
      responder.server,
      "item/commandExecution/requestApproval",
      { command: "npm install example-package" },
    );

    expect(requestApproval).toHaveBeenCalledWith(expect.objectContaining({
      toolName: "Bash",
      toolInput: { command: "npm install example-package" },
    }));
    expect(responder.responses).toEqual([
      { id: 42, result: { decision: "acceptForSession" } },
    ]);
  });

  it("enriches file approvals from the cached file-change item", async () => {
    const { broker, requestApproval, runState } =
      createHarness();
    runState.fileChangeItems.set("change-1", [
      {
        path: "src/index.ts",
        kind: "update",
        diff: "@@ -1 +1 @@",
      },
    ]);
    const responder = createResponder();

    await handle(
      broker,
      responder.server,
      "item/fileChange/requestApproval",
      { itemId: "change-1", reason: "Apply requested fix" },
    );

    expect(requestApproval).toHaveBeenCalledWith(
      expect.objectContaining({
        toolName: "Edit",
        toolInput: {
          file_path: "src/index.ts",
          diff: "@@ -1 +1 @@",
          description: "Apply requested fix",
        },
      }),
    );
    expect(responder.responses[0]?.result).toEqual({
      decision: "acceptForSession",
    });
  });

  it("collects structured answers and stops prompting after a dismissal", async () => {
    const approval = vi
      .fn<
        (
          request: ToolApprovalRequest,
        ) => Promise<ToolApprovalResponse>
      >()
      .mockResolvedValueOnce({
        requestId: "42-q0",
        approved: true,
        answer: "Alpha, Beta",
      })
      .mockResolvedValueOnce({
        requestId: "42-q1",
        approved: false,
      });
    const { broker, requestApproval } =
      createHarness(approval);
    const responder = createResponder();

    await handle(
      broker,
      responder.server,
      "item/tool/requestUserInput",
      {
        autoResolutionMs: 60_000,
        questions: [
          {
            id: "scope",
            header: "Scope",
            question: "Which packages?",
            options: [
              { label: "Alpha", description: "First" },
              { label: "Beta", description: "Second" },
            ],
          },
          {
            id: "confirm",
            question: "Continue?",
          },
          {
            id: "notes",
            question: "Anything else?",
          },
        ],
      },
    );

    expect(requestApproval).toHaveBeenCalledTimes(2);
    expect(requestApproval).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        requestId: "42-q0",
        kind: "ask_user",
        autoResolutionMs: 60_000,
      }),
    );
    expect(responder.responses).toEqual([
      {
        id: 42,
        result: {
          answers: {
            scope: { answers: ["Alpha", "Beta"] },
            confirm: { answers: [] },
            notes: { answers: [] },
          },
        },
      },
    ]);
  });

  it("dispatches known dynamic tools and rejects unknown ones", async () => {
    const { broker, dispatchTool } = createHarness();
    const known = createResponder();
    const unknown = createResponder();

    await handle(broker, known.server, "item/tool/call", {
      tool: "AtlasReadPage",
      arguments: JSON.stringify({
        pageId: "page-1",
      }),
      threadId: "thread-child",
    });
    await handle(
      broker,
      unknown.server,
      "item/tool/call",
      { tool: "NotAMainsTool" },
    );

    expect(dispatchTool).toHaveBeenCalledWith(
      "AtlasReadPage",
      {
        pageId: "page-1",
      },
      {
        workspaceId: "workspace-1",
        rootPath: "/workspace",
        runId: "run-1",
      },
    );
    expect(known.responses).toEqual([
      {
        id: 42,
        result: {
          contentItems: [
            { type: "inputText", text: "tool-result" },
          ],
          success: true,
        },
      },
    ]);
    expect(unknown.responses).toEqual([
      {
        id: 42,
        result: {
          contentItems: [{ type: "inputText", text: "Unknown dynamic tool: NotAMainsTool" }],
          success: false,
        },
      },
    ]);
  });

  it.each(["AtlasCreatePage", "AtlasUpdatePage"])(
    "dispatches %s for a Work run",
    async (tool) => {
      const { broker, dispatchTool, runState } = createHarness();
      runState.mode = "work";
      const responder = createResponder();
      const args = tool === "AtlasCreatePage"
        ? { title: "New page", markdown: "Initial page" }
        : { pageId: "page-1", expectedVersion: 3, markdown: "Updated page" };

      await handle(broker, responder.server, "item/tool/call", { tool, arguments: args });

      expect(dispatchTool).toHaveBeenCalledWith(tool, args, {
        workspaceId: "workspace-1", rootPath: "/workspace", runId: "run-1",
      });
      expect(responder.errors).toEqual([]);
      expect(responder.responses[0]?.result).toMatchObject({ success: true });
    },
  );

  it.each(["ListAssistants", "ListAssistantTasks", "RecallAssistantMemory", "ListAssistantRoutines"])(
    "dispatches the advertised %s tool for a Work assistant",
    async (tool) => {
      const { broker, dispatchTool, runState } = createHarness();
      Object.assign(runState, { mode: "work", assistantId: "assistant-1" });
      const responder = createResponder();
      const args = tool === "RecallAssistantMemory" ? { query: "project repository" } : {};

      await handle(broker, responder.server, "item/tool/call", { tool, arguments: args });

      expect(dispatchTool).toHaveBeenCalledWith(tool, args, {
        workspaceId: "workspace-1", rootPath: "/workspace", runId: "run-1",
      });
      expect(responder.errors).toEqual([]);
      expect(responder.responses[0]?.result).toMatchObject({ success: true });
    },
  );

  it.each(["developer", "work"] as const)("requires the assistant scope for a %s task report", async mode => {
    const { broker, dispatchTool, runState } = createHarness();
    runState.mode = mode;
    const args = { assignmentId: "881f747c-f0b6-456b-83ff-1bb1e75da729", status: "completed", result: "Check complete: NOT READY", evidence: ["/tmp/mains-swift-test-recheck.log"] };
    const unscoped = createResponder();
    await handle(broker, unscoped.server, "item/tool/call", { tool: "ReportAssistantTask", arguments: args });
    expect(unscoped.responses).toEqual([{
      id: 42,
      result: {
        contentItems: [{ type: "inputText", text: "Unknown dynamic tool: ReportAssistantTask" }],
        success: false,
      },
    }]);
    expect(dispatchTool).not.toHaveBeenCalled();

    runState.assistantId = "testflight-ready";
    const scoped = createResponder();
    await handle(broker, scoped.server, "item/tool/call", { tool: "ReportAssistantTask", arguments: JSON.stringify(args) });
    expect(scoped.errors).toEqual([]);
    expect(scoped.responses[0]?.result).toMatchObject({ success: true });
    expect(dispatchTool).toHaveBeenCalledExactlyOnceWith("ReportAssistantTask", args, { workspaceId: "workspace-1", rootPath: "/workspace", runId: "run-1" });
  });

  it.each([
    ["developer", "AtlasUpdatePage"],
    ["developer", "CheckPackage"],
    ["chat", "AtlasCreatePage"],
    ["chat", "AtlasUpdatePage"],
    ["work", "ListAssistants"],
    ["work", "RecallAssistantMemory"],
    ["developer", "RecallAssistantMemory"],
    ["developer", "CreateAssistantRoutine"],
    ["work", "CreateAssistantRoutine"],
    ["chat", "CreateAssistantRoutine"],
    ["developer", "UpdateAssistantRoutine"],
    ["work", "DeleteAssistantRoutine"],
  ] as const)("rejects %s calls to %s outside the run's tool list", async (mode, tool) => {
    const { broker, dispatchTool, runState } = createHarness();
    runState.mode = mode;
    const responder = createResponder();

    await handle(broker, responder.server, "item/tool/call", { tool });

    expect(dispatchTool).not.toHaveBeenCalled();
    expect(responder.responses).toEqual([{
      id: 42,
      result: {
        contentItems: [{ type: "inputText", text: `Unknown dynamic tool: ${tool}` }],
        success: false,
      },
    }]);
  });

  it.each(["developer", "work", "chat"] as const)("keeps AtlasReadPage available in %s mode", async (mode) => {
    const { broker, dispatchTool, runState } = createHarness();
    runState.mode = mode;
    const responder = createResponder();

    await handle(broker, responder.server, "item/tool/call", {
      tool: "AtlasReadPage", arguments: { pageId: "page-1" },
    });

    expect(dispatchTool).toHaveBeenCalledOnce();
    expect(responder.responses[0]?.result).toMatchObject({ success: true });
  });

  it.each(["form", "openai/form", "openaiForm"])("collects %s input through the form dialog and returns typed content", async (mode) => {
    const requestedSchema = {
      type: "object",
      properties: {
        calendarId: { type: "string" },
        count: { type: "integer", minimum: 1 },
        notify: { type: "boolean" },
        attendees: { type: "array", items: { type: "string", enum: ["okan", "alex"] } },
      },
      required: ["calendarId", "count"],
    };
    const content = { calendarId: "work", count: 2, notify: false, attendees: ["okan"] };
    const { broker, requestApproval, runState } = createHarness(async (request) => ({
      requestId: request.requestId, approved: true, answer: JSON.stringify(content),
    }));
    const responder = createResponder();
    await handle(broker, responder.server, "mcpServer/elicitation/request", {
      serverName: "Calendar", mode, message: "Choose a calendar.", requestedSchema,
    });
    expect(requestApproval).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      kind: "elicitation", serverName: "Calendar", elicitationMode: "form",
      question: "Choose a calendar.", requestedSchema,
    }));
    expect(responder.responses).toEqual([{ id: 42, result: { action: "accept", content, _meta: null } }]);
    expect(runState.approvedElicitationServers?.size).toBe(0);
  });

  it("prompts for optional form fields even after a session-wide connector approval", async () => {
    const { broker, requestApproval, runState } = createHarness(async (request) => ({
      requestId: request.requestId, approved: true, answer: '{"label":"Travel"}',
    }));
    runState.approvedElicitationServers?.add("calendar");
    const responder = createResponder();
    await handle(broker, responder.server, "mcpServer/elicitation/request", {
      serverName: "Calendar", mode: "form",
      requestedSchema: { type: "object", properties: { label: { type: "string" } } },
    });
    expect(requestApproval).toHaveBeenCalledOnce();
    expect(responder.responses[0]?.result).toMatchObject({ action: "accept", content: { label: "Travel" } });
  });

  it.each([undefined, "not-json", "[]", '{"calendarId":{}}', '{}', '{"calendarId":"unknown"}', '{"calendarId":"work","extra":{}}']) (
    "declines invalid or incomplete form answers (%s)", async (answer) => {
      const { broker } = createHarness(async (request) => ({ requestId: request.requestId, approved: true, answer }));
      const responder = createResponder();
      await handle(broker, responder.server, "mcpServer/elicitation/request", {
        serverName: "Calendar", mode: "form",
        requestedSchema: { type: "object", properties: { calendarId: { type: "string", enum: ["work"] } }, required: ["calendarId"] },
      });
      expect(responder.responses).toEqual([{ id: 42, result: { action: "decline", content: null, _meta: null } }]);
    },
  );

  it.each([[undefined, "decline"], ["cancel", "cancel"]])("distinguishes a declined form from a canceled form (%s)", async (answer, action) => {
    const { broker } = createHarness(async (request) => ({ requestId: request.requestId, approved: false, answer }));
    const responder = createResponder();
    await handle(broker, responder.server, "mcpServer/elicitation/request", {
      serverName: "Calendar", requestedSchema: { type: "object", properties: { title: { type: "string" } } },
    });
    expect(responder.responses).toEqual([{ id: 42, result: { action, content: null, _meta: null } }]);
  });

  it("cancels a form when its run aborts while waiting for the answer", async () => {
    const { broker, runState } = createHarness(async (request) => {
      Object.assign(runState, { aborted: true });
      return { requestId: request.requestId, approved: true, answer: '{"title":"Work"}' };
    });
    const responder = createResponder();
    await handle(broker, responder.server, "mcpServer/elicitation/request", {
      serverName: "Calendar", requestedSchema: { type: "object", properties: { title: { type: "string" } } },
    });
    expect(responder.responses).toEqual([{ id: 42, result: { action: "cancel", content: null, _meta: null } }]);
  });

  it("only caches form elicitation approvals that need no values", async () => {
    const { broker, requestApproval, runState } =
      createHarness();
    const required = createResponder();
    const optional = createResponder();
    const cached = createResponder();

    await handle(
      broker,
      required.server,
      "mcpServer/elicitation/request",
      {
        serverName: "Calendar",
        mode: "form",
        requestedSchema: { required: ["title"] },
      },
    );
    await handle(
      broker,
      optional.server,
      "mcpServer/elicitation/request",
      {
        serverName: "Calendar",
        mode: "form",
        requestedSchema: { required: [] },
      },
    );
    await handle(
      broker,
      cached.server,
      "mcpServer/elicitation/request",
      {
        serverName: "Calendar",
        mode: "form",
        requestedSchema: { required: [] },
      },
    );

    expect(required.responses[0]?.result).toEqual({
      action: "decline",
      content: null,
      _meta: null,
    });
    expect(optional.responses[0]?.result).toEqual({
      action: "accept",
      content: {},
      _meta: null,
    });
    expect(cached.responses[0]?.result).toEqual({
      action: "accept",
      content: {},
      _meta: null,
    });
    expect(requestApproval).toHaveBeenCalledTimes(2);
    expect(
      runState.approvedElicitationServers?.has("calendar"),
    ).toBe(true);
  });

  it("returns protocol-safe time and auth fallback responses", async () => {
    const { broker } = createHarness();
    const time = createResponder();
    const auth = createResponder();

    await handle(
      broker,
      time.server,
      "currentTime/read",
    );
    await handle(
      broker,
      auth.server,
      "account/chatgptAuthTokens/refresh",
    );

    expect(time.responses).toEqual([
      {
        id: 42,
        result: { currentTimeAt: 1_720_000_000 },
      },
    ]);
    expect(auth.errors).toEqual([
      {
        id: 42,
        code: -32601,
        message:
          "Client does not manage ChatGPT tokens; use auth.json fallback",
      },
    ]);
  });
});
