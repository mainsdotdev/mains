// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReviewBranchDiff, ReviewCommitList, ReviewDiff } from "@mains/contracts/review-diff";
import workspaceReducer, { addContextItem, setReviewFileReviewed } from "@/lib/redux/slices/workspaceSlice";
import backendsReducer from "@/lib/redux/slices/backendsSlice";
import appSettingsReducer from "@/lib/redux/slices/appSettingsSlice";
import { workspaceReviewKey } from "../../../../shared/ui-state-keys";
import { reviewFiles } from "../lib/review-diff";
import { WorkspaceReview } from "./workspace-review";

const query = vi.hoisted(() => ({
  currentData: undefined as { diffText: string; files: string[] } | null | undefined,
  isFetching: false,
}));
const branchQuery = vi.hoisted(() => ({
  currentData: undefined as ReviewBranchDiff | undefined,
  isFetching: false, isError: false, error: undefined as unknown,
}));
const useBranchDiff = vi.hoisted(() => vi.fn());
const commitsQuery = vi.hoisted(() => ({
  currentData: undefined as ReviewCommitList | undefined, isFetching: false, isError: false, error: undefined as unknown,
}));
const commitDiffs = vi.hoisted(() => ({ bySha: {} as Record<string, ReviewDiff>, error: undefined as unknown }));
const useCommitDiff = vi.hoisted(() => vi.fn());
const resyncWorkspaceDiff = vi.hoisted(() => vi.fn(() => ({ unwrap: () => Promise.resolve(null) })));
const virtualizer = vi.hoisted(() => ({ markDOMDirty: vi.fn(), scrollTo: vi.fn(), getOffsetInScrollContainer: () => 0 }));
vi.mock("@/lib/redux/api", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/redux/api")>(),
  useGetLatestWorkspaceDiffQuery: () => query,
  useGetBranchDiffQuery: (...args: unknown[]) => { useBranchDiff(...args); return branchQuery; },
  useGetReviewCommitsQuery: () => commitsQuery,
  useGetCommitDiffQuery: (arg: { sha: string }, options: { skip: boolean }) => {
    useCommitDiff(arg, options);
    return { currentData: options.skip ? undefined : commitDiffs.bySha[arg.sha], isFetching: false, isError: !options.skip && !!commitDiffs.error, error: commitDiffs.error };
  },
  useResyncWorkspaceDiffMutation: () => [resyncWorkspaceDiff, { isLoading: false }],
}));
vi.mock("@pierre/diffs/react", () => ({
  FileDiff: ({ fileDiff }: { fileDiff: { name: string } }) => <div data-testid={`diff-${fileDiff.name}`} />,
  Virtualizer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  useVirtualizer: () => virtualizer,
}));
vi.mock("./review-diff-provider", () => ({ ReviewDiffProvider: ({ children }: { children: ReactNode }) => children }));
vi.mock("../hooks/use-review-panel-transition", () => ({
  useReviewPanelTransition: () => ({ anchorRef: { current: null }, expandedBoundsRef: { current: null }, panelStyle: {}, headerStyle: {}, bodyStyle: {} }),
}));
vi.mock("@/hooks/use-is-dark-mode", () => ({ useIsDarkMode: () => false }));

const patch = (path: string, value = "new") => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+${value}\n`;
const snapshot = (value = "new") => ({ diffText: patch("a.ts", value) + patch("b.ts"), files: ["a.ts", "b.ts"] });
const props = {
  workspaceId: "ws", rootPath: "/repo", isExpanded: false, onToggleExpanded: () => {},
  chatVisible: false, onToggleChat: () => {}, setChatHost: () => {}, onCommentAdded: () => {},
};
const setup = () => {
  const store = configureStore({ reducer: { workspace: workspaceReducer, backends: backendsReducer, appSettings: appSettingsReducer } });
  const view = (overrides: Partial<typeof props> = {}) => <Provider store={store}><WorkspaceReview {...props} {...overrides} /></Provider>;
  return { store, view };
};
const branchDiff = (overrides: Partial<ReviewBranchDiff> = {}): ReviewBranchDiff => ({
  baseBranch: "main", diffText: patch("a.ts", "branch") + patch("committed.ts"), files: ["a.ts", "committed.ts"],
  additions: 1204, deletions: 310, omittedFiles: 0, ...overrides,
});
const SHA = { newest: "a".repeat(40), older: "b".repeat(40) };
const commitList = (overrides: Partial<ReviewCommitList> = {}): ReviewCommitList => ({ baseBranch: "main", commits: [
  { sha: SHA.newest, subject: "fix: newest", author: "Ada", committedAt: "2026-01-02T00:00:00Z" },
  { sha: SHA.older, subject: "feat: older", author: "Ada", committedAt: "2026-01-01T00:00:00Z" },
], ...overrides });
const commitDiff = (path: string, additions = 1): ReviewDiff => ({ diffText: patch(path), files: [path], additions, deletions: 1, omittedFiles: 0 });
const pickCommit = (name: RegExp) => {
  fireEvent.click(screen.getByRole("button", { name: "Commit to review" }));
  fireEvent.click(screen.getByRole("option", { name }));
};
const showSource = (name: "Uncommitted" | "Branch" | "Commits") => {
  fireEvent.click(screen.getByRole("button", { name: "Changes to review" }));
  fireEvent.click(screen.getByRole("option", { name }));
};
beforeEach(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  query.currentData = snapshot(); query.isFetching = false;
  Object.assign(branchQuery, { currentData: branchDiff(), isFetching: false, isError: false, error: undefined });
  Object.assign(commitsQuery, { currentData: commitList(), isFetching: false, isError: false, error: undefined });
  Object.assign(commitDiffs, { bySha: { [SHA.newest]: commitDiff("newest.ts", 42), [SHA.older]: commitDiff("older.ts") }, error: undefined });
  resyncWorkspaceDiff.mockClear(); useBranchDiff.mockClear(); useCommitDiff.mockClear();
});
afterEach(cleanup);

describe("workspace reviewed files", () => {
  it("resyncs on each Review opening without resyncing for file or layout interactions", () => {
    const { view } = setup();
    const first = render(view());
    expect(resyncWorkspaceDiff).toHaveBeenCalledExactlyOnceWith("ws");
    fireEvent.click(screen.getByRole("checkbox", { name: "Reviewed a.ts" }));
    fireEvent.click(screen.getByRole("button", { name: "Toggle changes in a.ts" }));
    first.rerender(view({ isExpanded: true }));
    expect(resyncWorkspaceDiff).toHaveBeenCalledTimes(1);
    first.unmount();
    render(view());
    expect(resyncWorkspaceDiff).toHaveBeenCalledTimes(2);
    expect(resyncWorkspaceDiff).toHaveBeenLastCalledWith("ws");
  });

  it("resyncs the new workspace when the Review target changes", () => {
    const { view } = setup();
    const { rerender } = render(view());
    rerender(view({ workspaceId: "ws-2" }));
    expect(resyncWorkspaceDiff.mock.calls).toEqual([["ws"], ["ws-2"]]);
  });

  it("collapses a reviewed file, persists a manual reopen and expands when unchecked", () => {
    const { store, view } = setup();
    const first = render(view());
    const toggle = screen.getByRole("button", { name: "Toggle changes in a.ts" });
    const checkbox = screen.getByRole("checkbox", { name: "Reviewed a.ts" }) as HTMLInputElement;
    expect(checkbox.closest("button")).toBeNull();
    fireEvent.click(checkbox);
    expect(checkbox.checked).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("diff-a.ts")).toBeNull();
    expect(screen.getByText("2 files · 1 reviewed")).toBeTruthy();
    fireEvent.click(toggle);
    expect(screen.getByTestId("diff-a.ts")).toBeTruthy();
    expect(checkbox.checked).toBe(true);
    first.unmount();
    render(view());
    expect((screen.getByRole("checkbox", { name: "Reviewed a.ts" }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole("button", { name: "Toggle changes in a.ts" }).getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Toggle changes in a.ts" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Reviewed a.ts" }));
    expect(screen.getByText("2 files · 0 reviewed")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Toggle changes in a.ts" }).getAttribute("aria-expanded")).toBe("true");
    expect(store.getState().workspace.reviewFileStatesByWorkspace).toEqual({});
  });

  it("unchecks only the changed file when a fresh diff arrives", () => {
    const { store, view } = setup();
    const { rerender } = render(view());
    fireEvent.click(screen.getByRole("checkbox", { name: "Reviewed a.ts" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Reviewed b.ts" }));
    query.currentData = snapshot("changed");
    rerender(view());
    expect((screen.getByRole("checkbox", { name: "Reviewed a.ts" }) as HTMLInputElement).checked).toBe(false);
    expect((screen.getByRole("checkbox", { name: "Reviewed b.ts" }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole("button", { name: "Toggle changes in a.ts" }).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("button", { name: "Toggle changes in b.ts" }).getAttribute("aria-expanded")).toBe("false");
    expect(Object.keys(store.getState().workspace.reviewFileStatesByWorkspace[workspaceReviewKey(null, "ws")])).toEqual(["b.ts"]);
  });

  it("retains marks while loading, then clears them for an authoritative empty diff", () => {
    const { store, view } = setup();
    const file = reviewFiles(snapshot().diffText, ["a.ts"])[0];
    act(() => store.dispatch(setReviewFileReviewed({ backendId: null, workspaceId: "ws", path: file.path, patchId: file.patchId, reviewed: true })));
    query.currentData = undefined;
    query.isFetching = true;
    const { rerender } = render(view());
    const key = workspaceReviewKey(null, "ws");
    expect(store.getState().workspace.reviewFileStatesByWorkspace[key]).toBeTruthy();
    query.currentData = null;
    query.isFetching = false;
    rerender(view());
    expect(store.getState().workspace.reviewFileStatesByWorkspace[key]).toBeUndefined();
  });

  it("retains manual collapse choices and reviewed auto-collapse after remount", () => {
    const { view } = setup();
    const first = render(view());
    fireEvent.click(screen.getByRole("checkbox", { name: "Reviewed a.ts" }));
    fireEvent.click(screen.getByRole("button", { name: "Toggle changes in b.ts" }));
    first.unmount();
    render(view());
    expect(screen.queryByTestId("diff-a.ts")).toBeNull();
    expect(screen.queryByTestId("diff-b.ts")).toBeNull();
    expect((screen.getByRole("checkbox", { name: "Reviewed b.ts" }) as HTMLInputElement).checked).toBe(false);
  });

  it("persists opening a reviewed file through the jump-to-file toolbar", () => {
    const { view } = setup();
    const first = render(view());
    fireEvent.click(screen.getByRole("checkbox", { name: "Reviewed a.ts" }));
    fireEvent.click(screen.getByRole("button", { name: "Jump to file" }));
    fireEvent.click(screen.getByRole("option", { name: "a.ts" }));
    expect(screen.getByTestId("diff-a.ts")).toBeTruthy();
    expect((screen.getByRole("checkbox", { name: "Reviewed a.ts" }) as HTMLInputElement).checked).toBe(true);
    first.unmount();
    render(view());
    expect(screen.getByTestId("diff-a.ts")).toBeTruthy();
  });

  it("disables reviewed marking when the snapshot contains no verifiable file version", () => {
    query.currentData = { diffText: "", files: ["missing.bin"] };
    const { view } = setup();
    render(view());
    expect((screen.getByRole("checkbox", { name: "Review unavailable for missing.bin" }) as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText("Review unavailable")).toBeTruthy();
  });
});

describe("review branch source", () => {
  it("opens on uncommitted changes and reads the branch only when it is picked", () => {
    const { view } = setup();
    render(view());
    expect(useBranchDiff.mock.calls.every(([, options]) => options.skip)).toBe(true);
    showSource("Branch");
    expect(useBranchDiff).toHaveBeenLastCalledWith("ws", expect.objectContaining({ skip: false }));
    expect(screen.getByText("vs main · 2 files · 0 reviewed")).toBeTruthy();
    expect(screen.getByText("+1,204")).toBeTruthy();
    expect(screen.getByText("-310")).toBeTruthy();
    expect(screen.getByTestId("diff-committed.ts")).toBeTruthy();
    expect(screen.queryByTestId("diff-b.ts")).toBeNull();
    // The stored uncommitted diff behind the session panel is not recomputed.
    expect(resyncWorkspaceDiff).toHaveBeenCalledTimes(1);
  });

  it("keeps each source's reviewed marks when switching back and forth", () => {
    const { store, view } = setup();
    render(view());
    fireEvent.click(screen.getByRole("checkbox", { name: "Reviewed b.ts" }));
    showSource("Branch");
    fireEvent.click(screen.getByRole("checkbox", { name: "Reviewed committed.ts" }));
    showSource("Uncommitted");
    expect((screen.getByRole("checkbox", { name: "Reviewed b.ts" }) as HTMLInputElement).checked).toBe(true);
    showSource("Branch");
    expect((screen.getByRole("checkbox", { name: "Reviewed committed.ts" }) as HTMLInputElement).checked).toBe(true);
    const saved = store.getState().workspace.reviewFileStatesByWorkspace;
    expect(Object.keys(saved[workspaceReviewKey(null, "ws")])).toEqual(["b.ts"]);
    expect(Object.keys(saved[workspaceReviewKey(null, "ws", "branch")])).toEqual(["committed.ts"]);
  });

  it("does not call a comment outdated because it belongs to the other source", () => {
    const { store, view } = setup();
    const file = reviewFiles(branchDiff().diffText, []).find((entry) => entry.path === "committed.ts")!;
    act(() => { store.dispatch(addContextItem({ kind: "review", id: "c1", workspaceId: "ws", filePath: "committed.ts",
      absolutePath: "/repo/committed.ts", side: "additions", lineNumber: 1, lineText: "new", patchId: file.patchId,
      comment: "Why?", baseBranch: "main" })); });
    render(view());
    expect(screen.queryByText(/refers to an earlier diff/)).toBeNull();
    showSource("Branch");
    expect(screen.queryByText(/refers to an earlier diff/)).toBeNull();
    act(() => { branchQuery.currentData = branchDiff({ diffText: patch("a.ts"), files: ["a.ts"] }); });
    showSource("Uncommitted");
    showSource("Branch");
    expect(screen.getByText(/1 comment refers to an earlier diff/)).toBeTruthy();
  });

  it("explains a failed comparison instead of reporting no changes", () => {
    Object.assign(branchQuery, { currentData: undefined, isError: true, error: 'Could not compare this branch with "main".' });
    const { view } = setup();
    render(view());
    showSource("Branch");
    expect(screen.getByRole("alert").textContent).toBe('Could not compare this branch with "main".');
    expect(screen.queryByText("No changes detected.")).toBeNull();
  });

  it("lists files left out of a very large diff", () => {
    branchQuery.currentData = branchDiff({ files: ["a.ts", "committed.ts", "huge.lock"], omittedFiles: 1 });
    const { view } = setup();
    render(view());
    showSource("Branch");
    expect(screen.getByText(/The largest file is listed without changes/)).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Review unavailable for huge.lock" })).toBeTruthy();
  });
});

describe("review commit source", () => {
  const reviewed = (path: string) => (screen.getByRole("checkbox", { name: `Reviewed ${path}` }) as HTMLInputElement).checked;

  it("opens the newest commit and switches to the one that is picked", () => {
    const { view } = setup();
    render(view());
    expect(screen.queryByRole("button", { name: "Commit to review" })).toBeNull();
    expect(useCommitDiff.mock.calls.every(([, options]) => options.skip)).toBe(true);
    showSource("Commits");
    expect(screen.getByRole("button", { name: "Commit to review" }).textContent).toContain("fix: newest");
    expect(screen.getByTestId("diff-newest.ts")).toBeTruthy();
    expect(screen.getByText("+42")).toBeTruthy();
    pickCommit(/feat: older/);
    expect(screen.getByTestId("diff-older.ts")).toBeTruthy();
    expect(screen.queryByTestId("diff-newest.ts")).toBeNull();
    expect(screen.getByText("1 file · 0 reviewed")).toBeTruthy();
    // The stored uncommitted diff behind the session panel is not recomputed.
    expect(resyncWorkspaceDiff).toHaveBeenCalledTimes(1);
  });

  it("names the base the commits are not on, or says they are recent history", () => {
    const { view } = setup();
    const { rerender } = render(view());
    showSource("Commits");
    fireEvent.click(screen.getByRole("button", { name: "Commit to review" }));
    expect(screen.getByRole("group", { name: "Since main" })).toBeTruthy();
    expect(screen.getByRole("option", { name: /aaaaaaa · Ada/ })).toBeTruthy();
    commitsQuery.currentData = commitList({ baseBranch: null });
    rerender(view({ isExpanded: true }));
    expect(screen.getByRole("group", { name: "Recent commits" })).toBeTruthy();
  });

  it("remembers each commit's marks in this Review without saving them", () => {
    const { store, view } = setup();
    render(view());
    showSource("Commits");
    fireEvent.click(screen.getByRole("checkbox", { name: "Reviewed newest.ts" }));
    expect(screen.queryByTestId("diff-newest.ts")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Toggle changes in newest.ts" }));
    expect(screen.getByTestId("diff-newest.ts")).toBeTruthy();
    expect(reviewed("newest.ts")).toBe(true);
    pickCommit(/feat: older/);
    expect(reviewed("older.ts")).toBe(false);
    pickCommit(/fix: newest/);
    expect(reviewed("newest.ts")).toBe(true);
    showSource("Uncommitted");
    showSource("Commits");
    expect(reviewed("newest.ts")).toBe(true);
    expect(store.getState().workspace.reviewFileStatesByWorkspace).toEqual({});
  });

  it("moves to the newest commit when the picked one was rewritten", () => {
    const { view } = setup();
    const { rerender } = render(view());
    showSource("Commits");
    pickCommit(/feat: older/);
    commitsQuery.currentData = commitList({ commits: commitList().commits.slice(0, 1) });
    rerender(view({ isExpanded: true }));
    expect(screen.getByTestId("diff-newest.ts")).toBeTruthy();
  });

  it("tells apart no commits, an empty commit and a failed read", () => {
    const { view } = setup();
    const { rerender } = render(view());
    showSource("Commits");
    commitDiffs.bySha[SHA.newest] = { diffText: "", files: [], additions: 0, deletions: 0, omittedFiles: 0 };
    rerender(view({ isExpanded: true }));
    expect(screen.getByText("This commit changes no files.")).toBeTruthy();
    commitDiffs.error = "Workspace has no root path";
    rerender(view({ isExpanded: false }));
    expect(screen.getByRole("alert").textContent).toBe("Workspace has no root path");
    commitDiffs.error = undefined;
    commitsQuery.currentData = { commits: [], baseBranch: null };
    rerender(view({ isExpanded: true }));
    expect(screen.getByText("No commits yet.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Commit to review" })).toBeNull();
  });
});
