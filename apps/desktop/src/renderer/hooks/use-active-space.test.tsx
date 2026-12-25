// @vitest-environment jsdom

import { createElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import type { Space } from "@/lib/redux/api/spaceApi";
import workspace, { setComposerRunSpace } from "@/lib/redux/slices/workspaceSlice";
import appSettings from "@/lib/redux/slices/appSettingsSlice";
import backends, { setActiveBackend } from "@/lib/redux/slices/backendsSlice";
import { ActiveSpaceOverrideProvider, SpaceModeProvider, useActiveSpace, useRememberMode } from "./use-active-space";

const cached = vi.hoisted(() => ({
  settings: { activeSpaceId: "space-claude" },
  spaces: [] as Space[],
}));

vi.mock("@/lib/redux/api", () => ({
  useGetAppSettingsQuery: () => ({ data: cached.settings, isLoading: false }),
  useGetSpacesQuery: () => ({ data: cached.spaces, isLoading: false }),
  useGetRunByIdQuery: (id: string) => ({
    currentData: id === "old-chat" ? { id, mode: "chat", providerId: "claude_code" } : undefined,
  }),
}));

function space(id: string, providerId: Space["providerId"], mode: Space["mode"]): Space {
  return {
    id,
    accountId: "default",
    name: id,
    slug: id,
    description: null,
    systemPrompt: null,
    model: null,
    icon: null,
    themeConfig: null,
    providerId,
    mode,
    sortOrder: 0,
    isArchived: false,
    createdAt: 0,
    updatedAt: 0,
  };
}

function Probe() {
  const { activeSpaceId, activeSpace } = useActiveSpace();
  return createElement("output", { "data-testid": "space" },
    `${activeSpaceId}:${activeSpace?.providerId}:${activeSpace?.mode}`);
}

describe("active space in the browser chat renderer", () => {
  it("uses the parent window's space immediately after a switch despite a stale query cache", () => {
    const codex = space("space-codex", "codex", "developer");
    const claude = space("space-claude", "claude_code", "work");
    const view = render(createElement(ActiveSpaceOverrideProvider, { space: codex }, createElement(Probe)));
    expect(screen.getByTestId("space").textContent).toBe("space-codex:codex:developer");

    view.rerender(createElement(ActiveSpaceOverrideProvider, { space: claude }, createElement(Probe)));
    expect(screen.getByTestId("space").textContent).toBe("space-claude:claude_code:work");
  });
});

function ModePickerProbe() {
  const { activeSpace } = useActiveSpace();
  const remember = useRememberMode();
  const navigate = useNavigate();
  return createElement("div", {},
    createElement(Probe),
    createElement("button", { onClick: () => activeSpace && remember("work") }, "Work"),
    createElement("button", { onClick: () => navigate("/code/runs/old-chat") }, "Old chat"),
    createElement("button", { onClick: () => navigate("/code/repo") }, "Workspace"),
    createElement("button", { onClick: () => navigate("/code") }, "Home"),
  );
}

it("keeps the home mode local to a backend and uses the open record's mode until returning home", () => {
  cached.spaces = [space("space-claude", "claude_code", "developer")];
  const store = configureStore({ reducer: { appSettings, backends } });
  render(
    <Provider store={store}>
      <MemoryRouter initialEntries={["/code"]}>
        <SpaceModeProvider><ModePickerProbe /></SpaceModeProvider>
      </MemoryRouter>
    </Provider>,
  );
  const mode = () => screen.getByTestId("space").textContent?.split(":").at(-1);
  expect(mode()).toBe("developer");
  fireEvent.click(screen.getByText("Work"));
  expect(mode()).toBe("work");
  expect(cached.spaces[0].mode).toBe("developer");
  fireEvent.click(screen.getByText("Old chat"));
  expect(mode()).toBe("chat");
  fireEvent.click(screen.getByText("Workspace"));
  expect(mode()).toBe("developer");
  fireEvent.click(screen.getByText("Home"));
  expect(mode()).toBe("work");
  act(() => { store.dispatch(setActiveBackend("another-computer")); });
  expect(mode()).toBe("developer");
  act(() => { store.dispatch(setActiveBackend(null)); });
  expect(mode()).toBe("work");
});

it("keeps an old Chat route in Chat mode when every compatible Space is archived", () => {
  cached.spaces = [
    { ...space("space-claude", "claude_code", "developer"), isArchived: true },
    space("cursor", "cursor", "developer"),
  ];
  const store = configureStore({ reducer: { appSettings, backends } });
  render(<Provider store={store}>
    <MemoryRouter initialEntries={["/code/runs/old-chat"]}>
      <SpaceModeProvider><ModePickerProbe /></SpaceModeProvider>
    </MemoryRouter>
  </Provider>);
  expect(screen.getByTestId("space").textContent).toBe("space-claude:claude_code:chat");
  fireEvent.click(screen.getByText("Home"));
  expect(screen.getByTestId("space").textContent).toBe("cursor:cursor:developer");
});

it("uses a run's exact profile and keeps Work selected when activeSpaceId changes", () => {
  cached.spaces = [
    space("space-claude", "claude_code", "developer"),
    space("codex", "codex", "chat"),
    space("codex-review", "codex", "developer"),
    space("cursor", "cursor", "developer"),
  ];
  const store = configureStore({ reducer: { appSettings, backends, workspace } });
  const tree = () => (
    <Provider store={store}>
      <MemoryRouter initialEntries={["/code"]}>
        <SpaceModeProvider><ModePickerProbe /></SpaceModeProvider>
      </MemoryRouter>
    </Provider>
  );
  const view = render(tree());
  const profile = () => screen.getByTestId("space").textContent;
  fireEvent.click(screen.getByText("Work"));
  expect(profile()).toBe("space-claude:claude_code:work");
  cached.settings.activeSpaceId = "codex";
  view.rerender(tree());
  expect(profile()).toBe("codex:codex:work");
  act(() => { store.dispatch(setComposerRunSpace({
    backendId: null, mode: "work", providerId: "codex", spaceId: "codex-review",
  })); });
  expect(profile()).toBe("codex-review:codex:work");
  act(() => { store.dispatch(setComposerRunSpace(null)); });
  expect(profile()).toBe("codex:codex:work");
  cached.settings.activeSpaceId = "cursor";
  view.rerender(tree());
  expect(profile()).toBe("space-claude:claude_code:work");
  fireEvent.click(screen.getByText("Workspace"));
  expect(profile()).toBe("cursor:cursor:developer");
  cached.settings.activeSpaceId = "space-claude";
});
