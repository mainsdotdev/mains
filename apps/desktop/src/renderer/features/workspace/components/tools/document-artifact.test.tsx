// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DocumentArtifact } from "./document-artifact";
import { documentPreviewLimit } from "@mains/contracts/output-files";

const open = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/use-document-viewer", () => ({ useDocumentViewer: () => ({ open }) }));
vi.mock("@/features/atlas/hooks/use-save-to-atlas", () => ({ useSaveToAtlas: () => ({ save: vi.fn(), saving: false }) }));
vi.mock("@/lib/redux/api", () => ({ useLazyGetAppsForFileQuery: () => [vi.fn(), { data: [], isFetching: false }] }));
vi.mock("@/lib/platform", () => ({ useCapabilities: () => ({ revealInFolder: true }) }));
afterEach(() => { cleanup(); open.mockClear(); vi.unstubAllGlobals(); });

describe("document artifact actions", () => {
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  });

  it("omits Save to Atlas for videos and keeps the other file actions", () => {
    render(<DocumentArtifact runId="run" absPath="/tmp/intro.mp4" fileName="intro.mp4" docType="video" />);
    fireEvent.click(screen.getByRole("button", { name: "Open" }));

    expect(screen.queryByRole("menuitem", { name: "Save to Atlas" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Open in Mains" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Save a copy…" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: /Show in Finder/ })).toBeTruthy();
  });

  it("still offers Save to Atlas for generated documents", () => {
    render(<DocumentArtifact runId="run" absPath="/tmp/report.pdf" fileName="report.pdf" docType="pdf" />);
    fireEvent.click(screen.getByRole("button", { name: "Open" }));

    expect(screen.getByRole("menuitem", { name: "Save to Atlas" })).toBeTruthy();
  });
});

describe("document artifact preview limits", () => {
  it.each(["pptx", "docx", "pdf", "md"] as const)("keeps an oversized %s downloadable and forwards its size to the viewer", (docType) => {
    const byteSize = documentPreviewLimit(docType) + 1;
    render(<DocumentArtifact absPath={`/tmp/report.${docType}`} fileName={`report.${docType}`} docType={docType} byteSize={byteSize} />);
    expect(screen.getByText(/Too large for inline preview/)).toBeTruthy();
    fireEvent.click(screen.getByText(`report.${docType}`));
    expect(open).toHaveBeenCalledWith({ path: `/tmp/report.${docType}`, fileName: `report.${docType}`, docType, byteSize });
    expect(screen.getByRole("button", { name: "Open" })).toBeTruthy();
  });
});
