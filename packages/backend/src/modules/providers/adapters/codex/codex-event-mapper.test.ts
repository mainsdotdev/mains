import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkRunEvent } from "../../../../../shared/adapter.types";
import { installTestBackendRuntime } from "../../../../../test/backend-runtime";
import { imageProxyService, serveLocalImage } from "../../../imageProxy";
import {
  createCodexEventMapper,
  SUB_THREAD_TOOL_ITEM_TYPES,
  createCodexEventRunState,
} from "./codex-event-mapper";

const tempDirs: string[] = [];
let restoreRuntime: (() => void) | null = null;
const ONE_PIXEL_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";

function createRunState(rootPath: string | null = null) {
  return createCodexEventRunState("thread-parent", { workspaceId: "workspace-1", rootPath, runId: "run-1" });
}

function createHarness(state = createRunState()) {
  const runs = new Map([["run-1", state]]);
  const onParentThreadStarted = vi.fn();
  const mapper = createCodexEventMapper({
    getRunState: (runId) => runs.get(runId),
    onParentThreadStarted,
    getDefaultModel: () => "gpt-fixture-codex",
  });
  return {
    mapper,
    onParentThreadStarted,
    state,
  };
}

describe("Codex sleep activity", () => {
  it("projects only the foreground sleep and retires its matching stream on completion", () => {
    const { mapper } = createHarness();
    const threadId = "thread-parent";
    const turnId = "turn-1";
    const params = { threadId, turnId, item: { type: "sleep", id: "sleep-1", durationMs: 1000 } };
    mapper.mapNotification("turn/started", { threadId, turn: { id: turnId } }, "run-1");

    expect(mapper.mapNotification("item/started", { ...params, threadId: "child" }, "run-1")).toEqual([]);
    expect(mapper.mapNotification("item/started", { ...params, turnId: "earlier-turn" }, "run-1")).toEqual([]);
    const started = mapper.mapNotification("item/started", params, "run-1");
    expect(started).toEqual([{
      type: "artifact", kind: "sleep", content: "Sleeping", ephemeral: true,
      streamId: "codex-sleep-run-1-turn-1-sleep-1",
    }]);
    expect(mapper.mapNotification("item/completed", { ...params, item: { ...params.item, id: "earlier-sleep" } }, "run-1")).toEqual([]);
    expect(mapper.mapNotification("item/completed", params, "run-1")).toEqual([{ ...started[0], content: "" }]);
    expect(mapper.mapNotification("item/started", params, "run-1")).toEqual([]);
  });

  it("retires an outstanding sleep when a turn or the runtime stops", () => {
    const { mapper } = createHarness();
    const threadId = "thread-parent";
    const startSleep = (turnId: string) => {
      mapper.mapNotification("turn/started", { threadId, turn: { id: turnId } }, "run-1");
      return mapper.mapNotification("item/started", { threadId, turnId,
        item: { type: "sleep", id: "sleep", durationMs: 1000 },
      }, "run-1")[0];
    };
    const first = startSleep("turn-1");
    expect(mapper.mapNotification("turn/completed", { threadId, turn: { id: "turn-1", status: "interrupted" } }, "run-1"))
      .toContainEqual({ ...first, content: "" });
    const second = startSleep("turn-2");
    expect(mapper.closeRuntimeStatuses("run-1")).toContainEqual({ ...second, content: "" });
  });
});

describe("Codex MCP tool progress", () => {
  const parent = { threadId: "thread-parent", turnId: "turn-1" };
  const item = { type: "mcpToolCall", id: "export", server: "reports", tool: "export" };
  const notice = { ...parent, itemId: item.id, message: "Collecting data" };
  const method = "item/mcpToolCall/progress";

  it("replaces an active call's snapshot and retires it without changing its real result", () => {
    const { mapper } = createHarness();
    const send = (name: string, params: unknown) => mapper.mapNotification(name, params, "run-1");
    send("turn/started", parent);
    expect(send(method, notice)).toEqual([]);
    send("item/started", { ...parent, item });
    send("item/started", { ...parent, item: { ...item, id: "other" } });
    const [first] = send(method, notice);
    expect(first).toMatchObject({
      type: "artifact", kind: "tool_progress", ephemeral: true, content: "Collecting data",
      streamId: expect.any(String), metadata: { source: "codex_mcp_progress", toolCallId: "export" },
    });
    for (const patch of [{}, { turnId: "old" }, { threadId: "unrelated" }, { itemId: "missing" },
      { itemId: undefined }, { message: 42 }, { message: "  " }]) {
      expect(send(method, { ...notice, ...patch })).toEqual([]);
    }
    expect(send(method, { ...notice, message: " Processing\n  45 of 100 " }))
      .toEqual([{ ...first, content: "Processing 45 of 100" }]);
    const [other] = send(method, { ...notice, itemId: "other", message: "x".repeat(10_000) });
    expect(other).toMatchObject({ metadata: { toolCallId: "other" }, content: "x".repeat(200) + "…" });
    const result = { content: [{ type: "text", text: "Exported" }] };
    const completed = send("item/completed", { ...parent, item: { ...item, result } });
    expect(completed).toHaveLength(2);
    expect(completed).toContainEqual({ ...first, content: "" });
    expect(completed).toContainEqual(expect.objectContaining({ type: "tool_call", output: result }));
    expect(send(method, notice)).toEqual([]);
    expect(send("item/completed", { ...parent, item: { ...item, id: "other", error: { message: "Failed" } } }))
      .toContainEqual({ ...other, content: "" });
  });

  it("keeps child calls with matching item ids separate and clears only the turn that ended", () => {
    const { mapper, state } = createHarness();
    const child = { threadId: "child", turnId: "turn-2" };
    state.subAgents.set(child.threadId, { threadId: child.threadId, spawnItemId: "spawn" });
    for (const owner of [parent, child]) {
      mapper.mapNotification("turn/started", owner, "run-1");
      mapper.mapNotification("item/started", { ...owner, item }, "run-1");
    }
    const [main] = mapper.mapNotification(method, notice, "run-1");
    const [sub] = mapper.mapNotification(method, { ...notice, ...child }, "run-1");
    expect(sub).toMatchObject({ metadata: { toolCallId: "child:export" } });
    expect(mapper.mapNotification("turn/completed", child, "run-1")).toContainEqual({ ...sub, content: "" });
    expect(mapper.mapNotification(method, { ...notice, ...child }, "run-1")).toEqual([]);
    expect(mapper.closeRuntimeStatuses("run-1")).toContainEqual({ ...main, content: "" });
    expect(mapper.mapNotification(method, notice, "run-1")).toEqual([]);
  });

  it("retires interrupted calls on a new turn and ignores late completion of the old turn", () => {
    const { mapper } = createHarness();
    for (const turnId of ["old", "current"]) {
      const turn = { ...parent, turnId };
      const events = mapper.mapNotification("turn/started", turn, "run-1");
      if (turnId === "current") expect(events).toContainEqual(expect.objectContaining({ kind: "tool_progress", content: "" }));
      mapper.mapNotification("item/started", { ...turn, item }, "run-1");
      expect(mapper.mapNotification(method, { ...notice, turnId }, "run-1")).toHaveLength(1);
    }
    mapper.mapNotification("turn/completed", { ...parent, turnId: "old" }, "run-1");
    expect(mapper.mapNotification(method, { ...notice, turnId: "current", message: "Finishing" }, "run-1"))
      .toMatchObject([{ content: "Finishing" }]);
    expect(mapper.mapNotification("thread/closed", { threadId: parent.threadId }, "run-1"))
      .toContainEqual(expect.objectContaining({ kind: "tool_progress", content: "" }));
  });
});

describe("Codex live patch evidence", () => {
  it("keeps the latest patch when older item notifications are still waiting to project", () => {
    const { mapper, state } = createHarness();
    const original = { threadId: "thread-parent", item: { type: "fileChange", id: "change", changes: [{ path: "file.ts", kind: { type: "update" }, diff: "old" }] } };
    const patch = { threadId: "thread-parent", itemId: "change", changes: [{ path: "file.ts", kind: { type: "delete" }, diff: "new\n" }] };
    mapper.captureFileChanges("item/started", original, "run-1");
    mapper.captureFileChanges("item/fileChange/patchUpdated", patch, "run-1");
    mapper.mapNotification("item/started", original, "run-1");
    expect(state.fileChangeItems.get("change")).toEqual([{ path: "file.ts", kind: "delete", diff: "new\n" }]);
    expect(mapper.mapNotification("item/fileChange/patchUpdated", patch, "run-1")).toEqual([]);
    mapper.mapNotification("item/completed", { threadId: "thread-parent", item: { id: "change", type: "fileChange", status: "completed", changes: [] } }, "run-1");
    expect(state.fileChangeItems.has("change")).toBe(false);
    mapper.captureFileChanges("item/fileChange/patchUpdated", { ...patch }, "run-1");
    expect(state.fileChangeItems.has("change")).toBe(false);
  });

  it("isolates child patches by thread and supports empty updates", () => {
    const { mapper, state } = createHarness();
    state.subAgents.set("child", { threadId: "child" });
    for (const threadId of ["thread-parent", "child"]) mapper.mapNotification("item/fileChange/patchUpdated", {
      threadId, itemId: "same", changes: [{ path: `${threadId}.ts`, kind: { type: "add" }, diff: threadId }],
    }, "run-1");
    expect(state.fileChangeItems.get("same")?.[0].path).toBe("thread-parent.ts");
    expect(state.fileChangeItems.get("child:same")?.[0].path).toBe("child.ts");
    mapper.mapNotification("item/fileChange/patchUpdated", { threadId: "child", itemId: "same", changes: [] }, "run-1");
    expect(state.fileChangeItems.get("child:same")).toEqual([]);
    expect(state.fileChangeItems.get("same")).toHaveLength(1);
  });

  it("does not show a child's verification, review, hook or warning as a parent status", () => {
    const { mapper } = createHarness();
    for (const method of ["model/verification", "model/safetyBuffering/updated", "item/autoApprovalReview/started", "hook/started", "guardianWarning"]) {
      expect(mapper.mapNotification(method, { threadId: "child", turnId: "child-turn", verifications: ["trustedAccessForCyber"], showBufferingUi: true,
        reviewId: "review", review: { status: "inProgress" }, run: { id: "hook", eventName: "preToolUse" }, message: "Child warning" }, "run-1")).toEqual([]);
    }
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  restoreRuntime?.();
  restoreRuntime = null;
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Codex event mapper", () => {
  it("streams indexed reasoning summaries separately from command progress", () => {
    const { mapper } = createHarness();
    const delta = (summaryIndex: number, text: string) => mapper.mapNotification(
      "item/reasoning/summaryTextDelta",
      { threadId: "thread-parent", itemId: "reason-1", summaryIndex, delta: text }, "run-1",
    );
    expect(delta(0, "**Inspecting")).toContainEqual(expect.objectContaining({
      type: "artifact", kind: "thinking", content: "**Inspecting", ephemeral: true,
      streamId: "codex-think-run-1-reason-1",
    }));
    expect(delta(1, "Checking callers")).toContainEqual(expect.objectContaining({ content: "**Inspecting\n\nChecking callers" }));
    expect(delta(0, " the hero**")).toContainEqual(expect.objectContaining({ content: "**Inspecting the hero**\n\nChecking callers" }));
    expect(mapper.mapNotification("item/commandExecution/outputDelta", {
      threadId: "thread-parent", itemId: "cmd", delta: "Compiled successfully\n",
    }, "run-1")).toContainEqual(expect.objectContaining({ kind: "tool_progress", content: "Compiled successfully" }));
  });

  it.each([
    { summary: ["Checking exports"], content: ["Detailed provider text"] },
    { summary: [], content: ["Checking exports"] },
    { text: "Checking exports" },
  ])("shows completed reasoning snapshots until the next foreground activity: %j", (snapshot) => {
    const { mapper } = createHarness();
    const complete = mapper.mapNotification("item/completed", {
      threadId: "thread-parent", item: { id: "reason-1", type: "reasoning", ...snapshot },
    }, "run-1");
    expect(complete).toContainEqual(expect.objectContaining({ type: "artifact", kind: "thinking", content: "Checking exports", ephemeral: true }));
    expect(complete.some((event) => event.type === "log")).toBe(false);
    expect(mapper.mapNotification("item/reasoning/summaryTextDelta", {
      threadId: "thread-parent", itemId: "reason-1", delta: "Late duplicate", summaryIndex: 0,
    }, "run-1")).toEqual([]);
    expect(mapper.mapNotification("item/started", {
      threadId: "thread-parent", item: { id: "cmd", type: "commandExecution", command: "npm test" },
    }, "run-1")).toContainEqual(expect.objectContaining({ kind: "thinking", content: "", streamId: "codex-think-run-1-reason-1" }));
  });

  it("keeps subagent and old-turn reasoning out of the foreground and clears turn status", () => {
    const { mapper, state } = createHarness();
    state.turnId = "turn-1";
    const params = { threadId: "thread-parent", turnId: "turn-1", itemId: "reason-1", delta: "Inspecting", summaryIndex: 0 };
    expect(mapper.mapNotification("item/reasoning/summaryTextDelta", { ...params, threadId: "child" }, "run-1")).toEqual([]);
    expect(mapper.mapNotification("item/reasoning/summaryTextDelta", { ...params, turnId: "old" }, "run-1")).toEqual([]);
    mapper.mapNotification("item/reasoning/summaryTextDelta", params, "run-1");
    expect(mapper.mapNotification("turn/completed", { threadId: "thread-parent", turn: { id: "turn-1", status: "completed" } }, "run-1"))
      .toContainEqual(expect.objectContaining({ kind: "thinking", content: "" }));
  });

  it.each([
    ["modelNotFound", "Choose another model"],
    ["policyCapacityUnavailable", "Try again later"],
    ["unauthorized", "Sign in again"],
  ])("explains %s and retains the native error details", (code, guidance) => {
    const { mapper } = createHarness();
    const events = mapper.mapNotification("error", {
      threadId: "thread-parent", turnId: "turn-1", willRetry: false,
      error: { message: "Native failure", codexErrorInfo: code, additionalDetails: "Provider diagnostic" },
    }, "run-1");
    expect(events).toContainEqual(expect.objectContaining({
      type: "log", level: "error", message: expect.stringContaining(guidance),
      metadata: expect.objectContaining({ source: "codex_error", providerTurnId: "turn-1",
        codexErrorInfo: code, rawMessage: "Native failure", additionalDetails: "Provider diagnostic", willRetry: false }),
    }));
  });

  it("shows retryable errors as warnings and retains unknown error messages", () => {
    const { mapper } = createHarness();
    expect(mapper.mapNotification("error", {
      threadId: "thread-parent", turnId: "turn-1", willRetry: true,
      error: { message: "Temporarily disconnected", codexErrorInfo: "futureError" },
    }, "run-1")).toContainEqual(expect.objectContaining({
      type: "log", level: "warn", message: expect.stringContaining("retry"),
      metadata: expect.objectContaining({ willRetry: true, codexErrorInfo: "futureError" }),
    }));
    expect(mapper.mapNotification("error", {
      threadId: "thread-parent", turnId: "turn-1", willRetry: false,
      error: { message: "Provider's specific failure", codexErrorInfo: "futureError" },
    }, "run-1")).toContainEqual(expect.objectContaining({
      type: "log", level: "error", message: expect.stringContaining("Provider's specific failure"),
    }));
  });

  it.each([false, true])("reports a terminal error once even when usage was already flushed: %s", (flush) => {
    const { mapper } = createHarness();
    const error = { message: "Model unavailable", codexErrorInfo: "modelNotFound" };
    const first = mapper.mapNotification("error", { threadId: "thread-parent", turnId: "turn-1", error, willRetry: false }, "run-1");
    if (flush) mapper.flushUsage("run-1");
    const events = [
      ...first,
      ...mapper.mapNotification("turn/completed", { threadId: "thread-parent", turn: { id: "turn-1", status: "failed", error } }, "run-1"),
    ];
    expect(events.filter((event) => event.type === "log" && event.level === "error"))
      .toEqual([expect.objectContaining({ message: expect.stringContaining("Choose another model") })]);
  });

  it("explains a failed turn even when no error notification preceded it", () => {
    const { mapper } = createHarness();
    expect(mapper.mapNotification("turn/completed", {
      threadId: "thread-parent", turn: { id: "turn-1", status: "failed",
        error: { message: "No capacity", codexErrorInfo: "policyCapacityUnavailable" } },
    }, "run-1")).toContainEqual(expect.objectContaining({
      type: "log", level: "error", message: expect.stringContaining("Try again later"),
      metadata: expect.objectContaining({ codexErrorInfo: "policyCapacityUnavailable", providerTurnId: "turn-1" }),
    }));
  });

  it("reports model rerouting and attributes subsequent usage to the effective model", () => {
    const { mapper } = createHarness();
    expect(mapper.mapNotification("model/rerouted", {
      threadId: "thread-parent", turnId: "turn-1", fromModel: "requested-model", toModel: "actual-model", reason: "highRiskCyberActivity",
    }, "run-1", "requested-model")).toContainEqual(expect.objectContaining({
      type: "log", level: "info", message: expect.stringContaining("actual-model"),
      metadata: expect.objectContaining({ source: "codex_model_rerouted", fromModel: "requested-model", toModel: "actual-model" }),
    }));
    const events = mapper.mapNotification("thread/tokenUsage/updated", {
      threadId: "thread-parent", turnId: "turn-1",
      tokenUsage: { last: { inputTokens: 10, outputTokens: 2, totalTokens: 12 }, modelContextWindow: 100 },
    }, "run-1", "requested-model");
    expect(events).toContainEqual(expect.objectContaining({ type: "context_usage", model: "actual-model" }));
    expect(mapper.flushUsage("run-1")).toMatchObject({ model: "actual-model", inputTokens: 10, outputTokens: 2 });
  });

  it("makes both authentication recovery phases readable without claiming successful sign-in", () => {
    const { mapper } = createHarness();
    const started = mapper.mapNotification("modelProvider/authRecoveryStarted", {
      threadId: "thread-parent", turnId: "turn-1", provider: "openai", message: "Renewing credentials",
    }, "run-1");
    const completed = mapper.mapNotification("modelProvider/authRecoveryCompleted", {
      threadId: "thread-parent", turnId: "turn-1", provider: "openai", message: "Credentials could not be renewed",
    }, "run-1");
    expect(started).toContainEqual(expect.objectContaining({ type: "log", level: "warn",
      message: expect.stringContaining("Renewing credentials"),
      metadata: expect.objectContaining({ source: "codex_auth_recovery", phase: "started", provider: "openai" }),
    }));
    expect(completed).toContainEqual(expect.objectContaining({ type: "log",
      message: expect.stringContaining("Credentials could not be renewed"),
      metadata: expect.objectContaining({ source: "codex_auth_recovery", phase: "completed" }),
    }));
    expect([...started, ...completed].some((event) => event.type === "status")).toBe(false);
  });

  it.each(["error", "model/rerouted", "modelProvider/authRecoveryStarted", "modelProvider/authRecoveryCompleted"])(
    "keeps a child's %s out of the parent status timeline", (method) => {
      const { mapper } = createHarness();
      expect(mapper.mapNotification(method, {
        threadId: "thread-child", turnId: "child-turn", willRetry: false,
        error: { message: "Child failed", codexErrorInfo: "modelNotFound" },
        fromModel: "old", toModel: "new", provider: "openai", message: "Child credentials",
      }, "run-1")).toEqual([]);
    },
  );

  it.each(["contextCompaction", "context_compaction"])("persists %s lifecycle once per phase", (type) => {
    const { mapper } = createHarness();
    const params = { threadId: "thread-parent", item: { type, id: "compact-1" } };
    expect(mapper.mapNotification("item/started", params, "run-1")).toEqual([
      expect.objectContaining({
        type: "log", message: "Compacting context…", level: "info",
        metadata: { source: "context_compaction", itemId: "compact-1", codexItemType: type, phase: "start" },
      }),
    ]);
    expect(mapper.mapNotification("item/started", params, "run-1")).toEqual([]);
    expect(mapper.mapNotification("item/updated", params, "run-1")).toEqual([]);
    expect(mapper.mapNotification("item/completed", params, "run-1")).toEqual([
      expect.objectContaining({
        type: "log", message: "Context compacted", level: "info",
        metadata: { source: "context_compaction", itemId: "compact-1", codexItemType: type, phase: "complete" },
      }),
    ]);
    expect(mapper.mapNotification("item/completed", params, "run-1")).toEqual([]);
    expect(mapper.mapNotification("item/started", params, "run-1")).toEqual([]);
    expect(mapper.mapNotification("item/completed", {
      ...params, item: { type, id: "compact-2" },
    }, "run-1")).toHaveLength(1);
  });

  it("keeps a subagent's compaction out of the parent transcript", () => {
    const { mapper } = createHarness();
    const events = mapper.mapNotification("item/completed", {
      threadId: "thread-child", item: { type: "contextCompaction", id: "compact-1" },
    }, "run-1");
    expect(events.some((event) => event.type === "log" && event.metadata?.source === "context_compaction")).toBe(false);
    expect(mapper.mapNotification("item/completed", {
      threadId: "thread-parent", item: { type: "contextCompaction", id: "compact-1" },
    }, "run-1")).toContainEqual(expect.objectContaining({
      type: "log", metadata: expect.objectContaining({ source: "context_compaction" }),
    }));
  });

  it("records imageView as a view tool call without publishing the inspected image", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-image-view-"));
    tempDirs.push(root);
    const imagePath = path.join(root, "tmp", "pdfs", "page-1.png");
    fs.mkdirSync(path.dirname(imagePath), { recursive: true });
    fs.writeFileSync(imagePath, Buffer.from(ONE_PIXEL_PNG, "base64"));
    const { mapper } = createHarness(createRunState(root));

    const events = mapper.mapThreadItem(
      { type: "imageView", id: "view-page-1", path: imagePath },
      "item/completed",
      400,
      "run-1",
    );

    expect(events).toContainEqual(expect.objectContaining({
      type: "tool_call",
      toolName: "ImageView",
      input: { path: imagePath },
      metadata: expect.objectContaining({
        phase: "complete",
        toolCallId: "view-page-1",
        codexItemType: "imageView",
      }),
    }));
    expect(events.some((event) => event.type === "artifact" && event.kind === "image"))
      .toBe(false);
  });

  it("persists and serves an inline image result when savedPath is absent", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-image-"));
    tempDirs.push(dataDir);
    restoreRuntime = installTestBackendRuntime({ getPath: () => dataDir });
    const { mapper } = createHarness();
    const params = {
      threadId: "thread-parent",
      item: {
        id: "image-1",
        type: "imageGeneration",
        status: "completed",
        result: ONE_PIXEL_PNG,
        savedPath: null,
        transparentBackground: true,
      },
    };

    const events = mapper.mapNotification("item/completed", params, "run-1");
    const image = events.find((event) => event.type === "artifact" && event.kind === "image");
    if (!image || image.type !== "artifact" || !image.path) throw new Error("Image artifact missing");
    expect(image).toMatchObject({
      metadata: {
        kind: "image",
        source: "codex_image_generation",
        itemId: "image-1",
        transparentBackground: true,
        path: image.path,
      },
    });
    expect(fs.readFileSync(image.path)).toEqual(Buffer.from(ONE_PIXEL_PNG, "base64"));
    const signedUrl = imageProxyService.signLocalImageUrl(image.path);
    expect(signedUrl).toBeTruthy();
    const response = await serveLocalImage(new URL(signedUrl!));
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("image/png");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(Buffer.from(ONE_PIXEL_PNG, "base64"));
    expect(JSON.stringify(events)).not.toContain(ONE_PIXEL_PNG);
    expect(
      mapper.mapNotification("item/completed", params, "run-1")
        .filter((event) => event.type === "artifact" && event.kind === "image"),
    ).toHaveLength(0);
  });

  it("uses a valid savedPath once without writing an inline copy", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-image-"));
    tempDirs.push(root);
    const savedPath = path.join(root, "generated_images", "image.png");
    fs.mkdirSync(path.dirname(savedPath));
    fs.writeFileSync(savedPath, Buffer.from(ONE_PIXEL_PNG, "base64"));
    const { mapper } = createHarness(createRunState(root));

    const events = mapper.mapNotification("item/completed", {
      threadId: "thread-parent",
      item: {
        id: "image-2",
        type: "imageGeneration",
        status: "completed",
        result: "",
        savedPath,
      },
    }, "run-1");

    expect(events.filter((event) => event.type === "artifact" && event.kind === "image"))
      .toEqual([expect.objectContaining({ path: savedPath })]);
  });

  it("preserves file-backed generation metadata and uses the configured Codex image directory", () => {
    const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-file-image-"));
    tempDirs.push(codexHome);
    vi.stubEnv("CODEX_HOME", codexHome);
    const savedPath = path.join(codexHome, "generated_images", "image.png");
    fs.mkdirSync(path.dirname(savedPath));
    fs.writeFileSync(savedPath, Buffer.from(ONE_PIXEL_PNG, "base64"));
    const inputImages = [{ path: path.join(codexHome, "reference.png"), sha256: "a".repeat(64) }];
    const { mapper } = createHarness();
    const params = {
      threadId: "thread-parent",
      item: {
        id: "file-image-1", type: "imageGeneration", status: "completed",
        fileId: "file-generated-1", generationId: "generation-1", inputImages,
        savedPath, transparentBackground: true,
      },
    };

    const events = mapper.mapNotification("item/completed", params, "run-1");
    expect(events.filter((event) => event.type === "artifact" && event.kind === "image"))
      .toEqual([expect.objectContaining({
        path: savedPath,
        metadata: expect.objectContaining({
          fileId: "file-generated-1", generationId: "generation-1", inputImages,
          transparentBackground: true,
        }),
      })]);
    expect(mapper.mapNotification("item/completed", params, "run-1")
      .some((event) => event.type === "artifact" && event.kind === "image")).toBe(false);
  });

  it("retains a remote-only file reference without treating its identifier as a path or base64", () => {
    const { mapper } = createHarness();
    const events = mapper.mapNotification("item/completed", {
      threadId: "thread-parent",
      item: {
        id: "remote-image-1", type: "imageGeneration", status: "completed",
        fileId: "file-remote-1", generationId: "generation-1",
      },
    }, "run-1");

    expect(events).toContainEqual(expect.objectContaining({
      type: "log", level: "warn",
      message: "Codex generated an image, but its remote file has no local copy available",
      metadata: expect.objectContaining({ fileId: "file-remote-1", generationId: "generation-1" }),
    }));
    expect(events.some((event) => event.type === "artifact" && event.kind === "image")).toBe(false);
  });

  it("reports an unavailable result without persisting base64 or a broken image card", () => {
    const { mapper } = createHarness();
    const events = mapper.mapNotification("item/completed", {
      threadId: "thread-parent",
      item: {
        id: "image-3",
        type: "imageGeneration",
        status: "completed",
        result: "invalid-base64",
      },
    }, "run-1");

    expect(events).toContainEqual(expect.objectContaining({
      type: "log",
      level: "error",
      message: "Codex generated an image, but its output could not be displayed",
    }));
    expect(events.some((event) => event.type === "artifact" && event.kind === "image"))
      .toBe(false);
  });

  it("preserves MCP App resource context on completed tool calls", () => {
    const { mapper } = createHarness();
    const result = {
      content: [{ type: "text", text: "Found 10 itineraries" }],
      structuredContent: { itineraries: [{ id: "flight-1" }] },
      _meta: {
        ui: {
          resourceUri: "ui://widgets/flights.html",
        },
      },
    };

    const events = mapper.mapNotification(
      "item/completed",
      {
        threadId: "thread-parent",
        item: {
          id: "mcp-call-1",
          type: "mcpToolCall",
          server: "codex_apps",
          environmentId: "remote-1",
          tool: "skyscanner.flights-live-prices-create-search",
          arguments: { origin_iata: "TYO", destination_iata: "SEL" },
          appContext: {
            connectorId: "skyscanner",
            linkId: null,
            resourceUri: null,
            appName: "Skyscanner",
            actionName: "Flights live prices create search",
          },
          mcpAppResourceUri: null,
          result,
          error: null,
        },
      },
      "run-1",
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "tool_call",
        toolName:
          "mcp__codex_apps__skyscanner.flights-live-prices-create-search",
        output: result,
        metadata: expect.objectContaining({
          mcpApp: {
            server: "codex_apps",
            environmentId: "remote-1",
            tool: "skyscanner.flights-live-prices-create-search",
            resourceUri: "ui://widgets/flights.html",
            originCallId: "mcp-call-1",
            connectorId: "skyscanner",
            linkId: null,
            appName: "Skyscanner",
            actionName: "Flights live prices create search",
          },
        }),
      }),
    );
  });

  it("uses the 0.157 MCP App UI descriptor when legacy resource metadata is absent", () => {
    const { mapper } = createHarness();
    const events = mapper.mapNotification("item/completed", {
      threadId: "thread-parent",
      item: {
        id: "mcp-call-ui",
        type: "mcpToolCall",
        server: "codex_apps",
        tool: "show_map",
        arguments: {},
        appContext: null,
        mcpAppUi: {
          resourceUri: "ui://maps/results.html",
          preferredModelDisplayMode: "fullscreen",
        },
        result: { content: [] },
        error: null,
      },
    }, "run-1");

    expect(events).toContainEqual(expect.objectContaining({
      type: "tool_call",
      metadata: expect.objectContaining({
        mcpApp: expect.objectContaining({
          resourceUri: "ui://maps/results.html",
          originCallId: "mcp-call-ui",
          preferredModelDisplayMode: "fullscreen",
        }),
      }),
    }));
  });

  it("owns parent thread registration and agent-message buffering", () => {
    const state = createRunState();
    state.threadId = null;
    const { mapper, onParentThreadStarted } =
      createHarness(state);

    mapper.mapNotification(
      "thread/started",
      {
        thread: {
          id: "thread-new",
          agentNickname: null,
          agentRole: null,
        },
      },
      "run-1",
    );
    const streaming = mapper.mapNotification(
      "item/agentMessage/delta",
      {
        threadId: "thread-new",
        itemId: "message-1",
        delta: "Hello",
      },
      "run-1",
    );
    const completed = mapper.mapNotification(
      "item/completed",
      {
        threadId: "thread-new",
        item: {
          id: "message-1",
          type: "agentMessage",
        },
      },
      "run-1",
    );

    expect(state.threadId).toBe("thread-new");
    expect(onParentThreadStarted).toHaveBeenCalledWith(
      "run-1",
      "thread-new",
    );
    expect(streaming).toContainEqual(
      expect.objectContaining({
        type: "artifact",
        content: "Hello",
        ephemeral: true,
        streamId: "codex-msg-run-1-message-1",
      }),
    );
    expect(completed).toContainEqual(
      expect.objectContaining({
        type: "artifact",
        kind: "report",
        content: "Hello",
        metadata: {
          source: "agent_message",
          itemId: "message-1",
        },
      }),
    );
    expect(state.agentMessageBuffer).toBe("");
  });

  it("strips citation annotations from streamed and flushed messages", () => {
    const { mapper } = createHarness();

    // Web-search answers wrap citations in private-use markers whose payload
    // spans deltas — the live preview must not flash the half-received block.
    const partial = mapper.mapNotification(
      "item/agentMessage/delta",
      {
        threadId: "thread-parent",
        itemId: "message-1",
        delta: "Buy once and play on Xbox and PC \uE200cite\uE202turn1",
      },
      "run-1",
    );
    const rest = mapper.mapNotification(
      "item/agentMessage/delta",
      {
        threadId: "thread-parent",
        itemId: "message-1",
        delta: "view0\uE202turn2view3\uE201 Included at launch.",
      },
      "run-1",
    );
    const completed = mapper.mapNotification(
      "item/completed",
      {
        threadId: "thread-parent",
        item: { id: "message-1", type: "agentMessage" },
      },
      "run-1",
    );

    expect(partial).toContainEqual(
      expect.objectContaining({
        content: "Buy once and play on Xbox and PC",
        ephemeral: true,
      }),
    );
    expect(rest).toContainEqual(
      expect.objectContaining({
        content: "Buy once and play on Xbox and PC Included at launch.",
        ephemeral: true,
      }),
    );
    expect(completed).toContainEqual(
      expect.objectContaining({
        type: "artifact",
        kind: "report",
        content: "Buy once and play on Xbox and PC Included at launch.",
        metadata: { source: "agent_message", itemId: "message-1" },
      }),
    );
  });

  it("turns a completed Codex visualize reference into an HTML artifact", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mains-viz-mapper-"));
    tempDirs.push(root);
    const visualizationPath = path.join(root, "spinning-gyroscope.html");
    fs.writeFileSync(
      visualizationPath,
      '<div id="gyro"><button type="button">Pause</button></div>',
    );
    const canonicalVisualizationPath = fs.realpathSync.native(visualizationPath);
    const state = createRunState(root);
    state.runStartedAt = Date.now() - 1_000;
    const { mapper } = createHarness(state);
    const reference = `\uE200visualize\uE202${JSON.stringify({
      path: visualizationPath,
      mode: "wide",
      title: "Spinning gyroscope",
    })}\uE201`;

    const streaming = mapper.mapNotification(
      "item/agentMessage/delta",
      {
        threadId: "thread-parent",
        itemId: "message-viz",
        delta: `Interactive model ready.\n\n${reference}`,
      },
      "run-1",
    );
    const completed = mapper.mapNotification(
      "item/completed",
      {
        threadId: "thread-parent",
        item: { id: "message-viz", type: "agentMessage" },
      },
      "run-1",
    );

    expect(streaming).toContainEqual(
      expect.objectContaining({
        content: "Interactive model ready.\n\n",
        ephemeral: true,
      }),
    );
    expect(completed).toContainEqual(
      expect.objectContaining({
        type: "artifact",
        kind: "report",
        content: "Interactive model ready.",
      }),
    );
    expect(completed).toContainEqual(
      expect.objectContaining({
        type: "artifact",
        kind: "visualization",
        path: canonicalVisualizationPath,
        metadata: expect.objectContaining({
          kind: "visualization",
          source: "codex_visualize",
          path: canonicalVisualizationPath,
          mode: "wide",
          title: "Spinning gyroscope",
          itemId: "message-viz",
        }),
      }),
    );
  });

  it("accepts a visualize path when the workspace root is a filesystem alias", () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), "mains-viz-alias-"));
    tempDirs.push(parent);
    const realRoot = path.join(parent, "Mains", "runs", "run-1", "work");
    const aliasRoot = path.join(parent, "mains-work");
    fs.mkdirSync(realRoot, { recursive: true });
    fs.symlinkSync(
      realRoot,
      aliasRoot,
      process.platform === "win32" ? "junction" : "dir",
    );
    const visualizationPath = path.join(realRoot, "spinning-gyroscope.html");
    fs.writeFileSync(visualizationPath, "<div>gyroscope</div>");
    const state = createRunState(aliasRoot);
    state.runStartedAt = Date.now() - 1_000;
    const { mapper } = createHarness(state);

    const completed = mapper.mapNotification(
      "item/completed",
      {
        threadId: "thread-parent",
        item: {
          id: "message-viz-alias",
          type: "agentMessage",
          text: `\uE200visualize\uE202${JSON.stringify({
            path: visualizationPath,
            mode: "wide",
          })}\uE201`,
        },
      },
      "run-1",
    );

    expect(completed).toContainEqual(
      expect.objectContaining({
        type: "artifact",
        kind: "visualization",
        path: fs.realpathSync.native(visualizationPath),
      }),
    );
  });

  it("does not surface visualize paths outside the workspace allowlist", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mains-viz-root-"));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "mains-viz-outside-"));
    tempDirs.push(root, outside);
    const visualizationPath = path.join(outside, "outside.html");
    fs.writeFileSync(visualizationPath, "<div>outside</div>");
    const state = createRunState(root);
    state.runStartedAt = Date.now() - 1_000;
    const { mapper } = createHarness(state);

    const completed = mapper.mapNotification(
      "item/completed",
      {
        threadId: "thread-parent",
        item: {
          id: "message-viz",
          type: "agentMessage",
          text: `\uE200visualize\uE202${JSON.stringify({ path: visualizationPath })}\uE201`,
        },
      },
      "run-1",
    );

    expect(completed).not.toContainEqual(
      expect.objectContaining({ kind: "visualization" }),
    );
  });

  it("does not follow a workspace directory symlink to an outside visualization", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mains-viz-root-"));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "mains-viz-outside-"));
    tempDirs.push(root, outside);
    const visualizationPath = path.join(outside, "outside.html");
    fs.writeFileSync(visualizationPath, "<div>outside</div>");
    const linkedDirectory = path.join(root, "linked");
    fs.symlinkSync(
      outside,
      linkedDirectory,
      process.platform === "win32" ? "junction" : "dir",
    );
    const state = createRunState(root);
    state.runStartedAt = Date.now() - 1_000;
    const { mapper } = createHarness(state);

    const completed = mapper.mapNotification(
      "item/completed",
      {
        threadId: "thread-parent",
        item: {
          id: "message-viz-symlink-escape",
          type: "agentMessage",
          text: `\uE200visualize\uE202${JSON.stringify({
            path: path.join(linkedDirectory, "outside.html"),
          })}\uE201`,
        },
      },
      "run-1",
    );

    expect(completed).not.toContainEqual(
      expect.objectContaining({ kind: "visualization" }),
    );
  });

  it("preserves a partial answer separately from the terminal answer", () => {
    const { mapper } = createHarness();
    const reports = ["partial_answer", "final_answer"].flatMap((phase) => mapper.mapNotification(
      "item/completed",
      { threadId: "thread-parent", item: { id: `message-${phase}`, type: "agentMessage", text: `${phase} text`, phase } },
      "run-1",
    )).filter((event) => event.type === "artifact" && event.kind === "report" && !event.ephemeral);
    expect(reports).toMatchObject([
      { content: "partial_answer text", metadata: { itemId: "message-partial_answer", messagePhase: "partial_answer" } },
      { content: "final_answer text", metadata: { itemId: "message-final_answer", messagePhase: "final_answer" } },
    ]);
  });

  it.each([
    [null, "Test answer"],
    [{ moderated: false, display: null }, "Test answer"],
    [{ moderated: true, display: { version: 1, mode: "show", trustedContacts: "skip" } }, "Test answer"],
    [{ moderated: true, display: { version: 1, mode: "show", trustedContacts: "check", annotation: { kind: "wellbeingHelpline", subject: "answer" } } },
      "Test answer\n\nCodex recommends reaching out for support."],
    [{ moderated: true, display: { version: 1, mode: "hide", replacement: { kind: "wellbeingPromptHelpline" } } },
      "Codex hid this response and recommends reaching out for support."],
    [{ moderated: true, display: null }, "Codex withheld this response."],
    [{ moderated: true, display: { version: 2, mode: "show" } }, "Codex withheld this response."],
  ])("projects the completed answer using moderation %j", (moderation, text) => {
    const { mapper } = createHarness();
    const events = mapper.mapNotification("item/completed", {
      threadId: "thread-parent",
      item: { id: "answer", type: "agentMessage", text: "Test answer", phase: "final_answer", moderation },
    }, "run-1");
    expect(events).toEqual([expect.objectContaining({
      type: "artifact", kind: "report", content: text,
      metadata: expect.objectContaining({ itemId: "answer", messagePhase: "final_answer" }),
    })]);
  });

  it("excludes files referenced only in a hidden answer", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-answer-"));
    tempDirs.push(root);
    const image = path.join(root, "answer.png");
    fs.writeFileSync(image, Buffer.from(ONE_PIXEL_PNG, "base64"));
    const { mapper } = createHarness(createRunState(root));
    const threadId = "thread-parent";
    const answer = { type: "agentMessage", text: `Created ${image}` };
    const withheld = mapper.mapNotification("item/completed", {
      threadId,
      item: { ...answer, id: "hidden", moderation: { moderated: true, display: { version: 1, mode: "hide", replacement: { kind: "wellbeingPromptHelpline" } } } },
    }, "run-1");
    expect(JSON.stringify(withheld)).not.toContain(image);
    const shown = mapper.mapNotification("item/completed", {
      threadId, item: { ...answer, id: "shown" },
    }, "run-1");
    expect(shown).toContainEqual(expect.objectContaining({
      type: "artifact", kind: "image", metadata: expect.objectContaining({ path: image }),
    }));
  });

  it("uses the blocked notice in a child transcript and its terminal result", () => {
    const { mapper, state } = createHarness();
    state.requireCompletedAgentMessages = true;
    state.subAgents.set("child", { threadId: "child", spawnItemId: "spawn" });
    const transcript = mapper.mapNotification("item/completed", {
      threadId: "child",
      item: {
        id: "answer", type: "agentMessage", text: "Private child answer",
        moderation: { moderated: true, display: { version: 1, mode: "block", reason: { kind: "protection", protectionType: "test" } } },
      },
    }, "run-1");
    expect(transcript).toContainEqual(expect.objectContaining({
      type: "artifact", kind: "report", content: "Codex blocked this response.",
      metadata: expect.objectContaining({ isFromSubagent: true, itemId: "answer" }),
    }));
    const terminal = mapper.mapNotification("item/completed", {
      threadId: "thread-parent",
      item: {
        id: "wait", type: "collabAgentToolCall", tool: "wait", status: "completed",
        receiverThreadIds: ["child"], agentsStates: { child: { status: "completed", message: "Private child answer" } },
      },
    }, "run-1");
    expect(terminal).toContainEqual(expect.objectContaining({
      type: "subagent", phase: "completed", result: "Codex blocked this response.",
    }));
    expect(JSON.stringify([...transcript, ...terminal])).not.toContain("Private child answer");
  });

  it("surfaces a completed async agent message and its questions without deltas", () => {
    const { mapper } = createHarness();
    const notification = {
      threadId: "thread-parent",
      item: {
        id: "message-async",
        type: "agentMessage",
        text: "Background review finished.",
        phase: "final_answer",
        delivery: "async",
        questions: [
          {
            title: "Which environment?",
            options: ["Staging", "Production"],
          },
          { title: "Anything else?", options: null },
        ],
      },
    };

    const events = mapper.mapNotification(
      "item/completed",
      notification,
      "run-1",
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "artifact",
        kind: "report",
        content: "Background review finished.",
        metadata: expect.objectContaining({
          source: "agent_message",
          itemId: "message-async",
          messagePhase: "final_answer",
          delivery: "async",
        }),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "artifact",
        kind: "report",
        content:
          "**Which environment?**\n- Staging\n- Production\n\n**Anything else?**",
        metadata: {
          source: "codex_async_questions",
          itemId: "message-async",
          delivery: "async",
          questions: notification.item.questions,
        },
      }),
    );

    expect(
      mapper.mapNotification("item/completed", notification, "run-1"),
    ).toEqual([]);
  });

  it("keeps late async questions after a competing message flushed the text", () => {
    const { mapper, state } = createHarness();
    mapper.mapNotification(
      "item/agentMessage/delta",
      {
        threadId: "thread-parent",
        itemId: "message-async",
        delta: "Background review finished.",
      },
      "run-1",
    );
    mapper.mapNotification(
      "item/agentMessage/delta",
      {
        threadId: "thread-parent",
        itemId: "message-next",
        delta: "Next message.",
      },
      "run-1",
    );

    const events = mapper.mapNotification(
      "item/completed",
      {
        threadId: "thread-parent",
        item: {
          id: "message-async",
          type: "agentMessage",
          text: "Background review finished.",
          delivery: "async",
          questions: [{ title: "Continue?", options: ["Yes", "No"] }],
        },
      },
      "run-1",
    );

    expect(state.pendingFlush).toContainEqual(
      expect.objectContaining({ content: "Background review finished." }),
    );
    expect(events).toEqual([
      expect.objectContaining({
        type: "artifact",
        content: "**Continue?**\n- Yes\n- No",
        metadata: expect.objectContaining({ source: "codex_async_questions" }),
      }),
    ]);
  });

  it.each([
    "plain output",
    [
      { type: "input_text", text: "structured output" },
      { type: "input_image", image_url: "data:image/png;base64,AAAA" },
    ],
  ])("does not duplicate a functionCallOutput as a raw log (%j)", (output) => {
    const { mapper } = createHarness();

    const events = mapper.mapNotification(
      "item/completed",
      {
        threadId: "thread-parent",
        item: {
          id: "function-output-1",
          type: "functionCallOutput",
          name: "CheckPackage",
          namespace: null,
          output,
        },
      },
      "run-1",
    );

    expect(events).toEqual([]);
  });

  it("deduplicates live usage snapshots for the same turn", () => {
    const { mapper } = createHarness();

    const first = mapper.mapNotification(
      "thread/tokenUsage/updated",
      {
        threadId: "thread-parent",
        turnId: "turn-1",
        tokenUsage: {
          last: {
            totalTokens: 10,
            inputTokens: 8,
            outputTokens: 2,
          },
          modelContextWindow: 100,
        },
      },
      "run-1",
      "gpt-fixture-codex",
    );
    const second = mapper.mapNotification(
      "thread/tokenUsage/updated",
      {
        threadId: "thread-parent",
        turnId: "turn-1",
        tokenUsage: {
          last: {
            totalTokens: 15,
            inputTokens: 12,
            outputTokens: 3,
          },
          modelContextWindow: 100,
        },
      },
      "run-1",
      "gpt-fixture-codex",
    );

    expect(first).toContainEqual(
      expect.objectContaining({
        type: "context_usage",
        totalTokens: 10,
        maxTokens: 100,
        percentage: 10,
      }),
    );
    expect(second).toContainEqual(
      expect.objectContaining({
        type: "context_usage",
        totalTokens: 15,
        percentage: 15,
      }),
    );
    expect(mapper.flushUsage("run-1")).toMatchObject({
      inputTokens: 12,
      outputTokens: 3,
      numTurns: 1,
      model: "gpt-fixture-codex",
    });
    expect(mapper.flushUsage("run-1")).toBeUndefined();
  });

  it("normalizes and deduplicates structured plan snapshots", () => {
    const { mapper, state } = createHarness();
    state.turnId = "turn-1";
    const params = {
      turnId: "turn-1",
      explanation: "Executing the agreed plan",
      plan: [
        { step: "Inspect", status: "completed" },
        { step: "Implement", status: "inProgress" },
        { step: "Verify", status: "pending" },
      ],
    };

    const first = mapper.mapNotification(
      "turn/plan/updated",
      params,
      "run-1",
    );
    const duplicate = mapper.mapNotification(
      "turn/plan/updated",
      params,
      "run-1",
    );

    expect(first).toEqual([{
      type: "plan_update",
      providerTurnId: "turn-1",
      explanation: "Executing the agreed plan",
      steps: [
        { step: "Inspect", status: "completed" },
        { step: "Implement", status: "in_progress" },
        { step: "Verify", status: "pending" },
      ],
    }]);
    expect(duplicate).toEqual([]);
  });

  it("filters sub-thread items into one heartbeat event", () => {
    const state = createRunState();
    state.subAgents.set("thread-child", {
      threadId: "thread-child",
      nickname: "Scout",
      role: "researcher",
    });
    const { mapper } = createHarness(state);

    const events = mapper.mapNotification(
      "item/completed",
      {
        threadId: "thread-child",
        item: {
          id: "child-command",
          type: "commandExecution",
          command: "npm test",
          status: "completed",
        },
      },
      "run-1",
    );

    expect(events).toEqual([
      expect.objectContaining({
        type: "artifact",
        content: "Subagent Scout (researcher) working…",
        ephemeral: true,
        streamId:
          "codex-cmd-subagent-run-1-thread-child",
      }),
    ]);
  });

  it("projects command items into stable logical tool rows", () => {
    const { mapper } = createHarness();
    const started = mapper.mapThreadItem(
      {
        id: "command-1",
        type: "commandExecution",
        command: "rg 'needle' src",
        status: "inProgress",
      },
      "item/started",
      100,
      "run-1",
    );

    expect(started).toEqual([
      expect.objectContaining({
        type: "tool_call",
        toolName: "Grep",
        input: { pattern: "needle", path: "src" },
        metadata: expect.objectContaining({
          phase: "start",
          toolCallId: "command-1",
        }),
      }),
    ]);

    mapper.mapThreadItem(
      {
        id: "command-1",
        type: "commandExecution",
        command: "rg 'needle' src",
        aggregatedOutput: "src/example.ts:needle",
        status: "inProgress",
      },
      "item/updated",
      110,
      "run-1",
    );
    const completed = mapper.mapThreadItem(
      {
        id: "command-1",
        type: "commandExecution",
        command: "rg 'needle' src",
        exitCode: 0,
        status: "completed",
      },
      "item/completed",
      120,
      "run-1",
    );

    const toolComplete = completed.find(
      (event) =>
        event.type === "tool_call" &&
        event.metadata?.phase === "complete",
    );
    expect(toolComplete).toMatchObject({
      type: "tool_call",
      toolName: "Grep",
      input: { pattern: "needle", path: "src" },
    });
    expect(
      JSON.parse(
        (toolComplete as Extract<
          WorkRunEvent,
          { type: "tool_call" }
        >).output as string,
      ),
    ).toEqual({
      content: "src/example.ts:needle",
      numLines: 1,
    });
  });

  it("maps dynamic tool output from contentItems and success", () => {
    const { mapper } = createHarness();
    const contentItems = [
      { type: "inputText", text: '{"reviewId":"review-1"}' },
    ];

    const completed = mapper.mapThreadItem(
      {
        id: "dynamic-1",
        type: "dynamicToolCall",
        tool: "SaveReview",
        arguments: { title: "Review" },
        status: "completed",
        contentItems,
        success: true,
      },
      "item/completed",
      130,
      "run-1",
    );
    const failed = mapper.mapThreadItem(
      {
        id: "dynamic-2",
        type: "dynamicToolCall",
        tool: "SaveReview",
        arguments: { title: "Review" },
        status: "completed",
        contentItems: [
          { type: "inputText", text: "Error: persistence failed" },
        ],
        success: false,
      },
      "item/completed",
      140,
      "run-1",
    );

    expect(completed).toContainEqual(
      expect.objectContaining({
        type: "tool_call",
        toolName: "SaveReview",
        output: contentItems,
        error: undefined,
        metadata: expect.objectContaining({
          phase: "complete",
          success: true,
        }),
      }),
    );
    expect(failed).toContainEqual(
      expect.objectContaining({
        type: "tool_call",
        error: "Dynamic tool call failed",
        metadata: expect.objectContaining({ success: false }),
      }),
    );
  });

  it("turns a completed streamed plan into one pending Plan tool call", () => {
    const state = createRunState();
    state.planBuffers.set("plan-1", "1. Inspect\n2. Change");
    const { mapper } = createHarness(state);

    const events = mapper.mapThreadItem(
      { id: "plan-1", type: "plan", text: "stale" },
      "item/completed",
      200,
      "run-1",
    );

    expect(state.planBuffers.has("plan-1")).toBe(false);
    expect(events).toEqual([
      expect.objectContaining({
        type: "artifact",
        content: "",
        streamId: "codex-plan-run-1-plan-1",
      }),
      expect.objectContaining({
        type: "tool_call",
        toolName: "Plan",
        input: { plan: "1. Inspect\n2. Change" },
        metadata: expect.objectContaining({ phase: "start" }),
      }),
      expect.objectContaining({
        type: "tool_call",
        toolName: "Plan",
        output: { planStatus: "pending" },
        metadata: expect.objectContaining({ phase: "complete" }),
      }),
    ]);
  });

  it("emits the native review report for the transcript", () => {
    const { mapper } = createHarness();

    const events = mapper.mapThreadItem(
      {
        id: "review-1",
        type: "exitedReviewMode",
        review: "Review complete.",
      },
      "item/completed",
      300,
      "run-1",
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "artifact",
        kind: "report",
        content: "Review complete.",
      }),
    );
  });

  it("discovers newly-created workspace documents once", () => {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "mains-codex-events-"),
    );
    tempDirs.push(tempDir);
    const documentPath = path.join(tempDir, "report.docx");
    fs.writeFileSync(documentPath, "fixture");
    const { mapper } = createHarness(createRunState(tempDir));
    const item = {
      id: "command-doc",
      type: "unknownFixtureItem",
      output: `Created ${documentPath}`,
    };

    const first = mapper.mapThreadItem(
      item,
      "item/completed",
      400,
      "run-1",
    );
    const second = mapper.mapThreadItem(
      item,
      "item/completed",
      500,
      "run-1",
    );

    expect(first).toContainEqual(
      expect.objectContaining({
        type: "artifact",
        kind: "document",
        metadata: expect.objectContaining({
          path: documentPath,
          docType: "docx",
        }),
      }),
    );
    expect(
      second.filter(
        (event) =>
          event.type === "artifact" &&
          event.kind === "document",
      ),
    ).toHaveLength(0);
  });

  // A presentation run renders the same deck several times under its own
  // build directory before copying one out. Those copies still reach the
  // transcript — the flag is what keeps them from each taking a card beside
  // the file the answer points at.
  it("flags documents under a hidden build directory as working copies", () => {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "mains-codex-working-"),
    );
    tempDirs.push(tempDir);
    fs.mkdirSync(path.join(tempDir, ".build", "pptx"), { recursive: true });
    fs.mkdirSync(path.join(tempDir, "deliverables"), { recursive: true });
    const scratch = path.join(tempDir, ".build", "pptx", "deck.pptx");
    const deliverable = path.join(tempDir, "deliverables", "deck.pptx");
    fs.writeFileSync(scratch, "fixture");
    fs.writeFileSync(deliverable, "fixture");
    const { mapper } = createHarness(createRunState(tempDir));

    const events = mapper.mapThreadItem(
      {
        id: "command-docs",
        type: "unknownFixtureItem",
        output: `Rendered ${scratch} and copied it to ${deliverable}`,
      },
      "item/completed",
      400,
      "run-1",
    );

    const byPath = new Map(
      events
        .filter((event) => event.type === "artifact" && event.kind === "document")
        .map((event) => {
          const artifact = event as Extract<WorkRunEvent, { type: "artifact" }>;
          return [artifact.metadata?.path, artifact.metadata?.working];
        }),
    );

    expect(byPath.get(scratch)).toBe(true);
    expect(byPath.get(deliverable)).toBeUndefined();
  });

  // Markdown is a deliverable too: the viewer renders it, and a written note is
  // as much the point of a turn as a written deck.
  it("cards a markdown file the run wrote", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-md-"));
    tempDirs.push(tempDir);
    const notePath = path.join(tempDir, "summary.md");
    fs.writeFileSync(notePath, "fixture");
    const { mapper } = createHarness(createRunState(tempDir));

    const events = mapper.mapThreadItem(
      {
        id: "command-md",
        type: "unknownFixtureItem",
        output: `Wrote ${notePath}`,
      },
      "item/completed",
      400,
      "run-1",
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "artifact",
        kind: "document",
        metadata: expect.objectContaining({ path: notePath, docType: "md" }),
      }),
    );
  });

  // A file the agent only read is not a deliverable — the mtime gate is what
  // keeps every README in the repo out of the transcript.
  it("ignores a markdown file that predates the run", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-md-old-"));
    tempDirs.push(tempDir);
    const readmePath = path.join(tempDir, "README.md");
    fs.writeFileSync(readmePath, "fixture");
    const state = createRunState(tempDir);
    state.runStartedAt = Date.now() + 60_000;
    const { mapper } = createHarness(state);

    const events = mapper.mapThreadItem(
      {
        id: "command-md-old",
        type: "unknownFixtureItem",
        output: `Read ${readmePath}`,
      },
      "item/completed",
      400,
      "run-1",
    );

    expect(
      events.filter(
        (event) => event.type === "artifact" && event.kind === "document",
      ),
    ).toHaveLength(0);
  });

  // The run directory itself lives under ~/Library/Application Support, and
  // Codex keeps its generated images in ~/.codex — dots above the root say
  // nothing about the file.
  it("reads only the segments below the run root", () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-dotroot-"));
    tempDirs.push(parent);
    const root = path.join(parent, ".hidden-run", "work");
    fs.mkdirSync(root, { recursive: true });
    const documentPath = path.join(root, "deck.pptx");
    fs.writeFileSync(documentPath, "fixture");
    const { mapper } = createHarness(createRunState(root));

    const events = mapper.mapThreadItem(
      {
        id: "command-doc-dotroot",
        type: "unknownFixtureItem",
        output: `Created ${documentPath}`,
      },
      "item/completed",
      400,
      "run-1",
    );

    const document = events.find(
      (event) => event.type === "artifact" && event.kind === "document",
    ) as Extract<WorkRunEvent, { type: "artifact" }> | undefined;
    expect(document?.metadata?.working).toBeUndefined();
  });

  // An image the agent opened to read is not something the turn produced, and
  // inline it crowded out what the turn did produce.
  it("flags a pre-existing workspace image as viewed", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-viewed-"));
    tempDirs.push(tempDir);
    const olderThanRun = path.join(tempDir, "logo.png");
    const writtenThisRun = path.join(tempDir, "chart.png");
    fs.writeFileSync(olderThanRun, "fixture");
    fs.writeFileSync(writtenThisRun, "fixture");
    const state = createRunState(tempDir);
    // Both files exist now; only one predates the run.
    state.runStartedAt = Date.now() + 60_000;
    fs.utimesSync(writtenThisRun, new Date(), new Date(state.runStartedAt));
    const { mapper } = createHarness(state);

    const events = mapper.mapThreadItem(
      {
        id: "command-images",
        type: "unknownFixtureItem",
        output: `read ${olderThanRun} and wrote ${writtenThisRun}`,
      },
      "item/completed",
      400,
      "run-1",
    );

    const byPath = new Map(
      events
        .filter((event) => event.type === "artifact" && event.kind === "image")
        .map((event) => {
          const artifact = event as Extract<WorkRunEvent, { type: "artifact" }>;
          return [artifact.metadata?.path, artifact.metadata?.viewed];
        }),
    );

    expect(byPath.get(olderThanRun)).toBe(true);
    expect(byPath.get(writtenThisRun)).toBeUndefined();
  });

  it("keeps a Glob result scoped to this Codex thread, even when other images are new", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-image-glob-"));
    tempDirs.push(home);
    const homedir = vi.spyOn(os, "homedir").mockReturnValue(home);
    try {
      const generatedDir = path.join(home, ".codex", "generated_images");
      const oldImage = path.join(generatedDir, "previous-run", "jupiter.png");
      const staleSameThreadImage = path.join(generatedDir, "thread-parent", "old-earth.png");
      const concurrentImage = path.join(generatedDir, "other-thread", "mars.png");
      const newImage = path.join(generatedDir, "thread-parent", "earth.png");
      fs.mkdirSync(path.dirname(oldImage), { recursive: true });
      fs.mkdirSync(path.dirname(concurrentImage), { recursive: true });
      fs.mkdirSync(path.dirname(newImage), { recursive: true });
      fs.writeFileSync(oldImage, "fixture");
      fs.writeFileSync(staleSameThreadImage, "fixture");
      fs.writeFileSync(concurrentImage, "fixture");
      fs.writeFileSync(newImage, "fixture");
      const state = createRunState();
      state.runStartedAt = Date.now() + 60_000;
      fs.utimesSync(newImage, new Date(state.runStartedAt), new Date(state.runStartedAt));
      fs.utimesSync(concurrentImage, new Date(state.runStartedAt), new Date(state.runStartedAt));
      const { mapper } = createHarness(state);

      const events = mapper.mapThreadItem(
        {
          id: "command-image-glob",
          type: "commandExecution",
          command: `find ${generatedDir} -type f -name '*.png' -mmin -10 -print`,
          aggregatedOutput: `${newImage}\n${concurrentImage}\n${oldImage}\n${staleSameThreadImage}`,
        },
        "item/completed",
        400,
        "run-1",
      );

      const imagePaths = events
        .filter((event) => event.type === "artifact" && event.kind === "image")
        .map((event) => (event as Extract<WorkRunEvent, { type: "artifact" }>).metadata?.path);
      expect(imagePaths).toEqual([newImage]);
    } finally {
      homedir.mockRestore();
    }
  });

  // The scan has to allow spaces — every managed run directory sits under
  // "Application Support" — which is what made a greedy match span two paths
  // and, since the span exists nowhere, drop both images.
  it("finds both images when a line names two of them", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-pair-"));
    tempDirs.push(tempDir);
    const spaced = path.join(tempDir, "Application Support");
    fs.mkdirSync(spaced);
    const first = path.join(spaced, "before.png");
    const second = path.join(spaced, "after.png");
    fs.writeFileSync(first, "fixture");
    fs.writeFileSync(second, "fixture");
    const { mapper } = createHarness(createRunState(tempDir));

    const events = mapper.mapThreadItem(
      {
        id: "command-two-images",
        type: "unknownFixtureItem",
        output: `compared ${first} with ${second}`,
      },
      "item/completed",
      400,
      "run-1",
    );

    const paths = events
      .filter((event) => event.type === "artifact" && event.kind === "image")
      .map(
        (event) =>
          (event as Extract<WorkRunEvent, { type: "artifact" }>).metadata?.path,
      );

    expect(paths).toContain(first);
    expect(paths).toContain(second);
  });
});

// Codex ends a turn by writing its follow-up chips into the message as
// remark-directive leaves. Nothing here loads remark-directive, so before this
// they were printed verbatim under every answer.
describe("Codex follow-up directives", () => {
  function messageEvents(text: string): WorkRunEvent[] {
    const { mapper } = createHarness();
    return mapper.mapThreadItem(
      { id: "item-msg", type: "agentMessage", text },
      "item/completed",
      400,
      "run-1",
    );
  }

  const MESSAGE = [
    "Your deck is ready.",
    "",
    '- :codex-followup[Make it investor-ready]{prompt="Expand this into a 6-slide investor pitch"}',
    '- :codex-followup[Create a PDF handout]{prompt="Create a matching one-page PDF handout"}',
  ].join("\n");

  it("lifts each directive onto the prompt_suggestion channel", () => {
    const suggestions = messageEvents(MESSAGE).filter(
      (event) => event.type === "prompt_suggestion",
    ) as Extract<WorkRunEvent, { type: "prompt_suggestion" }>[];

    expect(suggestions).toHaveLength(2);
    expect(suggestions[0]).toMatchObject({
      label: "Make it investor-ready",
      suggestion: "Expand this into a 6-slide investor pitch",
    });
    expect(suggestions[1]).toMatchObject({
      label: "Create a PDF handout",
      suggestion: "Create a matching one-page PDF handout",
    });
  });

  it("takes the directives out of the prose, bullet and all", () => {
    const report = messageEvents(MESSAGE).find(
      (event) => event.type === "artifact" && event.kind === "report",
    ) as Extract<WorkRunEvent, { type: "artifact" }> | undefined;

    expect(report?.content).toBe("Your deck is ready.");
  });

  it("leaves a message without directives untouched", () => {
    const events = messageEvents("Just an answer.");
    const report = events.find(
      (event) => event.type === "artifact" && event.kind === "report",
    ) as Extract<WorkRunEvent, { type: "artifact" }> | undefined;

    expect(report?.content).toBe("Just an answer.");
    expect(
      events.filter((event) => event.type === "prompt_suggestion"),
    ).toHaveLength(0);
  });

  it("keeps an escaped quote inside the prompt", () => {
    const suggestions = messageEvents(
      ':codex-followup[Quote it]{prompt="Say \\"hello\\" once"}',
    ).filter((event) => event.type === "prompt_suggestion") as Extract<
      WorkRunEvent,
      { type: "prompt_suggestion" }
    >[];

    expect(suggestions[0]?.suggestion).toBe('Say "hello" once');
  });
});

describe("Codex file citations", () => {
  function messageEvents(text: string, state = createRunState()): WorkRunEvent[] {
    const { mapper } = createHarness(state);
    return mapper.mapThreadItem(
      { id: "item-citation", type: "agentMessage", text },
      "item/completed",
      400,
      "run-1",
    );
  }

  it("renders a source citation as an inline file chip with an encoded path", () => {
    const events = messageEvents(
      'I used this recipe.\n:codex-file-citation{purpose="source" path="/Users/me/Application Support/Recipe #1 (draft).pdf"}\n\nNext section.',
    );
    const report = events.find(
      (event) => event.type === "artifact" && event.kind === "report",
    ) as Extract<WorkRunEvent, { type: "artifact" }> | undefined;

    expect(report?.content).toBe(
      "I used this recipe. [Recipe #1 (draft).pdf](/Users/me/Application%20Support/Recipe%20%231%20%28draft%29.pdf)\n\nNext section.",
    );
    expect(report?.content).not.toContain(":codex-file-citation");
  });

  it("does not turn a cited source into a deliverable", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mains-cited-source-"));
    tempDirs.push(root);
    const source = path.join(root, "collection-sources", "source-1", "content.pdf");
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.writeFileSync(source, "%PDF-1.7\n");

    const events = messageEvents(
      `Used the source. :codex-file-citation{path="${source}" purpose="source"}`,
      createRunState(root),
    );

    expect(events).toContainEqual(expect.objectContaining({
      type: "artifact",
      kind: "report",
      content: expect.stringContaining("[content.pdf]("),
    }));
    expect(events.filter((event) => event.type === "artifact" && event.kind === "document"))
      .toHaveLength(0);
  });

  it("hides incomplete citations during streaming", () => {
    const { mapper } = createHarness();
    const events = mapper.mapNotification(
      "item/agentMessage/delta",
      {
        threadId: "thread-parent",
        itemId: "item-citation",
        delta: 'Used the source. :codex-file-citation{path="/tmp/content',
      },
      "run-1",
    );
    const preview = events.find(
      (event) => event.type === "artifact" && event.kind === "report",
    ) as Extract<WorkRunEvent, { type: "artifact" }> | undefined;

    expect(preview?.content).toBe("Used the source.");
  });

  it("does not turn a non-file URL into a citation link", () => {
    const events = messageEvents(
      'Answer. :codex-file-citation{path="https://example.com/x.pdf" purpose="source"}',
    );
    const report = events.find(
      (event) => event.type === "artifact" && event.kind === "report",
    ) as Extract<WorkRunEvent, { type: "artifact" }> | undefined;

    expect(report?.content).toBe("Answer.");
  });
});

describe("Codex subagent lifecycle projection", () => {
  function spawnComplete(
    mapper: ReturnType<typeof createHarness>["mapper"],
    overrides: Record<string, unknown> = {},
  ): WorkRunEvent[] {
    return mapper.mapNotification(
      "item/completed",
      {
        threadId: "thread-parent",
        item: {
          id: "item-spawn",
          type: "collabAgentToolCall",
          tool: "spawnAgent",
          status: "completed",
          receiverThreadIds: ["thread-sub"],
          prompt: "Audit the dependencies",
          ...overrides,
        },
      },
      "run-1",
    );
  }

  it("anchors a spawned agent and emits the invoked lifecycle event", () => {
    const { mapper, state } = createHarness();
    state.subAgents.set("thread-sub", {
      threadId: "thread-sub",
      nickname: "Ada",
      role: "worker",
    });

    const events = spawnComplete(mapper);

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "subagent",
        phase: "invoked",
        agentType: "Ada",
        agentId: "thread-sub",
        parentToolUseId: "item-spawn",
        prompt: "Audit the dependencies",
      }),
    );
    expect(state.subAgents.get("thread-sub")?.spawnItemId).toBe("item-spawn");
  });

  it.each([
    ["sendMessage", "sendCollabMessage"],
    ["followupTask", "followupCollabTask"],
    ["interruptAgent", "interruptCollabAgent"],
    ["listAgents", "listCollabAgents"],
  ])("maps the %s variant to %s", (tool, toolName) => {
    const { mapper } = createHarness();

    const events = mapper.mapNotification(
      "item/completed",
      {
        threadId: "thread-parent",
        item: {
          id: `item-${tool}`,
          type: "collabAgentToolCall",
          tool,
          status: "completed",
          receiverThreadIds: [],
        },
      },
      "run-1",
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "tool_call",
        toolName,
        metadata: expect.objectContaining({
          collabTool: tool,
          collabStatus: "completed",
        }),
      }),
    );
  });

  it("marks an interrupted collab call canceled without anchoring a spawn", () => {
    const { mapper, state } = createHarness();
    state.subAgents.set("thread-sub", {
      threadId: "thread-sub",
      nickname: "Ada",
    });

    mapper.mapNotification(
      "item/started",
      {
        threadId: "thread-parent",
        item: {
          id: "item-spawn",
          type: "collabAgentToolCall",
          tool: "spawnAgent",
          status: "inProgress",
          receiverThreadIds: ["thread-sub"],
        },
      },
      "run-1",
    );
    const events = mapper.mapNotification(
      "item/completed",
      {
        threadId: "thread-parent",
        item: {
          id: "item-spawn",
          type: "collabAgentToolCall",
          tool: "spawnAgent",
          status: "interrupted",
          receiverThreadIds: ["thread-sub"],
        },
      },
      "run-1",
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "tool_call",
        toolName: "spawnAgent",
        terminalStatus: "canceled",
        metadata: expect.objectContaining({ collabStatus: "interrupted" }),
      }),
    );
    expect(
      events.filter((event) => event.type === "subagent"),
    ).toHaveLength(0);
    expect(state.subAgents.get("thread-sub")?.spawnItemId).toBeUndefined();
  });

  it("maps a sub-thread tool item to a child tool call of the spawn", () => {
    const { mapper } = createHarness();
    spawnComplete(mapper);

    const events = mapper.mapNotification(
      "item/completed",
      {
        threadId: "thread-sub",
        item: {
          id: "item-cmd",
          type: "commandExecution",
          command: "ls -la",
          status: "completed",
          exitCode: 0,
        },
      },
      "run-1",
    );

    const child = events.find((event) => event.type === "tool_call");
    expect(child).toBeDefined();
    expect(child?.metadata).toMatchObject({
      parentToolUseId: "item-spawn",
      toolCallId: "thread-sub:item-cmd",
      isFromSubagent: true,
      subThreadId: "thread-sub",
    });
    // The heartbeat still shows background activity in the loader.
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "artifact",
        ephemeral: true,
        metadata: expect.objectContaining({ source: "codex_subagent_heartbeat" }),
      }),
    );
  });

  it("keeps non-tool sub-thread items out of the parent timeline", () => {
    const { mapper, state } = createHarness();
    spawnComplete(mapper);

    const events = mapper.mapNotification(
      "item/completed",
      {
        threadId: "thread-sub",
        item: { id: "item-msg", type: "agentMessage", text: "internal chatter" },
      },
      "run-1",
    );

    expect(events.filter((event) => event.type === "tool_call")).toHaveLength(0);
    expect(state.agentMessageBuffer).toBe("");
  });

  it("settles the agent once from terminal agentsStates snapshots", () => {
    const { mapper } = createHarness();
    spawnComplete(mapper);

    const waitComplete = () =>
      mapper.mapNotification(
        "item/completed",
        {
          threadId: "thread-parent",
          item: {
            id: "item-wait",
            type: "collabAgentToolCall",
            tool: "wait",
            status: "completed",
            receiverThreadIds: ["thread-sub"],
            agentsStates: {
              "thread-sub": { status: "completed", message: "All checks passed" },
            },
          },
        },
        "run-1",
      );

    const first = waitComplete();
    const second = waitComplete();

    expect(first).toContainEqual(
      expect.objectContaining({
        type: "subagent",
        phase: "completed",
        parentToolUseId: "item-spawn",
        result: "All checks passed",
      }),
    );
    expect(second.filter((event) => event.type === "subagent")).toHaveLength(0);
  });

  it("marks an errored agent failed with the state message", () => {
    const { mapper } = createHarness();
    spawnComplete(mapper);

    const events = mapper.mapNotification(
      "item/completed",
      {
        threadId: "thread-parent",
        item: {
          id: "item-close",
          type: "collabAgentToolCall",
          tool: "closeAgent",
          status: "completed",
          receiverThreadIds: ["thread-sub"],
          agentsStates: {
            "thread-sub": { status: "errored", message: "ran out of budget" },
          },
        },
      },
      "run-1",
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "subagent",
        phase: "failed",
        parentToolUseId: "item-spawn",
        error: "ran out of budget",
      }),
    );
  });
});

describe("Codex multi_agent v1 (subAgentActivity) projection", () => {
  it("retains the resolved model and effort from creation through completion", () => {
    const { mapper, state } = createHarness();
    const events = mapper.mapNotification("item/completed", { threadId: "thread-parent", item: {
      id: "configured-spawn", type: "subAgentActivity", kind: "started", agentThreadId: "thread-sub",
      agentPath: "/root/security_review", model: "gpt-6.1-sol", reasoningEffort: "ultra",
    } }, "run-1");
    expect(events).toContainEqual(expect.objectContaining({ type: "subagent", phase: "invoked",
      model: "gpt-6.1-sol", reasoningEffort: "ultra", agentPath: "/root/security_review" }));
    expect(state.subAgents.get("thread-sub")).toMatchObject({ model: "gpt-6.1-sol", reasoningEffort: "ultra" });
    const terminal = mapper.mapNotification("item/completed", { threadId: "thread-parent", item: {
      id: "finished", type: "subAgentActivity", kind: "completed", agentThreadId: "thread-sub",
    } }, "run-1");
    expect(terminal).toContainEqual(expect.objectContaining({ type: "subagent", phase: "completed",
      model: "gpt-6.1-sol", reasoningEffort: "ultra" }));
  });

  it("also preserves the collab runtime's model, effort and role", () => {
    const { mapper, state } = createHarness();
    state.subAgents.set("thread-sub", { threadId: "thread-sub", nickname: "review", role: "reviewer" });
    const events = mapper.mapNotification("item/completed", { threadId: "thread-parent", item: {
      id: "configured-collab", type: "collabAgentToolCall", tool: "spawnAgent", status: "completed",
      receiverThreadIds: ["thread-sub"], model: "gpt-6.1-sol", reasoningEffort: "FutureEffort", agentsStates: {},
    } }, "run-1");
    expect(events).toContainEqual(expect.objectContaining({ type: "subagent", phase: "invoked",
      role: "reviewer", model: "gpt-6.1-sol", reasoningEffort: "FutureEffort" }));
  });

  function startedActivity(
    mapper: ReturnType<typeof createHarness>["mapper"],
    id = "call_1",
    agentThreadId = "thread-sub",
  ): WorkRunEvent[] {
    return mapper.mapNotification(
      "item/completed",
      {
        threadId: "thread-parent",
        item: {
          id,
          type: "subAgentActivity",
          kind: "started",
          agentThreadId,
          agentPath: "/root/security_review",
        },
      },
      "run-1",
    );
  }

  it("synthesizes the spawn call and invoked lifecycle from a started marker", () => {
    const { mapper, state } = createHarness();

    const events = startedActivity(mapper);

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "tool_call",
        toolName: "spawnAgent",
        metadata: expect.objectContaining({ phase: "start", toolCallId: "call_1" }),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "tool_call",
        toolName: "spawnAgent",
        metadata: expect.objectContaining({ phase: "complete", toolCallId: "call_1" }),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "subagent",
        phase: "invoked",
        agentType: "security_review",
        agentId: "thread-sub",
        parentToolUseId: "call_1",
      }),
    );
    expect(state.subAgents.get("thread-sub")).toMatchObject({
      nickname: "security_review",
      spawnItemId: "call_1",
      settleOnTurnEnd: true,
    });
  });

  it("ignores a duplicate started marker for the same agent", () => {
    const { mapper } = createHarness();
    startedActivity(mapper);
    expect(startedActivity(mapper, "call_2")).toEqual([]);
  });

  it("persists sub-thread messages as artifacts anchored to the spawn", () => {
    const { mapper } = createHarness();
    startedActivity(mapper);

    const events = mapper.mapNotification(
      "item/completed",
      {
        threadId: "thread-sub",
        item: { id: "item-msg", type: "agentMessage", text: "Interim finding." },
      },
      "run-1",
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "artifact",
        kind: "report",
        content: "Interim finding.",
        metadata: expect.objectContaining({
          source: "codex_subagent_message",
          isFromSubagent: true,
          parentToolUseId: "call_1",
          subThreadId: "thread-sub",
        }),
      }),
    );
  });

  it("keeps async questions from a sub-thread in the subagent flow", () => {
    const { mapper } = createHarness();
    startedActivity(mapper);

    const events = mapper.mapNotification(
      "item/completed",
      {
        threadId: "thread-sub",
        item: {
          id: "item-question",
          type: "agentMessage",
          text: "I need one choice.",
          delivery: "async",
          questions: [{ title: "Which branch?", options: ["main", "release"] }],
        },
      },
      "run-1",
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "artifact",
        kind: "report",
        content: "**Which branch?**\n- main\n- release",
        metadata: expect.objectContaining({
          source: "codex_async_questions",
          isFromSubagent: true,
          parentToolUseId: "call_1",
          subThreadId: "thread-sub",
        }),
      }),
    );
  });

  it("carries the sub-thread's final message as the settle result", () => {
    const { mapper } = createHarness();
    startedActivity(mapper);

    mapper.mapNotification(
      "item/completed",
      {
        threadId: "thread-sub",
        item: {
          id: "item-msg",
          type: "agentMessage",
          text: "No security findings. Nothing actionable in the diff.",
        },
      },
      "run-1",
    );
    const events = mapper.mapNotification(
      "turn/completed",
      { threadId: "thread-sub", turn: { id: "turn-sub", status: "completed" } },
      "run-1",
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "subagent",
        phase: "completed",
        result: "No security findings. Nothing actionable in the diff.",
      }),
    );
  });

  it("settles an agent from an explicit completed activity exactly once", () => {
    const { mapper } = createHarness();
    startedActivity(mapper);

    mapper.mapNotification(
      "item/completed",
      {
        threadId: "thread-sub",
        item: {
          id: "item-msg",
          type: "agentMessage",
          text: "Security review complete.",
        },
      },
      "run-1",
    );
    const events = mapper.mapNotification(
      "item/completed",
      {
        threadId: "thread-parent",
        item: {
          id: "call-completed",
          type: "subAgentActivity",
          kind: "completed",
          agentThreadId: "thread-sub",
          agentPath: "/root/security_review",
        },
      },
      "run-1",
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "subagent",
        phase: "completed",
        agentId: "thread-sub",
        parentToolUseId: "call_1",
        result: "Security review complete.",
        metadata: expect.objectContaining({ activityKind: "completed" }),
      }),
    );

    const duplicate = mapper.mapNotification(
      "turn/completed",
      { threadId: "thread-sub", turn: { id: "turn-sub", status: "completed" } },
      "run-1",
    );
    expect(
      duplicate.filter((event) => event.type === "subagent"),
    ).toHaveLength(0);
  });

  it("settles a v1 agent when its own turn completes", () => {
    const { mapper } = createHarness();
    startedActivity(mapper);

    const events = mapper.mapNotification(
      "turn/completed",
      { threadId: "thread-sub", turn: { id: "turn-sub", status: "completed" } },
      "run-1",
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "subagent",
        phase: "completed",
        agentId: "thread-sub",
        parentToolUseId: "call_1",
      }),
    );
  });

  it("settles any still-open agents when the parent turn completes", () => {
    const { mapper } = createHarness();
    startedActivity(mapper);

    const events = mapper.mapNotification(
      "turn/completed",
      { threadId: "thread-parent", turn: { id: "turn-1", status: "completed" } },
      "run-1",
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "subagent",
        phase: "completed",
        agentId: "thread-sub",
        parentToolUseId: "call_1",
      }),
    );

    // Already settled — the next parent turn must not settle it again.
    const again = mapper.mapNotification(
      "turn/completed",
      { threadId: "thread-parent", turn: { id: "turn-2", status: "completed" } },
      "run-1",
    );
    expect(again.filter((event) => event.type === "subagent")).toHaveLength(0);
  });

  it("marks an interrupted agent stopped, not failed", () => {
    const { mapper } = createHarness();
    startedActivity(mapper);

    const events = mapper.mapNotification(
      "item/completed",
      {
        threadId: "thread-parent",
        item: {
          id: "call_9",
          type: "subAgentActivity",
          kind: "interrupted",
          agentThreadId: "thread-sub",
          agentPath: "/root/security_review",
        },
      },
      "run-1",
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "subagent",
        phase: "stopped",
        parentToolUseId: "call_1",
      }),
    );
  });

  it("routes a registered v1 sub-thread's tool items into the flow", () => {
    const { mapper } = createHarness();
    startedActivity(mapper);

    const events = mapper.mapNotification(
      "item/completed",
      {
        threadId: "thread-sub",
        item: {
          id: "item-cmd",
          type: "commandExecution",
          command: "npm audit",
          status: "completed",
          exitCode: 0,
        },
      },
      "run-1",
    );

    const child = events.find((event) => event.type === "tool_call");
    expect(child?.metadata).toMatchObject({
      parentToolUseId: "call_1",
      toolCallId: "thread-sub:item-cmd",
      isFromSubagent: true,
    });
  });
});

describe("Codex collab status normalization and sub-thread projection", () => {
  function spawnV1(mapper: ReturnType<typeof createHarness>["mapper"]) {
    mapper.mapNotification(
      "item/completed",
      {
        threadId: "thread-parent",
        item: {
          id: "call_1",
          type: "subAgentActivity",
          kind: "started",
          agentThreadId: "thread-sub",
          agentPath: "/root/security_review",
        },
      },
      "run-1",
    );
  }

  it.each([undefined, "agent"])(
    "resolves a Luna nickname over the pre-registered %s placeholder",
    async (placeholderNickname) => {
      const { mapper, state } = createHarness();
      state.subAgents.set("thread-sub", {
        threadId: "thread-sub",
        nickname: placeholderNickname,
        spawnItemId: "item-spawn",
        activeTurnId: "turn-sub",
        terminalEmitted: false,
      });
      const sendRequest = vi.fn().mockResolvedValue({
        thread: {
          id: "thread-sub",
          agentNickname: "Hegel",
          agentRole: null,
        },
      });

      await mapper.maybeResolveCollabSubAgents(
        { sendRequest } as any,
        {
          threadId: "thread-parent",
          item: {
            id: "item-spawn",
            type: "collabAgentToolCall",
            tool: "spawnAgent",
            status: "completed",
            receiverThreadIds: ["thread-sub"],
          },
        },
        "run-1",
      );

      expect(sendRequest).toHaveBeenCalledWith("thread/read", {
        threadId: "thread-sub",
        includeTurns: false,
      });
      expect(state.subAgents.get("thread-sub")).toMatchObject({
        threadId: "thread-sub",
        nickname: "Hegel",
        spawnItemId: "item-spawn",
        activeTurnId: "turn-sub",
        terminalEmitted: false,
      });
    },
  );

  it("settles a v2 interrupted agent as stopped, not completed", () => {
    const { mapper, state } = createHarness();
    state.subAgents.set("thread-sub", { threadId: "thread-sub", nickname: "Ada" });
    mapper.mapNotification(
      "item/completed",
      {
        threadId: "thread-parent",
        item: {
          id: "item-spawn",
          type: "collabAgentToolCall",
          tool: "spawnAgent",
          status: "completed",
          receiverThreadIds: ["thread-sub"],
        },
      },
      "run-1",
    );

    const events = mapper.mapNotification(
      "item/completed",
      {
        threadId: "thread-parent",
        item: {
          id: "item-wait",
          type: "collabAgentToolCall",
          tool: "wait",
          status: "completed",
          receiverThreadIds: ["thread-sub"],
          agentsStates: {
            "thread-sub": { status: "interrupted", message: null },
          },
        },
      },
      "run-1",
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "subagent",
        phase: "stopped",
        parentToolUseId: "item-spawn",
        metadata: expect.objectContaining({ collabStatus: "interrupted" }),
      }),
    );
    expect(
      events.filter((e) => e.type === "subagent" && e.phase === "completed"),
    ).toHaveLength(0);
  });

  it("keys sub-thread items by thread so parent buffers cannot collide", () => {
    const { mapper, state } = createHarness();
    spawnV1(mapper);

    // Parent buffers output for its own item "item-cmd".
    mapper.mapNotification(
      "item/updated",
      {
        threadId: "thread-parent",
        item: { id: "item-cmd", type: "commandExecution", command: "ls", aggregatedOutput: "PARENT-OUT" },
      },
      "run-1",
    );
    // Sub-thread reuses the same bare item id — must not touch parent's buffer.
    mapper.mapNotification(
      "item/updated",
      {
        threadId: "thread-sub",
        item: { id: "item-cmd", type: "commandExecution", command: "npm audit", aggregatedOutput: "CHILD-OUT" },
      },
      "run-1",
    );

    expect(state.commandOutputBuffers.get("item-cmd")).toBe("PARENT-OUT");
    expect(state.commandOutputBuffers.get("thread-sub:item-cmd")).toBe("CHILD-OUT");

    // Child completion with a sparse payload recovers output from its own buffer.
    const events = mapper.mapNotification(
      "item/completed",
      {
        threadId: "thread-sub",
        item: { id: "item-cmd", type: "commandExecution", command: "npm audit", status: "completed", exitCode: 0 },
      },
      "run-1",
    );
    const child = events.flatMap((e) => (e.type === "tool_call" ? [e] : []))[0];
    expect(child?.metadata).toMatchObject({
      toolCallId: "thread-sub:item-cmd",
      parentToolUseId: "call_1",
    });
    expect(JSON.stringify(child?.output)).toContain("CHILD-OUT");
    // Parent's buffer survived untouched.
    expect(state.commandOutputBuffers.get("item-cmd")).toBe("PARENT-OUT");
  });

  it("gives each file of a multi-file sub-thread fileChange its own id", () => {
    const { mapper } = createHarness();
    spawnV1(mapper);

    const events = mapper.mapNotification(
      "item/completed",
      {
        threadId: "thread-sub",
        item: {
          id: "item-fc",
          type: "fileChange",
          status: "completed",
          changes: [
            { path: "a.ts", kind: "update", patch: "--- a" },
            { path: "b.ts", kind: "add", patch: "--- b" },
          ],
        },
      },
      "run-1",
    );

    const completions = events.flatMap((e) =>
      e.type === "tool_call" && e.metadata?.phase === "complete" ? [e] : [],
    );
    expect(completions.map((e) => e.metadata?.toolCallId)).toEqual([
      "thread-sub:item-fc-a.ts",
      "thread-sub:item-fc-b.ts",
    ]);
    for (const completion of completions) {
      expect(completion.metadata).toMatchObject({
        parentToolUseId: "call_1",
        isFromSubagent: true,
      });
    }
  });
});

describe("Codex turn-status settlement", () => {
  function spawnV1(mapper: ReturnType<typeof createHarness>["mapper"]) {
    mapper.mapNotification(
      "item/completed",
      {
        threadId: "thread-parent",
        item: {
          id: "call_1",
          type: "subAgentActivity",
          kind: "started",
          agentThreadId: "thread-sub",
          agentPath: "/root/security_review",
        },
      },
      "run-1",
    );
  }

  it("settles a failed sub-thread turn as failed with the turn's error", () => {
    const { mapper } = createHarness();
    spawnV1(mapper);

    const events = mapper.mapNotification(
      "turn/completed",
      {
        threadId: "thread-sub",
        turn: { id: "turn-sub", status: "failed", error: { message: "model overloaded" } },
      },
      "run-1",
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "subagent",
        phase: "failed",
        parentToolUseId: "call_1",
        error: "model overloaded",
      }),
    );
  });

  it("settles an interrupted sub-thread turn as stopped, not completed", () => {
    const { mapper } = createHarness();
    spawnV1(mapper);

    const events = mapper.mapNotification(
      "turn/completed",
      { threadId: "thread-sub", turn: { id: "turn-sub", status: "interrupted" } },
      "run-1",
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "subagent",
        phase: "stopped",
        parentToolUseId: "call_1",
      }),
    );
    expect(
      events.filter((e) => e.type === "subagent" && e.phase === "completed"),
    ).toHaveLength(0);
  });

  it("settles agents cut short by a failed parent turn as stopped", () => {
    const { mapper } = createHarness();
    spawnV1(mapper);

    const events = mapper.mapNotification(
      "turn/completed",
      {
        threadId: "thread-parent",
        turn: { id: "turn-1", status: "failed", error: { message: "boom" } },
      },
      "run-1",
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "subagent",
        phase: "stopped",
        agentId: "thread-sub",
        parentToolUseId: "call_1",
      }),
    );
    expect(
      events.filter((e) => e.type === "subagent" && e.phase === "completed"),
    ).toHaveLength(0);
  });
});

describe("Codex existing-agent re-arm", () => {
  it.each(["resumeAgent", "followupTask"])(
    "%s flips a settled agent back to running and lets it settle again once",
    (reactivateTool) => {
      const { mapper, state } = createHarness();
      state.subAgents.set("thread-sub", {
        threadId: "thread-sub",
        nickname: "Ada",
      });

      const collab = (id: string, tool: string, agentStatus?: string) =>
        mapper.mapNotification(
          "item/completed",
          {
            threadId: "thread-parent",
            item: {
              id,
              type: "collabAgentToolCall",
              tool,
              status: "completed",
              receiverThreadIds: ["thread-sub"],
              ...(agentStatus
                ? {
                    agentsStates: {
                      "thread-sub": { status: agentStatus, message: null },
                    },
                  }
                : {}),
            },
          },
          "run-1",
        );

      collab("item-spawn", "spawnAgent");
      collab("item-close", "closeAgent", "shutdown"); // settled as completed
      expect(state.subAgents.get("thread-sub")?.terminalPhase).toBe("completed");

      const resumed = collab("item-reactivate", reactivateTool);
      expect(resumed).toContainEqual(
        expect.objectContaining({
          type: "subagent",
          phase: "running",
          // Re-armed on the ORIGINAL anchor, not the resume call.
          parentToolUseId: "item-spawn",
        }),
      );
      expect(state.subAgents.get("thread-sub")?.terminalEmitted).toBe(false);
      expect(state.subAgents.get("thread-sub")?.terminalPhase).toBeUndefined();

      const settledAgain = collab("item-close-2", "closeAgent", "completed");
      expect(settledAgain).toContainEqual(
        expect.objectContaining({
          type: "subagent",
          phase: "completed",
          parentToolUseId: "item-spawn",
        }),
      );
    },
  );
});

// Drift guard: every type in the sub-thread allowlist must have a
// mapThreadItem case that actually yields a child tool_call — adding a type
// to the set without a mapper case (or removing a case the set relies on)
// breaks here instead of silently dropping subagent activity.
describe("SUB_THREAD_TOOL_ITEM_TYPES ↔ mapThreadItem drift", () => {
  const PAYLOADS: Record<string, Record<string, unknown>> = {
    commandexecution: { command: "ls -la", status: "completed", exitCode: 0 },
    fileread: { path: "a.ts", status: "completed" },
    filechange: {
      status: "completed",
      changes: [{ path: "a.ts", kind: "update", patch: "--- d" }],
    },
    mcptoolcall: { server: "srv", tool: "doThing", arguments: {}, status: "completed" },
    websearch: { query: "docs" },
    dynamictoolcall: { tool: "MyTool", arguments: {}, status: "completed" },
  };

  it.each([...SUB_THREAD_TOOL_ITEM_TYPES])(
    "%s routes to a child tool_call",
    (itemType) => {
      const payload = PAYLOADS[itemType.toLowerCase().replace(/_/g, "")];
      expect(payload, `add a payload for ${itemType}`).toBeDefined();

      const { mapper } = createHarness();
      mapper.mapNotification(
        "item/completed",
        {
          threadId: "thread-parent",
          item: {
            id: "call_1",
            type: "subAgentActivity",
            kind: "started",
            agentThreadId: "thread-sub",
            agentPath: "/root/reviewer",
          },
        },
        "run-1",
      );

      const events = mapper.mapNotification(
        "item/completed",
        {
          threadId: "thread-sub",
          item: { id: "item-x", type: itemType, ...payload },
        },
        "run-1",
      );

      const children = events.filter(
        (e) =>
          e.type === "tool_call" &&
          e.metadata?.parentToolUseId === "call_1" &&
          e.metadata?.isFromSubagent === true,
      );
      expect(children.length).toBeGreaterThan(0);
    },
  );
});
