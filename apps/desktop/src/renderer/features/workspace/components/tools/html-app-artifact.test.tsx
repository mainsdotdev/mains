// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { HtmlAppArtifact } from "./html-app-artifact";

const mocks = vi.hoisted(() => ({
  preview: vi.fn(async () => {}),
  backendId: null as string | null,
  nativeOverlay: true,
  isElectron: true,
}));
vi.mock("@/hooks/use-browser-panel", () => ({
  useBrowserPanel: () => ({ nativeOverlay: mocks.nativeOverlay, openHtmlAppPreview: mocks.preview }),
}));
vi.mock("@/lib/platform", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/platform")>(),
  get isElectron() { return mocks.isElectron; },
}));
vi.mock("@/lib/redux/hooks", () => ({
  useAppSelector: (selector: (state: { backends: { activeBackendId: string | null } }) => unknown) =>
    selector({ backends: { activeBackendId: mocks.backendId } }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  mocks.preview.mockClear();
  mocks.backendId = null;
  mocks.nativeOverlay = true;
  mocks.isElectron = true;
});

it("refreshes the registered app icon when its appearance changes", async () => {
  const app = { runId: "conversation-1", artifactId: 42 };
  const defaultIcon = "data:image/png;base64,ZGVmYXVsdA==";
  const customIcon = "data:image/png;base64,Y3VzdG9t";
  const getIcon = vi.fn().mockResolvedValue({ success: true, data: defaultIcon });
  let refresh: (() => void) | undefined;
  const unsubscribe = vi.fn();
  vi.stubGlobal("api", { htmlApps: {
    getIcon,
    onIconsChanged: (listener: () => void) => {
      refresh = listener;
      return unsubscribe;
    },
  } });

  const view = render(<HtmlAppArtifact name="Focus Timer" app={app} replica={false} />);
  await waitFor(() => expect(view.container.querySelector("img")?.getAttribute("src")).toBe(defaultIcon));
  expect(getIcon).toHaveBeenCalledExactlyOnceWith(app);
  getIcon.mockResolvedValue({ success: true, data: customIcon });
  refresh?.();
  await waitFor(() => expect(view.container.querySelector("img")?.getAttribute("src")).toBe(customIcon));
  view.unmount();
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it("opens the registered app by conversation and artifact identity", async () => {
  const app = { runId: "conversation-1", artifactId: 42 };
  render(<HtmlAppArtifact name="Focus Timer" app={app} replica={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Preview Focus Timer" }));
  await waitFor(() => expect(mocks.preview).toHaveBeenCalledExactlyOnceWith(app));
});

it("does not open source artifacts from another desktop", () => {
  const app = { runId: "conversation-1", artifactId: 42 };
  const view = render(<HtmlAppArtifact name="Focus Timer" app={app} replica />);
  expect(screen.queryByRole("button", { name: "Preview Focus Timer" })).toBeNull();
  expect(screen.getByText("Preview from the source desktop")).toBeTruthy();
  mocks.backendId = "remote";
  view.rerender(<HtmlAppArtifact name="Focus Timer" app={app} replica={false} />);
  expect(screen.queryByRole("button", { name: "Preview Focus Timer" })).toBeNull();
  expect(screen.getByText("Preview from the source desktop")).toBeTruthy();
});

it("updates a local card when the preview panel becomes available", () => {
  const app = { runId: "conversation-1", artifactId: 42 };
  mocks.nativeOverlay = false;
  const view = render(<HtmlAppArtifact name="Focus Timer" app={app} replica={false} />);
  expect(screen.getByText("Preview unavailable")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Preview Focus Timer" })).toBeNull();

  mocks.nativeOverlay = true;
  view.rerender(<HtmlAppArtifact name="Focus Timer" app={app} replica={false} />);
  expect(screen.getByRole("button", { name: "Preview Focus Timer" })).toBeTruthy();
});

it("shows a local card without an app reference as unavailable", () => {
  render(<HtmlAppArtifact name="Focus Timer" app={null} replica={false} />);
  expect(screen.getByText("Preview unavailable")).toBeTruthy();
});

it("directs web viewers to the source desktop", () => {
  mocks.isElectron = false;
  mocks.nativeOverlay = false;
  render(<HtmlAppArtifact name="Focus Timer" app={{ runId: "conversation-1", artifactId: 42 }} replica={false} />);
  expect(screen.getByText("Preview from the source desktop")).toBeTruthy();
});
