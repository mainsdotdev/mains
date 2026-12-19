// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  spaces: [
    { id: "custom", slug: "codex", isArchived: false, sortOrder: 0 },
    { id: "codex", slug: "renamed-agent", isArchived: false, sortOrder: 1 },
    { id: "claude", slug: "claude", isArchived: false, sortOrder: 2 },
  ],
  cli: { data: { codex: true }, isFetching: false, isError: false },
  recheck: vi.fn(),
  archive: vi.fn(() => ({ unwrap: async () => undefined })),
  unarchive: vi.fn(() => ({ unwrap: async () => undefined })),
}));

vi.mock("@/lib/redux/api", () => ({
  useDetectInstalledClisQuery: () => ({ ...mocks.cli, refetch: mocks.recheck }),
  useGetSpacesQuery: () => ({ data: mocks.spaces, isFetching: false }),
  useArchiveSpaceMutation: () => [mocks.archive, { isLoading: false }],
  useUnarchiveSpaceMutation: () => [mocks.unarchive, { isLoading: false }],
}));

import { useAgentSpaces } from "./use-agent-spaces";

describe("seeded Space identity", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.spaces[1].isArchived = false;
    mocks.cli = { data: { codex: true }, isFetching: false, isError: false };
  });
  afterEach(cleanup);
  it("keeps a renamed seeded Space and excludes a custom Space with its old slug", () => {
    const { result } = renderHook(() => useAgentSpaces());
    expect([...result.current.spacesById.keys()]).toEqual(["codex", "claude"]);
    expect(result.current.spacesById.get("codex")?.id).toBe("codex");
    expect(result.current.visibleAgentCount).toBe(2);
  });
  it("toggles the seeded id even when a duplicate slug arrives first", async () => {
    const { result } = renderHook(() => useAgentSpaces());
    await result.current.toggleAgent("codex");
    expect(mocks.archive).toHaveBeenCalledWith("codex");
    expect(mocks.archive).not.toHaveBeenCalledWith("custom");
  });

  it.each([
    { data: { codex: false }, isFetching: false, isError: false },
    { data: { codex: true }, isFetching: true, isError: false },
    { data: { codex: true }, isFetching: false, isError: true },
  ])("prevents activation without a confirmed CLI (%o)", async (cli) => {
    mocks.spaces[1].isArchived = true;
    mocks.cli = cli;
    const { result } = renderHook(() => useAgentSpaces());
    await result.current.toggleAgent("codex");
    expect(mocks.unarchive).not.toHaveBeenCalled();
  });

  it("refreshes detection when the backend rejects activation", async () => {
    mocks.spaces[1].isArchived = true;
    mocks.unarchive.mockReturnValueOnce({ unwrap: async () => { throw new Error("CLI missing"); } });
    const { result } = renderHook(() => useAgentSpaces());
    await expect(result.current.toggleAgent("codex")).rejects.toThrow("CLI missing");
    expect(mocks.recheck).toHaveBeenCalledOnce();
  });
});
