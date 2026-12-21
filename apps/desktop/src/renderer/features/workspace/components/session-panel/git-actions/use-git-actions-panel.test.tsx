// @vitest-environment jsdom

import type { ReactNode } from "react";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { act, fireEvent, render, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";
import type { GitHubCliStatus } from "@mains/contracts/github-cli";
import { ok } from "@mains/contracts/service-response";
import { baseApi } from "@/lib/redux/api/baseApi";
import { resetTransport, setTransport } from "@/lib/transport";
import { useGitActionsPanel } from "./use-git-actions-panel";
import { CommitSection } from "./commit-section";
import { PrSection } from "./pr-section";
import { PullSection } from "./pull-section";

vi.mock("@/features/pull-requests/hooks/use-open-pull-request", () => ({
  useOpenPullRequest: () => vi.fn(),
}));

function RemoteActions() {
  const panel = useGitActionsPanel("ws");
  return (
    <>
      <CommitSection panel={panel} />
      <PullSection panel={panel} />
      <PrSection panel={panel} onClose={vi.fn()} onEditorOpenChange={vi.fn()} onEditorTransitionEnd={vi.fn()} />
    </>
  );
}

it("gates only push and PR actions, rechecks on focus and keeps the PR draft", async () => {
  let cli: GitHubCliStatus = { status: "missing" };
  const invoke = vi.fn(async (channel: string) => {
    if (channel === CHANNELS.workspace.get) return ok({ id: "ws" });
    if (channel === CHANNELS.gitFlow.getStatus) return ok({
      branch: "feature", baseBranch: "main", isDefaultBranch: false,
      hasRemote: true, hasUpstream: true, changedFiles: 1, ahead: 1,
    });
    if (channel === CHANNELS.gitFlow.getGitHubCliStatus) return ok(cli);
    throw new Error(`Unexpected channel: ${channel}`);
  });
  setTransport({
    kind: "test", invoke, status: () => "connected",
    subscribe: () => () => undefined, onStatusChange: () => () => undefined,
  });
  const store = configureStore({
    reducer: { [baseApi.reducerPath]: baseApi.reducer },
    middleware: (defaults) => defaults().concat(baseApi.middleware),
  });
  const view = render(<Provider store={store}><RemoteActions /></Provider>);
  const focus = (status: GitHubCliStatus) => {
    cli = status;
    act(() => { store.dispatch(baseApi.internalActions.onFocus()); });
  };
  try {
    await view.findByRole("button", { name: /Create pull request.*Needs GitHub CLI/ });
    fireEvent.click(view.getByRole("button", { name: "Commit or push" }));
    for (const action of ["Push", "Commit and push", "Create pull request"]) {
      const button = view.getByRole("button", { name: new RegExp("^" + action + ".*Needs GitHub CLI") });
      expect(button.hasAttribute("disabled")).toBe(true);
      fireEvent.click(button);
    }
    expect(view.getByRole("button", { name: "Commit" }).hasAttribute("disabled")).toBe(false);
    expect(view.getByRole("button", { name: "Pull" }).hasAttribute("disabled")).toBe(false);
    expect(invoke.mock.calls.filter(([channel]) => channel === CHANNELS.gitFlow.getGitHubCliStatus)).toHaveLength(1);
    expect(invoke.mock.calls.some(([channel]) =>
      [CHANNELS.gitFlow.push, CHANNELS.gitFlow.commit, CHANNELS.gitFlow.createPr].some((op) => op === channel),
    )).toBe(false);

    focus({ status: "signed-out" });
    expect((await view.findByRole("button", { name: /Push.*Sign in to gh/ })).title).toContain("gh auth login");
    focus({ status: "ready", login: "octocat" });
    expect((await view.findByRole("button", { name: "Push" })).hasAttribute("disabled")).toBe(false);
    expect(view.getByRole("button", { name: "Commit and push" }).hasAttribute("disabled")).toBe(false);
    fireEvent.click(view.getByRole("button", { name: "Create pull request", expanded: false }));
    const description = () => view.getByRole("textbox", { name: "Pull request description" });
    fireEvent.change(description(), { target: { value: "Draft text" } });

    focus({ status: "unavailable" });
    await view.findByRole("button", { name: /Create pull request.*Check GitHub CLI/, expanded: false });
    focus({ status: "ready", login: "octocat" });
    fireEvent.click(await view.findByRole("button", { name: "Create pull request", expanded: false }));
    expect((description() as HTMLTextAreaElement).value).toBe("Draft text");
  } finally {
    view.unmount();
    store.dispatch(baseApi.util.resetApiState());
    resetTransport();
  }
});

it("refreshes the PR target and eligibility on a clean checkout without a diff event", async () => {
  const listeners = new Map<string, (event: unknown) => void>();
  const invoke = vi.fn()
    .mockResolvedValueOnce(ok({ branch: "feat/child", baseBranch: "feat/playbook", isDefaultBranch: false }))
    .mockResolvedValueOnce(ok({ branch: "feat/playbook", baseBranch: "main", isDefaultBranch: false }))
    .mockResolvedValueOnce(ok({ branch: "main", baseBranch: "feat/playbook", isDefaultBranch: true }));
  setTransport({
    kind: "test",
    invoke,
    subscribe: (channel, listener) => {
      listeners.set(channel, listener);
      return () => { listeners.delete(channel); };
    },
    status: () => "connected",
    onStatusChange: () => () => undefined,
  });
  const store = configureStore({
    reducer: { [baseApi.reducerPath]: baseApi.reducer },
    middleware: (defaults) => defaults().concat(baseApi.middleware),
  });
  const view = renderHook(() => useGitActionsPanel("ws"), {
    wrapper: ({ children }: { children: ReactNode }) => <Provider store={store}>{children}</Provider>,
  });
  const checkout = (branch: string) => {
    listeners.get(CHANNELS.workspace.gitStateChanged)?.({ workspaceId: "ws", branch, pathExists: true });
  };
  try {
    await waitFor(() => expect(view.result.current.status?.branch).toBe("feat/child"));
    act(() => view.result.current.toggleSection("pr"));
    act(() => checkout("feat/playbook"));
    await waitFor(() => expect(view.result.current.status?.baseBranch).toBe("main"));
    expect(view.result.current.isDefaultBranch).toBe(false);
    expect(view.result.current.isSectionOpen("pr")).toBe(true);

    act(() => checkout("main"));
    await waitFor(() => expect(view.result.current.isDefaultBranch).toBe(true));
    expect(view.result.current.isSectionOpen("pr")).toBe(false);
  } finally {
    view.unmount();
    store.dispatch(baseApi.util.resetApiState());
    resetTransport();
  }
});
