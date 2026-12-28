import { describe, it, expect } from "vitest";
import reducer, {
  activateWorkspaceView,
  openReviewTab,
  closeReviewTab,
  closeRunTab,
  detachAssistantRun,
  setReviewRunId,
  setReviewFileReviewed,
  setReviewFileCollapsed,
  reconcileReviewFileStates,
  addContextItem,
  addContextItemForKey,
  clearContextItems,
  forgetRunUiState,
  forgetWorkspaceUiState,
  closeProviderAuthTerminal,
  markProviderAuthCommandSent,
  openProviderAuthTerminal,
  removeContextItem,
  setActiveTab,
  setPendingRunId,
  setComposerContextKey,
  setDraftText,
  setSelectedFile,
  toggleExplorerPath,
} from "./workspaceSlice";
import type { ContextItem } from "@/features/workspace/lib/composer-context";
import { runOwnerKey, workspaceReviewKey } from "../../../../shared/ui-state-keys";

describe("workspaceSlice — provider auth terminal", () => {
  it("joins duplicate opens without rearming an acknowledged command", () => {
    const request = { providerId: "codex", command: "codex login" };
    const first = reducer(undefined, openProviderAuthTerminal(request));
    const acknowledged = reducer(first, markProviderAuthCommandSent(first.providerAuthTerminal!.id));
    const duplicate = reducer(acknowledged, openProviderAuthTerminal(request));
    expect(duplicate.providerAuthTerminal).toEqual(acknowledged.providerAuthTerminal);
    expect(duplicate.providerAuthTerminal?.pendingCommand).toBeNull();
  });

  it("uses a fresh identity when sign-in is reopened and ignores a late close callback", () => {
    const request = { providerId: "codex", command: "codex login" };
    const first = reducer(undefined, openProviderAuthTerminal(request));
    const closed = reducer(first, closeProviderAuthTerminal());
    const replacement = reducer(closed, openProviderAuthTerminal(request));
    expect(replacement.providerAuthTerminal?.id).not.toBe(first.providerAuthTerminal?.id);
    const stale = reducer(replacement, closeProviderAuthTerminal(first.providerAuthTerminal!.id));
    expect(stale.providerAuthTerminal).toEqual(replacement.providerAuthTerminal);
  });
  it("keeps a replacement sign-in command pending when an older terminal acknowledges", () => {
    const first = reducer(undefined, openProviderAuthTerminal({ providerId: "codex", command: "codex login" }));
    const oldId = first.providerAuthTerminal?.id;
    const second = reducer(first, openProviderAuthTerminal({ providerId: "claude_code", command: "claude auth login" }));
    const settled = reducer(second, markProviderAuthCommandSent(oldId));
    expect(settled.providerAuthTerminal?.pendingCommand).toBe("claude auth login");
  });
  const opened = () =>
    reducer(
      undefined,
      openProviderAuthTerminal({
        providerId: "claude_code",
        command: "claude auth login",
      }),
    );

  it("opens with a command for exactly one provider", () => {
    expect(opened().providerAuthTerminal).toMatchObject({
      providerId: "claude_code",
      pendingCommand: "claude auth login",
    });
  });

  it("keeps the terminal open after the queued command is sent", () => {
    const initial = opened();
    const state = reducer(initial, markProviderAuthCommandSent(initial.providerAuthTerminal!.id));
    expect(state.providerAuthTerminal).toMatchObject({
      providerId: "claude_code",
      pendingCommand: null,
    });
  });

  it("clears the terminal and any pending command when closed", () => {
    const state = reducer(opened(), closeProviderAuthTerminal());
    expect(state.providerAuthTerminal).toBeNull();
  });

  it("does not carry an auth terminal across provider switches", () => {
    const state = reducer(
      opened(),
      activateWorkspaceView({ key: "codex/space/ws-a", workspaceId: "ws-a", providerId: "codex" }),
    );
    expect(state.providerAuthTerminal).toBeNull();
  });
});

// Six kinds of attachment, one list. The reducers stay generic by delegating
// identity to `composer-context.ts`; these cover the wiring between them.
describe("workspaceSlice — composer context", () => {
  const file = (fullPath: string): ContextItem => ({
    kind: "file",
    name: fullPath.split("/").pop() ?? fullPath,
    fullPath,
    type: "file",
  });
  const skill = (name: string): ContextItem => ({ kind: "skill", name });

  const withItems = (...items: ContextItem[]) => {
    let state = reducer(undefined, clearContextItems());
    for (const item of items) state = reducer(state, addContextItem(item));
    return state;
  };

  it("attaches items in the order they arrive, across kinds", () => {
    const state = withItems(file("/repo/a.ts"), skill("reviewer"), file("/repo/b.ts"));
    expect(state.contextItems.map((i) => i.kind)).toEqual(["file", "skill", "file"]);
  });

  it("ignores a re-add of something already attached", () => {
    const state = withItems(file("/repo/a.ts"), file("/repo/a.ts"));
    expect(state.contextItems).toHaveLength(1);
  });

  it("removes only the addressed kind, even when keys collide", () => {
    // A skill named after a path is contrived, but the reducer must not rely
    // on keys being unique across kinds.
    const state = reducer(
      withItems(file("/repo/a.ts"), skill("/repo/a.ts")),
      removeContextItem({ kind: "file", key: "/repo/a.ts" }),
    );
    expect(state.contextItems).toHaveLength(1);
    expect(state.contextItems[0].kind).toBe("skill");
  });

  it("leaves the list alone when the key matches nothing", () => {
    const before = withItems(file("/repo/a.ts"));
    const after = reducer(before, removeContextItem({ kind: "file", key: "/repo/z.ts" }));
    expect(after.contextItems).toHaveLength(1);
  });

  it("clears every kind at once", () => {
    const state = reducer(
      withItems(file("/repo/a.ts"), skill("reviewer")),
      clearContextItems(),
    );
    expect(state.contextItems).toEqual([]);
  });
});

describe("workspaceSlice — saved workspace views", () => {
  const activate = (key: string, workspaceId: string) =>
    activateWorkspaceView({ key, workspaceId, providerId: "codex" });

  it("keeps the last owned workspace when visiting a Bridge workspace", () => {
    let state = reducer(undefined, activate("space/local", "local"));
    state = reducer(state, activateWorkspaceView({
      key: "space/replica", workspaceId: "replica", providerId: "codex", rememberWorkspace: false,
    }));
    expect(state.activeWorkspaceId).toBe("replica");
    expect(state.activeWorkspaceIdByProvider.codex).toBe("local");
  });

  it("remembers explicitly open chats per workspace, deduplicates selection and preserves closed-chat drafts", () => {
    let state = reducer(undefined, activate("space/ws-a", "ws-a"));
    state = reducer(state, setActiveTab("run-a"));
    state = reducer(state, setActiveTab("run-a"));
    state = reducer(state, setActiveTab("run-b"));
    state = reducer(state, setDraftText({ key: "draft-b", text: "unsent" }));
    state = reducer(state, setActiveTab("run-a"));
    state = reducer(state, closeRunTab("run-b"));
    expect(state.openRunIds).toEqual(["run-a"]);
    expect(state.draftTextByKey["draft-b"]).toBe("unsent");
    state = reducer(state, activate("space/ws-b", "ws-b"));
    state = reducer(state, setActiveTab("other-workspace-run"));
    state = reducer(state, activate("space/ws-a", "ws-a"));
    expect(state.openRunIds).toEqual(["run-a"]);
    expect(state.activeTab).toBe("run-a");
  });

  it("restores the selected file, tab, and expanded folders for each workspace", () => {
    let state = reducer(undefined, activate("space/ws-a", "ws-a"));
    state = reducer(state, setSelectedFile({ name: "a.ts", fullPath: "/a/a.ts", type: "file" }));
    state = reducer(state, toggleExplorerPath("/a"));
    state = reducer(state, setActiveTab("run-a"));
    state = reducer(state, activate("space/ws-b", "ws-b"));
    expect(state.selectedFile).toBeNull();
    expect(state.activeTab).toBe("editor");
    state = reducer(state, setActiveTab("run-b"));
    state = reducer(state, activate("space/ws-a", "ws-a"));
    expect(state.selectedFile?.fullPath).toBe("/a/a.ts");
    expect(state.explorerExpandedPaths).toEqual(["/a"]);
    expect(state.activeTab).toBe("run-a");
    state = reducer(state, activate("space/ws-b", "ws-b"));
    expect(state.activeTab).toBe("run-b");
  });

  it("does not restore generated diff files whose content is transient", () => {
    let state = reducer(undefined, activate("space/ws-a", "ws-a"));
    state = reducer(state, setSelectedFile({ name: "diff", fullPath: "/a/diff", type: "file", extension: "diff" }));
    state = reducer(state, activate("space/ws-b", "ws-b"));
    state = reducer(state, activate("space/ws-a", "ws-a"));
    expect(state.selectedFile).toBeNull();
  });

  it("keeps an intentionally selected editor tab when revisiting a workspace", () => {
    let state = reducer(undefined, activate("space/ws-a", "ws-a"));
    expect(state.workspaceViewNeedsDefaultRun).toBe(true);
    state = reducer(state, setActiveTab("run-a"));
    state = reducer(state, setActiveTab("editor"));
    state = reducer(state, activate("space/ws-b", "ws-b"));
    state = reducer(state, activate("space/ws-a", "ws-a"));
    expect(state.activeTab).toBe("editor");
    expect(state.workspaceViewNeedsDefaultRun).toBe(false);
  });

  it("separates providers in the same physical workspace", () => {
    let state = reducer(
      undefined,
      activateWorkspaceView({ key: "claude/space/ws-a", workspaceId: "ws-a", providerId: "claude" }),
    );
    state = reducer(state, setActiveTab("claude-run"));
    state = reducer(
      state,
      activateWorkspaceView({ key: "codex/space/ws-a", workspaceId: "ws-a", providerId: "codex" }),
    );
    expect(state.activeTab).toBe("editor");
    state = reducer(
      state,
      activateWorkspaceView({ key: "claude/space/ws-a", workspaceId: "ws-a", providerId: "claude" }),
    );
    expect(state.activeTab).toBe("claude-run");
  });
});

describe("workspaceSlice — composer owners", () => {
  const file: ContextItem = { kind: "file", name: "a.ts", fullPath: "/a.ts", type: "file" };

  it("keeps draft text and attachments with their conversation in the live renderer", () => {
    let state = reducer(undefined, setComposerContextKey("chat-a"));
    state = reducer(state, setDraftText({ key: "chat-a", text: "unfinished" }));
    state = reducer(state, addContextItem(file));
    state = reducer(state, setComposerContextKey("chat-b"));
    expect(state.contextItems).toEqual([]);
    state = reducer(state, setComposerContextKey("chat-a"));
    expect(state.contextItems).toEqual([file]);
    expect(state.draftTextByKey["chat-a"]).toBe("unfinished");
  });

  it("places an asynchronous browser selection in the chat that produced it", () => {
    let state = reducer(undefined, setComposerContextKey("chat-b"));
    state = reducer(state, addContextItemForKey({ key: "chat-a", item: file }));
    expect(state.contextItems).toEqual([]);
    state = reducer(state, setComposerContextKey("chat-a"));
    expect(state.contextItems).toEqual([file]);
  });

  it("carries a global Appshot to the next chat while leaving files with their owner", () => {
    const appshot: ContextItem = {
      kind: "appshot", id: "cap-1", appName: "Browser", bundleIdentifier: null,
      windowTitle: "Page", timestamp: "2026-09-23T00:00:00Z",
      screenshotPath: "/tmp/cap.png", screenshotCaptureName: "cap.png",
      screenshotMimeType: "image/png", accessibilityText: "",
      accessibilityStatus: "captured", accessibilityTruncated: false,
    };
    let state = reducer(undefined, setComposerContextKey("chat-a"));
    state = reducer(state, addContextItem(file));
    state = reducer(state, addContextItem(appshot));
    state = reducer(state, setComposerContextKey("chat-b"));
    expect(state.contextItems).toEqual([appshot]);
    state = reducer(state, setComposerContextKey("chat-a"));
    expect(state.contextItems).toEqual([file, appshot]);
  });
});

describe("workspaceSlice — deleted UI owners", () => {
  const viewA = JSON.stringify(["local", "space", "codex", "developer", "ws-a"]);
  const viewB = JSON.stringify(["local", "space", "codex", "developer", "ws-b"]);
  const draftA = JSON.stringify(["local", "draft", "space", "codex", "developer", "ws-a", null]);
  const runA = runOwnerKey("local", "run-a");
  const runB = runOwnerKey("local", "run-b");

  it("detaches assistant chats from workspace selections and saved tabs while preserving their drafts and other backends", () => {
    const remoteView = JSON.stringify(["remote", "space", "codex", "developer", "ws-a"]);
    let state = reducer(undefined, activateWorkspaceView({ key: remoteView, workspaceId: "ws-a", providerId: "codex" }));
    state = reducer(state, setActiveTab("run-a"));
    state = reducer(state, activateWorkspaceView({ key: viewA, workspaceId: "ws-a", providerId: "codex" }));
    state = reducer(state, setActiveTab("run-a"));
    state = reducer(state, setDraftText({ key: runA, text: "keep assistant draft" }));
    state = reducer(state, activateWorkspaceView({ key: viewB, workspaceId: "ws-b", providerId: "codex" }));
    state = reducer(state, setActiveTab("run-a"));
    state = reducer(state, setPendingRunId("run-a"));

    state = reducer(state, detachAssistantRun({ backendId: "local", runId: "run-a" }));

    expect(state.activeTab).toBe("editor");
    expect(state.openRunIds).toEqual([]);
    expect(state.pendingRunId).toBeNull();
    expect(state.workspaceViews[viewA].activeTab).toBe("editor");
    expect(state.workspaceViews[viewA].openRunIds).toEqual([]);
    expect(state.workspaceViews[remoteView].activeTab).toBe("run-a");
    expect(state.draftTextByKey[runA]).toBe("keep assistant draft");

    state = reducer(state, setActiveTab("run-b"));
    state = reducer(state, detachAssistantRun({ backendId: "local", runId: "run-a" }));
    expect(state.activeTab).toBe("run-b");
  });

  it("clears a deleted run from drafts and saved tabs without touching another run", () => {
    let state = reducer(undefined, activateWorkspaceView({ key: viewA, workspaceId: "ws-a", providerId: "codex" }));
    state = reducer(state, setActiveTab("run-a"));
    state = reducer(state, setComposerContextKey(runA));
    state = reducer(state, setDraftText({ key: runA, text: "deleted" }));
    state = reducer(state, setDraftText({ key: runB, text: "kept" }));
    state = reducer(state, activateWorkspaceView({ key: viewB, workspaceId: "ws-b", providerId: "codex" }));
    state = reducer(state, setActiveTab("run-a"));

    state = reducer(state, forgetRunUiState({ backendId: "local", runId: "run-a" }));

    expect(state.workspaceViews[viewA].activeTab).toBe("editor");
    expect(state.activeTab).toBe("editor");
    expect(state.workspaceViewNeedsDefaultRun).toBe(false);
    expect(state.draftTextByKey[runA]).toBeUndefined();
    expect(state.draftTextByKey[runB]).toBe("kept");
    expect(state.composerContextKey).toBe("default");
  });

  it("discards a deleted workspace view and drafts while keeping its existing runs", () => {
    let state = reducer(undefined, activateWorkspaceView({ key: viewA, workspaceId: "ws-a", providerId: "codex" }));
    state = reducer(state, setSelectedFile({ name: "a.ts", fullPath: "/a/a.ts", type: "file" }));
    state = reducer(state, setComposerContextKey(draftA));
    state = reducer(state, setDraftText({ key: draftA, text: "unsent" }));
    state = reducer(state, setDraftText({ key: runA, text: "run draft" }));

    state = reducer(state, forgetWorkspaceUiState({ backendId: "local", workspaceId: "ws-a" }));
    state = reducer(state, activateWorkspaceView({ key: viewB, workspaceId: "ws-b", providerId: "codex" }));

    expect(state.workspaceViews[viewA]).toBeUndefined();
    expect(state.selectedFile).toBeNull();
    expect(state.draftTextByKey[draftA]).toBeUndefined();
    expect(state.draftTextByKey[runA]).toBe("run draft");
    expect(state.activeWorkspaceIdByProvider.codex).toBe("ws-b");
  });
});


describe("workspace review tab", () => {
  it("keeps one tab with its conversation target and restores it per workspace", () => {
    let state = reducer(undefined, activateWorkspaceView({ key: "view-a", workspaceId: "ws-a", providerId: "codex" }));
    state = reducer(state, setActiveTab("run-a"));
    state = reducer(state, openReviewTab());
    state = reducer(state, openReviewTab());
    expect(state.activeTab).toBe("review");
    expect(state.reviewRunId).toBe("run-a");
    expect(state.reviewTabOpen).toBe(true);
    state = reducer(state, setReviewRunId("review-conversation"));
    state = reducer(state, activateWorkspaceView({ key: "view-b", workspaceId: "ws-b", providerId: "codex" }));
    expect(state.reviewTabOpen).toBe(false);
    expect(state.reviewRunId).toBeNull();
    state = reducer(state, activateWorkspaceView({ key: "view-a", workspaceId: "ws-a", providerId: "codex" }));
    expect(state.activeTab).toBe("review");
    expect(state.reviewRunId).toBe("review-conversation");
    state = reducer(state, closeReviewTab());
    expect(state.reviewTabOpen).toBe(false);
    expect(state.activeTab).toBe("editor");
  });
});

describe("reviewed workspace files", () => {
  const mark = (path: string, patchId = "patch-a", backendId: string | null = null, workspaceId = "ws-a", reviewed = true) =>
    setReviewFileReviewed({ backendId, workspaceId, path, patchId, reviewed });
  const key = workspaceReviewKey(null, "ws-a");

  it("keeps marks across tabs and spaces while isolating backends and workspaces", () => {
    let state = reducer(undefined, mark("a.ts"));
    state = reducer(state, mark("a.ts", "remote-patch", "remote"));
    state = reducer(state, mark("a.ts", "other-patch", null, "ws-b"));
    state = reducer(state, activateWorkspaceView({ key: "another-space", workspaceId: "ws-a", providerId: "claude_code" }));
    state = reducer(state, openReviewTab());
    state = reducer(state, closeReviewTab());
    expect(state.reviewFileStatesByWorkspace).toEqual({
      [key]: { "a.ts": { patchId: "patch-a", reviewed: true, collapsed: true } },
      [workspaceReviewKey("remote", "ws-a")]: { "a.ts": { patchId: "remote-patch", reviewed: true, collapsed: true } },
      [workspaceReviewKey(null, "ws-b")]: { "a.ts": { patchId: "other-patch", reviewed: true, collapsed: true } },
    });
    state = reducer(state, mark("a.ts", "patch-a", null, "ws-a", false));
    expect(state.reviewFileStatesByWorkspace[key]).toBeUndefined();
  });

  it("invalidates only changed, removed and unverifiable files without reviving old marks", () => {
    let state = reducer(undefined, mark("a.ts"));
    state = reducer(state, mark("kept.ts", "kept"));
    state = reducer(state, mark("removed.ts"));
    state = reducer(state, mark("unavailable.bin"));
    state = reducer(state, reconcileReviewFileStates({ backendId: null, workspaceId: "ws-a", files: [
      { path: "a.ts", patchId: "changed" }, { path: "kept.ts", patchId: "kept" },
      { path: "unavailable.bin", patchId: "patch-a", reviewUnavailable: true },
    ] }));
    expect(state.reviewFileStatesByWorkspace[key]).toEqual({ "kept.ts": { patchId: "kept", reviewed: true, collapsed: true } });
    state = reducer(state, reconcileReviewFileStates({ backendId: null, workspaceId: "ws-a", files: [
      { path: "a.ts", patchId: "patch-a" }, { path: "kept.ts", patchId: "kept" },
    ] }));
    expect(state.reviewFileStatesByWorkspace[key]).toEqual({ "kept.ts": { patchId: "kept", reviewed: true, collapsed: true } });
  });

  it("clears a clean or deleted workspace without clearing a remote workspace with the same id", () => {
    let state = reducer(undefined, mark("a.ts"));
    state = reducer(state, mark("a.ts", "remote", "remote"));
    state = reducer(state, reconcileReviewFileStates({ backendId: null, workspaceId: "ws-a", files: [] }));
    expect(state.reviewFileStatesByWorkspace[key]).toBeUndefined();
    state = reducer(state, mark("a.ts"));
    state = reducer(state, forgetWorkspaceUiState({ backendId: "local", workspaceId: "ws-a" }));
    expect(state.reviewFileStatesByWorkspace).toEqual({ [workspaceReviewKey("remote", "ws-a")]: { "a.ts": { patchId: "remote", reviewed: true, collapsed: true } } });
  });

  it("keeps branch marks apart from uncommitted ones and clears both with the workspace", () => {
    const branchKey = workspaceReviewKey(null, "ws-a", "branch");
    expect(key).toBe(JSON.stringify(["local", "review-workspace", "ws-a"]));
    let state = reducer(undefined, mark("a.ts"));
    state = reducer(state, setReviewFileReviewed({ backendId: null, workspaceId: "ws-a", source: "branch", path: "b.ts", patchId: "patch-b", reviewed: true }));
    state = reducer(state, reconcileReviewFileStates({ backendId: null, workspaceId: "ws-a", files: [] }));
    expect(Object.keys(state.reviewFileStatesByWorkspace)).toEqual([branchKey]);
    state = reducer(state, mark("a.ts"));
    state = reducer(state, forgetWorkspaceUiState({ backendId: "local", workspaceId: "ws-a" }));
    expect(state.reviewFileStatesByWorkspace).toEqual({});
  });

  it("supports special file names and does not let a stale uncheck remove a newer reviewed patch", () => {
    let state = reducer(undefined, mark("__proto__"));
    state = reducer(state, mark("__proto__", "new-patch"));
    state = reducer(state, mark("__proto__", "patch-a", null, "ws-a", false));
    expect(Object.entries(state.reviewFileStatesByWorkspace[key])).toEqual([["__proto__", { patchId: "new-patch", reviewed: true, collapsed: true }]]);
  });

  it("stores manual accordion choices independently of the reviewed flag and resets changed patches", () => {
    const collapse = (path: string, collapsed: boolean) => setReviewFileCollapsed({ backendId: null, workspaceId: "ws-a", path, patchId: "patch-a", collapsed });
    let state = reducer(undefined, mark("a.ts"));
    state = reducer(state, collapse("a.ts", false));
    state = reducer(state, collapse("unreviewed.ts", true));
    expect(state.reviewFileStatesByWorkspace[key]).toEqual({
      "a.ts": { patchId: "patch-a", reviewed: true, collapsed: false },
      "unreviewed.ts": { patchId: "patch-a", reviewed: false, collapsed: true },
    });
    state = reducer(state, reconcileReviewFileStates({ backendId: null, workspaceId: "ws-a", files: [
      { path: "a.ts", patchId: "changed" }, { path: "unreviewed.ts", patchId: "patch-a" },
    ] }));
    expect(state.reviewFileStatesByWorkspace[key]["a.ts"]).toBeUndefined();
    state = reducer(state, collapse("unreviewed.ts", false));
    expect(state.reviewFileStatesByWorkspace[key]).toBeUndefined();
  });
});
