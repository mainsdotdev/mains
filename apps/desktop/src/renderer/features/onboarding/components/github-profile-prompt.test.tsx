// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { afterEach, expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";
import { fail, ok } from "@mains/contracts/service-response";
import { baseApi } from "@/lib/redux/api/baseApi";
import appSettings from "@/lib/redux/slices/appSettingsSlice";
import { resetTransport, setTransport } from "@/lib/transport";
import { GitHubProfilePrompt } from "./github-profile-prompt";

const profile = { displayName: "Octocat", avatarUrl: "https://avatars.githubusercontent.com/u/1" };

function mountPrompt(initialProfile = profile) {
  const store = configureStore({
    reducer: { appSettings, [baseApi.reducerPath]: baseApi.reducer },
    middleware: (defaults) => defaults().concat(baseApi.middleware),
  });
  const importProfile = vi.fn(async (_profile: unknown) => ok({ ...profile, canImportGitHubProfile: false }));
  setTransport({
    kind: "test",
    async invoke(channel, args) {
      if (channel === CHANNELS.account.get) return ok({ displayName: "User", avatarUrl: "", canImportGitHubProfile: true });
      if (channel === CHANNELS.gitFlow.getGitHubCliStatus) return ok({ status: "ready", login: "octocat", profile: initialProfile });
      if (channel === CHANNELS.account.importGitHubProfile) return importProfile(args?.[0]);
      throw new Error(`Unexpected channel ${channel}`);
    },
    subscribe: () => () => {},
    status: () => "connected",
    onStatusChange: () => () => {},
  });
  const view = <Provider store={store}><GitHubProfilePrompt /></Provider>;
  return { store, importProfile, view, ...render(view) };
}

afterEach(() => {
  cleanup();
  resetTransport();
});

it("records Skip in Redux without writing the account and stays dismissed on remount", async () => {
  const { store, importProfile, view, unmount } = mountPrompt();
  fireEvent.click(await screen.findByRole("button", { name: "Skip" }));
  expect(store.getState().appSettings.githubProfilePromptCompleted).toBe(true);
  expect(importProfile).not.toHaveBeenCalled();

  unmount();
  render(view);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("records Save after the account write succeeds and permits retry after failure", async () => {
  const { store, importProfile } = mountPrompt();
  importProfile.mockResolvedValueOnce(fail("Save failed"));

  const save = await screen.findByRole("button", { name: "Save profile" }) as HTMLButtonElement;
  fireEvent.click(save);
  await waitFor(() => expect(save.disabled).toBe(false));
  expect(store.getState().appSettings.githubProfilePromptCompleted).toBe(false);

  fireEvent.click(save);
  await waitFor(() => expect(store.getState().appSettings.githubProfilePromptCompleted).toBe(true));
  expect(importProfile).toHaveBeenLastCalledWith(profile);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("reveals and saves the edited avatar URL and display name", async () => {
  const { importProfile } = mountPrompt();
  const name = await screen.findByRole("textbox", { name: "Display name" }) as HTMLInputElement;
  expect(name.value).toBe(profile.displayName);
  expect(screen.queryByRole("textbox", { name: "Avatar URL" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Edit profile picture" }));
  const url = screen.getByRole("textbox", { name: "Avatar URL" }) as HTMLInputElement;
  expect(url.value).toBe(profile.avatarUrl);
  fireEvent.change(url, { target: { value: "https://example.com/avatar.jpg" } });
  fireEvent.change(name, { target: { value: "Okan" } });
  fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
  await waitFor(() => expect(importProfile).toHaveBeenCalledExactlyOnceWith({
    displayName: "Okan", avatarUrl: "https://example.com/avatar.jpg",
  }));
});

it("previews a selected file and sends it only when saving", async () => {
  const { importProfile } = mountPrompt({ ...profile, avatarUrl: "" });
  const edit = await screen.findByRole("button", { name: "Edit profile picture" });
  fireEvent.click(edit);
  const url = screen.getByRole("textbox", { name: "Avatar URL" }) as HTMLInputElement;
  expect(url.value).toBe("");
  const picker = screen.getByLabelText("Choose image file") as HTMLInputElement;
  const openPicker = vi.spyOn(picker, "click");
  fireEvent.click(screen.getByRole("button", { name: "Upload profile picture" }));
  expect(openPicker).toHaveBeenCalledOnce();

  const image = new File(["selected image bytes"], "avatar.png", { type: "image/png" });
  fireEvent.change(picker, { target: { files: [image] } });
  await screen.findByText("avatar.png");
  expect(screen.getByRole("dialog").querySelector("img")?.getAttribute("src")).toMatch(/^data:image\/png;base64,/);
  expect(importProfile).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
  await waitFor(() => expect(importProfile).toHaveBeenCalledExactlyOnceWith({
    displayName: profile.displayName, avatarUrl: "", avatarImage: btoa("selected image bytes"),
  }));
  openPicker.mockRestore();
});
