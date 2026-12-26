import { describe, it, expect } from "vitest";
import { buildRunContextPayload } from "./run-context-payload";
import { composerAnnotationPrompt, hasComposerMessage } from "./composer-message";
import type {
  ContextBrowserItem,
  ContextAppshotItem,
  ContextCodeItem,
  ContextItem,
} from "./composer-context";

const browserSel = (
  overrides: Partial<ContextBrowserItem> = {},
): ContextBrowserItem => ({
  kind: "browser",
  id: "abcdef123456",
  url: "https://example.com/dashboard",
  title: "Dashboard",
  selector: "main > div > button.save",
  tagName: "button",
  text: "Save",
  styles: { color: "red" },
  rect: { x: 1, y: 2, width: 3, height: 4 },
  pageRect: { x: 1, y: 2, width: 3, height: 4 },
  scroll: { x: 0, y: 0 },
  viewport: { width: 1280, height: 800 },
  devicePixelRatio: 2,
  timestamp: "2026-01-01T00:00:00Z",
  screenshotMimeType: "image/png",
  ...overrides,
});

const codeSel = (overrides: Partial<ContextCodeItem> = {}): ContextCodeItem => ({
  kind: "code",
  id: "sel-1",
  filePath: "/repo/src/index.ts",
  fileName: "index.ts",
  startLine: 10,
  endLine: 12,
  text: "const a = 1;",
  ...overrides,
});

const appshot = (
  overrides: Partial<ContextAppshotItem> = {},
): ContextAppshotItem => ({
  kind: "appshot",
  id: "shot123456",
  appName: "Safari",
  bundleIdentifier: "com.apple.Safari",
  windowTitle: "API docs",
  timestamp: "2026-01-01T00:00:00Z",
  screenshotPath: "/caps/appshot.png",
  screenshotCaptureName: "appshot-shot123456-1.png",
  screenshotMimeType: "image/png",
  accessibilityText: "[AXButton] Save",
  accessibilityStatus: "captured",
  accessibilityTruncated: false,
  ...overrides,
});

describe("buildRunContextPayload", () => {
  it("keeps selected reply text separate from the editable message and chat mentions", () => {
    const item = { kind: "chat-selection", id: "selection", text: "The\n  > test <text>" } as const;
    expect(hasComposerMessage("", 0, [item])).toBe(true);
    expect(composerAnnotationPrompt([item])).toBe("Explain the selected text.");
    expect(buildRunContextPayload([item]).initialContext).toEqual([{
      kind: "selection", ref: "Selected chat text", content: item.text,
      metadata: { source: "chat-selection", id: "selection" },
    }]);
  });

  it("sends the exact terminal excerpt once, including indentation, even without a typed message", () => {
    const item = { kind: "terminal", id: "excerpt", title: "Terminal 1", text: "failed\n  at index.ts:10" } as const;
    expect(hasComposerMessage("", 0, [item])).toBe(true);
    expect(composerAnnotationPrompt([item])).toBe("Review the selected terminal output.");
    const payload = buildRunContextPayload([item]);
    expect(payload.initialContext).toEqual([{
      kind: "selection", ref: "Terminal output — Terminal 1", content: item.text,
      metadata: { source: "terminal", id: "excerpt", title: "Terminal 1" },
    }]);
    expect(payload.attachments).toBeUndefined();
  });

  it("omits every context field when nothing is attached", () => {
    const payload = buildRunContextPayload(undefined);
    expect(payload).toEqual({
      attachments: undefined,
      initialContext: [],
      contextIssues: undefined,
      contextFiles: undefined,
      contextSkills: undefined,
    });
  });

  it("keeps the user's uploads even with no context attached", () => {
    const uploads = [{ name: "a.png", type: "image", mimeType: "image/png" }];
    expect(buildRunContextPayload([], uploads).attachments).toEqual(uploads);
  });

  it("projects files, issues and skills onto their wire shapes", () => {
    const items: ContextItem[] = [
      { kind: "file", name: "a.ts", fullPath: "/repo/a.ts", type: "file" },
      {
        kind: "issue",
        entityId: "ent-1",
        title: "Bug",
        body: "details",
        provider: "github",
        number: 7,
        labels: "p1",
      },
      {
        kind: "skill",
        name: "flight-search",
        displayName: "Flight Search",
        mentionPath: "plugin://flight-search@marketplace",
        scope: "plugin",
      },
    ];
    const payload = buildRunContextPayload(items);

    expect(payload.contextFiles).toEqual([
      { path: "/repo/a.ts", type: "file" },
    ]);
    // `labels` and `entityId` are composer-only — they don't cross to the run.
    expect(payload.contextIssues).toEqual([
      { provider: "github", number: 7, title: "Bug", body: "details" },
    ]);
    expect(payload.contextSkills?.[0]).toMatchObject({
      name: "flight-search",
      displayName: "Flight Search",
      mentionPath: "plugin://flight-search@marketplace",
      scope: "plugin",
    });
  });

  it("preserves directory context so folder mentions stay identifiable", () => {
    const payload = buildRunContextPayload([
      {
        kind: "file",
        name: "components",
        fullPath: "/repo/src/components",
        type: "directory",
      },
    ]);

    expect(payload.contextFiles).toEqual([
      { path: "/repo/src/components", type: "directory" },
    ]);
  });

  it("turns a code selection into a `selection` item whose ref matches its chip token", () => {
    const [item] = buildRunContextPayload([codeSel()]).initialContext;
    expect(item.kind).toBe("selection");
    expect(item.ref).toBe("/repo/src/index.ts#L10-12");
    expect(item.content).toContain("lines 10-12");
    expect(item.metadata).toMatchObject({ source: "editor", id: "sel-1" });
  });

  it("collapses a single-line selection's range in both the ref and the prose", () => {
    const [item] = buildRunContextPayload([
      codeSel({ startLine: 5, endLine: 5 }),
    ]).initialContext;
    expect(item.ref).toBe("/repo/src/index.ts#L5");
    expect(item.content).toContain("line 5");
  });

  it("appends browser screenshots to the user's uploads as image attachments", () => {
    const uploads = [{ name: "mine.png", type: "image", mimeType: "image/png" }];
    const payload = buildRunContextPayload(
      [
        browserSel({
          screenshotPath: "/caps/el.png",
        }),
      ],
      uploads,
    );

    expect(payload.attachments).toHaveLength(2);
    expect(payload.attachments?.[0]).toBe(uploads[0]);
    expect(payload.attachments?.[1].sourcePath).toBe("/caps/el.png");
    // Named by host + element + a slice of the selection id.
    expect(payload.attachments?.[1].name).toBe(
      "browser-example.com-button-abcdef.png",
    );
  });

  it("describes a browser selection without a screenshot as context only", () => {
    const payload = buildRunContextPayload([browserSel()]);
    expect(payload.attachments).toBeUndefined();
    expect(payload.initialContext).toHaveLength(1);
    expect(payload.initialContext[0].content).toContain(
      "URL: https://example.com/dashboard",
    );
    expect(payload.initialContext[0].metadata).toMatchObject({
      source: "browser",
      selector: "main > div > button.save",
    });
  });

  it("sends one screenshot and the shared comment with every selected element", () => {
    const first = browserSel();
    const second = browserSel({ selector: "h1", tagName: "h1", text: "Dashboard heading", sourceFile: "src/heading.tsx" });
    const payload = buildRunContextPayload([
      browserSel({
        elements: [first, second], comment: "Explain these two elements",
        screenshotPath: "/caps/annotation.png",
      }),
    ]);
    expect(payload.attachments).toHaveLength(1);
    expect(payload.attachments?.[0].name).toBe("browser-example.com-annotation-abcdef.png");
    expect(payload.initialContext).toHaveLength(1);
    const item = payload.initialContext[0];
    expect(item.content).toContain("2 selected items");
    expect(item.content).toContain("User comment: Explain these two elements");
    expect(item.content).toContain("Selector: main > div > button.save");
    expect(item.content).toContain("Selector: h1");
    expect(item.content).toContain("Source file: src/heading.tsx");
    expect(item.metadata).toMatchObject({ source: "browser", elements: [first, second], comment: "Explain these two elements" });
  });

  it("keeps each element's component and source metadata independent", () => {
    const first = browserSel({ componentName: "Header", sourceFile: "src/header.tsx" });
    const second = browserSel({ selector: "footer", tagName: "footer", text: "Footer" });
    const [context] = buildRunContextPayload([{ ...first, elements: [first, second] }]).initialContext;
    const secondDescription = context.content!.split("Selected item 2")[1];
    expect(secondDescription).toContain("Element: footer");
    expect(secondDescription).not.toContain("Header");
    expect(secondDescription).not.toContain("src/header.tsx");
  });

  it("sends an Appshot image and its accessibility snapshot together", () => {
    const payload = buildRunContextPayload([appshot()]);
    expect(payload.attachments).toEqual([
      expect.objectContaining({
        name: "lens-safari-api-docs-shot12.png",
        sourcePath: "/caps/appshot.png",
        mimeType: "image/png",
      }),
    ]);
    expect(payload.initialContext[0]).toMatchObject({
      kind: "selection",
      ref: "Safari — API docs",
      metadata: {
        source: "appshot",
        appName: "Safari",
        accessibilityStatus: "captured",
      },
    });
    expect(payload.initialContext[0].content).toContain("[AXButton] Save");
  });

  it("orders captured-window and browser context ahead of code selections", () => {
    const payload = buildRunContextPayload([
      codeSel(),
      browserSel(),
      appshot(),
    ]);
    expect(payload.initialContext.map((c) => c.metadata?.source)).toEqual([
      "appshot",
      "browser",
      "editor",
    ]);
  });
});

it("persists assistant mention identities separately from skills", () => {
  const payload = buildRunContextPayload([{ kind: "assistant", id: "selection-1", assistantId: "testflight", name: "TestFlight", token: "@assistant-testflight" }]);
  expect(payload.contextSkills).toBeUndefined();
  expect(payload.initialContext).toEqual([{ kind: "note", ref: "TestFlight", metadata: { source: "assistant_mention", assistantId: "testflight", name: "TestFlight", token: "@assistant-testflight", requestId: "selection-1" } }]);
});

it("sends a mentioned chat as a pointer, without any of its text", () => {
  expect(buildRunContextPayload([{ kind: "chat", runId: "login", title: "Fix login", providerId: "codex" }]).initialContext).toEqual([
    { kind: "note", ref: "Fix login", metadata: { source: "chat_mention", runId: "login", title: "Fix login", providerId: "codex" } },
  ]);
});
