// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolApprovalRequest } from "../../hooks/use-tool-approval";

vi.mock("../../hooks", () => ({
  usePluginLogoMap: () => new Map(), renderPluginIcon: () => null, normalizeSlug: (value: string) => value,
}));
vi.mock("./_shared", () => ({
  ToolDiffBody: ({ patch }: { patch: string }) => <pre data-testid="approval-diff">{patch}</pre>,
}));
import { ToolApprovalDialog } from "./tool-approval-dialog";

const schema = {
  type: "object",
  properties: {
    calendar: { type: "string", title: "Calendar", oneOf: [{ const: "work", title: "Work calendar" }, { const: "home", title: "Home calendar" }], default: "work" },
    seats: { type: "integer", title: "Seats", minimum: 1, maximum: 5, default: 2 },
    notify: { type: "boolean", title: "Notify", default: true },
    people: { type: "array", title: "People", items: { anyOf: [{ const: "okan", title: "Okan" }, { const: "alex", title: "Alex" }] }, minItems: 1, maxItems: 2, default: ["okan"] },
  },
  required: ["calendar", "seats", "people"],
};

function request(requestedSchema: Record<string, unknown> = schema, requestId = "form-1"): ToolApprovalRequest {
  return {
    requestId, runId: "run-1", toolName: "Calendar", serverName: "Calendar", kind: "elicitation",
    elicitationMode: "form", question: "Choose the event details.", requestedSchema, timestamp: 1,
  };
}

afterEach(cleanup);

describe("Codex revised file approvals", () => {
  it("shows the latest multi-file patches under the revised approval identity", async () => {
    const onRespond = vi.fn();
    const original: ToolApprovalRequest = { requestId: "patch", approvalToken: "old", runId: "run", kind: "tool_approval", toolName: "Edit", timestamp: 1,
      toolInput: { file_path: "one.ts", diff: "@@ -1 +1 @@\n-old\n+original" } };
    const view = render(<ToolApprovalDialog request={original} onRespond={onRespond} variant="codex" />);
    expect(screen.getByTestId("approval-diff").textContent).toContain("original");
    view.rerender(<ToolApprovalDialog request={{ ...original, approvalToken: "new", toolName: "FileChange", toolInput: { changes: [
      { path: "one.ts", kind: "update", diff: "@@ -1 +1 @@\n-old\n+revised" },
      { path: "two.ts", kind: "add", diff: "@@ -0,0 +1 @@\n+new file" },
    ] } }} onRespond={onRespond} variant="codex" />);
    expect(screen.getAllByTestId("approval-diff")).toHaveLength(2);
    expect(screen.getAllByTestId("approval-diff").map((node) => node.textContent).join(" ")).toContain("revised");
    expect(screen.queryByText(/original/)).toBeNull();
    await userEvent.setup().click(screen.getByRole("button", { name: "Allow" }));
    expect(onRespond).toHaveBeenCalledExactlyOnceWith("patch", true, undefined);
  });
});

describe("Tool approval presentation", () => {
  function toolRequest(overrides: Partial<ToolApprovalRequest> = {}): ToolApprovalRequest {
    return { requestId: "tool-1", runId: "run-1", kind: "tool_approval", toolName: "Edit", timestamp: 1, ...overrides };
  }

  it("renders a native file permission as a file and diff with a clear question and intention", () => {
    render(<ToolApprovalDialog request={toolRequest({ question: "Allow editing this file?", description: "Update file",
      toolInput: { file_path: "/workspace/components/hero-section.tsx", diff: "--- a/hero-section.tsx\n+++ b/hero-section.tsx\n@@ -1,1 +1,1 @@\n-old\n+new" } })}
      onRespond={vi.fn()} variant="cursor" />);
    expect(screen.getByText("Edit")).toBeTruthy();
    expect(screen.getByText("Allow editing this file?")).toBeTruthy();
    expect(screen.getByText("Update file")).toBeTruthy();
    expect(screen.getByText("hero-section.tsx")).toBeTruthy();
    expect(screen.getByTestId("approval-diff").textContent).toContain("-old\n+new");
    expect(screen.queryByText("Kind")).toBeNull();
    expect(screen.queryByText("Tool Call Id")).toBeNull();
    expect(screen.getByRole("button", { name: "Allow" })).toBeTruthy();
  });

  it("recognizes a legacy bracketed permission name without cutting it at the colon", () => {
    render(<ToolApprovalDialog request={toolRequest({ toolName: "[permission:write]", toolInput: { kind: "write", toolCallId: "internal",
      intention: "Update file", fileName: "/workspace/hero-section.tsx", diff: "@@ -1,1 +1,1 @@\n-old\n+new" } })} onRespond={vi.fn()} variant="cursor" />);
    expect(screen.getByText("Edit")).toBeTruthy();
    expect(screen.getByText("Allow Edit?")).toBeTruthy();
    expect(screen.getByTestId("approval-diff")).toBeTruthy();
    expect(screen.queryByText("internal")).toBeNull();
    expect(screen.queryByText("Tool Call Id")).toBeNull();
  });

  it("shows a skill name directly without a JSON dump and preserves the approval decision", async () => {
    const onRespond = vi.fn();
    render(<ToolApprovalDialog request={toolRequest({ toolName: "skill", toolInput: { skill: "frontend-design" } })} onRespond={onRespond} variant="cursor" />);
    expect(screen.getByText("frontend-design")).toBeTruthy();
    expect(screen.queryByText(/"skill"/)).toBeNull();
    await userEvent.setup().click(screen.getByRole("button", { name: "Allow" }));
    expect(onRespond).toHaveBeenCalledExactlyOnceWith("tool-1", true, undefined);
  });

  it.each(["websearch", "web_search", "WebSearch"])("shows the query for %s without a JSON dump", (toolName) => {
    const query = "Cursor TypeScript SDK official agent SDK cursor-agent ACP TypeScript SDK npm 2026";
    render(<ToolApprovalDialog request={toolRequest({ toolName, toolInput: { args: JSON.stringify({ query }) } })}
      onRespond={vi.fn()} variant="cursor" />);
    expect(screen.getByText("Search query")).toBeTruthy();
    expect(screen.getByText(query)).toBeTruthy();
    expect(screen.queryByText(/"query"/)).toBeNull();
  });

  it("keeps the complete search query and site filters readable", () => {
    const query = `${"official agent SDK documentation ".repeat(12)}permissions and streaming`;
    render(<ToolApprovalDialog request={toolRequest({ toolName: "WebSearch", toolInput: {
      query, allowed_domains: ["docs.github.com", "github.com"], blocked_domains: ["example.com"],
    } })} onRespond={vi.fn()} variant="claude" />);
    expect(screen.getByText(query)).toBeTruthy();
    expect(screen.getByText("Only these sites")).toBeTruthy();
    expect(screen.getByText("docs.github.com")).toBeTruthy();
    expect(screen.getByText("github.com")).toBeTruthy();
    expect(screen.getByText("Excluded sites")).toBeTruthy();
    expect(screen.getByText("example.com")).toBeTruthy();
  });

  it("renders the complete command with its directory and keeps warnings visible", () => {
    render(<ToolApprovalDialog request={toolRequest({ toolName: "Bash", question: "Allow running this command?",
      description: "Needs network access", toolInput: { command: "cd src && npm test > results.txt", cwd: "/workspace" } })} onRespond={vi.fn()} variant="cursor" />);
    expect(screen.getByText("cd src && npm test > results.txt")).toBeTruthy();
    expect(screen.getByText("/workspace")).toBeTruthy();
    expect(screen.getByText("Needs network access")).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it.each([false, true])("opts in to remembering a Grok command only when the box is checked (%s)", async (remember) => {
    const user = userEvent.setup();
    const onRespond = vi.fn();
    render(<ToolApprovalDialog request={toolRequest({ toolName: "Bash", sessionApprovalScope: "command",
      toolInput: { command: "pnpm lint", cwd: "/workspace" } })} onRespond={onRespond} variant="cursor" />);
    const checkbox = screen.getByRole("checkbox", { name: "Allow this command in this chat" });
    expect((checkbox as HTMLInputElement).checked).toBe(false);
    if (remember) await user.click(checkbox);
    await user.click(screen.getByRole("button", { name: "Allow" }));
    expect(onRespond).toHaveBeenCalledExactlyOnceWith("tool-1", true, remember ? "acceptForSession" : undefined);
  });

  it("shows an actual MCP action title, owning server and input values", () => {
    render(<ToolApprovalDialog request={toolRequest({ toolName: "mcp__calendar__create_event", header: "Create calendar event",
      question: "Allow Create calendar event?", description: "MCP server: calendar", toolInput: { title: "Team sync" } })} onRespond={vi.fn()} variant="cursor" />);
    expect(screen.getByText("Create calendar event")).toBeTruthy();
    expect(screen.getByText("MCP server: calendar")).toBeTruthy();
    expect(screen.getByText("Team sync")).toBeTruthy();
  });

  it("shows MCP message and URL inputs without confusing them with the approval question", () => {
    render(<ToolApprovalDialog request={toolRequest({ toolName: "mcp__calendar__send_invite", question: "Allow sending this invite?",
      toolInput: { _meta: { tool_params_display: [{ display_name: "Message", value: "Meeting invite" },
        { display_name: "Url", value: "https://calendar.test" }] } } })} onRespond={vi.fn()} variant="cursor" />);
    expect(screen.getByText("Allow sending this invite?")).toBeTruthy();
    expect(screen.getByText("Meeting invite")).toBeTruthy();
    expect(screen.getByText("https://calendar.test")).toBeTruthy();
  });
});

describe("permission prompt restrictions", () => {
  const toolRequest = (overrides: Partial<ToolApprovalRequest> = {}): ToolApprovalRequest => ({
    requestId: "restricted-1", runId: "run-1", kind: "tool_approval",
    toolName: "mcp__calendar__create_event", timestamp: 1, ...overrides,
  });

  it("shows the unchecked tool and arguments, and offers only an explicit one-time grant", async () => {
    const onRespond = vi.fn();
    render(<ToolApprovalDialog request={toolRequest({ autoModeUnchecked: true, defaultToNo: true, suppressAlwaysAllowRule: true,
      toolInput: { message: "Team sync", url: "https://example.com/event", _meta: { riskLevel: "low", tool_params: { label: "Event" } } },
    })} onRespond={onRespond} variant="claude" />);
    expect(screen.getByText("Manual review")).toBeTruthy();
    expect(screen.getByText("mcp__calendar__create_event")).toBeTruthy();
    expect(screen.getByText(/Auto mode couldn’t check/)).toBeTruthy();
    expect(screen.getByText("Team sync")).toBeTruthy();
    expect(screen.getByText("https://example.com/event")).toBeTruthy();
    expect(screen.queryByText("low risk")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Deny" }));
    await userEvent.setup().click(screen.getByRole("button", { name: "Allow once" }));
    expect(onRespond).toHaveBeenCalledExactlyOnceWith("restricted-1", true, undefined);
  });

  it("starts defaultToNo on Cancel so a stray Enter cannot allow the call", async () => {
    const onRespond = vi.fn();
    render(<ToolApprovalDialog request={toolRequest({ defaultToNo: true })} onRespond={onRespond} variant="claude" />);

    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));
    await userEvent.setup().keyboard("{Enter}");
    expect(onRespond).toHaveBeenCalledExactlyOnceWith("restricted-1", false);
  });

  it("discards a selected run grant when the request becomes approval-once only", async () => {
    const user = userEvent.setup();
    const onRespond = vi.fn();
    const { rerender } = render(<ToolApprovalDialog request={toolRequest()} onRespond={onRespond} variant="codex" />);
    await user.click(screen.getByRole("checkbox"));

    rerender(<ToolApprovalDialog request={toolRequest({ suppressAlwaysAllowRule: true })} onRespond={onRespond} variant="codex" />);
    expect(screen.queryByRole("checkbox")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Allow" }));
    expect(onRespond).toHaveBeenCalledExactlyOnceWith("restricted-1", true, undefined);
  });

  it("keeps a defaultToNo question from submitting through the input's Enter shortcut", async () => {
    const user = userEvent.setup();
    const onRespond = vi.fn();
    render(<ToolApprovalDialog request={toolRequest({ kind: "ask_user", question: "Which account?", defaultToNo: true })}
      onRespond={onRespond} variant="claude" />);

    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Dismiss" }));
    await user.type(screen.getByRole("textbox", { name: "Custom answer" }), "work{Enter}");
    expect(onRespond).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Submit" }));
    expect(onRespond).toHaveBeenCalledExactlyOnceWith("restricted-1", true, "work");
  });

  it("sends a single choice immediately and closes a Codex question without an answer", async () => {
    const user = userEvent.setup();
    const onRespond = vi.fn();
    render(<ToolApprovalDialog request={toolRequest({ kind: "ask_user", question: "Which account?",
      options: [{ label: "Work", description: "The team account" }, { label: "Personal" }] })}
      onRespond={onRespond} variant="codex" />);

    expect(screen.getByRole("button", { name: "Work The team account" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(onRespond).toHaveBeenCalledExactlyOnceWith("restricted-1", false);
    onRespond.mockClear();
    await user.click(screen.getByRole("button", { name: "Personal" }));
    expect(onRespond).toHaveBeenCalledExactlyOnceWith("restricted-1", true, "Personal");
  });

  it("keeps a multi-select choice unsent until Submit", async () => {
    const user = userEvent.setup();
    const onRespond = vi.fn();
    render(<ToolApprovalDialog request={toolRequest({ kind: "ask_user", question: "Which accounts?", multiSelect: true,
      options: [{ label: "Work" }, { label: "Personal" }] })} onRespond={onRespond} variant="codex" />);

    await user.click(screen.getByRole("button", { name: "Work" }));
    expect(onRespond).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Work" }).getAttribute("aria-pressed")).toBe("true");
    await user.click(screen.getByRole("button", { name: "Skip" }));
    expect(onRespond).toHaveBeenCalledExactlyOnceWith("restricted-1", false);
  });

  it("skips a Cursor question without cancelling it", async () => {
    const onRespond = vi.fn();
    render(<ToolApprovalDialog request={toolRequest({ kind: "ask_user", question: "Which account?",
      options: [{ label: "Work" }] })} onRespond={onRespond} variant="cursor" />);

    expect(screen.queryByRole("textbox", { name: "Custom answer" })).toBeNull();
    await userEvent.setup().click(screen.getByRole("button", { name: "Skip" }));
    expect(onRespond).toHaveBeenCalledExactlyOnceWith("restricted-1", true);
  });

  it("submits Grok selections and a custom answer separately through the existing form", async () => {
    const user = userEvent.setup();
    const onRespond = vi.fn();
    render(<ToolApprovalDialog request={toolRequest({ kind: "ask_user", question: "Which checks?", questionAnswerFormat: "structured", multiSelect: true,
      options: [{ label: "Read, parse" }, { label: "Render" }] })} onRespond={onRespond} variant="cursor" />);

    await user.click(screen.getByRole("button", { name: "Read, parse" }));
    await user.click(screen.getByRole("button", { name: "Render" }));
    await user.type(screen.getByRole("textbox", { name: "Custom answer" }), "Use the sample, too.");
    expect(onRespond).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Submit" }));
    expect(onRespond).toHaveBeenCalledExactlyOnceWith("restricted-1", true, JSON.stringify({
      type: "mains/question-answer", selectedOptions: ["Read, parse", "Render"], customAnswer: "Use the sample, too.",
    }));
  });

  it("distinguishes skipping a Grok question from closing the interview", async () => {
    const user = userEvent.setup();
    const onRespond = vi.fn();
    render(<ToolApprovalDialog request={toolRequest({ kind: "ask_user", question: "Which account?", questionAnswerFormat: "structured" })}
      onRespond={onRespond} variant="cursor" />);

    await user.click(screen.getByRole("button", { name: "Skip" }));
    expect(onRespond).toHaveBeenCalledExactlyOnceWith("restricted-1", true);
    onRespond.mockClear();
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(onRespond).toHaveBeenCalledExactlyOnceWith("restricted-1", false);
  });

  it("closes a permission the same way Cancel does", async () => {
    const onRespond = vi.fn();
    render(<ToolApprovalDialog request={toolRequest()} onRespond={onRespond} variant="claude" />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Close" }));
    expect(onRespond).toHaveBeenCalledExactlyOnceWith("restricted-1", false);
  });
});

describe("MCP form approval dialog", () => {
  beforeEach(() => { Element.prototype.scrollIntoView = vi.fn(); });

  it("fills defaults, shows titled choices and sends typed values with a multiple selection", async () => {
    const user = userEvent.setup();
    const onRespond = vi.fn();
    render(<ToolApprovalDialog request={request()} onRespond={onRespond} variant="codex" />);
    const calendar = screen.getByRole("button", { name: "Calendar" });
    expect(calendar.textContent).toBe("Work calendar");
    expect((screen.getByRole("spinbutton", { name: "Seats" }) as HTMLInputElement).value).toBe("2");
    expect((screen.getByRole("checkbox", { name: "Okan" }) as HTMLInputElement).checked).toBe(true);
    await user.click(calendar);
    await user.click(screen.getByRole("option", { name: "Home calendar" }));
    expect(calendar.textContent).toBe("Home calendar");
    await user.click(screen.getByRole("checkbox", { name: "Notify" }));
    await user.click(screen.getByRole("checkbox", { name: "Alex" }));
    await user.click(screen.getByRole("button", { name: "Submit" }));
    expect(onRespond).toHaveBeenCalledExactlyOnceWith("form-1", true, JSON.stringify({ calendar: "home", seats: 2, notify: false, people: ["okan", "alex"] }));
  });

  it("omits an optional choice after clearing its default in the shared menu", async () => {
    const user = userEvent.setup();
    const onRespond = vi.fn();
    render(<ToolApprovalDialog request={request({ properties: { calendar: schema.properties.calendar } })} onRespond={onRespond} />);
    const calendar = screen.getByRole("button", { name: "Calendar" });
    await user.click(calendar);
    await user.click(screen.getByRole("option", { name: "Clear selection" }));
    expect(calendar.textContent).toBe("Select…");
    expect(onRespond).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Submit" }));
    expect(onRespond).toHaveBeenCalledExactlyOnceWith("form-1", true, "{}");
  });

  it("keeps the form open and names a constraint error until the value is corrected", async () => {
    const user = userEvent.setup();
    const onRespond = vi.fn();
    render(<ToolApprovalDialog request={request()} onRespond={onRespond} />);
    const seats = screen.getByRole("spinbutton", { name: "Seats" });
    await user.clear(seats);
    await user.type(seats, "1.5");
    await user.click(screen.getByRole("button", { name: "Submit" }));
    expect(screen.getByRole("alert").textContent).toBe("Enter a whole number.");
    expect(seats.getAttribute("aria-invalid")).toBe("true");
    expect(onRespond).not.toHaveBeenCalled();
    await user.clear(seats);
    await user.type(seats, "3");
    await user.click(screen.getByRole("button", { name: "Submit" }));
    expect(onRespond).toHaveBeenCalledOnce();
  });

  it("requires text and lets the user correct it before submission", async () => {
    const user = userEvent.setup();
    const onRespond = vi.fn();
    render(<ToolApprovalDialog request={request({ properties: { title: { type: "string", title: "Title" } }, required: ["title"] })} onRespond={onRespond} />);
    await user.click(screen.getByRole("button", { name: "Submit" }));
    expect(screen.getByRole("alert").textContent).toBe("This field is required.");
    expect(onRespond).not.toHaveBeenCalled();
    await user.type(screen.getByRole("textbox", { name: "Title" }), "Team sync");
    await user.click(screen.getByRole("button", { name: "Submit" }));
    expect(onRespond).toHaveBeenCalledExactlyOnceWith("form-1", true, '{"title":"Team sync"}');
  });

  it.each(["Decline", "Cancel"])("sends the user's %s decision without form content", async (button) => {
    const onRespond = vi.fn();
    render(<ToolApprovalDialog request={request()} onRespond={onRespond} />);
    await userEvent.setup().click(screen.getByRole("button", { name: button }));
    expect(onRespond.mock.calls).toEqual([button === "Cancel" ? ["form-1", false, "cancel"] : ["form-1", false]]);
  });

  it("blocks unsupported fields instead of submitting a deceptively empty answer", () => {
    const onRespond = vi.fn();
    render(<ToolApprovalDialog request={request({ properties: { settings: { type: "object", title: "Settings" } }, required: ["settings"] })} onRespond={onRespond} />);
    expect(screen.getByRole("alert").textContent).toContain("Settings");
    expect((screen.getByRole("button", { name: "Submit" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(false);
    expect(onRespond).not.toHaveBeenCalled();
  });

  it("starts a subsequent request with its own defaults and no previous field state", async () => {
    const user = userEvent.setup();
    const onRespond = vi.fn();
    const { rerender } = render(<ToolApprovalDialog request={request()} onRespond={onRespond} />);
    await user.click(screen.getByRole("button", { name: "Calendar" }));
    await user.click(screen.getByRole("option", { name: "Home calendar" }));
    await user.clear(screen.getByRole("spinbutton", { name: "Seats" }));
    await user.click(screen.getByRole("button", { name: "Submit" }));
    expect(screen.getByRole("alert")).toBeTruthy();
    rerender(<ToolApprovalDialog request={request(schema, "form-2")} onRespond={onRespond} />);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Calendar" }).textContent).toBe("Work calendar");
    await user.click(screen.getByRole("button", { name: "Submit" }));
    expect(onRespond).toHaveBeenCalledExactlyOnceWith("form-2", true, JSON.stringify({ calendar: "work", seats: 2, notify: true, people: ["okan"] }));
  });
});
it("retains form values when the backend rejects an answer and permits retry", async () => {
  const respond = vi.fn().mockRejectedValueOnce(new Error("Approval connection unavailable")).mockResolvedValue(undefined);
  const user = userEvent.setup();
  render(<ToolApprovalDialog request={request({ properties: { title: { type: "string", title: "Title" } }, required: ["title"] })} onRespond={respond} />);
  await user.type(screen.getByRole("textbox", { name: "Title" }), "Keep this answer");
  await user.click(screen.getByRole("button", { name: "Submit" }));
  expect((await screen.findByRole("alert")).textContent).toContain("unavailable");
  expect((screen.getByRole("textbox", { name: "Title" }) as HTMLInputElement).value).toBe("Keep this answer");
  await user.click(screen.getByRole("button", { name: "Submit" })); expect(respond).toHaveBeenCalledTimes(2);
});
