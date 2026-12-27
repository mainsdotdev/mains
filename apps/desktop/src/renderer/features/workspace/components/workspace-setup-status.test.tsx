// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";
import { baseApi } from "@/lib/redux/api/baseApi";
import { WorkspaceSetupStatus } from "./workspace-setup-status";

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/lib/transport", async (original) => ({
  ...await original<typeof import("@/lib/transport")>(),
  getTransport: () => ({ invoke: mocks.invoke }),
}));

afterEach(cleanup);

describe("Workspace setup status", () => {
  it("shows progress and only retries the failed attempt for this workspace", async () => {
    const store = configureStore({
      reducer: { [baseApi.reducerPath]: baseApi.reducer },
      middleware: (defaults) => defaults({ serializableCheck: false }).concat(baseApi.middleware),
    });
    const user = userEvent.setup();
    const view = (state: "running" | "failed") => (
      <Provider store={store}>
        <WorkspaceSetupStatus workspaceId="ws" setup={{ state, attemptId: "first-attempt" }} />
      </Provider>
    );
    const { rerender, unmount } = render(view("running"));
    expect(screen.getByRole("status").textContent).toContain("Setting up workspace");
    expect(screen.queryByRole("button")).toBeNull();
    rerender(view("failed"));
    expect(screen.getByRole("alert").textContent).toContain("Workspace setup failed");
    mocks.invoke.mockResolvedValue({ success: true, data: null });
    const retry = screen.getByRole("button", { name: "Retry setup" });
    await user.click(retry);
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith(
      CHANNELS.workspace.retrySetup, [{ workspaceId: "ws", attemptId: "first-attempt" }],
    ));
    unmount();
    store.dispatch(baseApi.util.resetApiState());
  });
});
