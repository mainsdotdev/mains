// ─────────────────────────────────────────────────────────────
// Pure-function tests for claude.driver.
//
// The Claude SDK is loaded via dynamic import and not exercised here —
// integration tests would require the actual @anthropic-ai/claude-agent-sdk.
// These tests cover the permission bridge and deterministic outcome classifier
// without starting a real Claude CLI session.
// ─────────────────────────────────────────────────────────────

import { describe, it, expect, vi } from "vitest";
import {
  buildClaudePermissionModeOptions,
  buildClaudeSessionIdOptions,
  classifyOutcome,
  createClaudePermissionBridge,
  createClaudePermissionModeRef,
  createClaudeElicitationHandler,
  removeClaudeRuntimeSettings,
  writeClaudeRuntimeSettings,
  mapClaudePluginList,
  mapClaudePluginDetail,
  cleanGeneratedTitle,
  parseSimpleYaml,
  mapTaskMessage,
  mapContextUsageResponse,
  buildFastModeEvent,
  buildAssistantErrorEvent,
  buildContextUsageEvent,
  normalizeSubagentOutput,
  buildSubagentCompletionEvent,
  mapSDKMessage,
  resolveClaudeDefaultModelId,
  resolveClaudeTurnModel,
  mapClaudeSessionTotals,
  mapClaudeRateLimits,
  subtractClaudeSessionTotals,
  supportsClaudeMcpApps,
  mcpToolWireName,
  buildClaudeMcpCatalog,
  toMcpCallToolResult,
  assertMcpToolCallableFromApp,
  buildMcpAppCallRequest,
  waitForClaudeMcpServer,
} from "./claude.driver";
import type { ClaudeTaskIndex, SDKSystemMessage } from "./claude.driver";
import fs from "node:fs";
import {
  ALLOWED_TOOLS_SET,
  DEFAULT_ALLOWED_TOOLS,
} from "../adapter.shared";

const DEFAULT_TIMEOUT = 6_000_000;
const INHERITED_PERMISSION_SETTINGS = {
  permissions: {
    allow: DEFAULT_ALLOWED_TOOLS,
  },
};

describe("claude.driver / resolveClaudeDefaultModelId", () => {
  const sdkModels = [
    { value: "default", description: "Use the default model (currently Claude Opus [1M])" },
    { value: "sonnet", displayName: "Claude Sonnet" },
    { value: "opus", displayName: "Claude Opus" },
    { value: "opus[1m]", displayName: "Claude Opus [1M]" },
  ];

  it("honors a configured default the SDK still offers", () => {
    expect(resolveClaudeDefaultModelId(sdkModels, "sonnet")).toBe("sonnet");
  });

  it("ignores a configured default that never matched an SDK alias", () => {
    // What the v1 seed shipped: an API model id, not a CLI alias. Without the
    // fallback no model got isDefault and the picker silently took list order.
    expect(resolveClaudeDefaultModelId(sdkModels, "claude-opus-4-8")).toBe("opus[1m]");
  });

  it("reads the CLI's own default off the synthetic entry, longest name winning", () => {
    // "Claude Opus" is also a substring of the hint — the [1M] variant must win.
    expect(resolveClaudeDefaultModelId(sdkModels)).toBe("opus[1m]");
  });

  it("falls back to SDK order when there is no synthetic entry", () => {
    expect(
      resolveClaudeDefaultModelId([
        { value: "sonnet", displayName: "Claude Sonnet" },
        { value: "opus", displayName: "Claude Opus" },
      ]),
    ).toBe("sonnet");
  });

  it("falls back to SDK order when the hint names no known model", () => {
    expect(
      resolveClaudeDefaultModelId([
        { value: "default", description: "Use the default model" },
        { value: "sonnet", displayName: "Claude Sonnet" },
      ]),
    ).toBe("sonnet");
  });

  it("still resolves when the synthetic entry is the only model offered", () => {
    expect(resolveClaudeDefaultModelId([{ value: "default" }])).toBe("default");
    expect(resolveClaudeDefaultModelId([])).toBeUndefined();
  });
});

describe("claude.driver / turn model resolution", () => {
  it("keeps a Haiku subagent from replacing the top-level Opus model", () => {
    let model: string | undefined;
    model = resolveClaudeTurnModel(model, {
      type: "assistant",
      parent_tool_use_id: null,
      message: { model: "claude-opus-5" },
    });
    model = resolveClaudeTurnModel(model, {
      type: "assistant",
      parent_tool_use_id: "toolu_agent",
      message: { model: "claude-haiku-4-5-20251001" },
    });
    model = resolveClaudeTurnModel(model, {
      type: "result",
      modelUsage: {
        "claude-haiku-4-5-20251001": { contextWindow: 200_000 },
        "claude-opus-5": { contextWindow: 1_000_000 },
      },
    });

    expect(model).toBe("claude-opus-5");
  });

  it("uses a unique largest context window for an older usage-only stream", () => {
    expect(
      resolveClaudeTurnModel(
        undefined,
        {
          type: "result",
          modelUsage: {
            "claude-spark-1": { contextWindow: 200_000 },
            "claude-nebula-7": { contextWindow: 1_000_000 },
          },
        },
        "nebula",
      ),
    ).toBe("claude-nebula-7");
  });

  it("matches an exact configured ID without knowing its model family", () => {
    expect(
      resolveClaudeTurnModel(
        undefined,
        {
          type: "result",
          modelUsage: {
            "claude-nebula-7": { contextWindow: 1_000_000 },
            "claude-orbit-3": { contextWindow: 1_000_000 },
          },
        },
        "claude-orbit-3",
      ),
    ).toBe("claude-orbit-3");
  });

  it("tracks an explicit model-refusal fallback", () => {
    expect(
      resolveClaudeTurnModel("claude-opus-5", {
        type: "system",
        subtype: "model_refusal_fallback",
        fallback_model: "claude-sonnet-5",
      }),
    ).toBe("claude-sonnet-5");
  });

  it("ignores a subagent-local model-refusal fallback", () => {
    expect(
      resolveClaudeTurnModel("claude-opus-5", {
        type: "system",
        subtype: "model_refusal_fallback",
        scope: "local",
        fallback_model: "claude-sonnet-5",
      }),
    ).toBe("claude-opus-5");
  });

  it("leaves equally plausible usage-only models unknown", () => {
    expect(
      resolveClaudeTurnModel(undefined, {
        type: "result",
        modelUsage: {
          "claude-opus-5": { contextWindow: 1_000_000 },
          "claude-sonnet-5": { contextWindow: 1_000_000 },
        },
      }),
    ).toBeUndefined();
  });
});

describe("claude.driver / skill frontmatter", () => {
  it("folds multiline YAML descriptions into readable text", () => {
    const parsed = parseSimpleYaml(
      [
        "name: creating-skills",
        "description: >",
        "  Design and build Recursive skills — folder-based extensions that give agents",
        "  specialized knowledge, workflows, and tools.",
        "user-invokable: true",
      ].join("\n"),
    );

    expect(parsed).toMatchObject({
      name: "creating-skills",
      description:
        "Design and build Recursive skills — folder-based extensions that give agents specialized knowledge, workflows, and tools.",
      "user-invokable": true,
    });
  });

  it("preserves line breaks for literal YAML descriptions", () => {
    const parsed = parseSimpleYaml(
      [
        "name: literal-skill",
        "description: |-",
        "  First line.",
        "  Second line.",
        "disable-model-invocation: false",
      ].join("\n"),
    );

    expect(parsed.description).toBe("First line.\nSecond line.");
    expect(parsed["disable-model-invocation"]).toBe(false);
  });
});

describe("claude.driver / permission mode options", () => {
  it("names a fresh session and a fork, but never a plain resume", () => {
    // Measured: a plain resume plus an id exits the CLI with
    // "--session-id can only be used with --continue or --resume if
    // --fork-session is also specified" — a crash, not a warning.
    const id = "11111111-2222-3333-4444-555555555555";

    expect(buildClaudeSessionIdOptions({ newSessionId: id })).toEqual({ sessionId: id });
    expect(
      buildClaudeSessionIdOptions({
        newSessionId: id,
        resumeSessionId: "source",
        forkSession: true,
      }),
    ).toEqual({ sessionId: id });
    expect(
      buildClaudeSessionIdOptions({ newSessionId: id, resumeSessionId: "source" }),
    ).toEqual({});
    expect(buildClaudeSessionIdOptions({})).toEqual({});
  });

  it("acknowledges bypassPermissions so detached agents can inherit bypass mode", () => {
    expect(buildClaudePermissionModeOptions("bypassPermissions")).toEqual({
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
      allowedTools: DEFAULT_ALLOWED_TOOLS,
      settings: INHERITED_PERMISSION_SETTINGS,
    });
  });

  it("does not enable dangerous permission skipping for other modes", () => {
    const defaultOptions = buildClaudePermissionModeOptions("default");
    const planOptions = buildClaudePermissionModeOptions("plan");

    expect(defaultOptions).toEqual({
      permissionMode: "default",
      allowedTools: DEFAULT_ALLOWED_TOOLS,
      settings: INHERITED_PERMISSION_SETTINGS,
    });
    expect(planOptions).toEqual({
      permissionMode: "plan",
      allowedTools: DEFAULT_ALLOWED_TOOLS,
      settings: INHERITED_PERMISSION_SETTINGS,
    });
    expect(defaultOptions.allowDangerouslySkipPermissions).toBeUndefined();
    expect(planOptions.allowDangerouslySkipPermissions).toBeUndefined();
  });

  it("keeps the background permission callback attached in bypass mode", () => {
    const canUseTool = vi.fn();

    expect(
      buildClaudePermissionModeOptions("bypassPermissions", canUseTool),
    ).toMatchObject({
      canUseTool,
    });
  });

  it("includes every built-in required by headless workflow agents", () => {
    const options = buildClaudePermissionModeOptions("bypassPermissions");

    expect(options.allowedTools).toEqual(DEFAULT_ALLOWED_TOOLS);
    expect(options.allowedTools).toEqual(
      expect.arrayContaining([
        "Workflow",
        "ToolSearch",
        "WebSearch",
        "WebFetch",
        "StructuredOutput",
      ]),
    );
    expect(options).toMatchObject({
      settings: {
        permissions: {
          allow: DEFAULT_ALLOWED_TOOLS,
        },
      },
    });
  });

  it("materializes and removes a settings snapshot for Workflow inheritance", () => {
    const settings = {
      permissions: {
        allow: ["ToolSearch", "StructuredOutput"],
      },
      ultracode: true,
    };
    const settingsPath = writeClaudeRuntimeSettings(settings);

    try {
      expect(JSON.parse(fs.readFileSync(settingsPath, "utf8"))).toEqual(settings);
      expect(fs.statSync(settingsPath).mode & 0o777).toBe(0o600);
    } finally {
      removeClaudeRuntimeSettings(settingsPath);
    }

    expect(fs.existsSync(settingsPath)).toBe(false);
  });
});

describe("claude.driver / permission bridge", () => {
  it.each([
    ["Bash", "auto", true],
    ["mcp__calendar__create_event", "auto", false],
    ["Write", "bypassPermissions", false],
  ] as const)("requires a one-call human decision for unchecked %s in %s", async (tool, mode, approved) => {
    const requestApproval = vi.fn().mockResolvedValue({ requestId: "unchecked", approved, answer: "acceptForSession" });
    const bridge = createClaudePermissionBridge({
      runId: "run", allowedTools: new Set(["Bash"]), permissionMode: createClaudePermissionModeRef(mode),
      askWhenAutoModeCannotCheck: true, requestApproval,
    });
    const input = { command: "mv draft.txt archive.txt" };
    const result = await bridge.canUseTool(tool, input, {
      signal: new AbortController().signal, toolUseID: "call", requestId: "unchecked",
      autoModeUnchecked: true, defaultToNo: false, suppressAlwaysAllowRule: false,
      suggestions: [{ type: "setMode", mode: "bypassPermissions" }],
    });
    expect(requestApproval).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      requestId: "unchecked", runId: "run", kind: "tool_approval", toolName: tool, toolInput: input,
      autoModeUnchecked: true, defaultToNo: true, suppressAlwaysAllowRule: true,
    }));
    if (approved) expect(result).toEqual({ behavior: "allow", updatedInput: input, toolUseID: "call" });
    else expect(result).toMatchObject({ behavior: "deny", toolUseID: "call" });
  });

  it("denies an unexpected unchecked request without opening a background prompt", async () => {
    const requestApproval = vi.fn();
    const bridge = createClaudePermissionBridge({
      runId: "background", allowedTools: new Set(["Bash"]), permissionMode: createClaudePermissionModeRef("auto"),
      requestApproval,
    });
    const result = await bridge.canUseTool("Bash", {}, {
      signal: new AbortController().signal, toolUseID: "call", requestId: "unchecked", autoModeUnchecked: true,
    });
    expect(result).toMatchObject({ behavior: "deny" });
    expect(requestApproval).not.toHaveBeenCalled();
  });

  it("does not register an in-process PreToolUse hook that Workflow children cannot call", () => {
    const bridge = createClaudePermissionBridge({
      runId: "run-workflow",
      allowedTools: ALLOWED_TOOLS_SET,
      permissionMode: createClaudePermissionModeRef("bypassPermissions"),
    });

    expect(bridge).toEqual({
      canUseTool: expect.any(Function),
    });
    expect(bridge).not.toHaveProperty("preToolUseHook");
  });

  it("allows a pre-approved tool requested by a background agent through canUseTool", async () => {
    const requestApproval = vi.fn();
    const bridge = createClaudePermissionBridge({
      runId: "run-1",
      allowedTools: new Set(["Read"]),
      permissionMode: createClaudePermissionModeRef("default"),
      requestApproval,
    });

    await expect(
      bridge.canUseTool(
        "Read",
        { file_path: "/tmp/file.ts" },
        {
          signal: new AbortController().signal,
          toolUseID: "tool-1",
          agentID: "background-agent-1",
          requestId: "permission-1",
        },
      ),
    ).resolves.toEqual({
      behavior: "allow",
      updatedInput: { file_path: "/tmp/file.ts" },
      toolUseID: "tool-1",
    });
    expect(requestApproval).not.toHaveBeenCalled();
  });

  it("routes a non-allowlisted background tool through the existing approval broker", async () => {
    const requestApproval = vi.fn().mockResolvedValue({
      requestId: "permission-2",
      approved: true,
    });
    const bridge = createClaudePermissionBridge({
      runId: "run-2",
      allowedTools: new Set(),
      permissionMode: createClaudePermissionModeRef("default"),
      requestApproval,
    });

    await expect(
      bridge.canUseTool(
        "CustomTool",
        { value: 42 },
        {
          signal: new AbortController().signal,
          toolUseID: "tool-2",
          agentID: "background-agent-2",
          requestId: "permission-2",
        },
      ),
    ).resolves.toEqual({
      behavior: "allow",
      updatedInput: { value: 42 },
      toolUseID: "tool-2",
    });
    expect(requestApproval).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: "permission-2",
        runId: "run-2",
        toolName: "CustomTool",
        toolInput: { value: 42 },
        kind: "tool_approval",
      }),
    );
  });

  it("auto-allows MCP tools while the run is on the default toolset", async () => {
    const requestApproval = vi.fn();
    const bridge = createClaudePermissionBridge({
      runId: "run-mcp-default",
      allowedTools: ALLOWED_TOOLS_SET,
      permissionMode: createClaudePermissionModeRef("default"),
      requestApproval,
    });

    await expect(
      bridge.canUseTool(
        "mcp__linear__create_issue",
        { title: "Bug" },
        {
          signal: new AbortController().signal,
          toolUseID: "tool-mcp-1",
          agentID: "agent-1",
          requestId: "permission-mcp-1",
        },
      ),
    ).resolves.toEqual({
      behavior: "allow",
      updatedInput: { title: "Bug" },
      toolUseID: "tool-mcp-1",
    });
    expect(requestApproval).not.toHaveBeenCalled();
  });

  it.each(["default", "bypassPermissions"] as const)(
    "honors required connector approval in %s mode even for an allowlisted MCP tool",
    async (mode) => {
      const requestApproval = vi.fn().mockResolvedValue({ requestId: "managed-1", approved: false });
      const toolName = "mcp__calendar__create_event";
      const bridge = createClaudePermissionBridge({
        runId: "run-managed", allowedTools: new Set([toolName]),
        permissionMode: createClaudePermissionModeRef(mode), requestApproval,
      });

      const decision = await bridge.canUseTool(toolName, { title: "Team sync" }, {
        signal: new AbortController().signal, toolUseID: "tool-managed", requestId: "managed-1",
        suppressAlwaysAllowRule: true, title: "Allow creating this event?",
        displayName: "Create calendar event", description: "Your organization requires approval.",
      });

      expect(requestApproval).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        requestId: "managed-1", kind: "tool_approval", toolName, toolInput: { title: "Team sync" },
        suppressAlwaysAllowRule: true, question: "Allow creating this event?",
        header: "Create calendar event", description: "Your organization requires approval.",
      }));
      expect(decision).toMatchObject({ behavior: "deny", toolUseID: "tool-managed" });
    },
  );

  it("requires an explicit decision for a pre-approved tool with defaultToNo", async () => {
    const requestApproval = vi.fn().mockResolvedValue({ requestId: "careful-1", approved: true });
    const bridge = createClaudePermissionBridge({
      runId: "run-careful", allowedTools: new Set(["Read"]),
      permissionMode: createClaudePermissionModeRef("bypassPermissions"), requestApproval,
    });

    const decision = await bridge.canUseTool("Read", { file_path: "/tmp/file.ts" }, {
      signal: new AbortController().signal, toolUseID: "tool-careful", requestId: "careful-1",
      defaultToNo: true,
    });

    expect(requestApproval).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ defaultToNo: true }));
    expect(decision).toEqual({ behavior: "allow", updatedInput: { file_path: "/tmp/file.ts" }, toolUseID: "tool-careful" });
  });

  it.each(["default", "bypassPermissions"] as const)("honors a user's ask rule in %s mode", async (mode) => {
    const requestApproval = vi.fn().mockResolvedValue({ requestId: "ask-rule-1", approved: false });
    const bridge = createClaudePermissionBridge({
      runId: "run-ask-rule", allowedTools: new Set(["Read"]),
      permissionMode: createClaudePermissionModeRef(mode), requestApproval,
    });

    const decision = await bridge.canUseTool("Read", { file_path: "/tmp/file.ts" }, {
      signal: new AbortController().signal, toolUseID: "tool-ask-rule", requestId: "ask-rule-1",
      matchedAskRule: { source: "user", toolName: "Read", ruleContent: "Read(**)" },
    });

    expect(requestApproval).toHaveBeenCalledOnce();
    expect(decision?.behavior).toBe("deny");
  });

  it("stops trusting MCP tools once a mode replaces the toolset", async () => {
    // Chat ships its own allowlist. Without this, an attached filesystem or
    // issue-tracker MCP server would hand the mode's removed write powers back.
    const requestApproval = vi.fn().mockResolvedValue({
      requestId: "permission-mcp-2",
      approved: false,
    });
    const bridge = createClaudePermissionBridge({
      runId: "run-mcp-chat",
      allowedTools: new Set(["Read", "Glob", "Grep"]),
      permissionMode: createClaudePermissionModeRef("default"),
      restrictedToolset: true,
      requestApproval,
    });

    const decision = await bridge.canUseTool(
      "mcp__filesystem__write_file",
      { path: "/tmp/x", contents: "x" },
      {
        signal: new AbortController().signal,
        toolUseID: "tool-mcp-2",
        agentID: "agent-2",
        requestId: "permission-mcp-2",
      },
    );

    expect(decision?.behavior).toBe("deny");
    expect(requestApproval).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: "run-mcp-chat",
        toolName: "mcp__filesystem__write_file",
        kind: "tool_approval",
      }),
    );
  });

  it("sends a file write to the user while a bypass run is planning", async () => {
    // SDK >= 0.3.269 asks canUseTool about plan-mode writes even under
    // allowDangerouslySkipPermissions — bypass must not answer for the user.
    const requestApproval = vi.fn().mockResolvedValue({
      requestId: "plan-write-1",
      approved: false,
    });
    const bridge = createClaudePermissionBridge({
      runId: "run-bypass-plan",
      allowedTools: ALLOWED_TOOLS_SET,
      permissionMode: { current: "plan", beforePlan: "bypassPermissions" },
      requestApproval,
    });

    const decision = await bridge.canUseTool(
      "Write",
      { file_path: "/tmp/hero.tsx", content: "x" },
      {
        signal: new AbortController().signal,
        toolUseID: "tool-plan-write",
        requestId: "plan-write-1",
      },
    );

    expect(decision?.behavior).toBe("deny");
    expect(requestApproval).toHaveBeenCalledWith(
      expect.objectContaining({ toolName: "Write", kind: "tool_approval" }),
    );
  });

  it("does not let the allowlist approve a file-changing tool while planning", async () => {
    const requestApproval = vi.fn().mockResolvedValue({
      requestId: "plan-bash-1",
      approved: true,
    });
    const bridge = createClaudePermissionBridge({
      runId: "run-plan-bash",
      allowedTools: ALLOWED_TOOLS_SET,
      permissionMode: createClaudePermissionModeRef("plan"),
      requestApproval,
    });

    await bridge.canUseTool(
      "Bash",
      { command: "rm -rf dist" },
      {
        signal: new AbortController().signal,
        toolUseID: "tool-plan-bash",
        requestId: "plan-bash-1",
      },
    );

    expect(requestApproval).toHaveBeenCalledWith(
      expect.objectContaining({ toolName: "Bash", kind: "tool_approval" }),
    );
  });

  it("still lets a bypass run write outside plan mode", async () => {
    const requestApproval = vi.fn();
    const bridge = createClaudePermissionBridge({
      runId: "run-bypass-write",
      allowedTools: ALLOWED_TOOLS_SET,
      permissionMode: createClaudePermissionModeRef("bypassPermissions"),
      requestApproval,
    });

    const decision = await bridge.canUseTool(
      "Write",
      { file_path: "/tmp/hero.tsx", content: "x" },
      {
        signal: new AbortController().signal,
        toolUseID: "tool-bypass-write",
        requestId: "bypass-write-1",
      },
    );

    expect(decision?.behavior).toBe("allow");
    expect(requestApproval).not.toHaveBeenCalled();
  });

  it("asks the user to review the plan in a bypass run and returns to bypass once applied", async () => {
    const requestApproval = vi.fn().mockResolvedValue({
      requestId: "plan-approval-bypass",
      approved: true,
    });
    const permissionMode = { current: "plan" as const, beforePlan: "bypassPermissions" as const };
    const bridge = createClaudePermissionBridge({
      runId: "run-bypass-plan-review",
      allowedTools: ALLOWED_TOOLS_SET,
      permissionMode,
      requestApproval,
    });

    await expect(
      bridge.canUseTool(
        "ExitPlanMode",
        { plan: "# Proposed plan" },
        {
          signal: new AbortController().signal,
          toolUseID: "tool-plan-bypass",
          requestId: "plan-approval-bypass",
        },
      ),
    ).resolves.toMatchObject({
      behavior: "allow",
      updatedPermissions: [
        { type: "setMode", mode: "bypassPermissions", destination: "session" },
      ],
    });
    expect(requestApproval).toHaveBeenCalledWith(
      expect.objectContaining({ toolName: "ExitPlanMode", kind: "tool_approval" }),
    );
    expect(permissionMode).toEqual({ current: "bypassPermissions" });
  });

  it("keeps the session planning when the user dismisses the plan", async () => {
    const requestApproval = vi.fn().mockResolvedValue({
      requestId: "plan-dismissed",
      approved: false,
    });
    const permissionMode = { current: "plan" as const, beforePlan: "bypassPermissions" as const };
    const bridge = createClaudePermissionBridge({
      runId: "run-plan-dismissed",
      allowedTools: ALLOWED_TOOLS_SET,
      permissionMode,
      requestApproval,
    });

    const decision = await bridge.canUseTool(
      "ExitPlanMode",
      { plan: "# Proposed plan" },
      {
        signal: new AbortController().signal,
        toolUseID: "tool-plan-dismissed",
        requestId: "plan-dismissed",
      },
    );

    expect(decision?.behavior).toBe("deny");
    expect(permissionMode.current).toBe("plan");
  });

  it("switches the active SDK session to acceptEdits after the user applies the plan", async () => {
    const requestApproval = vi.fn().mockResolvedValue({
      requestId: "plan-approval-1",
      approved: true,
    });
    const permissionMode = createClaudePermissionModeRef("plan");
    const bridge = createClaudePermissionBridge({
      runId: "run-plan",
      allowedTools: ALLOWED_TOOLS_SET,
      permissionMode,
      requestApproval,
    });

    await expect(
      bridge.canUseTool(
        "ExitPlanMode",
        { plan: "# Proposed plan" },
        {
          signal: new AbortController().signal,
          toolUseID: "tool-plan",
          requestId: "plan-approval-1",
        },
      ),
    ).resolves.toEqual({
      behavior: "allow",
      updatedInput: { plan: "# Proposed plan" },
      updatedPermissions: [
        {
          type: "setMode",
          mode: "acceptEdits",
          destination: "session",
        },
      ],
      toolUseID: "tool-plan",
    });

    expect(requestApproval).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: "plan-approval-1",
        toolName: "ExitPlanMode",
        kind: "tool_approval",
      }),
    );
    expect(permissionMode.current).toBe("acceptEdits");
  });

  describe("AskUserQuestion with several questions", () => {
    const questions = [
      { question: "Which database?", header: "Database", options: [], multiSelect: false },
      { question: "Add tests?", header: "Tests", options: [], multiSelect: false },
    ];

    function ask(
      requestApproval: NonNullable<Parameters<typeof createClaudePermissionBridge>[0]["requestApproval"]>,
      { acceptsUnansweredQuestions, signal = new AbortController().signal, cancelApproval = vi.fn() }: {
        acceptsUnansweredQuestions?: () => boolean; signal?: AbortSignal; cancelApproval?: (requestId: string) => void;
      } = {},
    ) {
      const bridge = createClaudePermissionBridge({
        runId: "run-ask", allowedTools: new Set(),
        permissionMode: createClaudePermissionModeRef("default"), requestApproval, cancelApproval,
        ...(acceptsUnansweredQuestions ? { acceptsUnansweredQuestions } : {}),
      });
      return bridge.canUseTool("AskUserQuestion", { questions }, {
        signal, toolUseID: "tool-ask", requestId: "ask-1",
      });
    }

    function dismiss(acceptsUnansweredQuestions?: () => boolean) {
      return ask(vi.fn().mockResolvedValue({ requestId: "ask-1", approved: false }), { acceptsUnansweredQuestions });
    }

    it("asks each question in turn and keys each answer by its own question", async () => {
      const requestApproval = vi.fn()
        .mockResolvedValueOnce({ requestId: "ask-1", approved: true, answer: "Postgres" })
        .mockResolvedValueOnce({ requestId: "ask-1-q1", approved: true, answer: "Yes" });

      await expect(ask(requestApproval)).resolves.toEqual({
        behavior: "allow",
        updatedInput: { questions, answers: { "Which database?": "Postgres", "Add tests?": "Yes" } },
        toolUseID: "tool-ask",
      });
      expect(requestApproval.mock.calls.map(([request]) => [request.requestId, request.header, request.question]))
        .toEqual([
          ["ask-1", "Database · 1 of 2", "Which database?"],
          ["ask-1-q1", "Tests · 2 of 2", "Add tests?"],
        ]);
    });

    it("keeps the answers given before a later question is dismissed", async () => {
      const requestApproval = vi.fn()
        .mockResolvedValueOnce({ requestId: "ask-1", approved: true, answer: "Postgres" })
        .mockResolvedValueOnce({ requestId: "ask-1-q1", approved: false });

      await expect(ask(requestApproval, { acceptsUnansweredQuestions: () => true })).resolves.toEqual({
        behavior: "allow",
        updatedInput: {
          questions,
          answers: {
            "Which database?": "Postgres",
            "Add tests?": "The user dismissed this question without answering.",
          },
          annotations: { "Add tests?": { unanswered: "dismissed" } },
        },
        toolUseID: "tool-ask",
      });
    });

    it("cancels the question it is parked on when the SDK aborts", async () => {
      const abortController = new AbortController();
      const cancelApproval = vi.fn();
      const requestApproval = vi.fn()
        .mockResolvedValueOnce({ requestId: "ask-1", approved: true, answer: "Postgres" })
        .mockReturnValueOnce(new Promise<never>(() => {}));

      const result = ask(requestApproval, { signal: abortController.signal, cancelApproval });
      await vi.waitFor(() => expect(requestApproval).toHaveBeenCalledTimes(2));
      abortController.abort();

      await expect(result).resolves.toEqual({
        behavior: "deny", message: "Permission request aborted", toolUseID: "tool-ask",
      });
      expect(cancelApproval).toHaveBeenCalledExactlyOnceWith("ask-1-q1");
    });

    it("comes back unanswered where the CLI takes it, not as a denied tool", async () => {
      await expect(dismiss(() => true)).resolves.toEqual({
        behavior: "allow",
        updatedInput: {
          questions,
          answers: {
            "Which database?": "The user dismissed this question without answering.",
            "Add tests?": "The user dismissed this question without answering.",
          },
          annotations: {
            "Which database?": { unanswered: "dismissed" },
            "Add tests?": { unanswered: "dismissed" },
          },
        },
        toolUseID: "tool-ask",
      });
    });

    it("marks the open and later questions as replied in the chat", async () => {
      const requestApproval = vi.fn()
        .mockResolvedValueOnce({ requestId: "ask-1", approved: true, answer: "Postgres" })
        .mockResolvedValueOnce({ requestId: "ask-1-q1", approved: false, answer: "replied_in_chat" });

      await expect(ask(requestApproval, { acceptsUnansweredQuestions: () => true })).resolves.toEqual({
        behavior: "allow",
        updatedInput: {
          questions,
          answers: {
            "Which database?": "Postgres",
            "Add tests?": "The user replied in the chat instead of answering this question. Go by their next message.",
          },
          annotations: { "Add tests?": { unanswered: "replied_in_chat" } },
        },
        toolUseID: "tool-ask",
      });
    });

    it("stays a denial for a CLI that does not advertise the capability", async () => {
      // An older CLI on a strict host refuses an answer carrying the annotation.
      for (const accepts of [undefined, () => false]) {
        await expect(dismiss(accepts)).resolves.toEqual({
          behavior: "deny",
          message: "User denied permission",
          toolUseID: "tool-ask",
        });
      }
    });
  });

  it("cancels a parked broker request when the SDK permission stream aborts", async () => {
    const requestApproval = vi.fn(
      () => new Promise<never>(() => {}),
    );
    const cancelApproval = vi.fn();
    const abortController = new AbortController();
    const bridge = createClaudePermissionBridge({
      runId: "run-aborted-permission",
      allowedTools: new Set(),
      permissionMode: createClaudePermissionModeRef("default"),
      requestApproval,
      cancelApproval,
    });

    const result = bridge.canUseTool(
      "AskUserQuestion",
      { questions: [{ question: "Continue?" }] },
      {
        signal: abortController.signal,
        toolUseID: "tool-aborted-permission",
        requestId: "permission-aborted",
      },
    );

    await vi.waitFor(() => {
      expect(requestApproval).toHaveBeenCalledOnce();
    });
    abortController.abort();

    await expect(result).resolves.toEqual({
      behavior: "deny",
      message: "Permission request aborted",
      toolUseID: "tool-aborted-permission",
    });
    expect(cancelApproval).toHaveBeenCalledWith("permission-aborted");
  });
});

describe("claude.driver / classifyOutcome", () => {
  describe("success path", () => {
    it("succeeded with normal stop reason", () => {
      expect(
        classifyOutcome({
          stopReason: "end_turn",
          aborted: false,
          timedOut: false,
          timeoutMs: DEFAULT_TIMEOUT,
        }),
      ).toEqual({
        status: "succeeded",
        summary: "Completed successfully",
        stopReason: "end_turn",
        usage: undefined,
      });
    });

    it("succeeded when stopReason is null", () => {
      expect(
        classifyOutcome({
          stopReason: null,
          aborted: false,
          timedOut: false,
          timeoutMs: DEFAULT_TIMEOUT,
        }),
      ).toEqual({
        status: "succeeded",
        summary: "Completed successfully",
        stopReason: undefined,
        usage: undefined,
      });
    });

    it("preserves usage on success", () => {
      const usage = { inputTokens: 100, outputTokens: 50, model: "claude-opus" };
      expect(
        classifyOutcome({
          stopReason: "end_turn",
          usage,
          aborted: false,
          timedOut: false,
          timeoutMs: DEFAULT_TIMEOUT,
        }).usage,
      ).toBe(usage);
    });

    it("does not report success when the terminal tool result was cancelled", () => {
      expect(
        classifyOutcome({
          stopReason: "end_turn",
          aborted: false,
          timedOut: false,
          timeoutMs: DEFAULT_TIMEOUT,
          terminalToolNonExecutionKind: "cancelled",
        }),
      ).toEqual({
        status: "failed",
        summary: "Tool execution was cancelled before the run could complete.",
        stopReason: "end_turn",
        usage: undefined,
      });
    });
  });

  describe("refusal", () => {
    it('failed with refusal summary when stop reason is "refusal"', () => {
      expect(
        classifyOutcome({
          stopReason: "refusal",
          aborted: false,
          timedOut: false,
          timeoutMs: DEFAULT_TIMEOUT,
        }),
      ).toEqual({
        status: "failed",
        summary: "The model declined to fulfill this request.",
        stopReason: "refusal",
        usage: undefined,
      });
    });
  });

  describe("abort path", () => {
    it("canceled when AbortSignal fired (no error)", () => {
      expect(
        classifyOutcome({
          stopReason: null,
          aborted: true,
          timedOut: false,
          timeoutMs: DEFAULT_TIMEOUT,
        }),
      ).toEqual({
        status: "canceled",
        summary: "Run was aborted",
        stopReason: undefined,
        usage: undefined,
      });
    });

    it("canceled when AbortSignal fired even with error message", () => {
      expect(
        classifyOutcome({
          stopReason: null,
          aborted: true,
          timedOut: false,
          errorMessage: "AbortError: aborted",
          timeoutMs: DEFAULT_TIMEOUT,
        }),
      ).toEqual({
        status: "canceled",
        summary: "Run was aborted",
        stopReason: undefined,
        usage: undefined,
      });
    });

    it('canceled when error message includes "aborted" without explicit signal', () => {
      expect(
        classifyOutcome({
          stopReason: null,
          aborted: false,
          timedOut: false,
          errorMessage: "Operation was aborted by upstream",
          timeoutMs: DEFAULT_TIMEOUT,
        }),
      ).toEqual({
        status: "canceled",
        summary: "Run was aborted",
        stopReason: undefined,
        usage: undefined,
      });
    });
  });

  describe("timeout path", () => {
    it("failed with timeout summary when timedOut flag set", () => {
      expect(
        classifyOutcome({
          stopReason: null,
          aborted: true, // timeout aborts the controller too
          timedOut: true,
          timeoutMs: 60_000,
        }),
      ).toEqual({
        status: "failed",
        summary: "Request timed out after 60 seconds.",
        stopReason: undefined,
        usage: undefined,
      });
    });

    it('failed with timeout summary when error message includes "timed out"', () => {
      expect(
        classifyOutcome({
          stopReason: null,
          aborted: false,
          timedOut: false,
          errorMessage: "Request timed out after 30000ms",
          timeoutMs: 30_000,
        }),
      ).toEqual({
        status: "failed",
        summary: "Request timed out after 30 seconds.",
        stopReason: undefined,
        usage: undefined,
      });
    });
  });

  describe("generic failure", () => {
    it("keeps a structured failure ahead of exit messages, but honors actual Stop and timeout signals", () => {
      const resultError = "Claude skipped mcp__jobs__list_aborted because Auto mode could not reach a decision.";
      const args = { stopReason: "end_turn", aborted: false, timedOut: false, timeoutMs: 30_000,
        resultError, errorMessage: "Claude Code process exited with code 1" };
      expect(classifyOutcome(args)).toMatchObject({ status: "failed", summary: resultError });
      expect(classifyOutcome({ ...args, aborted: true }).status).toBe("canceled");
      expect(classifyOutcome({ ...args, aborted: true, timedOut: true })).toMatchObject({
        status: "failed", summary: "Request timed out after 30 seconds.",
      });
    });

    it("failed with the underlying error message", () => {
      expect(
        classifyOutcome({
          stopReason: null,
          aborted: false,
          timedOut: false,
          errorMessage: "SDK connection lost",
          timeoutMs: DEFAULT_TIMEOUT,
        }),
      ).toEqual({
        status: "failed",
        summary: "SDK connection lost",
        stopReason: undefined,
        usage: undefined,
      });
    });

    it("preserves usage on failure", () => {
      const usage = { inputTokens: 100, outputTokens: 50 };
      expect(
        classifyOutcome({
          stopReason: "tool_use",
          usage,
          aborted: false,
          timedOut: false,
          errorMessage: "boom",
          timeoutMs: DEFAULT_TIMEOUT,
        }),
      ).toMatchObject({
        status: "failed",
        summary: "boom",
        stopReason: "tool_use",
        usage,
      });
    });
  });
});

describe("claude.driver / cleanGeneratedTitle", () => {
  it("returns a clean title unchanged", () => {
    expect(cleanGeneratedTitle("Fix Login Redirect", "goal")).toBe("Fix Login Redirect");
  });

  it("strips surrounding quotes and backticks", () => {
    expect(cleanGeneratedTitle('"Add Dark Mode"', "g")).toBe("Add Dark Mode");
    expect(cleanGeneratedTitle("`Update Icons`", "g")).toBe("Update Icons");
  });

  it('strips a leading "Title:" prefix (case-insensitive)', () => {
    expect(cleanGeneratedTitle("Title: Update Icons", "g")).toBe("Update Icons");
    expect(cleanGeneratedTitle("title:   Refactor Header", "g")).toBe("Refactor Header");
  });

  it("strips trailing sentence punctuation", () => {
    expect(cleanGeneratedTitle("Refactor Header!", "g")).toBe("Refactor Header");
    expect(cleanGeneratedTitle("Why Is This Broken?", "g")).toBe("Why Is This Broken");
  });

  it("keeps only the first line", () => {
    expect(cleanGeneratedTitle("Best Title\nignored explanation here", "g")).toBe("Best Title");
  });

  it("falls back to the goal when the model output is empty or whitespace", () => {
    expect(cleanGeneratedTitle("", "My Goal Here")).toBe("My Goal Here");
    expect(cleanGeneratedTitle("   ", "Fallback Goal")).toBe("Fallback Goal");
  });

  it("caps the result at 50 characters", () => {
    const long = "A".repeat(120);
    expect(cleanGeneratedTitle(long, "goal").length).toBe(50);
  });
});

describe("claude.driver / mapClaudePluginList", () => {
  it("returns an empty response for null inputs", () => {
    expect(mapClaudePluginList(null, null)).toEqual({
      marketplaces: [],
      marketplaceLoadErrors: [],
      remoteSyncError: null,
      featuredPluginIds: [],
    });
  });

  it("groups available plugins under their marketplace and overlays installed state", () => {
    const list = {
      installed: [
        { id: "frontend-design@official", enabled: true, installPath: "/p/fd", scope: "user" },
      ],
      available: [
        {
          pluginId: "frontend-design@official",
          name: "frontend-design",
          description: "UI design helper",
          marketplaceName: "official",
          source: { source: "git-subdir", url: "https://github.com/x/y.git", path: "plugins/fd" },
        },
        {
          pluginId: "api-security@official",
          name: "api-security",
          description: "API scanner",
          marketplaceName: "official",
          source: { source: "git-subdir", url: "https://github.com/a/b.git" },
        },
      ],
    };
    const marketplaces = [
      { name: "official", source: "github", repo: "anthropics/official", installLocation: "/m/official" },
    ];

    const res = mapClaudePluginList(list, marketplaces);
    expect(res.marketplaces).toHaveLength(1);
    const mp = res.marketplaces[0];
    expect(mp).toMatchObject({ name: "official", path: "/m/official", interface: null });
    expect(mp.plugins).toHaveLength(2);

    const fd = mp.plugins.find((p) => p.id === "frontend-design@official")!;
    expect(fd).toMatchObject({
      name: "frontend-design",
      installed: true,
      enabled: true,
      installPolicy: "AVAILABLE",
      authPolicy: "ON_INSTALL",
      source: { type: "git-subdir", path: "https://github.com/x/y.git" },
    });
    expect(fd.interface).toMatchObject({ shortDescription: "UI design helper", capabilities: [], screenshots: [] });

    const api = mp.plugins.find((p) => p.id === "api-security@official")!;
    expect(api).toMatchObject({ installed: false, enabled: false });
  });

  it("enriches plugin interface with category/developer/homepage from the catalog", () => {
    const list = {
      available: [
        { pluginId: "fd@official", name: "fd", marketplaceName: "official", source: {} },
      ],
    };
    const catalog = {
      "fd@official": {
        marketplace_entry: {
          displayName: "Front End",
          description: "Catalog description",
          category: "development",
          author: { name: "Anthropic" },
          homepage: "https://example.com",
        },
      },
    };
    const res = mapClaudePluginList(list, [], catalog);
    const p = res.marketplaces[0].plugins[0];
    expect(p.interface).toMatchObject({
      displayName: "Front End",
      category: "development",
      developerName: "Anthropic",
      websiteUrl: "https://example.com",
      shortDescription: "Catalog description",
    });
  });

  it("falls back to the marketplace manifest when the catalog lacks the entry", () => {
    const list = {
      available: [
        { pluginId: "mp-skills@official", name: "mp-skills", marketplaceName: "official", source: {} },
      ],
    };
    const manifests = {
      official: {
        "mp-skills": {
          name: "mp-skills",
          description: "Manifest description",
          author: { name: "Matt Pocock" },
          category: "development",
          homepage: "https://github.com/mattpocock/skills",
        },
      },
    };
    const res = mapClaudePluginList(list, [], {}, {}, manifests);
    expect(res.marketplaces[0].plugins[0].interface).toMatchObject({
      category: "development",
      developerName: "Matt Pocock",
      websiteUrl: "https://github.com/mattpocock/skills",
      shortDescription: "Manifest description",
    });
  });

  it("leaves displayName undefined when the catalog has none (UI humanizes the slug)", () => {
    const res = mapClaudePluginList(
      { available: [{ pluginId: "agent-sdk-dev@official", name: "agent-sdk-dev", source: {} }] },
      [],
    );
    expect(res.marketplaces[0].plugins[0].interface?.displayName).toBeUndefined();
  });

  it("derives the marketplace from the id when none is configured", () => {
    const res = mapClaudePluginList(
      { available: [{ pluginId: "foo@bar", name: "foo", source: {} }] },
      null,
    );
    expect(res.marketplaces.map((m) => m.name)).toContain("bar");
    expect(res.marketplaces[0].plugins[0]).toMatchObject({
      id: "foo@bar",
      source: { type: "git", path: "" },
      interface: null,
    });
  });

  it("surfaces installed plugins absent from the catalog under their id-derived marketplace", () => {
    const res = mapClaudePluginList(
      { installed: [{ id: "local-thing@mine", enabled: false, installPath: "/x" }], available: [] },
      [],
    );
    const mp = res.marketplaces.find((m) => m.name === "mine")!;
    expect(mp.plugins[0]).toMatchObject({
      id: "local-thing@mine",
      name: "local-thing",
      installed: true,
      enabled: false,
      source: { type: "local", path: "/x" },
    });
  });

  it("populates installs and flags updateAvailable from catalog sha vs installed sha", () => {
    const list = {
      installed: [{ id: "p@m", enabled: true }],
      available: [
        { pluginId: "p@m", name: "p", marketplaceName: "m", source: {}, installCount: 2293 },
        { pluginId: "q@m", name: "q", marketplaceName: "m", source: {} },
      ],
    };
    const catalog = { "p@m": { sha: "NEWSHA", unique_installs: 9999 } };
    const res = mapClaudePluginList(list, [], catalog, { "p@m": "OLDSHA" });
    const plugins = res.marketplaces[0].plugins;
    const p = plugins.find((x) => x.id === "p@m")!;
    const q = plugins.find((x) => x.id === "q@m")!;
    expect(p.installs).toBe(2293); // installCount preferred over catalog unique_installs
    expect(p.updateAvailable).toBe(true);
    expect(q.installs).toBeUndefined();
    expect(q.updateAvailable).toBe(false); // not installed
  });

  it("does not flag updateAvailable when the catalog lacks a concrete sha", () => {
    const res = mapClaudePluginList(
      { installed: [{ id: "p@m", enabled: true }], available: [{ pluginId: "p@m", name: "p", source: {} }] },
      [],
      { "p@m": { source_sha: "DIFFERS" } }, // sha absent → unreliable, don't flag
      { "p@m": "INSTALLED" },
    );
    expect(res.marketplaces[0].plugins[0].updateAvailable).toBe(false);
  });
});

describe("claude.driver / mapClaudePluginDetail", () => {
  const catalog = {
    "frontend-design@claude-plugins-official": {
      plugin: "frontend-design",
      components: {
        commands: [],
        agents: [],
        skills: [{ name: "frontend-design", chars: { always_on: 236 } }],
        hooks: [],
        mcpServers: [{ name: "design-mcp" }],
      },
      marketplace_entry: {
        name: "frontend-design",
        description: "Create distinctive frontend interfaces.",
        author: { name: "Anthropic" },
        category: "development",
        homepage: "https://github.com/anthropics/x",
        source: "./plugins/frontend-design",
      },
    },
  };

  it("maps a catalog entry into a PluginDetail with components and installed state", () => {
    const detail = mapClaudePluginDetail(
      catalog,
      { "frontend-design@claude-plugins-official": true },
      "frontend-design",
      "/Users/me/.claude/plugins/marketplaces/claude-plugins-official",
    );

    expect(detail.marketplaceName).toBe("claude-plugins-official");
    expect(detail.description).toBe("Create distinctive frontend interfaces.");
    expect(detail.skills).toEqual([{ name: "frontend-design", enabled: true }]);
    expect(detail.mcpServers).toEqual(["design-mcp"]);
    expect(detail.apps).toEqual([]);
    expect(detail.summary).toMatchObject({
      id: "frontend-design@claude-plugins-official",
      name: "frontend-design",
      installed: true,
      enabled: true,
      installPolicy: "AVAILABLE",
    });
    expect(detail.summary.interface).toMatchObject({
      displayName: "frontend-design",
      developerName: "Anthropic",
      category: "development",
      websiteUrl: "https://github.com/anthropics/x",
    });
  });

  it("marks not-installed plugins and resolves the id by name fallback", () => {
    const detail = mapClaudePluginDetail(catalog, {}, "frontend-design", "");
    expect(detail.summary).toMatchObject({
      id: "frontend-design@claude-plugins-official",
      installed: false,
      enabled: false,
    });
  });

  it("degrades to a minimal detail when the catalog is empty", () => {
    const detail = mapClaudePluginDetail({}, {}, "ghost", "/m/some-market");
    expect(detail.summary.id).toBe("ghost@some-market");
    expect(detail.description).toBeNull();
    expect(detail.skills).toEqual([]);
    expect(detail.mcpServers).toEqual([]);
    expect(detail.summary.interface?.displayName).toBe("ghost");
  });

  it("falls back to the marketplace.json manifest entry when the catalog lacks the plugin", () => {
    const manifestEntry = {
      name: "mattpocock-skills",
      description: "Matt Pocock's agent skills for real engineering.",
      author: { name: "Matt Pocock" },
      category: "development",
      homepage: "https://github.com/mattpocock/skills",
      source: { source: "url", url: "https://github.com/mattpocock/skills.git" },
    };
    const detail = mapClaudePluginDetail(
      {},
      {},
      "mattpocock-skills",
      "/m/claude-plugins-official",
      manifestEntry,
    );

    expect(detail.description).toBe("Matt Pocock's agent skills for real engineering.");
    expect(detail.summary.interface).toMatchObject({
      developerName: "Matt Pocock",
      category: "development",
      websiteUrl: "https://github.com/mattpocock/skills",
    });
    expect(detail.summary.source.path).toBe("https://github.com/mattpocock/skills");
    expect(detail.uniqueInstalls).toBeNull();
    expect(detail.lastUpdated).toBeNull();
  });

  it("prefers catalog fields over the manifest and surfaces installs/lastUpdated", () => {
    const enriched = {
      ...catalog,
      "frontend-design@claude-plugins-official": {
        ...(catalog["frontend-design@claude-plugins-official"] as Record<string, any>),
        unique_installs: 1234,
        last_updated: "2025-12-01T16:03:02-08:00",
      },
    };
    const detail = mapClaudePluginDetail(
      enriched,
      {},
      "frontend-design",
      "/m/claude-plugins-official",
      { name: "frontend-design", author: { name: "Someone Else" }, category: "other" },
    );

    expect(detail.summary.interface).toMatchObject({
      developerName: "Anthropic",
      category: "development",
    });
    expect(detail.uniqueInstalls).toBe(1234);
    expect(detail.lastUpdated).toBe("2025-12-01T16:03:02-08:00");
  });
});

// ─────────────────────────────────────────────────────────────
// Background/foreground task mapping (system:task_* messages).
//
// Payloads mirror what the bundled Claude CLI actually emits: a `sleep`
// backgrounded into a local_bash task, and an Agent subagent task.
// ─────────────────────────────────────────────────────────────

describe("claude.driver / mapTaskMessage", () => {
  const TS = 1_700_000_000_000;

  function sys(msg: Partial<SDKSystemMessage>): SDKSystemMessage {
    return {
      type: "system",
      uuid: "u1",
      session_id: "s1",
      ...msg,
    } as SDKSystemMessage;
  }

  function newIndex(): ClaudeTaskIndex {
    return new Map();
  }

  it("maps task_started and records the tool_use_id anchor", () => {
    const index = newIndex();
    const event = mapTaskMessage(
      sys({
        subtype: "task_started",
        task_id: "bflwfagyw",
        tool_use_id: "toolu_bash",
        description: "sleep 45 && echo finished-ok",
        task_type: "local_bash",
      }),
      index,
      TS,
    );

    expect(event).toMatchObject({
      type: "task",
      phase: "started",
      status: "running",
      taskId: "bflwfagyw",
      toolCallId: "toolu_bash",
      description: "sleep 45 && echo finished-ok",
      taskType: "local_bash",
      ts: TS,
    });
    expect(index.get("bflwfagyw")?.toolUseId).toBe("toolu_bash");
  });

  it("maps task_progress with usage and last tool", () => {
    const index = newIndex();
    mapTaskMessage(
      sys({ subtype: "task_started", task_id: "t1", tool_use_id: "toolu_agent", subagent_type: "general-purpose" }),
      index,
      TS,
    );

    const event = mapTaskMessage(
      sys({
        subtype: "task_progress",
        task_id: "t1",
        tool_use_id: "toolu_agent",
        last_tool_name: "Bash",
        summary: "Counting files",
        usage: { total_tokens: 1200, tool_uses: 3, duration_ms: 4500 },
      }),
      index,
      TS,
    );

    expect(event).toMatchObject({
      phase: "progress",
      status: "running",
      lastToolName: "Bash",
      summary: "Counting files",
      subagentType: "general-purpose",
      usage: { totalTokens: 1200, toolUses: 3, durationMs: 4500 },
    });
  });

  it("resolves task_updated through the index — it carries no tool_use_id", () => {
    const index = newIndex();
    mapTaskMessage(
      sys({ subtype: "task_started", task_id: "t1", tool_use_id: "toolu_agent" }),
      index,
      TS,
    );

    const event = mapTaskMessage(
      sys({
        subtype: "task_updated",
        task_id: "t1",
        patch: { status: "completed", end_time: 1785499819327 },
      }),
      index,
      TS,
    );

    expect(event).toMatchObject({
      phase: "updated",
      status: "completed",
      toolCallId: "toolu_agent",
    });
  });

  it("maps task_notification to the terminal phase and keeps the output file", () => {
    const index = newIndex();
    mapTaskMessage(
      sys({ subtype: "task_started", task_id: "bflwfagyw", tool_use_id: "toolu_bash" }),
      index,
      TS,
    );

    const event = mapTaskMessage(
      sys({
        subtype: "task_notification",
        task_id: "bflwfagyw",
        tool_use_id: "toolu_bash",
        status: "completed",
        summary: "sleep 45 && echo finished-ok",
        output_file: "/tmp/claude-task-bflwfagyw.log",
      }),
      index,
      TS,
    );

    expect(event).toMatchObject({
      phase: "completed",
      status: "completed",
      outputFile: "/tmp/claude-task-bflwfagyw.log",
      toolCallId: "toolu_bash",
    });
    // Keep identity for nested children and run ordering, but reject more live edges.
    expect(index.get("bflwfagyw")?.terminal).toBe(true);
    expect(mapTaskMessage(sys({ subtype: "task_progress", task_id: "bflwfagyw" }), index, TS)).toBeNull();
  });

  it("surfaces the summary as the error when a task fails", () => {
    const index = newIndex();
    const event = mapTaskMessage(
      sys({
        subtype: "task_notification",
        task_id: "t9",
        tool_use_id: "toolu_x",
        status: "failed",
        summary: "command exited 1",
      }),
      index,
      TS,
    );

    expect(event).toMatchObject({ phase: "completed", status: "failed", error: "command exited 1" });
  });

  it("returns null when the task has no known tool call anchor", () => {
    // task_updated for a task whose start was never seen (e.g. resumed session).
    const event = mapTaskMessage(
      sys({ subtype: "task_updated", task_id: "orphan", patch: { status: "running" } }),
      newIndex(),
      TS,
    );
    expect(event).toBeNull();
  });

  it("returns null without a task_id", () => {
    const event = mapTaskMessage(
      sys({ subtype: "task_started", tool_use_id: "toolu_bash" }),
      newIndex(),
      TS,
    );
    expect(event).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────
// MCP elicitation bridge. Without a handler the SDK auto-declines every
// request, so these cover the paths that make a request reach the user.
// ─────────────────────────────────────────────────────────────

describe("claude.driver / buildAssistantErrorEvent", () => {
  it("says nothing for a turn that came back clean", () => {
    expect(buildAssistantErrorEvent({}, 1)).toBeNull();
  });

  it("names a failure that would otherwise read as an empty answer", () => {
    // The CLI still emits the assistant message, just with no content and this
    // flag set — so without it an expired login looks like the agent went quiet.
    expect(buildAssistantErrorEvent({ error: "authentication_failed" }, 1)).toEqual({
      type: "log",
      message: "[api] authentication failed — sign in again",
      level: "error",
      ts: 1,
      metadata: { source: "assistant_error", error: "authentication_failed" },
    });
  });

  it("keeps what the CLI retries on its own at warn", () => {
    // An overload resolves itself; an auth failure does not. Reporting both as
    // errors would train the reader to ignore the red ones.
    expect(buildAssistantErrorEvent({ error: "overloaded" }, 1)).toMatchObject({
      level: "warn",
    });
    expect(buildAssistantErrorEvent({ error: "billing_error" }, 1)).toMatchObject({
      level: "error",
    });
  });

  it("collapses a repeat of the same failure", () => {
    // A run can retry an overload many times; one line per attempt buries
    // everything else in the transcript.
    expect(
      buildAssistantErrorEvent({ error: "overloaded", lastError: "overloaded" }, 1),
    ).toBeNull();
    expect(
      buildAssistantErrorEvent({ error: "rate_limit", lastError: "overloaded" }, 1),
    ).not.toBeNull();
  });

  it("yields to the rate-limit notice, which says more", () => {
    // That line carries the scope (five_hour vs seven_day) and the reset time;
    // this one would only restate "rate limited" underneath it.
    expect(
      buildAssistantErrorEvent({ error: "rate_limit", sawRateLimitNotice: true }, 1),
    ).toBeNull();
    // But it is still the only signal when no such notice was emitted.
    expect(buildAssistantErrorEvent({ error: "rate_limit" }, 1)).toMatchObject({
      message: "[api] rate limited",
    });
    // Only rate_limit defers — nothing else has a dedicated line.
    expect(
      buildAssistantErrorEvent({ error: "overloaded", sawRateLimitNotice: true }, 1),
    ).not.toBeNull();
  });

  it("passes an unrecognized code through rather than swallowing it", () => {
    expect(buildAssistantErrorEvent({ error: "some_new_code" }, 1)).toMatchObject({
      message: "[api] some_new_code",
      level: "error",
    });
  });
});

describe("claude.driver / assistant error in the stream", () => {
  it("reports the failure and re-arms once a turn succeeds", () => {
    const cs = makeClaudeSession();
    const failing = {
      type: "assistant",
      uuid: "u1",
      session_id: "s1",
      parent_tool_use_id: null,
      error: "rate_limit",
      message: { role: "assistant", content: [] },
    } as any;

    expect(mapSDKMessage(failing, cs)[0]).toMatchObject({ level: "warn" });
    // Same code again while the episode is still running: silent.
    expect(mapSDKMessage(failing, cs)).toEqual([]);

    // A clean turn ends the episode...
    mapSDKMessage(
      {
        type: "assistant",
        uuid: "u2",
        session_id: "s1",
        parent_tool_use_id: null,
        message: { role: "assistant", content: [{ type: "text", text: "ok" }] },
      } as any,
      cs,
    );
    // ...so the next occurrence is news again.
    expect(mapSDKMessage(failing, cs)[0]).toMatchObject({ level: "warn" });
  });

  it("stays quiet about a rate limit the run already reported", () => {
    // Reproduces the observed order: the rate-limit event lands first, then the
    // turn comes back tagged rate_limit.
    const cs = makeClaudeSession();

    const [notice] = mapSDKMessage(
      {
        type: "rate_limit_event",
        rate_limit_info: { status: "rejected", rateLimitType: "five_hour" },
      } as any,
      cs,
    ) as Array<{ message: string }>;
    expect(notice.message).toContain("[rate-limit] Rate limit reached [five_hour]");

    expect(
      mapSDKMessage(
        {
          type: "assistant",
          uuid: "u1",
          session_id: "s1",
          parent_tool_use_id: null,
          error: "rate_limit",
          message: { role: "assistant", content: [] },
        } as any,
        cs,
      ),
    ).toEqual([]);
  });

  it("stays silent while only approaching the limit", () => {
    // `allowed_warning` arrives on every turn once usage is high — twice per
    // message, in warn styling, about something you cannot act on mid-run.
    // Nothing reaches the transcript until the limit actually rejects a turn.
    const cs = makeClaudeSession();

    expect(
      mapSDKMessage(
        {
          type: "rate_limit_event",
          rate_limit_info: {
            status: "allowed_warning",
            rateLimitType: "seven_day",
            utilization: 0.8,
          },
        } as any,
        cs,
      ),
    ).toEqual([]);
    expect(cs.state.sawRateLimitNotice).toBeFalsy();

    // …and with the notice withheld, the turn's own error still speaks up.
    expect(
      mapSDKMessage(
        {
          type: "assistant",
          uuid: "u1",
          session_id: "s1",
          parent_tool_use_id: null,
          error: "rate_limit",
          message: { role: "assistant", content: [] },
        } as any,
        cs,
      ),
    ).toMatchObject([{ message: "[api] rate limited" }]);
  });

  it("names the cause on an api retry", () => {
    const [event] = mapSDKMessage(
      {
        type: "system",
        subtype: "api_retry",
        attempt: 1,
        max_retries: 3,
        retry_delay_ms: 2000,
        error_status: 529,
        error: "overloaded",
      } as any,
      makeClaudeSession(),
    ) as Array<{ message: string }>;

    expect(event.message).toBe(
      "[api] Request failed: the API is overloaded [HTTP 529] (1/3) — retrying in 2s",
    );
  });
});

describe("claude.driver / buildFastModeEvent", () => {
  it("stays silent when the run never asked for fast mode", () => {
    // The CLI reports `sdk_opt_in_required` on every ordinary run; treating that
    // as a failure would warn users who never touched the button.
    expect(
      buildFastModeEvent(
        { requested: false, state: "off", reason: "sdk_opt_in_required" },
        1,
      ),
    ).toBeNull();
  });

  it("explains a refusal the CLI would otherwise swallow", () => {
    // The measured case: the request is accepted, the run serves at standard
    // speed, and nothing anywhere says so.
    expect(
      buildFastModeEvent(
        { requested: true, state: "off", reason: "extra_usage_disabled" },
        1,
      ),
    ).toEqual({
      type: "log",
      message:
        "[fast-mode] requested but not active — extra usage is turned off for this account",
      level: "warn",
      ts: 1,
      metadata: { source: "fast_mode", state: "off", reason: "extra_usage_disabled" },
    });
  });

  it("names a mid-run cooldown rather than the stale reason", () => {
    expect(
      buildFastModeEvent({ requested: true, state: "cooldown" }, 1),
    ).toMatchObject({
      message: "[fast-mode] requested but not active — paused after a rate limit",
      level: "warn",
    });
  });

  it("still reports when the CLI gives no reason", () => {
    expect(buildFastModeEvent({ requested: true, state: "off" }, 1)).toMatchObject({
      message: "[fast-mode] requested but not active",
      level: "warn",
    });
  });

  it("confirms the happy path once", () => {
    expect(buildFastModeEvent({ requested: true, state: "on" }, 1)).toMatchObject({
      message: "[fast-mode] active",
      level: "info",
    });
  });

  it("repeats nothing while the state holds", () => {
    // init and result both carry it, and a long run sees result more than once.
    expect(
      buildFastModeEvent({ requested: true, state: "off", lastState: "off" }, 1),
    ).toBeNull();
    expect(
      buildFastModeEvent({ requested: true, state: "cooldown", lastState: "on" }, 1),
    ).not.toBeNull();
  });
});

describe("claude.driver / system messages that used to be dropped", () => {
  function logs(msg: Record<string, unknown>) {
    return mapSDKMessage({ type: "system", ...msg } as any, makeClaudeSession()).filter(
      (event) => event.type === "log",
    ) as Array<{ message: string; level?: string; metadata?: Record<string, unknown> }>;
  }

  it("surfaces a model refusal that moved the turn to another model", () => {
    const [event] = logs({
      subtype: "model_refusal_fallback",
      original_model: "claude-opus-5",
      fallback_model: "claude-opus-4-8",
      api_refusal_category: "cyber",
    });

    expect(event.level).toBe("warn");
    expect(event.message).toContain("claude-opus-5 declined (cyber)");
    expect(event.message).toContain("continuing on claude-opus-4-8");
  });

  it("escalates a refusal with nowhere to fall back to", () => {
    const [event] = logs({
      subtype: "model_refusal_no_fallback",
      original_model: "claude-opus-5",
      api_refusal_category: "cyber",
    });

    expect(event.level).toBe("error");
    expect(event.message).toContain("no fallback was available");
  });

  it("surfaces a rule-denied tool call", () => {
    // Denied before canUseTool runs, so no approval dialog ever appears.
    const [event] = logs({
      subtype: "permission_denied",
      tool_name: "Bash",
      decision_reason: "matched deny rule Bash(rm:*)",
    });

    expect(event.level).toBe("warn");
    expect(event.message).toBe("[permission] Bash denied — matched deny rule Bash(rm:*)");
  });

  it("passes an informational notice through at its own level", () => {
    expect(logs({ subtype: "informational", content: "Heads up", level: "warning" })[0])
      .toMatchObject({ message: "Heads up", level: "warn" });
    expect(logs({ subtype: "informational", content: "FYI", level: "info" })[0])
      .toMatchObject({ level: "info" });
  });

  it("keeps only the notifications the CLI marks urgent", () => {
    expect(logs({ subtype: "notification", text: "Ambient", priority: "low" })).toEqual([]);
    expect(logs({ subtype: "notification", text: "Act now", priority: "immediate" })[0])
      .toMatchObject({ message: "[notice] Act now", level: "warn" });
  });

  it("drops CLI bookkeeping instead of logging it", () => {
    // These carry nothing a reader of the transcript can act on.
    expect(logs({ subtype: "thinking_tokens", estimated_tokens: 900 })).toEqual([]);
    expect(logs({ subtype: "session_state_changed", state: "idle" })).toEqual([]);
  });
});

describe("claude.driver / top-level messages that used to be raw JSON", () => {
  function events(msg: Record<string, unknown>) {
    return mapSDKMessage(msg as any, makeClaudeSession());
  }

  it("says nothing for a routine tool heartbeat", () => {
    // One per tick per running tool — this was the loudest line in the transcript.
    expect(events({ type: "tool_progress", tool_use_id: "t1", tool_name: "Bash" })).toEqual(
      [],
    );
  });

  it("reports a subagent quietly retrying", () => {
    const [event] = events({
      type: "tool_progress",
      tool_name: "Agent",
      subagent_retry: { agent_id: "a1", attempt: 2, max_retries: 3, error_category: "overloaded" },
    });

    expect(event).toMatchObject({
      type: "log",
      level: "warn",
      message: "[subagent] retrying Agent (overloaded) — attempt 2/3",
    });
  });

  it("passes a tool-use summary through as prose", () => {
    expect(events({ type: "tool_use_summary", summary: "Read 4 files" })[0]).toMatchObject({
      message: "Read 4 files",
      level: "info",
    });
  });

  it("bounds the dump for a genuinely unknown type", () => {
    const [event] = events({ type: "something_new", blob: "x".repeat(5_000) }) as Array<{
      message: string;
    }>;

    expect(event.message.length).toBeLessThan(600);
    expect(event.message).toContain("[event] something_new");
    expect(event.message.endsWith("…")).toBe(true);
  });
});

describe("claude.driver / context compaction", () => {
  const status = (uuid: string, fields: Record<string, unknown>) =>
    ({ type: "system", subtype: "status", uuid, session_id: "s1", status: null, ...fields }) as any;
  const boundary = (uuid: string) => ({
    type: "system", subtype: "compact_boundary", uuid, session_id: "s1",
    compact_metadata: { trigger: "auto", pre_tokens: 150000, post_tokens: 9000 },
  }) as any;
  const userText = (text: string) =>
    ({ type: "user", uuid: "u1", session_id: "s1", parent_tool_use_id: null, message: { role: "user", content: text } }) as any;
  const summary = "This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.";

  it("shows a compaction as one row that the boundary completes, without the summary", () => {
    const cs = makeClaudeSession();
    expect(mapSDKMessage(status("st-1", { status: "compacting" }), cs)).toEqual([expect.objectContaining({
      type: "log", message: "Compacting context…",
      metadata: { source: "context_compaction", itemId: "st-1", phase: "start" },
    })]);
    expect(mapSDKMessage(status("st-2", { status: "compacting" }), cs)).toEqual([]);

    expect(mapSDKMessage(boundary("cb-1"), cs)).toEqual([expect.objectContaining({
      type: "log", message: "Context compacted",
      metadata: expect.objectContaining({ source: "context_compaction", itemId: "st-1", phase: "complete", pre_tokens: 150000 }),
    })]);
    expect(mapSDKMessage(status("st-3", { compact_result: "success" }), cs)).toEqual([]);
    expect(mapSDKMessage(userText(summary), cs)).toEqual([]);
    expect(mapSDKMessage({ ...userText(summary), message: { role: "user", content: [{ type: "text", text: summary }] } }, cs))
      .toEqual([]);
  });

  it("completes a compaction that never reported its start", () => {
    expect(mapSDKMessage(boundary("cb-manual"), makeClaudeSession())).toEqual([expect.objectContaining({
      metadata: expect.objectContaining({ source: "context_compaction", itemId: "cb-manual", phase: "complete" }),
    })]);
  });

  it("warns about a failed compaction and starts the next one afresh", () => {
    const cs = makeClaudeSession();
    mapSDKMessage(status("st-1", { status: "compacting" }), cs);
    expect(mapSDKMessage(status("st-2", { compact_result: "failed", compact_error: "Conversation too long" }), cs))
      .toEqual([expect.objectContaining({ level: "warn", message: "[context] Compaction failed: Conversation too long" })]);
    expect(mapSDKMessage(status("st-3", { status: "compacting" }), cs)).toEqual([
      expect.objectContaining({ metadata: expect.objectContaining({ itemId: "st-3", phase: "start" }) }),
    ]);
  });

  it("leaves an unfinished compaction behind when the turn ends", () => {
    const cs = makeClaudeSession();
    mapSDKMessage(status("st-1", { status: "compacting" }), cs);
    mapSDKMessage({ type: "result", subtype: "error_during_execution", is_error: true, stop_reason: null } as any, cs);
    expect(mapSDKMessage(status("st-2", { status: "compacting" }), cs)).toEqual([
      expect.objectContaining({ metadata: expect.objectContaining({ itemId: "st-2", phase: "start" }) }),
    ]);
  });

  it("keeps a user message that only quotes the summary's opening", () => {
    expect(mapSDKMessage(userText(`Why does it say "${summary}"?`), makeClaudeSession())).toEqual([
      expect.objectContaining({ type: "log", level: "sdk-user" }),
    ]);
  });
});

describe("claude.driver / mapContextUsageResponse", () => {
  const response = {
    totalTokens: 11_236,
    maxTokens: 200_000,
    percentage: 6,
    model: "claude-haiku-4-5-20251001",
    isAutoCompactEnabled: true,
    autoCompactThreshold: 167_000,
    categories: [
      { name: "System prompt", tokens: 368 },
      { name: "System tools (deferred)", tokens: 13_198, isDeferred: true },
      { name: "Autocompact buffer", tokens: 33_000 },
      { name: "Free space", tokens: 188_679 },
    ],
  };

  it("classifies rows by the kind the CLI stamps on them", () => {
    // Claude Code >= 2.1.268 says what each row is; the name is display text.
    const event = mapContextUsageResponse(
      {
        ...response,
        categories: [
          { name: "Unused window", tokens: 100, kind: "free" },
          { name: "Free space", tokens: 50, kind: "used" },
        ],
      },
      7,
    );

    expect(event).toMatchObject({
      categories: [
        { name: "Unused window", tokens: 100, kind: "free" },
        { name: "Free space", tokens: 50, kind: "used" },
      ],
    });
  });

  it("falls back to the row name for a kind it does not know", () => {
    const event = mapContextUsageResponse(
      { ...response, categories: [{ name: "Free space", tokens: 50, kind: "reserved" }] },
      7,
    );

    expect(event).toMatchObject({
      categories: [{ name: "Free space", tokens: 50, kind: "free" }],
    });
  });

  it("classifies rows by name when the CLI predates kind", () => {
    // An older CLI (a configured binary) sends no `kind` — deferred rows are
    // flagged and the two space rows are known only by name.
    const event = mapContextUsageResponse(response, 7);

    expect(event).toEqual({
      type: "context_usage",
      totalTokens: 11_236,
      maxTokens: 200_000,
      percentage: 6,
      model: "claude-haiku-4-5-20251001",
      isAutoCompactEnabled: true,
      autoCompactThreshold: 167_000,
      categories: [
        { name: "System prompt", tokens: 368, kind: "used" },
        { name: "System tools (deferred)", tokens: 13_198, kind: "deferred" },
        { name: "Autocompact buffer", tokens: 33_000, kind: "buffer" },
        { name: "Free space", tokens: 188_679, kind: "free" },
      ],
      ts: 7,
    });
  });

  it("carries the compaction threshold so the meter can mark it", () => {
    // No Claude path supplied this before, so the threshold marker never drew.
    expect(mapContextUsageResponse(response, 7)).toMatchObject({
      isAutoCompactEnabled: true,
      autoCompactThreshold: 167_000,
    });
  });

  it("keeps an unrecognized space row as a plain category", () => {
    // Without `kind`, name matching is the only discriminator; a rename upstream
    // must not drop the row or its tokens.
    const event = mapContextUsageResponse(
      { ...response, categories: [{ name: "Unused window", tokens: 100 }] },
      7,
    );

    expect(event).toMatchObject({
      categories: [{ name: "Unused window", tokens: 100, kind: "used" }],
    });
  });

  it("returns null without a window to measure against", () => {
    expect(mapContextUsageResponse(null, 7)).toBeNull();
    expect(mapContextUsageResponse({ ...response, maxTokens: 0 }, 7)).toBeNull();
  });
});

describe("claude.driver / buildContextUsageEvent", () => {
  const snapshot = {
    model: "claude-opus-4-8",
    total_tokens: 42_000,
    raw_max_tokens: 200_000,
    percentage: 21,
  };

  it("maps a top-level snapshot onto the meter event", () => {
    expect(
      buildContextUsageEvent({ context_usage: snapshot, parent_tool_use_id: null }, 123),
    ).toEqual({
      type: "context_usage",
      totalTokens: 42_000,
      // The window is the CLI's *resolved autocompact window*, not the model's
      // raw limit — the meter measures against the same boundary `/context` does.
      maxTokens: 200_000,
      percentage: 21,
      model: "claude-opus-4-8",
      ts: 123,
    });
  });

  it("passes an over-limit total through unclamped", () => {
    // total_tokens is documented as unclamped; clamping is the meter's job, and
    // swallowing the overflow here would hide a context overrun.
    const event = buildContextUsageEvent(
      {
        context_usage: { ...snapshot, total_tokens: 210_000, percentage: 105 },
        parent_tool_use_id: null,
      },
      123,
    );
    expect(event).toMatchObject({ totalTokens: 210_000, percentage: 105 });
  });

  it("ignores a subagent's snapshot", () => {
    // A subagent (e.g. haiku) has its own window; letting it through would
    // clobber the main conversation's reading.
    expect(
      buildContextUsageEvent(
        { context_usage: snapshot, parent_tool_use_id: "toolu_parent" },
        123,
      ),
    ).toBeNull();
  });

  it("returns null when the CLI sends no snapshot", () => {
    // Older configured binaries omit the field; the caller falls back to the
    // modelUsage-derived estimate instead.
    expect(buildContextUsageEvent({ parent_tool_use_id: null }, 123)).toBeNull();
  });

  it("returns null when there is no window to measure against", () => {
    expect(
      buildContextUsageEvent(
        { context_usage: { ...snapshot, raw_max_tokens: 0 }, parent_tool_use_id: null },
        123,
      ),
    ).toBeNull();
  });

  it("passes the category partition through as semantic rows", () => {
    // Colors are the renderer's call — the driver ships kinds, never presentation.
    const event = buildContextUsageEvent(
      {
        context_usage: {
          ...snapshot,
          categories: [
            { name: "System prompt", tokens: 12_000, kind: "used" },
            { name: "Free", tokens: 158_000, kind: "free" },
          ],
        },
        parent_tool_use_id: null,
      },
      123,
    );

    expect(event).toMatchObject({
      categories: [
        { name: "System prompt", tokens: 12_000, kind: "used" },
        { name: "Free", tokens: 158_000, kind: "free" },
      ],
    });
  });

  it("drops rows the renderer could not classify", () => {
    // The kinds come off a subprocess; an unknown one has no lane in the meter,
    // and a zero-token row would only render as a minimum-width sliver.
    const event = buildContextUsageEvent(
      {
        context_usage: {
          ...snapshot,
          categories: [
            { name: "Messages", tokens: 12_000, kind: "used" },
            { name: "Mystery", tokens: 5_000, kind: "something_new" },
            { name: "Skills", tokens: 0, kind: "used" },
          ],
        },
        parent_tool_use_id: null,
      },
      123,
    );

    expect(event).toMatchObject({ categories: [{ name: "Messages", kind: "used" }] });
  });

  it("omits the field entirely when nothing survives", () => {
    // An empty array would make the renderer draw an empty legend frame.
    const event = buildContextUsageEvent(
      {
        context_usage: { ...snapshot, categories: [{ name: "x", tokens: 0, kind: "used" }] },
        parent_tool_use_id: null,
      },
      123,
    );

    expect(event).not.toHaveProperty("categories");
  });
});

describe("claude.driver / elicitation handler", () => {
  const FORM_REQUEST = {
    serverName: "linear",
    message: "Provide your workspace credentials",
    mode: "form" as const,
    requestedSchema: {
      properties: { apiKey: { type: "string" } },
      required: ["apiKey"],
    },
  };

  function opts() {
    return { signal: new AbortController().signal };
  }

  it("routes the request to the approval broker as an elicitation", async () => {
    const requestApproval = vi.fn().mockResolvedValue({
      requestId: "x",
      approved: true,
      answer: JSON.stringify({ apiKey: "sk-123" }),
    });
    const handler = createClaudeElicitationHandler({ runId: "run-1", requestApproval });

    await expect(handler(FORM_REQUEST, opts())).resolves.toEqual({
      action: "accept",
      content: { apiKey: "sk-123" },
    });
    expect(requestApproval).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: "run-1",
        kind: "elicitation",
        serverName: "linear",
        elicitationMode: "form",
        question: "Provide your workspace credentials",
        requestedSchema: FORM_REQUEST.requestedSchema,
      }),
    );
  });

  it("declines when the user dismisses", async () => {
    const handler = createClaudeElicitationHandler({
      runId: "run-1",
      requestApproval: vi.fn().mockResolvedValue({ requestId: "x", approved: false }),
    });
    await expect(handler(FORM_REQUEST, opts())).resolves.toEqual({ action: "decline" });
  });

  // A URL elicitation is a browser round-trip; there is no content to send back.
  it("returns cancel for explicit form cancellation", async () => {
    const handler = createClaudeElicitationHandler({
      runId: "run-1",
      requestApproval: vi.fn().mockResolvedValue({ requestId: "x", approved: false, answer: "cancel" }),
    });
    await expect(handler(FORM_REQUEST, opts())).resolves.toEqual({ action: "cancel" });
  });

  it("accepts a url elicitation without content", async () => {
    const handler = createClaudeElicitationHandler({
      runId: "run-1",
      requestApproval: vi.fn().mockResolvedValue({ requestId: "x", approved: true }),
    });
    await expect(
      handler(
        { serverName: "notion", message: "Authenticate", mode: "url", url: "https://x.test" },
        opts(),
      ),
    ).resolves.toEqual({ action: "accept" });
  });

  // Sending content we know is malformed surfaces as an opaque server-side
  // validation error; declining names the real problem.
  it("declines a form accepted without usable content", async () => {
    const handler = createClaudeElicitationHandler({
      runId: "run-1",
      requestApproval: vi
        .fn()
        .mockResolvedValue({ requestId: "x", approved: true, answer: "not json" }),
    });
    await expect(handler(FORM_REQUEST, opts())).resolves.toEqual({ action: "decline" });
  });

  it("drops values MCP cannot express rather than sending them", async () => {
    const handler = createClaudeElicitationHandler({
      runId: "run-1",
      requestApproval: vi.fn().mockResolvedValue({
        requestId: "x",
        approved: true,
        answer: JSON.stringify({ keep: "a", n: 2, flag: true, tags: ["x"], nested: { a: 1 } }),
      }),
    });
    await expect(handler(FORM_REQUEST, opts())).resolves.toEqual({
      action: "accept",
      content: { keep: "a", n: 2, flag: true, tags: ["x"] },
    });
  });

  it("cancels immediately when the signal is already aborted", async () => {
    const requestApproval = vi.fn();
    const controller = new AbortController();
    controller.abort();
    const handler = createClaudeElicitationHandler({ runId: "run-1", requestApproval });

    await expect(handler(FORM_REQUEST, { signal: controller.signal })).resolves.toEqual({
      action: "cancel",
    });
    expect(requestApproval).not.toHaveBeenCalled();
  });

  // A control stream can close while a dialog is parked; the broker entry has to
  // be released too or the renderer keeps a dialog nothing will ever answer.
  it("releases the broker entry when aborted mid-request", async () => {
    const controller = new AbortController();
    const cancelApproval = vi.fn();
    const handler = createClaudeElicitationHandler({
      runId: "run-1",
      requestApproval: () => new Promise(() => {}),
      cancelApproval,
    });

    const pending = handler(FORM_REQUEST, { signal: controller.signal });
    controller.abort();
    await expect(pending).resolves.toEqual({ action: "cancel" });
    expect(cancelApproval).toHaveBeenCalledTimes(1);
  });
});

describe("normalizeSubagentOutput", () => {
  it("joins text blocks and strips the SDK's bookkeeping block", () => {
    const { text, agentId } = normalizeSubagentOutput([
      { type: "text", text: "## Security Review\n\nNo genuine findings." },
      {
        type: "text",
        text: "agentId: a5568de99bd93dcf5 (use SendMessage to continue)\nsubagent_tokens: 90281",
      },
    ]);

    expect(text).toBe("## Security Review\n\nNo genuine findings.");
    expect(agentId).toBe("a5568de99bd93dcf5");
  });

  it("passes plain string output through, still extracting the agentId", () => {
    const { text, agentId } = normalizeSubagentOutput(
      "All done.\nagentId: abcdef123456 inline mention",
    );
    expect(text).toContain("All done.");
    expect(agentId).toBe("abcdef123456");
  });

  it("stringifies non-block objects instead of dropping them", () => {
    const { text } = normalizeSubagentOutput({ some: "object" });
    expect(text).toContain("some");
  });

  it("returns undefined text for empty output", () => {
    expect(normalizeSubagentOutput(undefined).text).toBeUndefined();
  });
});

// ─────────────────────────────────────────────────────────────
// Subagent event sequence (spawn → children → ack/result)
// ─────────────────────────────────────────────────────────────

describe("claude.driver / permission mode tracking", () => {
  it("follows the permission mode the CLI reports", () => {
    const permissionMode = createClaudePermissionModeRef("bypassPermissions");
    const cs = makeClaudeSession({ permissionMode });

    mapSDKMessage({ type: "system", subtype: "status", status: null, permissionMode: "plan" } as any, cs);
    expect(permissionMode).toEqual({ current: "plan", beforePlan: "bypassPermissions" });

    mapSDKMessage(
      { type: "system", subtype: "status", status: null, permissionMode: "bypassPermissions" } as any,
      cs,
    );
    expect(permissionMode).toEqual({ current: "bypassPermissions" });
  });

  it("enters plan mode as soon as EnterPlanMode succeeds", () => {
    const permissionMode = createClaudePermissionModeRef("auto");
    const cs = makeClaudeSession({ permissionMode });
    cs.toolCallIndex.set("tool-enter", { toolName: "EnterPlanMode" });

    mapSDKMessage(
      {
        type: "user",
        session_id: "s",
        parent_tool_use_id: null,
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "tool-enter", content: "Entered plan mode." }],
        },
      } as any,
      cs,
    );

    expect(permissionMode).toEqual({ current: "plan", beforePlan: "auto" });
  });

  it("ignores a failed EnterPlanMode and a mode it does not know", () => {
    const permissionMode = createClaudePermissionModeRef("bypassPermissions");
    const cs = makeClaudeSession({ permissionMode });
    cs.toolCallIndex.set("tool-enter", { toolName: "EnterPlanMode" });

    mapSDKMessage(
      {
        type: "user",
        session_id: "s",
        parent_tool_use_id: null,
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "tool-enter", content: "denied", is_error: true }],
        },
      } as any,
      cs,
    );
    mapSDKMessage({ type: "system", subtype: "status", status: null, permissionMode: "yolo" } as any, cs);

    expect(permissionMode).toEqual({ current: "bypassPermissions" });
  });
});

describe("Claude final-answer identity", () => {
  const message = (id: string, content: object[], parent: string | null = null) => ({
    type: "assistant", uuid: `block-${id}`, session_id: "s1", parent_tool_use_id: parent,
    message: { id, role: "assistant", content },
  }) as any;
  const result = (overrides: object = {}) => ({
    type: "result", subtype: "success", is_error: false, stop_reason: "end_turn", result: "Final answer",
    ...overrides,
  }) as any;

  it("confirms the final API message, including split blocks, without inserting the answer twice", () => {
    const cs = makeClaudeSession();
    mapSDKMessage(message("progress", [{ type: "text", text: "Working" }, { type: "tool_use", id: "tool-1", name: "Read", input: {} }]), cs);
    const first = mapSDKMessage(message("final", [{ type: "text", text: "First part" }]), cs);
    const second = mapSDKMessage(message("final", [{ type: "text", text: "Second part" }]), cs);
    mapSDKMessage(message("child", [{ type: "text", text: "Subagent result" }], "tool-1"), cs);
    cs.state.hasAssistantContent = true;
    const events = mapSDKMessage(result(), cs);
    expect([first[0], second[0]]).toEqual([1, 2].map(() => expect.objectContaining({
      metadata: expect.objectContaining({ providerMessageId: "final", providerMessageUuid: "block-final", messagePhase: "commentary" }),
    })));
    expect(events.filter((event) => event.type === "artifact")).toEqual([]);
    expect(events.filter((event) => event.type === "message_phase"))
      .toEqual([expect.objectContaining({ messageId: "final", phase: "final_answer" })]);
    expect(mapSDKMessage(result(), cs).filter((event) => event.type === "message_phase")).toEqual([]);
  });

  it.each(["max_tokens", "refusal", "tool_use"])("does not promote partial output on %s", (stop_reason) => {
    const cs = makeClaudeSession();
    mapSDKMessage(message("partial", [{ type: "text", text: "Partial" }]), cs);
    cs.state.hasAssistantContent = true;
    expect(mapSDKMessage(result({ stop_reason }), cs).some((event) => event.type === "message_phase")).toBe(false);
  });

  it("does not promote commentary whose message requested a tool", () => {
    const cs = makeClaudeSession();
    mapSDKMessage(message("working", [{ type: "text", text: "Working" }]), cs);
    mapSDKMessage(message("working", [{ type: "tool_use", id: "tool-1", name: "Read", input: {} }]), cs);
    cs.state.hasAssistantContent = true;
    expect(mapSDKMessage(result(), cs).some((event) => event.type === "message_phase")).toBe(false);
  });

  it("marks a result-only response as final", () => {
    const events = mapSDKMessage(result(), makeClaudeSession());
    expect(events).toContainEqual(expect.objectContaining({ type: "artifact", content: "Final answer",
      metadata: { source: "result.message", messagePhase: "final_answer" } }));
  });

  it("retains a result-only answer once, without promoting it or using it as the Auto error", () => {
    const cs = makeClaudeSession();
    const events = mapSDKMessage(result({ is_error: true, terminal_reason: "completed",
      errors: ["Generic error from Claude Code"], permission_denials: [
        { tool_name: "Write", tool_use_id: "one", auto_mode_unchecked: "no_verdict" },
        { tool_name: "Write", tool_use_id: "two", auto_mode_unchecked: "no_verdict" },
        { tool_name: "Edit", tool_use_id: "three", auto_mode_unchecked: "no_check_in_session" },
      ] }), cs);
    expect(cs.state.lastResultError).toBe("Claude skipped Write and Edit because the required checks or approvals could not be completed.");
    expect(events.filter(e => e.type === "artifact")).toEqual([
      { type: "artifact", kind: "report", content: "Final answer", metadata: { source: "result.message" } },
    ]);
  });

  it("keeps an API error distinct from an ordinary permission denial", () => {
    const cs = makeClaudeSession();
    const events = mapSDKMessage(result({ is_error: true, terminal_reason: "api_error", result: "Model unavailable",
      permission_denials: [{ tool_name: "Bash", tool_use_id: "one" }] }), cs);
    expect(cs.state.lastResultError).toBe("Model unavailable");
    expect(events).toEqual([expect.objectContaining({ type: "log", level: "error", message: "[error] Model unavailable" })]);
  });

  it("honors a modern CLI's explicit non-error result for an unchecked call", () => {
    const cs = makeClaudeSession();
    const events = mapSDKMessage(result({ is_error: false, permission_denials: [
      { tool_name: "Write", tool_use_id: "blocked", auto_mode_unchecked: "no_verdict" },
    ] }), cs);
    expect(cs.state.lastResultError).toBeUndefined();
    expect(events).toEqual([expect.objectContaining({ type: "artifact", content: "Final answer",
      metadata: { source: "result.message", messagePhase: "final_answer" } })]);
  });

  it("does not repeat an assistant API error or mistake it for an earlier unchecked action", () => {
    const cs = makeClaudeSession();
    mapSDKMessage({ ...message("failed", []), error: "authentication_failed" }, cs);
    const events = mapSDKMessage(result({ is_error: true, terminal_reason: "api_error", result: "Please run /login",
      errors: ["Auto mode could not check an earlier action."],
      permission_denials: [{ tool_name: "Bash", tool_use_id: "one", auto_mode_unchecked: "no_verdict" }] }), cs);
    expect(cs.state.lastResultError).toBe("Please run /login");
    expect(events).toEqual([]);
  });

  it.each([
    { scenario: "unresolved check", failed: true },
    { scenario: "unrelated read", next: { name: "Read", input: { file_path: "file" } }, failed: true },
    { scenario: "different Bash call", next: { name: "Bash", input: { command: "pwd" } }, failed: true },
    { scenario: "successful retry", next: { name: "Bash", input: { command: "mv a b" } } },
    { scenario: "different denial", denialId: "another" },
    { scenario: "subagent call", parent: "agent" },
    { scenario: "ordinary denial", kind: "denied" },
    { scenario: "explicit opt-out", optOut: "1" },
    { scenario: "modern CLI cleared the denial", version: "2.1.337" },
  ])("correlates Auto failures on older runtimes — $scenario", ({ failed, next, denialId, parent, kind, optOut, version }) => {
    const cs = makeClaudeSession({ options: { env: { CLAUDE_CODE_DISABLE_UNCHECKED_ACTIONS_ERROR: optOut } } });
    mapSDKMessage({ type: "system", subtype: "init", claude_code_version: version ?? "2.1.334", permissionMode: "auto" }, cs);
    mapSDKMessage(message("first", [{ type: "tool_use", id: "blocked", name: "Bash", input: { command: "mv a b" } }]), cs);
    mapSDKMessage({ type: "user", parent_tool_use_id: parent ?? null,
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: "blocked", is_error: true }] },
      tool_result_meta: [{ id: "blocked", non_execution_kind: kind ?? "automode-parsing-error", refused_by: "auto_mode" }] }, cs);
    if (next) {
      mapSDKMessage(message("second", [{ type: "tool_use", id: "later", ...next }]), cs);
      mapSDKMessage({ type: "user", message: { role: "user",
        content: [{ type: "tool_result", tool_use_id: "later", content: "Done" }] } }, cs);
    }
    const events = mapSDKMessage(result({ permission_denials: [{ tool_name: "Bash", tool_use_id: denialId ?? "blocked" }] }), cs);
    if (failed) expect(cs.state.lastResultError).toContain("Claude skipped Bash");
    else expect(cs.state.lastResultError).toBeUndefined();
    expect(events.some(e => e.type === "artifact" && e.metadata?.messagePhase === "final_answer")).toBe(!failed);
  });
});

function makeClaudeSession(overrides: Record<string, unknown> = {}) {
  return {
    runId: "run-1",
    options: {},
    abortController: new AbortController(),
    fastModeRequested: false,
    permissionMode: createClaudePermissionModeRef("default"),
    ...overrides,
    state: { hasAssistantContent: false },
    toolCallIndex: new Map(),
    taskIndex: new Map(),
    partialTextBuffers: new Map(),
    partialThinkingBuffers: new Map(),
    isInitial: true,
  } as any;
}

describe("mapSDKMessage native task identity", () => {
  const system = (subtype: string, detail: Record<string, unknown>) => ({
    type: "system", subtype, uuid: "u1", session_id: "s1", ...detail,
  }) as any;
  const start = (cs: any, taskId: string, toolId: string, runId = "002", parentTaskId?: string) =>
    mapSDKMessage(system("task_started", { task_id: taskId, tool_use_id: toolId, run_id: runId,
      task_type: "local_agent", subagent_type: "Explore", parent_task_id: parentTaskId }), cs);
  const snapshot = (cs: any, tasks: Record<string, unknown>[]) =>
    mapSDKMessage(system("background_tasks_changed", { tasks }), cs);

  it("keeps MCP status and final resource links on their own call after its acknowledgement", () => {
    const cs = makeClaudeSession();
    const background = { task_id: "report", run_id: "001", task_type: "mcp_task", description: "Build report" };
    snapshot(cs, [background]);
    mapSDKMessage(system("task_started", { task_id: "report", run_id: "001", tool_use_id: "call-report" }), cs);
    cs.toolCallIndex.set("call-report", { toolName: "mcp__reports__build", input: {} });
    mapSDKMessage({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [
      { type: "tool_result", tool_use_id: "call-report", content: "Running in the background" },
    ] } } as any, cs);
    expect(mapSDKMessage(system("task_progress", { task_id: "report", run_id: "001", summary: "Exporting 3 rows" }), cs))
      .toContainEqual(expect.objectContaining({ type: "task", taskType: "mcp_task", toolCallId: "call-report",
        status: "running", summary: "Exporting 3 rows" }));
    const resourceLinks = [{ uri: "https://example.test/report.csv", name: "Report", mimeType: "text/csv" }];
    mapSDKMessage(system("task_updated", { task_id: "report", run_id: "001", patch: { status: "completed" } }), cs);
    const final = system("task_notification", { task_id: "report", run_id: "001", status: "completed",
      summary: "Exported 3 rows", output_file: "/tmp/report.output", resource_links: resourceLinks });
    expect(mapSDKMessage(final, cs)).toContainEqual(expect.objectContaining({ type: "task", taskType: "mcp_task",
      toolCallId: "call-report", status: "completed", summary: "Exported 3 rows", resourceLinks }));
    expect(mapSDKMessage(final, cs)).toEqual([]);
    expect(mapSDKMessage(system("task_progress", { task_id: "report", run_id: "001", summary: "Late progress" }), cs)).toEqual([]);
  });

  it.each(["failed", "stopped"])("retains the MCP task's %s outcome without publishing result links", (status) => {
    const cs = makeClaudeSession();
    mapSDKMessage(system("task_started", { task_id: "report", tool_use_id: "call-report", task_type: "mcp_task" }), cs);
    const [event] = mapSDKMessage(system("task_notification", { task_id: "report", status, summary: "Export stopped",
      resource_links: [{ uri: "https://example.test/incomplete", name: "Incomplete" }] }), cs);
    expect(event).toMatchObject({ type: "task", phase: "completed", status, taskType: "mcp_task", toolCallId: "call-report" });
    expect(event).toHaveProperty("resourceLinks", undefined);
  });

  it("uses agent_id for child messages even without parent_tool_use_id", () => {
    const cs = makeClaudeSession();
    start(cs, "agent-1", "spawn-1");
    const [report, tool] = mapSDKMessage({ type: "assistant", uuid: "child", session_id: "s1",
      agent_id: "agent-1", parent_tool_use_id: null, message: { role: "assistant", model: "child-model", content: [
        { type: "text", text: "Child report" }, { type: "tool_use", id: "read-1", name: "Read", input: {} },
      ] } } as any, cs).filter((event) => event.type === "artifact" || event.type === "tool_call");
    expect(report).toMatchObject({ metadata: { isFromSubagent: true, agentId: "agent-1", parentToolUseId: "spawn-1", providerRunId: "002" } });
    expect(tool).toMatchObject({ metadata: { isFromSubagent: true, agentId: "agent-1", parentToolUseId: "spawn-1" } });
    expect(cs.state.lastAssistantMessage).toBeUndefined();
    expect(resolveClaudeTurnModel("main-model", { type: "assistant", agent_id: "agent-1",
      parent_tool_use_id: null, message: { model: "child-model" } } as any)).toBe("main-model");
  });

  it("keeps a child's immediate parent after that parent has completed", () => {
    const cs = makeClaudeSession();
    start(cs, "parent", "spawn-parent");
    mapSDKMessage(system("task_notification", { task_id: "parent", run_id: "002", status: "completed" }), cs);
    expect(start(cs, "child", "spawn-child", "003", "parent")).toContainEqual(expect.objectContaining({
      type: "task", parentTaskId: "parent", parentToolCallId: "spawn-parent", providerRunId: "003",
    }));
  });

  it.each(["task_notification", "task_progress", "task_updated", "task_started"])("ignores a late %s from an earlier execution", (subtype) => {
    const cs = makeClaudeSession();
    start(cs, "agent", "spawn-old", "001");
    start(cs, "agent", "send-new", "002");
    expect(mapSDKMessage(system(subtype, { task_id: "agent", tool_use_id: "spawn-old", run_id: "001",
      status: "failed", summary: "Old failure", patch: { status: "failed" } }), cs)).toEqual([]);
    expect(mapSDKMessage(system("task_progress", { task_id: "agent", run_id: "002" }), cs)).toContainEqual(
      expect.objectContaining({ type: "task", toolCallId: "send-new", status: "running", providerRunId: "002" }));
  });

  it("does not lend an old execution's tool anchor to a newer unanchored progress event", () => {
    const cs = makeClaudeSession();
    start(cs, "agent", "spawn-old", "001");
    expect(mapSDKMessage(system("task_progress", { task_id: "agent", run_id: "002" }), cs)).toEqual([]);
    expect(start(cs, "agent", "send-new", "002")).toContainEqual(expect.objectContaining({ toolCallId: "send-new" }));
  });

  it("resumes an agent recorded by an older CLI when its first native execution id arrives", () => {
    const cs = makeClaudeSession();
    mapSDKMessage(system("task_started", { task_id: "agent", tool_use_id: "spawn", task_type: "local_agent" }), cs);
    mapSDKMessage(system("task_notification", { task_id: "agent", status: "failed" }), cs);
    expect(mapSDKMessage(system("task_started", { task_id: "agent", run_id: "001", task_type: "local_agent" }), cs))
      .toContainEqual(expect.objectContaining({ type: "task", status: "running", providerRunId: "001", toolCallId: "spawn" }));
  });

  it("replaces background membership without inferring a successful completion", () => {
    const cs = makeClaudeSession();
    const background = { task_id: "agent", run_id: "002", task_type: "local_agent", subagent_type: "Explore", description: "Review", ambient: false };
    // The level may arrive before its start edge.
    expect(snapshot(cs, [background])).toEqual([]);
    expect(start(cs, "agent", "spawn")).toContainEqual(expect.objectContaining({
      type: "task", backgroundActive: true, isBackgrounded: true, ambient: false,
    }));
    const removed = snapshot(cs, []);
    expect(removed).toContainEqual(expect.objectContaining({ type: "task", backgroundActive: false, toolCallId: "spawn" }));
    expect(removed.some((event) => event.type === "task" && (event.status === "completed" || event.phase === "completed"))).toBe(false);
    expect(cs.backgroundTasks.size).toBe(0);
  });

  it("updates parent and ambient metadata from the full background snapshot", () => {
    const cs = makeClaudeSession();
    start(cs, "parent", "spawn-parent");
    start(cs, "child", "spawn-child", "002", "parent");
    expect(snapshot(cs, [{ task_id: "child", run_id: "002", task_type: "local_agent", description: "Watch", ambient: true }]))
      .toContainEqual(expect.objectContaining({ type: "task", taskId: "child", parentTaskId: null,
        parentToolCallId: null, ambient: true, backgroundActive: true }));
  });

  it("does not reopen a completed execution when its finishing snapshot arrives later", () => {
    const cs = makeClaudeSession();
    start(cs, "agent", "spawn");
    snapshot(cs, [{ task_id: "agent", run_id: "002", task_type: "local_agent", description: "Review" }]);
    mapSDKMessage(system("task_notification", { task_id: "agent", run_id: "002", status: "completed" }), cs);
    snapshot(cs, []);
    expect(mapSDKMessage(system("task_progress", { task_id: "agent", run_id: "002" }), cs)).toEqual([]);
    expect(start(cs, "agent", "spawn", "001")).toEqual([]);
    expect(start(cs, "agent", "send", "003")).toContainEqual(expect.objectContaining({ status: "running", toolCallId: "send" }));
  });

  it("tags native child tool results and user messages with the same agent identity", () => {
    const cs = makeClaudeSession();
    start(cs, "child", "spawn");
    cs.toolCallIndex.set("read", { toolName: "Read" });
    expect(mapSDKMessage({ type: "user", session_id: "s1", parent_tool_use_id: null, agent_id: "child",
      message: { role: "user", content: [ { type: "tool_result", tool_use_id: "read", content: "ok" } ] } } as any, cs))
      .toContainEqual(expect.objectContaining({ type: "tool_call", metadata: expect.objectContaining({
        agentId: "child", parentToolUseId: "spawn", isFromSubagent: true,
      }) }));
    expect(mapSDKMessage({ type: "user", session_id: "s1", parent_tool_use_id: null, agent_id: "child",
      message: { role: "user", content: "Child feedback" } } as any, cs))
      .toContainEqual(expect.objectContaining({ type: "log", metadata: expect.objectContaining({ agentId: "child", isFromSubagent: true }) }));
  });
});

describe("mapSDKMessage detached web results", () => {
  const toolResult = (toolUseId: string, output: unknown, raw?: unknown, isError = false) => ({
    type: "user" as const, uuid: "result-1", session_id: "session-1", parent_tool_use_id: null,
    message: { role: "user" as const, content: [{ type: "tool_result", tool_use_id: toolUseId, content: output, is_error: isError }] },
    tool_use_result: raw,
  });

  it.each(["WebFetch", "WebSearch"])("keeps %s open until its real result arrives in a later turn", (toolName) => {
    const cs = makeClaudeSession();
    const input = { query: "SDK docs" };
    mapSDKMessage({ type: "assistant", uuid: "start-1", session_id: "session-1", parent_tool_use_id: null,
      message: { role: "assistant", content: [{ type: "tool_use", id: "web-1", name: toolName, input }] } }, cs);

    expect(mapSDKMessage(toolResult("web-1", "Result will follow", { detachedToolCall: true }), cs)).toEqual([]);
    expect(cs.toolCallIndex.get("web-1")).toMatchObject({ toolName, input });
    mapSDKMessage({ type: "result", subtype: "success", is_error: false, result: "", stop_reason: "end_turn",
      total_cost_usd: 0, num_turns: 1, modelUsage: {}, permission_denials: [] } as any, cs);
    expect(cs.toolCallIndex.has("web-1")).toBe(true);

    const [complete] = mapSDKMessage(toolResult("web-1", "Fetched SDK docs"), cs);
    expect(complete).toMatchObject({ type: "tool_call", toolName, input, output: "Fetched SDK docs",
      metadata: { phase: "complete", toolCallId: "web-1" } });
    expect(cs.toolCallIndex.has("web-1")).toBe(false);
  });

  it("settles a detached call as an error when the eventual result fails", () => {
    const cs = makeClaudeSession();
    cs.toolCallIndex.set("web-1", { toolName: "WebFetch", input: { url: "https://docs.test" } });
    mapSDKMessage(toolResult("web-1", "Result will follow", { detachedToolCall: true }), cs);

    const [complete] = mapSDKMessage(toolResult("web-1", "Fetch failed", undefined, true), cs);
    expect(complete).toMatchObject({ toolName: "WebFetch", error: '"Fetch failed"',
      metadata: { phase: "complete", toolCallId: "web-1" } });
    expect(cs.toolCallIndex.has("web-1")).toBe(false);
  });

  it.each([undefined, { detachedToolCall: false }, { structuredContent: { detachedToolCall: true } }])(
    "does not treat ordinary tool data as a detached signal (%j)", (raw) => {
      const cs = makeClaudeSession();
      cs.toolCallIndex.set("web-1", { toolName: "WebFetch" });
      const [complete] = mapSDKMessage(toolResult("web-1", '{"detachedToolCall":true}', raw), cs);
      expect(complete).toMatchObject({ output: '{"detachedToolCall":true}', metadata: { phase: "complete" } });
      expect(cs.toolCallIndex.has("web-1")).toBe(false);
    },
  );

  it("does not apply one message-level signal to several tool results", () => {
    const cs = makeClaudeSession();
    cs.toolCallIndex.set("web-1", { toolName: "WebFetch" });
    cs.toolCallIndex.set("web-2", { toolName: "WebSearch" });
    const msg = toolResult("web-1", "First result", { detachedToolCall: true });
    msg.message.content.push({ type: "tool_result", tool_use_id: "web-2", content: "Second result", is_error: false });
    const complete = mapSDKMessage(msg, cs);
    expect(complete).toHaveLength(2);
    expect(cs.toolCallIndex.size).toBe(0);
  });

  it("keeps a legacy result signal open until a real payload arrives", () => {
    const cs = makeClaudeSession();
    cs.toolCallIndex.set("web-1", { toolName: "WebFetch" });
    expect(mapSDKMessage({ type: "tool_result", tool_use_id: "web-1", result: { detachedToolCall: true } }, cs)).toEqual([]);
    expect(cs.toolCallIndex.has("web-1")).toBe(true);
    const [complete] = mapSDKMessage({ type: "tool_result", tool_use_id: "web-1", result: "Real page" }, cs);
    expect(complete).toMatchObject({ toolName: "WebFetch", output: "Real page", metadata: { phase: "complete" } });
  });
});

describe("buildSubagentCompletionEvent", () => {
  it("treats a launch ack as still-running, not completion", () => {
    const event = buildSubagentCompletionEvent({
      input: { subagent_type: "general-purpose" },
      output: [
        { type: "text", text: "Async agent launched successfully. (This tool result is internal.)" },
        { type: "text", text: "agentId: abc123def456 (use SendMessage to continue)" },
      ],
      toolUseId: "toolu_1",
      ts: 1000,
    }) as any;

    expect(event.phase).toBe("running");
    expect(event.result).toBeUndefined();
    expect(event.agentId).toBe("abc123def456");
  });

  it("trusts the structured run_in_background flag over the ack prose", () => {
    const event = buildSubagentCompletionEvent({
      input: { subagent_type: "general-purpose", run_in_background: true },
      // Hypothetical future SDK wording that no longer matches the regex.
      output: [{ type: "text", text: "Agent dispatched to background." }],
      toolUseId: "toolu_1",
      ts: 1000,
    }) as any;

    expect(event.phase).toBe("running");
  });

  it("flattens a real completion into result text", () => {
    const event = buildSubagentCompletionEvent({
      input: { subagent_type: "general-purpose" },
      output: [
        { type: "text", text: "## Review\n\nNo findings." },
        { type: "text", text: "agentId: abc123 (use SendMessage)" },
      ],
      toolUseId: "toolu_1",
      ts: 1000,
    }) as any;

    expect(event.phase).toBe("completed");
    expect(event.result).toBe("## Review\n\nNo findings.");
  });

  it("maps an errored tool_result to failed", () => {
    const event = buildSubagentCompletionEvent({
      input: { subagent_type: "general-purpose" },
      output: "boom",
      error: "boom",
      toolUseId: "toolu_1",
      ts: 1000,
    }) as any;

    expect(event.phase).toBe("failed");
    expect(event.error).toBe("boom");
  });
});

describe("mapSDKMessage subagent sequence", () => {
  it("tags a subagent's child tool call with its parent and spawn origin", () => {
    const cs = makeClaudeSession();
    const events = mapSDKMessage(
      {
        type: "assistant",
        uuid: "u1",
        session_id: "s1",
        parent_tool_use_id: "toolu_parent",
        message: {
          role: "assistant",
          content: [
            { type: "tool_use", id: "toolu_child", name: "Read", input: { file_path: "a.ts" } },
          ],
        },
      } as any,
      cs,
    );

    const child = events.find((e) => e.type === "tool_call") as any;
    expect(child?.metadata).toMatchObject({
      phase: "start",
      toolCallId: "toolu_child",
      parentToolUseId: "toolu_parent",
      isFromSubagent: true,
    });
  });

  it("emits invoked on the Agent tool_use and running on its launch ack", () => {
    const cs = makeClaudeSession();
    const spawnEvents = mapSDKMessage(
      {
        type: "assistant",
        uuid: "u1",
        session_id: "s1",
        parent_tool_use_id: null,
        message: {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: "toolu_agent",
              name: "Agent",
              input: { subagent_type: "general-purpose", description: "Security review" },
            },
          ],
        },
      } as any,
      cs,
    );
    expect(spawnEvents).toContainEqual(
      expect.objectContaining({ type: "subagent", phase: "invoked", parentToolUseId: "toolu_agent" }),
    );

    const ackEvents = mapSDKMessage(
      {
        type: "user",
        session_id: "s1",
        parent_tool_use_id: null,
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_agent",
              content: [
                { type: "text", text: "Async agent launched successfully." },
                { type: "text", text: "agentId: abc123 (use SendMessage)" },
              ],
            },
          ],
        },
      } as any,
      cs,
    );

    expect(ackEvents).toContainEqual(
      expect.objectContaining({
        type: "subagent",
        phase: "running",
        parentToolUseId: "toolu_agent",
        agentId: "abc123",
      }),
    );
    expect(
      ackEvents.filter((e) => e.type === "subagent" && (e as any).phase === "completed"),
    ).toHaveLength(0);
  });
});

describe("claude.driver / buildClaudePermissionModeOptions with a tool policy", () => {
  it("removes disallowed tools from the effective allowlist and denies them", () => {
    const options = buildClaudePermissionModeOptions("acceptEdits", undefined, {
      allowedTools: null,
      disallowedTools: ["Bash"],
    });

    expect(options.allowedTools).not.toContain("Bash");
    expect(options.allowedTools).toEqual(
      DEFAULT_ALLOWED_TOOLS.filter((t) => t !== "Bash"),
    );
    expect(options.disallowedTools).toEqual(["Bash"]);
    const settings = options.settings as {
      permissions: { allow: string[]; deny?: string[] };
    };
    expect(settings.permissions.allow).not.toContain("Bash");
    expect(settings.permissions.deny).toEqual(["Bash"]);
  });

  it("replaces the allowlist wholesale when the policy provides one", () => {
    const options = buildClaudePermissionModeOptions("default", undefined, {
      allowedTools: ["Read", "Glob", "Grep"],
      disallowedTools: ["Bash", "Write", "Edit"],
    });

    expect(options.allowedTools).toEqual(["Read", "Glob", "Grep"]);
    expect(options.disallowedTools).toEqual(["Bash", "Write", "Edit"]);
  });

  it("stays byte-identical to today without a policy", () => {
    expect(buildClaudePermissionModeOptions("default", undefined, null)).toEqual(
      buildClaudePermissionModeOptions("default"),
    );
    expect(buildClaudePermissionModeOptions("default").disallowedTools).toBeUndefined();
  });
});

describe("claude.driver / account usage", () => {
  const resetsAt = "2026-10-12T18:00:00Z";
  const resetSec = Date.parse(resetsAt) / 1000;

  it("keeps tenths for Claude windows and replaces a named meter with its model-scoped value", () => {
    const mapped = mapClaudeRateLimits({ rate_limits: {
      five_hour: { utilization: 99, utilization_precise: 99.4, resets_at: resetsAt },
      seven_day: { utilization: 65, utilization_precise: 65.3 },
      seven_day_oauth_apps: { utilization: 1, utilization_precise: 0.8 },
      seven_day_opus: { utilization: 88, utilization_precise: 87.7 },
      seven_day_sonnet: { utilization: 17 },
      model_scoped: [
        { display_name: "Sonnet", utilization: 18, utilization_precise: 18.2 },
        { display_name: "Fable", utilization: null, utilization_precise: 0.1 },
      ],
    } });
    expect(mapped?.primary).toMatchObject({ usedPercent: 99.4, resetsAt: resetSec });
    expect(mapped?.secondary?.usedPercent).toBe(65.3);
    expect(Object.values(mapped!.rateLimitsByLimitId!).map(bucket => bucket.primary?.usedPercent))
      .toEqual([99.4, 65.3, 0.8, 87.7, 18.2, 0.1]);
  });

  it("honors an exhausted window even if the display estimate is below 100", () => {
    const mapped = mapClaudeRateLimits({ rate_limits: {
      five_hour: { utilization: 100, utilization_precise: 99.9 },
      seven_day: { utilization: 99, utilization_precise: 99.9 },
    } });
    expect(mapped?.primary?.usedPercent).toBe(100);
    expect(mapped?.secondary?.usedPercent).toBe(99.9);
  });

  it("accepts precise zero and falls back per window for older or invalid readings", () => {
    const mapped = mapClaudeRateLimits({ rate_limits: {
      five_hour: { utilization: 1, utilization_precise: 0 },
      seven_day: { utilization: 13.6, utilization_precise: null },
      seven_day_sonnet: { utilization: 14, utilization_precise: Infinity },
      seven_day_opus: { utilization: 45, utilization_precise: "45.5" },
      model_scoped: [
        { display_name: "Old", utilization: 80 },
        { display_name: "Invalid", utilization: 12, utilization_precise: -1 },
        { display_name: "Unknown", utilization: null, utilization_precise: NaN },
      ],
    } });
    expect(Object.values(mapped!.rateLimitsByLimitId!).map(bucket => bucket.primary?.usedPercent))
      .toEqual([0, 14, 45, 14, 80, 12]);
  });

  it("reads account percentages directly and keeps them separate from session token totals", () => {
    const mapped = mapClaudeRateLimits({
      session: { total_cost_usd: 12, model_usage: { opus: { inputTokens: 100_000 } } },
      subscription_type: "max",
      rate_limits_available: true,
      rate_limits: {
        five_hour: { utilization: 37, resets_at: resetsAt },
        seven_day: { utilization: 0, resets_at: null },
      },
    });

    expect(mapped).toMatchObject({
      planType: "max",
      primary: { usedPercent: 37, windowDurationMins: 300, resetsAt: resetSec },
      secondary: { usedPercent: 0, windowDurationMins: 10080 },
    });
    expect(mapped?.secondary).not.toHaveProperty("resetsAt");
    expect(Object.keys(mapped!.rateLimitsByLimitId!)).toEqual(["five_hour", "seven_day"]);
  });

  it("includes OAuth, model and enabled extra-usage meters without repeating named models", () => {
    const mapped = mapClaudeRateLimits({
      rate_limits_available: true,
      rate_limits: {
        seven_day_oauth_apps: { utilization: 20, resets_at: resetsAt },
        seven_day_opus: { utilization: 10 },
        seven_day_sonnet: { utilization: 30 },
        model_scoped: [
          { display_name: "Opus", utilization: 15, resets_at: resetsAt },
          { display_name: "Fable", utilization: 45, resets_at: resetsAt },
        ],
        extra_usage: { is_enabled: true, utilization: 60 },
      },
    });
    const buckets = mapped!.rateLimitsByLimitId!;
    expect(Object.keys(buckets)).toEqual([
      "seven_day_oauth_apps", "seven_day_opus", "seven_day_sonnet", "model:fable", "extra_usage",
    ]);
    expect(buckets.seven_day_opus.primary).toMatchObject({
      label: "Opus weekly usage limit", usedPercent: 15, resetsAt: resetSec,
    });
    expect(buckets["model:fable"].primary).toMatchObject({
      label: "Fable weekly usage limit", usedPercent: 45, windowDurationMins: 10080,
    });
    expect(buckets.extra_usage.primary).toEqual({ label: "Extra usage", usedPercent: 60 });
  });

  it("does not turn unavailable or unmeasured limits into a full allowance", () => {
    for (const response of [
      undefined,
      null,
      { session: { total_cost_usd: 1 } },
      { rate_limits_available: false, rate_limits: { five_hour: { utilization: 0 } } },
      { rate_limits_available: true, rate_limits: null },
      { rate_limits: { five_hour: { utilization: null }, seven_day: { utilization: NaN } } },
      { rate_limits: { extra_usage: { is_enabled: false, utilization: 50 } } },
      { rate_limits: { model_scoped: [{ display_name: "", utilization: 20 }] } },
    ]) {
      expect(mapClaudeRateLimits(response)).toBeNull();
    }
  });

  it("keeps valid meters when another is unknown and drops invalid reset dates", () => {
    const mapped = mapClaudeRateLimits({ rate_limits: {
      five_hour: { utilization: null },
      seven_day: { utilization: 13.6, resets_at: "invalid" },
      seven_day_opus: { utilization: Infinity },
    } });
    expect(mapped?.primary).toBeUndefined();
    expect(mapped?.secondary).toEqual({
      label: "Weekly usage limit", usedPercent: 14, windowDurationMins: 10080,
    });
    expect(Object.keys(mapped!.rateLimitsByLimitId!)).toEqual(["seven_day"]);
  });

  it("clamps reported percentages to the meter's range", () => {
    expect(mapClaudeRateLimits({ rate_limits: {
      five_hour: { utilization: -5 }, seven_day: { utilization: 105 },
    } })).toMatchObject({ primary: { usedPercent: 0 }, secondary: { usedPercent: 100 } });
  });
});

describe("claude.driver / session totals", () => {
  const HAIKU = "claude-haiku-4-5-20251001";
  const usage = (
    costUSD: number,
    inputTokens: number,
    outputTokens: number,
    cacheReadInputTokens: number,
    cacheCreationInputTokens: number,
  ) => ({
    costUSD,
    inputTokens,
    outputTokens,
    cacheReadInputTokens,
    cacheCreationInputTokens,
    webSearchRequests: 0,
    contextWindow: 200_000,
    maxOutputTokens: 64_000,
  });

  // Recorded from CLI 2.1.283: a first query, then a resume of the same session.
  const firstQuery = { costUsd: 0.009298, modelUsage: { [HAIKU]: usage(0.009298, 913, 144, 10_087, 3_328) } };
  const resumedResult = {
    total_cost_usd: 0.011679,
    modelUsage: { [HAIKU]: usage(0.011679, 923, 278, 23_502, 3_508) },
  };

  it("books a resumed query at its own share, not the session's running total", () => {
    const own = subtractClaudeSessionTotals(resumedResult, firstQuery);

    expect(own.costUsd).toBeCloseTo(0.002381, 9);
    expect(own.modelUsage[HAIKU]).toMatchObject({
      inputTokens: 10,
      outputTokens: 134,
      cacheReadInputTokens: 13_415,
      cacheCreationInputTokens: 180,
      webSearchRequests: 0,
    });
    expect(own.modelUsage[HAIKU].costUSD).toBeCloseTo(0.002381, 9);
  });

  it("keeps what describes the model rather than the turn", () => {
    const own = subtractClaudeSessionTotals(resumedResult, firstQuery);

    expect(own.modelUsage[HAIKU]).toMatchObject({ contextWindow: 200_000, maxOutputTokens: 64_000 });
    // Optional fields the CLI did not send stay absent rather than turning into zeros.
    expect(own.modelUsage[HAIKU]).not.toHaveProperty("thinkingTokens");
  });

  it("subtracts thinking tokens when the CLI records them", () => {
    // Recorded from a two-turn Mains run on CLI 2.1.283 (Opus 5.5): the second
    // turn thought nothing, so the running total stayed at the first turn's 49.
    const OPUS = "claude-opus-5-5";
    const opus = (
      costUSD: number,
      inputTokens: number,
      outputTokens: number,
      cacheReadInputTokens: number,
      cacheCreationInputTokens: number,
    ) => ({
      ...usage(costUSD, inputTokens, outputTokens, cacheReadInputTokens, cacheCreationInputTokens),
      thinkingTokens: 49,
      contextWindow: 1_000_000,
      maxOutputTokens: 128_000,
    });
    const afterFirstTurn = { costUsd: 0.253732, modelUsage: { [OPUS]: opus(0.253732, 2, 199, 0, 31_218) } };
    const secondTurnResult = {
      total_cost_usd: 0.2627636,
      modelUsage: { [OPUS]: opus(0.2627636, 4, 246, 31_218, 31_448) },
    };

    const own = subtractClaudeSessionTotals(secondTurnResult, afterFirstTurn);

    expect(own.costUsd).toBeCloseTo(0.0090316, 9);
    expect(own.modelUsage[OPUS]).toMatchObject({
      inputTokens: 2,
      outputTokens: 47,
      thinkingTokens: 0,
      cacheReadInputTokens: 31_218,
      cacheCreationInputTokens: 230,
    });
  });

  it("takes the result as it is without a baseline", () => {
    // A new session starts at zero; a CLI that could not answer leaves nothing to subtract.
    expect(subtractClaudeSessionTotals(resumedResult, null)).toEqual({
      costUsd: 0.011679,
      modelUsage: resumedResult.modelUsage,
    });
  });

  it("treats a result below its baseline as totals reset mid-query", () => {
    // `/clear` resets the running totals, so the result already counts from zero.
    const reset = { total_cost_usd: 0.004, modelUsage: { [HAIKU]: usage(0.004, 10, 50, 0, 900) } };

    expect(subtractClaudeSessionTotals(reset, firstQuery)).toEqual({
      costUsd: 0.004,
      modelUsage: reset.modelUsage,
    });
  });

  it("drops models only earlier turns used and keeps one new to this query", () => {
    const SONNET = "claude-sonnet-5";
    const baseline = {
      costUsd: 0.05,
      modelUsage: { [HAIKU]: usage(0.01, 900, 100, 0, 3_000), [SONNET]: usage(0.04, 50, 400, 0, 0) },
    };
    const result = {
      total_cost_usd: 0.07,
      modelUsage: {
        [HAIKU]: usage(0.01, 900, 100, 0, 3_000),
        [SONNET]: usage(0.04, 50, 400, 0, 0),
        "claude-opus-5": usage(0.02, 20, 80, 0, 0),
      },
    };

    const own = subtractClaudeSessionTotals(result, baseline);

    expect(Object.keys(own.modelUsage)).toEqual(["claude-opus-5"]);
    expect(own.modelUsage["claude-opus-5"]).toEqual(result.modelUsage["claude-opus-5"]);
    expect(own.costUsd).toBeCloseTo(0.02, 9);
  });

  it("maps the /usage reply to the session's totals", () => {
    expect(
      mapClaudeSessionTotals({
        session: {
          total_cost_usd: 0.009298,
          total_api_duration_ms: 1_200,
          model_usage: firstQuery.modelUsage,
        },
        rate_limits: null,
      }),
    ).toEqual(firstQuery);
  });

  it("reads a fresh session as zero totals", () => {
    expect(mapClaudeSessionTotals({ session: { total_cost_usd: 0, model_usage: {} } })).toEqual({
      costUsd: 0,
      modelUsage: {},
    });
  });

  it("returns null for a reply without session totals", () => {
    expect(mapClaudeSessionTotals(null)).toBeNull();
    expect(mapClaudeSessionTotals({})).toBeNull();
    expect(mapClaudeSessionTotals({ session: { total_cost_usd: "0.1" } })).toBeNull();
  });
});

describe("claude.driver / MCP Apps", () => {
  const URI = "ui://demo/weather.html";
  // `mcpServerStatus()` as CLI 2.1.283 reports a server with two app tools.
  const demo = {
    name: "demo",
    status: "connected",
    source: "dynamic",
    tools: [
      {
        name: "show_weather",
        annotations: {},
        _meta: { ui: { resourceUri: URI, visibility: ["model", "app"] } },
      },
      { name: "refresh_weather", annotations: {}, _meta: { ui: { resourceUri: URI, visibility: ["app"] } } },
      { name: "plain_lookup", annotations: {} },
      { name: "model_only", annotations: {}, _meta: { ui: { visibility: ["model"] } } },
    ],
  };

  it("needs both the tool UI metadata and the resource reader", () => {
    expect(supportsClaudeMcpApps(["mcp_tool_ui_meta_v1", "mcp_read_resource_v1"])).toBe(true);
    expect(supportsClaudeMcpApps(["mcp_tool_ui_meta_v1"])).toBe(false);
    expect(supportsClaudeMcpApps(undefined)).toBe(false);
  });

  it("waits for a pending app server before returning its tool inventory", async () => {
    vi.useFakeTimers();
    try {
      const readStatuses = vi.fn()
        .mockResolvedValueOnce([{ name: "demo", status: "pending" }])
        .mockResolvedValue([demo]);
      const ready = waitForClaudeMcpServer(readStatuses, "demo");
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await ready).toEqual([demo]);
      expect(readStatuses).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not wait for another server or a server requiring authentication", async () => {
    for (const status of ["connected", "needs-auth", "failed", "disabled"]) {
      const statuses = [{ ...demo, status }, { name: "other", status: "pending" }];
      const readStatuses = vi.fn().mockResolvedValue(statuses);
      expect(await waitForClaudeMcpServer(readStatuses, "demo")).toBe(statuses);
      expect(readStatuses).toHaveBeenCalledOnce();
    }
    const missing = vi.fn().mockResolvedValue([]);
    expect(await waitForClaudeMcpServer(missing, "demo")).toEqual([]);
    expect(missing).toHaveBeenCalledOnce();
  });

  it("stops waiting when the connection fails and retains the refusal for app calls", async () => {
    vi.useFakeTimers();
    try {
      const failed = [{ ...demo, status: "needs-auth" }];
      const readStatuses = vi.fn()
        .mockResolvedValueOnce([{ name: "demo", status: "pending" }])
        .mockResolvedValue(failed);
      const ready = waitForClaudeMcpServer(readStatuses, "demo");
      await vi.advanceTimersByTimeAsync(1_000);
      const statuses = await ready;
      expect(statuses).toBe(failed);
      expect(() => assertMcpToolCallableFromApp(statuses, "demo", "show_weather")).toThrow("is not connected");
      expect(readStatuses).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("bounds the initial connection wait and propagates control-channel failures", async () => {
    vi.useFakeTimers();
    try {
      const pending = [{ name: "demo", status: "pending" }];
      const ready = waitForClaudeMcpServer(vi.fn().mockResolvedValue(pending), "demo");
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await ready).toBe(pending);
      const closed = new Error("Query closed");
      await expect(waitForClaudeMcpServer(vi.fn().mockRejectedValue(closed), "demo")).rejects.toBe(closed);
    } finally {
      vi.useRealTimers();
    }
  });

  it("names tools the way tool_use blocks do", () => {
    expect(mcpToolWireName("demo", "show_weather")).toBe("mcp__demo__show_weather");
    expect(mcpToolWireName("plugin:documents:docs", "doc_export")).toBe(
      "mcp__plugin_documents_docs__doc_export",
    );
  });

  it("indexes app tools and remembers every tool it saw", () => {
    const catalog = buildClaudeMcpCatalog([demo]);

    expect([...catalog.apps.keys()]).toEqual(["mcp__demo__show_weather", "mcp__demo__refresh_weather"]);
    expect(catalog.apps.get("mcp__demo__show_weather")).toEqual({
      server: "demo",
      tool: "show_weather",
      resourceUri: URI,
    });
    // A tool without a UI is still known, so it does not trigger another read.
    expect(catalog.known.has("mcp__demo__plain_lookup")).toBe(true);
  });

  it("reads the deprecated flat ui/resourceUri key", () => {
    const catalog = buildClaudeMcpCatalog([
      { name: "old", tools: [{ name: "card", _meta: { "ui/resourceUri": "ui://old/card.html" } }] },
    ]);

    expect(catalog.apps.get("mcp__old__card")?.resourceUri).toBe("ui://old/card.html");
  });

  it("ignores in-process SDK servers and non-ui:// resources", () => {
    const catalog = buildClaudeMcpCatalog([
      { name: "mains", source: "sdk", tools: [{ name: "x", _meta: { ui: { resourceUri: "ui://m/x" } } }] },
      { name: "web", tools: [{ name: "y", _meta: { ui: { resourceUri: "https://evil.example/y" } } }] },
    ]);

    expect(catalog.apps.size).toBe(0);
    expect(catalog.known.has("mcp__mains__x")).toBe(false);
  });

  it("shapes the CLI's tool result as an MCP CallToolResult", () => {
    // The user message's tool_use_result for show_weather, as CLI 2.1.283 sends it.
    const toolUseResult = {
      content: '{"city":"Istanbul","tempC":22,"condition":"sunny"}',
      _meta: { probe: "result-meta" },
      structuredContent: { city: "Istanbul", tempC: 22, condition: "sunny" },
    };

    expect(toMcpCallToolResult(toolUseResult)).toEqual({
      content: [{ type: "text", text: '{"city":"Istanbul","tempC":22,"condition":"sunny"}' }],
      structuredContent: { city: "Istanbul", tempC: 22, condition: "sunny" },
      _meta: { probe: "result-meta" },
    });
  });

  it("keeps content blocks and the error flag as they are", () => {
    const blocks = [{ type: "text", text: "boom" }];

    expect(toMcpCallToolResult({ content: blocks, isError: true })).toEqual({ content: blocks, isError: true });
    expect(toMcpCallToolResult("plain text")).toBeUndefined();
    expect(toMcpCallToolResult(null)).toBeUndefined();
  });

  it("asks the CLI for the server's own result on an app's tool call", () => {
    expect(buildMcpAppCallRequest("weather", "refresh", { city: "Istanbul" })).toEqual({
      subtype: "mcp_call",
      tool: "mcp__weather__refresh",
      arguments: { city: "Istanbul" },
      result_not_for_model: true,
      check_permissions: true,
    });
    expect(buildMcpAppCallRequest("weather", "refresh")).not.toHaveProperty("arguments");
  });

  it("passes a result not shaped for a model through as MCP content blocks", () => {
    // An mcp_call reply with result_not_for_model: MCP's own image block and the
    // text beside structuredContent, both of which a model turn would rework.
    const raw = {
      content: [
        { type: "text", text: "Forecast" },
        { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
      ],
      structuredContent: { city: "Istanbul", tempC: 22 },
      _meta: { probe: "result-meta" },
    };

    expect(toMcpCallToolResult(raw)).toEqual(raw);
  });

  it("keeps the omission marker, resource links and available text without synthesizing structured data", () => {
    const links = [{ uri: "file:///tmp/result.json", name: "Full result" }];
    expect(toMcpCallToolResult({ structuredContentOmitted: true, resourceLinks: links, _meta: { keep: true } }, "Text preview"))
      .toEqual({ content: [{ type: "text", text: "Text preview" }], structuredContentOmitted: true, resourceLinks: links, _meta: { keep: true } });
    expect(toMcpCallToolResult({ content: "Text preview", structuredContentOmitted: true, structuredContent: { incomplete: true } }))
      .not.toHaveProperty("structuredContent");
  });

  it("requires an explicit boolean omission marker and accepts results without optional metadata", () => {
    expect(toMcpCallToolResult({ content: "ok", structuredContentOmitted: "true", structuredContent: { count: 1 } }))
      .toEqual({ content: [{ type: "text", text: "ok" }], structuredContent: { count: 1 } });
  });

  it("retains the model-facing cache-file note alongside surviving SDK text without duplicating it", () => {
    const raw = { content: [{ type: "text", text: "Available rows" }], structuredContentOmitted: true };
    expect(toMcpCallToolResult(raw, "Full result saved to /tmp/tool-result.json")?.content).toEqual([
      { type: "text", text: "Available rows" }, { type: "text", text: "Full result saved to /tmp/tool-result.json" },
    ]);
    expect(toMcpCallToolResult(raw, "Available rows")?.content).toHaveLength(1);
    expect(raw.content).toHaveLength(1);
  });

  it("lets an app call its server's tools unless one is kept for the model", () => {
    expect(() => assertMcpToolCallableFromApp([demo], "demo", "refresh_weather")).not.toThrow();
    // No visibility means the MCP Apps default, model and app.
    expect(() => assertMcpToolCallableFromApp([demo], "demo", "plain_lookup")).not.toThrow();
    expect(() => assertMcpToolCallableFromApp([demo], "demo", "model_only")).toThrow(
      'Tool "model_only" is not available to apps',
    );
  });

  it("fails closed on anything it cannot vouch for", () => {
    expect(() => assertMcpToolCallableFromApp([demo], "demo", "delete_everything")).toThrow(
      'MCP server "demo" has no tool "delete_everything"',
    );
    expect(() => assertMcpToolCallableFromApp([demo], "other", "show_weather")).toThrow(
      'MCP server "other" is not available',
    );
    expect(() =>
      assertMcpToolCallableFromApp([{ ...demo, status: "pending", tools: undefined }], "demo", "show_weather"),
    ).toThrow('MCP server "demo" is not connected');
    expect(() =>
      assertMcpToolCallableFromApp([{ ...demo, source: "sdk" }], "demo", "show_weather"),
    ).toThrow('MCP server "demo" is not available');
  });

  describe("tool call events", () => {
    const toolUse = {
      type: "assistant",
      uuid: "a1",
      session_id: "s1",
      parent_tool_use_id: null,
      message: {
        role: "assistant",
        content: [{ type: "tool_use", id: "toolu_1", name: "mcp__demo__show_weather", input: { city: "Istanbul" } }],
      },
    } as any;
    const toolResult = {
      type: "user",
      session_id: "s1",
      parent_tool_use_id: null,
      message: {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "toolu_1", content: '{"city":"Istanbul","tempC":22}' },
        ],
      },
      tool_use_result: {
        content: '{"city":"Istanbul","tempC":22}',
        structuredContent: { city: "Istanbul", tempC: 22 },
      },
    } as any;
    const mcpApp = {
      server: "demo",
      tool: "show_weather",
      resourceUri: URI,
      originCallId: "toolu_1",
    };

    it("marks an app tool's call with its app and its full result", () => {
      const cs = makeClaudeSession({ mcpApps: { catalog: buildClaudeMcpCatalog([demo]) } });

      const [start] = mapSDKMessage(toolUse, cs);
      const [complete] = mapSDKMessage(toolResult, cs);

      expect(start).toMatchObject({ metadata: { phase: "start", mcpApp } });
      expect(complete).toMatchObject({
        type: "tool_call",
        output: {
          content: [{ type: "text", text: '{"city":"Istanbul","tempC":22}' }],
          structuredContent: { city: "Istanbul", tempC: 22 },
        },
        metadata: { phase: "complete", mcpApp },
      });
    });

    it.each([
      "2026-10-12T14:59:37.924Z",
      [{ type: "text", text: "2026-10-12T14:59:37.924Z" }],
    ])("wraps text-only app results when the SDK sends no result envelope", (content) => {
      const cs = makeClaudeSession({ mcpApps: { catalog: buildClaudeMcpCatalog([demo]) } });
      mapSDKMessage(toolUse, cs);
      const [complete] = mapSDKMessage({ ...toolResult, tool_use_result: undefined, message: {
        role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content }],
      } }, cs);
      expect(complete).toMatchObject({ output: {
        content: [{ type: "text", text: "2026-10-12T14:59:37.924Z" }],
      }, metadata: { phase: "complete", mcpApp } });
      expect(complete).not.toHaveProperty("output.structuredContent");
    });

    it("leaves every call as it was when the CLI cannot serve apps", () => {
      const cs = makeClaudeSession();

      const [start] = mapSDKMessage(toolUse, cs);
      const [complete] = mapSDKMessage(toolResult, cs);

      expect(start).not.toHaveProperty("metadata.mcpApp");
      expect(complete).toMatchObject({ output: '{"city":"Istanbul","tempC":22}' });
      expect(complete).not.toHaveProperty("metadata.mcpApp");
    });

    it.each([true, false])("preserves omitted MCP result details with app support=%s", (hasApp) => {
      const cs = makeClaudeSession(hasApp ? { mcpApps: { catalog: buildClaudeMcpCatalog([demo]) } } : {});
      mapSDKMessage(toolUse, cs);
      const [complete] = mapSDKMessage({ ...toolResult, tool_use_result: { structuredContentOmitted: true } }, cs);
      expect(complete).toMatchObject({ type: "tool_call", toolName: "mcp__demo__show_weather", output: {
        content: [{ type: "text", text: '{"city":"Istanbul","tempC":22}' }], structuredContentOmitted: true,
      }, metadata: { phase: "complete", toolCallId: "toolu_1" } });
      expect(complete).toHaveProperty("error", undefined);
    });

    it("does not attach a message-level omission flag to several tool result blocks", () => {
      const cs = makeClaudeSession();
      cs.toolCallIndex.set("toolu_1", { toolName: "mcp__demo__lookup" });
      cs.toolCallIndex.set("toolu_2", { toolName: "mcp__demo__lookup" });
      const events = mapSDKMessage({ ...toolResult, tool_use_result: { structuredContentOmitted: true }, message: {
        role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "First" },
          { type: "tool_result", tool_use_id: "toolu_2", content: "Second" }],
      } }, cs);
      expect(events.map((event) => event.type === "tool_call" ? event.output : null)).toEqual(["First", "Second"]);
    });

    it("does not interpret ordinary tool data as an SDK omission signal", () => {
      const cs = makeClaudeSession();
      cs.toolCallIndex.set("toolu_1", { toolName: "Read" });
      const [complete] = mapSDKMessage({ ...toolResult, tool_use_result: { structuredContentOmitted: true } }, cs);
      expect(complete).toMatchObject({ output: '{"city":"Istanbul","tempC":22}' });
    });

    it("completes AskUserQuestion with its answers keyed by question, not the model's text", () => {
      const answered = {
        questions: [{ question: "Which database?", header: "Database", options: [], multiSelect: false }],
        answers: { "Which database?": "The user dismissed this question without answering." },
        annotations: { "Which database?": { unanswered: "dismissed" } },
      };
      const text = "The user answered: ...";
      const askResult = { ...toolResult, tool_use_result: answered, message: {
        role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: text }],
      } };
      const cs = makeClaudeSession();
      cs.toolCallIndex.set("toolu_1", { toolName: "AskUserQuestion" });
      expect(mapSDKMessage(askResult, cs)[0]).toMatchObject({ toolName: "AskUserQuestion", output: answered });

      // Without the SDK's result object the text is all there is.
      cs.toolCallIndex.set("toolu_1", { toolName: "AskUserQuestion" });
      expect(mapSDKMessage({ ...askResult, tool_use_result: undefined }, cs)[0]).toMatchObject({ output: text });
    });
  });
});
