// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";

import { AgentMarkdown } from "./agent-markdown";
import {
  faviconUrlForHref,
  isRemoteImageSrc,
  MarkdownLink,
} from "./markdown-components";

const linkHarness = vi.hoisted(() => ({
  openLink: vi.fn(),
  openFile: vi.fn(),
  useOpenFileInEditor: vi.fn(),
  openHtmlFile: vi.fn(),
  signImage: vi.fn(),
}));

const mermaid = vi.hoisted(() => ({
  initialize: vi.fn(),
  render: vi.fn(),
  mermaidAPI: { defaultConfig: { secure: ["securityLevel"] } },
}));

vi.mock("mermaid", () => ({ default: mermaid }));

vi.mock("@/features/workspace/hooks/use-open-file-in-editor", () => ({
  useOpenFileInEditor: (options: unknown) => {
    linkHarness.useOpenFileInEditor(options);
    return linkHarness.openFile;
  },
}));
vi.mock("@/hooks/use-open-link", () => ({
  useOpenLink: () => linkHarness.openLink,
}));
vi.mock("@/hooks/use-browser-panel", () => ({
  useBrowserPanel: () => ({ openHtmlFile: linkHarness.openHtmlFile }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(window, "api", {
    configurable: true,
    value: { imageProxy: { sign: linkHarness.signImage } },
  });
});

function renderMarkdown(source: string, isStreaming = false) {
  return render(<AgentMarkdown isStreaming={isStreaming}>{source}</AgentMarkdown>);
}

describe("AgentMarkdown / Mermaid", () => {
  const flowchart = "flowchart TD\n  A[Snapshot] --> B[Retention]";
  const fence = (source: string) => `\`\`\`mermaid\n${source}\n\`\`\``;
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 160"><title>Backup timeline</title></svg>';

  it("renders the saved Mermaid fence without changing surrounding prose", async () => {
    mermaid.render.mockResolvedValueOnce({ svg });
    const { container } = renderMarkdown(`### Backup\n\n${fence(flowchart)}\n\nAfter the diagram.`);

    const image = await screen.findByRole("img", { name: "Backup timeline" });
    expect(image.getAttribute("src")).toBe(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
    expect(image.getAttribute("width")).toBe("320");
    expect(container.querySelector("pre, svg")).toBeNull();
    expect(screen.getByRole("heading", { name: "Backup" })).toBeTruthy();
    expect(screen.getByText("After the diagram.")).toBeTruthy();
    expect(mermaid.render).toHaveBeenCalledWith(expect.any(String), `${flowchart}\n`, expect.any(HTMLElement));
  });

  it("waits until the message settles before rendering", async () => {
    mermaid.render.mockResolvedValueOnce({ svg });
    const source = fence(`${flowchart} --> C[Streaming]`);
    const view = renderMarkdown(source, true);
    expect(view.container.querySelector("pre code")?.textContent).toContain(flowchart);
    expect(mermaid.render).not.toHaveBeenCalled();

    view.rerender(<AgentMarkdown>{source}</AgentMarkdown>);
    await screen.findByRole("img", { name: "Backup timeline" });
    expect(mermaid.render).toHaveBeenCalledTimes(1);
  });

  it("keeps invalid Mermaid readable and continues drawing other blocks", async () => {
    mermaid.render.mockRejectedValueOnce(new Error("Invalid Mermaid")).mockResolvedValueOnce({ svg });
    const { container } = renderMarkdown(`${fence("invalid diagram")}\n\n${fence(`${flowchart} --> C[Next]`)}`);

    await screen.findByRole("img", { name: "Backup timeline" });
    expect(container.querySelector("pre code")?.textContent).toContain("invalid diagram");
    expect(mermaid.render).toHaveBeenCalledTimes(2);
  });

  it("queues only nearby blocks, skips blocks that leave while waiting, and draws serially", async () => {
    type OnIntersection = (entries: Array<{ isIntersecting: boolean }>) => void;
    const observers: OnIntersection[] = [];
    vi.stubGlobal("IntersectionObserver", class {
      constructor(callback: OnIntersection) { observers.push(callback); }
      observe() {}
      disconnect() {}
    });
    const intersect = (index: number, isIntersecting: boolean) => {
      act(() => observers[index]([{ isIntersecting }]));
    };
    let finishFirst!: (result: { svg: string }) => void;
    const first = new Promise<{ svg: string }>((resolve) => { finishFirst = resolve; });
    const reports = ["Offscreen", "First", "Leaves", "Stays"].map((label) => `${flowchart} --> C[${label}]`);
    mermaid.render.mockReturnValueOnce(first).mockResolvedValueOnce({ svg });
    const { container } = renderMarkdown(reports.map(fence).join("\n\n"));

    intersect(0, false);
    expect(mermaid.initialize).not.toHaveBeenCalled();
    expect(container.querySelectorAll("pre")).toHaveLength(4);

    intersect(1, true);
    await waitFor(() => expect(mermaid.render).toHaveBeenCalledTimes(1));
    intersect(2, true);
    intersect(3, true);
    intersect(2, false);
    expect(mermaid.initialize).toHaveBeenCalledTimes(1);
    finishFirst({ svg });

    await waitFor(() => expect(screen.getAllByRole("img")).toHaveLength(2));
    expect(mermaid.render.mock.calls.map(([, source]) => source)).toEqual([
      `${reports[1]}\n`,
      `${reports[3]}\n`,
    ]);
    expect(container.querySelectorAll("pre")).toHaveLength(2);
  });

  it("shares pending drawings across blocks and reuses the completed SVG after remount", async () => {
    let finish!: (result: { svg: string }) => void;
    mermaid.render.mockReturnValueOnce(new Promise<{ svg: string }>((resolve) => { finish = resolve; }));
    const source = fence(`${flowchart} --> C[Duplicate]`);
    const first = renderMarkdown(source);
    const second = renderMarkdown(source);
    await waitFor(() => expect(mermaid.render).toHaveBeenCalledTimes(1));

    first.unmount();
    finish({ svg });
    const image = await screen.findByRole("img", { name: "Backup timeline" });
    second.unmount();

    renderMarkdown(source);
    const cached = await screen.findByRole("img", { name: "Backup timeline" });
    expect(cached.getAttribute("src")).toBe(image.getAttribute("src"));
    expect(mermaid.render).toHaveBeenCalledTimes(1);
  });

  it("keys the cache by effective theme colors and reuses the original theme when restored", async () => {
    const source = fence(`${flowchart} --> C[Theme]`);
    mermaid.render.mockResolvedValueOnce({ svg }).mockResolvedValueOnce({
      svg: svg.replace("Backup timeline", "New accent"),
    });
    renderMarkdown(source);
    await screen.findByRole("img", { name: "Backup timeline" });

    const style = document.documentElement.style;
    const accent = style.getPropertyValue("--color-accent");
    const priority = style.getPropertyPriority("--color-accent");
    try {
      style.setProperty("--color-accent", "#fa6014");
      await screen.findByRole("img", { name: "New accent" });
    } finally {
      style.setProperty("--color-accent", accent, priority);
    }

    await screen.findByRole("img", { name: "Backup timeline" });
    expect(mermaid.render).toHaveBeenCalledTimes(2);
  });
});

// Only network URLs can act as exfiltration beacons — everything else
// (app schemes, data URIs, workspace paths) must keep loading directly.
describe("isRemoteImageSrc", () => {
  it.each([
    ["https://evil.example/x.png?d=secret", true],
    ["http://evil.example/x.png", true],
    ["\\\\server\\share\\chart.png", true],
    ["%5C%5Cserver%5Cshare%5Cchart.png", true],
    ["mains-capture://shot-1.png", false],
    ["mains-img://proxy?url=…", false],
    ["data:image/png;base64,AAAA", false],
    ["/Users/me/project/diagram.png", false],
    ["./relative.png", false],
    ["", false],
    [undefined, false],
  ] as const)("%s → %s", (src, expected) => {
    expect(isRemoteImageSrc(src)).toBe(expected);
  });
});

describe("markdownComponents / images", () => {
  it.each(["summary.md#overview", "summary.md?download=1"])("opens the local file behind %s", (href) => {
    render(<MarkdownLink href={href}>Summary</MarkdownLink>);
    fireEvent.click(screen.getByRole("button", { name: /Summary/ }));
    expect(linkHarness.openFile).toHaveBeenCalledWith("summary.md");
  });
  it("preserves an encoded hash in a filename", () => {
    render(<MarkdownLink href="summary%23draft.md">Summary</MarkdownLink>);
    fireEvent.click(screen.getByRole("button", { name: /Summary/ }));
    expect(linkHarness.openFile).toHaveBeenCalledWith("summary#draft.md");
  });
  it("loads a Windows network image only after the user approves it", async () => {
    linkHarness.signImage.mockResolvedValue({ success: true, data: "mains-localimg://img/?path=network&sig=test" });
    renderMarkdown("![Shared chart](%5C%5Cserver%5Cshare%5Cchart.png)");
    expect(screen.queryByRole("img", { name: "Shared chart" })).toBeNull();
    expect(linkHarness.signImage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /remote image from server/ }));
    await waitFor(() => expect(linkHarness.signImage).toHaveBeenCalledWith("\\\\server\\share\\chart.png"));
  });
  it("keeps literal percent escapes in Windows image filenames", async () => {
    linkHarness.signImage.mockResolvedValue({ success: true, data: "mains-localimg://img/?path=windows&sig=test" });
    renderMarkdown("![Percent preview](C:/Test%20User/chart%2520.png)");
    await waitFor(() => expect(linkHarness.signImage).toHaveBeenCalledWith("C:/Test User/chart%20.png"));
  });
  it("signs Windows image paths without treating a drive letter as a URL scheme", async () => {
    linkHarness.signImage.mockResolvedValue({ success: true, data: "mains-localimg://img/?path=windows&sig=test" });
    renderMarkdown("![Windows preview](C:/Test%20User/chart.png)");
    await waitFor(() => expect(linkHarness.signImage).toHaveBeenCalledWith("C:/Test User/chart.png"));
  });
  it("loads an encoded local image path through the signed image protocol", async () => {
    const signed = "mains-localimg://img/?path=preview&sig=test";
    linkHarness.signImage.mockResolvedValue({ success: true, data: signed });
    renderMarkdown(
      "![OkanBilal CV preview](/Users/example/Library/Application%20Support/mains/runs/run-1/work/okanbilal-cv-preview.png)",
    );

    await waitFor(() => {
      expect(linkHarness.signImage).toHaveBeenCalledWith(
        "/Users/example/Library/Application Support/mains/runs/run-1/work/okanbilal-cv-preview.png",
      );
      expect(screen.getByRole("img", { name: "OkanBilal CV preview" }).getAttribute("src"))
        .toBe("/__localimg?path=preview&sig=test");
    });
  });

  it.each([
    [
      "![Turkish flag](< /Users/example/Library/Application Support/flags/turkish-flag.png>)",
      "/Users/example/Library/Application Support/flags/turkish-flag.png",
    ],
    [
      "![Turkish flag][flag]\n\n[flag]: < /Users/example/Library/Application%20Support/flags/flag.png%20 >",
      "/Users/example/Library/Application Support/flags/flag.png ",
    ],
  ])("previews a local image with padding in %s", async (source, path) => {
    const signed = "mains-localimg://img/?path=flag&sig=test";
    linkHarness.signImage.mockResolvedValueOnce({ success: true, data: signed });
    renderMarkdown(source);

    const image = await screen.findByRole("img", { name: "Turkish flag" });
    expect(linkHarness.signImage).toHaveBeenCalledExactlyOnceWith(path);
    expect(image.getAttribute("src")).toBe("/__localimg?path=flag&sig=test");
  });

  it("keeps remote images behind the load action", () => {
    renderMarkdown("![Remote preview](https://example.com/image.png?token=secret)");

    expect(screen.queryByRole("img", { name: "Remote preview" })).toBeNull();
    expect(linkHarness.signImage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /remote image from example.com/ }));
    expect(screen.getByRole("img", { name: "Remote preview" }).getAttribute("src"))
      .toContain(encodeURIComponent("https://example.com/image.png?token=secret"));
  });
});

describe("Markdown file line links", () => {
  it.each([
    ["/repo/packages/backend/src/db/schema.ts:1750", "/repo/packages/backend/src/db/schema.ts", 1750],
    ["schema.ts:42", "./schema.ts", 42],
    ["src/schema.ts#L7-11", "src/schema.ts", 7],
    ["file:///repo/schema.ts#L14-L18", "/repo/schema.ts", 14],
  ])("opens %s at its referenced line", (href, path, line) => {
    renderMarkdown(`[Schema](${href})`);
    fireEvent.click(screen.getByRole("button", { name: /Schema/ }));
    expect(linkHarness.openFile).toHaveBeenCalledExactlyOnceWith(path, line);
  });

  it("opens an HTML line reference as source", () => {
    renderMarkdown("[Markup](/repo/index.html:12)");
    fireEvent.click(screen.getByRole("button", { name: /Markup/ }));
    expect(linkHarness.openFile).toHaveBeenCalledExactlyOnceWith("/repo/index.html", 12);
    expect(linkHarness.openHtmlFile).not.toHaveBeenCalled();
  });
});

it("routes a ZIP link in an assistant reply through archive download", () => {
  renderMarkdown("[Tüm varyantları indir](output/Mains%20Logolar.zip)");

  fireEvent.click(screen.getByRole("button", { name: "Tüm varyantları indir" }));

  expect(linkHarness.useOpenFileInEditor).toHaveBeenCalledWith({ downloadArchives: true });
  expect(linkHarness.openFile).toHaveBeenCalledExactlyOnceWith("output/Mains Logolar.zip");
});

describe("Windows markdown links", () => {
  it.each([
    "C:/Test%20User/report%23draft.pdf#overview",
    "file:///C:/Test%20User/report%23draft.pdf#overview",
  ])("preserves encoded filename characters while removing the navigation suffix in %s", (href) => {
    renderMarkdown(`[Report](${href})`);
    fireEvent.click(screen.getByRole("button", { name: /Report/ }));
    expect(linkHarness.openFile).toHaveBeenCalledWith("C:/Test User/report#draft.pdf");
  });
  it("retains a literal percent escape and passes the Windows line separately", () => {
    renderMarkdown("[Source](C:/Test%20User/report%2520.ts:114:7)");
    fireEvent.click(screen.getByRole("button", { name: /Source/ }));
    expect(linkHarness.openFile).toHaveBeenCalledWith("C:/Test User/report%20.ts", 114);
  });
  it("decodes a Windows file link exactly once", () => {
    renderMarkdown("[Percent report](file:///C:/Test%20User/report%2520.pdf)");
    fireEvent.click(screen.getByRole("button", { name: /Percent report/ }));
    expect(linkHarness.openFile).toHaveBeenCalledWith("C:/Test User/report%20.pdf");
  });
  it("opens a Windows file reference at its native path", () => {
    renderMarkdown("[Report](C:/Test%20User/report.pdf)");
    fireEvent.click(screen.getByRole("button", { name: /Report/ }));
    expect(linkHarness.openFile).toHaveBeenCalledWith("C:/Test User/report.pdf");
  });
});

describe("markdownComponents / code", () => {
  it("shows a color swatch beside an exact HEX code in an assistant table", () => {
    const { container } = renderMarkdown(
      "| Palet | Renkler |\n|---|---|\n| Sakura | `#FEF4F4` → `#F5B1AA` → `#E9546B` |",
    );

    const code = screen.getByText("#FEF4F4");
    expect(code.tagName).toBe("CODE");
    const swatch = container.querySelector('[aria-label="#FEF4F4 color swatch"]');
    expect(swatch).not.toBeNull();
    expect((swatch as HTMLElement).style.backgroundColor).toBe("rgb(254, 244, 244)");
    expect(container.querySelectorAll('[aria-label$="color swatch"]')).toHaveLength(3);
  });

  it("does not decorate non-colors or HEX values inside fenced code", () => {
    const { container } = renderMarkdown(
      "`#FEF4F4-extra` and `#abc`\n\n```css\ncolor: #FEF4F4;\n```",
    );
    expect(container.querySelector('[aria-label$="color swatch"]')).toBeNull();
  });

  it("keeps assistant tables light, with row separators instead of a full grid", () => {
    const { container } = renderMarkdown("| Palet | Renk |\n|---|---|\n| Sakura | `#FEF4F4` |");
    expect(container.querySelector("table")?.parentElement?.className).not.toContain("border border-");
    expect(container.querySelector("th")?.className).not.toContain("border-r");
    expect(container.querySelector("tbody tr")?.className).toContain("border-b");
  });

  it("renders a fence with no language as a block, not a row of inline pills", () => {
    // react-markdown only sets `language-*` when the fence names one, so a bare
    // ``` block and an inline span carry identical props. Reading the parent
    // instead is what keeps an ASCII diagram from rendering as inline code.
    const { container } = renderMarkdown("```\nKaos\n└── Gaia\n```");

    const pre = container.querySelector("pre");
    expect(pre).not.toBeNull();
    const code = pre?.querySelector("code");
    expect(code?.className).not.toContain("rounded");
    expect(code?.textContent).toContain("└── Gaia");
  });

  it("keeps the horizontal scroll on the box, not on the code", () => {
    // A line wider than the column has to slide inside the surface; when the
    // inner element scrolled, the long line ran out past the rounded corner.
    const { container } = renderMarkdown("```\n" + "x".repeat(400) + "\n```");

    const pre = container.querySelector("pre");
    expect(pre?.className).toContain("overflow-x-auto");
    expect(pre?.querySelector("code")?.className).not.toContain("overflow-x");
  });

  it("still renders a fence with a language as a block", () => {
    const { container } = renderMarkdown("```ts\nconst a = 1;\n```");

    expect(container.querySelector("pre code")?.textContent).toContain(
      "const a = 1;",
    );
  });

  it("keeps inline code as a pill", () => {
    renderMarkdown("A sentence with `inline` code.");

    const code = screen.getByText("inline");
    expect(code.tagName).toBe("CODE");
    expect(code.closest("pre")).toBeNull();
    expect(code.className).toContain("rounded");
  });
});

describe("assistant markdown / math", () => {
  it.each([
    ["bracket", String.raw`\[`, String.raw`\]`],
    ["dollar", "$$\n", "\n$$"],
  ])("waits for the closing %s delimiter at every streamed character", (_format, open, close) => {
    const prose = String.raw`Energy decreases; velocity is \(u\).` + "\n\n";
    const equation = open + String.raw`\frac{d}{dt}\left(\frac12\int |u|^2\right)=-\nu\int |\nabla u|^2` + close;
    const view = renderMarkdown(prose, true);

    for (let end = open.length; end < equation.length; end++) {
      view.rerender(<AgentMarkdown isStreaming>{prose + equation.slice(0, end)}</AgentMarkdown>);

      expect(view.container.textContent).toContain("Energy decreases; velocity is");
      expect(view.container.querySelectorAll(".katex")).toHaveLength(1);
      expect(view.container.querySelector(".katex-error")).toBeNull();
    }

    view.rerender(<AgentMarkdown isStreaming>{prose + equation}</AgentMarkdown>);
    expect(view.container.querySelector(".katex-display")).not.toBeNull();
    expect(view.container.querySelector(".katex-error")).toBeNull();

    view.rerender(<AgentMarkdown>{prose + equation}</AgentMarkdown>);
    expect(view.container.querySelector(".katex-display")).not.toBeNull();
  });

  it("keeps completed equations visible while the next equation streams", () => {
    const { container } = renderMarkdown("$$\nx^2\n$$\n\nNext equation:\n\n$$\nx^3", true);

    expect(container.querySelectorAll(".katex-display")).toHaveLength(1);
    expect(container.textContent).toContain("Next equation:");
  });

  it.each([
    ["> $$\n> \\frac{1}{", "\n> 2}\n> $$"],
    ["- $$\n  \\frac{1}{", "\n  2}\n  $$"],
    ["$$$\n\\frac{1}{2}\n$$", "$"],
    ["$$\nx^2\n    $$", "\n$$"],
  ])("uses the actual closing math fence inside Markdown containers: %s", (partial, remainder) => {
    const view = renderMarkdown(partial, true);
    expect(view.container.querySelector(".katex")).toBeNull();
    expect(view.container.querySelector(".katex-error")).toBeNull();

    view.rerender(<AgentMarkdown isStreaming>{partial + remainder}</AgentMarkdown>);
    // Some pending bodies contain literal dollars; a real fence still ends
    // the wait and lets KaTeX report any error in the completed expression.
    expect(view.container.querySelector(".katex, .katex-error")).not.toBeNull();
  });

  it("preserves the usual rendering after a stream ends without a closing fence", () => {
    const view = renderMarkdown("$$\nx^2", true);
    expect(view.container.querySelector(".katex")).toBeNull();

    view.rerender(<AgentMarkdown>{"$$\nx^2"}</AgentMarkdown>);
    expect(view.container.querySelector(".katex-display")).not.toBeNull();
  });

  it("typesets bracket-delimited display LaTeX instead of exposing its source", () => {
    const { container } = renderMarkdown(
      String.raw`\[\rho\left(\frac{\partial \mathbf{u}}{\partial t}\right)=-\nabla p\]`,
    );

    const displayMath = container.querySelector(".katex-display");
    expect(displayMath).not.toBeNull();
    expect(container.querySelector(".katex-html")?.textContent).toContain("ρ");
    expect(displayMath?.parentElement?.classList.contains("text-primary-900")).toBe(true);
    expect(displayMath?.parentElement?.classList.contains("dark:text-primary-100")).toBe(true);
  });

  it("typesets parenthesis-delimited inline LaTeX inside prose", () => {
    const { container } = renderMarkdown(
      String.raw`Velocity \(\mathbf{u}\) and density \(\rho\).`,
    );

    expect(container.querySelectorAll(".katex")).toHaveLength(2);
    expect(container.querySelector(".katex-display")).toBeNull();
  });

  it("leaves LaTeX delimiters literal inside code", () => {
    const { container } = renderMarkdown(
      [
        "Inline `" + String.raw`\(x\)` + "` and fenced:",
        "",
        "```",
        String.raw`\[y\]`,
        "```",
      ].join("\n"),
    );

    expect(container.querySelector(".katex")).toBeNull();
    expect(container.querySelector("pre code")?.textContent).toContain("\\[y\\]");
  });
});

describe("assistant markdown / streaming links", () => {
  it.each([
    "[Terence Tao’s explanation](https://terrytao.wordpress.com/notes)",
    "[Hou [and] Yu’s **lecture notes**](https://example.com/notes)",
    "[Notes with `array[i]`](https://example.com/notes)",
    "[Notes with `array[i]extra`](https://example.com/notes)",
    "[Notes](https://example.com/notes_(draft))",
    String.raw`[Notes](https://example.com/notes\(draft\))`,
    '[Notes](https://example.com/notes "A title with (parentheses)")',
    "[Notes](https://example.com/Tao's_notes)",
  ])("withholds the whole link at every character boundary: %s", (link) => {
    const prose = "A **complete** sentence &amp; `literal`. ";
    const view = renderMarkdown(prose, true);
    const firstWord = view.container.querySelector(".stream-word");

    for (let end = 1; end < link.length; end++) {
      view.rerender(<AgentMarkdown isStreaming>{prose + link.slice(0, end)}</AgentMarkdown>);
      expect(view.container.textContent?.trimEnd()).toBe("A complete sentence & literal.");
      expect(view.container.querySelector("a, img")).toBeNull();
      expect(view.container.querySelector(".stream-word")).toBe(firstWord);
    }

    view.rerender(<AgentMarkdown isStreaming>{prose + link}</AgentMarkdown>);
    expect(view.container.querySelector("a")).not.toBeNull();
    expect(view.container.textContent).not.toContain("](https:");
  });

  it("waits for the whole angle-delimited file path and keeps its open action", () => {
    const prose = "Open ";
    const link = '[Document](</Users/example/My notes (draft).md> "The (draft)")';
    const view = renderMarkdown(prose, true);
    for (let end = 1; end < link.length; end++) {
      view.rerender(<AgentMarkdown isStreaming>{prose + link.slice(0, end)}</AgentMarkdown>);
      expect(view.container.textContent?.trimEnd()).toBe("Open");
      expect(screen.queryByRole("button")).toBeNull();
    }
    view.rerender(<AgentMarkdown isStreaming>{prose + link}</AgentMarkdown>);
    fireEvent.click(screen.getByText("Document").closest("button")!);
    expect(linkHarness.openFile).toHaveBeenCalledWith("/Users/example/My notes (draft).md");
  });

  it.each([
    ["> Quote &amp; [Notes](https://example.com/notes", "Quote &"],
    ["- List [Notes](https://example.com/notes", "List"],
    ["# Heading [Notes](https://example.com/notes", "Heading"],
    ["| Item |\n| --- |\n| Table [Notes](https://example.com/notes", "ItemTable"],
    ["> Quote [Notes\n> continued](https://example.com/notes", "Quote"],
  ])("buffers links inside Markdown containers: %s", (partial, visible) => {
    const view = renderMarkdown(partial, true);
    expect(view.container.textContent?.replace(/\s+/g, " ").trim()).toBe(visible);
    expect(view.container.querySelector("a")).toBeNull();

    view.rerender(<AgentMarkdown isStreaming>{partial + ")"}</AgentMarkdown>);
    expect(view.container.querySelector("a")).not.toBeNull();
  });

  it("keeps completed links and equations visible while the next link streams", () => {
    const prefix = "[First](https://example.com/first)\n\n$$\nx^2\n$$\n\nNext ";
    const view = renderMarkdown(prefix + "[Second](https://example.com/sec", true);
    expect(screen.getByRole("link", { name: "First" })).not.toBeNull();
    expect(view.container.querySelectorAll("a")).toHaveLength(1);
    expect(view.container.querySelectorAll(".katex-display")).toHaveLength(1);
    expect(view.container.textContent).toContain("Next");
    expect(view.container.textContent).not.toContain("Second");

    view.rerender(<AgentMarkdown isStreaming>{prefix + "[Second](https://example.com/second) done."}</AgentMarkdown>);
    expect(view.container.querySelectorAll("a")).toHaveLength(2);
    expect(view.container.textContent).toContain("done.");
  });

  it("leaves code, literal brackets and earlier unfinished prose alone", () => {
    const source = "Literal [note] remains and &#91;entity bracket. `code [x](url`\n\n```md\n[Example](unfinished\n```\n\nEarlier [unfinished\n\nCurrent prose.";
    const view = renderMarkdown(source, true);
    expect(view.container.textContent).toContain("Literal [note] remains and [entity bracket.");
    expect(view.container.querySelector("code")?.textContent).toBe("code [x](url");
    expect(view.container.querySelector("pre code")?.textContent).toContain("[Example](unfinished");
    expect(view.container.textContent).toContain("Earlier [unfinished");
    expect(view.container.textContent).toContain("Current prose.");
  });

  it("preserves the usual Markdown rendering when a stream ends mid-link", () => {
    const source = "Text [unfinished](https://example.com/notes";
    const view = renderMarkdown(source, true);
    expect(view.container.textContent?.trimEnd()).toBe("Text");

    view.rerender(<AgentMarkdown>{source}</AgentMarkdown>);
    expect(view.container.textContent).toBe(source);
  });
});

describe("assistant markdown / streaming fade", () => {
  it("retains previous word spans while new words arrive and removes them when settled", () => {
    const view = renderMarkdown("Hello wo", true);
    const words = [...view.container.querySelectorAll(".stream-word")];
    expect(words.map((word) => word.textContent)).toEqual(["Hello ", "wo"]);

    view.rerender(<AgentMarkdown isStreaming>{"Hello world again"}</AgentMarkdown>);
    const updatedWords = [...view.container.querySelectorAll(".stream-word")];
    expect(updatedWords[0]).toBe(words[0]);
    expect(updatedWords[1]).toBe(words[1]);
    expect(updatedWords[1].textContent).toBe("world ");
    expect(updatedWords[2].textContent).toBe("again");

    view.rerender(<AgentMarkdown>{"Hello world again"}</AgentMarkdown>);
    expect(view.container.querySelector(".stream-word")).toBeNull();
    expect(view.container.textContent).toBe("Hello world again");
  });

  it("preserves Markdown styling and leaves code and typeset math outside the word fade", () => {
    const view = renderMarkdown(String.raw`Hello **bold text**, \(x^2\), and ` + "`literal code`.", true);
    expect(view.container.querySelector("strong")?.textContent).toBe("bold text");
    expect(view.container.querySelector("strong .stream-word")).not.toBeNull();
    expect(view.container.querySelector("code")?.textContent).toBe("literal code");
    expect(view.container.querySelector("code .stream-word")).toBeNull();
    expect(view.container.querySelector(".katex")).not.toBeNull();
    expect(view.container.querySelector(".katex .stream-word")).toBeNull();
  });

  it("fades table content without wrapping structural whitespace in spans", () => {
    const { container } = renderMarkdown("| Item |\n| --- |\n| Table content |", true);
    expect(container.querySelector("table > span, thead > span, tbody > span, tr > span")).toBeNull();
    expect(container.querySelector("td .stream-word")?.textContent).toBe("Table ");
  });
});

describe("markdownComponents / links", () => {
  it.each([
    "/atlas/page-1",
    "#/atlas/page-1",
    "http://localhost:5173/#/atlas/page-1",
  ])("opens Page reference %s through internal navigation", (href) => {
    renderMarkdown(`[Created Page](${href})`);
    const link = screen.getByRole("link", { name: "Created Page" });

    fireEvent.click(link);

    expect(linkHarness.openLink).toHaveBeenCalledWith(href);
    expect(linkHarness.openFile).not.toHaveBeenCalled();
    expect(linkHarness.openHtmlFile).not.toHaveBeenCalled();
    expect(link.querySelector("img")).toBeNull();
  });

  it("also opens Page references in document markdown", () => {
    render(<MarkdownLink href="/atlas/page-1">Related Page</MarkdownLink>);
    fireEvent.click(screen.getByRole("link", { name: "Related Page" }));
    expect(linkHarness.openLink).toHaveBeenCalledWith("/atlas/page-1");
    expect(linkHarness.openFile).not.toHaveBeenCalled();
  });

  it("opens generated HTML in the browser panel instead of the editor", () => {
    linkHarness.openHtmlFile.mockResolvedValue(undefined);
    renderMarkdown(
      "[dosyayı aç](</Users/example/Application Support/mains/runs/run-1/work/palet.html>)",
    );

    fireEvent.click(screen.getByText("dosyayı aç").closest("button")!);

    expect(linkHarness.openHtmlFile).toHaveBeenCalledWith(
      "/Users/example/Application Support/mains/runs/run-1/work/palet.html",
    );
    expect(linkHarness.openFile).not.toHaveBeenCalled();
  });

  it("decodes spaces in a Collection source file link before opening it", () => {
    renderMarkdown(
      "[Blueprint.pdf](/Users/example/Application%20Support/mains/runs/run-1/work/collection-sources/source-1/content.pdf)",
    );

    fireEvent.click(screen.getByText("Blueprint.pdf").closest("button")!);

    expect(linkHarness.openFile).toHaveBeenCalledWith(
      "/Users/example/Application Support/mains/runs/run-1/work/collection-sources/source-1/content.pdf",
    );
  });

  it("decodes reserved characters in a cited file path before opening it", () => {
    renderMarkdown(
      "[Recipe #1 (draft).pdf](/Users/example/Application%20Support/Recipe%20%231%20%28draft%29.pdf)",
    );

    fireEvent.click(screen.getByText("Recipe #1 (draft).pdf").closest("button")!);

    expect(linkHarness.openFile).toHaveBeenCalledWith(
      "/Users/example/Application Support/Recipe #1 (draft).pdf",
    );
  });

  it("derives favicon requests from the origin only", () => {
    expect(
      faviconUrlForHref(
        "https://user:secret@news.ycombinator.com/item?id=49717558#top",
      ),
    ).toBe("https://news.ycombinator.com/favicon.ico");
    expect(faviconUrlForHref("mailto:hello@example.com")).toBeNull();
    expect(faviconUrlForHref("#footnote-1")).toBeNull();
    expect(faviconUrlForHref("not a url")).toBeNull();
  });

  it("uses Figma's declared icon for Figma links without matching lookalike hosts", () => {
    expect(faviconUrlForHref("https://www.figma.com/design/file?node-id=1:2"))
      .toBe("https://static.figma.com/app/icon/2/favicon.png");
    expect(faviconUrlForHref("https://figma.com/file/abc"))
      .toBe("https://static.figma.com/app/icon/2/favicon.png");
    expect(faviconUrlForHref("https://www.figma.com.evil.example/design/file"))
      .toBe("https://www.figma.com.evil.example/favicon.ico");
  });

  it("keeps a long external URL inline with the surrounding prompt text", () => {
    const url =
      "https://www.nair.sh/guides-and-opinions/communicating-your-expertise/why-senior-developers-fail-to-communicate-their-expertise";
    renderMarkdown(`[${url}](${url}) Could you give me a summary?`);

    const link = screen.getByRole("link", { name: url });
    expect(link.tagName).toBe("A");
    expect(link.className).toContain("wrap-break-word");
    expect(link.parentElement?.tagName).toBe("P");
    expect(link.parentElement?.textContent).toBe(
      `${url} Could you give me a summary?`,
    );
    expect(link.querySelector("img")?.getAttribute("src")).toContain(
      encodeURIComponent("https://www.nair.sh/favicon.ico"),
    );
  });

  it("opens assistant web links through the in-app browser flow", () => {
    const url = "https://news.ycombinator.com/item?id=49717558";
    renderMarkdown(`[Top comment thread](${url})`);

    fireEvent.click(screen.getByRole("link", { name: "Top comment thread" }));

    expect(linkHarness.openLink).toHaveBeenCalledWith(url);
  });
});

describe("markdownComponents / task lists", () => {
  it("draws checked and unchecked GFM tasks as read-only checkboxes without bullets", () => {
    const { container } = renderMarkdown("- [x] done\n- [ ] todo");

    const items = container.querySelectorAll("li");
    expect(items).toHaveLength(2);
    for (const item of items) {
      expect(item.className).toContain("list-none");
    }
    const done = screen.getByRole<HTMLInputElement>("checkbox", { checked: true });
    const todo = screen.getByRole<HTMLInputElement>("checkbox", { checked: false });
    expect(done.disabled).toBe(true);
    expect(todo.disabled).toBe(true);
    expect(done.nextElementSibling?.querySelector("svg")).toBeTruthy();
    expect(todo.nextElementSibling?.classList.contains("border")).toBe(true);
  });
});

describe("long streaming reports", () => {
  const paragraph = "One **stable** paragraph, with punctuation. ".repeat(13);

  it("keeps selected words mounted when new regions begin without adding layout wrappers", () => {
    const view = renderMarkdown(paragraph, true);
    const word = view.container.querySelector(".stream-word")!;
    const selection = window.getSelection()!;
    selection.setBaseAndExtent(word.firstChild!, 0, word.firstChild!, 3);
    try {
      const text = paragraph + "\n\nAnother " + paragraph + "\n\nThird paragraph";
      view.rerender(<AgentMarkdown isStreaming>{text}</AgentMarkdown>);
      expect(view.container.querySelector(".stream-word")).toBe(word);
      expect(selection.toString()).toBe("One");
      const body = view.container.firstElementChild!;
      expect([...body.children].map(node => node.tagName)).toEqual(["P", "P", "P"]);
      expect(body.textContent?.split("\n")).toHaveLength(3);
      const last = body.lastElementChild;
      const boldWord = body.querySelector("strong .stream-word")!;
      selection.setBaseAndExtent(boldWord.firstChild!, 4, word.firstChild!, 0);
      view.rerender(<AgentMarkdown>{text}</AgentMarkdown>);
      expect(body.lastElementChild).toBe(last);
      expect(body.querySelector(".stream-word")).toBeNull();
      expect(selection.toString()).toBe("One stab");
      expect(selection.anchorNode).toBe(body.querySelector("strong")!.firstChild);
    } finally {
      selection.removeAllRanges();
    }
  });

  it("reopens a long report without animating all its previous words", () => {
    const view = renderMarkdown(paragraph + "\n\nNext word", true);
    const [earlier, live] = view.container.querySelectorAll("p");
    expect(earlier.querySelector(".stream-word")).toBeNull();
    expect(live.querySelector(".stream-word")?.textContent).toBe("Next ");
    view.rerender(<AgentMarkdown isStreaming>{paragraph + "\n\nNext words"}</AgentMarkdown>);
    expect(view.container.querySelector("p")).toBe(earlier);
    expect(live.textContent).toBe("Next words");
  });

  it("buffers only the trailing incomplete link and resolves late references across regions", () => {
    const start = "[Guide][doc] " + paragraph + " Earlier [incomplete\n\nAnother paragraph";
    const view = renderMarkdown(start + " [pending](https://exa", true);
    expect(view.container.textContent).toContain("Earlier [incomplete\nAnother paragraph");
    expect(view.container.textContent).not.toContain("pending");
    expect(view.container.querySelector("a")).toBeNull();
    const withDefinition = start + "\n\n[doc]: https://example.com";
    view.rerender(<AgentMarkdown isStreaming>{withDefinition}</AgentMarkdown>);
    expect(screen.getByRole("link", { name: "Guide" })).toBeTruthy();
  });

  it("matches settled history after lists, code, tables, math and an interrupted link", () => {
    const source = [
      paragraph, "Another " + paragraph, "1. First\n\n   More\n\n2. Second",
      "~~~js\n" + paragraph + "\n\nconst x = 1;\n~~~", "Table below",
      "| A | B |\n|---|---|\n| C | D |", "Equation\n\n$$\nx^2\n$$", "End [unfinished",
    ].join("\n\n");
    const view = renderMarkdown(source, true);
    expect(view.container.querySelectorAll("ol li")).toHaveLength(2);
    expect(view.container.querySelector("pre")?.textContent).toContain("const x");
    expect(view.container.querySelectorAll("table td")).toHaveLength(2);
    expect(view.container.querySelector(".katex-display")).toBeTruthy();
    expect(view.container.textContent).not.toContain("[unfinished");
    view.rerender(<AgentMarkdown>{source}</AgentMarkdown>);
    expect(view.container.innerHTML).toBe(renderMarkdown(source).container.innerHTML);
  });
});
