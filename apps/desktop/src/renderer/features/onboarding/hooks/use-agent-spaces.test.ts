// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  spaces: [
    { id: "custom", slug: "codex", isArchived: false, sortOrder: 0 },
    { id: "codex", slug: "renamed-agent", isArchived: false, sortOrder: 1 },
    { id: "claude", slug: "claude", isArchived: false, sortOrder: 2 },
  ],
  archive: vi.fn(() => ({ unwrap: async () => undefined })),
  unarchive: vi.fn(() => ({ unwrap: async () => undefined })),
}));

vi.mock("@/lib/redux/api", () => ({
  useGetSpacesQuery: () => ({ data: mocks.spaces, isFetching: false }),
  useArchiveSpaceMutation: () => [mocks.archive, { isLoading: false }],
  useUnarchiveSpaceMutation: () => [mocks.unarchive, { isLoading: false }],
}));

import { useAgentSpaces } from "./use-agent-spaces";

describe("seeded Space identity", () => {
  beforeEach(() => vi.clearAllMocks());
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
});
