// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useFileContentLoader } from "./use-file-content-loader";

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  readFileText: vi.fn(),
  workspace: { selectedFile: null as { type: string; fullPath: string } | null },
}));

vi.mock("react-redux", () => {
  const store = { getState: () => ({ workspace: mocks.workspace }) };
  return { useStore: () => store };
});

vi.mock("@/lib/redux/hooks", () => ({
  useAppDispatch: () => mocks.dispatch,
}));

vi.mock("@/lib/transport", () => ({
  appApi: { fileExplorer: { readFileText: mocks.readFileText } },
}));

describe("useFileContentLoader", () => {
  afterEach(() => {
    cleanup();
    mocks.dispatch.mockClear();
    mocks.readFileText.mockReset();
    mocks.workspace.selectedFile = null;
  });

  it("does not read an image as text", () => {
    renderHook(() =>
      useFileContentLoader(
        { type: "file", fullPath: "/workspace/icon.png", extension: "png" },
        "/workspace",
      ),
    );

    expect(mocks.readFileText).not.toHaveBeenCalled();
  });

  it("ignores a file response after the workspace selects another file", async () => {
    const file = { type: "file", fullPath: "/workspace/first.ts" };
    let resolve!: (value: unknown) => void;
    mocks.workspace.selectedFile = file;
    mocks.readFileText.mockImplementationOnce(() => new Promise(settle => { resolve = settle; }));
    renderHook(() => useFileContentLoader(file, "/workspace"));
    expect(mocks.readFileText).toHaveBeenCalledExactlyOnceWith({ filePath: file.fullPath });
    mocks.dispatch.mockClear();

    // The store can change before the previous React effect is cleaned up.
    mocks.workspace.selectedFile = { type: "file", fullPath: "/workspace/second.ts" };
    await act(async () => resolve({ success: true, data: { content: "First file" } }));
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });
});
