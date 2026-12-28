import { describe, it, expect } from "vitest";
import { PROVIDER_IDS } from "@mains/contracts/provider-ids";
import type { MainsToolContext } from "./mains-tools.core";
import {
  MAINS_TOOLS,
  toClaudeTools,
  toMcpToolDefs,
  toCodexDynamicTools,
  toJsonSchema,
  dispatchMainsTool,
} from "./mains-tools.registry";
import { RegisterDeliverableSchema } from "./mains-tools.schemas";

const CTX: MainsToolContext = {
  workspaceId: "ws_1",
  rootPath: "/tmp/repo",
  runId: "run_1",
};

/** Tools the registry marks available to a given provider. */
function expectedFor(provider: string): string[] {
  return MAINS_TOOLS.filter((t) => !t.scope && !t.assistantOnly && (!t.modes || t.modes.includes("developer")) && t.providers.includes(provider as any))
    .map((t) => t.name)
    .sort();
}

describe("mains tool registry — per-provider consistency", () => {
  it("Claude renderer emits exactly the tools available to Claude", () => {
    const names = toClaudeTools(CTX).map((t) => t.name).sort();
    expect(names).toEqual(expectedFor(PROVIDER_IDS.claude));
  });

  it("Cursor MCP defs emit exactly Cursor's tools", () => {
    const names = toMcpToolDefs().map((t) => t.name).sort();
    expect(names).toEqual(expectedFor(PROVIDER_IDS.cursor));
  });

  it("Codex dynamic tools emit exactly Codex's tools", () => {
    const names = toCodexDynamicTools().map((t) => t.name).sort();
    expect(names).toEqual(expectedFor(PROVIDER_IDS.codex));
  });
});

describe("mains tool registry — availability matrix", () => {
  it("exposes coordination tools only to a Codex voice bridge, in every mode", () => {
    const names = ["StartVoiceTask", "ListVoiceTasks", "ReadVoiceTask", "WaitVoiceTask", "SendVoiceTaskMessage", "StopVoiceTask", "EndVoiceChat"];
    for (const mode of ["developer", "work", "chat"] as const) {
      expect(toMcpToolDefs(mode, PROVIDER_IDS.codex, "voice").map((tool) => tool.name)).toEqual(names);
      expect(toCodexDynamicTools(mode).some((tool) => "name" in tool && names.includes(tool.name))).toBe(false);
      expect(toMcpToolDefs(mode).some((tool) => names.includes(tool.name))).toBe(false);
    }
  });

  it("rejects coordination without an active capability and validates tool input", async () => {
    await expect(dispatchMainsTool("StartVoiceTask", { taskKey: "task", title: "Work", prompt: "Do work" }, CTX)).rejects.toThrow("outside the active voice");
    const start = async () => { throw new Error("should not dispatch invalid input"); };
    await expect(dispatchMainsTool("StartVoiceTask", { taskKey: "../bad", title: "", prompt: "" }, { ...CTX, voiceTools: { start } as never })).rejects.toThrow();
  });
  it("does not expose or dispatch the retired CheckPackage tool", async () => {
    expect(MAINS_TOOLS.some((tool) => tool.name === "CheckPackage")).toBe(false);
    await expect(dispatchMainsTool("CheckPackage", { packages: [{ name: "react" }] }, CTX)).resolves.toMatchObject({
      isError: true,
      content: [{ text: "Unknown tool: CheckPackage" }],
    });
  });

  it.each(["SaveReview", "SaveFinding", "SaveFindings"])("retires %s", async (name) => {
    expect(MAINS_TOOLS.some((tool) => tool.name === name)).toBe(false);
    await expect(dispatchMainsTool(name, {}, CTX)).resolves.toMatchObject({
      isError: true,
      content: [{ text: `Unknown tool: ${name}` }],
    });
  });
});

describe("mains tool registry — JSON Schema rendering", () => {
  it("preserves required fields and strips schema metadata", () => {
    const schema = toJsonSchema(RegisterDeliverableSchema);
    expect(schema).toMatchObject({ required: ["path"] });
    expect(schema.$schema).toBeUndefined();
    expect(schema.additionalProperties).toBeUndefined();
  });
});

describe("mains tool registry — dispatch", () => {
  it("returns an error result for an unknown tool", async () => {
    const result = await dispatchMainsTool("NoSuchTool", {}, CTX);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("Unknown tool");
  });

  it("every registry tool resolves to a handler (no missing dispatch)", () => {
    for (const tool of MAINS_TOOLS) {
      expect(typeof tool.handler).toBe("function");
    }
  });
});

describe("mains tool registry — argument validation", () => {
  it("treats missing args as an empty object for zero-arg tools", async () => {
    await expect(dispatchMainsTool("ListVoiceTasks", undefined as never, CTX)).rejects.toThrow("outside the active voice");
  });
});

describe("mains tool registry — mode dimension", () => {
  it("defaults to developer: mode-less renderer calls match today's sets", () => {
    expect(toClaudeTools(CTX).map((t) => t.name).sort()).toEqual(
      toClaudeTools(CTX, "developer").map((t) => t.name).sort(),
    );
    expect(toCodexDynamicTools().map((t) => t.name).sort()).toEqual(
      toCodexDynamicTools("developer").map((t) => t.name).sort(),
    );
  });

  it("work exposes app registration and Atlas Page tools to Work-capable providers", () => {
    const tools = ["RegisterDeliverable", "ReadChat", "RegisterApp", "AtlasReadPage", "AtlasCreatePage", "AtlasUpdatePage", "AtlasListCovers"];
    expect(toClaudeTools(CTX, "work").map((tool) => tool.name)).toEqual(tools);
    expect(toMcpToolDefs("work")).toHaveLength(0);
    expect(toCodexDynamicTools("work").map((tool) => tool.name)).toEqual(tools);
  });

  it("chat exposes only the read-only chat and Atlas tools", () => {
    expect(toClaudeTools(CTX, "chat").map((tool) => tool.name)).toEqual(["ReadChat", "AtlasReadPage"]);
    expect(toMcpToolDefs("chat")).toHaveLength(0);
    expect(toCodexDynamicTools("chat").map((tool) => tool.name)).toEqual(["ReadChat", "AtlasReadPage"]);
  });

  it("gives every agent ReadChat and workspace setup in Code", () => {
    for (const provider of Object.values(PROVIDER_IDS)) {
      const names = provider === PROVIDER_IDS.claude ? toClaudeTools(CTX).map((tool) => tool.name)
        : provider === PROVIDER_IDS.codex ? toCodexDynamicTools().map((tool) => tool.name)
          : toMcpToolDefs("developer", provider).map((tool) => tool.name);
      expect(names).toContain("ReadChat");
      expect(names).toContain("WaitForWorkspaceSetup");
    }
  });

  it("does not allow the model to select another workspace for setup", async () => {
    await expect(dispatchMainsTool("WaitForWorkspaceSetup", { workspaceId: "ws_2" }, CTX)).rejects.toThrow("Invalid arguments");
    await expect(dispatchMainsTool("WaitForWorkspaceSetup", {}, { ...CTX, workspaceId: null })).rejects.toThrow("Code workspace");
  });

  it("every tool's modes list (when present) only names known modes", () => {
    for (const tool of MAINS_TOOLS) {
      for (const mode of tool.modes ?? []) {
        expect(["developer", "work", "chat"]).toContain(mode);
      }
    }
  });
});


describe("assistant tool scope", () => {
  it("exposes blocking questions only in Work/Developer assistant conversations", () => {
    for (const mode of ["developer", "work", "chat"] as const) {
      for (const assistant of [false, true]) {
        const expected = assistant && mode !== "chat";
        expect(toCodexDynamicTools(mode, assistant).some(tool => tool.name === "AskAssistantQuestion")).toBe(expected);
        expect(toClaudeTools(CTX, mode, assistant).some(tool => tool.name === "AskAssistantQuestion")).toBe(expected);
      }
    }
  });
  it("exposes routine management to Work/Developer assistants on both supported providers", () => {
    const names = ["ListAssistantRoutines", "ReadAssistantRoutine", "CreateAssistantRoutine", "UpdateAssistantRoutine", "DeleteAssistantRoutine"];
    for (const mode of ["developer", "work"] as const) {
      expect(toCodexDynamicTools(mode, true).map(tool => tool.name)).toEqual(expect.arrayContaining(names));
      expect(toClaudeTools(CTX, mode, true).map(tool => tool.name)).toEqual(expect.arrayContaining(names));
      for (const name of names) {
        expect(toCodexDynamicTools(mode).map(tool => tool.name)).not.toContain(name);
        expect(toClaudeTools(CTX, mode).map(tool => tool.name)).not.toContain(name);
      }
    }
    for (const name of names) expect(toCodexDynamicTools("chat", true).map(tool => tool.name)).not.toContain(name);
  });
  it("exposes task tools in ordinary Code and keeps private tools in assistant conversations", () => {
    for (const mode of ["developer", "work"] as const) {
      expect(toCodexDynamicTools(mode, true).some(t => "name" in t && t.name === "AssignAssistantTask")).toBe(true);
      expect(toClaudeTools(CTX, mode, true).some(t => t.name === "SaveAssistantMemory")).toBe(true);
      expect(toCodexDynamicTools(mode).some(t => "name" in t && t.name === "AssignAssistantTask")).toBe(mode === "developer");
      expect(toClaudeTools(CTX, mode).some(t => t.name === "SaveAssistantMemory")).toBe(false);
    }
    expect(toCodexDynamicTools("chat", true).some(t => "name" in t && t.name === "AssignAssistantTask")).toBe(false);
  });
});
