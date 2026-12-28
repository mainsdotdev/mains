// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserAnnotation } from "@mains/contracts/browser-annotations";
import { asyncQuestionMessageId } from "@mains/contracts/async-questions";
import { groupEvents, type EventGroup } from "../../lib/group-events";
import { mapArtifactToEvent } from "../../lib/run-event-mappers";
import { assistantTranscriptGroups } from "../../lib/assistant-transcript-view";
import { appApi } from "@/lib/transport";
import workspaceReducer, { setPendingAppEditWelcome } from "@/lib/redux/slices/workspaceSlice";

const documentViewer = vi.hoisted(() => ({ open: vi.fn() }));
const { openFile } = vi.hoisted(() => ({ openFile: vi.fn() }));
vi.mock("../../hooks/use-open-file-in-editor", () => ({ useOpenFileInEditor: () => openFile }));

vi.hoisted(() => {
  Object.defineProperty(window, "matchMedia", { configurable: true, value: vi.fn(() => ({
    matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  })) });
});

vi.mock("../prompt-markdown", () => ({
  PromptMarkdown: ({ children, chats, canOpenChats }: { children: string; chats: { title: string }[]; canOpenChats: boolean }) =>
    <div data-testid="prompt" data-chats={chats.map((chat) => chat.title).join()} data-open-chats={canOpenChats}>{children}</div>,
  promptMessageMentionsFile: () => false,
}));
vi.mock("@/lib/local-image-url", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/local-image-url")>(),
  getCachedSignedUrl: (path: string) => path.startsWith("/") ? `mains-localimg://signed?path=${encodeURIComponent(path)}` : undefined,
}));
vi.mock("@/features/atlas/hooks/use-save-to-atlas", () => ({ useSaveToAtlas: () => ({ saving: false, save: vi.fn() }) }));
vi.mock("../../lib/attachment-image", () => ({
  useAttachmentImage: (_runId?: string, attachmentId?: string, maxSide = 256) => ({
    observe: () => {}, src: attachmentId ? `blob:${attachmentId}:${maxSide}` : undefined,
  }),
}));
vi.mock("../image-preview-modal", () => ({
  ImagePreviewModal: ({ name, src }: { name: string; src: string }) => <div role="dialog" aria-label={name}>{src}</div>,
}));
vi.mock("@/hooks/use-document-viewer", () => ({ useDocumentViewer: () => documentViewer }));
vi.mock("@/lib/redux/api", () => ({ useLazyGetAppsForFileQuery: () => [vi.fn(), {}], useGetAccountQuery: () => ({ data: undefined }) }));
vi.mock("@/hooks/use-suppress-browser-view", () => ({ useSuppressBrowserView: vi.fn() }));
vi.mock("@/features/assistants/components/assistant-task-card", () => ({ AssistantTaskCard: ({ assignmentId }: { assignmentId: string }) => <article aria-label="Assistant task">Task {assignmentId}</article> }));
import { useSuppressBrowserView } from "@/hooks/use-suppress-browser-view";
import { ReplicaViewContext } from "@/hooks/use-replica-view";
import { InfoGroup } from "./info-group";

const annotations: BrowserAnnotation[] = [
  { id: "one", url: "https://mains.dev", comment: "Bunları güncelle", elements: [
    { tagName: "section", selector: "#intro", text: "Introduction" },
    { tagName: "a", selector: "#link", text: "Workspaces" },
  ] },
  { id: "two", url: "https://docs.mains.dev", comment: "İkinci yorum", elements: [{ tagName: "div", selector: "#card", text: "Quickstart" }] },
];
function prompt(metadata: Record<string, unknown> = {}): EventGroup {
  return { id: "prompt", type: "info", startTime: new Date(), endTime: new Date(), events: [{
    id: "message", type: "artifact", content: "deneme", timestamp: new Date(),
    metadata: { kind: "user-prompt", browserAnnotations: annotations, attachments: [
      { name: "annotation-one.png", type: "image", mimeType: "image/png", captureName: "annotation-one.png" },
      { name: "annotation-two.png", type: "image", mimeType: "image/png", dataUrl: "data:image/png;base64,eA==" },
    ], ...metadata },
  }] };
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks(); });

it("renders one neutral Claude model switch in both workspace and Mate chats", () => {
  const groups = groupEvents([
    mapArtifactToEvent({ id: 1, runId: "run", kind: "log",
      content: "Sonnet 5.6's safeguards stopped the response above · continuing once with that noted",
      metadata: { source: "informational", level: "info" } }),
    mapArtifactToEvent({ id: 2, runId: "run", kind: "log",
      content: "[model] claude-sonnet-5-6 declined (bio) — continuing on claude-sonnet-5-5",
      metadata: { source: "model_refusal_fallback", level: "warn", originalModel: "claude-sonnet-5-6", fallbackModel: "claude-sonnet-5-5" } }),
  ], "claude_code");
  for (const rows of [groups, assistantTranscriptGroups(groups)]) {
    const view = render(<>{rows.map(group => <InfoGroup key={group.id} group={group} />)}</>);
    expect(view.container.textContent).toBe("Sonnet 5.6's safeguards stopped the response. Continuing with Sonnet 5.5.");
    expect(view.container.querySelector(".text-warning")).toBeNull();
    view.unmount();
  }
});

it("shows a sent chat selection as an annotation and keeps the message separate", () => {
  render(<InfoGroup group={prompt({ attachments: [], browserAnnotations: [],
    chatSelections: [{ id: "first", text: "The" }] })} />);
  expect(screen.getByText("deneme")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "The" }));
  expect(screen.getByRole("dialog", { name: "Selected text" }).textContent).toBe("The");
  expect(screen.queryByRole("button", { name: /Edit selection|Delete selection|Remove selected text/ })).toBeNull();
});

it("shows sent terminal output as a read-only excerpt", () => {
  render(<InfoGroup group={prompt({ attachments: [], browserAnnotations: [],
    terminalSelections: [{ id: "excerpt", title: "Terminal 2", text: "<error>\n  at app.ts" }] })} />);
  fireEvent.click(screen.getByRole("button", { name: "Terminal 2 · 2 lines" }));
  const output = screen.getByRole("dialog", { name: "Terminal output" });
  expect(output.querySelector("pre")?.textContent).toBe("<error>\n  at app.ts");
  expect(screen.queryByRole("button", { name: /Edit terminal|Delete terminal|Remove all terminal/ })).toBeNull();
});

it("reveals a fresh app edit welcome character by character and opens it settled later", () => {
  let frameId = 0;
  let now = 0;
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++frameId, callback);
    return frameId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  const advance = (count: number) => act(() => {
    for (let i = 0; i < count; i++) {
      const pending = [...frames.values()];
      frames.clear();
      now += 1000 / 60;
      pending.forEach((callback) => callback(now));
    }
  });

  const runId = "app-edit";
  const content = "What would you like to change in Pomodoro?";
  const group = groupEvents([mapArtifactToEvent({ id: 181, runId, kind: "report", content,
    metadata: { source: "html_app_edit_welcome" },
  })])[0];
  const store = configureStore({ reducer: { workspace: workspaceReducer } });
  store.dispatch(setPendingAppEditWelcome(runId));
  const chat = <Provider store={store}><InfoGroup group={group} runId={runId} /></Provider>;
  const view = render(chat);
  const revealingText = () => view.container.querySelector(".streaming-text");
  expect(revealingText()?.textContent).toBe("");
  expect(store.getState().workspace.pendingAppEditWelcomeRunId).toBeNull();
  advance(18);
  expect(revealingText()?.textContent).toMatch(/^What/);
  expect(revealingText()?.textContent).not.toBe(content);
  advance(60);
  expect(revealingText()).toBeNull();
  expect(screen.getByText(content)).toBeTruthy();

  view.unmount();
  const reopened = render(chat);
  expect(screen.getByText(content)).toBeTruthy();
  expect(reopened.container.querySelector(".streaming-text")).toBeNull();
});

it("gives each saved Mate setup message its own time and copy action", async () => {
  const question = "Hi, I’m Travel. What would you like help with?";
  const idleMessage = "Profile saved. What would you like me to do first?";
  const questionAt = Date.parse("2026-11-26T17:05:00Z");
  const recordedAt = new Date("2026-11-26T17:10:00Z");
  const group = groupEvents([mapArtifactToEvent({ id: 180, runId: "run", kind: "report", content: idleMessage, createdAt: recordedAt,
    metadata: { source: "assistant_welcome", question: { profileSetup: {
      turns: [{ question, answer: "Plan a trip", questionAt }], saved: true,
    } } },
  })])[0];
  const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  try {
    const { container } = render(<InfoGroup group={group} bubble />);
    expect([...container.querySelectorAll("time")].map(time => time.dateTime)).toEqual([
      new Date(questionAt).toISOString(), recordedAt.toISOString(),
    ]);
    const copyButtons = screen.getAllByRole("button", { name: "Copy response" });
    expect(copyButtons).toHaveLength(2);
    fireEvent.click(copyButtons[0]);
    fireEvent.click(copyButtons[1]);
    await waitFor(() => expect(writeText.mock.calls).toEqual([[question], [idleMessage]]));
  } finally {
    if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

describe("generated image previews", () => {
  function image(id: number, fileName: string, contentHash?: string) {
    return mapArtifactToEvent({ id, runId: "run", kind: "image", contentHash,
      metadata: { path: `/output/${fileName}`, fileName, outputSelected: true } });
  }

  it("refreshes the image and expanded preview when a saved path is overwritten", () => {
    const original = groupEvents([image(1, "icon.png", "sha256:first")])[0];
    const view = render(<InfoGroup group={original} />);
    const previous = screen.getByRole("img", { name: "icon.png" });
    expect(new URL((previous as HTMLImageElement).src).searchParams.get("v")).toBe("sha256:first");
    fireEvent.error(previous);

    const replacement = groupEvents([image(1, "icon.png", "sha256:second")])[0];
    view.rerender(<InfoGroup group={replacement} />);
    const current = screen.getByRole<HTMLImageElement>("img", { name: "icon.png" }).src;
    expect(new URL(current).searchParams.get("v")).toBe("sha256:second");
    fireEvent.click(screen.getByRole("button", { name: "Preview icon.png in Mains" }));
    expect(screen.getByRole("dialog", { name: "icon.png" }).textContent).toBe(current);
  });

  it("refreshes the gallery stage and thumbnail on a new output without a content hash", () => {
    vi.stubGlobal("ResizeObserver", class {
      observe() {}
      disconnect() {}
    });
    const other = image(2, "light.png");
    const view = render(<InfoGroup group={groupEvents([image(1, "icon.png"), other])[0]} />);
    const thumbnail = () => screen.getByRole("button", { name: /Select image 1 of 2/ }).querySelector("img");
    expect(thumbnail()?.src).toContain("&v=artifact-1");
    fireEvent.error(thumbnail()!);

    view.rerender(<InfoGroup group={groupEvents([image(3, "icon.png"), other])[0]} />);
    const current = screen.getByRole<HTMLImageElement>("img", { name: "icon.png" }).src;
    expect(current).toContain("&v=artifact-3");
    expect(thumbnail()?.src).toBe(current);
  });
});

describe("application-owned assistant task inputs", () => {
  it("renders the worker's initial task as a card without exposing its routing prompt", () => {
    const group = prompt({ assistantTaskInput: { assignmentId: "task-1", messageId: "request-task-1", kind: "request" } });
    group.events[0].content = "Your assignment ID is task-1. Use ReportAssistantTask";
    render(<InfoGroup group={group} runId="worker" />);
    expect(screen.getByRole("article", { name: "Assistant task" }).textContent).toBe("Task task-1");
    expect(screen.queryByText(/Use ReportAssistantTask/)).toBeNull();
  });
  it.each(["followup", "status", "result"])("leaves %s activity inside the canonical task card", kind => {
    const group = prompt({ assistantTaskInput: { assignmentId: "task-1", messageId: "delivery-1", kind } });
    group.events[0].content = "Teammate assignment status (reference data): internal payload";
    const { container } = render(<InfoGroup group={group} runId="source" />);
    expect(container.textContent).toBe("");
    expect(screen.queryByText(/internal payload/)).toBeNull();
  });
  it("keeps ordinary user text visible even if it resembles an internal message", () => {
    const group = prompt({ browserAnnotations: [], attachments: [] });
    group.events[0].content = "Teammate assignment status is confusing";
    render(<InfoGroup group={group} runId="source" />);
    expect(screen.getByText("Teammate assignment status is confusing")).toBeTruthy();
  });
});

describe("prompt context files", () => {
  it("opens a file shown below a sent prompt in the editor", () => {
    const path = "/workspace/components/bridge-hero-section.tsx";
    render(<InfoGroup group={prompt({ attachments: [], browserAnnotations: [],
      files: [{ path, type: "file" }],
    })} />);

    fireEvent.click(screen.getByRole("button", { name: "components/bridge-hero-section.tsx" }));
    expect(openFile).toHaveBeenCalledExactlyOnceWith(path);
  });

  it("keeps context directories below sent prompts inert", () => {
    const path = "/workspace/components";
    render(<InfoGroup group={prompt({ attachments: [], browserAnnotations: [],
      files: [{ path, type: "directory" }],
    })} />);

    fireEvent.click(screen.getByTitle(path));
    expect(screen.queryByRole("button", { name: "workspace/components" })).toBeNull();
    expect(openFile).not.toHaveBeenCalled();
  });
});

it("uses the Mate tint for the user's bubble in the Mate transcript", () => {
  const group = prompt({ browserAnnotations: [], attachments: [] });
  const view = render(<InfoGroup group={group} bubble />);
  expect(screen.getByText(group.events[0].content).closest(".bg-mate-user-bubble")).toBeTruthy();
  view.rerender(<InfoGroup group={group} />);
  expect(screen.getByText(group.events[0].content).closest(".bg-mate-user-bubble")).toBeNull();
});

it.each([
  ["short", "ty"],
  ["long", "This message keeps the original bubble shape."],
  ["multiline", "hi\n\nok"],
])("uses the same bubble radius and padding for a %s prompt", (_label, content) => {
  const group = prompt({ browserAnnotations: [], attachments: [] });
  group.events[0].content = content;
  const { container } = render(<InfoGroup group={group} providerId="codex" />);
  const classes = Array.from(container.querySelector(".bg-provider-user-bubble")!.classList);
  expect(classes.filter((className) => /^(rounded-|min-w-|py-)/.test(className)))
    .toEqual(["min-w-13", "py-2", "rounded-transcript-bubble"]);
});

describe("prompt document attachments", () => {
  it.each(["txt", "pdf", "docx"] as const)("opens a durable %s attachment from its card in the document preview", async (docType) => {
    const name = `Özgeçmiş.${docType}`.normalize("NFD");
    const attachmentId = "document-id";
    const filePath = `/attachments/${attachmentId}/${name}`;
    const resolve = vi.spyOn(appApi.runArtifacts, "resolveAttachmentPath")
      .mockResolvedValue({ success: true, data: filePath });
    render(<InfoGroup runId="run" group={prompt({ attachments: [{
      attachmentId, name, type: "document", mimeType: "application/octet-stream",
    }] })} />);

    fireEvent.click(screen.getByRole("button", { name: `Open ${name}` }));

    expect(resolve).toHaveBeenCalledWith({ runId: "run", attachmentId });
    await waitFor(() => expect(documentViewer.open).toHaveBeenCalledWith({
      path: filePath, fileName: name, docType,
    }));
  });
});

describe("Codex async questions", () => {
  it("keeps async question input out of the transcript card", () => {
    const group = groupEvents([mapArtifactToEvent({ id: 12, runId: "run", kind: "report", content: "Continue?",
      metadata: { source: "codex_async_questions", questions: [{ title: "Continue?", options: ["Yes", "No"] }] } })])[0];
    render(<InfoGroup runId="run" group={group} />);
    expect(screen.getByRole("button", { name: /Question.*Continue/ })).toBeTruthy();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("renders persisted structured questions through the question display", () => {
    const group = groupEvents([mapArtifactToEvent({
      id: 1, runId: "run", kind: "report",
      content: "**Which environment?**\n- Staging\n- Production\n\n**Anything else?**",
      metadata: {
        source: "codex_async_questions", itemId: "message-async", delivery: "async",
        questions: [
          { title: "Which environment?", options: ["Staging", "Production"] },
          { title: "Anything else?", options: null },
        ],
      },
    })])[0];

    const view = render(<InfoGroup group={group} />);

    expect(screen.getByRole("button", { name: /Question.*Which environment/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Question.*Which environment/ }));
    expect(screen.getByText("Staging")).toBeTruthy();
    expect(screen.getByText("Production")).toBeTruthy();
    expect(screen.getByText("Anything else?")).toBeTruthy();
    expect(view.container.querySelector(".prose")).toBeNull();
  });

  it("keeps the report fallback when structured questions are missing or invalid", () => {
    const group = groupEvents([mapArtifactToEvent({
      id: 1, runId: "run", kind: "report", content: "Continue?",
      metadata: { source: "codex_async_questions", questions: [null, { title: " " }] },
    })])[0];
    render(<InfoGroup group={group} />);
    expect(screen.getByText("Continue?")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Question/ })).toBeNull();
  });

  it("keeps the accompanying agent message separate from its question artifact", () => {
    const group = groupEvents([mapArtifactToEvent({
      id: 1, runId: "run", kind: "report", content: "Review finished.",
      metadata: { source: "agent_message", questions: [{ title: "Continue?", options: ["Yes", "No"] }] },
    })])[0];
    render(<InfoGroup group={group} />);
    expect(screen.getByText("Review finished.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Question/ })).toBeNull();
  });
});

describe("Mate question bubbles", () => {
  const question = {
    id: 12, runId: "run", kind: "report" as const, content: "Which city?",
    metadata: { source: "codex_async_questions", questions: [{ title: "Which city?", options: ["Kyoto", "Tokyo"] }] },
  };
  const answered = (answer: string) => groupEvents([mapArtifactToEvent({
    ...question, metadata: { ...question.metadata,
      asyncQuestionAnswer: { artifactId: 12, answers: [answer], clientUserMessageId: asyncQuestionMessageId(12) },
    },
  })])[0];

  it("shows all choices before answering, then only the selected choice", () => {
    const pending = groupEvents([mapArtifactToEvent(question)])[0];
    const view = render(<InfoGroup runId="run" group={pending} bubble />);
    expect(screen.getByRole("list", { name: "Options" }).textContent).toBe("AKyotoBTokyo");

    view.rerender(<InfoGroup runId="run" group={answered("Tokyo")} bubble />);
    expect(screen.getByRole("list", { name: "Selected options" }).textContent).toBe("BTokyo");
    expect(screen.queryByText("Kyoto")).toBeNull();
  });

  it("keeps a custom reply in its own user bubble", () => {
    const answer = "Tokyo, if possible\nOsaka also works.";
    const { container } = render(<InfoGroup runId="run" group={answered(answer)} bubble />);
    expect(screen.getByRole("region", { name: "Mate question" }).textContent).toBe("Which city?");
    expect(container.querySelector(".ms-auto")?.textContent).toBe(answer);
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("renders only the confirmed answer when older history has the question", () => {
    const group = prompt({ asyncQuestionReply: { artifactId: 12, answers: ["Tokyo"] },
      clientUserMessageId: asyncQuestionMessageId(12) });
    group.events[0].content = "Which city?\n\nTokyo";
    render(<InfoGroup group={group} bubble />);
    expect(screen.getByText("Tokyo")).toBeTruthy();
    expect(screen.queryByText(/Which city/)).toBeNull();
  });

  it.each([
    ["AskUserQuestion", { answers: { "Which city?": "Kyoto" } }],
    ["UserInput", { status: "answered", answer: "Kyoto" }],
    ["mcp__mains__AskAssistantQuestion", { content: [{ type: "text", text: '{"status":"answered","answer":"Kyoto"}' }] }],
  ])("renders the result of %s as conversation content", (toolName, output) => {
    const groups = assistantTranscriptGroups(groupEvents([{
      type: "tool_call", id: "tool-1", content: toolName, timestamp: new Date(),
      metadata: { toolName, status: "done", input: { question: "Which city?", options: [{ label: "Kyoto" }, { label: "Tokyo" }] }, output },
    }]));
    render(<InfoGroup group={groups[0]} bubble />);
    expect(screen.getByText("Which city?")).toBeTruthy();
    expect(screen.getByRole("list", { name: "Selected options" }).textContent).toBe("AKyoto");
    expect(screen.queryByText("Tokyo")).toBeNull();
  });
});

describe("assistant image previews", () => {
  it("shows each screenshot once when the final answer embeds two Markdown images", () => {
    const content = "İki çizgili ikon artık tıklayınca animasyonla çarpıya dönüşüyor. Menü de 300 ms’lik yumuşak bir hareketle aşağı açılıyor.\n\nMobil ve klavye kontrolleri, lint ve TypeScript geçti.\n\n![Kapalı menü ikonu](/private/tmp/header-menu-closed.jpg)\n![Açık menü ve çarpı ikonu](/private/tmp/header-menu-open.jpg)";
    const group = groupEvents([mapArtifactToEvent({ id: 487, runId: "run", kind: "report", content,
      metadata: { source: "agent_message", messagePhase: "final_answer" } })])[0];

    render(<InfoGroup group={group} />);

    expect(screen.getAllByRole("img")).toHaveLength(2);
    expect(screen.getByRole("img", { name: "Kapalı menü ikonu" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Açık menü ve çarpı ikonu" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Preview Kapalı menü ikonu" }));
    expect(screen.getByRole("dialog", { name: "Kapalı menü ikonu" }).textContent)
      .toBe("mains-localimg://signed?path=%2Fprivate%2Ftmp%2Fheader-menu-closed.jpg");
  });

  it("shows only the reference-style Markdown image and leaves a plain path as text", () => {
    const content = "![Menu][screenshot]\n\n[screenshot]: /tmp/menu.jpg\n\nOther screenshot: `/tmp/other.jpg`";
    const group = groupEvents([mapArtifactToEvent({ id: 1, runId: "run", kind: "report", content })])[0];
    render(<InfoGroup group={group} />);

    expect(screen.getAllByRole("img")).toHaveLength(1);
    expect(screen.getByRole("img", { name: "Menu" })).toBeTruthy();
    expect(screen.queryByRole("img", { name: "other.jpg" })).toBeNull();
    expect(screen.getByText("/tmp/other.jpg").tagName).toBe("CODE");
  });
});

describe("streaming assistant equations", () => {
  it("keeps incomplete math hidden in a persisted interrupted report", () => {
    const event = mapArtifactToEvent({ id: 1, runId: "run", kind: "report",
      content: "Received text\n" + String.raw`\[\frac{1}{`,
      metadata: { interrupted: true, streaming: false, streamId: "stopped-report" } });
    const group = groupEvents([event])[0];
    const view = render(<InfoGroup group={group} />);
    expect(view.container.textContent).toContain("Received text");
    expect(view.container.querySelector(".katex-error")).toBeNull();
  });
  it("retains the visible prefix when a long stopped answer replaces its live preview", async () => {
    const content = "Received answer ".repeat(100);
    const live = { id: "stream-stopped", type: "artifact" as const, timestamp: new Date(), content,
      metadata: { kind: "report", streamId: "stopped", streaming: true } };
    const liveGroup = groupEvents([live])[0];
    const view = render(<InfoGroup key={liveGroup.id} group={liveGroup} />);
    await waitFor(() => expect(view.container.textContent?.length).toBeGreaterThan(content.length - 180));
    // A reveal frame can have queued a state update that is not on screen yet;
    // the next rerender would commit it and the prefix would look like it
    // grew. Commit it first, then snapshot and replace with no frame between.
    view.rerender(<InfoGroup key={liveGroup.id} group={liveGroup} />);
    const visible = view.container.textContent ?? "";
    expect(visible.length).toBeLessThan(content.length);
    const stoppedGroup = groupEvents([{ ...live, metadata: { ...live.metadata, streaming: false, interrupted: true } }])[0];
    view.rerender(<InfoGroup key={stoppedGroup.id} group={stoppedGroup} />);
    expect(view.container.textContent).toBe(visible);
    const savedGroup = groupEvents([mapArtifactToEvent({ id: 42, runId: "run", kind: "report", content,
      metadata: { streamId: "stopped", streaming: false, interrupted: true } })])[0];
    view.rerender(<InfoGroup key={savedGroup.id} group={savedGroup} />);
    expect(view.container.textContent).toBe(visible);
    await waitFor(() => expect(view.container.textContent).toBe(content.trimEnd()), { timeout: 4000 });
  });

  it("waits for the equation while the report streams and while its final buffer drains", async () => {
    const group: EventGroup = {
      id: "response-stream-native-report", type: "response", startTime: new Date(), endTime: new Date(),
      events: [{
        id: "stream-native-report", type: "artifact", timestamp: new Date(),
        content: String.raw`Energy decreases:\[\frac{d}{dt}\left(\frac12\int |u|^`,
        metadata: { kind: "report", streamId: "native-report", streaming: true },
      }],
    };
    const view = render(<InfoGroup key={group.id} group={group} />);

    await waitFor(() => expect(view.container.textContent).toContain("Energy decreases:"));
    expect(view.container.querySelector(".katex-error")).toBeNull();
    expect(view.container.querySelector(".katex-display")).toBeNull();

    const beforePersistence = view.container.textContent;
    const persisted = mapArtifactToEvent({
      id: 42, runId: "run", kind: "report", createdAt: new Date(),
      content: group.events[0].content + String.raw`2\right)=-\nu\int |\nabla u|^2\]`,
      metadata: { streamId: "native-report" },
    });
    const settledGroup = groupEvents([persisted])[0];
    view.rerender(<InfoGroup key={settledGroup.id} group={settledGroup} />);

    expect(view.container.textContent).toBe(beforePersistence);
    expect(view.container.querySelector(".katex-error")).toBeNull();
    await waitFor(() => expect(view.container.querySelector(".katex-display")).not.toBeNull(), { timeout: 4000 });
    expect(view.container.querySelector(".katex-error")).toBeNull();
  });
});

describe("prompt browser annotations", () => {
  it("opens the bounded expanded preview from a compact attachment reference", () => {
    render(<InfoGroup runId="run" group={prompt({ attachments: [{ name: "screen.png", type: "image", attachmentId: "image-id", mimeType: "image/png", byteSize: 100 }] })} />);
    expect(screen.getByRole("img").getAttribute("src")).toBe("blob:image-id:256");
    fireEvent.click(screen.getByRole("button", { name: "Preview screen.png" }));
    expect(screen.getByRole("dialog", { name: "screen.png" }).textContent).toBe("blob:image-id:1600");
  });
  it("shows screenshots, one annotation chip and the message, with read-only grouped details", async () => {
    render(<InfoGroup group={prompt()} />);
    const chip = screen.getByRole("button", { name: "2 annotations" });
    expect(screen.getAllByRole("img")).toHaveLength(2);
    const image = screen.getAllByRole("img")[1];
    expect(image.compareDocumentPosition(chip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(chip.compareDocumentPosition(screen.getByText("deneme")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(chip);
    await screen.findByRole("dialog", { name: "Browser annotations" });
    for (const text of ["section", "div", "Introduction", "Workspaces", "Quickstart", "Bunları güncelle", "İkinci yorum"]) {
      expect(screen.getByText(text)).toBeTruthy();
    }
    expect(screen.queryByRole("button", { name: /Edit annotation|Delete annotation/ })).toBeNull();
    expect(useSuppressBrowserView).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Browser annotations" })).toBeNull();
    expect(document.activeElement).toBe(chip);
    fireEvent.click(chip);
    await screen.findByRole("dialog");
    fireEvent.mouseDown(document.body);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps each historical prompt independent of the current composer and other turns", async () => {
    render(<><InfoGroup group={prompt({ browserAnnotations: [annotations[0]] })} /><InfoGroup group={prompt({ browserAnnotations: [annotations[1]] })} /></>);
    const chips = screen.getAllByRole("button", { name: "1 annotation" });
    fireEvent.click(chips[1]);
    await screen.findByText("İkinci yorum");
    expect(screen.queryByText("Bunları güncelle")).toBeNull();
  });

  it("previews the durable image copy after the transient capture has expired", () => {
    render(<InfoGroup group={prompt({ attachments: [{ name: "annotation.png", type: "image", mimeType: "image/png", path: "/uploads/run/annotation.png", captureName: "expired.png" }] })} />);
    fireEvent.click(screen.getByRole("button", { name: "Preview annotation.png" }));
    expect(screen.getByRole("dialog", { name: "annotation.png" }).textContent).toBe("mains-localimg://signed?path=%2Fuploads%2Frun%2Fannotation.png");
  });

  it("leaves older prompts and ordinary screenshots without an annotation chip", () => {
    render(<InfoGroup group={prompt({ browserAnnotations: undefined })} />);
    expect(screen.queryByRole("button", { name: /annotation(s)?$/ })).toBeNull();
    expect(screen.getAllByRole("img")).toHaveLength(2);
    expect(screen.getByText("deneme")).toBeTruthy();
  });
});

vi.mock("@/lib/redux/api/assistantsApi", () => ({ useAssistantOverviewQuery: () => ({ currentData: undefined }) }));

it("names a prompt's mentioned chats, which open only on the computer that owns them", () => {
  const group = prompt({ browserAnnotations: [], attachments: [], chatMentions: [{ runId: "login", title: "Fix login", providerId: "codex" }] });
  const view = render(<InfoGroup group={group} />);
  expect({ ...screen.getByTestId("prompt").dataset }).toMatchObject({ chats: "Fix login", openChats: "true" });
  view.rerender(<ReplicaViewContext.Provider value={{ label: "MacBook", online: true }}><InfoGroup group={group} /></ReplicaViewContext.Provider>);
  expect({ ...screen.getByTestId("prompt").dataset }).toMatchObject({ chats: "Fix login", openChats: "false" });
});
